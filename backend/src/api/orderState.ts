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

/** 可以发起退款的状态（付过款且尚未退款） */
export const REFUNDABLE_STATUSES = ['PAID', 'CONFIRMED', 'COMPLETED'] as const;

/** 已退款的终态：再次点退款走幂等重放 */
export const REFUNDED_STATUS = 'REFUNDED';

export type PayDecision = 'PAY' | 'REPLAY' | 'REJECT';
export type RefundDecision = 'REFUND' | 'REPLAY' | 'REJECT';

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
