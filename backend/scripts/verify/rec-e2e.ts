/**
 * S5 —— 实时推荐链路「真跑」验收脚本（Kafka → Flink → Redis → API）
 *
 * 做什么（全部真实组件，不 mock）：
 *   1. 起真实 Express，挂真实 eventsRouter（真 Kafka producer）与 recRouter；
 *   2. 通过 POST /v1/events 投 200 条埋点 → 真 Kafka topic rec.events；
 *   3. 等外部已启动的 Flink 作业（RecProfileJob）跑完窗口写入 Redis；
 *   4. 断言 Redis 里 rec:profile:v2:7 / rec:hot / rec:job:last_window / rec:job:events；
 *   5. 断言 GET /v1/rec/home 返回 source=profile（画像命中），GET /v1/rec/health ok=true。
 *
 * 前置：Kafka(9092)、Redis(6379)、MySQL(3307, travel_agent_db.travel_product)、Flink 作业均在跑。
 *
 * 用法（backend 目录下）：
 *   $env:RATE_LIMIT_DISABLED="1"; $env:DB_PORT="3307"
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/verify/rec-e2e.ts
 *
 * 输出：backend/scripts/verify/out/rec-e2e.json / rec-e2e.md
 */

process.env.RATE_LIMIT_DISABLED = '1';

import express from 'express';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eventsRouter } from '../../src/api/eventsRouter.js';
import { recRouter } from '../../src/api/recRouter.js';
import { errors } from '../../src/api/core.js';
import { getRedis, redisKey } from '../../src/db/redis.js';
import passport from '../../src/auth/passport.js';

const USER_ID = Number(process.env.VERIFY_USER_ID ?? '7');

// 本机没有可用的 api_session，用桩策略顶掉 'jwt'（同 zero-downtime.ts 的做法）
(passport as unknown as { use: (name: string, strategy: unknown) => void }).use('jwt', {
  name: 'jwt',
  authenticate(this: { success: (user: unknown) => void }) {
    this.success({ id: USER_ID, roles: ['SUPER_ADMIN'], permissions: ['route:line:query'] });
  }
});

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, 'out');
const PORT = Number(process.env.VERIFY_REC_PORT ?? '18200');
const BASE = `http://127.0.0.1:${PORT}`;

const argv = process.argv;
const argOf = (flag: string, fallback: number): number => {
  const i = argv.indexOf(flag);
  return i >= 0 ? Number(argv[i + 1]) : fallback;
};
const TOTAL_EVENTS = argOf('--events', 200);
const WAIT_SECONDS = argOf('--wait', 150);
// 证据文件名前缀：mini cluster 用默认值，真集群跑用 --out rec-e2e-cluster 以免互相覆盖
const OUT_NAME = (() => {
  const i = argv.indexOf('--out');
  return i >= 0 && argv[i + 1] ? argv[i + 1] : 'rec-e2e';
})();

type AnyJson = Record<string, unknown>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 造埋点：itemId 集中在 1/2/3（用来验证画像排序），其余分散到 4–12 */
function buildEvents(): AnyJson[] {
  const hotBias = [1, 1, 1, 2, 2, 3];
  const types: Array<[string, number]> = [
    ['click', 1],
    ['impression', 1],
    ['dwell', 1],
    ['share', 1],
    ['like', 1],
    ['favorite', 1],
    ['order', 1]
  ];
  const events: AnyJson[] = [];
  for (let i = 0; i < TOTAL_EVENTS; i += 1) {
    const itemId = i % 3 === 0 ? String(hotBias[i % hotBias.length]) : String(4 + (i % 9));
    const [eventType] = types[i % types.length];
    events.push({
      userId: String(USER_ID),
      itemType: 'travel_product',
      itemId,
      eventType,
      ts: new Date().toISOString(),
      sessionId: `verify-${Math.floor(i / 50)}`,
      extra: eventType === 'dwell' ? { dwellSeconds: 8 } : undefined
    });
  }
  return events.map((e) => (e.extra ? e : { ...e, extra: undefined }));
}

async function postJson(path: string, body: unknown): Promise<{ status: number; json: AnyJson }> {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer verify-token' },
    body: JSON.stringify(body)
  });
  const text = await res.text();
  let json: AnyJson = {};
  try {
    json = JSON.parse(text) as AnyJson;
  } catch {
    json = { raw: text.slice(0, 300) };
  }
  return { status: res.status, json };
}

