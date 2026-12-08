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

/** 申请退款：POST /orders/:id/refund（PAID/CONFIRMED/COMPLETED → REFUNDED） */
export const refundOrder = (
  orderId: string | number,
  refundReason: string,
  idempotencyKey?: string
): Promise<{ order_id: string; status: string; amount: string; refunded_at?: string | null; replayed?: boolean }> =>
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
 * 行程导出落库：POST /itineraries/:id/export
 * 返回的 formatted_content 与写入 export_record 的 content 是同一份文本。
 */
export const exportItinerary = (
  planId: string,
  format: 'WECHAT_LONG_TEXT' | 'PRINT' = 'WECHAT_LONG_TEXT'
): Promise<{ export_record_id: string; plan_id: string; format: string; formatted_content: string }> =>
  httpRequest(`/itineraries/${planId}/export`, 'POST', { format });
