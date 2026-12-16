import type { Page } from '@playwright/test';
import { ACCOUNTS, type Role } from './auth';

export const envelope = (data: unknown) => ({ code: 0, message: 'ok', data });

// 管理端登录页用 dangerouslySetInnerHTML 原样渲染 Node 返回的 SVG 字符串。
export const MOCK_CAPTCHA_IMAGE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><rect width="120" height="40" fill="#f0f4ff"/><text x="60" y="27" text-anchor="middle" font-size="22" fill="#2457d6">abcd</text></svg>';

/** mock B 端登录与 /api/me；返回当前角色，供越权断言使用。 */
export async function mockBLogin(page: Page, role: Role) {
  const acc = ACCOUNTS[role];
  const roles = role === 'super' ? ['SUPER_ADMIN'] : role === 'agency' ? ['AGENCY_ADMIN'] : ['TOURIST'];
  const menus = role === 'tourist' ? [] : [
    { permission_id: '20', parent_id: null, name: '线路管理', code: 'route', path: '/agency/routes', sort: 1, children: [] },
    { permission_id: '30', parent_id: null, name: '订单管理', code: 'order', path: '/agency/orders', sort: 2, children: [] },
    ...(role === 'super' ? [{ permission_id: '10', parent_id: null, name: '系统管理', code: 'system', path: '/platform', sort: 0, children: [] }] : []),
  ];
  const buttonCodes = role === 'tourist' ? [] : [
    'route:line:query', 'order:manage:query', 'order:manage:update',
    'guide:guide:query', 'guide:guide:add', 'guide:guide:update', 'guide:guide:delete',
    'team:team:query', 'team:team:add', 'team:team:update',
    // 平台页守卫与财务审批页需要显式权限码；SUPER_ADMIN 的 can() 虽放行菜单，
    // 但 RequirePlatform 只检查 buttons，不检查角色，因此 mock 也必须下发。
    ...(role === 'super' ? [
      'analytics:platform:query', 'finance:platform:query', 'system:agency:query',
      'system:user:query', 'ai:service:query', 'system:permission:query', 'system:role:query',
    ] : ['finance:agency:query']),
  ];
  const buttons = buttonCodes.map((code, i) => ({
    permission_id: String(100 + i), name: code, code, resource_type: 'BUTTON',
  }));

  // Playwright 后注册的路由优先；通用兜底必须先注册，否则会覆盖下面的精确 mock。
  await page.route('**/api/**', (route) => route.fulfill({ json: envelope([]) }));
  await page.route('**/api/auth/captcha', (route) => route.fulfill({
    json: envelope({ captcha_id: 'mock-captcha', captcha_image: MOCK_CAPTCHA_IMAGE, dev_code: 'abcd' }),
  }));
  await page.route('**/api/auth/login', (route) => route.fulfill({ json: envelope({ ok: true }) }));
  await page.route('**/api/auth/logout', (route) => route.fulfill({ json: envelope({ ok: true }) }));
  await page.route('**/api/me', (route) => route.fulfill({
    json: envelope({ user_id: acc.userId, username: acc.account, roles, menus, buttons }),
  }));
  await page.route('**/api/agency/dashboard', (route) => route.fulfill({
    json: envelope({
      kpi: { onsale_count: 0, today_orders: 0, pending_confirms: 0, today_amount: '0', conversion_rate: 0 },
      trend: [], top_products: [], recent_orders: [],
      todos: { pending_orders: [], low_stock: [] },
    }),
  }));
  await page.route('**/api/platform/overview', (route) => route.fulfill(
    role === 'super'
      ? { json: envelope({ kpi: {}, trend: [], top_products: [], todos: {} }) }
      : { status: 403, json: { code: 20013, message: '无平台权限', data: null } },
  ));
}

/** C 端通用 API mock；具体 spec 再覆盖更精确的路径。 */
export async function mockCApi(page: Page, role: Role = 'tourist') {
  const acc = ACCOUNTS[role];
  // 与 B 端相同：兜底先注册，精确路由后注册才能覆盖它。
  await page.route('**/v1/**', (route) => route.fulfill({ json: envelope({ items: [], list: [], total: 0 }) }));
  await page.route('**/v1/auth/captcha', (route) => route.fulfill({
    json: envelope({ captcha_id: 'mock', captcha_image: MOCK_CAPTCHA_IMAGE, dev_code: 'abcd' }),
  }));
  await page.route('**/v1/auth/login/account', (route) => route.fulfill({
    json: envelope({ token: 'mock-access-token', refresh_token: 'mock-refresh-token', user_id: acc.userId }),
  }));
  await page.route('**/v1/auth/refresh', (route) => route.fulfill({
    json: envelope({ token: 'mock-access-token', refresh_token: 'mock-refresh-token', user_id: acc.userId }),
  }));
  await page.route('**/v1/users/me', (route) => route.fulfill({
    json: envelope({ user_id: acc.userId, nickname: 'E2E游客', mobile: acc.account, role: role }),
  }));
  await page.route('**/v1/users/me/permissions', (route) => route.fulfill({
    // notification:query 是「我的 → 通知中心」下钻页的显式权限码；
    // 不下发时 deriveAllowedScreens() 不会放行 notifications，E8 会看不到入口。
    json: envelope({ menus: [], buttons: [{ permission_id: 'c-notification', name: '通知查询', code: 'notification:query', resource_type: 'BUTTON' }] }),
  }));
}
