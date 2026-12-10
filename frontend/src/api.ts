/**
 * 组员4（阶段三·前端状态流与网络层）
 * 兼容层：老代码一直 `import { request } from '../api'`，这里保持旧签名不变，
 * 内部全部转发到 lib/http（Axios 实例 + 拦截器）与 lib/auth（认证接口）。
 *
 * 新代码建议直接：
 *   import { request } from './lib/http';        // 通用接口
 *   import { loginByAccount } from './lib/auth'; // 认证接口
 */
import { request as httpRequest } from './lib/http';
export { sendSeckill, pollSeckillResult } from './lib/http';
export type { SeckillSubmitResult, SeckillPollResult } from './lib/http';
import { loginWithPassword } from './lib/auth';
import { clearSession as clearSessionState, isLoggedIn as hasSession } from './lib/session';
import type { AuthUser } from './lib/session';

export const request = httpRequest;

/** 是否已登录（内存里有 access token） */
export const isLoggedIn = (): boolean => hasSession();

/** 清空会话；被 401 踢下线时传 { expired: true } */
export const clearSession = clearSessionState;

/** 手机号 + 密码登录（旧的 /v1/auth/login） */
export const login = (mobile: string, password: string): Promise<AuthUser> =>
  loginWithPassword(mobile, password);

/** 注册（只能注册游客 TOURIST） */
export const register = (mobile: string, password: string) =>
  httpRequest<{ user_id: string }>('/auth/register', 'POST', { mobile, password });

/** 退出登录：先撤销服务端会话，再清本地状态 */
export async function logout(): Promise<void> {
  try {
    await httpRequest('/auth/logout', 'POST', {});
  } catch {
    // 令牌已失效也要保证本地清干净
  } finally {
    clearSessionState();
  }
}

export type { AuthUser };

/* ------------------------------------------------------------------ */
/* S1 / 组员1：订单支付闭环 + 行程导出（前端唯一调用入口）               */
/* ------------------------------------------------------------------ */
export type PaymentChannel = 'WECHAT' | 'ALIPAY' | 'BALANCE';

export interface PayOrderResult {
  order_id: string;
  order_no?: string;
  status: string;
  amount: string;
  channel?: string;
  trade_no?: string;
  paid_at?: string | null;
  payment_id?: string | number | null;
  /** true = 命中幂等重放（第二次点击不会再写一条流水） */
  replayed?: boolean;
}

export interface OrderDetail {
  order_id: string;
  route_id?: string | null;
  travel_date?: string;
  people_count?: number;
  amount: string;
  status: string;
  created_at?: string;
  paid_at?: string | null;
  cancelled_at?: string | null;
  refunded_at?: string | null;
  refund_reason?: string | null;
  contact_mobile?: string | null;
}

/**
 * 支付订单：POST /orders/:id/pay
 * idempotencyKey 由调用方生成（同一订单一次支付流程复用同一个 key），
 * 这样双击/重试打到的都是同一次幂等重放，DB 里不会多出第二条 payment_record。
 */
export const payOrder = (
  orderId: string | number,
  channel: PaymentChannel = 'WECHAT',
  idempotencyKey?: string
): Promise<PayOrderResult> =>
  httpRequest<PayOrderResult>(`/orders/${orderId}/pay`, 'POST', { channel },
    idempotencyKey ? { idempotencyKey } : undefined);

/**
 * 申请退款：POST /orders/:id/refund
 *
 * S1 补：改成审批制 —— 申请只把订单挂到 REFUNDING（记录申请时间/原因），
 * 名额与资金要等 B 端商家或 P 端平台审批通过才释放；驳回则按申请前状态回退。
 */
export const refundOrder = (
  orderId: string | number,
  refundReason: string,
  idempotencyKey?: string
): Promise<{
  order_id: string; status: string; amount?: string;
  refund_reason?: string | null; refund_requested_at?: string | null;
  refunded_at?: string | null; replayed?: boolean;
}> =>
  httpRequest(`/orders/${orderId}/refund`, 'POST', { refund_reason: refundReason },
    idempotencyKey ? { idempotencyKey } : undefined);

/**
 * 支付结果轮询（复用秒杀轮询写法）：
 * 支付接口是同步落库的，这里仍轮询 3~5 次是为了覆盖"银行侧已扣款、订单状态还在提交中"的场景，
 * 也避免把网络抖动当成支付失败（失败态必须由服务端状态确认）。
 */
export async function pollPaymentResult(
  orderId: string | number,
  maxAttempts = 8,
  intervalMs = 500,
  onProgress?: (attempt: number, max: number) => void
): Promise<{ status: 'paid' | 'timeout'; order?: OrderDetail }> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    onProgress?.(attempt, maxAttempts);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    try {
      const order = await httpRequest<OrderDetail>(`/orders/${orderId}`, 'GET');
      if (order && ['PAID', 'CONFIRMED', 'COMPLETED'].includes(String(order.status))) {
        return { status: 'paid', order };
      }
    } catch {
      // 轮询期间的网络抖动不立即判失败，继续下一次
    }
  }
  return { status: 'timeout' };
}

/**
 * 个人行程导出落库：POST /users/me/plans/:id/export
 * 返回的 formatted_content 与写入 export_record 的 content 是同一份文本。
 */
