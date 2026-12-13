/**
 * S5 —— ES 停机 503 降级「真跑」验收脚本
 *
 * 做什么：起真实 Express + 真实 searchRouter，按固定间隔持续打 GET /v1/search/query，
 *        期间由外部把 ES 进程停掉（本脚本不负责停 ES），记录每次响应的状态码与错误体。
 *
 * 用法（backend 目录下）：
 *   $env:RATE_LIMIT_DISABLED="1"
 *   npx tsx scripts/verify/es-down-503.ts --seconds 75
 *
 * 期望：ES 停掉前 200；停掉后 503（或 504 超时，取决于连接拒绝/超时）。
 * 输出：backend/scripts/verify/out/es-down-503.json / .md
 */

import express from 'express';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEsClientFromEnv } from '../../src/search/esClient.js';
import { configureSearchRouter, searchRouter } from '../../src/api/searchRouter.js';
import { errors } from '../../src/api/core.js';
import type { SearchSyncService } from '../../src/search/syncService.js';
import passport from '../../src/auth/passport.js';

// 本机没有 Redis 与业务库 api_session，用桩策略顶掉 'jwt'：验证目标是停机降级，不是登录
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
const PORT = Number(process.env.VERIFY_503_PORT ?? 18100);

const argv = process.argv;
const secondsIndex = argv.indexOf('--seconds');
const SECONDS = secondsIndex >= 0 ? Number(argv[secondsIndex + 1]) : 60;
const INTERVAL = Number(process.env.VERIFY_503_INTERVAL ?? 1000);

async function main() {
  process.env.RATE_LIMIT_DISABLED = '1';
  const es = createEsClientFromEnv();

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
  app.use(errors); // 与 server.ts 同款全局错误处理，否则 503 会退回 Express 默认 HTML 错误页
  const server = app.listen(PORT);
  await new Promise<void>((done) => server.once('listening', () => done()));

  const records: Array<{ at: string; ms: number; status: number; code?: string; message?: string }> = [];
  const deadline = Date.now() + SECONDS * 1000;
  while (Date.now() < deadline) {
    const started = Date.now();
    try {
      const response = await fetch(
        `http://127.0.0.1:${PORT}/v1/search/query?keyword=${encodeURIComponent('古城')}&size=1`
      );
      const text = await response.text();
      let code: string | undefined;
      let message: string | undefined;
      try {
        const body = JSON.parse(text) as {
          code?: string;
          message?: string;
          error?: { code?: string; message?: string };
        };
        code = body.code ?? body.error?.code;
        message = body.message ?? body.error?.message;
      } catch {
        message = text.slice(0, 120);
      }
      records.push({ at: new Date().toISOString(), ms: Date.now() - started, status: response.status, code, message });
      process.stderr.write(`  ${response.status} ${code ?? ''} ${Date.now() - started}ms\n`);
    } catch (error) {
      records.push({
        at: new Date().toISOString(),
        ms: Date.now() - started,
        status: 0,
        message: (error as Error).message
      });
    }
    await new Promise((done) => setTimeout(done, INTERVAL));
  }
  server.close();

  const ok = records.filter((r) => r.status === 200);
  const unavailable = records.filter((r) => r.status === 503);
  const other = records.filter((r) => r.status !== 200 && r.status !== 503);

  const summary = {
    finishedAt: new Date().toISOString(),
    esNode: process.env.ES_NODE ?? 'http://127.0.0.1:9200',
    total: records.length,
    ok: ok.length,
    unavailable: unavailable.length,
    other: other.map((r) => ({ status: r.status, code: r.code, message: r.message })),
    firstError: unavailable[0] ?? null,
    statusSequence: records.map((r) => r.status)
  };
  mkdirSync(outDir, { recursive: true });
  writeFileSync(resolve(outDir, 'es-down-503.json'), JSON.stringify({ summary, records }, null, 2), 'utf8');

  const lines = [
    '# ES 停机 503 降级实测',
    '',
    `- 结束时间：${summary.finishedAt}`,
    `- 探针：GET /v1/search/query，间隔 ${INTERVAL}ms，共 ${summary.total} 次`,
    `- 200（ES 在线）：${summary.ok} 次`,
    `- 503（ES 停机降级）：${summary.unavailable} 次`,
    `- 其它状态：${summary.other.length} 次 ${JSON.stringify(summary.other.slice(0, 3))}`,
    '',
    summary.firstError ? `- 首个 503 响应体：\`${JSON.stringify(summary.firstError)}\`` : '- 未观察到 503',
    '',
    `- 状态序列：${summary.statusSequence.join(',')}`
  ];
  writeFileSync(resolve(outDir, 'es-down-503.md'), lines.join('\n'), 'utf8');
  console.log(lines.join('\n'));
  console.log(`\n[verify] 结果已写入 ${outDir}`);
  process.exit(ok.length > 0 && unavailable.length > 0 ? 0 : 1);
}

main().catch((error) => {
  console.error('[verify] 失败：', error);
  process.exit(1);
});
