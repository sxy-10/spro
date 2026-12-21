/**
 * GET /v1/rec/home —— C 端「为你推荐」（S6 · T5 的出口接口）
 *
 * 这是本轮 S6 补的 S1 漏项（见 docs/plan/Node问题单.md #6）：
 * 《分工》S1 第 13 项要求 `/v1/rec/home` 由 S1 完整实现，实际代码里没有 recRouter，
 * 只有 eventsRouter 往 Kafka 写 `rec.events`。没有这个读接口，Flink 算出来的画像
 * 端上取不到，验收第 10 条「推荐链路通」无法演示。
 *
 * 链路里的位置：
 *   埋点 → Kafka(rec.events) → Flink 10min 窗口 → Redis ZSET `rec:profile:v2:{userId}`
 *        → 本接口（读 ZSET / 回落热门）→ 前端「为你推荐」
 *
 * 数据结构（与 flink/ 作业的写入侧必须一致，见 docs/plan/推荐挂载点.md）：
 *   ZSET  rec:profile:v2:{userId}
 *          member = travel_product.id（字符串）
 *          score  = 行为加权累计（impression 0.2 / click 1 / dwell 0~5 / like 3 / favorite 4 / share 2 / order 5）
 *          TTL    = 7 天（Flink 每次窗口结束 EXPIRE 续期）
 *
 * 为什么本接口自己写 res.json 而不走 reply()：
 *   core.ts 的 serialize() 会把驼峰 key 改成下划线（itemId → item_id），
 *   而 J5 接缝冻结的字段名是 itemId / title / coverUrl / score / reason（camelCase），
 *   游客 Web 前端按驼峰取值，所以这里绕过 serialize 以保留接口字段名。
 */
import { Router, type RequestHandler } from 'express';
import { RowDataPacket } from 'mysql2/promise';
import { authenticateJwt } from '../auth/passport.js';
import { pool } from '../db/connection.js';
import { getRedis, redisKey } from '../db/redis.js';
import { logger } from '../lib/logger.js';
import { buildJobHealth, isJobStale, parseHotReply, type RankedHotItem } from '../rec/recHot.js';
import { rateLimit, run } from './core.js';

/** 与 Flink 作业 RecProfileJob 的 PROFILE_KEY_PREFIX 保持一致 */
const PROFILE_KEY_PREFIX = 'rec:profile:v2:';
/** 与 Flink 作业 RecProfileJob.HOT_KEY 保持一致：ZSET rec:hot，TTL 1 小时 */
const HOT_KEY = 'rec:hot';
/** 与 Flink 作业 RecProfileJob.HEARTBEAT_* 保持一致 */
const HEARTBEAT_LAST_WINDOW_KEY = 'rec:job:last_window';
const HEARTBEAT_EVENTS_KEY = 'rec:job:events';
/**
 * 热榜窗口秒数：与 Flink `--hot.window.seconds` 一致（默认 60），心跳 `rec:job:last_window`
 * 由热榜分支每个窗口结束时写入，所以健康检查必须按热榜窗口判断，而不是画像的 10 分钟窗口。
 */
const HOT_WINDOW_SECONDS = Number(process.env.FLINK_HOT_WINDOW_SECONDS ?? '60');
/** 画像最多取前 20 条，冷启动热门取 10 条 */
const TOP_N = 20;
const HOT_N = 10;
/** 热门榜读取上限：Flink 只写 Top50，这里取 50 用于排名 */
const HOT_READ_LIMIT = 50;

export interface RecItem {
  itemId: string;
  title: string;
  coverUrl: string | null;
  score: number;
  reason: string;
  /** 热门榜排名，从 1 开始；画像推荐项没有排名 */
  rank?: number;
}

interface ProductRow extends RowDataPacket {
  id: number | string;
  title: string;
  cover_image_url: string | null;
  visitor_count: number;
}

/** 未登录也能推荐（热门），登录了才读画像；带 token 但 token 失效时不拦请求，降级热门 */
const optionalAuthenticate: RequestHandler = (req, res, next) => {
  if (!req.get('Authorization')) {
    next();
    return;
  }
  authenticateJwt(req, res, (error?: unknown) => {
    if (error) {
      logger.warn({
        event: 'rec.auth.degraded',
        message: error instanceof Error ? error.message : String(error)
      });
      next();
      return;
    }
    next();
  });
};