export const exportItinerary = (
  planId: string,
  format: 'WECHAT_LONG_TEXT' | 'PRINT' = 'WECHAT_LONG_TEXT'
): Promise<{ export_record_id: string; plan_id: string; format: string; formatted_content: string }> =>
  httpRequest(`/users/me/plans/${planId}/export`, 'POST', { format });

/* ============================================================================
 * 财务对账（B 端 / P 端，只读）
 *
 * B 端：GET /admin/finance/summary（KPI）+ GET /admin/finance/flows（流水，含交易号/渠道/退款原因）
 * P 端：GET /platform/finance/daily（读 v_payment_daily 日结）+ GET /platform/refunds（退款记录）
 *
 * 这几张表都只读，写操作（确认结算等）仍留在既有接口上，不在这层拼逻辑。
 * ========================================================================== */

export interface AgencyFinanceSummary {
  /** 当前账号绑定的商家；平台超管为 null —— 前端据此决定 B 端视图是否适用 */
  agency_id?: string | number | null;
  agency_name?: string | null;
  /** 已支付但商家还没确认的金额/笔数（需要社管处理） */
  pending_confirm_amount: string;
  pending_confirm_count: number;
  /** 已确认但还没进结算单 */
  unsettled_amount: string;
  /** 已进结算单（含已打款） */
  settled_amount: string;
  refunded_amount: string;
  refunded_count: number;
}

export interface AgencyFinanceFlow {
  order_no: string;
  route_title: string;
  people_count: number;
  amount: string;
  status: string;
  created_at: string;
  paid_at: string | null;
  settlement_no: string | null;
  period_label: string | null;
  settle_status: string;
  trade_no: string | null;
  pay_channel: PaymentChannel | null;
  pay_status: string | null;
  refund_reason: string | null;
}

export const fetchAgencyFinanceSummary = (): Promise<AgencyFinanceSummary> =>
  httpRequest<AgencyFinanceSummary>('/admin/finance/summary', 'GET');

/** 最近 N 条流水：按创建时间倒序，够看就行，不做完整分页（B 端财务页是汇总视角） */
export const fetchAgencyFinanceFlows = (
  size = 10
): Promise<{ list: AgencyFinanceFlow[]; total: number; has_more: boolean }> =>
  httpRequest(`/admin/finance/flows?page=1&size=${size}`, 'GET');

export interface PlatformDailyRow {
  stat_date: string;
  paid_count: number;
  refund_count: number;
  paid_amount: string;
  refund_amount: string;
}

export interface PlatformFinanceDaily {
  list: PlatformDailyRow[];
  totals: { paid_amount: string; refund_amount: string; paid_count: number; refund_count: number };
}

export const fetchPlatformFinanceDaily = (limit = 14): Promise<PlatformFinanceDaily> =>
  httpRequest(`/platform/finance/daily?limit=${limit}`, 'GET');

export interface PlatformRefundRow {
  order_no: string;
  customer: string | null;
  masked_phone: string | null;
  agency_name: string;
  amount: string;
  refund_reason: string | null;
  refunded_at: string;
  status: string;
  trade_no: string | null;
  pay_channel: string | null;
}

export const fetchPlatformRefunds = (): Promise<{ list: PlatformRefundRow[]; total: number }> =>
  httpRequest('/platform/refunds', 'GET');

/* ============================================================================
 * 退款审批（B 端商家 / P 端平台，写操作）
 *
 * C 端提交申请后订单停在 REFUNDING：
 *   B 端看 GET /admin/finance/refund-requests，审 POST /admin/orders/:id/refund/approve|reject
 *   P 端看 GET /platform/refunds/pending，       审 POST /platform/refunds/:id/approve|reject
 * 两端共用同一份事务实现（状态流转 + 库存回补 + 流水置退款 + 审计），先到先得。
 * ========================================================================== */

export type RefundReviewSide = 'agency' | 'platform';

export interface PendingRefundRow {
  order_id: string;
  order_no: string;
  route_title: string | null;
  agency_name: string | null;
  people_count: number;
  amount: string;
  status: string;
  refund_reason: string | null;
  refund_requested_at: string | null;
  contact_phone: string | null;
  customer: string | null;
}

export interface RefundReviewResult {
  order_id: string;
  order_no: string;
  status: string;
  amount: string;
  refund_reason?: string | null;
  refunded_at?: string | null;
  reviewer?: string;
  replayed?: boolean;
  message?: string;
}

export const fetchPendingRefunds = (
  side: RefundReviewSide
): Promise<{ list: PendingRefundRow[]; total: number }> =>
  httpRequest(side === 'agency' ? '/admin/finance/refund-requests' : '/platform/refunds/pending', 'GET');

export const reviewRefundOrder = (
  side: RefundReviewSide,
  orderId: string | number,
  action: 'approve' | 'reject',
  remark?: string
): Promise<RefundReviewResult> => {
  const path = side === 'agency'
    ? `/admin/orders/${orderId}/refund/${action}`
    : `/platform/refunds/${orderId}/${action}`;
  return httpRequest<RefundReviewResult>(path, 'POST', remark ? { remark } : {});
};
