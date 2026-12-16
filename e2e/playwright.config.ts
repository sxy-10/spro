import { defineConfig, devices } from '@playwright/test';

/**
 * S6 任务2 · 12 条 E2E 配置。
 * 服务由 e2e/run.ps1（Windows）/ run.sh（CI）启动；这里只负责跑用例与出报告。
 * 默认 B/P 管理端 5174，C 端地址用 E2E_C_BASE_URL（默认 5173）。
 */
export default defineConfig({
  testDir: './specs',
  timeout: 45_000,
  expect: { timeout: 8_000 },
  fullyParallel: false,
  workers: 1,
  retries: 1,
  reporter: [
    ['list'],
    ['html', { outputFolder: process.env.E2E_HTML_DIR || 'playwright-report', open: 'never' }],
    ['json', { outputFile: process.env.E2E_JSON_FILE || 'e2e-results.json' }],
  ],
  // 本机安全钩子会拦截批量清理；可用 E2E_OUTPUT_DIR 指向新目录，保留旧证据。
  outputDir: process.env.E2E_OUTPUT_DIR || 'test-results',
  use: {
    baseURL: process.env.E2E_WEB_BASE_URL || 'http://127.0.0.1:5174',
    viewport: { width: 1440, height: 900 },
    // 本机 WorkBuddy 安全钩子会拦截批量清理临时 trace；可用 E2E_ARTIFACTS=0 关闭。
    trace: process.env.E2E_ARTIFACTS === '0' ? 'off' : 'retain-on-failure',
    screenshot: process.env.E2E_ARTIFACTS === '0' ? 'off' : 'only-on-failure',
    video: process.env.E2E_ARTIFACTS === '0' ? 'off' : 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
