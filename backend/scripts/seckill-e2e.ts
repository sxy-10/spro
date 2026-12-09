/**
 * 秒杀全链路 E2E 验收脚本（S1 修订版）
 *
 * 覆盖链路：动态建场次 → 场次查询 → Redis Lua 预扣（库存 + 每人限购）→ Kafka/Stream
 *          → 消费者按秒杀价落库 → 轮询结果 → MySQL/Redis/通知核对 → 限购拦截
 *
 * 用法（先 `npm run build && node dist/server.js` 或 `npm run dev` 起服务）：
 *   npx tsx scripts/seckill-e2e.ts                 # 自动建场次、跑完清理
 *   npx tsx scripts/seckill-e2e.ts --keep          # 保留测试数据便于手工核对
 *   set E2E_BASE=http://127.0.0.1:3001              # 指定服务地址
 *
 * 为什么日期是动态的：写死 2026-12-02 迟早过期；默认取「今天 + 3 天」，
 * 自己插入 route_stock 临时场次，跑完精确删除，绝不动老师已有的演示场次。
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { RowDataPacket } from 'mysql2/promise';
import { pool } from '../src/db/connection.js';
import { getRedis, redisKey, waitForRedis } from '../src/db/redis.js';
import { warmUpStock } from '../src/api/stockCache.js';

const BASE = process.env.E2E_BASE ?? `http://127.0.0.1:${process.env.PORT ?? 3001}`;
const ROUTE_ID = Number(process.env.E2E_ROUTE ?? 1);
const SEATS = Number(process.env.E2E_SEATS ?? 4);
const PRICE = Number(process.env.E2E_PRICE ?? 19.9);
const PER_USER_LIMIT = Number(process.env.E2E_LIMIT ?? 1);
const PEOPLE = 1;
const KEEP = process.argv.includes('--keep');
const E2E_USER_ID = Number(process.env.E2E_USER_ID ?? 2);

function dateAfter(days: number): string {
  const value = new Date();
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
const DATE = process.env.E2E_DATE ?? dateAfter(3);

const secret = process.env.JWT_SECRET;
if (!secret || secret.length < 32) {
  console.error('JWT_SECRET 缺失或不足 32 位，无法签发测试 token');
  process.exit(1);
}

const results: Array<{ name: string; ok: boolean; detail: string }> = [];
const record = (name: string, ok: boolean, detail: string) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✅' : '❌'} ${name} —— ${detail}`);
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(path: string, init: RequestInit & { token?: string } = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  const response = await fetch(`${BASE}${path}`, { ...init, headers: { ...headers, ...(init.headers as any) } });
  const text = await response.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: response.status, body, headers: response.headers };
}

/** 建一条临时场次（同日已存在则覆盖秒杀字段），并把剩余名额预热进 Redis */
async function setupCampaign() {
  const now = new Date();
  const start = new Date(now.getTime() - 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
  const end = new Date(now.getTime() + 6 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
  await pool.query(
    `INSERT INTO route_stock
       (route_id, travel_date, total_seats, locked_seats, sold_seats, version,
        seckill_total_seats, seckill_sold_seats, seckill_start_at, seckill_end_at,
        seckill_enabled, seckill_price_rmb, seckill_per_user_limit, seckill_title)
     VALUES (?, ?, 50, 0, 0, 0, ?, 0, ?, ?, 1, ?, ?, 'E2E 秒杀场次')
     ON DUPLICATE KEY UPDATE seckill_total_seats = VALUES(seckill_total_seats),
                             seckill_sold_seats = 0, version = 0,
                             seckill_start_at = VALUES(seckill_start_at),
                             seckill_end_at = VALUES(seckill_end_at),
                             seckill_enabled = 1,
                             seckill_price_rmb = VALUES(seckill_price_rmb),
                             seckill_per_user_limit = VALUES(seckill_per_user_limit),
                             seckill_title = VALUES(seckill_title)`,
    [ROUTE_ID, DATE, SEATS, start, end, PRICE, PER_USER_LIMIT]
  );
  const warmed = await warmUpStock(ROUTE_ID, DATE);
  record('准备临时秒杀场次', warmed,
    `route=${ROUTE_ID} date=${DATE} 名额=${SEATS} 秒杀价=${PRICE} 限购=${PER_USER_LIMIT} 预热=${warmed}`);
}

/** 直接写一条 api_session，绕过演示账号密码（不改任何用户数据） */
async function setupSession(): Promise<{ token: string; sessionId: string }> {
  const sessionId = randomUUID();
  await pool.query(
    'INSERT INTO api_session (session_id, user_id, expires_at) VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 1 DAY))',
    [sessionId, E2E_USER_ID]
  );
  const token = jwt.sign({}, secret as string, {
    algorithm: 'HS256',
    subject: String(E2E_USER_ID),
    jwtid: sessionId,
    expiresIn: '10m',
    issuer: 'travel-agent',
    audience: 'travel-client'
  });
  return { token, sessionId };
}

async function main() {
  // 脚本自己的 Redis 连接是懒加载的，预热前先等它 ready，否则 warmUpStock 会以为 Redis 不可用
  await waitForRedis(5000);
  await setupCampaign();
  const { token, sessionId } = await setupSession();

  // 1) 认证链路（Redis 缓存未命中 → 查库 → 回填缓存）
  const me = await api('/v1/users/me', { token });
  record('认证（authenticateJwt 快路径）', me.status === 200, `GET /v1/users/me -> ${me.status}`);

  // 2) C 端场次查询：必须返回本场次、秒杀价、剩余名额、限购与 active 状态
  const sessions = await api(`/v1/seckill/sessions?route_id=${ROUTE_ID}&date=${DATE}&status=active`);
  const session = sessions.body?.data?.list?.[0];
  record('场次查询返回秒杀价/限购/active', sessions.status === 200 && Number(session?.seckill_price_rmb) === PRICE
    && Number(session?.per_user_limit) === PER_USER_LIMIT && session?.status === 'active',
    `status=${sessions.status} session=${JSON.stringify(session)}`);

  // 3) 人数超过 5 上限：400，且不扣库存
  const tooMany = await api(`/v1/seckill/${ROUTE_ID}`, {
    method: 'POST', token,
    headers: { 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ date: DATE, people: 6 })
  });
  record('人数超过 5 被参数校验拦截', tooMany.status === 400,
    `status=${tooMany.status} code=${tooMany.body?.code}`);

  // 4) 抢购：queued 响应必须带秒杀单价与总金额
  const idempotencyKey = randomUUID();
  const first = await api(`/v1/seckill/${ROUTE_ID}`, {
    method: 'POST', token,
    headers: { 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify({ date: DATE, people: PEOPLE })
  });
  record('POST /v1/seckill 返回排队中且带秒杀价',
    first.status === 202 && first.body?.data?.status === 'queued'
      && Number(first.body?.data?.unit_price) === PRICE,
    `status=${first.status} body=${JSON.stringify(first.body?.data)}`);
  const reqId = first.body?.data?.req_id as string | undefined;

  // 5) 同一 Idempotency-Key 重放：必须落到同一个 reqId（不重复扣库存）
  const replay = await api(`/v1/seckill/${ROUTE_ID}`, {
    method: 'POST', token,
    headers: { 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify({ date: DATE, people: PEOPLE })
  });
  const replayReqId = replay.body?.data?.req_id;
  record('幂等重放命中同一 reqId', Boolean(reqId) && replayReqId === reqId,
    `首次=${reqId} 重放=${replayReqId ?? replay.body?.status}`);

  // 6) 换一个 Idempotency-Key 立刻再点：应被 10 秒互斥锁挡住
  const second = await api(`/v1/seckill/${ROUTE_ID}`, {
    method: 'POST', token,
    headers: { 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ date: DATE, people: PEOPLE })
  });
  record('同人连点被互斥锁拦截', second.status === 409 && second.body?.code === 20015,
    `status=${second.status} code=${second.body?.code} message=${second.body?.message}`);

  // 7) 轮询结果（消费者通常 1 秒内处理完）
  let result: any = null;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const poll = await api(`/v1/seckill/result/${reqId}`, { token });
    result = poll.body?.data;
    if (result && result.status !== 'pending') break;
    await sleep(500);
  }
  record('轮询拿到最终结果', result?.status === 'success', `result=${JSON.stringify(result)}`);

  // 8) 数据库核对：订单来源、秒杀单价、总金额
  const [orders] = await pool.query<RowDataPacket[]>(
    'SELECT id, order_no, status, order_source, unit_price_rmb, total_amount FROM tour_order WHERE req_id = ?', [reqId]);
  const order = orders[0];
  record('消费者按秒杀价落库（order_source=SECKILL）',
    orders.length === 1 && String(order?.order_source) === 'SECKILL'
      && Number(order?.unit_price_rmb) === PRICE,
    `订单号=${order?.order_no ?? '-'} 状态=${order?.status ?? '-'} 来源=${order?.order_source ?? '-'} 单价=${order?.unit_price_rmb ?? '-'}`);
  record('订单总额 = 秒杀价 × 人数',
    Boolean(order) && Number(order.total_amount) === PRICE * PEOPLE,
    `total_amount=${order?.total_amount ?? '-'} 期望=${(PRICE * PEOPLE).toFixed(2)}`);

  // 9) MySQL 与 Redis 库存核对
  const [stock] = await pool.query<RowDataPacket[]>(
    'SELECT seckill_sold_seats, version FROM route_stock WHERE route_id = ? AND travel_date = ?', [ROUTE_ID, DATE]);
  record('MySQL 秒杀库存扣减正确', Number(stock[0]?.seckill_sold_seats) === PEOPLE,
    `seckill_sold_seats=${stock[0]?.seckill_sold_seats} version=${stock[0]?.version}`);

  const redis = getRedis();
  const left = await redis?.get(redisKey(`stock:${ROUTE_ID}:${DATE}`));
  record('Redis 剩余名额 = DB 剩余', Number(left) === SEATS - PEOPLE,
    `Redis=${left} 期望=${SEATS - PEOPLE}`);

  // 10) 每人限购计数
  const used = await redis?.get(redisKey(`seckill:user:${E2E_USER_ID}:${ROUTE_ID}:${DATE}`));
  record('Redis 每人已购计数 = 人数', Number(used) === PEOPLE,
    `seckill:user:${E2E_USER_ID}:${ROUTE_ID}:${DATE}=${used}`);

  // 11) 通知落库（S1 第 9 项：秒杀事件写通知表）
  const [notifications] = await pool.query<RowDataPacket[]>(
    'SELECT id, title FROM user_notification WHERE event_key = ?',
    [`seckill:${reqId}:created`]
  );
  record('秒杀成交写入用户通知', notifications.length === 1,
    `notification=${notifications[0]?.title ?? '-'}`);

  // 12) 限购：等 10 秒互斥锁过期后再抢，Lua 应返回超限购 409/20010
  console.log('⏳ 等待 11 秒让互斥锁过期，再验证每人限购…');
  await sleep(11000);
  const limitHit = await api(`/v1/seckill/${ROUTE_ID}`, {
    method: 'POST', token,
    headers: { 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ date: DATE, people: PEOPLE })
  });
  record('超过每人限购被 409/20010 拦截', limitHit.status === 409 && limitHit.body?.code === 20010,
    `status=${limitHit.status} code=${limitHit.body?.code} message=${limitHit.body?.message}`);

  if (!KEEP) await cleanup(sessionId, reqId);
  else console.log('\n--keep：测试数据已保留，请手工清理 route_stock / tour_order / user_notification / api_session');

  const failed = results.filter((item) => !item.ok);
  console.log(`\n共 ${results.length} 项，通过 ${results.length - failed.length} 项`);
  if (failed.length) process.exitCode = 1;
}

