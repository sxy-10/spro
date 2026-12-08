import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { RowDataPacket } from 'mysql2/promise';
import { pool } from '../db/connection.js';
import { getRedis, isRedisReady, redisKey } from '../db/redis.js';
import { expireUnpaidOrders } from './stock.js';
import { warmUpMissingSeckillStock } from './stockCache.js';
import { ApiError, reply, run } from './core.js';
import { logger } from '../lib/logger.js';

export const internalRouter = Router();
const TIMER_NAMES = ['expire-orders', 'refresh-stock', 'seckill-toggle', 'dashboard-preagg'] as const;
type TimerName = (typeof TIMER_NAMES)[number];
const INTERNAL_WINDOW_MS = 5 * 60 * 1000;
const NONCE_TTL_SECONDS = 5 * 60;

/**
 * 预聚合快照历史（大屏走势图的数据源）。
 *
 * 为什么由后端存而不是前端自己攒：前端攒的点刷新页面就没了，页面没开期间 Quartz 跑的
 * 那几轮也会丢。存 Redis 列表后，任何一端打开大屏看到的都是同一份完整历史。
 *
 * 保留 48 条 ≈ 4 小时（Quartz 周期 5 分钟）；键 24 小时过期，避免长期堆积。
 */
const PREAGG_HISTORY_KEY = 'dashboard:preagg:history';
const PREAGG_HISTORY_LIMIT = 48;
const PREAGG_HISTORY_TTL_SECONDS = 24 * 60 * 60;

/** 走势图上的一个快照点：只留画图需要的四个字段，不复制整份快照。 */
interface PreaggHistoryPoint {
  t: string;
  orders: number;
  pending: number;
  onsale: number;
}

