import { getRedis, isRedisReady, redisKey } from '../db/redis.js';
import { logger } from '../lib/logger.js';
import { ApiError } from './core.js';

interface DashboardSnapshot {
  today_orders: number;
  pending_confirms: number;
  today_revenue: string;
  active_routes: number;
  active_users?: number;
  generated_at: string;
}

interface DashboardHistoryPoint {
  t: string;
  orders: number;
  pending: number;
  onsale: number;
}

function dashboardKeys(agencyId: number | null) {
  const scope = agencyId === null ? 'dashboard:preagg' : `dashboard:preagg:agency:${agencyId}`;
  return { snapshotKey: redisKey(scope), historyKey: redisKey(`${scope}:history`) };
}

export async function writeDashboardPreagg(snapshot: DashboardSnapshot, agencyId: number | null) {
  const redis = getRedis();
  if (!redis || !isRedisReady()) throw new ApiError(503, 50001, '预聚合结果暂不可用');
  const { snapshotKey, historyKey } = dashboardKeys(agencyId);
  await redis.set(snapshotKey, JSON.stringify(snapshot), 'EX', 7200);
  const point: DashboardHistoryPoint = {
    t: snapshot.generated_at,
    orders: snapshot.today_orders,
    pending: snapshot.pending_confirms,
    onsale: snapshot.active_routes
  };
  try {
    await redis.multi().lpush(historyKey, JSON.stringify(point))
      .ltrim(historyKey, 0, 47).expire(historyKey, 24 * 60 * 60).exec();
  } catch (error) {
    logger.warn({ event: 'dashboard.preagg.history_failed', agencyId, message: String(error) });
  }
}

export async function readDashboardPreagg(agencyId: number | null) {
  const redis = getRedis();
  if (!redis || !isRedisReady()) throw new ApiError(503, 50001, '预聚合结果暂不可用');
  const { snapshotKey, historyKey } = dashboardKeys(agencyId);
  const cached = await redis.get(snapshotKey);
  if (!cached) throw new ApiError(404, 20016, '预聚合结果尚未生成，等待 dashboard-preagg 任务');
  const snapshot = JSON.parse(cached) as DashboardSnapshot;
  let history: DashboardHistoryPoint[] = [];
  try {
    const points = await redis.lrange(historyKey, 0, 47);
    history = points.flatMap(point => {
      try {
        const parsed = JSON.parse(point) as DashboardHistoryPoint;
        return parsed && typeof parsed.t === 'string' ? [parsed] : [];
      } catch {
        return [];
      }
    }).reverse();
  } catch (error) {
    logger.warn({ event: 'dashboard.preagg.history_read_failed', agencyId, message: String(error) });
  }
  return { ...snapshot, history };
}
