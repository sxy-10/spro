/**
 * 跨实例消息广播端到端验证（任务③）
 * 起两个后端实例（3001/3002），各连一个用户，A 发消息 → B 应实时收到。
 * 用法：node scripts/perf/verify-fanout.mjs
 * 前提：MySQL + Redis 已起；dist 已 build；本脚本自己起服务、自己收尾。
 */
import WebSocket from 'ws';

const NODE = process.execPath;
const BASE = { a: 'http://127.0.0.1:3001', b: 'http://127.0.0.1:3002' };
const ACCOUNTS = [
  { key: 'A', base: BASE.a, account: '13811115678', password: 'Admin@2026', deviceId: 'fanout-A-001' },
  { key: 'B', base: BASE.b, account: '13800000002', password: 'Passw0rd!23', deviceId: 'fanout-B-001' }
];
const CONV_ID = '1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function httpJson(url, opts = {}) {
  const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(8000) });
  const text = await res.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url} -> ${text.slice(0, 300)}`);
  return body;
}

/** 登录：先取图形验证码（dev_code），再带 X-Captcha-Id + Idempotency-Key 登录 */
async function login(acc, seq) {
  const cap = await httpJson(`${acc.base}/v1/auth/captcha`);
  const capCode = cap.data?.dev_code ?? cap.dev_code;
  if (!capCode) throw new Error('验证码未回传 dev_code（是否 NODE_ENV=production？）');
  const body = await httpJson(`${acc.base}/v1/auth/login/account`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Captcha-Id': cap.data?.captcha_id ?? cap.captcha_id,
      'Idempotency-Key': `fanout-login-${acc.key}-${seq}-${Date.now()}`
    },
    body: JSON.stringify({ account: acc.account, password: acc.password, captcha_code: capCode })
  });
  const token = body.data?.accessToken ?? body.data?.token ?? body.accessToken;
  if (!token) throw new Error(`登录未拿到 token: ${JSON.stringify(body).slice(0, 300)}`);
  return { token, userId: body.data?.user_id };
}

/** 连 WS，等 auth_ok；收集后续收到的帧 */
function connectWs(base, token, deviceId) {
  return new Promise((resolve, reject) => {
    const url = `${base.replace('http', 'ws')}/v1/im/ws?token=${encodeURIComponent(token)}&deviceId=${deviceId}`;
    const ws = new WebSocket(url);
    const frames = [];
    const timer = setTimeout(() => reject(new Error('WS auth 超时')), 8000);
    ws.on('message', (raw) => {
      let f; try { f = JSON.parse(String(raw)); } catch { return; }
      frames.push(f);
      if (f.t === 'auth_ok') { clearTimeout(timer); resolve({ ws, frames }); }
    });
    ws.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

async function main() {
  const { spawn } = await import('node:child_process');
  const servers = [];
  const srvLog = [];
  for (const [i, port] of [3001, 3002].entries()) {
    const child = spawn(NODE, ['dist/server.js'], {
      cwd: process.cwd(),
      env: { ...process.env, PORT: String(port), REDIS_DISABLED: '0' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    servers.push(child);
    child.stdout.on('data', (d) => srvLog.push(`[${port}] ${d}`));
    child.stderr.on('data', (d) => srvLog.push(`[${port}ERR] ${d}`));
  }
  const cleanup = () => servers.forEach((s) => { try { s.kill('SIGTERM'); } catch {} });
  process.on('exit', cleanup);

  try {
    //等服务就绪
    let ready = false;
    for (let i = 0; i < 20; i++) {
      try {
        await httpJson(`${BASE.a}/v1/health`);
        await httpJson(`${BASE.b}/v1/health`);
        ready = true; break;
      } catch { await sleep(500); }
    }
    if (!ready) throw new Error('两个实例未就绪\n' + srvLog.join('').slice(-2000));
    console.log('STEP1 两个实例就绪 3001/3002');

    //登录两个用户
    const tokens = {};
    for (const [i, acc] of ACCOUNTS.entries()) {
      let lastErr;
      let ok = false;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const r = await login(acc, attempt);
          tokens[acc.key] = r.token;
          console.log(`STEP2 ${acc.key} 登录成功 uid=${r.userId} (第${attempt}次)`);
          ok = true; break;
        } catch (e) { lastErr = e; await sleep(500); }
      }
      if (!ok) throw new Error(`${acc.key} 登录失败(3次): ${lastErr?.message}`);
    }
    const a = { token: tokens.A };
    const b = { token: tokens.B };

    //连 WS：A 在 3001，B 在 3002
    const ca = await connectWs(BASE.a, a.token, 'fanout-A-001');
    const cb = await connectWs(BASE.b, b.token, 'fanout-B-001');
    console.log('STEP3 双 WS 连接认证完成（A@3001, B@3002）');
    await sleep(300);

    //A 发消息
    const clientMsgId = `fanout-e2e-${Date.now()}`;
    ca.ws.send(JSON.stringify({ v: 1, t: 'msg', convId: CONV_ID, clientMsgId, type: 'TEXT', content: '跨实例自动验证' }));
    console.log(`STEP4 A 发送消息 clientMsgId=${clientMsgId}`);

    //等 B 收到 msg（最多 6 秒）
    let recv = null;
    for (let i = 0; i < 30; i++) {
      recv = cb.frames.find((f) => f.t === 'msg' && f.clientMsgId === clientMsgId);
      if (recv) break;
      await sleep(200);
    }

    const published = srvLog.join('').includes('im.fanout.published');
    const received = srvLog.join('').includes('im.fanout.received');
    console.log('STEP5 结果:');
    console.log(`  B 收到消息: ${recv ? 'YES ✅  content=' + recv.content : 'NO ❌'}`);
    console.log(`  日志 published: ${published ? 'YES' : 'NO'}`);
    console.log(`  日志 received : ${received ? 'YES' : 'NO'}`);

    //打印关键日志行
    const keyLogs = srvLog.join('').split('\n').filter((l) => /fanout|msg_sent/.test(l));
    console.log('--- 关键日志 ---');
    console.log(keyLogs.slice(-20).join('\n'));

    ca.ws.close(); cb.ws.close();
    if (recv && published && received) {
      console.log('\nVERDICT: PASS ✅ 跨实例广播链路完整');
    } else {
      console.log('\nVERDICT: PARTIAL ⚠️ 见上方缺失项');
    }
  } finally {
    cleanup();
  }
}

main().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
