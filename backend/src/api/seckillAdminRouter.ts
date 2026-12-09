import { Router, Request } from 'express';
import { z } from 'zod';
import { RowDataPacket } from 'mysql2/promise';
import { pool } from '../db/connection.js';
import { ApiError, reply, run, write } from './core.js';
import { requireAction } from '../auth/rbac.js';
import { warmUpStock } from './stockCache.js';

/**
 * B 端秒杀活动管理（S1）
 *
 * GET  /v1/admin/seckill/sessions                 本社线路的场次/状态/剩余/已售
 * PUT  /v1/admin/seckill/sessions/:routeId/:date  改名额、秒杀价、时间窗、开关、每人限购
 *
 * 权限码 seckill:activity:query / seckill:activity:update，与 SPA 菜单同码。
 * 写接口走 core.write：幂等键 + 请求签名 + 审计，和订单/线路写接口同一套闸门。
 */
export const seckillAdminRouter = Router();

const agencyOf = (req: Request) =>
  (req.res!.locals as { user: { agency_id: number | null; id: number; nickname: string } }).user;

const isSuperAdmin = (req: Request): boolean =>
  ((req.res!.locals as { user?: { roles?: string[] } }).user?.roles ?? []).includes('SUPER_ADMIN');

const querySchema = z.object({
  route_id: z.coerce.number().int().positive().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  status: z.enum(['active', 'not_started', 'ended', 'sold_out', 'disabled']).optional()
}).strict();

type CampaignStatus = 'active' | 'not_started' | 'ended' | 'sold_out' | 'disabled';

function campaignStatus(row: RowDataPacket, now = Date.now()): CampaignStatus {
  const total = Number(row.total_seats ?? 0);
  const sold = Number(row.sold_seats ?? 0);
  // 出行日期已过的场次统一显示已结束，避免后台还挂着“进行中”。
  if (serializeDate(row.travel_date) < new Date(now + 8 * 3600 * 1000).toISOString().slice(0, 10)) return 'ended';
  const startsAt = row.start_at ? new Date(row.start_at).getTime() : null;
  const endsAt = row.end_at ? new Date(row.end_at).getTime() : null;
  // 未到开抢时间优先判定为“未开始”，开关状态只影响已开始/已结束的场次。
  if (startsAt !== null && now < startsAt) return 'not_started';
  if (!Number(row.seckill_enabled) || total <= 0) return 'disabled';
  if (endsAt !== null && now > endsAt) return 'ended';
  if (Math.max(0, total - sold) <= 0) return 'sold_out';
  return 'active';
}

function moneyOrNull(value: unknown): string | null {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new ApiError(400, 10001, '秒杀价必须大于 0');
  return number.toFixed(2);
}

function dateOrThrow(value: string, field: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new ApiError(400, 10001, `${field} 不是合法时间`);
  return date;
}

function serializeDate(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value ?? '').slice(0, 10);
}

function serializeSession(row: RowDataPacket) {
  const total = Number(row.total_seats ?? 0);
  const sold = Number(row.sold_seats ?? 0);
  return {
    route_id: String(row.route_id),
    route_title: String(row.route_title ?? ''),
    title: row.seckill_title ? String(row.seckill_title) : String(row.route_title ?? ''),
    travel_date: serializeDate(row.travel_date),
    start_at: row.start_at ? new Date(row.start_at).toISOString() : null,
    end_at: row.end_at ? new Date(row.end_at).toISOString() : null,
    total_seats: total,
    sold_seats: sold,
    remaining_seats: Math.max(0, total - sold),
    seckill_price_rmb: row.seckill_price_rmb === null || row.seckill_price_rmb === undefined
      ? null : String(row.seckill_price_rmb),
    base_price_rmb: row.base_price_rmb === null || row.base_price_rmb === undefined
      ? null : String(row.base_price_rmb),
    per_user_limit: Math.max(1, Number(row.seckill_per_user_limit ?? row.per_user_limit ?? 1)),
    status: campaignStatus(row),
    enabled: Boolean(Number(row.seckill_enabled))
  };
}

