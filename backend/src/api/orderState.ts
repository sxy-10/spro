/**
 * S1 / 组员1 · 订单支付与退款状态机（纯函数，可单测）
 *
 * 把"能不能付 / 能不能退 / 是不是重复点击"从 SQL 事务里抽出来，
 * 好处是状态机本身能被单测锁死，答辩现场也能一眼讲清楚：
 *
 *   支付：PENDING ──pay──▶ PAID ──refund──▶ REFUNDED
 *   取消：PENDING ──cancel──▶ CANCELLED（不经过支付）
 *   已付订单被社管确认：PAID ──▶ CONFIRMED ──▶ COMPLETED（B 端流转，S1 只读不写）
 *
 * 三条红线（对应任务分配 §六）：
 *   1. 不允许跳级：CANCELLED / REFUNDED 不能再支付；
 *   2. 同一个订单只能支付一次：已支付状态一律走"重放"返回既有流水，不再写库；
 *   3. 只有付过款的订单才能退：PENDING 直接退款一律拒绝。
 */

/** 可以发起支付的订单状态（只有待支付） */
export const PAYABLE_STATUSES = ['PENDING'] as const;

/** 已经付过款的状态：再次点支付时走幂等重放，不产生第二条流水 */
export const PAID_STATUSES = ['PAID', 'CONFIRMED', 'COMPLETED'] as const;

/** 可以发起退款申请的状态（付过款且尚未退款） */
export const REFUNDABLE_STATUSES = ['PAID', 'CONFIRMED', 'COMPLETED'] as const;

/** 已退款的终态：再次点退款走幂等重放 */
export const REFUNDED_STATUS = 'REFUNDED';

/** 退款审核中：C 端申请后落到这个状态，等商家（B 端）或平台（P 端）审批 */
export const REFUNDING_STATUS = 'REFUNDING';

export type PayDecision = 'PAY' | 'REPLAY' | 'REJECT';
export type RefundDecision = 'REFUND' | 'REPLAY' | 'REJECT';
export type RefundRequestDecision = 'REQUEST' | 'REPLAY' | 'REJECT';
export type RefundReviewDecision = 'APPROVE' | 'REPLAY' | 'REJECT';
export type RefundRejectDecision = 'REJECT_APPLY' | 'REPLAY' | 'REJECT';

/**
 * 支付决策。
 * @param status  订单当前状态（DB 原值：PENDING/PAID/CONFIRMED/COMPLETED/CANCELLED/REFUNDED）
 * @param expired 订单是否已超过 15 分钟支付窗口（以 UTC_TIMESTAMP 比较，见 router 的 SQL）
 */
export function decidePay(status: string, expired = false): PayDecision {
  if ((PAID_STATUSES as readonly string[]).includes(status)) return 'REPLAY';
  if (status === 'PENDING') return expired ? 'REJECT' : 'PAY';
  return 'REJECT';
}

/** 退款决策：已退款 → 重放；付过款 → 允许退；其余（待支付/已取消）→ 拒绝 */
export function decideRefund(status: string): RefundDecision {
  if (status === REFUNDED_STATUS) return 'REPLAY';
  if ((REFUNDABLE_STATUSES as readonly string[]).includes(status)) return 'REFUND';
  return 'REJECT';
}

/**
 * C 端「申请退款」决策（S1 补：退款改审批制）。
 *
 *   已退款 / 审核中 → REPLAY：不重复写，直接把最后一次申请的原样返回（连点两次只有一条申请）；
 *   付过款未退    → REQUEST：进入 REFUNDING；
 *   其余          → REJECT：待支付/已取消没有可退的钱。
 */
export function decideRefundRequest(status: string): RefundRequestDecision {
  if (status === REFUNDING_STATUS || status === REFUNDED_STATUS) return 'REPLAY';
  if ((REFUNDABLE_STATUSES as readonly string[]).includes(status)) return 'REQUEST';
  return 'REJECT';
}

/**
 * B/P 端「审批通过」决策：只有 REFUNDING 能批；已退款 → 重放（避免审批人连点两次退两笔）；
 * 其他状态一律拒绝，防止把没申请的单直接退掉。
 */
export function decideRefundApprove(status: string): RefundReviewDecision {
  if (status === REFUNDED_STATUS) return 'REPLAY';
  if (status === REFUNDING_STATUS) return 'APPROVE';
  return 'REJECT';
}

/**
 * B/P 端「驳回」决策：只有 REFUNDING 能驳；仍停留在可退状态说明压根没申请 → 重放（返回"没有待审申请"）；
 * 已退款/已取消 → 拒绝。
 */
export function decideRefundReject(status: string): RefundRejectDecision {
  if (status === REFUNDING_STATUS) return 'REJECT_APPLY';
  if ((REFUNDABLE_STATUSES as readonly string[]).includes(status)) return 'REPLAY';
  return 'REJECT';
}

/** 支付成功后订单应落到的新状态 */
export const PAID_STATUS = 'PAID';

/** 退款成功后订单应落到的新状态 */
export const REFUND_STATUS = REFUNDED_STATUS;

/** 金额规范化：DB 里 DECIMAL 可能是字符串，统一输出两位小数字符串，避免浮点误差 */
export function normalizeAmount(value: unknown): string {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return '0.00';
  return (Math.round(numeric * 100) / 100).toFixed(2);
}
