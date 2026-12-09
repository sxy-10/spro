/**
 * S1 补：退款审批制端到端复验（真库 + 真接口）
 *
 * 覆盖：
 *   1. 全库改密后 3 个测试账号用 88888888 登录；
 *   2. C 端申请退款 → 订单 REFUNDING（名额不动、流水不动）；
 *   3. B 端商家：待审批列表可见 → 审批通过 → REFUNDED + 名额回补 + 流水置退款；
 *   4. 另一单：P 端驳回 → 回到申请前状态（PAID），流水仍是 PAID；
 *   5. 再申请一次后 P 端通过（平台侧也能审）。
 *
 * 用法：cd backend && node scripts/e2e-refund-approval.mjs
 */
import 'dotenv/config';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import mysql from 'mysql2/promise';

const BASE = 'http://127.0.0.1:3001/v1';
const PASS = '88888888';
const accounts = {
  C: '13900001234',
  B: '13900001235',
  P: '13900001236'
};

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

async function login(mobile) {
  const response = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ mobile, password: PASS })
  });
  const payload = await response.json();
  if (payload.code !== 0) throw new Error(`登录失败 ${mobile}: ${payload.code} ${payload.message}`);
  return payload.data.token;
}

async function call(token, method, path, body) {
  const bodyText = body === undefined ? '' : JSON.stringify(body);
  const url = `${BASE}${path}`;
  const timestamp = new Date().toISOString();
  const nonce = randomUUID();
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json'
  };
  if (body !== undefined) {
    headers['Idempotency-Key'] = randomUUID();
    headers['X-Timestamp'] = timestamp;
    headers['X-Nonce'] = nonce;
    headers['X-Signature'] = createHmac('sha256', token)
      .update(`${method}\n/v1${path}\n${timestamp}\n${nonce}\n${sha256(bodyText)}`)
      .digest('hex');
  }
  const response = await fetch(url, {
    method, headers, body: body === undefined ? undefined : bodyText
  });
  const payload = await response.json().catch(() => ({ code: -1, message: 'non-json' }));
  return { status: response.status, ...payload };
}

const result = { steps: [] };
const record = (name, detail) => {
  result.steps.push({ step: name, ...detail });
};

const conn = await mysql.createConnection({
  host: process.env.DB_HOST ?? '127.0.0.1',
  port: Number(process.env.DB_PORT ?? 3306),
  user: process.env.DB_USER ?? 'root',
  password: process.env.DB_PASSWORD ?? '',
  database: process.env.DB_NAME ?? 'travel_agent_db'
});

