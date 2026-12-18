/**
 * 通用 HTTP 压测器（零依赖，node 直接跑，绕开本机 esbuild 被拦的坑）
 *
 * 单组用法：
 *   node scripts/perf/bench.mjs --url http://127.0.0.1:3001/v1/health --conn 50 --dur 15 --label A-health
 * 全套用法：
 *   node scripts/perf/bench.mjs --all --conn 50 --dur 15
 *
 * 产物：docs/reports/perf/RESULT-<时间戳>.json + 同名的 .md 表格
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const OUT_DIR = resolve(ROOT, 'docs', 'reports', 'perf');
const env = (k, d) => process.env[k] ?? d;
const arg = (name, d) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : d;
};

/** 跑一组：并发 conn 个 worker，持续 durSec 秒 */
async function runCase({ label, url, conn = 50, durSec = 15, headers = {} }) {
  // 先探活：连不上就跳过，不让整场压测崩掉（例如 nginx 8088 没起）
  try {
    const probe = await fetch(url, { headers, signal: AbortSignal.timeout(2000) });
    await probe.arrayBuffer();
  } catch (e) {
    return { label, url, skipped: true, reason: `探活失败（服务未启动？）：${e?.cause?.code ?? e?.message ?? e}` };
  }

  const latencies = [];
  const status = {};
  let total = 0;
  let errors = 0;
  const deadline = Date.now() + durSec * 1000;

  const worker = async () => {
    while (Date.now() < deadline) {
      const t0 = performance.now();
      try {
        const res = await fetch(url, { headers });
        await res.arrayBuffer(); // 读完响应体，否则连接复用会失真
        latencies.push(performance.now() - t0);
        total += 1;
        status[res.status] = (status[res.status] || 0) + 1;
      } catch {
        total += 1;
        errors += 1;
      }
    }
  };
  await Promise.all(Array.from({ length: conn }, worker));

  latencies.sort((a, b) => a - b);
  const q = (p) => latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * p))] || 0;
  const ok2xx = Object.entries(status)
    .filter(([code]) => code.startsWith('2'))
    .reduce((sum, [, n]) => sum + n, 0);
  const sum = latencies.reduce((s, v) => s + v, 0);

  return {
    label, url, conn, durSec, total,
    rps: +(total / durSec).toFixed(1),
    ok2xx, errors, status,
    avgMs: +(sum / Math.max(1, latencies.length)).toFixed(2),
    p50Ms: +q(0.5).toFixed(2),
    p95Ms: +q(0.95).toFixed(2),
    p99Ms: +q(0.99).toFixed(2),
    maxMs: +(latencies.at(-1) || 0).toFixed(2),
    at: new Date().toISOString()
  };
}

function toMarkdown(results) {
  const rows = results.map((r) => {
    if (r.skipped) return `| ${r.label} | 跳过 | - | - | - | - | - | - | ${r.reason} |`;
    const okRate = ((r.ok2xx / Math.max(1, r.total)) * 100).toFixed(2);
    return `| ${r.label} | ${r.conn} | ${r.durSec}s | ${r.rps} | ${r.avgMs} | ${r.p50Ms} | ${r.p95Ms} | ${r.p99Ms} | ${r.maxMs} | ${okRate}% | ${r.errors} |`;
  });
  return [
    '# 性能测试结果（自动生成）',
    '',
    `生成时间：${new Date().toISOString()}`,
    '',
    '| 组 | 并发 | 时长 | RPS | 平均ms | p50ms | p95ms | p99ms | maxms | 2xx率 | 错误 |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...rows,
    '',
    '> 状态码分布见同名 `.json` 的 `status` 字段。',
    ''
  ].join('\n');
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const conn = Number(arg('conn', env('PERF_CONN', '50')));
  const dur = Number(arg('dur', env('PERF_DUR', '15')));
  const stamp = Date.now();

  // --url 单组模式优先；否则跑默认三组（--all 或无任何参数）
  const urlArg = arg('url', '');
  let CASES;
  if (urlArg) {
    CASES = [{ label: arg('label', 'S-single'), url: urlArg }];
  } else {
    CASES = [
      { label: 'A-health-直连基线', url: env('PERF_HEALTH_URL', 'http://127.0.0.1:3001/v1/health') },
      { label: 'B-routes-带DB业务', url: env('PERF_ROUTES_URL', 'http://127.0.0.1:3001/v1/routes?page=1&size=3') },
      { label: 'C-health-经Nginx限流', url: env('PERF_NGINX_URL', 'http://127.0.0.1:8088/v1/health') }
    ];
  }

  const results = [];
  for (const c of CASES) {
    process.stdout.write(`\n> ${c.label}  ${c.url}\n`);
    const r = await runCase({ ...c, conn, durSec: dur });
    results.push(r);
    if (r.skipped) {
      process.stdout.write(`  [skip] ${r.reason}\n`);
    } else {
      process.stdout.write(`  [ok] RPS=${r.rps}  avg=${r.avgMs}ms  p99=${r.p99Ms}ms  2xx=${r.ok2xx}  err=${r.errors}\n`);
    }
  }

  const jsonPath = resolve(OUT_DIR, `RESULT-${stamp}.json`);
  const mdPath = resolve(OUT_DIR, `RESULT-${stamp}.md`);
  writeFileSync(jsonPath, JSON.stringify(results, null, 2));
  writeFileSync(mdPath, toMarkdown(results));
  process.stdout.write(`\n结果已写入：\n  ${jsonPath}\n  ${mdPath}\n`);
}

// 只有被直接执行时才跑 main（被 import 时可复用 runCase）
const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}

export { runCase };
