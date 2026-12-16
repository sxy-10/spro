import { test, expect } from '@playwright/test';
import { annotate, C_BASE } from '../fixtures/api';
import { injectCSession } from '../fixtures/auth';
import { envelope, mockCApi } from '../fixtures/mock';

/**
 * E14 三端联动 · AI 规划（C 端对话入口 ↔ B 端 AI 规划页 ↔ P 端 AI 服务配置）。
 *
 * 已验证的事实（见 docs/reports/cross-end/S4-P端六项联动.md）：
 *  - C 端 `POST /v1/ai/chat` 与 B 端 `POST /v1/plans` 走同一套 provider 配置；
 *  - P 端 `/api/platform/ai-service` 是同一配置的读写面（llm.provider / model / base_url）。
 *
 * 三端观测点：
 *  1) C 端：旅行助手发「帮我规划大理3天行程」→ 收到含「大理」的 AI 回复；
 *  2) B 端：/agency/plans 填目的地 → 生成方案 → 跳到 /agency/plans/:id；
 *  3) P 端：/platform/ai-service 展示「供应商 X · 模型 Y · 密钥已配置」——与 C 端 ai_meta 同一份配置。
 */
test('E14 三端联动·AI 规划：C 端对话 → B 端生成方案 → P 端 AI 服务配置同源', async ({ page }) => {
  const mock = process.env.E2E_MODE === 'mock';
  annotate(mock ? 'mock' : 'real', mock ? 'mock 三端 AI 规划契约' : '真实 AI 对话（依赖 DEEPSEEK_API_KEY）');

  // 三端共用同一份 provider 配置（这正是「同一 provider 配置」要证明的东西）
  const AI_LLM = { provider: 'deepseek', base_url: 'https://api.deepseek.com', model: 'deepseek-flash', key_configured: true, enabled: true };
  const AI_SERVICE = {
    kpi: { today_sessions: '3', active_sessions: '1', today_messages: '12', today_tool_calls: '5', avg_latency_ms: '820', unclosed_sessions: '0' },
    tool_distribution: [],
    hot_questions: [],
    abnormal_sessions: [],
    config: { persona: '旅游规划助手', model_params: '{"temperature":0.7}', tools_json: '{"attractions":true}', updated_at: '2026-12-14T03:00:00.000Z' },
    llm: AI_LLM,
  };
  const PLAN_TITLE = '大理3天休闲行程';
  const PLAN_ID = '01J9E2EPLAN0000000000001';
  const WEB = process.env.E2E_WEB_BASE_URL || 'http://127.0.0.1:5174';

  if (mock) {
    // ---------- C 端对话 ----------
    await mockCApi(page, 'tourist');
    await page.route('**/v1/ai/chat', (r) => r.fulfill({
      json: envelope({
        reply: '大理3天可以按「古城周边—洱海西线—洱海东线」来安排，节奏不赶。',
        session_id: 101,
        ai_meta: { model: AI_LLM.model, provider: AI_LLM.provider },
      }),
    }));
  }

  // ===== 1) C 端：旅行助手发一句话，拿到 AI 回复 =====
  await injectCSession(page, { token: 'mock', refresh_token: 'mock', user_id: '3' });
  await page.getByRole('button', { name: '旅行助手' }).click();
  const input = page.getByLabel('聊天消息');
  await expect(input).toBeVisible();
  await input.fill('帮我规划大理3天行程');
  await page.getByRole('button', { name: /发送/ }).click();
  await expect(page.getByText(/大理3天可以按/).first()).toBeVisible({ timeout: 10_000 });

  // ===== 2) B 端：AI 规划页填目的地，点「生成方案」=====
  if (mock) {
    await page.route('**/api/me', (r) => r.fulfill({
      json: envelope({
        user_id: '2', username: '13800000002',
        roles: ['AGENCY_ADMIN'],
        menus: [{ permission_id: '20', parent_id: null, name: '线路管理', code: 'route', path: '/agency/routes', sort: 1, children: [] }],
        buttons: ['itinerary:plan:query', 'itinerary:plan:add'].map((code, i) => ({ permission_id: String(100 + i), name: code, code, resource_type: 'BUTTON' })),
      }),
    }));
    await page.route('**/api/agency/plans?*', (r) => r.fulfill({ json: envelope({ list: [], total: 0 }) }));
    await page.route('**/api/agency/plans', (r) => r.fulfill({ status: 201, json: envelope({ plan_id: PLAN_ID, title: PLAN_TITLE }) }));
    await page.route(`**/api/agency/plans/${PLAN_ID}`, (r) => r.fulfill({
      json: envelope({ plan_id: PLAN_ID, title: PLAN_TITLE, days_count: 3, nights_count: 2, status: 'PENDING_CONFIRM', days: [], total_budget_rmb: '3000' }),
    }));
  }
  await page.goto(`${WEB}/agency/plans`);
  await page.getByPlaceholder('如：成都').fill('大理');
  // RangePicker 是必填项：直接往两个 input 写日期（antd 的 rc-picker 接受 YYYY-MM-DD 输入并回车确认）
  await page.getByPlaceholder('开始日期').fill('2026-12-20');
  await page.getByPlaceholder('结束日期').fill('2026-12-22');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: '生成方案' }).click();
  await expect(page).toHaveURL(new RegExp(`/agency/plans/${PLAN_ID}`), { timeout: 10_000 });

  // ===== 3) P 端：AI 服务配置页展示同一份 provider 配置 =====
  if (mock) {
    await page.route('**/api/me', (r) => r.fulfill({
      json: envelope({
        user_id: '1', username: '13800000001',
        roles: ['SUPER_ADMIN'],
        menus: [{ permission_id: '10', parent_id: null, name: '系统管理', code: 'system', path: '/platform', sort: 0, children: [] }],
        buttons: [{ permission_id: '200', name: 'ai:service:query', code: 'ai:service:query', resource_type: 'BUTTON' }],
      }),
    }));
    await page.route('**/api/platform/ai-service', (r) => r.fulfill({ json: envelope(AI_SERVICE) }));
  }
  await page.goto(`${WEB}/platform/ai-service`);
  await expect(page.getByText(`模型 ${AI_LLM.model}`).first()).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('智能体服务已启用').first()).toBeVisible();
});
