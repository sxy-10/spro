import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { C_BASE, NODE_BASE, json } from './api';

export const ACCOUNTS = {
  super: { account: '13800000001', password: 'Passw0rd!23', userId: '1' },
  agency: { account: '13800000002', password: 'Passw0rd!23', userId: '2' },
  tourist: { account: '13800000003', password: 'Passw0rd!23', userId: '3' },
} as const;
export type Role = keyof typeof ACCOUNTS;

/** B/P 管理端 UI 登录：验证码答案从页面「开发环境验证码：xxxx」灰字读取。 */
export async function loginWeb(page: Page, role: Role) {
  const acc = ACCOUNTS[role];
  await page.goto('/login');
  await page.getByPlaceholder('手机号或用户名').fill(acc.account);
  await page.getByPlaceholder('密码', { exact: true }).fill(acc.password);
  const hint = page.getByText(/开发环境验证码：/);
  await expect(hint).toBeVisible();
  const text = await hint.innerText();
  const code = text.match(/([A-Za-z0-9]{4})/)?.[1];
  expect(code, '应从登录页 dev_code 提示提取 4 位验证码').toBeTruthy();
  await page.getByPlaceholder('不区分大小写').fill(code!);
  await page.getByRole('button', { name: /^登\s*录$/ }).click();
  await page.waitForURL((url) => !url.pathname.includes('/login'), { timeout: 15_000 });
}

/** C 端 API 登录：图形验证码一次性，答案直接取响应 dev_code。 */
export async function loginC(request: APIRequestContext, role: Role) {
  const acc = ACCOUNTS[role];
  const captcha = await json<{ captcha_id: string; dev_code: string }>(
    request, 'GET', `${NODE_BASE}/v1/auth/captcha`,
  );
  expect(captcha.status).toBe(200);
  expect(captcha.body.dev_code).toBeTruthy();
  const login = await json<{ token: string; refresh_token?: string; user_id: string }>(
    request, 'POST', `${NODE_BASE}/v1/auth/login/account`,
    {
      account: acc.account,
      password: acc.password,
      captcha_code: captcha.body.dev_code,
      captchaId: captcha.body.captcha_id,
    },
  );
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  expect(login.body.token).toBeTruthy();
  return login.body;
}

/**
 * C 端 access token 只在内存，刷新恢复依赖 sessionStorage['travel-agent.auth']。
 * run.ps1 会以 VITE_AUTH_PERSIST=1 启动 C 端；这里注入 refreshToken + userId。
 */
export async function injectCSession(page: Page, tokens: { token: string; refresh_token?: string; user_id: string }) {
  await page.addInitScript(
    ({ key, value }) => sessionStorage.setItem(key, value),
    {
      key: 'travel-agent.auth',
      value: JSON.stringify({ refreshToken: tokens.refresh_token ?? '', userId: tokens.user_id }),
    },
  );
  await page.goto(C_BASE);
  await expect(page.locator('body')).toBeVisible();
}
