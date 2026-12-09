/**
 * 秒杀三组压力测试（S1）
 *
 * 目的：在真实服务上跑 10 / 50 / 100 个独立用户并发，观察排队耗时、错误率、
 *      Redis 预扣与 MySQL 落库是否一致。不是微基准，重点验证「不崩、不少卖、不超卖」。
 *
 * 用法（服务已启动，Kafka/Redis/MySQL 可用）：
 *   npx tsx scripts/seckill-load.ts
 *   set LOAD_LEVELS=10,50,100
 *   set E2E_BASE=http://127.0.0.1:3001
 *
 * 每个档位都会重置测试场次与 Redis 计数，跑完清理；不会碰老师已有场次和账号。
 * 为什么每个请求用独立用户：同人同场次有 10 秒互斥锁，复用同一个账号测不出并发容量。
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { pool } from '../src/db/connection.js';
import { getRedis, redisKey, waitForRedis } from '../src/db/redis.js';
import { warmUpStock } from '../src/api/stockCache.js';

const BASE = process.env.E2E_BASE ?? `http://127.0.0.1:${process.env.PORT ?? 3001}`;
const ROUTE_ID = Number(process.env.E2E_ROUTE ?? 1);
const LEVELS = (process.env.LOAD_LEVELS ?? '10,50,100')
  .split(',').map((value) => Number(value.trim())).filter((value) => Number.isInteger(value) && value > 0);
const PRICE = Number(process.env.E2E_PRICE ?? 19.9);
const DATE = process.env.E2E_DATE ?? (() => {
  const value = new Date();
  value.setUTCDate(value.getUTCDate() + 4);
  return value.toISOString().slice(0, 10);
})();
const MAX_LEVEL = Math.max(...LEVELS);
const PASSWORD_HASH = '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';
const RUN_TAG = `load_${Date.now()}_${Math.floor(Math.random() * 1000)}`;

const secret = process.env.JWT_SECRET;
if (!secret || secret.length < 32) {
  console.error('JWT_SECRET 缺失或不足 32 位，无法签发测试 token');
  process.exit(1);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface LoadUser { userId: number; sessionId: string; token: string; }

async function createUsers(count: number): Promise<LoadUser[]> {
  const users: LoadUser[] = [];
  for (let index = 0; index < count; index += 1) {
    const username = `${RUN_TAG}_${index}`;
    const [inserted] = await pool.query<ResultSetHeader>(
      `INSERT INTO sys_user (agency_id, username, password_hash, nickname, phone, role, default_departure_city)
       VALUES (NULL, ?, ?, ?, ?, 'TOURIST', '成都')`,
      [username, PASSWORD_HASH, `压测用户${index}`, `139${String(Date.now()).slice(-6)}${String(index).padStart(2, '0')}`]
    );
    const userId = Number(inserted.insertId);
    const sessionId = randomUUID();
    await pool.query(
      'INSERT INTO api_session (session_id, user_id, expires_at) VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 1 DAY))',
      [sessionId, userId]
    );
    const token = jwt.sign({}, secret as string, {
      algorithm: 'HS256',
      subject: String(userId),
      jwtid: sessionId,
      expiresIn: '20m',
      issuer: 'travel-agent',
      audience: 'travel-client'
    });
    users.push({ userId, sessionId, token });
  }
  return users;
}

async function resetCampaign(users: LoadUser[]) {
  const now = new Date();
  const start = new Date(now.getTime() - 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
  const end = new Date(now.getTime() + 6 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
  // 每一档开始前清掉上一档的订单和每人计数，否则 50/100 档会把上一档的结果算进来。
  await pool.query('DELETE FROM tour_order WHERE product_id=? AND travel_date=? AND order_source=\'SECKILL\'', [ROUTE_ID, DATE]);
  await pool.query(
    `INSERT INTO route_stock
       (route_id, travel_date, total_seats, locked_seats, sold_seats, version,
        seckill_total_seats, seckill_sold_seats, seckill_start_at, seckill_end_at,
        seckill_enabled, seckill_price_rmb, seckill_per_user_limit, seckill_title)
     VALUES (?, ?, 50, 0, 0, 0, ?, 0, ?, ?, 1, ?, 1, 'LOAD 秒杀场次')
     ON DUPLICATE KEY UPDATE seckill_total_seats = VALUES(seckill_total_seats),
                             seckill_sold_seats = 0, version = 0,
                             seckill_start_at = VALUES(seckill_start_at),
                             seckill_end_at = VALUES(seckill_end_at),
                             seckill_enabled = 1,
                             seckill_price_rmb = VALUES(seckill_price_rmb),
                             seckill_per_user_limit = 1,
                             seckill_title = VALUES(seckill_title)`,
    [ROUTE_ID, DATE, MAX_LEVEL, start, end, PRICE]
  );
  const redis = getRedis();
  await redis?.del(redisKey(`stock:${ROUTE_ID}:${DATE}`));
  users.forEach((user) => {
    redis?.del(redisKey(`seckill:user:${user.userId}:${ROUTE_ID}:${DATE}`));
    redis?.del(redisKey(`lock:seckill:${user.userId}:${ROUTE_ID}:${DATE}`));
  });
  await warmUpStock(ROUTE_ID, DATE);
}

async function runLevel(level: number, users: LoadUser[]) {
  await resetCampaign(users);
  const latencies: number[] = [];
  let queued = 0;
  let rejected = 0;
  const statusCounts: Record<string, number> = {};

  await Promise.all(users.slice(0, level).map(async (user, index) => {
    const started = Date.now();
    const response = await fetch(`${BASE}/v1/seckill/${ROUTE_ID}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${user.token}`,
        'Idempotency-Key': `load-${level}-${index}-${randomUUID()}`
      },
      body: JSON.stringify({ date: DATE, people: 1 })
    });
    latencies.push(Date.now() - started);
    const text = await response.text();
    let body: any = null;
    try { body = JSON.parse(text); } catch { body = null; }
    statusCounts[`${response.status}`] = (statusCounts[`${response.status}`] ?? 0) + 1;
    if (response.status === 202 && body?.data?.status === 'queued') queued += 1;
    else rejected += 1;
  }));

  // 消费者异步：等 5 秒再对账，避免把「还没落库」误判成少卖。
  await sleep(5000);
  const [orders] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total FROM tour_order
      WHERE product_id=? AND travel_date=? AND order_source='SECKILL'`, [ROUTE_ID, DATE]);
  const [stock] = await pool.query<RowDataPacket[]>(
    'SELECT seckill_sold_seats FROM route_stock WHERE route_id=? AND travel_date=?', [ROUTE_ID, DATE]);
  const left = await getRedis()?.get(redisKey(`stock:${ROUTE_ID}:${DATE}`));

  latencies.sort((a, b) => a - b);
  const p95 = latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))] ?? 0;
  const avg = latencies.reduce((sum, value) => sum + value, 0) / Math.max(1, latencies.length);
  const ok = Number(orders[0]?.total) === queued && Number(stock[0]?.seckill_sold_seats) === queued
    && Number(left) === MAX_LEVEL - queued;

  console.log(`\n并发 ${level}`);
  console.log(`  排队成功=${queued} 被拒=${rejected} 状态分布=${JSON.stringify(statusCounts)}`);
  console.log(`  延迟 avg=${avg.toFixed(1)}ms p95=${p95}ms max=${latencies.at(-1) ?? 0}ms`);
  console.log(`  DB 秒杀单=${orders[0]?.total ?? 0} DB 已售=${stock[0]?.seckill_sold_seats ?? 0} Redis 剩余=${left ?? '-'}`);
  console.log(`  一致性=${ok ? 'PASS' : 'FAIL'}`);
  return {
    level, queued, rejected, avg: Number(avg.toFixed(1)), p95,
    max: latencies.at(-1) ?? 0,
    dbOrders: Number(orders[0]?.total), sold: Number(stock[0]?.seckill_sold_seats),
    redisLeft: Number(left), ok
  };
}

async function cleanup(users: LoadUser[]) {
  const redis = getRedis();
  const ids = users.map((user) => user.userId);
  await pool.query('DELETE FROM tour_order WHERE product_id=? AND travel_date=? AND order_source=\'SECKILL\'', [ROUTE_ID, DATE]);
  if (ids.length) {
    await pool.query('DELETE FROM user_notification WHERE user_id IN (' + ids.map(() => '?').join(',') + ')', ids);
    await pool.query('DELETE FROM api_session WHERE session_id IN (' + users.map(() => '?').join(',') + ')', users.map((user) => user.sessionId));
    await pool.query('DELETE FROM sys_user WHERE id IN (' + ids.map(() => '?').join(',') + ')', ids);
  }
  await pool.query('DELETE FROM route_stock WHERE route_id=? AND travel_date=?', [ROUTE_ID, DATE]);
  await redis?.del(redisKey(`stock:${ROUTE_ID}:${DATE}`));
  users.forEach((user) => {
    redis?.del(redisKey(`seckill:user:${user.userId}:${ROUTE_ID}:${DATE}`));
    redis?.del(redisKey(`lock:seckill:${user.userId}:${ROUTE_ID}:${DATE}`));
    redis?.del(redisKey(`auth:user:${user.userId}:sessions`));
  });
}

async function main() {
  await waitForRedis(5000);
  const users = await createUsers(MAX_LEVEL);
  const reports = [];
  for (const level of LEVELS) reports.push(await runLevel(level, users));
  await cleanup(users);

  const allOk = reports.every((item) => item.ok);
  console.log(`\n总结：${allOk ? '全部档位一致' : '存在不一致，请看上面明细'}`);
  console.log(JSON.stringify(reports, null, 2));
  if (!allOk) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error('压测失败：', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    try { await pool.end(); getRedis()?.disconnect(); } catch { /* 忽略 */ }
    setTimeout(() => process.exit(process.exitCode ?? 0), 300);
  });
