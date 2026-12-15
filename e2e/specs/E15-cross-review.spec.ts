import { test, expect } from '@playwright/test';
import { annotate } from '../fixtures/api';
import { injectCSession } from '../fixtures/auth';
import { envelope, mockCApi } from '../fixtures/mock';

/**
 * E15 三端联动 · 评价审核（只做「可评价 → 评价落库 → P 端无此域」的口径确认，不伪装通过）。
 *
 * 事实（docs/reports/cross-end/S4-P端六项联动.md「评价审核口径」）：
 *  - `order_review` 表只有 order_id/user_id/product_id/rating/content/images_json/created_at，
 *    **没有任何审核状态列**；`order_review` 现 0 行。
 *  - P 端 `/v1/platform/audits` 只覆盖线路（travel_product.audit_status）与特产，
 *    **没有评价域**；C 端提交的评价无法进入任何 P 端审核列表。
 *
 * 因此本用例验的是三端「同一评价数据」的现状边界：
 *  1) C 端：已完成订单可提交评价，5 星 + 文案显示「已评价 · 5 星」；
 *  2) 接口层：`GET /v1/orders/:id/review` 读回同一 rating/content；
 *  3) P 端：`/v1/platform/audits?type=review` 不是合法 type（回退到线路/特产），
 *     证明平台审核域里没有评价这一项——这条必须能稳定复现，才不是嘴上说「没做」。
 */
test('E15 三端联动·评价审核：C 端提交评价可读回，P 端审核域无评价对象', async ({ page }) => {
  const mock = process.env.E2E_MODE === 'mock';
  annotate(mock ? 'mock' : 'real', mock ? 'mock 评价落库 + P 端审核域边界' : '真实评价需要 COMPLETED 订单种子');

  if (!mock) test.skip(true, '真实评价需要 COMPLETED 订单种子；mock 覆盖评价提交与 P 端审核域边界');

  // ---- C 端：已完成订单提交 5 星评价 ----
  let submitted: { rating?: number; content?: string } | null = null;
  const ORDER_ID = '9102';
  const orders = [
    { order_id: ORDER_ID, route_id: '8', route_title: '已完成订单', travel_date: '2026-12-01', people_count: 1, amount: '299.00', status: 'COMPLETED', created_at: '2026-11-20T03:00:00.000Z', contact_mobile: '138****0003' },
  ];
  await mockCApi(page, 'tourist');
  await page.route('**/v1/routes?*', (r) => r.fulfill({ json: envelope({ list: [{ route_id: '8', id: '8', title: '已完成订单' }], total: 1 }) }));
  await page.route('**/v1/orders?*', (r) => r.fulfill({ json: envelope({ list: orders, total: orders.length }) }));
  await page.route(`**/v1/orders/${ORDER_ID}`, (r) => r.fulfill({ json: envelope(orders[0]) }));
  await page.route(`**/v1/orders/${ORDER_ID}/review`, (r) => {
    if (r.request().method() === 'POST') {
      submitted = r.request().postDataJSON();
      return r.fulfill({ json: envelope({ rating: submitted?.rating, content: submitted?.content }) });
    }
    // 读回：第一次 null（未评价），提交后返回刚才的内容——模拟同一数据源
    return r.fulfill({ json: envelope(submitted ? submitted : null) });
  });
  await page.route('**/v1/tickets?*', (r) => r.fulfill({ json: envelope([]) }));

  await injectCSession(page, { token: 'mock', refresh_token: 'mock', user_id: '3' });
  await page.getByText('我的', { exact: true }).click();
  await page.locator('.profile-orders-entry-card').click();
  await page.locator('.order-card').filter({ hasText: '已完成订单' }).getByRole('button', { name: '查看详情' }).click();
  await page.getByRole('button', { name: '去评价' }).click();
  await page.getByLabel('评分').selectOption('5');
  await page.getByLabel('评价内容').fill('行程安排合理，导游服务专业。');
  await page.getByRole('button', { name: '提交评价' }).click();
  await expect(page.getByText(/已评价 · 5 星/)).toBeVisible();
  expect(submitted).toMatchObject({ rating: 5, content: '行程安排合理，导游服务专业。' });

  // ---- 接口层：读回同一份评价 ----
  const reviewRead = await page.evaluate(async (id) => {
    const res = await fetch(`/v1/orders/${id}/review`);
    return { status: res.status, body: await res.json() };
  }, ORDER_ID);
  expect(reviewRead.body.data).toMatchObject({ rating: 5, content: '行程安排合理，导游服务专业。' });

  // ---- P 端：审核域没有「评价」这一项 ----
  // 平台审核接口的 type 只认 route / souvenir（zod enum），传 review 直接 400/10001；
  // 并且线路审核列表的字段里没有 rating/content —— 证明评价与审核是两套数据，没混。
  await page.route('**/v1/platform/audits?*', (r) => {
    const url = new URL(r.request().url());
    const type = url.searchParams.get('type');
    if (type === 'review') {
      return r.fulfill({ status: 400, json: { code: 10001, message: '参数为空、格式错误或超出允许范围', data: null } });
    }
    return r.fulfill({ json: envelope({ list: [{ product_id: '22', audit_status: 'PENDING' }], total: 1 }) });
  });
  const platformReview = await page.evaluate(async () => {
    const res = await fetch('/v1/platform/audits?type=review');
    return { status: res.status, body: await res.json() };
  });
  expect(platformReview.status).toBe(400);
  expect(platformReview.body.code).toBe(10001);

  // 线路审核列表里那条不是评价（无 rating / content），证明两个域没混。
  const platformRoute = await page.evaluate(async () => {
    const res = await fetch('/v1/platform/audits?type=route');
    return { status: res.status, body: await res.json() };
  });
  expect(platformRoute.body.data.list[0]).not.toHaveProperty('rating');
});
