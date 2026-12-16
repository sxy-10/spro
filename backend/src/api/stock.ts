import { z } from 'zod';
import { PoolConnection, RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import { pool } from '../db/connection.js';
import { getRedis, isRedisReady, redisKey, refundSeckillReservation } from '../db/redis.js';
import { seckillStockKey, seckillUserKey } from './stockCache.js';
import { ApiError } from './core.js';

export const travelDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(
  value => !isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value);

/**
 * 订单出行日期 → YYYY-MM-DD（按本地时区取年月日）。
 *
 * 坑：mysql2 对 DATE 列默认返回 Date 对象，直接 toISOString() 会按 UTC 折算，
 * 东八区 00:00 的日期会被算成前一天 —— 于是取消订单时库存和限购计数
 * 回补到 "2026-12-08" 的 key，真正的 "2026-12-09" 没动过，用户退完就再也抢不了。
 */
export function orderTravelDate(value: unknown): string {
  if (value instanceof Date) {
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const d = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(value ?? '').slice(0, 10);
}

export async function lockSeats(conn: PoolConnection, routeId: string, date: string, people: number) {
  // Conditional UPDATE takes an InnoDB row lock and rechecks the condition after waiting.
  const [result] = await conn.query<ResultSetHeader>(`UPDATE route_stock SET locked_seats=locked_seats+?
    WHERE route_id=? AND travel_date=? AND total_seats-locked_seats-sold_seats>=?`, [people,routeId,date,people]);
  if (result.affectedRows !== 1) throw new ApiError(409,20010,'该日期余位不足');
}

export async function releaseSeats(conn: PoolConnection, order: RowDataPacket, sold = false) {
  if (!order.is_stock_locked) return; // Historical orders never acquired inventory.
  const [result] = await conn.query<ResultSetHeader>(`UPDATE route_stock
    SET locked_seats=locked_seats-?,sold_seats=sold_seats+?
    WHERE route_id=? AND travel_date=? AND locked_seats>=?`,
    [order.traveler_count,sold ? order.traveler_count : 0,order.product_id,order.travel_date,order.traveler_count]);
  if (result.affectedRows !== 1) throw new Error('Stock invariant violation');
}

/**
 * S1 / 组员1：退款回补库存。
 *
 * 支付时 releaseSeats(..., sold=true) 把「锁定」转成「已售」，同时清了 is_stock_locked；
 * 退款要把已售名额还回可售池，否则这条线路的名额会被退款订单永久占死。
 * 历史数据缺 product_id / travel_date 或库存行缺失时只告警不抛错 ——
 * 退款是资金侧动作，不能被库存侧的不一致卡住（宁可不回补，也不能退款失败）。
 */
export async function restoreSoldSeats(
  conn: PoolConnection,
  order: RowDataPacket
): Promise<boolean> {
  if (!order.product_id || !order.travel_date) return false;

  // ---------- 秒杀单：名额记在 seckill_sold_seats，不在普通 sold_seats ----------
  // 曾经这里先无条件减普通 sold_seats 并要求 affectedRows=1，秒杀单的 sold_seats 本来就是 0，
  // 守卫直接把流程 return false，后面的 seckill_sold_seats 回补永远走不到（B 端场次页「已售」
  // 减不下来、跟 Redis 剩余名额对不上）。秒杀单必须先回补自己的计数。
  if (String(order.order_source) === 'SECKILL') {
    const [seckill] = await conn.query<ResultSetHeader>(`UPDATE route_stock
      SET seckill_sold_seats=GREATEST(0, seckill_sold_seats-?)
      WHERE route_id=? AND travel_date=? AND seckill_sold_seats>=?`,
      [order.traveler_count, order.product_id, order.travel_date, order.traveler_count]);
    // 少数秒杀单同时锁过普通座位（is_stock_locked=1 的历史单），顺手回补；减不动不算失败
    await conn.query<ResultSetHeader>(`UPDATE route_stock
      SET sold_seats=sold_seats-?
      WHERE route_id=? AND travel_date=? AND sold_seats>=?`,
      [order.traveler_count, order.product_id, order.travel_date, order.traveler_count]);
    if (seckill.affectedRows !== 1) {
      console.warn(JSON.stringify({
        level: 'warn', event: 'stock.restore_seckill_skipped',
        order_no: order.order_no, route_id: String(order.product_id), travel_date: order.travel_date
      }));
    }
    return seckill.affectedRows === 1;
  }

  const [result] = await conn.query<ResultSetHeader>(`UPDATE route_stock
    SET sold_seats=sold_seats-?
    WHERE route_id=? AND travel_date=? AND sold_seats>=?`,
    [order.traveler_count, order.product_id, order.travel_date, order.traveler_count]);
  if (result.affectedRows !== 1) {
    console.warn(JSON.stringify({
      level: 'warn', event: 'stock.restore_skipped',
      order_no: order.order_no, route_id: String(order.product_id), travel_date: order.travel_date
    }));
    return false;
  }
  return true;
}

// Internal entry point for a verified payment provider callback; never trust a client "paid" flag.
export async function settlePaidOrder(orderId: string): Promise<void> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query<RowDataPacket[]>(`SELECT *,expires_at<=UTC_TIMESTAMP() AS is_expired
      FROM tour_order WHERE id=? FOR UPDATE`,[orderId]);
    const order=rows[0];
    if (!order) throw new ApiError(404,20016,'订单不存在');
    if (order.status === 'PAID') { await conn.commit(); return; }
    if (order.status !== 'PENDING' || !order.is_stock_locked || Number(order.is_expired) === 1) throw new ApiError(409,20011,'订单当前状态不允许支付');
    await releaseSeats(conn,order,true);
    await conn.query(`UPDATE tour_order SET status='PAID',paid_at=UTC_TIMESTAMP(),is_stock_locked=0 WHERE id=?`,[orderId]);
    await conn.commit();
  } catch (error) { await conn.rollback(); throw error; } finally { conn.release(); }
}

