/**
 * S6 判据 5 回归：秒杀语义未变（POST /v1/seckill/:routeId → GET /v1/seckill/result/:reqId）
 *
 * 前置：
 *   - 后端在跑（默认 3001）、Kafka 与 Redis 可用
 *   - 已执行 database/09_fix_seckill_permission.sql（补 order:seckill 权限码）
 *   - route_stock 里有可秒杀场次（routeId=1, date=2026-12-01, 还剩 2 个名额）
 *
 * 写入请求必须带三件套：Idempotency-Key + X-Timestamp/X-Nonce/X-Signature
 *   签名 = HMAC-SHA256(key=access token, msg=`METHOD\noriginalUrl\ntimestamp\nnonce\nsha256(JSON.stringify(body))`)
 *   （见 backend/src/api/core.ts 的 write()）
 *
 * 用法：node scripts/verify-seckill.mjs [--mobile=...] [--password=...] [--route=1] [--date=2026-12-01] [--people=1]
 * 退出码：0 通过 / 2 未通过
 */
import { createHash, createHmac } from 'node:crypto';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v = 'true'] = a.replace(/^--/, '').split('=');
    return [k, v];
  })
);
const BASE = (args.base ?? 'http://127.0.0.1:3001').replace(/\/+$/, '');
const mobile = args.mobile ?? '13800000002';
const password = args.password ?? 'Admin@2026';
const routeId = args.route ?? '1';
const date = args.date ?? '2026-12-01';
const people = Number(args.people ?? '1');

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

// ---- 1) 登录 ----
const loginRes = await fetch(`${BASE}/v1/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
  body: JSON.stringify({ mobile, password })
});
const loginBody = await loginRes.json();
if (!loginRes.ok || loginBody.code !== 0) {
  console.error(`登录失败: status=${loginRes.status} code=${loginBody.code} message=${loginBody.message}`);
  process.exit(1);
}
const token = loginBody.data.token;
const userId = loginBody.data.user_id;
console.log(`[1] 登录 ${mobile} -> user_id=${userId} expires_in=${loginBody.data.expires_in}`);

// ---- 2) 秒杀下单（带签名）----
const path = `/v1/seckill/${routeId}`;
const bodyText = JSON.stringify({ date, people });
const timestamp = new Date().toISOString();
const nonce = crypto.randomUUID();
const signature = createHmac('sha256', token)
  .update(['POST', path, timestamp, nonce, sha256(bodyText)].join('\n'))
  .digest('hex');
const idemKey = `s6-seckill-${Date.now()}`;

const postRes = await fetch(BASE + path, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    'Idempotency-Key': idemKey,
    'X-Timestamp': timestamp,
    'X-Nonce': nonce,
    'X-Signature': signature
  },
  body: bodyText
});
const postText = await postRes.text();
let postBody = null;
try { postBody = JSON.parse(postText); } catch { /* 非 JSON */ }
console.log(`[2] POST ${path} body=${bodyText}`);
console.log(`    -> HTTP ${postRes.status}  ${postText.slice(0, 260)}`);

const reqId = postBody?.data?.req_id ?? postBody?.data?.reqId ?? postBody?.data?.reqIdStr ?? null;
if (!reqId) {
  console.log('\n  未拿到 req_id，判据 5 未通过（看上面的 403/业务码）');
  process.exit(2);
}

// ---- 3) 轮询结果（前端是 1s x 10 轮）----
let final = null;
for (let i = 0; i < 10; i += 1) {
  const url = `${BASE}/v1/seckill/result/${encodeURIComponent(reqId)}`;
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  const t = await r.text();
  let b = null;
  try { b = JSON.parse(t); } catch { /* ignore */ }
  const status = b?.data?.status ?? b?.data?.state ?? '?';
  console.log(`[3.${i}] GET ${url} -> HTTP ${r.status} status=${status}  ${t.slice(0, 200)}`);
  if (b?.data && ['success', 'sold_out', 'failed'].includes(String(b.data.status))) { final = b.data; break; }
  await new Promise((res) => setTimeout(res, 1000));
}
if (!final) {
  // 再取一次最终态
  const r = await fetch(`${BASE}/v1/seckill/result/${encodeURIComponent(reqId)}`, { headers: { Authorization: `Bearer ${token}` } });
  const b = await r.json().catch(() => null);
  final = b?.data ?? null;
  console.log(`[3.final] -> ${JSON.stringify(final).slice(0, 260)}`);
}

const status = String(final?.status ?? '');
const orderId = final?.order_id ?? final?.orderId ?? null;
// 契约：受理返回 202 + status=queued（前端随后轮询 result）
const accepted = (postRes.status === 200 || postRes.status === 202) &&
  ['queued', 'accepted'].includes(String(postBody?.data?.status ?? ''));

// 幂等重放：同一个 Idempotency-Key 再投一次，必须落到同一个 req_id（不重复扣库存）
const replayRes = await fetch(BASE + path, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    'Idempotency-Key': idemKey,
    'X-Timestamp': new Date().toISOString(),
    'X-Nonce': crypto.randomUUID(),
    'X-Signature': createHmac('sha256', token)
      .update(['POST', path, new Date().toISOString(), crypto.randomUUID(), sha256(bodyText)].join('\n'))
      .digest('hex')
  },
  body: bodyText
});
const replayBody = await replayRes.json().catch(() => null);
const replayReqId = replayBody?.data?.req_id ?? replayBody?.data?.reqId ?? null;
const replayOk = replayReqId === reqId;

const pass = accepted && status === 'success' && !!orderId && replayOk;
console.log('');
console.log(`  POST 受理（202/queued）  : ${accepted ? 'PASS' : 'FAIL (' + postRes.status + ')'}`);
console.log(`  结果态 status=success    : ${status === 'success' ? 'PASS' : 'FAIL (' + status + ')'}`);
console.log(`  拿到 order_id            : ${orderId ? 'PASS (' + orderId + ')' : 'FAIL'}`);
console.log(`  幂等重放同一 req_id      : ${replayOk ? 'PASS' : 'FAIL (' + replayReqId + ' vs ' + reqId + ')'}`);
console.log(`  判据 5（秒杀语义未变）   : ${pass ? 'PASS' : 'FAIL'}`);
process.exit(pass ? 0 : 2);
