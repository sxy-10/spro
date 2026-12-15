import { test, expect } from '@playwright/test';
import { annotate, C_BASE } from '../fixtures/api';
import { injectCSession } from '../fixtures/auth';
import { envelope, mockCApi } from '../fixtures/mock';

test('E12 200 条埋点→画像推荐 source=profile，并保留热门榜排名', async ({ page }) => {
  const mock = process.env.E2E_MODE === 'mock';
  annotate(mock ? 'mock' : 'skip', mock ? 'mock 200 条埋点接收与画像/热门推荐契约' : '真实画像需要 Kafka + Flink + Redis 全链路');

  if (!mock) {
    test.skip(true, '当前环境未启 Kafka/Flink/Redis，无法在单条 E2E 内等待 10 分钟画像窗口');
  }

  let accepted = 0;
  const batches: number[] = [];
  await mockCApi(page, 'tourist');
  await page.route('**/v1/events', async (r) => {
    const events = r.request().postDataJSON() as unknown[];
    batches.push(events.length);
    accepted += events.length;
    return r.fulfill({ status: 202, json: envelope({ accepted: events.length }) });
  });
  await page.route('**/v1/rec/home', (r) => r.fulfill({
    json: envelope(accepted >= 200
      ? { source: 'profile', count: 1, items: [{ itemId: '7', title: '大理古城一日游', coverUrl: null, score: 820, reason: '根据你的浏览与收藏' }] }
      : { source: 'hot', count: 2, items: [
          { itemId: '7', title: '大理古城一日游', coverUrl: null, score: 99, reason: '热门推荐', rank: 1 },
          { itemId: '8', title: '丽江古城慢游', coverUrl: null, score: 88, reason: '热门推荐', rank: 2 },
        ] }),
  }));

  await injectCSession(page, { token: 'mock', refresh_token: 'mock', user_id: '3' });
  await expect(page.getByText('实时热门榜', { exact: true })).toBeVisible();
  await expect(page.getByLabel('热门第 1 名')).toBeVisible();
  await expect(page.getByLabel('热门第 2 名')).toBeVisible();

  const result = await page.evaluate(async () => {
    const statuses: number[] = [];
    for (let offset = 0; offset < 200; offset += 50) {
      const events = Array.from({ length: 50 }, (_, index) => ({
        userId: '3', itemType: 'PRODUCT', itemId: String(offset + index + 1), eventType: 'click',
        ts: new Date().toISOString(), sessionId: 'e2e-rec-session', extra: { source: 'e2e' },
      }));
      const response = await fetch('/v1/events', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer mock' }, body: JSON.stringify(events),
      });
      statuses.push(response.status);
    }
    return statuses;
  });
  expect(result).toEqual([202, 202, 202, 202]);
  expect(batches).toEqual([50, 50, 50, 50]);
  expect(accepted).toBe(200);

  await page.reload();
  await expect(page.getByText('根据你的浏览与收藏', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('大理古城一日游', { exact: true })).toBeVisible();
  await expect(page.getByLabel('热门第 1 名')).toHaveCount(0);
});
