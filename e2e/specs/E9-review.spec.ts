import { test, expect } from '@playwright/test';
import { annotate, C_BASE } from '../fixtures/api';
import { injectCSession } from '../fixtures/auth';
import { envelope, mockCApi } from '../fixtures/mock';

test('E9 未完成订单不可评，完成后可提交评价', async ({ page }) => {
  const mock = process.env.E2E_MODE === 'mock';
  annotate(mock ? 'mock' : 'skip', mock ? 'mock 订单状态门禁与评价提交契约' : '真实评价需要 COMPLETED 订单种子');

  if (!mock) {
    test.skip(true, '当前数据库没有可重复使用的 COMPLETED 订单；保留真实页面入口，跳过数据断言');
  }

  let reviewReads = 0;
  let reviewWrites = 0;
  const orders = [
    { order_id: '9101', route_id: '7', route_title: '未完成订单', travel_date: '2099-12-20', people_count: 1, amount: '199.00', status: 'PAID', created_at: '2026-12-14T03:00:00.000Z', contact_mobile: '138****0003' },
    { order_id: '9102', route_id: '8', route_title: '已完成订单', travel_date: '2026-12-01', people_count: 1, amount: '299.00', status: 'COMPLETED', created_at: '2026-11-20T03:00:00.000Z', contact_mobile: '138****0003' },
  ];
  await mockCApi(page, 'tourist');
  await page.route('**/v1/routes?*', (r) => r.fulfill({ json: envelope({ list: [{ route_id: '7', id: '7', title: '未完成订单' }, { route_id: '8', id: '8', title: '已完成订单' }], total: 2 }) }));
  await page.route('**/v1/orders?*', (r) => r.fulfill({ json: envelope({ list: orders, total: orders.length }) }));
  await page.route('**/v1/orders/9101', (r) => r.fulfill({ json: envelope(orders[0]) }));
  await page.route('**/v1/orders/9102', (r) => r.fulfill({ json: envelope(orders[1]) }));
  await page.route('**/v1/orders/9102/review', (r) => {
    if (r.request().method() === 'POST') {
      reviewWrites++;
      const body = r.request().postDataJSON();
      return r.fulfill({ json: envelope({ rating: body.rating, content: body.content }) });
    }
    reviewReads++;
    return r.fulfill({ json: envelope(null) });
  });
  await page.route('**/v1/tickets?*', (r) => r.fulfill({ json: envelope([]) }));

  await injectCSession(page, { token: 'mock', refresh_token: 'mock', user_id: '3' });
  await page.getByText('我的', { exact: true }).click();
  await page.locator('.profile-orders-entry-card').click();

  const unfinished = page.locator('.order-card').filter({ hasText: '未完成订单' });
  await unfinished.getByRole('button', { name: '查看详情' }).click();
  await expect(page.getByRole('heading', { name: '订单详情' })).toBeVisible();
  await expect(page.getByRole('button', { name: '去评价' })).toHaveCount(0);
  expect(reviewReads).toBe(0);
  await page.getByRole('button', { name: '关闭订单详情' }).click();

  const completed = page.locator('.order-card').filter({ hasText: '已完成订单' });
  await completed.getByRole('button', { name: '查看详情' }).click();
  await page.getByRole('button', { name: '去评价' }).click();
  await page.getByLabel('评分').selectOption('5');
  await page.getByLabel('评价内容').fill('行程安排合理，导游服务专业。');
  await page.getByRole('button', { name: '提交评价' }).click();
  await expect(page.getByText(/已评价 · 5 星/)).toBeVisible();
  await expect(page.getByText('行程安排合理，导游服务专业。')).toBeVisible();
  // 已完成订单打开时会先查一次历史评价，提交后列表刷新可能再查一次；
  // 关键门禁是「未完成订单 0 次读取、已完成订单至少 1 次读取、提交只写 1 次」。
  expect(reviewReads).toBeGreaterThanOrEqual(1);
  expect(reviewWrites).toBe(1);
});
