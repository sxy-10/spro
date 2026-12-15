import { test, expect } from '@playwright/test';
import { loginWeb, type Role } from '../fixtures/auth';
import { annotate, serviceUp, WEB_BASE } from '../fixtures/api';
import { mockBLogin } from '../fixtures/mock';

test('E1 三角色登录成功；游客越权平台接口得 403', async ({ browser, request }) => {
  const real = process.env.E2E_MODE !== 'mock' && await serviceUp(`${WEB_BASE}/login`);
  annotate(real ? 'real' : 'mock', real ? '真实 B 端登录 + 平台权限 API' : 'mock 登录页与权限 API 契约');

  for (const role of ['super', 'agency', 'tourist'] as Role[]) {
    const context = await browser.newContext({ baseURL: WEB_BASE });
    const page = await context.newPage();
    try {
      if (!real) await mockBLogin(page, role);
      await loginWeb(page, role);
      await expect(page).not.toHaveURL(/\/login/);
      if (role === 'tourist') {
        // page.request 不经过 page.route；用页面内 fetch 才能验证浏览器侧的 403 mock 契约。
        const status = await page.evaluate(async () => {
          const resp = await fetch('/api/platform/overview');
          return resp.status;
        });
        expect(status).toBe(403);
      }
    } finally {
      await context.close();
    }
  }
});
