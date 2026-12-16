import test from 'node:test';
import assert from 'node:assert/strict';
import { buildJobHealth, isJobStale, parseHotReply } from './recHot.js';

/**
 * S5 · 推荐热榜/心跳纯函数单测
 * 运行：cd backend && npm run test:rec（已并入 npm run test:search）
 */

test('parseHotReply：ZREVRANGE WITHSCORES 扁平数组 → 带 rank 的列表', () => {
  const items = parseHotReply(['12', '8.4', '7', '3.1', '9', '3.1']);
  assert.equal(items.length, 3);
  assert.deepEqual(items[0], { itemId: '12', score: 8.4, rank: 1 });
  assert.deepEqual(items[1], { itemId: '7', score: 3.1, rank: 2 });
  assert.equal(items[2].rank, 3);
});

test('parseHotReply：空输入/脏数据不抛异常，rank 连续', () => {
  assert.deepEqual(parseHotReply(null), []);
  assert.deepEqual(parseHotReply([]), []);
  const items = parseHotReply(['', '1', '21', 'not-a-number', '22', '2.5']);
  assert.equal(items.length, 1);
  assert.deepEqual(items[0], { itemId: '22', score: 2.5, rank: 1 });
});

test('isJobStale：3 个窗口内不算 stale，超过算', () => {
  const now = 1_700_000_000_000;
  const windowMs = 60_000;
  // 刚更新
  assert.equal(isJobStale(now - 10_000, now, 60), false);
  // 恰好 3 个窗口
  assert.equal(isJobStale(now - windowMs * 3, now, 60), false);
  // 超过 3 个窗口
  assert.equal(isJobStale(now - windowMs * 3 - 1, now, 60), true);
  // 从没更新过
  assert.equal(isJobStale(null, now, 60), true);
  // 时钟回拨（心跳比 now 还新）不判 stale
  assert.equal(isJobStale(now + 5_000, now, 60), false);
});

test('buildJobHealth：Redis 可用且心跳新鲜 → ok=true', () => {
  const now = 1_700_000_000_000;
  const health = buildJobHealth({
    lastWindowMs: now - 30_000,
    events: 200,
    hotCount: 50,
    nowMs: now,
    windowSeconds: 60,
    redisAvailable: true
  });
  assert.equal(health.ok, true);
  assert.equal(health.stale, false);
  assert.equal(health.age_seconds, 30);
  assert.equal(health.events, 200);
  assert.equal(health.hot_count, 50);
  assert.equal(health.reason, null);
});

test('buildJobHealth：心跳缺失/过期/Redis 不可用都给出原因', () => {
  const now = 1_700_000_000_000;
  const base = { events: 0, hotCount: 0, nowMs: now, windowSeconds: 60 };

  const missing = buildJobHealth({ ...base, lastWindowMs: null, redisAvailable: true });
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'heartbeat_missing');
  assert.equal(missing.stale, true);

  const stale = buildJobHealth({ ...base, lastWindowMs: now - 400_000, redisAvailable: true });
  assert.equal(stale.reason, 'job_stale');

  const noRedis = buildJobHealth({ ...base, lastWindowMs: null, redisAvailable: false });
  assert.equal(noRedis.reason, 'redis_unavailable');
  assert.equal(noRedis.ok, false);
});
