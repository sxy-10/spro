import { test, expect } from '@playwright/test';
import { annotate, C_BASE, WEB_BASE } from '../fixtures/api';
import { injectCSession, loginWeb } from '../fixtures/auth';
import { envelope, mockBLogin, mockCApi } from '../fixtures/mock';

test('E11 下单订单→支付→退款申请→B 端审批→C 端已退款', async ({ page, browser }) => {
  const mock = process.env.E2E_MODE === 'mock';
  annotate(mock ? 'mock' : 'skip', mock ? 'mock C/B 两端共享订单状态与退款审批契约' : '真实退款会修改资金/库存/审计数据');

  if (!mock) {
    test.skip(true, '真实支付退款需专用可重置订单与审批权限；本轮不直接写真实业务库');
  }

  let order: any = {
    order_id: '9101', route_id: '7', route_title: '大理古城一日游', travel_date: '2026-12-20', people_count: 1,
    amount: '199.00', status: 'CREATED', created_at: '2026-12-14T03:00:00.000Z', payment_deadline: '2099-12-14T03:15:00.000Z', contact_mobile: '138****0003',
  };
  await mockCApi(page, 'tourist');
  await page.route('**/v1/routes?*', (r) => r.fulfill({ json: envelope({ list: [{ route_id: '7', id: '7', title: '大理古城一日游' }], total: 1 }) }));
  await page.route('**/v1/orders?*', (r) => r.fulfill({ json: envelope({ list: [order], total: 1 }) }));
  await page.route('**/v1/orders/9101', (r) => r.fulfill({ json: envelope(order) }));
  await page.route('**/v1/orders/9101/pay', (r) => {
    order = { ...order, status: 'PAID', paid_at: '2026-12-14T03:05:00.000Z' };
    return r.fulfill({ json: envelope({ order_id: order.order_id, status: 'PAID', amount: order.amount, replayed: false, trade_no: 'E2E-TRADE-001' }) });
  });
  await page.route('**/v1/orders/9101/refund', (r) => {
    const body = r.request().postDataJSON();
    order = { ...order, status: 'REFUNDING', refund_reason: body.refund_reason, refund_requested_at: '2026-12-14T03:06:00.000Z' };
    return r.fulfill({ json: envelope({ order_id: order.order_id, status: 'REFUNDING', refund_reason: order.refund_reason, refund_requested_at: order.refund_requested_at }) });
  });
  await page.route('**/v1/orders/9101/review', (r) => r.fulfill({ json: envelope(null) }));
  await page.route('**/v1/tickets?*', (r) => r.fulfill({ json: envelope([]) }));

  await injectCSession(page, { token: 'mock', refresh_token: 'mock', user_id: '3' });
  await page.getByText('我的', { exact: true }).click();
  await page.locator('.profile-orders-entry-card').click();
  const card = page.locator('.order-card').filter({ hasText: '大理古城一日游' });
  await card.getByRole('button', { name: '去支付' }).click();
  const payDialog = page.getByRole('dialog', { name: '确认支付' });
  await payDialog.getByRole('button', { name: /确认支付/ }).click();
  await expect(payDialog.getByText('支付成功', { exact: true })).toBeVisible();
  await payDialog.getByRole('button', { name: '完成' }).click();
  await expect(card.getByText('待出行', { exact: true })).toBeVisible();

  await card.getByRole('button', { name: '申请退款' }).click();
  const drawer = page.locator('.order-drawer-sheet');
  await drawer.getByRole('button', { name: '行程有变', exact: true }).click();
  await drawer.getByRole('button', { name: '提交退款申请' }).click();
  await expect(page.getByText('退款申请已提交，等待商家/平台审批', { exact: true })).toBeVisible();
  await expect(drawer.getByText('退款审核中', { exact: true }).first()).toBeVisible();

  const context = await browser.newContext({ baseURL: WEB_BASE });
  const agencyPage = await context.newPage();
  try {
    await mockBLogin(agencyPage, 'agency');
    await agencyPage.route('**/api/agency/finance/summary', (r) => r.fulfill({ json: envelope({ agency_id: 1, pending_confirm_amount: '0', pending_confirm_count: 0, unsettled_amount: '199.00', settled_amount: '0', refunded_amount: order.status === 'REFUNDED' ? '199.00' : '0', refunded_count: order.status === 'REFUNDED' ? 1 : 0 }) }));
    await agencyPage.route('**/api/agency/finance/flows?*', (r) => r.fulfill({ json: envelope({ list: [{ order_no: order.order_id, route_title: order.route_title, people_count: 1, amount: order.amount, status: order.status, settle_status: 'PENDING', created_at: order.created_at, paid_at: order.paid_at }], total: 1 }) }));
    await agencyPage.route('**/api/agency/finance/refund-requests', (r) => r.fulfill({ json: envelope({ list: order.status === 'REFUNDING' ? [{ order_id: order.order_id, order_no: order.order_id, customer: '联调游客', contact_phone: '138****0003', route_title: order.route_title, people_count: 1, amount: order.amount, refund_reason: order.refund_reason, refund_requested_at: order.refund_requested_at }] : [], total: order.status === 'REFUNDING' ? 1 : 0 }) }));
    await agencyPage.route('**/api/agency/orders/9101/refund/approve', (r) => {
      order = { ...order, status: 'REFUNDED', refunded_at: '2026-12-14T03:07:00.000Z', refund_review_remark: '同意退款' };
      return r.fulfill({ json: envelope({ order_id: order.order_id, status: order.status, replayed: false }) });
    });

    await loginWeb(agencyPage, 'agency');
    await agencyPage.goto('/agency/finance');
    await expect(agencyPage.getByText('待审批退款（1 笔）', { exact: true })).toBeVisible();
    await agencyPage.getByText('通过', { exact: true }).click();
    const reviewModal = agencyPage.getByRole('dialog', { name: '通过退款申请' });
    await reviewModal.getByPlaceholder('审批备注（可选）').fill('联调审批通过');
    await reviewModal.getByRole('button', { name: '确认通过' }).click();
    await expect(agencyPage.getByText('订单 9101 已通过退款', { exact: true })).toBeVisible();
    await expect(agencyPage.getByText('待审批退款（0 笔）', { exact: true })).toBeVisible();
  } finally {
    await context.close();
  }

  await page.reload();
  await page.getByText('我的', { exact: true }).click();
  await page.locator('.profile-orders-entry-card').click();
  await expect(page.locator('.order-card').filter({ hasText: '已退款' })).toBeVisible();
});
