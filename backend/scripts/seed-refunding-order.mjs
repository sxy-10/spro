import 'dotenv/config';
const BASE = 'http://127.0.0.1:3001/v1';
const { randomUUID, createHmac, createHash } = await import('node:crypto');
const sha = (t) => createHash('sha256').update(t).digest('hex');

const login = async (m) => {
  const r = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ mobile: m, password: '88888888' })
  });
  return (await r.json()).data.token;
};

const call = async (token, method, path, body) => {
  const text = body === undefined ? '' : JSON.stringify(body);
  const ts = new Date().toISOString();
  const nonce = randomUUID();
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
  if (text) {
    headers['Idempotency-Key'] = randomUUID();
    headers['X-Timestamp'] = ts;
    headers['X-Nonce'] = nonce;
    headers['X-Signature'] = createHmac('sha256', token).update(`${method}\n/v1${path}\n${ts}\n${nonce}\n${sha(text)}`).digest('hex');
  }
  const r = await fetch(`${BASE}${path}`, { method, headers, body: text || undefined });
  return { status: r.status, ...(await r.json()) };
};

const t = await login('13900001234');
const created = await call(t, 'POST', '/orders', { route_id: '1', travel_date: '2026-12-28', people_count: 2, contact_mobile: '13900001234' });
const orderId = created.data?.order_id;
const paid = await call(t, 'POST', `/orders/${orderId}/pay`, { channel: 'WECHAT' });
const applied = await call(t, 'POST', `/orders/${orderId}/refund`, { refund_reason: '行程有变，等待商家审批' });
console.log(JSON.stringify({ orderId, pay: paid.data?.status, refund: applied.data?.status, at: applied.data?.refund_requested_at }, null, 2));
