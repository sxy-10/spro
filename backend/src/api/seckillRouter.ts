/**
 * 秒杀路由（组员3 · 阶段二；阶段六加固）
 *
 * POST /v1/seckill/:routeId          抢购：活动窗口校验 → 幂等锁 → Lua 预扣 → 发 MQ → 返回 queued
 * GET  /v1/seckill/result/:reqId     查结果：前端 1s×10 轮询（Redis 丢失时回查 MySQL）
 *
 * 阶段六修复的四个问题：
 * ① **认证走了 Redis 缓存**。原来用 core.ts 的 `authenticate`，每个抢购请求都要
 *    `api_session JOIN sys_user` 查一次库 —— 秒杀最热的那条路径反而完全没吃到
 *    组员1 做的登录态缓存。现在换成 passport 的 `authenticateJwt`（命中缓存 0 次 SQL），
 *    并且顺带吃到了 `router.ts` 里那层 120 次/分钟的全局限流。
 * ② **补上幂等**。原来 `Idempotency-Key` 前端每个写请求都发，但这条路由根本没读，
 *    reqId 每次随机生成 —— 用户连点 3 次就是 3 个 reqId、3 个订单、多扣 3 次库存。
 *    现在：带 Idempotency-Key 时 reqId 由 (userId + key) 哈希得到，重放会直接返回首次结果；
 *    不带时用 Redis `SET NX` 给「同一用户同一场次」加 10 秒互斥锁。
 * ③ **补上活动时间窗口**。`route_stock.seckill_start_at / seckill_end_at` 建了字段却没人用，
 *    活动没开始也能抢。现在到点才放行。
 * ④ **库存 key 丢了能自愈**。原来只在进程启动时预热一次，Redis 重启 / 被清空后
 *    所有秒杀一律 `sold_out`。现在 Lua 返回 `not_warmed` 会从 MySQL 回填后重试一次。
 *
 * 依赖的 Redis key：
 *   stock:{routeId}:{date}        剩余名额（Lua 原子预扣）
 *   lock:seckill:{uid}:{rid}:{date} 单用户 10 秒互斥锁
 * Kafka topic `seckill` 承载下单消息；`seckill.retry` / `seckill.dlt` 负责失败隔离。
 * Redis 结果 key `seckill:result:{reqId}` 由消费者写入（TTL 30 分钟）。
 */
import { Router, type Request, type Response, type NextFunction } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { RowDataPacket } from 'mysql2/promise';
import { pool } from '../db/connection.js';
import {
  cacheDel,
  getRedis,
  isRedisReady,
  preDeductSeckill,
  readStock,
  redisKey,
  refundSeckillReservation,
  setNx
} from '../db/redis.js';
import {
  seckillStockKey,
  seckillUserKey,
  ttlForSeckillDate,
  warmUpStock
} from './stockCache.js';
import { requirePermission } from '../auth/rbac.js';
import { publishSeckill } from '../mq/producer.js';
import { getKafkaProducer } from '../mq/kafka.js';
import { authenticateJwt } from '../auth/passport.js';
import type { AuthenticatedUserPayload } from '../auth/passport.js';
import { bearerToken } from '../auth/sessionCache.js';
import { reply, run, ApiError } from './core.js';

export const seckillRouter = Router();

/** 公开场次接口可选登录：管理员带 mine=1 时只看本社场次，游客仍看全平台。 */
const optionalAuth = (req: Request, res: Response, next: NextFunction): void => {
  if (!bearerToken(req.headers.authorization)) {
    next();
    return;
  }
  authenticateJwt(req, res, () => next());
};

/** 结果记录 TTL：前端轮询 10 秒，但用户可能过一会儿才回来看，30 分钟足够 */
const RESULT_TTL_SECONDS = Number(process.env.SECKILL_RESULT_TTL_SECONDS ?? 1800);

/** 同一用户同一场次的提交互斥时长（秒） */
const LOCK_TTL_SECONDS = Number(process.env.SECKILL_LOCK_TTL_SECONDS ?? 10);

// 请求体校验
const bodySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  people: z.coerce.number().int().min(1).max(5).default(1),
  contact_mobile: z.string().regex(/^1[3-9]\d{9}$/).optional()
}).strict();

