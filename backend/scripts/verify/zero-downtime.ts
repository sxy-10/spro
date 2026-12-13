/**
 * S5 —— 0 停机索引迁移「真跑」验收脚本（本机 ES 版）
 *
 * 做什么：
 *   1) 若 travel_search_v1 不存在 → 按真实 mapping（ik_max / ik_smart）建索引并灌入 N 条种子数据；
 *   2) 起一个真实 Express 实例，挂载真实的 searchRouter（GET /v1/search/query）；
 *   3) 迁移期间用并发探针持续打 /v1/search/query，逐次记录 HTTP 状态 / 命中数 / 耗时；
 *   4) 调用 IndexMigration.migrate()，拿到每一步的 tookMs；
 *   5) 输出 JSON + Markdown 表格，供报告回填。
 *
 * 用法（在 backend 目录下执行，依赖 tsx）：
 *   $env:RATE_LIMIT_DISABLED="1"
 *   npx tsx scripts/verify/zero-downtime.ts --seed 200000 --probe-interval 200
 *
 * 说明：
 *   - 探针用真实 HTTP（不是调函数），才能证明"线上读路径一直 200 且命中数不降"；
 *   - 鉴权用测试桩注入 req.user（仅本脚本，不动生产代码），限流用 RATE_LIMIT_DISABLED 关闭。
 */

import express from 'express';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEsClientFromEnv } from '../../src/search/esClient.js';
import { buildIndexDefinition, SEARCH_INDEX, SEARCH_INDEX_ALIAS } from '../../src/search/indexDefinition.js';
import { IndexMigration } from '../../src/search/indexMigration.js';
import { configureSearchRouter, searchRouter } from '../../src/api/searchRouter.js';
import { errors } from '../../src/api/core.js';
import type { SearchSyncService } from '../../src/search/syncService.js';
import passport from '../../src/auth/passport.js';

// 本机没有 Redis 与业务库 api_session，用桩策略顶掉 'jwt'：验证目标是检索链路与 ES 行为，不是登录
(passport as unknown as { use: (name: string, strategy: unknown) => void }).use('jwt', {
  name: 'jwt',
  authenticate(this: { success: (user: unknown) => void }) {
    this.success({
      id: 'verify-bot',
      roles: ['SUPER_ADMIN'],
      permissions: ['route:line:query', 'route:line:update']
    });
  }
});

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, 'out');
const PORT = Number(process.env.VERIFY_PORT ?? 18099);

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const SEED_COUNT = Number(arg('seed', '200000'));
const PROBE_INTERVAL_MS = Number(arg('probe-interval', '200'));
const SEED_BATCH = 2000;

const CITIES: Array<[string, string]> = [
  ['丽江', '云南省'], ['大理', '云南省'], ['成都', '四川省'], ['九寨沟', '四川省'],
  ['西安', '陕西省'], ['杭州', '浙江省'], ['苏州', '江苏省'], ['桂林', '广西壮族自治区'],
  ['厦门', '福建省'], ['三亚', '海南省'], ['张家界', '湖南省'], ['拉萨', '西藏自治区']
];
const KINDS = ['route', 'poi', 'big'] as const;
const STYLES = ['亲子', '摄影', '徒步', '美食', '人文', '自驾', '温泉', '古镇'];

function makeDoc(i: number) {
  const [city, province] = CITIES[i % CITIES.length];
  const kind = KINDS[i % KINDS.length];
  const style = STYLES[i % STYLES.length];
  const title = `${city}${style}${i % 7 === 0 ? '古城' : '深度'}${(i % 30) + 1}日游`;
  return {
    id: `${kind}:${i}`,
    kind,
    title,
    city,
    province,
    intro: `${city}经典线路，含${style}主题体验，第 ${(i % 500) + 1} 号产品，适合${STYLES[(i + 3) % STYLES.length]}人群，含接送与讲解。`,
    price: 199 + (i % 40) * 50,
    tags: [style, city, kind],
    status: i % 11 === 0 ? 'OFF_SALE' : 'ON_SALE',
    agency_id: i % 3 === 0 ? `agency-${i % 17}` : undefined,
    ref_id: String(100000 + i),
    synced_at: new Date(Date.UTC(2026, 11, 13, 0, 0, 0)).toISOString()
  };
}