/** 读画像：ZSET 倒序取前 TOP_N，返回 [{ itemId, score }] */
async function readProfile(userId: string): Promise<Array<{ itemId: string; score: number }>> {
  const redis = getRedis();
  if (!redis) return [];
  try {
    const flat = await redis.zrevrange(redisKey(`${PROFILE_KEY_PREFIX}${userId}`), 0, TOP_N - 1, 'WITHSCORES');
    const items: Array<{ itemId: string; score: number }> = [];
    for (let i = 0; i < flat.length; i += 2) {
      items.push({ itemId: String(flat[i]), score: Number(flat[i + 1]) || 0 });
    }
    return items;
  } catch (error) {
    // Redis 抖动不得让推荐接口 500：降级为热门
    logger.warn({
      event: 'rec.profile.read_failed',
      userId,
      message: error instanceof Error ? error.message : String(error)
    });
    return [];
  }
}

/** 按 id 批量取线路详情；只有 ON_SALE 才能被推荐出去 */
async function loadOnSaleProducts(ids: string[]): Promise<Map<string, ProductRow>> {
  const result = new Map<string, ProductRow>();
  if (ids.length === 0) return result;
  const placeholders = ids.map(() => '?').join(',');
  const [rows] = await pool.query<ProductRow[]>(
    `SELECT id, title, cover_image_url, visitor_count
       FROM travel_product
      WHERE status = 'ON_SALE' AND id IN (${placeholders})`,
    ids
  );
  for (const row of rows) result.set(String(row.id), row);
  return result;
}

/** 冷启动兜底：按访客数取热门线路 */
async function loadHotProducts(limit = HOT_N): Promise<ProductRow[]> {
  const [rows] = await pool.query<ProductRow[]>(
    `SELECT id, title, cover_image_url, visitor_count
       FROM travel_product
      WHERE status = 'ON_SALE'
      ORDER BY visitor_count DESC, id DESC
      LIMIT ?`,
    [limit]
  );
  return rows;
}

/**
 * 读 Flink 写出的全站热门榜：ZSET `rec:hot`（member=itemId，score=窗口权重和）。
 *
 * 为什么先读 Redis 而不是直接查 MySQL：
 *   visitor_count 是全站历史累计，永远推同样几个商品，新上线的线路永远进不了首页；
 *   rec:hot 保存最近一次计算窗口的热度。窗口过期或榜单不足时，用 MySQL 补齐。
 */
async function readHotRanking(): Promise<RankedHotItem[]> {
  const redis = getRedis();
  if (!redis) return [];
  try {
    const result = await redis.multi()
      .get(redisKey(HEARTBEAT_LAST_WINDOW_KEY))
      .zrevrange(redisKey(HOT_KEY), 0, HOT_READ_LIMIT - 1, 'WITHSCORES')
      .exec();
    if (!result || result.some(([error]) => error)) return [];
    const lastWindow = result[0][1];
    if (lastWindow === null || isJobStale(Number(lastWindow), Date.now(), HOT_WINDOW_SECONDS)) return [];
    return parseHotReply(result[1][1] as string[]);
  } catch (error) {
    logger.warn({
      event: 'rec.hot.read_failed',
      message: error instanceof Error ? error.message : String(error)
    });
    return [];
  }
}

function toItem(row: ProductRow, score: number, reason: string): RecItem {
  return {
    itemId: String(row.id),
    title: row.title,
    coverUrl: row.cover_image_url ?? null,
    // 保留两位小数，避免前端看到 3.1999999 这种浮点尾数
    score: Math.round(score * 100) / 100,
    reason
  };
}

export const recRouter = Router();

