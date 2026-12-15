import { test, expect } from '@playwright/test';
import { annotate, serviceUp, WEB_BASE } from '../fixtures/api';
import { loginWeb } from '../fixtures/auth';
import { envelope, mockBLogin } from '../fixtures/mock';

test('E10 导游新增→团队创建并收编成员→指派导游', async ({ page }) => {
  // 该用例包含 B 端登录 + 两次页面跳转 + 三个弹窗，45s 默认值在本机偏紧。
  test.setTimeout(90_000);
  const real = process.env.E2E_MODE !== 'mock' && await serviceUp(`${WEB_BASE}/login`);
  annotate(real ? 'skip' : 'mock', real ? '真实写操作需要可重复种子与归属人确认' : 'mock 导游/团队/成员/指派完整契约');

  if (real) {
    test.skip(true, '真实新增导游与建团会写库；当前不作为可重复 E2E，保留入口供联调');
  }

  let guides: any[] = [];
  let teams: any[] = [];
  const members = [{ id: 'm1', order_no: 'E2E-PAID-001', member_name: '联调游客', member_phone: '138****0003', people_count: 1 }];
  await mockBLogin(page, 'agency');
  await page.route('**/api/agency/guides?*', (r) => {
    const status = new URL(r.request().url()).searchParams.get('status');
    return r.fulfill({ json: envelope({ list: status === 'ACTIVE' ? guides.filter((g) => g.status === 'ACTIVE') : guides, total: guides.length }) });
  });
  await page.route('**/api/agency/guides', (r) => {
    const body = r.request().postDataJSON();
    const guide = { id: 'g-e2e', name: body.name, gender: body.gender, masked_phone: `${body.phone.slice(0, 3)}****${body.phone.slice(-4)}`, license_no: body.license_no, specialty: body.specialty, status: 'ACTIVE', team_count: 0 };
    guides = [guide];
    return r.fulfill({ json: envelope(guide) });
  });
  await page.route('**/api/agency/routes?*', (r) => r.fulfill({ json: envelope({ list: [{ id: '7', product_no: 'E2E-R-007', title: '大理古城一日游', status: 'ON_SALE' }], total: 1 }) }));
  await page.route('**/api/agency/teams?*', (r) => r.fulfill({ json: envelope({ list: teams, total: teams.length }) }));
  await page.route('**/api/agency/teams', (r) => {
    const body = r.request().postDataJSON();
    const team = { id: 't-e2e', team_no: 'E2E-TEAM-001', route_id: body.route_id, route_title: '大理古城一日游', travel_date: body.travel_date, max_members: body.max_members, member_count: 1, status: 'RECRUITING', guide_id: null, guide_name: null };
    teams = [team];
    return r.fulfill({ json: envelope(team) });
  });
  await page.route('**/api/agency/teams/E2E-TEAM-001/members', (r) => r.fulfill({ json: envelope({ list: members, total: members.length }) }));
  await page.route('**/api/agency/teams/E2E-TEAM-001', (r) => {
    const body = r.request().postDataJSON();
    teams = teams.map((team) => ({ ...team, ...body, guide_name: body.guide_id === 'g-e2e' ? 'E2E导游' : team.guide_name }));
    return r.fulfill({ json: envelope(teams[0]) });
  });

  await loginWeb(page, 'agency');
  await page.goto('/agency/guides');
  await page.getByText('＋ 新增导游', { exact: true }).click();
  const guideModal = page.getByRole('dialog', { name: '新增导游' });
  await guideModal.getByPlaceholder('导游姓名').fill('E2E导游');
  await guideModal.getByPlaceholder('11 位手机号').fill('13800009999');
  await guideModal.getByPlaceholder('导游证号').fill('E2E-GUIDE-001');
  await guideModal.getByPlaceholder('如：英语 / 日语 / 亲子').fill('英语');
  // antd 会在两个汉字按钮的可访问名称中自动插入空格：实际为「保 存」。
  await guideModal.getByRole('button', { name: /^保\s*存$/ }).click();
  await expect(page.getByText('导游已新增', { exact: true })).toBeVisible();
  await expect(page.locator('.ant-table-tbody tr').filter({ hasText: 'E2E导游' })).toBeVisible();

  await page.goto('/agency/teams');
  await page.getByText('＋ 创建团队', { exact: true }).click();
  const teamModal = page.getByRole('dialog', { name: '创建团队' });
  // antd Select 的 placeholder 不是 input 的 placeholder，实际应点 combobox。
  // 下拉有进入动画，直接 click option 偶尔会被判定为 unstable；改为搜索过滤后按 Enter，
  // 仍然由 rc-select 的真实键盘选择流程写入 Form 的 route_id。
  const routeSelect = teamModal.getByRole('combobox', { name: '* 线路' });
  await routeSelect.click();
  await routeSelect.fill('E2E-R-007');
  // rc-select 会额外渲染一份仅供无障碍读取的隐藏 option；getByRole 命中的是它，
  // 因此必须定位可见下拉里的真实 .ant-select-item-option。
  const routeOption = page.locator(
    '.ant-select-dropdown:visible .ant-select-item-option',
    { hasText: 'E2E-R-007 · 大理古城一日游' },
  ).first();
  await expect(routeOption).toBeVisible();
  await routeOption.click();
  await expect(teamModal.locator('.ant-select-selection-item').first()).toContainText('E2E-R-007');
  await teamModal.getByPlaceholder('YYYY-MM-DD').fill('2026-12-20');
  await teamModal.getByRole('button', { name: /^创\s*建$/ }).click();
  await expect(page.getByText('团队已创建，已支付订单成员自动收编', { exact: true })).toBeVisible();

  const teamRow = page.locator('.ant-table-tbody tr').filter({ hasText: 'E2E-TEAM-001' });
  await teamRow.getByText('成员', { exact: true }).click();
  await expect(page.getByText('团队成员 · E2E-TEAM-001', { exact: true })).toBeVisible();
  await expect(page.getByText('E2E-PAID-001', { exact: true })).toBeVisible();
  await expect(page.getByText('联调游客', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');

  await teamRow.getByText('调整', { exact: true }).click();
  const assignModal = page.getByRole('dialog', { name: /调整团队 E2E-TEAM-001/ });
  const guideSelect = assignModal.getByRole('combobox', { name: '指派导游' });
  await guideSelect.click();
  await guideSelect.fill('E2E导游');
  const guideOption = page.locator(
    '.ant-select-dropdown:visible .ant-select-item-option',
    { hasText: 'E2E导游 · 英语' },
  ).first();
  await expect(guideOption).toBeVisible();
  await guideOption.click();
  await expect(assignModal.locator('.ant-select-selection-item').first()).toContainText('E2E导游');
  await assignModal.getByRole('button', { name: /^保\s*存$/ }).click();
  await expect(page.getByText('团队已更新', { exact: true })).toBeVisible();
  await expect(teamRow.getByText('E2E导游', { exact: true })).toBeVisible();
});