async function getJson(path: string): Promise<{ status: number; json: AnyJson }> {
  const res = await fetch(`${BASE}${path}`, { headers: { Authorization: 'Bearer verify-token' } });
  const text = await res.text();
  return { status: res.status, json: JSON.parse(text) as AnyJson };
}

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/v1', eventsRouter);
  app.use('/v1', recRouter);
  app.use(errors);
  const server = app.listen(PORT);
  await new Promise<void>((done) => server.once('listening', () => done()));
  console.log(`[rec-e2e] harness listening on ${BASE}`);

  const redis = getRedis();
  await sleep(800);

  // 0) 清掉上一轮残留，保证"从 0 到有"可观测
  if (redis) {
    await redis.del(
      redisKey(`rec:profile:v2:${USER_ID}`),
      redisKey('rec:hot'),
      redisKey('rec:job:last_window'),
      redisKey('rec:job:events')
    );
  }

  // 1) 投埋点（每批 50 条，与接口上限一致）
  const events = buildEvents();
  const batches: Array<{ size: number; status: number; ms: number }> = [];
  for (let i = 0; i < events.length; i += 50) {
    const batch = events.slice(i, i + 50);
    const started = Date.now();
    const r = await postJson('/v1/events', batch);
    batches.push({ size: batch.length, status: r.status, ms: Date.now() - started });
    if (r.status !== 202) {
      throw new Error(`POST /v1/events 失败：${r.status} ${JSON.stringify(r.json).slice(0, 200)}`);
    }
  }
  console.log(`[rec-e2e] 已投 ${events.length} 条埋点，批次数 ${batches.length}`);

  // 2) 等 Flink 窗口触发并写 Redis（心跳先到，画像窗口更长）
  const deadline = Date.now() + WAIT_SECONDS * 1000;
  let lastHealth: AnyJson = {};
  let healthMs: number | null = null;
  let home: AnyJson = {};
  let readyAt: string | null = null;
  while (Date.now() < deadline) {
    const started = Date.now();
    const healthRes = await getJson('/v1/rec/health');
    lastHealth = healthRes.json;
    const data = (lastHealth.data ?? {}) as AnyJson;
    if (Number(data.events ?? 0) > 0 && healthMs === null) healthMs = Date.now() - started;

    const homeRes = await getJson('/v1/rec/home');
    home = homeRes.json;
    const homeData = (home.data ?? {}) as AnyJson;
    // 三个条件同时成立才算链路齐活：画像命中 + 心跳有事件数 + 热门榜有成员
    const allReady =
      String(homeData.source) === 'profile' &&
      Number(data.events ?? 0) > 0 &&
      Number(data.hot_count ?? 0) > 0;
    if (allReady) {
      readyAt = new Date().toISOString();
      break;
    }
    await sleep(2000);
  }

  // 3) Redis 侧直接取证
  let redisSnapshot: AnyJson = { available: false };
  if (redis) {
    const [profileFlat, hotFlat, lastWindow, eventsCount] = await Promise.all([
      redis.zrevrange(redisKey(`rec:profile:v2:${USER_ID}`), 0, 9, 'WITHSCORES'),
      redis.zrevrange(redisKey('rec:hot'), 0, 9, 'WITHSCORES'),
      redis.get(redisKey('rec:job:last_window')),
      redis.get(redisKey('rec:job:events'))
    ]);
    const toPairs = (flat: string[]) => {
      const pairs: Array<{ itemId: string; score: number }> = [];
      for (let i = 0; i < flat.length; i += 2) pairs.push({ itemId: flat[i], score: Number(flat[i + 1]) });
      return pairs;
    };
    redisSnapshot = {
      available: true,
      profile: toPairs(profileFlat),
      hot: toPairs(hotFlat),
      lastWindowMs: Number(lastWindow ?? 0) || null,
      eventsCounter: Number(eventsCount ?? 0) || 0,
      hotKeyTtl: await redis.ttl(redisKey('rec:hot'))
    };
  }

  const healthData = (lastHealth.data ?? {}) as AnyJson;
  const homeData = (home.data ?? {}) as AnyJson;
  const items = (homeData.items ?? []) as Array<Record<string, unknown>>;

  const profileItems = items.filter((i) => i.reason !== '热门推荐');
  const hotItems = items.filter((i) => i.reason === '热门推荐');
  const ranksContinuous = hotItems.every((i, idx) => Number(i.rank) === idx + 1);

  const checks = {
    eventsAccepted: batches.every((b) => b.status === 202),
    flinkHeartbeatWritten: Number(healthData.events ?? 0) > 0,
    // 作业从 earliest 开始消费，历史批次也算在内，所以判定"不少于本次投递量"
    flinkProcessedAllEvents: Number(healthData.events ?? 0) >= TOTAL_EVENTS,
    profileKeyInRedis: Boolean(redisSnapshot.available) && (redisSnapshot.profile as unknown[]).length > 0,
    hotKeyInRedis: Boolean(redisSnapshot.available) && (redisSnapshot.hot as unknown[]).length > 0,
    hotKeyHasTtl: Number(redisSnapshot.hotKeyTtl ?? -1) > 0,
    homeSourceIsProfile: String(homeData.source) === 'profile',
    homeHasProfileReason: profileItems.length > 0,
    hotRankContinuous: hotItems.length === 0 ? true : ranksContinuous,
    healthOk: healthData.ok === true
  };
  const passed = Object.values(checks).every(Boolean);

  const report = {
    generatedAt: new Date().toISOString(),
    env: {
      kafka: process.env.KAFKA_BROKERS ?? '127.0.0.1:9092',
      redis: `${process.env.REDIS_HOST ?? '127.0.0.1'}:${process.env.REDIS_PORT ?? 6379}`,
      db: `127.0.0.1:${process.env.DB_PORT ?? 3306}`,
      userId: USER_ID,
      totalEvents: TOTAL_EVENTS,
      waitsSeconds: WAIT_SECONDS
    },
    produce: { batches, totalAccepted: batches.reduce((s, b) => s + b.size, 0) },
    firstProfileReadyAt: readyAt,
    healthLatencyMs: healthMs,
    health: lastHealth,
    home: {
      source: homeData.source,
      count: homeData.count,
      profileItems,
      hotItems: hotItems.slice(0, 6)
    },
    redis: redisSnapshot,
    checks,
    passed
  };

  mkdirSync(outDir, { recursive: true });
  writeFileSync(resolve(outDir, `${OUT_NAME}.json`), `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  const yn = (v: boolean) => (v ? 'PASS' : 'FAIL');
  const md: string[] = [];
  md.push('# S5 · 实时推荐链路实测（Kafka → Flink → Redis → API）');
  md.push('');
  md.push(`- 时间：${report.generatedAt}`);
  md.push(`- 环境：Kafka ${report.env.kafka} / Redis ${report.env.redis} / MySQL ${report.env.db}`);
  md.push(`- 投递埋点：${TOTAL_EVENTS} 条（用户 ${USER_ID}），${batches.length} 批，全部 202`);
  md.push(`- 画像首次命中：${readyAt ?? '未在等待窗口内出现'}`);
  md.push('');
  md.push('## 检查项');
  md.push('');
  md.push('| 检查项 | 结果 |');
  md.push('|---|---|');
  for (const [k, v] of Object.entries(checks)) md.push(`| ${k} | ${yn(Boolean(v))} |`);
  md.push('');
  md.push('## Redis 取证');
  md.push('');
  md.push('| key | 内容（前 10） |');
  md.push('|---|---|');
  const fmt = (pairs: Array<{ itemId: string; score: number }>) =>
    pairs.map((p) => `${p.itemId}=${p.score}`).join(', ') || '(空)';
  md.push(`| rec:profile:v2:${USER_ID} | ${fmt((redisSnapshot.profile ?? []) as never)} |`);
  md.push(`| rec:hot | ${fmt((redisSnapshot.hot ?? []) as never)} |`);
  md.push(`| rec:job:last_window | ${String(redisSnapshot.lastWindowMs ?? '(空)')} |`);
  md.push(`| rec:job:events | ${String(redisSnapshot.eventsCounter ?? 0)} |`);
  md.push(`| rec:hot TTL(s) | ${String(redisSnapshot.hotKeyTtl ?? -1)} |`);
  md.push('');
  md.push('## 接口返回');
  md.push('');
  md.push('```json');
  md.push(JSON.stringify({ health: lastHealth, home: { source: homeData.source, count: homeData.count, items: items.slice(0, 6) } }, null, 2));
  md.push('```');
  md.push('');
  md.push(`**总判定：${passed ? 'PASS' : 'FAIL'}**`);
  writeFileSync(resolve(outDir, `${OUT_NAME}.md`), `${md.join('\n')}\n`, 'utf8');

  console.log(`[rec-e2e] ${passed ? 'PASS' : 'FAIL'}`);
  console.log(JSON.stringify(checks, null, 2));
  server.close();
  if (redis) redis.disconnect();
  process.exit(passed ? 0 : 1);
}

main().catch((error) => {
  console.error('[rec-e2e] 异常：', error);
  process.exit(2);
});