async function seed(es: ReturnType<typeof createEsClientFromEnv>) {
  const started = Date.now();
  let written = 0;
  for (let start = 0; start < SEED_COUNT; start += SEED_BATCH) {
    const lines: string[] = [];
    const end = Math.min(start + SEED_BATCH, SEED_COUNT);
    for (let i = start; i < end; i += 1) {
      const doc = makeDoc(i);
      lines.push(JSON.stringify({ index: { _index: SEARCH_INDEX, _id: doc.id } }));
      lines.push(JSON.stringify(doc));
    }
    await es.bulk(`${lines.join('\n')}\n`);
    written = end;
    if (written % 20000 === 0) process.stderr.write(`  seeded ${written}/${SEED_COUNT}\n`);
  }
  await es.refresh(SEARCH_INDEX);
  return { written, tookMs: Date.now() - started, count: await es.count(SEARCH_INDEX) };
}

interface ProbeRecord {
  at: string;
  ms: number;
  status: number;
  total: number | null;
  phase: string;
}

async function main() {
  process.env.RATE_LIMIT_DISABLED = '1';
  const es = createEsClientFromEnv();
  const ping = await es.ping();
  console.log(`[verify] ES 在线：${ping.cluster_name} / ${ping.status} / nodes=${ping.number_of_nodes}`);
  console.log(`[verify] 索引=${SEARCH_INDEX} 别名=${SEARCH_INDEX_ALIAS}`);

  let seedResult: { written: number; tookMs: number; count: number } | null = null;
  const exists = await es.indexExists(SEARCH_INDEX);
  if (!exists) {
    await es.createIndex(SEARCH_INDEX, buildIndexDefinition(SEARCH_INDEX, { includeAlias: true }));
    console.log(`[verify] 已建 ${SEARCH_INDEX} 并绑定别名 ${SEARCH_INDEX_ALIAS}，开始灌种子数据…`);
    seedResult = await seed(es);
    console.log(`[verify] 灌数完成：${seedResult.count} 条，用时 ${(seedResult.tookMs / 1000).toFixed(1)}s`);
  } else {
    const count = await es.count(SEARCH_INDEX);
    console.log(`[verify] ${SEARCH_INDEX} 已存在，${count} 条，跳过灌数`);
    seedResult = { written: 0, tookMs: 0, count };
  }

  // ---- 起真实 HTTP 服务：真实 searchRouter + 测试桩身份 ----
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { user: unknown }).user = {
      id: 'verify-bot',
      roles: ['admin'],
      permissions: ['route:line:query', 'route:line:update']
    };
    next();
  });
  configureSearchRouter({ es, sync: {} as SearchSyncService });
  app.use('/v1/search', searchRouter);
  app.use(errors); // 与 server.ts 同款全局错误处理
  const server = app.listen(PORT);
  await new Promise<void>((done) => server.once('listening', () => done()));
  console.log(`[verify] HTTP 探针目标 http://127.0.0.1:${PORT}/v1/search/query`);

  const records: ProbeRecord[] = [];
  let phase = 'before';
  let stop = false;
  const probeLoop = (async () => {
    while (!stop) {
      const started = Date.now();
      try {
        const response = await fetch(
          `http://127.0.0.1:${PORT}/v1/search/query?keyword=${encodeURIComponent('古城')}&size=1`
        );
        const body = (await response.json()) as { data?: { total?: number } };
        records.push({
          at: new Date().toISOString(),
          ms: Date.now() - started,
          status: response.status,
          total: body?.data?.total ?? null,
          phase
        });
      } catch {
        records.push({ at: new Date().toISOString(), ms: Date.now() - started, status: 0, total: null, phase });
      }
      await new Promise((done) => setTimeout(done, PROBE_INTERVAL_MS));
    }
  })();

  await new Promise((done) => setTimeout(done, 3000));
  phase = 'switching';

  const migration = new IndexMigration(es);
  let result: Awaited<ReturnType<IndexMigration['migrate']>> | null = null;
  let failure: string | null = null;
  try {
    result = await migration.migrate();
  } catch (error) {
    failure = (error as Error).message;
  }
  phase = 'after';
  await new Promise((done) => setTimeout(done, 2000));
  stop = true;
  await probeLoop;
  server.close();

  const total = records.length;
  const non200 = records.filter((r) => r.status !== 200);
  const zeroHit = records.filter((r) => r.status === 200 && (r.total ?? 0) === 0);
  const sorted = [...records].map((r) => r.ms).sort((a, b) => a - b);
  const p = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0;

  const summary = {
    es: ping,
    index: SEARCH_INDEX,
    alias: SEARCH_INDEX_ALIAS,
    seed: seedResult,
    probe: {
      total,
      intervalMs: PROBE_INTERVAL_MS,
      non200: non200.length,
      zeroHit: zeroHit.length,
      p50Ms: p(0.5),
      p95Ms: p(0.95),
      maxMs: sorted[sorted.length - 1] ?? 0,
      firstAt: records[0]?.at,
      lastAt: records[records.length - 1]?.at
    },
    migration: result,
    failure
  };

  mkdirSync(outDir, { recursive: true });
  writeFileSync(resolve(outDir, 'zero-downtime.json'), JSON.stringify(summary, null, 2), 'utf8');
  writeFileSync(resolve(outDir, 'zero-downtime-probes.json'), JSON.stringify(records, null, 2), 'utf8');

  const lines: string[] = [];
  lines.push(`# 0 停机索引迁移实测（${new Date().toISOString()}）`, '');
  lines.push(`- ES：${ping.cluster_name} ${ping.status}（nodes=${ping.number_of_nodes}）`);
  lines.push(`- 索引 / 别名：${SEARCH_INDEX} → ${SEARCH_INDEX_ALIAS}`);
  lines.push(`- 迁移前文档数：${seedResult?.count}`);
  lines.push(`- 探针：真实 HTTP 打 GET /v1/search/query?keyword=古城&size=1，间隔 ${PROBE_INTERVAL_MS}ms`, '');
  if (result) {
    lines.push('| # | 步骤 | 对象 | 耗时(ms) | 说明 |');
    lines.push('|---:|---|---|---:|---|');
    for (const step of result.steps) {
      lines.push(`| ${step.order} | ${step.action} | ${step.target} | ${step.tookMs} | ${step.detail} |`);
    }
    lines.push('');
    lines.push(`- 迁移总耗时：**${result.durationMs} ms**（${(result.durationMs / 1000).toFixed(2)}s）`);
    lines.push(`- ${result.from} → ${result.to}，切别名后经别名命中：${result.aliasDocCount}`);
  } else {
    lines.push(`- 迁移失败：${failure}`);
  }
  lines.push('');
  lines.push('| 探针指标 | 数值 |');
  lines.push('|---|---:|');
  lines.push(`| 总请求数 | ${summary.probe.total} |`);
  lines.push(`| 非 200 响应 | ${summary.probe.non200} |`);
  lines.push(`| 200 但命中 0 条 | ${summary.probe.zeroHit} |`);
  lines.push(`| P50 | ${summary.probe.p50Ms} ms |`);
  lines.push(`| P95 | ${summary.probe.p95Ms} ms |`);
  lines.push(`| 最大 | ${summary.probe.maxMs} ms |`);
  writeFileSync(resolve(outDir, 'zero-downtime.md'), lines.join('\n'), 'utf8');

  console.log(lines.join('\n'));
  console.log(`\n[verify] 结果已写入 ${outDir}`);
  process.exit(failure ? 1 : 0);
}

main().catch((error) => {
  console.error('[verify] 失败：', error);
  process.exit(1);
});
