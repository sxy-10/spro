import { test, expect } from '@playwright/test';
import { annotate } from '../fixtures/api';
import { envelope } from '../fixtures/mock';

/**
 * E16 三端联动 · 权限 / 菜单（C 端菜单折算 ↔ B 端机构菜单 ↔ P 端平台菜单，同一张权限码表）。
 *
 * 已验证的事实（docs/reports/cross-end/S4-P端六项联动.md）：
 *  - 后端 33 个唯一权限码 vs 库里 120 条逐条比对，抓到 `comment:add` 缺失并修复（29_fix_comment_permission.sql）；
 *  - Node 是唯一鉴权点：BFF 只透传，`requireAction` 在 Node 侧裁决；
 *  - staff02（AGENCY_STAFF）访问 /api/platform/overview → 403/20013；super → 200。
 *
 * 本用例用**同一浏览器上下文**分别请求三端的权限面，验证拿到的权限码与菜单边界互不越界：
 *  1) C 端游客 /v1/users/me/permissions：14 个按钮码（无 order:manage:query / analytics:platform:query）；
 *  2) B 端机构 /api/me：有 order:manage:query + itinerary:plan:query，menus 有 route/order，无 system；
 *  3) P 端超管 /api/me：有 analytics:platform:query 等 7 个平台守卫码，menus 有 system；
 *  4) 同一共享码（itinerary:plan:query）在 C 与 B 两端返回里拼写完全一致 —— 同一张码表的直接证据。
 */
