#!/usr/bin/env node
/**
 * S6 · T10 压测工具：秒杀接口三组对比（口径：RPS / p99 / 状态码 / consumer lag）。
 *
 * 为什么不用 autocannon：秒杀接口要求每个请求带
 *   X-Timestamp / X-Nonce / X-Signature（HMAC key = access token）+ Idempotency-Key，
 * 通用压测工具生成不了这组头，只能用脚本按真实签名规则打。
 *
 * 用法（仓库根目录，Node 22 直接跑）：
 *   # 1) 先从前端 F12 或 /v1/auth/login 拿一个 access token
 *   set LOADTEST_TOKEN=<token>            # PowerShell: $env:LOADTEST_TOKEN="<token>"
 *   node scripts/loadtest-seckill.ts --route 1 --date 2026-12-02 --total 500 --concurrency 20
 *
 *   # 2) 三组各跑一次（改 --base）
 *   node scripts/loadtest-seckill.ts --base http://127.0.0.1:3001 ...   # A 直连 Node
 *   node scripts/loadtest-seckill.ts --base http://127.0.0.1:8080 ...   # B 经 Java BFF
 *   # C 关闭限流：后端用 RATE_LIMIT_DISABLED=1 重启后再跑 A 的命令
 *
 * 参数：
 *   --base         后端根地址，默认 http://127.0.0.1:3001
 *   --route        线路 id，默认 1（必须有秒杀库存：route_stock.seckill_total_seats > 0）
 *   --date         出行日期 YYYY-MM-DD，默认取明天
 *   --total        总请求数，默认 500
 *   --concurrency  并发，默认 20
 *   --token        access token（也可用环境变量 LOADTEST_TOKEN）
 *   --label        本次结果标签，写进输出 json 文件名
 *
 * 输出：控制台汇总 + docs/reports/perf-kafka/<label>-<时间>.json（原始样本）
 *
 * 注意：
 *   1) 秒杀会真实扣库存、写订单，**只能用测试线路和测试库**；
 *   2) 库存打光后返回 sold_out（200/409），不是失败，统计里单列；
 *   3) 每组跑完立刻看 lag：docker exec -it deploy-kafka-1 /opt/kafka/bin/kafka-consumer-groups.sh \
 *        --bootstrap-server localhost:9092 --describe --group seckill-worker
 */

import { createHash, createHmac, randomUUID } from 'node:crypto';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const argv = process.argv.slice(2);
const args = {};
for (let i = 0; i < argv.length; i += 1) {
  const token = argv[i];
  if (!token.startsWith('--')) continue;
  const key = token.slice(2);
  const next = argv[i + 1];
  if (next === undefined || next.startsWith('--')) {
    args[key] = 'true';
  } else {
    args[key] = next;
    i += 1;
  }
}

const base = String(args.base || 'http://127.0.0.1:3001').replace(/\/+$/, '');
const route = String(args.route || '1');
const total = Math.max(1, Number(args.total || 500));
const concurrency = Math.max(1, Number(args.concurrency || 20));
const token = String(args.token || process.env.LOADTEST_TOKEN || '');
const label = String(args.label || `group-${Date.now()}`);
const date = String(args.date || defaultDate());

function defaultDate() {
  const d = new Date(Date.now() + 24 * 3600 * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

if (!token) {
  console.error('缺少 token：--token <access token> 或环境变量 LOADTEST_TOKEN');
  process.exit(1);
}

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

/** 与 shared-auth 的签名规则一致：HMAC-SHA256(token, method\npath\ntimestamp\nnonce\nsha256(body)) */
function sign(method, path, timestamp, nonce, body) {
  const stringToSign = `${method}\n${path}\n${timestamp}\n${nonce}\n${sha256(JSON.stringify(body))}`;
  return createHmac('sha256', token).update(stringToSign).digest('hex');
}

const latencies = [];
const statuses = new Map();
let sent = 0;

async function one() {
  const body = { date, people: 1 };
  const path = `/v1/seckill/${route}`;
  const timestamp = String(Date.now());
  const nonce = randomUUID().replace(/-/g, '');
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    'X-Timestamp': timestamp,
    'X-Nonce': nonce,
    'X-Signature': sign('POST', path, timestamp, nonce, body),
    'Idempotency-Key': randomUUID()
  };
  const started = process.hrtime.bigint();
  let status = 0;
  let note = '';
  try {
    const response = await fetch(`${base}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body)
    });
    status = response.status;
    const text = await response.text();
    try {
      const parsed = JSON.parse(text);
      // 售罄是业务态（HTTP 200 + status=sold_out），不算客户端错误，单独记
      if (parsed?.data?.status === 'sold_out') note = 'sold_out';
    } catch {
      /* ignore */
    }
  } catch (error) {
    status = -1;
    note = error.name || 'network';
  }
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  latencies.push(elapsedMs);
  const key = `${status}${note ? `:${note}` : ''}`;
  statuses.set(key, (statuses.get(key) || 0) + 1);
  sent += 1;
  if (sent % 50 === 0) process.stdout.write(`\r已发送 ${sent}/${total} `);
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index];
}

async function main() {
  console.log(`压测 ${base}/v1/seckill/${route}，date=${date}，total=${total}，concurrency=${concurrency}，label=${label}`);
  const startedAt = Date.now();

  let cursor = 0;
  async function worker() {
    while (cursor < total) {
      cursor += 1;
      await one();
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const seconds = (Date.now() - startedAt) / 1000;
  const sorted = [...latencies].sort((a, b) => a - b);
  const summary = {
    label,
    base,
    route,
    date,
    total,
    concurrency,
    seconds: Number(seconds.toFixed(2)),
    rps: Number((total / seconds).toFixed(2)),
    latencyMs: {
      p50: Number(percentile(sorted, 50).toFixed(1)),
      p95: Number(percentile(sorted, 95).toFixed(1)),
      p99: Number(percentile(sorted, 99).toFixed(1)),
      max: Number((sorted[sorted.length - 1] ?? 0).toFixed(1))
    },
    statuses: Object.fromEntries([...statuses.entries()].sort())
  };

  console.log('\n==== 汇总 ====');
  console.log(JSON.stringify(summary, null, 2));
  console.log('\n下一步：立刻记录 consumer lag（三组都要），命令见文件头；把 lag 与 retry topic 数量填进 docs/reports/loadtest-kafka.md');

  const dir = join(process.cwd(), 'docs', 'reports', 'perf-kafka');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${label}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(file, JSON.stringify({ summary, samples: latencies }, null, 2), 'utf8');
  console.log(`原始样本：${file}`);
}

main().catch((error) => {
  console.error('压测中断：', error);
  process.exit(1);
});
