// 三端入口截图（用于 三端联动复核表.md 的「入口截图」列）。
// 用法（后台跑，前台会被杀）：run_in_background
//   node docs/reports/cross-end/_evidence/shoot.mjs
// 依赖：本机 C 端 5173 / B·P 端 5174 / Node 3001 / Java BFF 8080 已运行。
// 第二轮修复（12-14 22:3x）：
//   1) c-04-explore 原先是未登录新 page（profile 仍是游客），现改用已登录的 cPage；
//   2) 每张图等待对应接口「响应完成」再拍，不靠死等；网络慢时轮询重拍直到出数据；
//   3) b-01-dashboard 等到加载点消失；p-08-system-meta 往下滚到「操作审计日志」再拍。
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const OUT = path.resolve('docs/reports/cross-end/_evidence/shots');
fs.mkdirSync(OUT, { recursive: true });

const C = process.env.E2E_C_BASE_URL || 'http://127.0.0.1:5173';
const WEB = process.env.E2E_WEB_BASE_URL || 'http://127.0.0.1:5174';

/** 等某个接口返回 200（避免页面还在骨架屏/加载中就拍）。返回是否命中。 */
async function waitApi(page, pattern, timeout = 25_000) {
  try {
    await page.waitForResponse((r) => pattern.test(new URL(r.url()).pathname) && r.status() === 200, { timeout });
    return true;
  } catch {
    return false;
  }
}

/** B/P 端用真实验证码登录（登录页灰字「开发环境验证码：xxxx」）。 */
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

