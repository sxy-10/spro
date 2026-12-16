import { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { ApiError, maskMobile } from './core.js';
import {
  decideRefundApprove, decideRefundReject, normalizeAmount,
  REFUNDED_STATUS, REFUNDING_STATUS
} from './orderState.js';
import { releaseSeckillCache, restoreSoldSeats } from './stock.js';
import { notifyUserQuietly } from './notifications.js';

/**
 * S1 补：退款审批——B 端（商家）与 P 端（平台）共用同一份实现
 *
 * 为什么抽出来：审批逻辑涉及「状态机 + 库存回补 + 资金流水 + 审计」四件事，
 * 商家路由和平台路由各写一遍，将来改一处忘一处必然对不上账。这里只做一件事：
 * 给定订单与动作，事务内完成状态流转，返回可直接 reply 的数据。
 *
 * 约定：
 *   - agencyId 传 null 表示平台视角（可审批全平台订单）；传数字则只允许本社订单；
 *   - approve：先回补库存再改状态（与 C 端旧逻辑一致：资金动作不能被库存不一致卡住时，
 *     也至少要保证库存不会漏回补，故库存先行）；
 *   - reject：只回退状态，不动 payment_record（钱本来就没退）。
 */

/**
 * 写审计日志（sys_audit_log 真实列：actor_id / action / resource_type / resource_id /
 * request_method / request_path / before_data / after_data / trace_id / result）。
 *
 * 历史坑：这里原先按 operator_id / operator_name / object_type / object_no / detail 写，
 * 这几个列在 sys_audit_log 里根本不存在 → 每条 INSERT 都抛错，又被 catch 吞掉，
 * 于是「退款审批」在审计表里一条记录都没有（2026-12-13 核对确认）。审计失败仍不阻断业务，
 * 但失败必须能看见：打一条 warn，不再静默。
 */
const audit = async (
  conn: PoolConnection,
  input: {
    actorId: number | null;
    action: string;
    orderNo: string;
    requestPath: string;
    detail: string;
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
  }
) => {
  try {
    await conn.query(
      `INSERT INTO sys_audit_log
         (actor_id, action, resource_type, resource_id, request_method, request_path,
          before_data, after_data, trace_id, result)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [
        input.actorId,
        input.action,
        'ORDER',
        input.orderNo,
        'POST',
        input.requestPath,
        input.before ? JSON.stringify(input.before) : null,
        input.after ? JSON.stringify(input.after) : null,
        null,
        'SUCCESS'
      ]
    );
  } catch (error) {
    console.warn(JSON.stringify({
      event: 'audit.write_failed',
      action: input.action,
      order_no: input.orderNo,
      message: error instanceof Error ? error.message : String(error)
    }));
  }
};

export interface ReviewRefundOptions {
  orderId: number | string;
  action: 'approve' | 'reject';
  reviewerId: number;
  reviewerName: string;
  remark: string;
  /** null / undefined = 平台视角（全平台可审）；数字 = 只审本社订单 */
  agencyId?: number | null;
}

export async function reviewRefund(conn: PoolConnection, opts: ReviewRefundOptions) {
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT o.*, p.agency_id FROM tour_order o
       LEFT JOIN travel_product p ON p.id = o.product_id
      WHERE o.id = ? FOR UPDATE`, [opts.orderId]
  );
  if (!rows.length) throw new ApiError(404, 20016, '订单不存在');

  const order = rows[0];
  if (opts.agencyId != null && Number(order.agency_id) !== Number(opts.agencyId)) {
    throw new ApiError(404, 20016, '订单不存在或无权处理');
  }

  // 昵称可能为空（后台批量建的测试账号），空名字会把审计写成一列 NULL，退回用 user_id 兜底
  const reviewer = (opts.reviewerName ?? '').trim() || `用户${opts.reviewerId}`;

  // 退款金额以支付流水为真相：秒杀单不能按原价退，也不能按线路 base_price 退。
  const [paidRows] = await conn.query<RowDataPacket[]>(
    'SELECT amount, refunded_at FROM payment_record WHERE order_id=? LIMIT 1',
    [opts.orderId]
  );
  const amount = normalizeAmount(paidRows[0]?.amount ?? order.total_amount);

  if (opts.action === 'approve') {
    const decision = decideRefundApprove(order.status);
    if (decision === 'REPLAY') {
      return {
        data: {
          order_id: String(order.id), order_no: order.order_no, status: REFUNDED_STATUS,
          amount, refund_reason: order.refund_reason ?? null,
          refunded_at: order.refunded_at ?? null, replayed: true
        }
      };
    }
    if (decision === 'REJECT') {
      throw new ApiError(409, 20011, `当前状态为「${order.status}」，只有退款审核中（REFUNDING）的订单可审批`);
    }

    await restoreSoldSeats(conn, order);
    await conn.query(
      `UPDATE tour_order SET status='REFUNDED', refunded_at=UTC_TIMESTAMP(),
         refund_reviewed_by=?, refund_reviewed_at=UTC_TIMESTAMP(), refund_review_remark=?
       WHERE id=?`,
      [reviewer, opts.remark || '审批通过', opts.orderId]
    );
    await conn.query(
      `UPDATE payment_record SET status='REFUNDED', refunded_at=UTC_TIMESTAMP(),
         refund_reason=COALESCE(refund_reason, ?)
       WHERE order_id=?`,
      [order.refund_reason ?? opts.remark ?? '审批通过', opts.orderId]
    );
    const [pay] = await conn.query<RowDataPacket[]>(
      'SELECT amount, refunded_at FROM payment_record WHERE order_id=?', [opts.orderId]
    );
    // 秒杀单退款要把「库存 + 每人已购」一起回补：只减限购计数会让名额永久消失，
    // 只加库存又会让用户退完再买不了。与取消订单共用同一入口，避免两条路径各写一份。
    await releaseSeckillCache(order);
    await audit(conn, {
      actorId: opts.reviewerId ?? null,
      action: '退款审批通过',
      orderNo: String(order.order_no),
      requestPath: opts.agencyId == null ? '/v1/platform/refunds/:id/approve' : '/v1/admin/orders/:id/refund/approve',
      detail: `${reviewer} 审批通过，退款 ¥${amount}；${opts.remark || '审批通过'}`,
      before: { status: order.status, refund_reason: order.refund_reason ?? null },
      after: { status: REFUNDED_STATUS, amount, remark: opts.remark || '审批通过' }
    });
    if (order.user_id) {
      await notifyUserQuietly({
        userId: Number(order.user_id),
        category: 'REFUND',
        title: '退款已通过',
        content: `订单 ${order.order_no} 的退款 ¥${amount} 已审批通过，名额已释放。`,
        bizNo: String(order.order_no),
        eventKey: `refund:${order.id}:approved`
      }, conn);
    }
    return {
      data: {
        order_id: String(order.id), order_no: order.order_no, status: REFUNDED_STATUS,
        amount, refund_reason: order.refund_reason ?? null,
        refunded_at: pay[0]?.refunded_at ?? new Date().toISOString(),
        reviewer, replayed: false
      }
    };
  }

  const rejectDecision = decideRefundReject(order.status);
  if (rejectDecision === 'REPLAY') {
    return {
      data: {
        order_id: String(order.id), order_no: order.order_no, status: order.status,
        amount, replayed: true, message: '该订单当前没有待审批的退款申请'
      }
    };
  }
  if (rejectDecision === 'REJECT') {
    throw new ApiError(409, 20011, `当前状态为「${order.status}」，无法驳回退款`);
  }

  const backTo = String(order.refund_prev_status ?? 'PAID');
  await conn.query(
    `UPDATE tour_order SET status=?, refund_requested_at=NULL, refund_prev_status=NULL,
       refund_reviewed_by=?, refund_reviewed_at=UTC_TIMESTAMP(), refund_review_remark=?
     WHERE id=?`,
    [backTo, reviewer, opts.remark || '驳回退款申请', opts.orderId]
  );
  await audit(conn, {
    actorId: opts.reviewerId ?? null,
    action: '退款驳回',
    orderNo: String(order.order_no),
    requestPath: opts.agencyId == null ? '/v1/platform/refunds/:id/reject' : '/v1/admin/orders/:id/refund/reject',
    detail: `${reviewer} 驳回退款，订单回到 ${backTo}；${opts.remark || '驳回退款申请'}`,
    before: { status: order.status, refund_reason: order.refund_reason ?? null },
    after: { status: backTo, remark: opts.remark || '驳回退款申请' }
  });
  if (order.user_id) {
    await notifyUserQuietly({
      userId: Number(order.user_id),
      category: 'REFUND',
      title: '退款申请未通过',
      content: `订单 ${order.order_no} 的退款申请未通过：${opts.remark || '不符合退款条件'}，订单已恢复为 ${backTo}。`,
      bizNo: String(order.order_no),
      eventKey: `refund:${order.id}:rejected:${Date.now()}`
    }, conn);
  }
  return {
    data: {
      order_id: String(order.id), order_no: order.order_no, status: backTo,
      amount, refund_reason: order.refund_reason ?? null,
      reviewer, replayed: false
    }
  };
}

/** 待审批退款列表（B 端按商家过滤、P 端全量），两端共用一条 SQL 口径 */
export async function listRefundRequests(
  conn: { query: Function },
  opts: { agencyId?: number | null; limit?: number | string } = {}
  ) {
  const conds = ["o.status='REFUNDING'"];
  const params: unknown[] = [];
  if (opts.agencyId != null) { conds.push('p.agency_id = ?'); params.push(opts.agencyId); }
  const [rows] = await conn.query(
    `SELECT o.id AS order_id, o.order_no, p.title AS route_title, a.agency_name,
       o.traveler_count AS people_count, o.total_amount AS amount, o.status,
       o.refund_reason, o.refund_requested_at, o.contact_phone, u.nickname AS customer
     FROM tour_order o
     LEFT JOIN travel_product p ON p.id = o.product_id
     LEFT JOIN travel_agency a ON a.id = p.agency_id
     LEFT JOIN sys_user u ON u.id = o.user_id
     WHERE ${conds.join(' AND ')}
     ORDER BY o.refund_requested_at ASC LIMIT ?`,
    [...params, Math.min(Number(opts.limit) || 20, 50)]
  );
  return (rows as RowDataPacket[]).map((row) => ({
    ...row,
    order_id: String(row.order_id),
    amount: normalizeAmount(row.amount),
    contact_phone: row.contact_phone ? maskMobile(row.contact_phone) : null
  }));
}

export const REFUND_PENDING_STATUS = REFUNDING_STATUS;
