/**
 * S6 任务1.3 · 后端 integration 入口（Node 原生 test runner）
 *
 * 设计原则：**缺中间件就 t.skip，绝不假绿**。
 * 每条链路先做带超时的连通性探测，探测失败 → 该用例 skip 并打印原因；
 * 探测成功 → 执行真实读写断言。四条链路互不依赖，单独一条全停也能跑出
 * “skip × N / pass × M” 的真实结果，而不是全绿骗人。
 *
 * 运行：node --test scripts/test/integration.mjs
 * 脚本入口：npm run test:integration
 */
import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';

// ---------- 通用：带超时的探测包装 ----------
const withTimeout = (promise, ms, label) =>
  Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} 探测超时 ${ms}ms`)), ms)),
  ]);

const probe = async (fn, ms = 1500) => {
  try {
    await withTimeout(Promise.resolve().then(fn), ms, '中间件');
    return true;
  } catch {
    return false;
  }
};

// 探测连接后必须关闭，否则 node --test 进程挂住
const closeQuietly = (closeFn) => {
  try { closeFn?.(); } catch { /* 忽略关闭异常 */ }
};

// ---------- 1. MySQL ----------
test('MySQL 链路：sys_user 可查询且非零', async (t) => {
  let conn;
  const mysql = (await import('mysql2/promise')).default;
  const cfg = {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME || 'travel_agent_db',
    connectTimeout: 1500,
  };
  const online = await probe(async () => { conn = await mysql.createConnection(cfg); });
  if (!online) return t.skip(`MySQL 未启动 (${cfg.host}:${cfg.port})`);

  try {
    const [rows] = await conn.query('SELECT COUNT(*) AS n FROM sys_user');
    assert.ok(Number(rows[0].n) > 0, 'sys_user 应有种子/联调账号');
  } finally {
    closeQuietly(() => conn?.end());
  }
});

// ---------- 2. Redis ----------
test('Redis 链路：PING 返回 PONG', async (t) => {
  let redis;
  if (process.env.REDIS_DISABLED === '1') return t.skip('REDIS_DISABLED=1 显式关闭');
  const Redis = (await import('ioredis')).default;
  const online = await probe(async () => {
    redis = new Redis({ host: process.env.REDIS_HOST || '127.0.0.1', port: Number(process.env.REDIS_PORT || 6379), maxRetriesPerRequest: 1, retryStrategy: () => null, lazyConnect: true });
    await redis.connect();
  });
  if (!online) { closeQuietly(() => redis?.disconnect()); return t.skip('Redis 未启动'); }

  try {
    assert.equal(await redis.ping(), 'PONG');
  } finally {
    closeQuietly(() => redis?.disconnect());
  }
});

// ---------- 3. Kafka ----------
test('Kafka 链路：可拉取 broker 元数据', async (t) => {
  let admin;
  const { Kafka } = await import('kafkajs');
  const brokers = (process.env.KAFKA_BROKERS || '127.0.0.1:9092').split(',');
  const online = await probe(async () => {
    const kafka = new Kafka({ clientId: 's6-integration-probe', brokers, retry: { retries: 0 } });
    admin = kafka.admin();
    await admin.connect();
  }, 2000);
  if (!online) { closeQuietly(() => admin?.disconnect()); return t.skip(`Kafka 未启动 (${brokers.join(',')})`); }

  try {
    const meta = await admin.listTopics();
    assert.ok(Array.isArray(meta), 'listTopics 应返回数组');
  } finally {
    closeQuietly(() => admin?.disconnect());
  }
});

// ---------- 4. Elasticsearch ----------
test('ES 链路：根路径返回版本信息（search_outbox 双写目标）', async (t) => {
  const base = process.env.ES_NODE || process.env.ELASTICSEARCH_NODE || 'http://127.0.0.1:9200';
  const online = await probe(async () => {
    const resp = await fetch(base, { signal: AbortSignal.timeout(1500) });
    if (!resp.ok) throw new Error(`ES HTTP ${resp.status}`);
  });
  if (!online) return t.skip(`ES 未启动 (${base})`);

  const resp = await fetch(base, { signal: AbortSignal.timeout(1500) });
  const json = await resp.json();
  assert.ok(json.version?.number, 'ES 应返回 version.number');
});