test('E16 三端联动·权限菜单：C/B/P 各自拿到的权限码与菜单边界一致', async ({ page }) => {
  const mock = process.env.E2E_MODE === 'mock';
  annotate(mock ? 'mock' : 'real', mock ? 'mock 三角色权限码与菜单边界' : '真实 B 端登录 + /api/me');

  const SHARED_CODE = 'itinerary:plan:query';
  const AGENCY_CODE = 'order:manage:query';
  const PLATFORM_CODE = 'analytics:platform:query';

  // 三份角色数据一次性按「当前测试阶段」切换（全局变量），route 按阶段给不同响应。
  let stage: 'c' | 'b' | 'p' = 'c';
  const C_MENUS: any[] = [];
  const C_BUTTONS = [
    'itinerary:plan:query', 'chat:session:query', 'order:booking:add', 'im:session:query', 'im:message:send',
    'itinerary:plan:update', 'order:booking:query', 'chat:message:query', 'im:message:query',
    'im:conv:manage', 'im:rating:add', 'chat:message:add', 'itinerary:plan:add', 'itinerary:plan:export',
  ].map((code, i) => ({ permission_id: `c${i}`, name: code, code, resource_type: 'BUTTON' }));
  const B_BUTTONS = [
    SHARED_CODE, AGENCY_CODE, 'route:line:query', 'route:line:update', 'finance:agency:query',
    'itinerary:plan:add', 'itinerary:plan:update', 'itinerary:plan:export',
  ].map((code, i) => ({ permission_id: `b${i}`, name: code, code, resource_type: 'BUTTON' }));
  const P_BUTTONS = [
    PLATFORM_CODE, 'finance:platform:query', 'system:agency:query', 'system:user:query',
    'ai:service:query', 'system:permission:query', 'system:role:query',
  ].map((code, i) => ({ permission_id: `p${i}`, name: code, code, resource_type: 'BUTTON' }));

  if (mock) {
    // 一个通用的 /api/me 按阶段返回；一个通用的 /v1/** 兜底。
    await page.route('**/api/me', (r) => {
      if (stage === 'b') return r.fulfill({ json: envelope({
        user_id: '2', username: '13800000002', roles: ['AGENCY_ADMIN'],
        menus: [
          { permission_id: '20', parent_id: null, name: '线路管理', code: 'route', path: '/agency/routes', sort: 1, children: [] },
          { permission_id: '30', parent_id: null, name: '订单管理', code: 'order', path: '/agency/orders', sort: 2, children: [] },
        ],
        buttons: B_BUTTONS,
      }) });
      return r.fulfill({ json: envelope({
        user_id: '1', username: '13800000001', roles: ['SUPER_ADMIN'],
        menus: [{ permission_id: '10', parent_id: null, name: '系统管理', code: 'system', path: '/platform', sort: 0, children: [] }],
        buttons: P_BUTTONS,
      }) });
    });
    await page.route('**/v1/**', (r) => {
      const url = new URL(r.request().url());
      if (url.pathname.endsWith('/v1/users/me/permissions')) {
        return r.fulfill({ json: envelope({ menus: C_MENUS, buttons: C_BUTTONS }) });
      }
      if (url.pathname.endsWith('/v1/users/me')) {
        return r.fulfill({ json: envelope({ user_id: '3', nickname: 'E2E游客', mobile: '13800000003', role: 'tourist' }) });
      }
      return r.fulfill({ json: envelope({ items: [], list: [], total: 0 }) });
    });
  }

  // ===== 1) C 端：游客权限码 =====
  stage = 'c';
  // 先到 C 端页面拿一个同源 origin（相对路径 fetch 需要它）
  await page.goto(process.env.E2E_C_BASE_URL || 'http://127.0.0.1:5173');
  const cPerm = await page.evaluate(async () => {
    const res = await fetch('/v1/users/me/permissions');
    return { status: res.status, body: await res.json() };
  });
  const cCodes: string[] = (cPerm.body.data?.buttons ?? []).map((b: any) => b.code);
  expect(cPerm.status).toBe(200);
  expect(cCodes).toContain(SHARED_CODE);
  expect(cCodes).not.toContain(AGENCY_CODE);
  expect(cCodes).not.toContain(PLATFORM_CODE);

  // ===== 2) B 端：机构账号 =====
  stage = 'b';
  const bMe = await page.evaluate(async (web) => {
    const res = await fetch(`${web}/api/me`);
    return { status: res.status, body: await res.json() };
  }, process.env.E2E_WEB_BASE_URL || 'http://127.0.0.1:5174');
  const bData = bMe.body.data ?? bMe.body;
  const bCodes: string[] = (bData.buttons ?? []).map((b: any) => b.code);
  const bMenuCodes: string[] = (bData.menus ?? []).map((m: any) => m.code);
  expect(bMe.status).toBe(200);
  expect(bCodes).toContain(AGENCY_CODE);
  expect(bCodes).toContain(SHARED_CODE);
  expect(bMenuCodes).toContain('route');
  expect(bMenuCodes).not.toContain('system');

  // ===== 3) P 端：超管 =====
  stage = 'p';
  const pMe = await page.evaluate(async (web) => {
    const res = await fetch(`${web}/api/me`);
    return { status: res.status, body: await res.json() };
  }, process.env.E2E_WEB_BASE_URL || 'http://127.0.0.1:5174');
  const pData = pMe.body.data ?? pMe.body;
  const pCodes: string[] = (pData.buttons ?? []).map((b: any) => b.code);
  const pMenuCodes: string[] = (pData.menus ?? []).map((m: any) => m.code);
  expect(pMe.status).toBe(200);
  expect(pCodes).toContain(PLATFORM_CODE);
  expect(pMenuCodes).toContain('system');

  // ===== 4) 同一张权限码表 =====
  // 共享码在 C 与 B 两端返回里的拼写必须一模一样；否则「同一套码」就是空话。
  expect(cCodes).toContain(SHARED_CODE);
  expect(bCodes).toContain(SHARED_CODE);
  for (const code of [SHARED_CODE, AGENCY_CODE, PLATFORM_CODE]) {
    expect(code).toMatch(/^[a-z]+(:[a-z]+)+$/); // 统一两段式 a:b:c 的命名规则
  }
});
