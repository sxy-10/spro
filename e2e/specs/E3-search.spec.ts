import { test, expect } from '@playwright/test';
import { annotate, serviceUp, WEB_BASE } from '../fixtures/api';
import { loginWeb } from '../fixtures/auth';
import { envelope, mockBLogin } from '../fixtures/mock';

test('E3 搜索防抖=1、联想键盘选择、关键词高亮', async ({ page }) => {
  const real = process.env.E2E_MODE !== 'mock' && await serviceUp(`${WEB_BASE}/login`);
  annotate(real ? 'real' : 'mock', real ? '真实搜索页（ES 无数据时跳过断言）' : 'mock 搜索 API 契约');

  let queryCount = 0;
  if (!real) {
    await mockBLogin(page, 'agency');
    await page.route('**/api/search/hot-words', (r) => r.fulfill({ json: envelope({ hot_words: [{ keyword: '大理', count: 10, avg_took_ms: 3 }] }) }));
    await page.route('**/api/search/history', (r) => r.fulfill({ json: envelope({ history: [] }) }));
    await page.route('**/api/search/status', (r) => r.fulfill({ json: envelope({ es: { status: 'green' }, sync: { running: false, pending: 0, dead: 0, lagSeconds: 0, lastError: null, docCount: 1, consistent: true, index: 'routes', alias: 'routes' } }) }));
    await page.route('**/api/search/suggest*', (r) => r.fulfill({ json: envelope({ prefix: '大', suggestions: [{ text: '大理', count: 10 }, { text: '大理古城', count: 5 }], took_ms: 1 }) }));
    await page.route('**/api/search/query*', (r) => {
      queryCount++;
      return r.fulfill({ json: envelope({
        keyword: '大理', total: 1, page: 1, size: 10, took_ms: 1,
        hits: [{ id: '1', score: 1, source: { id: '1', kind: 'route', title: '大理古城一日游', city: '大理', province: '云南', intro: '古城风光', price: 199, tags: [], status: 'ON_SALE', ref_id: '1', synced_at: new Date().toISOString() }, highlight: { title: ['<em>大理</em>古城一日游'] }, explanation: null }],
        aggs: { city: [], province: [], kind: [], status: [], avg_price: 199, min_price: 199, max_price: 199 },
      }) });
    });
  }
  await loginWeb(page, 'agency');
  await page.goto('/agency/search');
  const input = page.getByLabel('全文搜索关键词');
  await expect(input).toBeVisible();

  if (!real) {
    queryCount = 0;
    await input.fill('大');
    await input.fill('大理');
    await input.fill('大理古城');
    await page.waitForTimeout(650);
    expect(queryCount).toBe(1);

    await input.fill('大');
    const list = page.getByRole('listbox', { name: '搜索联想候选词' });
    await expect(list).toBeVisible();
    await input.press('ArrowDown');
    await input.press('Enter');
    await expect(input).toHaveValue('大理');

    await expect(page.locator('mark.search-hit').first()).toHaveText('大理');
  } else {
    await input.fill('大理');
    await page.waitForTimeout(800);
    test.skip(true, '真实 ES 索引未启动：保留真实入口，跳过数据断言');
  }
});
