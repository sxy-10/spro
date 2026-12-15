import { test, expect } from '@playwright/test';
import { annotate, C_BASE } from '../fixtures/api';
import { injectCSession } from '../fixtures/auth';
import { envelope, mockCApi } from '../fixtures/mock';

test('E7 收藏/足迹/订阅/票券刷新后仍在', async ({ page }) => {
  const mock = process.env.E2E_MODE === 'mock';
  annotate(mock ? 'mock' : 'real', mock ? 'mock 四类持久化数据 + 刷新恢复' : '真实个人中心数据');

  if (mock) {
    await mockCApi(page, 'tourist');
    await page.route('**/v1/favorites?*', (r) => r.fulfill({ json: envelope([{ id: 1, title: '大理古城', subtitle: '收藏的景点', target_type: 'POI', is_public: true }]) }));
    await page.route('**/v1/subscriptions?*', (r) => r.fulfill({ json: envelope([{ id: 2, title: '云南旅行', target_id: '云南', topic_type: 'CITY', enabled: true }]) }));
    await page.route('**/v1/footprints?*', (r) => r.fulfill({ json: envelope([{ id: 3, city: '西安', province: '陕西', visited_at: '2026-10-01T00:00:00.000Z', note: '古城打卡' }]) }));
    await page.route('**/v1/notifications/unread-count', (r) => r.fulfill({ json: envelope({ unread_count: 0 }) }));
    // OrdersScreen 不用 route_title，而是用 route_id 去 /routes 查标题。
    await page.route('**/v1/routes?*', (r) => r.fulfill({ json: envelope({ list: [{ route_id: '7', id: '7', title: '大理古城一日游' }], total: 1 }) }));
    await page.route('**/v1/orders?*', (r) => r.fulfill({ json: envelope({ list: [{ order_id: '9001', route_id: '7', status: 'PAID', amount: '199.00', travel_date: '2026-12-20', people_count: 1, created_at: '2026-12-14T03:00:00.000Z' }], total: 1 }) }));
    await page.route('**/v1/orders/9001', (r) => r.fulfill({ json: envelope({ order_id: '9001', route_title: '大理古城一日游', status: 'PAID', amount: '199.00', travel_date: '2026-12-20', people_count: 1, contact_mobile: '13800000003' }) }));
    await page.route('**/v1/tickets?*', (r) => r.fulfill({ json: envelope([{ id: 1, order_id: '9001', ticket_no: 'E2E-TICKET-001', status: 'VALID' }]) }));
  }

  await injectCSession(page, { token: 'mock', refresh_token: 'mock', user_id: '3' });
  await page.getByText('我的', { exact: true }).click();
  await expect(page.getByText('收藏夹 · 1')).toBeVisible();
  await expect(page.getByText('已点亮 1 个城市')).toBeVisible();

  await page.getByText('我的收藏', { exact: true }).first().click();
  await expect(page.getByText('大理古城', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '关闭' }).click().catch(() => {});

  await page.reload();
  await page.getByText('我的', { exact: true }).click();
  await expect(page.getByText('收藏夹 · 1')).toBeVisible();
  await expect(page.getByText('已点亮 1 个城市')).toBeVisible();

  // 文案只是 title，不是可见文本；真实可点击入口是 .profile-orders-entry-card。
  await page.locator('.profile-orders-entry-card').click();
  await expect(page.getByText('大理古城一日游', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '查看详情' }).click();
  await page.getByRole('button', { name: '查看票券' }).click();
  await expect(page.getByText('E2E-TICKET-001')).toBeVisible();
});
