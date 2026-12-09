/**
 * S1 / 组员1 · 订单状态机单测（纯函数，不起服务、不连库）
 *
 * S1 补：退款从"一点即退"改成审批制后，这里多锁三组决策：
 *   decideRefundRequest（C 端申请）/ decideRefundApprove（B-P 端通过）/ decideRefundReject（B-P 端驳回）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decidePay,
  decideRefund,
  decideRefundRequest,
  decideRefundApprove,
  decideRefundReject,
  normalizeAmount,
  PAID_STATUS,
  REFUNDING_STATUS,
  REFUND_STATUS
} from './orderState.js';

test('decidePay：PENDING 可支付，超时/终态一律拒绝或重放', () => {
  assert.equal(decidePay('PENDING'), 'PAY');
  assert.equal(decidePay('PENDING', true), 'REJECT', '超过 15 分钟支付窗口应拒绝');
  assert.equal(decidePay('PAID'), 'REPLAY');
  assert.equal(decidePay('CONFIRMED'), 'REPLAY', 'B 端已确认的订单再次点击支付应重放');
  assert.equal(decidePay('COMPLETED'), 'REPLAY');
  assert.equal(decidePay('CANCELLED'), 'REJECT', '已取消订单不能支付');
  assert.equal(decidePay('REFUNDED'), 'REJECT', '已退款订单不能再支付');
  assert.equal(PAID_STATUS, 'PAID');
});

test('decideRefund（旧直退口径）：只有付过款的订单能退，已退款走重放', () => {
  assert.equal(decideRefund('PAID'), 'REFUND');
  assert.equal(decideRefund('CONFIRMED'), 'REFUND');
  assert.equal(decideRefund('COMPLETED'), 'REFUND');
  assert.equal(decideRefund('REFUNDED'), 'REPLAY');
  assert.equal(decideRefund('PENDING'), 'REJECT', '未支付订单不能退款');
  assert.equal(decideRefund('CANCELLED'), 'REJECT');
  assert.equal(REFUND_STATUS, 'REFUNDED');
});

test('decideRefundRequest：付过款 → 申请；审核中/已退款 → 重放；未付/已取消 → 拒绝', () => {
  assert.equal(decideRefundRequest('PAID'), 'REQUEST');
  assert.equal(decideRefundRequest('CONFIRMED'), 'REQUEST', '已确认的订单同样可以申请退款');
  assert.equal(decideRefundRequest('COMPLETED'), 'REQUEST');
  assert.equal(decideRefundRequest('REFUNDING'), 'REPLAY', '连点两次只留一条申请');
  assert.equal(decideRefundRequest('REFUNDED'), 'REPLAY');
  assert.equal(decideRefundRequest('PENDING'), 'REJECT', '没付钱不能申请退款');
  assert.equal(decideRefundRequest('CANCELLED'), 'REJECT');
  assert.equal(REFUNDING_STATUS, 'REFUNDING');
});

test('decideRefundApprove：只有 REFUNDING 能批，重复审批走重放，其余拒绝', () => {
  assert.equal(decideRefundApprove('REFUNDING'), 'APPROVE');
  assert.equal(decideRefundApprove('REFUNDED'), 'REPLAY', '连点两次审批只退一次');
  assert.equal(decideRefundApprove('PAID'), 'REJECT', '没申请的单不能直接退钱');
  assert.equal(decideRefundApprove('CONFIRMED'), 'REJECT');
  assert.equal(decideRefundApprove('PENDING'), 'REJECT');
  assert.equal(decideRefundApprove('CANCELLED'), 'REJECT');
});

test('decideRefundReject：只有 REFUNDING 能驳；没申请 → 重放提示；终态 → 拒绝', () => {
  assert.equal(decideRefundReject('REFUNDING'), 'REJECT_APPLY');
  assert.equal(decideRefundReject('PAID'), 'REPLAY', '没有待审申请时驳回应当是幂等提示，而不是报错');
  assert.equal(decideRefundReject('CONFIRMED'), 'REPLAY');
  assert.equal(decideRefundReject('REFUNDED'), 'REJECT', '已退款不能再驳回');
  assert.equal(decideRefundReject('CANCELLED'), 'REJECT');
  assert.equal(decideRefundReject('PENDING'), 'REJECT');
});

test('normalizeAmount：DECIMAL 字符串与大额金额都要稳定输出两位小数', () => {
  assert.equal(normalizeAmount('199.9'), '199.90');
  assert.equal(normalizeAmount(59.97), '59.97');
  assert.equal(normalizeAmount('0.005'), '0.01');
  assert.equal(normalizeAmount(undefined), '0.00');
  assert.equal(normalizeAmount('not-a-number'), '0.00');
  assert.equal(normalizeAmount('9007199254.99'), '9007199254.99');
});
