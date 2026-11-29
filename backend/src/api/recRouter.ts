/**
 * GET /v1/rec/home —— C 端「为你推荐」（S6 · T5 的出口接口）
 *
 * 这是本轮 S6 补的 S1 漏项（见 docs/plan/Node问题单.md #6）：
 * 《分工》S1 第 13 项要求 `/v1/rec/home` 由 S1 完整实现，实际代码里没有 recRouter，
 * 只有 eventsRouter 往 Kafka 写 `rec.events`。没有这个读接口，Flink 算出来的画像
 * 端上取不到，验收第 10 条「推荐链路通」无法演示。
 *
 * 链路里的位置：
 *   埋点 → Kafka(rec.events) → Flink 10min 窗口 → Redis ZSET `rec:profile:{userId}`
 *        → 本接口（读 ZSET / 回落热门）→ 前端「为你推荐」
 *
 * 数据结构（与 flink/ 作业的写入侧必须一致，见 docs/plan/推荐挂载点.md）：
 *   ZSET  rec:profile:{userId}
 *          member = travel_product.id（字符串）
 *          score  = 行为加权累计（impression 0.2 / click 1 / dwell 0~5 / like 3 / favorite 4 / share 2 / order 5）
 *          TTL    = 7 天（Flink 每次窗口结束 EXPIRE 续期）
 *
 * 为什么本接口自己写 res.json 而不走 reply()：
 *   core.ts 的 serialize() 会把驼峰 key 改成下划线（itemId → item_id），
 *   而 J5 接缝冻结的字段名是 itemId / title / coverUrl / score / reason（camelCase），
 *   前端与 Android 壳都按驼峰取值，所以这里刻意绕过 serialize，保持契约不变。
 */
import { Router, type RequestHandler } from 'express';
import { RowDataPacket } from 'mysql2/promise';
import { authenticateJwt } from '../auth/passport.js';
import { pool } from '../db/connection.js';
import { getRedis, redisKey } from '../db/redis.js';
import { logger } from '../lib/logger.js';
import { rateLimit, run } from './core.js';

/** 与 Flink 作业 RecProfileJob 的 PROFILE_KEY_PREFIX 保持一致 */
const PROFILE_KEY_PREFIX = 'rec:profile:';
/** 画像最多取前 20 条，冷启动热门取 10 条 */
const TOP_N = 20;
const HOT_N = 10;

export interface RecItem {
  itemId: string;
  title: string;
  coverUrl: string | null;
  score: number;
  reason: string;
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

  // 画像为空（冷启动）或画像里的商品全下架 → 补热门
  if (items.length < HOT_N) {
    const hot = await loadHotProducts(HOT_N + used.size);
    for (const row of hot) {
      const id = String(row.id);
      if (used.has(id)) continue;
      items.push(toItem(row, Number(row.visitor_count) || 0, '热门推荐'));
      used.add(id);
      if (items.length >= HOT_N) break;
    }
  }

  const source = profile.length > 0 && items.some((item) => item.reason !== '热门推荐') ? 'profile' : 'hot';

  // 手写响应：保持 camelCase 契约（见文件头注释）
  res.status(200).json({
    code: 0,
    message: 'ok',
    data: { source, count: items.length, items },
    trace_id: res.locals.traceId
  });
}));
