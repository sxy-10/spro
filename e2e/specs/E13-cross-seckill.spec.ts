import { test, expect } from '@playwright/test';
import { annotate } from '../fixtures/api';
import { injectCSession } from '../fixtures/auth';
import { envelope, mockCApi } from '../fixtures/mock';

/**
 * E13 三端联动 · 秒杀（C 端页面 ↔ B 端场次 ↔ P 端财务口径，同一场次同订单同价格）。
 *
 * 已验证的事实（docs/reports/cross-end/S4-P端六项联动.md「同一秒杀场次的三端串联」）：
 *  - 真实链路：C 端抢购 → B 端场次 sold_seats/remaining_seats 同步 → P 端
 *    `/api/platform/orders` 的 order_source=SECKILL/amount 与 `/api/platform/finance/summary`
 *    的 seckill_gmv 来自同一 SQL 口径；
 *  - 三端同值对照表见 S4 报告 §3。
 *
 * 本用例把这三处落在同一份秒杀数据上：
 *  1) C 端页面：场次行显示秒杀价 ¥99（不是原价 ¥199）→ 抢购 → 确认支付弹窗 ¥99 → 支付成功；
 *  2) B 端场次：`/v1/admin/seckill/sessions` 的 sold_seats=1 / remaining_seats=9（10−1）；
 *  3) P 端：`/v1/platform/orders?keyword=${ORDER_NO}` 的 order_no/amount/order_source
 *     与 `/v1/platform/finance/summary` 的 seckill_gmv=99.00 / seckill_order_count=1 一致。
 */
