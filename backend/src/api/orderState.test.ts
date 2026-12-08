/**
 * S1 / 组员1 · 订单状态机单测（纯函数，不起服务、不连库）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decidePay,
  decideRefund,
  normalizeAmount,
  PAID_STATUS,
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

test('decideRefund：只有付过款的订单能退，已退款走重放', () => {
  assert.equal(decideRefund('PAID'), 'REFUND');
  assert.equal(decideRefund('CONFIRMED'), 'REFUND');
  assert.equal(decideRefund('COMPLETED'), 'REFUND');
  assert.equal(decideRefund('REFUNDED'), 'REPLAY');
  assert.equal(decideRefund('PENDING'), 'REJECT', '未支付订单不能退款');
  assert.equal(decideRefund('CANCELLED'), 'REJECT');
  assert.equal(REFUND_STATUS, 'REFUNDED');
});

test('normalizeAmount：DECIMAL 字符串与大额金额都要稳定输出两位小数', () => {
  assert.equal(normalizeAmount('199.9'), '199.90');
  assert.equal(normalizeAmount(59.97), '59.97');
  assert.equal(normalizeAmount('0.005'), '0.01');
  assert.equal(normalizeAmount(undefined), '0.00');
  assert.equal(normalizeAmount('not-a-number'), '0.00');
  assert.equal(normalizeAmount('9007199254.99'), '9007199254.99');
});