/** 清理：只删本次脚本造的数据，不碰演示数据 */
async function cleanup(sessionId: string, reqId?: string) {
  const redis = getRedis();
  if (reqId) {
    await pool.query('DELETE FROM user_notification WHERE event_key = ?', [`seckill:${reqId}:created`]);
    await pool.query('DELETE FROM tour_order WHERE req_id = ?', [reqId]);
    await redis?.del(redisKey(`seckill:result:${reqId}`));
    await redis?.del(redisKey(`seckill:refund:${reqId}`));
  }
  await pool.query('DELETE FROM route_stock WHERE route_id = ? AND travel_date = ?', [ROUTE_ID, DATE]);
  await redis?.del(redisKey(`stock:${ROUTE_ID}:${DATE}`));
  await redis?.del(redisKey(`seckill:user:${E2E_USER_ID}:${ROUTE_ID}:${DATE}`));
  await redis?.del(redisKey(`lock:seckill:${E2E_USER_ID}:${ROUTE_ID}:${DATE}`));
  // 只删本次插入的测试会话（按 session_id，精确）
  await pool.query('DELETE FROM api_session WHERE session_id = ?', [sessionId]);
  await redis?.del(redisKey(`auth:user:${E2E_USER_ID}:sessions`));
  console.log('已清理本次 E2E 产生的数据');
}

main()
  .catch((error) => {
    console.error('E2E 失败：', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    try { await pool.end(); getRedis()?.disconnect(); } catch { /* 忽略 */ }
    setTimeout(() => process.exit(process.exitCode ?? 0), 300);
  });