const isPrivateAddress = (address: string): boolean => {
  const ip = address.startsWith('::ffff:') ? address.slice(7) : address;
  const version = isIP(ip);
  if (version === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  if (version === 6) {
    const normalized = ip.toLowerCase();
    return normalized === '::1' || normalized.startsWith('fc') ||
      normalized.startsWith('fd') || normalized.startsWith('fe80:');
  }
  return false;
};

function requestSignature(method: string, path: string, timestamp: string, nonce: string, body: unknown, secret: string): string {
  const bodyHash = createHash('sha256').update(JSON.stringify(body ?? {})).digest('hex');
  const payload = [method.toUpperCase(), path, timestamp, nonce, bodyHash].join('\n');
  return createHmac('sha256', secret).update(payload).digest('hex');
}

export const signInternalRequest = requestSignature;

function isValidHexDigest(value: string): boolean {
  return /^[a-f0-9]{64}$/i.test(value);
}

function secureEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

async function authenticateInternal(req: Request, res: Response, next: NextFunction): Promise<void> {
  const remoteAddress = req.socket.remoteAddress ?? '';
  const configured = (process.env.INTERNAL_ALLOWED_IPS ?? '')
    .split(',')
    .map((ip) => ip.trim())
    .filter(Boolean);
  const normalizedRemote = remoteAddress.startsWith('::ffff:') ? remoteAddress.slice(7) : remoteAddress;
  const normalizedAllowlist = configured.map((ip) => ip.startsWith('::ffff:') ? ip.slice(7) : ip);
  if (
    !isPrivateAddress(remoteAddress) ||
    normalizedAllowlist.length === 0 ||
    !normalizedAllowlist.includes(normalizedRemote)
  ) {
    res.status(404).end();
    return;
  }

  const secret = process.env.INTERNAL_API_SECRET;
  if (!secret || secret.length < 32) {
    next(new ApiError(503, 50001, '内部接口尚未配置'));
    return;
  }

  const timestamp = req.get('X-Timestamp') ?? '';
  const nonce = req.get('X-Nonce') ?? '';
  const signature = req.get('X-Internal-Key') ?? '';
  const timestampValue = Number(timestamp);
  if (
    !/^\d{13}$/.test(timestamp) ||
    !Number.isSafeInteger(timestampValue) ||
    Math.abs(Date.now() - timestampValue) > INTERNAL_WINDOW_MS ||
    !/^[A-Za-z0-9-]{16,128}$/.test(nonce) ||
    !isValidHexDigest(signature)
  ) {
    next(new ApiError(401, 20012, '内部请求认证失败'));
    return;
  }

  const path = req.originalUrl.split('?')[0];
  const expected = requestSignature(req.method, path, timestamp, nonce, req.body, secret);
  if (!secureEqual(signature, expected)) {
    next(new ApiError(401, 20012, '内部请求认证失败'));
    return;
  }

  const redis = getRedis();
  if (!redis || !isRedisReady()) {
    next(new ApiError(503, 50001, '内部接口暂不可用'));
    return;
  }
  try {
    const result = await redis.set(redisKey(`internal:nonce:${nonce}`), '1', 'EX', NONCE_TTL_SECONDS, 'NX');
    if (result !== 'OK') {
      next(new ApiError(401, 20012, '内部请求认证失败'));
      return;
    }
    next();
  } catch (error) {
    next(error);
  }
}

internalRouter.use(authenticateInternal);

async function runTimer(task: TimerName): Promise<Record<string, unknown>> {
  if (task === 'expire-orders') {
    let processed = 0;
    for (let batch = 0; batch < 10; batch += 1) {
      const count = await expireUnpaidOrders();
      processed += count;
      if (count < 100) break;
    }
    return { task, processed };
  }
  if (task === 'refresh-stock') {
    return { task, ...(await warmUpMissingSeckillStock()) };
  }
  if (task === 'seckill-toggle') {
    const [result] = await pool.query(
      `UPDATE route_stock
          SET seckill_enabled = (
            seckill_total_seats > seckill_sold_seats AND
            (seckill_start_at IS NULL OR seckill_start_at <= UTC_TIMESTAMP()) AND
            (seckill_end_at IS NULL OR seckill_end_at >= UTC_TIMESTAMP())
          )
        WHERE seckill_total_seats > 0`
    );
    return { task, changed: (result as { affectedRows: number }).affectedRows };
  }

  const [rows] = await pool.query<RowDataPacket[]>(`
    SELECT
      (SELECT COUNT(*) FROM tour_order WHERE DATE(created_at)=UTC_DATE()) AS today_orders,
      (SELECT COUNT(*) FROM tour_order WHERE status IN ('PENDING','PAID')) AS pending_confirms,
      (SELECT COALESCE(SUM(total_amount),0) FROM tour_order
        WHERE DATE(created_at)=UTC_DATE() AND status IN ('PAID','CONFIRMED','COMPLETED')) AS today_revenue,
      (SELECT COUNT(*) FROM travel_product WHERE status='ON_SALE') AS active_routes,
      (SELECT COUNT(*) FROM sys_user WHERE status='ACTIVE') AS active_users
  `);
  const snapshot = {
    today_orders: Number(rows[0].today_orders),
    pending_confirms: Number(rows[0].pending_confirms),
    today_revenue: String(rows[0].today_revenue),
    active_routes: Number(rows[0].active_routes),
    active_users: Number(rows[0].active_users),
    generated_at: new Date().toISOString()
  };
  const redis = getRedis();
  if (!redis || !isRedisReady()) throw new ApiError(503, 50001, '预聚合结果暂不可用');
  await redis.set(redisKey('dashboard:preagg'), JSON.stringify(snapshot), 'EX', 7200);

  // 历史点：每轮预聚合（Quartz 自动 / 前端「立即预聚合」手动）都追加一个，
  // 不按"数字是否变化"去重——大屏要证明的是"任务在按时跑"，不是"数字在变"。
  // 写失败只记日志，不影响快照本身：走势图缺一个点 < 整轮预聚合失败。
  const historyKey = redisKey(PREAGG_HISTORY_KEY);
  const point: PreaggHistoryPoint = {
    t: snapshot.generated_at,
    orders: snapshot.today_orders,
    pending: snapshot.pending_confirms,
    onsale: snapshot.active_routes
  };
  try {
    await redis
      .multi()
      .lpush(historyKey, JSON.stringify(point))
      .ltrim(historyKey, 0, PREAGG_HISTORY_LIMIT - 1)
      .expire(historyKey, PREAGG_HISTORY_TTL_SECONDS)
      .exec();
  } catch (error) {
    logger.warn({
      event: 'dashboard.preagg.history_failed',
      message: error instanceof Error ? error.message : String(error)
    });
  }

  return { task, ...snapshot };
}

/**
 * 只读预聚合快照（S4 新增，配合 T4 的 dashboard-preagg 任务）。
 *
 * 为什么放在 /internal 而不是 /v1：快照里是全平台口径的经营数字，不是某个机构的数据，
 * 不该经用户态接口暴露。它只由 BFF 用内部签名读取，公网来源照旧空 404。
 *
 * 语义三态：key 存在 → 200 + 快照（generated_at 即"这批数字是什么时候算的"）；
 * key 不存在 → 404/20016（BFF 据此显示"预聚合尚未生成"）；Redis 不可用 → 503。
 */
internalRouter.get('/dashboard/preagg', run(async (_req, res) => {
  const redis = getRedis();
  if (!redis || !isRedisReady()) throw new ApiError(503, 50001, '预聚合结果暂不可用');
  const cached = await redis.get(redisKey('dashboard:preagg'));
  if (!cached) throw new ApiError(404, 20016, '预聚合结果尚未生成，等待 dashboard-preagg 任务');
  const snapshot = JSON.parse(cached) as Record<string, unknown>;

  // LPUSH 追加出来的是"新 → 旧"，反转成时间正序，图表 x 轴才是从左到右。
  // 历史读失败不降级成 503：快照本身还有，只是少一条曲线，前端画单点即可。
  let history: PreaggHistoryPoint[] = [];
  try {
    const raw = await redis.lrange(redisKey(PREAGG_HISTORY_KEY), 0, PREAGG_HISTORY_LIMIT - 1);
    history = raw
      .map((item) => {
        try {
          return JSON.parse(item) as PreaggHistoryPoint;
        } catch {
          return null;
        }
      })
      .filter((item): item is PreaggHistoryPoint => item !== null && typeof item.t === 'string')
      .reverse();
  } catch (error) {
    logger.warn({
      event: 'dashboard.preagg.history_read_failed',
      message: error instanceof Error ? error.message : String(error)
    });
  }

  reply(res, { ...snapshot, history });
}));

internalRouter.post('/timers/:task', run(async (req, res) => {
  const task = req.params.task as TimerName;
  if (!TIMER_NAMES.includes(task)) throw new ApiError(404, 20016, '接口不存在');
  const redis = getRedis();
  if (!redis || !isRedisReady()) throw new ApiError(503, 50001, '内部接口暂不可用');

  const bucket = Math.floor(Date.now() / 60_000);
  const resultKey = redisKey(`internal:timer:result:${task}:${bucket}`);
  const lockKey = redisKey(`internal:timer:lock:${task}:${bucket}`);
  // force=1 只跳过"同一分钟复用首个结果"，锁照旧要抢：并发保护不能为了多记一个快照而放弃。
  // 验签只覆盖 path（见本文件上方 req.originalUrl.split('?')[0]），URL 加 query 不影响签名。
  const force = req.query.force === '1' || req.query.force === 'true';
  const cached = force ? null : await redis.get(resultKey);
  if (cached) {
    reply(res, JSON.parse(cached));
    return;
  }

  const lockToken = randomUUID();
  const acquired = await redis.set(lockKey, lockToken, 'EX', 600, 'NX');
  if (acquired !== 'OK') {
    const completed = await redis.get(resultKey);
    if (completed) {
      reply(res, JSON.parse(completed));
      return;
    }
    throw new ApiError(409, 20015, '该定时任务正在执行');
  }

  try {
    logger.info({ event: 'internal.timer.started', task });
    const result = await runTimer(task);
    const encoded = JSON.stringify(result);
    await redis.set(resultKey, encoded, 'EX', 600);
    logger.info({ event: 'internal.timer.completed', task, result });
    reply(res, result);
  } catch (error) {
    logger.error({
      event: 'internal.timer.failed',
      task,
      message: error instanceof Error ? error.message : String(error)
    });
    throw error;
  } finally {
    await redis.eval(
      `if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) else return 0 end`,
      1,
      lockKey,
      lockToken
    );
  }
}));
