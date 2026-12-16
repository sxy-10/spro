import { test, expect } from '@playwright/test';
import { annotate, C_BASE } from '../fixtures/api';
import { injectCSession } from '../fixtures/auth';
import { mockCApi } from '../fixtures/mock';

test('E6 地图加载失败/断网走离线降级', async ({ page, context }) => {
  const mock = process.env.E2E_MODE === 'mock';
  annotate(mock ? 'mock' : 'real', mock ? '无高德 key + 离线降级契约' : '真实地图（缺 key 时只验证离线降级）');

  if (mock) {
    await mockCApi(page, 'tourist');
    // 本用例验证的是「SDK 不可用时的降级」，与这台机器有没有配真 key 无关。
    // 显式掐断高德 SDK 请求，否则本地配了 VITE_AMAP_KEY 时地图会被正常画出来，用例失效。
    await page.route('**/webapi.amap.com/**', (route) => route.abort());
  }
  await injectCSession(page, { token: 'mock', refresh_token: 'mock', user_id: '3' });
  await page.getByText('探索', { exact: true }).click();

  // 无 key 或 SDK 失败时必须看到降级提示与可点击的 fallback 地点
  const status = page.getByRole('status').filter({ hasText: '暂时无法显示地图。' });
  await expect(status).toBeVisible();
  await expect(page.getByRole('button', { name: '选择探索地区' })).toBeVisible();

  // 再模拟断网，降级层仍必须保留
  await context.setOffline(true);
  await expect(status).toBeVisible();
  await context.setOffline(false);

  if (!mock) test.skip(true, '真实高德地图需有效 VITE_AMAP_KEY；当前只验证降级链路');
});
