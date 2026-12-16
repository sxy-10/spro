import { test, expect } from '@playwright/test';
import { annotate, C_BASE } from '../fixtures/api';
import { injectCSession } from '../fixtures/auth';
import { envelope, mockCApi } from '../fixtures/mock';

test('E5 秒杀场次→202→轮询→订单→支付', async ({ page }) => {
  const mock = process.env.E2E_MODE === 'mock';
  annotate(mock ? 'mock' : 'real', mock ? 'mock 秒杀全链路 API 契约' : '真实秒杀（依赖 Redis/MQ，缺场次则 skip）');

  if (mock) {
    await mockCApi(page, 'tourist');
    await page.route('**/v1/seckill/sessions', (r) => r.fulfill({ json: envelope({
      list: [{ route_id: '7', route_title: '大理古城一日游', title: '大理限时秒杀', travel_date: '2026-12-20', start_at: new Date(Date.now() - 60_000).toISOString(), end_at: new Date(Date.now() + 3_600_000).toISOString(), total_seats: 10, sold_seats: 0, remaining_seats: 10, seckill_price_rmb: '99.00', base_price_rmb: '199.00', per_user_limit: 1, can_buy: true, status: 'active', enabled: true }],
      total: 1,
    }) }));
    await page.route('**/v1/seckill/7', (r) => r.fulfill({ status: 202, json: envelope({ status: 'queued', req_id: 'e2e-req' }) }));
    await page.route('**/v1/seckill/result/e2e-req', (r) => r.fulfill({ json: envelope({ status: 'success', order_id: 9001 }) }));
    await page.route('**/v1/orders/9001', (r) => r.fulfill({ json: envelope({ order_id: 9001, amount: '99.00', status: 'CREATED', route_id: '7', travel_date: '2026-12-20', people_count: 1 }) }));
    await page.route('**/v1/orders/9001/pay', (r) => r.fulfill({ json: envelope({ status: 'PAID', amount: '99.00', replayed: false }) }));
  }

  await injectCSession(page, { token: 'mock', refresh_token: 'mock', user_id: '3' });
  await page.getByText('我的', { exact: true }).click();
  await page.getByText('出行线路快速预订', { exact: true }).click();
  await page.getByText('限时秒杀专区', { exact: true }).click();
  await page.getByPlaceholder('接收秒杀出票短信').fill('13800000003');

  const row = page.locator('button.seckill-session-row').first();
  if (!mock) {
    test.skip(true, '真实秒杀需要活跃场次 + Redis + MQ；当前环境未启，保留真实入口');
  }
  await expect(row).toBeVisible();
  await row.click();
  await page.getByLabel('秒杀抢购按钮').click();
  const dialog = page.getByRole('dialog', { name: '确认支付' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: /确认支付/ }).click();
  await expect(dialog.getByText('支付成功', { exact: true })).toBeVisible();
});