recRouter.get('/rec/home', (req, _res, next) => {
  // 推荐是首页高频请求，单独一档限流（60 次/分钟/IP），别和埋点共用桶
  rateLimit(`ip:${req.ip}:rec`, 60).then(() => next(), next);
}, optionalAuthenticate, run(async (_req, res) => {
  const user = res.locals.user as { id?: number | string } | undefined;
  const userId = user?.id === undefined ? null : String(user.id);

  const profile = userId ? await readProfile(userId) : [];
  const items: RecItem[] = [];
  const used = new Set<string>();
  let hotAdded = 0;

  if (profile.length > 0) {
    const products = await loadOnSaleProducts(profile.map((entry) => entry.itemId));
    for (const entry of profile) {
      const row = products.get(entry.itemId);
      if (!row) continue; // 已下架/不存在的商品不推
      items.push(toItem(row, entry.score, '根据你的浏览与收藏'));
      used.add(entry.itemId);
      if (items.length >= TOP_N) break;
    }
  }

  // 独立构建热门池：既用于冷启动兜底，也作为响应里的 hotItems 给网格布局的「热门推荐」分组。
  // 允许与个性推荐重叠：全站可售线路很少时，若再去重会出现「画像占满所有线路 → 热门分组为空」。
  const ranking = await readHotRanking();
  const hotPool: RecItem[] = [];
  const hotSeen = new Set<string>();
  const rankingIds = new Set<string>();
  const pushHot = (row: ProductRow, score: number, fromRanking: boolean) => {
    const id = String(row.id);
    if (hotSeen.has(id) || hotPool.length >= HOT_N) return;
    hotSeen.add(id);
    if (fromRanking) rankingIds.add(id);
    const item = toItem(row, score, '热门推荐');
    // 过滤下架后连续编号，保证端上看到的排名是连续的 1,2,3…
    item.rank = hotPool.length + 1;
    hotPool.push(item);
  };
  if (ranking.length > 0) {
    const products = await loadOnSaleProducts(ranking.map((entry) => entry.itemId));
    for (const entry of ranking) {
      const row = products.get(entry.itemId);
      if (row) pushHot(row, entry.score, true); // 下架/不存在 → 跳过
    }
  }
  if (hotPool.length < HOT_N) {
    const hot = await loadHotProducts(HOT_N);
    for (const row of hot) pushHot(row, Number(row.visitor_count) || 0, false);
  }

  // 列表主体：画像为空（冷启动）或画像不足时，从热门池补足，且不与画像重复
  let hotRankedAdded = 0;
  if (items.length < HOT_N) {
    for (const hotItem of hotPool) {
      if (items.length >= HOT_N) break;
      if (used.has(hotItem.itemId)) continue;
      const item = { ...hotItem };
      item.rank = items.filter((existing) => existing.reason === '热门推荐').length + 1;
      items.push(item);
      used.add(item.itemId);
      hotAdded += 1;
      if (rankingIds.has(item.itemId)) hotRankedAdded += 1;
    }
  }

  const source = profile.length > 0 && items.some((item) => item.reason !== '热门推荐') ? 'profile' : 'hot';

  // 手写响应：保持 camelCase 契约（见文件头注释）
  res.status(200).json({
    code: 0,
    message: 'ok',
    data: {
      source,
      realtimeHot: source === 'hot' && hotAdded > 0 && hotRankedAdded === hotAdded && hotAdded === items.length,
      count: items.length,
      items,
      hotItems: hotPool
    },
    trace_id: res.locals.traceId
  });
}));

/**
 * S5 · 作业心跳：`GET /v1/rec/health`
 *
 * 为什么需要它：Flink 作业"看起来在跑"但 Kafka 没数据 / 窗口不触发时，画像永远不更新，
 * 端上只会一直显示旧推荐，没人会主动发现。前端/监控每 30 秒拉一次，超 3 个窗口没更新就告警。
 *
 * 返回 200 + ok=false 而不是 5xx：这是"检查结果"，不是"检查失败"，
 * 便于监控区分"接口挂了"和"作业停了"。
 */
recRouter.get('/rec/health', run(async (_req, res) => {
  const redis = getRedis();
  let redisAvailable = false;
  let lastWindowMs: number | null = null;
  let events = 0;
  let hotCount = 0;

  if (redis) {
    try {
      const [lastRaw, eventsRaw, hotRaw] = await Promise.all([
        redis.get(redisKey(HEARTBEAT_LAST_WINDOW_KEY)),
        redis.get(redisKey(HEARTBEAT_EVENTS_KEY)),
        redis.zcard(redisKey(HOT_KEY))
      ]);
      redisAvailable = true;
      const parsed = Number(lastRaw);
      lastWindowMs = lastRaw !== null && Number.isFinite(parsed) && parsed > 0 ? parsed : null;
      events = Number(eventsRaw) || 0;
      hotCount = Number(hotRaw) || 0;
    } catch (error) {
      logger.warn({
        event: 'rec.health.read_failed',
        message: error instanceof Error ? error.message : String(error)
      });
    }
  }

  const data = buildJobHealth({
    lastWindowMs,
    events,
    hotCount,
    nowMs: Date.now(),
    windowSeconds: HOT_WINDOW_SECONDS,
    redisAvailable
  });
  if (!data.ok) {
    logger.warn({ event: 'rec.job.unhealthy', reason: data.reason, ageSeconds: data.age_seconds });
  }

  res.status(200).json({
    code: 0,
    message: 'ok',
    data,
    trace_id: res.locals.traceId
  });
}));