seckillAdminRouter.get('/admin/seckill/sessions', requireAction('seckill:activity', 'query'), run(async (req, res) => {
  const q = querySchema.parse(req.query);
  const user = agencyOf(req);
  const conds = ['1=1'];
  const params: unknown[] = [];
  if (user.agency_id != null && !isSuperAdmin(req)) { conds.push('p.agency_id = ?'); params.push(user.agency_id); }
  if (q.route_id) { conds.push('rs.route_id = ?'); params.push(q.route_id); }
  if (q.date) { conds.push('rs.travel_date = ?'); params.push(q.date); }
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT rs.route_id, rs.travel_date,
            rs.seckill_total_seats AS total_seats, rs.seckill_sold_seats AS sold_seats,
            rs.seckill_start_at AS start_at, rs.seckill_end_at AS end_at,
            rs.seckill_enabled, rs.seckill_price_rmb, rs.seckill_per_user_limit,
            rs.seckill_title, p.title AS route_title, p.base_price_rmb
       FROM route_stock rs JOIN travel_product p ON p.id = rs.route_id
      WHERE ${conds.join(' AND ')} AND rs.seckill_total_seats > 0
      ORDER BY rs.travel_date DESC, rs.route_id ASC
      LIMIT 200`,
    params
  );
  let list = rows.map(serializeSession);
  if (q.status) list = list.filter((item) => item.status === q.status);
  reply(res, { list, total: list.length });
}));

const updateSchema = z.object({
  seckill_total_seats: z.coerce.number().int().min(0).max(99999),
  seckill_price_rmb: z.union([z.number(), z.string(), z.null()]).optional(),
  seckill_start_at: z.string().min(1).max(40),
  seckill_end_at: z.string().min(1).max(40),
  seckill_enabled: z.boolean(),
  seckill_per_user_limit: z.coerce.number().int().min(1).max(10).default(1),
  seckill_title: z.string().trim().max(60).nullable().optional()
}).strict();

seckillAdminRouter.put(
  '/admin/seckill/sessions/:routeId/:date',
  requireAction('seckill:activity', 'update'),
  run(async (req, res) => {
    const routeId = Number(req.params.routeId);
    const date = String(req.params.date);
    if (!Number.isInteger(routeId) || routeId <= 0) throw new ApiError(400, 10001, '路线ID不合法');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ApiError(400, 10001, '日期格式必须是 YYYY-MM-DD');

    const body = updateSchema.parse(req.body ?? {});
    const startAt = dateOrThrow(body.seckill_start_at, '开始时间');
    const endAt = dateOrThrow(body.seckill_end_at, '结束时间');
    if (startAt.getTime() >= endAt.getTime()) throw new ApiError(409, 20010, '开始时间必须早于结束时间');

    const user = agencyOf(req);
    const superAdmin = isSuperAdmin(req);
    await write(req, res, async (conn) => {
      const [products] = await conn.query<RowDataPacket[]>(
        `SELECT id, agency_id, title FROM travel_product WHERE id=? AND status='ON_SALE'`,
        [routeId]
      );
      if (!products.length) throw new ApiError(404, 20016, '线路不存在或已下架');
      if (!superAdmin && user.agency_id != null && Number(products[0].agency_id) !== Number(user.agency_id)) {
        throw new ApiError(404, 20016, '该线路不属于当前旅行社');
      }
      // 允许给还没有库存记录的新日期直接开场次：先补一条普通库存（默认 50 席），再改秒杀字段。
      await conn.query(
        `INSERT INTO route_stock (route_id, travel_date, total_seats, locked_seats, sold_seats, version)
         VALUES (?, ?, 50, 0, 0, 0)
         ON DUPLICATE KEY UPDATE route_id = route_id`,
        [routeId, date]
      );
      const [rows] = await conn.query<RowDataPacket[]>(
        `SELECT rs.seckill_sold_seats, p.agency_id, p.title
           FROM route_stock rs JOIN travel_product p ON p.id = rs.route_id
          WHERE rs.route_id = ? AND rs.travel_date = ? FOR UPDATE`,
        [routeId, date]
      );
      if (!rows.length) throw new ApiError(404, 20016, '该线路没有对应日期的库存记录');
      if (!superAdmin && user.agency_id != null && Number(rows[0].agency_id) !== Number(user.agency_id)) {
        throw new ApiError(404, 20016, '该线路不属于当前旅行社');
      }
      const sold = Number(rows[0].seckill_sold_seats ?? 0);
      if (body.seckill_total_seats < sold) {
        throw new ApiError(409, 20010, `名额不能小于已售 ${sold}`);
      }

      await conn.query(
        `UPDATE route_stock
            SET seckill_total_seats=?, seckill_price_rmb=?, seckill_start_at=?,
                seckill_end_at=?, seckill_enabled=?, seckill_per_user_limit=?, seckill_title=?
          WHERE route_id=? AND travel_date=?`,
        [
          body.seckill_total_seats,
          moneyOrNull(body.seckill_price_rmb),
          startAt,
          endAt,
          body.seckill_enabled ? 1 : 0,
          body.seckill_per_user_limit,
          body.seckill_title?.trim() || rows[0].title,
          routeId,
          date
        ]
      );
      try {
        await conn.query(
          `INSERT INTO sys_audit_log (operator_id, operator_name, action, object_type, object_no, detail, trace_id)
           VALUES (?,?,?,?,?,?,?)`,
          [user.id, user.nickname, '更新秒杀活动', 'route_stock', `${routeId}:${date}`,
            `名额 ${body.seckill_total_seats}，价 ${moneyOrNull(body.seckill_price_rmb) ?? '原价'}，限购 ${body.seckill_per_user_limit}`,
            null]
        );
      } catch { /* 审计失败不阻断业务 */ }

      const [updated] = await conn.query<RowDataPacket[]>(
        `SELECT rs.route_id, rs.travel_date,
                rs.seckill_total_seats AS total_seats, rs.seckill_sold_seats AS sold_seats,
                rs.seckill_start_at AS start_at, rs.seckill_end_at AS end_at,
                rs.seckill_enabled, rs.seckill_price_rmb, rs.seckill_per_user_limit,
                rs.seckill_title, p.title AS route_title, p.base_price_rmb
           FROM route_stock rs JOIN travel_product p ON p.id = rs.route_id
          WHERE rs.route_id = ? AND rs.travel_date = ?`,
        [routeId, date]
      );
      return { data: serializeSession(updated[0]) };
    });
    // 事务已提交后再刷新 Redis，避免预热读到未提交的旧名额。
    await warmUpStock(routeId, date).catch(() => false);
  })
);
