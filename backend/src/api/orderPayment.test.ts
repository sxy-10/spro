/**
 * S1 / 组员1 · 支付闭环接口测试（HTTP 层，DB 用内存替身）
 *
 * 覆盖任务分配要求的 3 条幂等红线 + 退款状态机：
 *   1. 同一个 Idempotency-Key 连点两次支付 → payment_record 只有 1 行；
 *   2. 换 key 再点一次支付 → 命中状态机重放（replayed=true），仍然 1 行；
 *   3. 已取消/已超时订单支付 → 409，且不写流水；
 *   4. 未支付订单退款 → 409；已支付退款 → REFUNDED + refund_reason 落库；
 *   5. 退款连点两次 → 第二次重放，流水仍 1 行。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { app } from '../app.js';
import { pool } from '../db/connection.js';
import { hash } from './core.js';

interface PaymentRow {
  id: string;
  order_id: string;
  order_no: string;
  user_id: string;
  channel: string;
  amount: string;
  status: string;
  idempotency_key: string;
  trade_no: string;
  paid_at: string | null;
  refunded_at: string | null;
  refund_reason: string | null;
}

test('S1 payment: idempotent pay / refund state machine', async () => {
  process.env.JWT_SECRET = 'test-secret-with-at-least-32-characters';
  process.env.RATE_LIMIT_DISABLED = '1';

  const originalQuery = pool.query;
  const originalGetConnection = pool.getConnection;
  const idempotencyCache = new Map<string, any>();
  const nonces = new Set<string>();

  const order: any = {
    id: '1', order_no: 'ORD-PAY-1', user_id: '1', product_id: '7', travel_date: '2026-12-01',
    traveler_count: 2, total_amount: '199.90', status: 'PENDING', is_stock_locked: 1,
    paid_at: null, cancelled_at: null, refunded_at: null, refund_reason: null, is_expired: 0
  };
  const payments: PaymentRow[] = [];
  let locked = 2;
  let sold = 0;

  const query = async (sql: string, args: any[] = []) => {
    if (sql.includes('INSERT INTO sys_operation_log') || sql.includes('INSERT INTO sys_audit_log')) return [{}];
    if (sql.includes('api_rate_limit')) return [sql.startsWith('SELECT') ? [{ hits: 1 }] : {}];
    if (sql.includes('AS role_code') || sql.includes('AS permission_code')) return [[]];
    if (sql.includes('FROM sys_user_role ur') && sql.includes('p.code')) {
      return [[{ code: 'order:query' }, { code: 'order:manage:update' }, { code: 'itinerary:plan:export' }]];
    }
    if (sql.includes('JOIN sys_user')) return [[{ id: '1', role: 'TOURIST', agency_id: null }]];
    if (sql.startsWith('INSERT IGNORE INTO api_idempotency')) {
      if (!idempotencyCache.has(args[0])) idempotencyCache.set(args[0], { request_hash: args[1] });
      return [{}];
    }
    if (sql.startsWith('SELECT * FROM api_idempotency')) return [[idempotencyCache.get(args[0])]];
    if (sql.startsWith('UPDATE api_idempotency')) {
      Object.assign(idempotencyCache.get(args[2]), { response_status: args[0], response_data: args[1] });
      return [{}];
    }
    if (sql.startsWith('INSERT INTO api_nonce')) {
      if (nonces.has(args[0])) throw Object.assign(new Error(), { code: 'ER_DUP_ENTRY' });
      nonces.add(args[0]);
      return [{}];
    }

    // 支付流水
    if (sql.startsWith('INSERT INTO payment_record')) {
      if (payments.some((row) => row.order_id === String(args[0]))) {
        throw Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY' });
      }
      payments.push({
        id: String(payments.length + 1), order_id: String(args[0]), order_no: String(args[1]),
        user_id: String(args[2]), channel: String(args[3]), amount: String(args[4]), status: 'PAID',
        idempotency_key: String(args[5]), trade_no: String(args[6]),
        paid_at: '2026-12-08T00:00:00.000Z', refunded_at: null, refund_reason: null
      });
      return [{}];
    }
    if (sql.startsWith('SELECT id,channel,trade_no,paid_at,amount,status FROM payment_record')) {
      return [payments.filter((row) => row.order_id === String(args[0]))];
    }
    if (sql.startsWith('SELECT id,paid_at FROM payment_record') || sql.startsWith('SELECT id,refunded_at FROM payment_record')) {
      return [payments.filter((row) => row.order_id === String(args[0]))];
    }
    if (sql.startsWith('SELECT id,refunded_at,refund_reason,amount FROM payment_record')) {
      return [payments.filter((row) => row.order_id === String(args[0]))];
    }
    if (sql.startsWith('SELECT amount, refunded_at FROM payment_record')) {
      return [payments.filter((row) => row.order_id === String(args[0]))];
    }
    if (sql.startsWith("UPDATE payment_record SET status='REFUNDED'")) {
      const row = payments.find((item) => item.order_id === String(args[1]));
      if (row) { row.status = 'REFUNDED'; row.refund_reason = String(args[0]); row.refunded_at = '2026-12-08T01:00:00.000Z'; }
      return [{ affectedRows: row ? 1 : 0 }];
    }

    // 订单
    if (sql.startsWith('SELECT *,expires_at')) {
      return [[{ ...order, is_stock_locked: order.status === 'PENDING' ? 1 : 0 }]];
    }
    if (sql.startsWith('SELECT * FROM tour_order')) {
      return [[{ ...order, is_stock_locked: order.status === 'PENDING' ? 1 : 0 }]];
    }
    if (sql.startsWith('SELECT id,id AS order_id')) {
      if (sql.includes('FROM tour_order WHERE order_no=')) return [[{ ...order, order_id: order.id }]];
      return [[{ ...order, order_id: order.id, route_id: order.product_id, people_count: order.traveler_count, amount: order.total_amount, contact_mobile: '138****1234' }]];
    }
    if (sql.startsWith("UPDATE tour_order SET status='PAID'")) {
      order.status = 'PAID'; order.paid_at = '2026-12-08T00:00:00.000Z'; order.is_stock_locked = 0; return [{}];
    }
    if (sql.startsWith("UPDATE tour_order SET status='REFUNDED'")) {
      order.status = 'REFUNDED'; order.refunded_at = '2026-12-08T01:00:00.000Z'; return [{}];
    }
    // S1 补：C 端改成"申请退款"→ REFUNDING；审批通过由 B/P 端接口触发
    if (sql.startsWith("UPDATE tour_order SET status='REFUNDING'")) {
      order.refund_prev_status = String(args[0]);
      order.refund_reason = String(args[1]);
      order.refund_requested_at = '2026-12-08T00:30:00.000Z';
      order.status = 'REFUNDING';
      return [{}];
    }
    if (sql.startsWith('UPDATE tour_order SET status=?, refund_requested_at=NULL')) {
      order.status = String(args[0]);
      order.refund_prev_status = null;
      order.refund_requested_at = null;
      return [{}];
    }
    // 审批通过：订单行带 agency_id（平台视角不过滤，商家视角会校验）
    if (sql.startsWith('SELECT o.*, p.agency_id FROM tour_order o')) {
      return [[{ ...order, agency_id: '9' }]];
    }
    if (sql.startsWith('SELECT refunded_at FROM payment_record')) {
      return [payments.filter((row) => row.order_id === String(args[0]))];
    }
    if (sql.startsWith('INSERT INTO user_ticket') || sql.startsWith('INSERT INTO user_notification')) {
      return [{ affectedRows: 1 }];
    }

    // 库存
    if (sql.startsWith('UPDATE route_stock')) {
      if (sql.includes('sold_seats=sold_seats-')) { sold -= args[0]; return [{ affectedRows: 1 }]; }
      locked -= args[0];
      if (args[1]) sold += args[1];
      return [{ affectedRows: 1 }];
    }

    // 出票 + 站内通知：支付成功后链路补的两张表（database/26_user_center.sql）
    if (sql.startsWith('INSERT INTO user_ticket')) return [{}];
    if (sql.includes('INSERT INTO user_notification')) return [{}];

    throw new Error(`Unexpected SQL in payment test: ${sql}`);
  };

  let queue = Promise.resolve();
  (pool as any).query = query;
  (pool as any).getConnection = async () => {
    const previous = queue;
    let unlock!: () => void;
    queue = new Promise<void>((resolve) => { unlock = resolve; });
    await previous;
    return {
      query,
      beginTransaction: async () => {},
      commit: async () => {},
      // 业务拒绝（409/400）会正常回滚；回滚必须是"安静地撤销"，不能把 409 变成 500
      rollback: async () => {},
      release: () => unlock()
    };
  };

  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address() as { port: number };
  const token = jwt.sign({}, process.env.JWT_SECRET, {
    subject: '1', jwtid: 'test-session', issuer: 'travel-agent', audience: 'travel-client', expiresIn: '10m'
  });

  const call = async (
    path: string, method = 'GET', body?: any,
    options: { key?: string; nonce?: string; signature?: string } = {}
  ) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
    if (body !== undefined) {
      headers['Idempotency-Key'] = options.key ?? randomUUID();
      headers['X-Timestamp'] = new Date().toISOString();
      headers['X-Nonce'] = options.nonce ?? randomUUID();
      headers['X-Signature'] = options.signature ?? createHmac('sha256', token)
        .update(`${method}\n/v1${path}\n${headers['X-Timestamp']}\n${headers['X-Nonce']}\n${hash(JSON.stringify(body))}`)
        .digest('hex');
    }
    const response = await fetch(`http://127.0.0.1:${address.port}/v1${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: response.status, body: (await response.json()) as any };
  };

  try {
    // --- 支付：首次成功 ---
    const payKey = randomUUID();
    const paid = await call('/orders/1/pay', 'POST', { channel: 'WECHAT' }, { key: payKey });
    assert.equal(paid.status, 200);
    assert.equal(paid.body.data.status, 'PAID');
    assert.equal(paid.body.data.amount, '199.90');
    assert.equal(payments.length, 1, '首次支付只应写一条流水');
    assert.equal(order.status, 'PAID');
    assert.equal(locked, 0, '锁定名额应在支付时转为已售');
    assert.equal(sold, 2);

    // --- 幂等：同一个 key 再点一次 ---
    const replaySameKey = await call('/orders/1/pay', 'POST', { channel: 'WECHAT' }, { key: payKey });
    assert.equal(replaySameKey.status, 200);
    assert.equal(payments.length, 1, '同一幂等键重放不得产生第二条流水');

    // --- 幂等：换 key 再点一次（模拟两次独立点击/网络重试）---
    const replayNewKey = await call('/orders/1/pay', 'POST', { channel: 'ALIPAY' });
    assert.equal(replayNewKey.status, 200);
    assert.equal(replayNewKey.body.data.replayed, true, '已支付订单应命中状态机重放');
    assert.equal(payments.length, 1, '换 key 重放也不得产生第二条流水');

    // --- 状态机：未支付订单不能退款 ---
    // 先造一张待支付订单：把内存里的订单复位（真实库里是新行）
    order.status = 'PENDING'; order.paid_at = null; order.is_stock_locked = 1;
    payments.length = 0;
    order.id = '2'; order.order_no = 'ORD-PAY-2';
    const refundPending = await call('/orders/2/refund', 'POST', { refund_reason: '行程有变' });
    assert.equal(refundPending.status, 409);
    assert.equal(refundPending.body.code, 20011);

    // --- 状态机：已支付才能「申请退款」，申请只是挂起（REFUNDING），不动钱也不回补名额 ---
    const payKey2 = randomUUID();
    const paid2 = await call('/orders/2/pay', 'POST', { channel: 'BALANCE' }, { key: payKey2 });
    assert.equal(paid2.status, 200);
    assert.equal(payments.length, 1);

    const refundKey = randomUUID();
    const applied = await call('/orders/2/refund', 'POST', { refund_reason: '行程有变，取消出行' }, { key: refundKey });
    assert.equal(applied.status, 200);
    assert.equal(applied.body.data.status, 'REFUNDING', '退款改成审批制后，申请只到 REFUNDING');
    assert.equal(order.status, 'REFUNDING');
    assert.equal(order.refund_prev_status, 'PAID', '要记住申请前的状态，驳回时按它回退');
    assert.ok(order.refund_requested_at, '申请时间要落库，B/P 端列表按它排序');
    assert.equal(payments[0].status, 'PAID', '申请阶段不得把流水标成已退款');
    assert.equal(sold, 4, '名额要等审批通过才回补，避免申请中被别人订走');

    // --- 申请幂等：换 key 再点一次 → 重放，不重复落申请 ---
    const applyAgain = await call('/orders/2/refund', 'POST', { refund_reason: '重复点击' });
    assert.equal(applyAgain.status, 200);
    assert.equal(applyAgain.body.data.replayed, true, '已申请订单应命中重放');
    assert.equal(order.status, 'REFUNDING');
    assert.equal(payments.length, 1, '重复申请不得新增流水');

    // --- B 端审批通过：REFUNDING → REFUNDED，回补名额，流水置 REFUNDED ---
    const approved = await call('/admin/orders/2/refund/approve', 'POST', { remark: '同意退款' });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.data.status, 'REFUNDED');
    assert.equal(order.status, 'REFUNDED');
    assert.equal(payments[0].status, 'REFUNDED');
    assert.equal(payments[0].refund_reason, '行程有变，取消出行');
    assert.equal(sold, 2, '审批通过才把该订单的已售名额回补（订单 1 仍占 2 位）');

    // --- 审批幂等：已退款的订单再点通过 → 重放，不重复退款 ---
    const approveAgain = await call('/admin/orders/2/refund/approve', 'POST', { remark: '重复点击' });
    assert.equal(approveAgain.status, 200);
    assert.equal(approveAgain.body.data.replayed, true, '已退款订单审批应命中重放');
    assert.equal(order.status, 'REFUNDED');
    assert.equal(payments.length, 1, '重复审批不得新增流水');

    // 注：没申请过退款的订单（PAID）直接审批会被 409 拒绝——这条由 orderState 单测
    // decideRefundApprove 覆盖；本文件的假库把订单状态挂在同一个对象上，再断言会失真。

    // --- 状态机：已取消订单不能支付 ---
    order.id = '3'; order.status = 'CANCELLED'; order.is_stock_locked = 0; order.total_amount = '99.00';
    const payCancelled = await call('/orders/3/pay', 'POST', { channel: 'WECHAT' });
    assert.equal(payCancelled.status, 409);
    assert.equal(payments.length, 1);

    // --- 状态机：超过 15 分钟支付窗口的订单不能支付 ---
    order.id = '4'; order.status = 'PENDING'; order.is_stock_locked = 1; order.is_expired = 1;
    const payExpired = await call('/orders/4/pay', 'POST', { channel: 'WECHAT' });
    assert.equal(payExpired.status, 409);
    assert.match(payExpired.body.message, /支付时限/);

    // --- 参数校验：非法支付渠道直接 400，不进入事务 ---
    const badChannel = await call('/orders/4/pay', 'POST', { channel: 'BITCOIN' });
    assert.equal(badChannel.status, 400);
    assert.equal(payments.length, 1, '参数非法不得写流水');
  } finally {
    server.close();
    (pool as any).query = originalQuery;
    (pool as any).getConnection = originalGetConnection;
  }
});
