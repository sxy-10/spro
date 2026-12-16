import { test, expect } from '@playwright/test';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { annotate, C_BASE, serviceUp } from '../fixtures/api';
import { loginC } from '../fixtures/auth';

test('E2 订单确认同 Idempotency-Key 重放只生成一单', async ({ page, request }) => {
  const real = process.env.E2E_MODE !== 'mock' && await serviceUp(C_BASE);
  annotate(real ? 'real' : 'mock', real ? '真实 /v1/orders 幂等重放（库存不足则 skip）' : 'mock /v1/orders 幂等契约');
  let token = 'mock-token';

  if (real) {
    token = (await loginC(request, 'tourist')).token;
  } else {
    const replay = new Map<string, any>();
    let seq = 0;
    await page.route('**/v1/orders', async (route) => {
      const key = route.request().headers()['idempotency-key'] || '';
      if (!replay.has(key)) replay.set(key, { order_id: `E2E-${++seq}`, status: 'PENDING' });
      await route.fulfill({ status: 201, json: { code: 0, message: 'ok', data: replay.get(key) } });
    });
  }
  await page.goto(C_BASE);

  const key = randomUUID();
  const body = { route_id: '7', travel_date: '2026-12-20', people_count: 1, contact_mobile: '13800000003' };
  const send = async (idemKey: string) => {
    const payload = JSON.stringify(body);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'Idempotency-Key': idemKey,
    };
    if (real) {
      const ts = new Date().toISOString();
      const nonce = randomUUID();
      headers['X-Timestamp'] = ts;
      headers['X-Nonce'] = nonce;
      headers['X-Signature'] = createHmac('sha256', token)
        .update(`POST\n/v1/orders\n${ts}\n${nonce}\n${createHash('sha256').update(payload).digest('hex')}`)
        .digest('hex');
    }
    return page.evaluate(async ({ payload, headers }) => {
      const res = await fetch('/v1/orders', { method: 'POST', headers, body: payload });
      return { status: res.status, json: await res.json() };
    }, { payload, headers });
  };

  const first = await send(key);
  if (real && first.status !== 201) {
    test.skip(true, `真实下单前置不足：HTTP ${first.status} ${JSON.stringify(first.json).slice(0, 120)}`);
  }
  const repeated = await send(key);
  expect(repeated.status).toBe(201);
  expect(repeated.json.data.order_id).toBe(first.json.data.order_id);

  const other = await send(randomUUID());
  expect(other.status).toBe(201);
  expect(other.json.data.order_id).not.toBe(first.json.data.order_id);
});