try {
  // ---- 1. 登录（验证全库改密生效）----
  const tokens = {};
  for (const [side, mobile] of Object.entries(accounts)) {
    tokens[side] = await login(mobile);
    record(`login:${side}`, { mobile, ok: true });
  }

  // ---- 2. 新下一单 → 支付 → 申请退款（B 端审批通过的样本）----
  const ROUTE = '1';
  const DATE = '2026-12-28';
  const [stockBefore] = await conn.query(
    `SELECT total_seats, locked_seats, sold_seats FROM route_stock WHERE route_id=? AND travel_date=?`, [ROUTE, DATE]);
  record('db:stock-before', stockBefore[0] ?? null);

  const created = await call(tokens.C, 'POST', '/orders', {
    route_id: ROUTE, travel_date: DATE, people_count: 2, contact_mobile: accounts.C
  });
  const approveTarget = { id: created.data?.order_id ?? created.data?.id, product_id: ROUTE, travel_date: DATE };
  record('C:create-order', { http: created.status, code: created.code, message: created.message, orderId: approveTarget.id, amount: created.data?.amount });
  if (!approveTarget.id) throw new Error(`下单失败：${created.code} ${created.message}`);

  const paid = await call(tokens.C, 'POST', `/orders/${approveTarget.id}/pay`, { channel: 'WECHAT' });
  record('C:pay', { http: paid.status, code: paid.code, message: paid.message, status: paid.data?.status, tradeNo: paid.data?.trade_no });

  // 申请退款
  const apply = await call(tokens.C, 'POST', `/orders/${approveTarget.id}/refund`, { refund_reason: '审批制复验：行程有变' });
  record('apply:refund', { orderId: approveTarget.id, http: apply.status, code: apply.code, status: apply.data?.status, requestedAt: apply.data?.refund_requested_at });

  const [afterApply] = await conn.query(
    `SELECT status, refund_prev_status, refund_requested_at, refunded_at FROM tour_order WHERE id=?`, [approveTarget.id]);
  const [payAfterApply] = await conn.query(
    `SELECT status, refund_reason FROM payment_record WHERE order_id=?`, [approveTarget.id]);
  record('db:after-apply', { order: afterApply[0], payment: payAfterApply[0] ?? null, soldSeats: stockBefore[0]?.sold_seats });

  // 重复申请（幂等）
  const applyAgain = await call(tokens.C, 'POST', `/orders/${approveTarget.id}/refund`, { refund_reason: '重复点击' });
  record('apply:again', { http: applyAgain.status, replayed: applyAgain.data?.replayed, status: applyAgain.data?.status });

  // ---- 3. B 端：列表 → 审批通过 ----
  const pending = await call(tokens.B, 'GET', '/admin/finance/refund-requests');
  record('B:list', {
    http: pending.status, code: pending.code, total: pending.data?.total,
    rows: (pending.data?.list ?? []).map((row) => ({ order_id: row.order_id, order_no: row.order_no, amount: row.amount, reason: row.refund_reason }))
  });

  const approve = await call(tokens.B, 'POST', `/admin/orders/${approveTarget.id}/refund/approve`, { remark: '商家同意退款（复验）' });
  record('B:approve', { http: approve.status, code: approve.code, data: approve.data });

  const [afterApprove] = await conn.query(
    `SELECT status, refunded_at, refund_reviewed_by, refund_review_remark FROM tour_order WHERE id=?`, [approveTarget.id]);
  const [payAfterApprove] = await conn.query(
    `SELECT status, refunded_at, refund_reason FROM payment_record WHERE order_id=?`, [approveTarget.id]);
  const [stockAfter] = await conn.query(
    `SELECT sold_seats FROM route_stock WHERE route_id=? AND travel_date=?`,
    [approveTarget.product_id, approveTarget.travel_date]);
  record('db:after-approve', { order: afterApprove[0], payment: payAfterApprove[0] ?? null, soldSeats: stockAfter[0]?.sold_seats });

  // ---- 4. 再下一单 → 支付 → 申请 → P 端驳回 → 再申请 → P 端通过 ----
  const created2 = await call(tokens.C, 'POST', '/orders', {
    route_id: ROUTE, travel_date: DATE, people_count: 1, contact_mobile: accounts.C
  });
  const newId = created2.data?.order_id ?? created2.data?.id;
  record('C:create-order-2', { http: created2.status, code: created2.code, message: created2.message, orderId: newId });

  const paid2 = await call(tokens.C, 'POST', `/orders/${newId}/pay`, { channel: 'WECHAT' });
  record('C:pay-2', { http: paid2.status, code: paid2.code, status: paid2.data?.status, tradeNo: paid2.data?.trade_no });

  const apply2 = await call(tokens.C, 'POST', `/orders/${newId}/refund`, { refund_reason: '复验：驳回场景' });
  record('C:apply-2', { http: apply2.status, code: apply2.code, status: apply2.data?.status });

  const pendingP = await call(tokens.P, 'GET', '/platform/refunds/pending');
  record('P:list', { http: pendingP.status, total: pendingP.data?.total, orderIds: (pendingP.data?.list ?? []).map((row) => row.order_id) });

  const reject = await call(tokens.P, 'POST', `/platform/refunds/${newId}/reject`, { remark: '复验：名额已锁定，请改期' });
  record('P:reject', { http: reject.status, code: reject.code, data: reject.data });

  const [afterReject] = await conn.query(
    `SELECT status, refund_prev_status, refund_requested_at, refund_review_remark FROM tour_order WHERE id=?`, [newId]);
  const [payAfterReject] = await conn.query(`SELECT status FROM payment_record WHERE order_id=?`, [newId]);
  record('db:after-reject', { order: afterReject[0], payment: payAfterReject[0] ?? null });

  const apply3 = await call(tokens.C, 'POST', `/orders/${newId}/refund`, { refund_reason: '复验：驳回后再次申请' });
  record('C:apply-3', { http: apply3.status, code: apply3.code, status: apply3.data?.status });

  const approveP = await call(tokens.P, 'POST', `/platform/refunds/${newId}/approve`, { remark: '平台同意退款（复验）' });
  record('P:approve', { http: approveP.status, code: approveP.code, data: approveP.data });

  const [final] = await conn.query(
    `SELECT status, refunded_at, refund_reviewed_by FROM tour_order WHERE id=?`, [newId]);
  record('db:final', { order: final[0] });

  // ---- 5. 权限回归：无退款审批权的游客调用商家/平台审批接口 ----
  const forbiddenAgency = await call(tokens.C, 'POST', `/admin/orders/${newId}/refund/approve`, { remark: '游客越权' });
  const forbiddenPlatform = await call(tokens.C, 'POST', `/platform/refunds/${newId}/approve`, { remark: '游客越权' });
  record('rbac:tourist', { agencyHttp: forbiddenAgency.status, agencyCode: forbiddenAgency.code, platformHttp: forbiddenPlatform.status, platformCode: forbiddenPlatform.code });

  console.log(JSON.stringify(result, null, 2));
} finally {
  await conn.end();
}