const stockKeyOf = seckillStockKey;
const resultKeyOf = (reqId: string) => `seckill:result:${reqId}`;

const sessionQuerySchema = z.object({
  route_id: z.coerce.number().int().positive().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  status: z.enum(['active', 'not_started', 'ended', 'sold_out', 'disabled']).optional(),
  mine: z.enum(['1']).optional()
}).strict();

type CampaignStatus = 'active' | 'not_started' | 'ended' | 'sold_out' | 'disabled';

function campaignStatus(row: RowDataPacket, now: number): CampaignStatus {
  const total = Number(row.total_seats ?? 0);
  const sold = Number(row.sold_seats ?? 0);
  // 出行日期已过的场次即使销售窗口还没结束，也不能再算“进行中”。
  if (serializeDate(row.travel_date) < new Date(now + 8 * 3600 * 1000).toISOString().slice(0, 10)) return 'ended';
  const startsAt = row.start_at ? new Date(row.start_at).getTime() : null;
  const endsAt = row.end_at ? new Date(row.end_at).getTime() : null;
  // 还没到开抢时间：一律“未开始”。不能因为秒杀开关暂未打开（seckill_enabled=0）
  // 就把未来场次显示成“已关闭”——那会让用户以为是活动被取消了。
  if (startsAt !== null && now < startsAt) return 'not_started';
  if (!Number(row.seckill_enabled) || total <= 0) return 'disabled';
  if (endsAt !== null && now > endsAt) return 'ended';
  if (Math.max(0, total - sold) <= 0) return 'sold_out';
  return 'active';
}

function serializeDate(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value ?? '').slice(0, 10);
}

function serializeSession(row: RowDataPacket, myPurchased: number | null = null) {
  const total = Number(row.total_seats ?? 0);
  const sold = Number(row.sold_seats ?? 0);
  const status = campaignStatus(row, Date.now());
  const price = row.seckill_price_rmb ?? row.base_price_rmb;
  const perUserLimit = Math.max(1, Number(row.seckill_per_user_limit ?? row.per_user_limit ?? 1));
  const myUsed = myPurchased ?? 0;
  const remaining = Math.max(0, total - sold);
  return {
    route_id: String(row.route_id),
    route_title: String(row.route_title ?? ''),
    title: row.seckill_title ? String(row.seckill_title) : String(row.route_title ?? ''),
    travel_date: serializeDate(row.travel_date),
    start_at: row.start_at ? new Date(row.start_at).toISOString() : null,
    end_at: row.end_at ? new Date(row.end_at).toISOString() : null,
    total_seats: total,
    sold_seats: sold,
    remaining_seats: remaining,
    seckill_price_rmb: price === null || price === undefined ? null : String(price),
    base_price_rmb: row.base_price_rmb === null || row.base_price_rmb === undefined ? null : String(row.base_price_rmb),
    per_user_limit: perUserLimit,
    /** 当前登录用户在这场已占用的名额（未登录为 0）；前端据此把按钮锁成"已抢购"。 */
    my_purchased: myUsed,
    /** 该场次当前对本人是否还能抢：进行中 + 未超本人限购 + 还有余量 */
    can_buy: status === 'active' && myUsed < perUserLimit && remaining >= 1,
    status,
    enabled: Boolean(Number(row.seckill_enabled))
  };
}

/**
 * GET /v1/seckill/sessions?route_id=&date=&status=
 * C 端只读：返回场次、秒杀价、起止时间、剩余名额、每人限购与状态。
 * 不需要登录；限购只在下单时由 Lua 原子校验，不能依赖前端。
 */