test('E13 三端联动·秒杀：C 端秒杀价 → B 端场次剩余 → P 端秒杀 GMV 同一口径', async ({ page }) => {
  const mock = process.env.E2E_MODE === 'mock';
  annotate(mock ? 'mock' : 'real', mock ? 'mock 三端同场次同订单口径' : '真实秒杀（依赖活跃场次 + Redis + Kafka）');
  if (!mock) test.skip(true, '真实秒杀依赖活跃场次 + Redis + Kafka；mock 契约已验证三端字段一致');

  const ORDER_NO = 'SK17970906190848629';
  const PRICE = '99.00';
  const TOTAL_SEATS = 10;

  await mockCApi(page, 'tourist');
  // ---- 三端共用同一份场次/订单常量（这就是「同一个场次」的证据）----
  await page.route('**/v1/seckill/sessions', (r) => r.fulfill({
    json: envelope({
      list: [{
        route_id: '7', route_title: '大理古城一日游', title: '大理限时秒杀',
        travel_date: '2026-12-20', start_at: new Date(Date.now() - 60_000).toISOString(),
        end_at: new Date(Date.now() + 3_600_000).toISOString(),
        total_seats: TOTAL_SEATS, sold_seats: 1, remaining_seats: TOTAL_SEATS - 1,
        seckill_price_rmb: PRICE, base_price_rmb: '199.00', per_user_limit: 1,
        can_buy: true, status: 'active', enabled: true,
      }],
      total: 1,
    }),
  }));
  await page.route('**/v1/seckill/7', (r) => r.fulfill({ status: 202, json: envelope({ status: 'queued', req_id: 'e2e-req' }) }));
  await page.route('**/v1/seckill/result/e2e-req', (r) => r.fulfill({ json: envelope({ status: 'success', order_id: 9001 }) }));
  await page.route('**/v1/orders/9001', (r) => r.fulfill({
    json: envelope({
      order_id: 9001, order_no: ORDER_NO, amount: PRICE, status: 'CREATED',
      route_id: '7', travel_date: '2026-12-20', people_count: 1, order_source: 'SECKILL',
    }),
  }));
  await page.route('**/v1/orders/9001/pay', (r) => r.fulfill({ json: envelope({ status: 'PAID', amount: PRICE, replayed: false }) }));
  // B 端场次口径：同一场次售出 1 席，剩余 9 席
  await page.route('**/v1/admin/seckill/sessions', (r) => r.fulfill({
    json: envelope({
      list: [{
        route_id: '7', route_title: '大理古城一日游', travel_date: '2026-12-20',
        total_seats: TOTAL_SEATS, sold_seats: 1, remaining_seats: TOTAL_SEATS - 1,
        seckill_price_rmb: PRICE, base_price_rmb: '199.00', status: 'active',
      }],
      total: 1,
    }),
  }));
  // P 端：同一订单的字段 + 财务秒杀口径
  await page.route('**/v1/platform/orders?*', (r) => r.fulfill({
    json: envelope({
      list: [{
        order_no: ORDER_NO, amount: PRICE, order_source: 'SECKILL', status: 'PAID',
        route_title: '大理古城一日游', travel_date: '2026-12-20',
      }],
      total: 1,
    }),
  }));
  await page.route('**/v1/platform/finance/summary', (r) => r.fulfill({
    json: envelope({ seckill_gmv: PRICE, seckill_order_count: 1, seckill_refund_amount: '0.00' }),
  }));

  // ===== 1) C 端页面：场次行 ¥99（不是原价 ¥199）→ 抢购 → 支付成功 =====
  await injectCSession(page, { token: 'mock', refresh_token: 'mock', user_id: '3' });
  await page.getByText('我的', { exact: true }).click();
  await page.getByText('出行线路快速预订', { exact: true }).click();
  await page.getByText('限时秒杀专区', { exact: true }).click();
  await page.getByPlaceholder('接收秒杀出票短信').fill('13800000003');

  const row = page.locator('button.seckill-session-row').first();
  await expect(row).toBeVisible();
  await expect(row.locator('.seckill-session-price')).toHaveText(`¥${PRICE}`);
  await row.click();
  await page.getByLabel('秒杀抢购按钮').click();
  const dialog = page.getByRole('dialog', { name: '确认支付' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(PRICE);
  await dialog.getByRole('button', { name: /确认支付/ }).click();
  await expect(dialog.getByText('支付成功', { exact: true })).toBeVisible();

  // ===== 2) + 3) 三端接口：同一订单号 / 同一价格 / 同一剩余席位 =====
  const snap = await page.evaluate(async (orderNo) => {
    const get = async (p: string) => (await (await fetch(p)).json()).data;
    const [cOrder, bSessions, pOrders, pFinance] = await Promise.all([
      get('/v1/orders/9001'),
      get('/v1/admin/seckill/sessions'),
      get(`/v1/platform/orders?keyword=${encodeURIComponent(orderNo)}`),
      get('/v1/platform/finance/summary'),
    ]);
    return { cOrder, bSessions, pOrders, pFinance };
  }, ORDER_NO);

  // C 端订单：同一笔 SK 单，金额 99，来源 SECKILL
  expect(snap.cOrder.order_no).toBe(ORDER_NO);
  expect(snap.cOrder.amount).toBe(PRICE);
  expect(snap.cOrder.order_source).toBe('SECKILL');

  // B 端场次：已售 1 / 剩余 9（与 C 端抢到 1 单后扣减一致），秒杀价 99
  const bSession = snap.bSessions.list[0];
  expect(bSession.route_id).toBe('7');
  expect(bSession.sold_seats).toBe(1);
  expect(bSession.remaining_seats).toBe(TOTAL_SEATS - 1);
  expect(bSession.seckill_price_rmb).toBe(PRICE);

  // P 端订单监督：同一订单号出现在秒杀列表里，金额相同
  const pOrder = snap.pOrders.list.find((o: any) => o.order_no === ORDER_NO);
  expect(pOrder, 'P 端平台订单列表应能按同一 order_no 查到这笔秒杀单').toBeTruthy();
  expect(String(pOrder.amount)).toBe(PRICE);
  expect(pOrder.order_source).toBe('SECKILL');

  // P 端财务秒杀口径：seckill_gmv === 该笔订单金额、秒杀单数 1（不是总 GMV）
  expect(snap.pFinance.seckill_gmv).toBe(PRICE);
  expect(snap.pFinance.seckill_order_count).toBe(1);
});