/**
 * 取消一笔待支付订单并回补名额。
 *
 * 普通单：locked_seats 减掉（releaseSeats）；
 * 秒杀单：名额记在 seckill_sold_seats，不能再走 releaseSeats，否则会把秒杀名额
 *         错误地算成普通已售。Redis 的剩余数在事务提交后由 releaseSeckillCache 回补。
 */
export async function cancelPendingOrder(conn: PoolConnection, order: RowDataPacket): Promise<void> {
  const people = Number(order.traveler_count) || 0;
  const day = orderTravelDate(order.travel_date);
  if (String(order.order_source) === 'SECKILL') {
    await conn.query<ResultSetHeader>(`UPDATE route_stock
      SET seckill_sold_seats=GREATEST(0, seckill_sold_seats-?)
      WHERE route_id=? AND travel_date=?`,
      [people, order.product_id, day]);
  } else {
    try {
      await releaseSeats(conn, order);
    } catch (error) {
      // 历史脏数据（线路被删、locked_seats 小于订单人数）不能阻止取消，否则整批超时任务都会回滚。
      console.warn(JSON.stringify({
        level: 'warn', event: 'order.cancel.release_failed',
        order_no: order.order_no, route_id: String(order.product_id), travel_date: order.travel_date,
        message: error instanceof Error ? error.message : String(error)
      }));
    }
  }
  await conn.query(
    `UPDATE tour_order SET status='CANCELLED',cancelled_at=UTC_TIMESTAMP(),is_stock_locked=0 WHERE id=?`,
    [order.id]
  );
}

/** 事务提交后回补 Redis：库存加回、每人已购计数减回，超时后用户可以重新抢。 */
export async function releaseSeckillCache(order: RowDataPacket): Promise<void> {
  if (String(order.order_source) !== 'SECKILL') return;
  const people = Number(order.traveler_count) || 0;
  // 必须按本地年月日取日期：toISOString() 走 UTC，东八区会被减一天，回补打到错误的 key。
  const day = orderTravelDate(order.travel_date);
  const result = await refundSeckillReservation(
    seckillStockKey(order.product_id, day),
    seckillUserKey(order.user_id, order.product_id, day),
    people
  );
  if (!result) {
    // 库存 key 没预热（Redis 刚重启 / 场次新加）时 refund 脚本整体跳过，
    // 但「每人已购」必须照样减回，否则用户取消后仍然被限购挡住。
    // 库存侧由 5 分钟一次的 reconcileSeckillStock 以 MySQL 为准重建。
    const redis = getRedis();
    if (redis && isRedisReady()) {
      const key = redisKey(seckillUserKey(order.user_id, order.product_id, day));
      try {
        const left = await redis.decrby(key, people);
        if (left < 0) await redis.set(key, '0', 'KEEPTTL');
      } catch (error) {
        console.warn(JSON.stringify({
          level: 'warn', event: 'seckill.cancel.user_counter_refund_failed',
          order_no: order.order_no, message: error instanceof Error ? error.message : String(error)
        }));
      }
    }
    console.warn(JSON.stringify({
      level: 'warn', event: 'seckill.cancel.stock_key_missing',
      order_no: order.order_no, route_id: String(order.product_id), travel_date: day
    }));
  }
}

/**
 * 扫描并取消超过 15 分钟支付时限的待支付订单。
 *
 * 普通单和秒杀单都处理：秒杀单 is_stock_locked=0，靠 order_source='SECKILL' 识别。
 * SKIP LOCKED 允许多实例并发跑同一个定时任务而不会重复取消。
 */
export async function expireUnpaidOrders(): Promise<number> {
  const conn = await pool.getConnection();
  const seckillCancelled: RowDataPacket[] = [];
  let cancelled = 0;
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query<RowDataPacket[]>(`SELECT * FROM tour_order
      WHERE status='PENDING' AND expires_at IS NOT NULL AND expires_at<=UTC_TIMESTAMP()
      ORDER BY expires_at,id LIMIT 100 FOR UPDATE SKIP LOCKED`);
    for (const order of rows) {
      await cancelPendingOrder(conn, order);
      cancelled += 1;
      if (String(order.order_source) === 'SECKILL') seckillCancelled.push(order);
    }
    await conn.commit();
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
  for (const order of seckillCancelled) await releaseSeckillCache(order);
  return cancelled;
}