seckillRouter.get('/seckill/sessions', optionalAuth, run(async (req, res) => {
  const q = sessionQuerySchema.parse(req.query);
  const conds = ['1=1'];
  const params: unknown[] = [];
  // C 端只展示今天及未来的场次：历史上 12/01、12/08 这类演示场次即使活动窗口还没结束，
  // 出行日期已过也不能再卖，否则列表第一条永远是过去日期。
  conds.push('rs.travel_date >= ?');
  params.push(new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10));
  if (q.route_id) { conds.push('rs.route_id = ?'); params.push(q.route_id); }
  if (q.date) { conds.push('rs.travel_date = ?'); params.push(q.date); }
  // C 端秒杀专区对所有账号展示同一份全平台场次：super、旅行社管理员、普通游客看到的列表必须一致。
  // 曾经这里按 mine=1 + agency_id 做本社过滤，导致旅行社管理员（agency_id 有值）只能看到自己社的
  // 两三条场次，而超管和游客能看到全部——同一张 C 端页面三种结果。B 端要看的本社场次走
  // /v1/admin/seckill/sessions（那边由 seckillAdminRouter 按社过滤），与这里互不影响。
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT rs.route_id, rs.travel_date,
            DATE_FORMAT(rs.travel_date,'%Y-%m-%d') AS travel_day,
            rs.seckill_total_seats AS total_seats, rs.seckill_sold_seats AS sold_seats,
            rs.seckill_start_at AS start_at, rs.seckill_end_at AS end_at,
            rs.seckill_enabled, rs.seckill_price_rmb, rs.seckill_per_user_limit,
            rs.seckill_title, p.title AS route_title, p.base_price_rmb
       FROM route_stock rs JOIN travel_product p ON p.id = rs.route_id
      WHERE ${conds.join(' AND ')} AND rs.seckill_total_seats > 0
      ORDER BY rs.travel_date ASC, rs.seckill_start_at ASC
      LIMIT 100`,
    params
  );
  // 当前登录用户在这场已占用的名额：以 MySQL 有效单为准（Redis 计数只在下单时做原子校验）。
  // 用 SQL 的 DATE_FORMAT 字符串做 key，别用 toISOString —— 东八区会差一天。
  const myMap = new Map<string, number>();
  const userId = res.locals.user?.id != null ? Number(res.locals.user.id) : null;
  if (userId) {
    const [usedRows] = await pool.query<RowDataPacket[]>(
      `SELECT product_id, DATE_FORMAT(travel_date,'%Y-%m-%d') AS d, SUM(traveler_count) AS used
         FROM tour_order
        WHERE user_id = ? AND order_source = 'SECKILL'
          AND status IN ('PENDING','PAID','CONFIRMED','COMPLETED')
        GROUP BY product_id, DATE_FORMAT(travel_date,'%Y-%m-%d')`,
      [userId]
    );
    for (const used of usedRows) myMap.set(`${used.product_id}:${used.d}`, Number(used.used));
  }
  let list = rows.map((row) => serializeSession(
    row,
    userId ? (myMap.get(`${row.route_id}:${row.travel_day}`) ?? 0) : null
  ));
  if (q.status) list = list.filter((item) => item.status === q.status);
  reply(res, { list, total: list.length });
}));

/**
 * reqId 的两种来源：
 *   - 客户端带了 Idempotency-Key：用 (userId + key) 哈希，重放一定落到同一个 reqId，
 *     消费者那边 `tour_order.uk_order_req` 唯一键会直接判重 → 不会重复建单。
 *   - 没带：随机 UUID（前端 http.ts 其实总会带，这里只是兜底）。
 */
function resolveReqId(idempotencyKey: string | undefined, userId: number): string {
  if (!idempotencyKey) return randomUUID();
  return createHash('sha256').update(`seckill:${userId}:${idempotencyKey}`).digest('hex').slice(0, 32);
}

/** POST /v1/seckill/:routeId */
seckillRouter.post('/seckill/:routeId', authenticateJwt, requirePermission('order:seckill'), run(async (req, res) => {
  const routeId = Number(req.params.routeId);
  if (!Number.isInteger(routeId) || routeId <= 0) throw new ApiError(400, 10001, '路线ID不合法');

  const { date, people, contact_mobile } = bodySchema.parse(req.body);
  // 秒杀规则：每次只抢 1 人。前端输入框已锁死，这里再兜一层，防止脚本直接改请求体。
  if (people !== 1) throw new ApiError(409, 20010, '秒杀每次只能抢 1 人');
  if (date < new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)) {
    throw new ApiError(409, 20011, '该场次出行日期已过，无法秒杀');
  }
  const user = res.locals.user as AuthenticatedUserPayload;
  const userId = Number(user.id);

  const redis = getRedis();
  if (!redis || !isRedisReady()) throw new ApiError(503, 50001, '秒杀服务暂时不可用，请稍后重试');

  try {
    if (process.env.SECKILL_MQ !== 'memory') await getKafkaProducer();
  } catch {
    throw new ApiError(503, 50001, '秒杀服务暂时不可用，请稍后重试');
  }

  // ① 场次存在性 + 活动时间窗口 + 秒杀价/每人限购
  const [stockRows] = await pool.query<RowDataPacket[]>(
    `SELECT rs.seckill_total_seats AS total_seats, rs.seckill_sold_seats AS sold_seats,
            rs.seckill_start_at, rs.seckill_end_at, rs.seckill_enabled,
            rs.seckill_price_rmb, rs.seckill_per_user_limit, rs.seckill_title,
            p.base_price_rmb
       FROM route_stock rs JOIN travel_product p ON p.id = rs.route_id
      WHERE rs.route_id = ? AND rs.travel_date = ?`,
    [routeId, date]
  );
  if (!stockRows.length) throw new ApiError(404, 20016, '该日期没有秒杀场次');
  if (Number(stockRows[0].total_seats) <= 0) {
    reply(res, { status: 'sold_out', remaining: 0 });
    return;
  }
  if (!Number(stockRows[0].seckill_enabled)) {
    throw new ApiError(409, 20011, '秒杀活动当前未开放');
  }
  const now = Date.now();
  const startsAt = stockRows[0].seckill_start_at ? new Date(stockRows[0].seckill_start_at).getTime() : null;
  const endsAt = stockRows[0].seckill_end_at ? new Date(stockRows[0].seckill_end_at).getTime() : null;
  if (startsAt !== null && now < startsAt) throw new ApiError(409, 20011, '秒杀活动尚未开始');
  if (endsAt !== null && now > endsAt) throw new ApiError(409, 20011, '秒杀活动已结束');

  const perUserLimit = Math.max(1, Number(stockRows[0].seckill_per_user_limit ?? 1));
  if (people > perUserLimit) throw new ApiError(409, 20010, `该场次每人限购 ${perUserLimit} 人`);

  // 限购的真源是 MySQL 的有效单，不是 Redis 的 seckill:user 计数：
  // 计数 key 会因 TTL 到期、Redis 重启、历史对账清 key 而丢，丢了下单路径就放行，
  // 同一个账号能在同一场反复抢。这里在任何预扣之前先查一次有效单，已用满直接拒。
  const [usedRows] = await pool.query<RowDataPacket[]>(
    `SELECT COALESCE(SUM(traveler_count), 0) AS used
       FROM tour_order
      WHERE user_id = ? AND product_id = ? AND travel_date = ?
        AND order_source = 'SECKILL'
        AND status IN ('PENDING','PAID','CONFIRMED','COMPLETED')`,
    [userId, routeId, date]
  );
  const alreadyUsed = Number(usedRows[0]?.used ?? 0);
  if (alreadyUsed + people > perUserLimit) {
    throw new ApiError(
      409,
      20018,
      `本场你已抢购 ${alreadyUsed} 人，每人限购 ${perUserLimit} 人，不可重复抢购`
    );
  }
  const unitPrice = Number(stockRows[0].seckill_price_rmb ?? stockRows[0].base_price_rmb);
  if (!Number.isFinite(unitPrice) || unitPrice <= 0) throw new ApiError(409, 20011, '秒杀价未配置');
  const amount = (unitPrice * people).toFixed(2);

  // ② 幂等：同一个 Idempotency-Key 重放 → 直接返回上次的结果
  const reqId = resolveReqId(req.get('Idempotency-Key') ?? undefined, userId);
  const existingResult = await redis.get(redisKey(resultKeyOf(reqId)));
  if (existingResult) {
    reply(res, JSON.parse(String(existingResult)));
    return;
  }

  // ③ 同一用户同一场次 10 秒内只允许一笔（防连点 / 脚本），SET NX 本身就是原子的
  const lockKey = `lock:seckill:${userId}:${routeId}:${date}`;
  const acquired = await setNx(lockKey, reqId, LOCK_TTL_SECONDS);
  if (!acquired) throw new ApiError(409, 20015, '请勿重复提交，稍后可在「我的订单」查看结果');

  // ④ 库存 key 不存在说明没预热（Redis 重启 / 新加场次）→ 从 MySQL 回填，别把"没预热"当成"卖完了"
  const stockKey = stockKeyOf(routeId, date);
  if ((await readStock(stockKey)) === null) {
    const warmed = await warmUpStock(routeId, date);
    if (!warmed) {
      await cacheDel(lockKey);
      throw new ApiError(409, 20011, '秒杀场次库存未就绪，请稍后重试');
    }
  }

  // ⑤ Lua 原子预扣：库存 + 每人已购同一脚本判定，防止「先扣库存再查限购」的并发窗口
  const userKey = seckillUserKey(userId, routeId, date);
  const result = await preDeductSeckill(
    stockKey,
    userKey,
    people,
    perUserLimit,
    ttlForSeckillDate(date)
  );
  if (!result.ok) {
    await cacheDel(lockKey); // 锁要立刻释放，让用户能重试
    if (result.reason === 'sold_out') {
      reply(res, { status: 'sold_out', remaining: result.remaining ?? 0 });
      return;
    }
    if (result.reason === 'limit_exceeded') {
      throw new ApiError(409, 20010, `该场次每人限购 ${perUserLimit} 人`);
    }
    if (result.reason === 'not_warmed') {
      throw new ApiError(409, 20011, '秒杀场次库存未就绪，请稍后重试');
    }
    // redis_unavailable：直接拒绝，不降级打数据库（否则失去"用 Redis 挡流量"的意义）
    throw new ApiError(503, 50001, '秒杀服务暂时不可用，请稍后重试');
  }

  // ⑥ 预扣成功 → 发 MQ；发失败必须回补库存 + 回滚每人已购，否则名额和限购都被永久占用
  try {
    await publishSeckill({ reqId, userId, routeId, date, people, contactMobile: contact_mobile });
  } catch (error) {
    const refunded = await refundSeckillReservation(stockKey, userKey, people);
    if (refunded === null) {
      console.error(JSON.stringify({
        event: 'seckill.stock.refund_failed',
        reqId,
        routeId,
        date,
        people
      }));
    }
    await cacheDel(lockKey);
    console.error(JSON.stringify({
      event: 'seckill.kafka.publish_failed',
      reqId,
      message: error instanceof Error ? error.message : String(error)
    }));
    throw new ApiError(503, 50001, '秒杀服务暂时不可用，请稍后重试');
  }

  // ⑦ 先写一条 pending，避免前端轮询在消费者还没处理时读到"记录不存在"。
  //    payload 里带 req_id/价格：客户端重放或首屏直接展示都能拿到同一份金额。
  await redis.set(
    redisKey(resultKeyOf(reqId)),
    JSON.stringify({
      status: 'pending',
      order_id: null,
      req_id: reqId,
      unit_price: unitPrice.toFixed(2),
      amount
    }),
    'EX',
    RESULT_TTL_SECONDS
  );

  // 立即返回排队中（用户感知毫秒级）
  reply(res, {
    status: 'queued',
    req_id: reqId,
    remaining: result.remaining,
    unit_price: unitPrice.toFixed(2),
    amount
  }, 202);
}));

/** GET /v1/seckill/result/:reqId */
seckillRouter.get('/seckill/result/:reqId', authenticateJwt, run(async (req, res) => {
  const reqId = String(req.params.reqId);
  if (!/^[A-Za-z0-9-]{8,64}$/.test(reqId)) throw new ApiError(400, 10001, 'reqId不合法');

  const redis = getRedis();
  if (redis && isRedisReady()) {
    const raw = await redis.get(redisKey(resultKeyOf(reqId)));
    if (raw) {
      reply(res, JSON.parse(String(raw)));
      return;
    }
  }

  // 兜底：结果记录过期 / Redis 被清空时回查 MySQL。
  // 旧逻辑这里永远返回 pending，前端分不清"还在处理"和"记录已丢"，会把用户永远吊在转圈页。
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT id, status, total_amount, unit_price_rmb FROM tour_order WHERE req_id = ? LIMIT 1', [reqId]
  );
  if (rows.length) {
    reply(res, {
      status: 'success',
      order_id: Number(rows[0].id),
      order_status: rows[0].status,
      unit_price: rows[0].unit_price_rmb === null ? null : String(rows[0].unit_price_rmb),
      amount: String(rows[0].total_amount)
    });
    return;
  }
  reply(res, { status: 'pending', hint: '处理中或记录已过期，请稍后在「我的订单」查看' });
}));
