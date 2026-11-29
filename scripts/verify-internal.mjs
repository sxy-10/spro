/**
 * S6 判据 7/8 回归：内部接口鉴权
 *
 * 覆盖：
 *   1) 无签名      -> 期望 401（配置生效后不再是 503「内部接口尚未配置」）
 *   2) 错误签名    -> 期望 401
 *   3) 正确签名 GET 快照 -> 期望 200（若未生成先 POST 触发一次，再 GET）
 *   4) 正确签名 POST /internal/timers/dashboard-preagg -> 期望 200 且带 generated_at
 *
 * 用法（任意目录）：node scripts/verify-internal.mjs [--base=http://127.0.0.1:3001]
 * 退出码：0 全 PASS / 2 有不符
 */
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v = 'true'] = a.replace(/^--/, '').split('=');
    return [k, v];
  })
);
const BASE = (args.base ?? 'http://127.0.0.1:3001').replace(/\/+$/, '');

const envText = (() => {
  try {
    return readFileSync(new URL('../backend/.env', import.meta.url), 'utf8');
  } catch {
    return '';
  }
})();
const secret = (envText.match(/^INTERNAL_API_SECRET=(.+)$/m)?.[1] ?? '').trim();
if (secret.length < 32) {
  console.error('backend/.env 里 INTERNAL_API_SECRET 未配置或不足 32 字符（见 docs/reports/验收自检.md 第 2 节）');
  process.exit(1);
}

function sign(method, path, ts, nonce, body, key) {
  const bodyHash = createHash('sha256').update(JSON.stringify(body ?? {})).digest('hex');
  return createHmac('sha256', key).update([method.toUpperCase(), path, ts, nonce, bodyHash].join('\n')).digest('hex');
}

async function call(method, path, body, key) {
  const ts = Date.now().toString();
  const nonce = globalThis.crypto.randomUUID();
  const headers = { 'Content-Type': 'application/json' };
  if (key) {
    headers['X-Timestamp'] = ts;
    headers['X-Nonce'] = nonce;
    headers['X-Internal-Key'] = sign(method, path, ts, nonce, body ?? {}, key);
  }
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000)
  });
  return { status: res.status, text: (await res.text()).slice(0, 240) };
}

const SNAP = '/internal/dashboard/preagg';
const results = [];

const none = await call('GET', SNAP, null, null);
console.log(`[1] 无签名    GET  ${SNAP} -> ${none.status}  ${none.text}`);
results.push(['无签名被拒(401)', [401, 403].includes(none.status)]);

const bad = await call('GET', SNAP, null, 'x'.repeat(48));
console.log(`[2] 错误签名  GET  ${SNAP} -> ${bad.status}  ${bad.text}`);
results.push(['错误签名被拒(401)', [401, 403].includes(bad.status)]);

const post = await call('POST', '/internal/timers/dashboard-preagg', {}, secret);
console.log(`[3] 正确签名  POST /internal/timers/dashboard-preagg -> ${post.status}  ${post.text}`);
results.push(['定时器任务返回200', post.status === 200]);
results.push(['任务产出 generated_at', /generated_at/.test(post.text)]);

const good = await call('GET', SNAP, null, secret);
console.log(`[4] 正确签名  GET  ${SNAP} -> ${good.status}  ${good.text}`);
results.push(['快照读取返回200', good.status === 200]);
results.push(['不再出现503', none.status !== 503 && good.status !== 503]);

console.log('');
let allPass = true;
for (const [name, ok] of results) {
  console.log(`  ${name.padEnd(22)}: ${ok ? 'PASS' : 'FAIL'}`);
  if (!ok) allPass = false;
}
process.exit(allPass ? 0 : 2);
