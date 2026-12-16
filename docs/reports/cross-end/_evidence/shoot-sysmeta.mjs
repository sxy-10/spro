// 只重拍 P 端「系统参数」页，并把「操作审计日志」卡片滚进视口。
// 用法：node docs/reports/cross-end/_evidence/shoot-sysmeta.mjs（后台跑）
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const OUT = path.resolve('docs/reports/cross-end/_evidence/shots');
const WEB = process.env.E2E_WEB_BASE_URL || 'http://127.0.0.1:5174';

async function loginWeb(page, account) {
  await page.goto(`${WEB}/login`, { waitUntil: 'domcontentloaded' });
  await page.getByPlaceholder('手机号或用户名').fill(account);
  await page.getByPlaceholder('密码', { exact: true }).fill('Passw0rd!23');
  const hint = page.getByText(/开发环境验证码：/);
  await hint.waitFor({ timeout: 15_000 });
  const text = await hint.innerText();
  const code = text.match(/([A-Za-z0-9]{4})/)?.[1];
  if (!code) throw new Error('captcha code not found: ' + text);
  await page.getByPlaceholder('不区分大小写').fill(code);
  await page.getByRole('button', { name: /^登\s*录$/ }).click();
  await page.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 30_000 });
}

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await loginWeb(page, '13800000001');
  await page.goto(`${WEB}/platform/system-meta`, { waitUntil: 'domcontentloaded' });
  await page.waitForResponse((r) => /\/api\/platform\/system-meta/.test(new URL(r.url()).pathname) && r.status() === 200, { timeout: 25_000 }).catch(() => {});
  await page.waitForTimeout(1200);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(OUT, 'p-08-system-meta.png') });
  const txt = await page.locator('body').innerText();
  console.log('has audit card text:', txt.includes('操作审计日志'), '| audit rows sample:', txt.includes('ROUTE') || txt.includes('RBAC'));
  await ctx.close();
} finally {
  await browser.close();
}
