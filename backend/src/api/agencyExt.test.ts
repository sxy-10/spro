/**
 * S3 / 组员3 · 导游/团队集成测试（真库 + 真接口，included by explicit run）
 *
 * 覆盖分工 §3 S3 第 5 项：
 *   1. 导游增删改查 + 启停（guide:guide:query/add/update/delete）
 *   2. 创建团队自动收编已支付订单成员（team:team:add）
 *   3. 指派导游 / 状态单向流转（team:team:update）
 *   4. 权限拒绝：无 guide:guide:* 的账号直接调接口 → 403
 *
 * 运行前提：Node 服务在 :3001、MySQL 已 migrate + seed，三个测试账号密码 88888888。
 * 用法：cd backend && npx tsx --test --test-force-exit src/api/agencyExt.test.ts
 * 说明：本文件不在 `npm test` 里（那套是纯函数单测，不允许依赖外部服务）。
 *      缺 Redis/Kafka 不算本域阻塞；只有 MySQL 是硬前提。
 */
import 'dotenv/config';
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';

const BASE = process.env.TEST_API_BASE ?? 'http://127.0.0.1:3001/v1';
const PASS = process.env.TEST_PASSWORD ?? '88888888';
const ACCOUNTS = {
  // B 端旅行社管理员（有 guide:guide:* / team:team:*）
  admin: process.env.TEST_ADMIN ?? '13900001235',
  // 无导游权限的账号：游客（只有 C 端权限码）
  tourist: process.env.TEST_TOURIST ?? '13900001234',
};

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

async function login(mobile: string): Promise<string> {
  const res = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ mobile, password: PASS }),
  });
  const payload = await res.json() as { code: number; message: string; data?: { token: string } };
  assert.equal(payload.code, 0, `登录失败 ${mobile}: ${payload.code} ${payload.message}`);
  return payload.data!.token;
}

async function call(token: string, method: string, path: string, body?: unknown) {
  const bodyText = body === undefined ? undefined : JSON.stringify(body);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
  if (bodyText !== undefined) {
    const timestamp = new Date().toISOString();
    const nonce = randomUUID();
    headers['Idempotency-Key'] = randomUUID();
    headers['X-Timestamp'] = timestamp;
    headers['X-Nonce'] = nonce;
    headers['X-Signature'] = createHmac('sha256', token)
      .update(`${method}\n/v1${path}\n${timestamp}\n${nonce}\n${sha256(bodyText)}`)
      .digest('hex');
  }
  const res = await fetch(`${BASE}${path}`, { method, headers, body: bodyText });
  const payload = await res.json().catch(() => ({ code: -1, message: 'non-json' })) as {
    code: number; message: string; data?: unknown;
  };
  return { status: res.status, ...payload };
}

let adminToken = '';
let touristToken = '';
const createdGuideIds: string[] = [];

before(async () => {
  adminToken = await login(ACCOUNTS.admin);
  touristToken = await login(ACCOUNTS.tourist);
});

test('导游：新增 → 列表可见 → 编辑 → 停用 → 启用，手机号脱敏', async () => {
  const suffix = Date.now().toString().slice(-6);
  const created = await call(adminToken, 'POST', '/v1/admin/guides', {
    name: `测试导游${suffix}`,
    gender: '男',
    phone: '13800001111',
    license_no: `TEST-GUIDE-${suffix}`,
    specialty: '英语',
  });
  assert.equal(created.status, 201, `新增导游失败：${JSON.stringify(created)}`);
  const guide = created.data as { id: string; masked_phone: string; status: string };
  createdGuideIds.push(guide.id);
  assert.equal(guide.status, 'ACTIVE');
  // 手机号必须脱敏，不能原样返回
  assert.ok(guide.masked_phone.includes('*'), `手机号未脱敏：${guide.masked_phone}`);

  const list = await call(adminToken, 'GET', `/v1/admin/guides?keyword=TEST-GUIDE-${suffix}`);
  assert.equal(list.status, 200);
  const page = list.data as { list: Array<{ id: string }>; total: number };
  assert.ok(page.list.some((g) => g.id === guide.id), '新增的导游应出现在列表里');

  const updated = await call(adminToken, 'PUT', `/v1/admin/guides/${guide.id}`, { specialty: '日语' });
  assert.equal(updated.status, 200);
  assert.equal((updated.data as { specialty: string }).specialty, '日语');

  const disabled = await call(adminToken, 'PATCH', `/v1/admin/guides/${guide.id}`, { status: 'DISABLED' });
  assert.equal(disabled.status, 200);
  assert.equal((disabled.data as { status: string }).status, 'DISABLED');

  const enabled = await call(adminToken, 'PATCH', `/v1/admin/guides/${guide.id}`, { status: 'ACTIVE' });
  assert.equal(enabled.status, 200);
  assert.equal((enabled.data as { status: string }).status, 'ACTIVE');
});

test('团队：创建自动收编已支付订单 → 成员可读 → 指派导游 → 状态单向前移', async () => {
  // 用线路 1 + 一个已有已支付订单的出行日期；收编数可能为 0（取决于种子），但要能读列表。
  const date = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  const created = await call(adminToken, 'POST', '/v1/admin/teams', {
    route_id: '1',
    travel_date: date,
    max_members: 20,
    remark: 'S3 集成测试',
  });
  assert.equal(created.status, 201, `创建团队失败：${JSON.stringify(created)}`);
  const team = created.data as { team_no: string; status: string; member_count: number };
  assert.equal(team.status, 'RECRUITING');

  const members = await call(adminToken, 'GET', `/v1/admin/teams/${team.team_no}/members`);
  assert.equal(members.status, 200, '成员抽屉必须能打开');
  const memberPage = members.data as { list: unknown[] };
  assert.ok(Array.isArray(memberPage.list), '成员列表必须是数组');

  if (createdGuideIds.length) {
    const assigned = await call(adminToken, 'PUT', `/v1/admin/teams/${team.team_no}`, {
      guide_id: createdGuideIds[0],
    });
    assert.equal(assigned.status, 200, `指派导游失败：${JSON.stringify(assigned)}`);
  }

  // 状态只能单向：RECRUITING → FULL → DEPARTED → FINISHED
  for (const status of ['FULL', 'DEPARTED', 'FINISHED']) {
    const moved = await call(adminToken, 'PUT', `/v1/admin/teams/${team.team_no}`, { status });
    assert.equal(moved.status, 200, `状态流转到 ${status} 失败：${JSON.stringify(moved)}`);
  }
  // 终态不能再改（回退必须 409）
  const back = await call(adminToken, 'PUT', `/v1/admin/teams/${team.team_no}`, { status: 'RECRUITING' });
  assert.equal(back.status, 409, '已结束团队不允许回退到待出发');
});

test('权限拒绝：无 guide:guide:* 的账号调导游接口 → 403', async () => {
  const res = await call(touristToken, 'GET', '/v1/admin/guides');
  assert.equal(res.status, 403, `越权应被拒绝，实际 ${res.status}：${JSON.stringify(res)}`);
});

test('权限拒绝：无 team:team:* 的账号创建团队 → 403', async () => {
  const res = await call(touristToken, 'POST', '/v1/admin/teams', {
    route_id: '1',
    travel_date: new Date(Date.now() + 8 * 86400000).toISOString().slice(0, 10),
  });
  assert.equal(res.status, 403, `越权应被拒绝，实际 ${res.status}：${JSON.stringify(res)}`);
});
