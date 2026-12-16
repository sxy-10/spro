import { test, expect } from '@playwright/test';
import { annotate, C_BASE } from '../fixtures/api';
import { injectCSession } from '../fixtures/auth';
import { envelope, mockCApi } from '../fixtures/mock';

test('E8 通知未读→已读状态变化', async ({ page }) => {
  const mock = process.env.E2E_MODE === 'mock';
  annotate(mock ? 'mock' : 'real', mock ? 'mock 通知已读状态流转' : '真实通知接口');

  if (mock) {
    let read = false;
    await mockCApi(page, 'tourist');
    await page.route('**/v1/notifications/unread-count', (r) => r.fulfill({ json: envelope({ unread_count: read ? 0 : 1 }) }));
    await page.route('**/v1/notifications?*', (r) => r.fulfill({ json: envelope([{ id: 1, title: '订单支付成功', content: '您的订单已支付', type: 'ORDER', is_read: read, link: null, created_at: '2026-12-14T03:00:00.000Z' }]) }));
    await page.route('**/v1/notifications/1/read', (r) => { read = true; return r.fulfill({ json: envelope({ ok: true }) }); });
    await page.route('**/v1/notifications/read-all', (r) => { read = true; return r.fulfill({ json: envelope({ ok: true }) }); });
  }

  await injectCSession(page, { token: 'mock', refresh_token: 'mock', user_id: '3' });
  await page.getByText('我的', { exact: true }).click();
  await page.getByRole('button', { name: /通知中心/ }).click();
  await expect(page.getByText('1 条未读')).toBeVisible();
  await page.getByRole('button', { name: '标记已读' }).click();
  await expect(page.getByText('0 条未读')).toBeVisible();
  await expect(page.getByRole('button', { name: '标记已读' })).toHaveCount(0);
});
