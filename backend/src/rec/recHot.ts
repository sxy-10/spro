/**
 * S5 · 实时推荐：热门榜与作业心跳的纯函数（可单测，不依赖 Redis/MySQL）
 *
 * 数据来源：
 *   - Flink `RedisHotSink` 每 60 秒写一次 ZSET `rec:hot`（member=itemId，score=窗口内行为权重和）；
 *   - 同一 sink 写心跳 `rec:job:last_window`（窗口结束时间 epoch millis）与 `rec:job:events`（累计事件数）。
 *
 * 为什么把这些逻辑抽成纯函数：
 *   recRouter 里的读写要真 Redis，单测只能靠 mock；而"排名从 1 开始""3 个窗口没更新算 stale"
 *   这类判定是最容易被改坏的契约，必须能用 `npm run test:rec` 离线锁住。
 */

/** ZSET 倒序读取后的一条热榜项 */
export interface RankedHotItem {
  itemId: string;
  score: number;
  /** 排名，从 1 开始（端上排名徽标直接用它） */
  rank: number;
}

/**
 * 解析 `ZREVRANGE rec:hot 0 N-1 WITHSCORES` 的扁平数组。
 *
 * ioredis 返回 ['12','8.4','7','3.1'] 这种 member/score 交替的形式；
 * Redis 不可用时调用方传 null，统一返回空数组（让上层回落 MySQL）。
 * 过滤掉空 member、NaN 分值，并按"已经倒序"的输入继续编号。
 */
export function parseHotReply(flat: readonly string[] | null | undefined): RankedHotItem[] {
  if (!flat || flat.length === 0) return [];
  const items: RankedHotItem[] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const itemId = String(flat[i] ?? '').trim();
    if (!itemId) continue;
    const score = Number(flat[i + 1]);
    if (!Number.isFinite(score)) continue;
    items.push({ itemId, score: Math.round(score * 100) / 100, rank: items.length + 1 });
  }
  return items;
}

/**
 * 作业是否"超 3 个窗口未更新"。
 *
 * @param lastWindowMs 心跳里的最后窗口结束时间（ms）；Redis 里没有 key / 值坏了传 null
 * @param nowMs        当前时间（ms），由调用方传入便于测试
 * @param windowSeconds 画像窗口长度（--window.seconds），默认 600
 * @param toleranceWindows 允许落后的窗口数，任务卡规定 3
 */
export function isJobStale(
  lastWindowMs: number | null,
  nowMs: number,
  windowSeconds: number,
  toleranceWindows = 3
): boolean {
  if (lastWindowMs === null || !Number.isFinite(lastWindowMs)) return true;
  const windowMs = Math.max(1, windowSeconds) * 1000;
  const ageMs = nowMs - lastWindowMs;
  // 时钟回拨（ageMs 为负）不算 stale，交给监控告警去发现
  if (ageMs < 0) return false;
  return ageMs > windowMs * Math.max(1, toleranceWindows);
}

export interface JobHealthInput {
  lastWindowMs: number | null;
  events: number;
  hotCount: number;
  nowMs: number;
  windowSeconds: number;
  /** Redis 是否可用：不可用时 healthy=false 但接口仍 200，便于监控读到原因 */
  redisAvailable: boolean;
}

export interface JobHealth {
  ok: boolean;
  redis_available: boolean;
  last_window_at: string | null;
  last_window_ms: number | null;
  age_seconds: number | null;
  window_seconds: number;
  tolerance_windows: number;
  stale: boolean;
  events: number;
  hot_count: number;
  reason: string | null;
}

/** 组装 /v1/rec/health 的响应体（字段与前端/监控约定为 snake_case，走 reply() 序列化不变） */
export function buildJobHealth(input: JobHealthInput): JobHealth {
  const stale = isJobStale(input.lastWindowMs, input.nowMs, input.windowSeconds);
  const ageSeconds = input.lastWindowMs === null
    ? null
    : Math.max(0, Math.round((input.nowMs - input.lastWindowMs) / 1000));
  let reason: string | null = null;
  if (!input.redisAvailable) reason = 'redis_unavailable';
  else if (input.lastWindowMs === null) reason = 'heartbeat_missing';
  else if (stale) reason = 'job_stale';

  return {
    ok: input.redisAvailable && !stale,
    redis_available: input.redisAvailable,
    last_window_at: input.lastWindowMs === null ? null : new Date(input.lastWindowMs).toISOString(),
    last_window_ms: input.lastWindowMs,
    age_seconds: ageSeconds,
    window_seconds: input.windowSeconds,
    tolerance_windows: 3,
    stale,
    events: input.events,
    hot_count: input.hotCount,
    reason
  };
}
