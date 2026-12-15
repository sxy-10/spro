import { test, expect } from '@playwright/test';
import { annotate, serviceUp, WEB_BASE } from '../fixtures/api';
import { loginWeb } from '../fixtures/auth';
import { envelope, mockBLogin } from '../fixtures/mock';

test('E4 日志中心 3 个 Tab 切换有数据', async ({ page }) => {
  const real = process.env.E2E_MODE !== 'mock' && await serviceUp(`${WEB_BASE}/login`);
  annotate(real ? 'real' : 'mock', real ? '真实日志 Tab 与接口' : 'mock 三类日志数据');

  if (!real) {
    await mockBLogin(page, 'super');
    await page.route('**/api/platform/logs?*', (route) => {
      const type = new URL(route.request().url()).searchParams.get('type');
      const base = { created_at: '2026-12-14T03:00:00.000Z', trace_id: 'E2E-trace' };
      const row = type === 'operation'
        ? { ...base, action: 'UPDATE_ROLE', request_method: 'PUT', request_path: '/v1/roles/1/permissions', status_code: 200, result: 'SUCCESS' }
        : type === 'system'
          ? { time: '2026-12-14T03:00:00.000Z', level: 30, event: 's6_e2e_system_log', trace_id: 'E2E-trace' }
          : { ...base, login_name: '138****0001', result: 'SUCCESS', failure_reason: '', login_ip: '127.0.0.1' };
      return route.fulfill({ json: envelope({ list: [row], total: 1, has_more: false }) });
    });
  }
  await loginWeb(page, 'super');
  await page.goto('/platform/logs?type=login');
  // antd Segmented 的 aria-label 落在 radiogroup 容器上，getByLabel 不稳定；
  // 直接定位组件根节点，再按可见文案点击，仍能验证 URL 与三类接口。
  const tabs = page.locator('.ant-segmented');
  await expect(tabs).toBeVisible();

  for (const [label, type] of [['登录日志', 'login'], ['操作日志', 'operation'], ['系统日志', 'system']] as const) {
    await tabs.getByText(label).click();
    await expect(page).toHaveURL(new RegExp(`type=${type}`));
    await expect(page.locator('.ant-table-tbody tr').first()).toBeVisible();
  }
});