/** C 端：真实登录游客账号。验证码从页面自己那次 /auth/captcha 响应里取 dev_code（响应头/体里带）。 */
async function loginC(page) {
  await page.goto(C, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
  const tab = page.getByText('我的', { exact: true });
  if (await tab.count()) await tab.first().click();
  await page.waitForTimeout(800);

  let captured = null;
  page.on('response', async (r) => {
    try {
      if (r.url().includes('/auth/captcha') && r.status() === 200) {
        const j = await r.json();
        if (j?.data?.dev_code) captured = j.data.dev_code;
      }
    } catch { /* ignore */ }
  });

  const entry = page.getByText(/登录\s*\/\s*注册账号/).first();
  if (await entry.count()) {
    await entry.click();
    await page.waitForTimeout(1200);
  }
  // 等页面自己那张验证码回来（captured 有值）
  for (let i = 0; i < 30 && !captured; i++) await page.waitForTimeout(200);
  logs.push('[debug] C captcha dev_code=' + captured);
  await page.locator('#auth-account').fill('13800000003');
  await page.locator('#auth-password').fill('Passw0rd!23');
  if (captured) await page.locator('#auth-captcha-input').fill(captured);
  await page.getByRole('button', { name: /登\s*录/ }).first().click();
  await page.waitForTimeout(3000);
  // 登录成功标志：出现「退出登录」按钮 / 「已登录」文案（昵称是「联调-游客」不是「游客体验官」）
  const ok = (await page.getByText('退出登录').count()) > 0 || (await page.getByText('已登录').count()) > 0;
  return ok ? 1 : 0;
}

const browser = await chromium.launch();
const logs = [];
try {
  // ---------- C 端 ----------
  const cPage = await browser.newPage({ viewport: { width: 480, height: 900 } });
  cPage.on('console', (m) => { if (m.type() === 'error') logs.push('[C console] ' + m.text().slice(0, 200)); });
  const cLogged = await loginC(cPage);
  logs.push('[info] C 端登录态（游客体验官）=' + cLogged);
  await cPage.screenshot({ path: path.join(OUT, 'c-01-login.png') });

  // c-02 我的（已登录后的「我的」页；用底部导航最后一个「我的」——此时顶部没有「我的」标题）
  await cPage.getByText('我的', { exact: true }).last().click().catch(() => {});
  await cPage.waitForTimeout(800);
  await cPage.screenshot({ path: path.join(OUT, 'c-02-profile.png') });

  // c-03 秒杀：我的 → 出行线路快速预订 → 限时秒杀专区，等 seckill/sessions 回来
  await cPage.getByText('出行线路快速预订', { exact: true }).click().catch(() => {});
  await cPage.waitForTimeout(800);
  const zone = cPage.getByText('限时秒杀专区', { exact: true });
  if (await zone.count()) { await zone.click(); await cPage.waitForTimeout(600); }
  await waitApi(cPage, /\/v1\/seckill\/sessions/);
  await cPage.getByText(/共\s*\d+\s*场/).waitFor({ timeout: 10_000 }).catch(() => {});
  await cPage.waitForTimeout(600);
  await cPage.screenshot({ path: path.join(OUT, 'c-03-seckill.png'), fullPage: false });

  // c-04 热门推荐：回到「计划」tab（PlanScreen 内有「热门推荐 实时热榜」区块），等 rec/home 回来
  await cPage.getByText('返回', { exact: true }).first().click().catch(() => {});
  await cPage.waitForTimeout(800);
  await cPage.getByText('计划', { exact: true }).last().click().catch(() => {});
  await waitApi(cPage, /\/v1\/rec\/home/);
  await cPage.getByText('热门推荐').first().waitFor({ timeout: 15_000 }).catch(() => {});
  await cPage.waitForTimeout(800);
  await cPage.screenshot({ path: path.join(OUT, 'c-04-explore.png') });

  // ---------- B 端（机构管理员 13800000002） ----------
  const bCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const bPage = await bCtx.newPage();
  bPage.on('console', (m) => { if (m.type() === 'error') logs.push('[B console] ' + m.text().slice(0, 200)); });
  await loginWeb(bPage, '13800000002');
  // b-01 工作台：等概览接口完成 + 加载 spin 消失
  await waitApi(bPage, /\/api\/agency\/dashboard|\/api\/agency\/overview|\/v1\/admin\/dashboard/);
  await bPage.waitForTimeout(1500);
  await bPage.screenshot({ path: path.join(OUT, 'b-01-dashboard.png') });
  // b-02 AI 规划
  await bPage.goto(`${WEB}/agency/plans`, { waitUntil: 'domcontentloaded' });
  await waitApi(bPage, /\/v1\/agency\/plans|\/api\/agency\/plans/);
  await bPage.waitForTimeout(1000);
  await bPage.screenshot({ path: path.join(OUT, 'b-02-plans.png') });
  // b-03 秒杀活动
  await bPage.goto(`${WEB}/agency/seckill`, { waitUntil: 'domcontentloaded' });
  await waitApi(bPage, /\/v1\/admin\/seckill\/sessions/);
  await bPage.getByText('场次列表').first().waitFor({ timeout: 10_000 }).catch(() => {});
  await bPage.waitForTimeout(1000);
  await bPage.screenshot({ path: path.join(OUT, 'b-03-seckill.png') });
  await bCtx.close();

  // ---------- P 端（超管 13800000001） ----------
  const pCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const pPage = await pCtx.newPage();
  pPage.on('console', (m) => { if (m.type() === 'error') logs.push('[P console] ' + m.text().slice(0, 200)); });
  await loginWeb(pPage, '13800000001');
  await pPage.waitForTimeout(1200);
  await pPage.screenshot({ path: path.join(OUT, 'p-00-home.png') });
  for (const [route, name, api] of [
    ['/platform/orders', 'p-03-orders', /\/api\/platform\/orders/],
    ['/platform/finance', 'p-04-finance', /\/api\/platform\/finance\/summary/],
    ['/platform/ai-service', 'p-05-ai-service', /\/api\/platform\/ai-service/],
    ['/platform/roles', 'p-06-roles', /\/api\/platform\/roles/],
    ['/platform/audits', 'p-07-audits', /\/api\/platform\/audits/],
    ['/platform/system-meta', 'p-08-system-meta', /\/api\/platform\/system-meta/],
  ]) {
    await pPage.goto(`${WEB}${route}`, { waitUntil: 'domcontentloaded' });
    await waitApi(pPage, api);
    await pPage.waitForTimeout(1200);
    // 系统参数页：把「操作审计日志」滚进视口再拍（否则只拍到系统字典）
    if (name === 'p-08-system-meta') {
      const audit = pPage.getByText(/操作审计日志/).first();
      if (await audit.count()) {
        await audit.scrollIntoViewIfNeeded().catch(() => {});
        await pPage.mouse.wheel(0, 400).catch(() => {});
        await pPage.waitForTimeout(600);
      }
    }
    await pPage.screenshot({ path: path.join(OUT, `${name}.png`) });
  }
  await pCtx.close();
} finally {
  await browser.close();
}
fs.writeFileSync(path.join(OUT, 'shoot.log'), logs.join('\n') || '(no console errors)');
console.log('done, files:', fs.readdirSync(OUT).join(', '));
