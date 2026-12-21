/**
 * S6 · T5 出口判据回归：造 200 条行为 → 画像 → 推荐一致
 *
 * 覆盖：
 *   1) POST /v1/events 真投 count 条行为（期望 202）
 *   2) 用与 RecProfileJob 完全相同的权重表复算画像
 *   3) 写 Redis ZSET rec:profile:v2:{userId}（模拟 Flink sink，含 7 天 TTL）
 *   4) GET /v1/rec/home 比对：source=profile、顺序与分值一致
 *
 * 诚实标注：本机若无 Kafka/Flink，第 3 步是"等效替代"——
 *   它证明的是**画像 → 推荐出口**这一段（真的调接口），
 *   不能用来宣称"Flink 作业已跑通"。Flink 真跑见 flink/README.md 第 5 节。
 *
 * 用法（在 spro/ 根目录或任意目录执行）：
 *   node scripts/rec-e2e.mjs --token=<access token> --user=2 [--count=200] [--base=http://127.0.0.1:3001]
 * 退出码：0 全 PASS / 2 有不一致 / 1 参数或环境错误
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

// ioredis 装在 backend 下，这里从 backend/package.json 解析
const require = createRequire(new URL('../backend/package.json', import.meta.url));
const Redis = require('ioredis');

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v = 'true'] = a.replace(/^--/, '').split('=');
    return [k, v];
  })
);

const BASE = (args.base ?? 'http://127.0.0.1:3001').replace(/\/+$/, '');
const token = args.token;
const userId = String(args.user ?? '2');
const count = Number(args.count ?? 200);
if (!token) {
  console.error('用法: node scripts/rec-e2e.mjs --token=<access token> --user=<userId> [--count=200]');
  process.exit(1);
}

// ---- 与 RecProfileJob.weightOf 完全一致 ----
const WEIGHT = { impression: 0.2, click: 1.0, share: 2.0, like: 3.0, favorite: 4.0, order: 5.0 };
const dwellWeight = (s) => Math.min(5.0, Math.max(0.5, s / 10.0));
const PROFILE_KEY = `rec:profile:v2:${userId}`;
const TTL_SECONDS = 7 * 24 * 3600;
const SESSION_ID = `s6-e2e-${Date.now()}`;

// 期望偏好：21 最重、12 次之、11 最轻（均为在售商品）
const PREF = [
  { itemId: '21', share: 0.55 },
  { itemId: '12', share: 0.28 },
  { itemId: '11', share: 0.17 }
];

function pickItem() {
  const r = Math.random();
  let acc = 0;
  for (const p of PREF) {
    acc += p.share;
    if (r <= acc) return p.itemId;
  }
  return PREF[PREF.length - 1].itemId;
}

const TYPES = ['impression', 'click', 'dwell', 'like', 'share', 'favorite', 'order'];

function makeEvent() {
  const itemId = pickItem();
  const type = TYPES[Math.floor(Math.random() * TYPES.length)];
  // 严格对齐 eventsRouter 的 eventSchema（.strict()：不能多字段）
  const evt = { userId, itemType: 'product', itemId, eventType: type, ts: new Date().toISOString(), sessionId: SESSION_ID };
  if (type === 'dwell') evt.extra = { dwellSeconds: 5 + Math.floor(Math.random() * 40) };
  return evt;
}

const events = Array.from({ length: count }, makeEvent);

// ---------- 1) 投递到埋点入水口 ----------
let accepted = 0;
const statuses = new Set();
for (let i = 0; i < events.length; i += 50) {
  const batch = events.slice(i, i + 50);
  const res = await fetch(`${BASE}/v1/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(batch)
  });
  statuses.add(res.status);
  const body = await res.json().catch(() => ({}));
  accepted += body?.data?.accepted ?? 0;
}
console.log(`[1] POST /v1/events  ${count} 条 -> HTTP ${[...statuses].join('/')}  accepted=${accepted}`);

// ---------- 2) 用 Flink 同一套权重复算画像 ----------
const weightOf = (evt) =>
  evt.eventType === 'dwell' ? dwellWeight(evt.extra?.dwellSeconds ?? 10) : WEIGHT[evt.eventType] ?? 0;
const totals = new Map();
for (const evt of events) {
  const w = weightOf(evt);
  if (w <= 0) continue;
  totals.set(evt.itemId, (totals.get(evt.itemId) ?? 0) + w);
}
const expected = [...totals.entries()]
  .map(([itemId, score]) => ({ itemId, score: Math.round(score * 100) / 100 }))
  .sort((a, b) => b.score - a.score);
console.log('[2] 复算画像（与 RecProfileJob 同权重）:', JSON.stringify(expected));

// ---------- 3) 写入 Redis ZSET（模拟 Flink sink） ----------
const envText = (() => {
  try {
    return readFileSync(new URL('../backend/.env', import.meta.url), 'utf8');
  } catch {
    return '';
  }
})();
const pick = (k, d) => (envText.match(new RegExp(`^${k}=(.+)$`, 'm'))?.[1] ?? d).trim();
const redis = new Redis({
  host: pick('REDIS_HOST', '127.0.0.1'),
  port: Number(pick('REDIS_PORT', '6379')),
  password: pick('REDIS_PASSWORD', '') || undefined,
  db: Number(pick('REDIS_DB', '0'))
});
const prefix = pick('REDIS_KEY_PREFIX', '');
await redis.del(prefix + PROFILE_KEY);
for (const { itemId, score } of expected) await redis.zadd(prefix + PROFILE_KEY, score, itemId);
await redis.expire(prefix + PROFILE_KEY, TTL_SECONDS);
const zset = await redis.zrevrange(prefix + PROFILE_KEY, 0, -1, 'WITHSCORES');
console.log(`[3] Redis ${prefix}${PROFILE_KEY} -> ${JSON.stringify(zset)}  TTL=${await redis.ttl(prefix + PROFILE_KEY)}s`);

// ---------- 4) 调推荐接口比对 ----------
const recRes = await fetch(`${BASE}/v1/rec/home`, { headers: { Authorization: `Bearer ${token}` } });
const recBody = await recRes.json();
const data = recBody?.data ?? {};
const got = (data.items ?? []).map((it) => ({ itemId: it.itemId, score: it.score, title: it.title, reason: it.reason }));
console.log(`[4] GET /v1/rec/home -> HTTP ${recRes.status}  source=${data.source}  count=${data.count}`);
for (const it of got) console.log(`      ${it.itemId}  score=${it.score}  ${it.title}  (${it.reason})`);

const profileOrder = got.filter((g) => expected.some((e) => e.itemId === g.itemId)).map((g) => g.itemId);
const expectedOrder = expected.filter((e) => got.some((g) => g.itemId === e.itemId)).map((e) => e.itemId);
const sourceOk = data.source === 'profile';
const orderOk = JSON.stringify(profileOrder) === JSON.stringify(expectedOrder);
const scoreOk = got.every((g) => {
  const e = expected.find((x) => x.itemId === g.itemId);
  return !e || Math.abs(Number(g.score) - e.score) < 0.01;
});

console.log('');
console.log(`  画像来源 source=profile : ${sourceOk ? 'PASS' : 'FAIL (' + data.source + ')'}`);
console.log(`  推荐顺序与画像一致      : ${orderOk ? 'PASS' : 'FAIL'}`);
console.log(`  分值一致                : ${scoreOk ? 'PASS' : 'FAIL'}`);
const pass = sourceOk && orderOk && scoreOk;
console.log(`  出口判据（造 ${count} 条行为后画像与推荐一致）: ${pass ? 'PASS' : 'FAIL'}`);

await redis.quit();
process.exit(pass ? 0 : 2);
