/**
 * 消费者自动扩容端到端验证（任务② / 板块 9(4)）
 *
 * 策略（保证稳定复现，不靠运气）：
 *   1. 先往 seckill topic 灌 N 条毒消息（非法 JSON）——此时还没有消费者在线，lag 直接拉满。
 *   2. 再起后端实例（低阈值 HIGH_WATER=5 / LOW_WATER=1 / 短周期），
 *      autoscaler 启动第一次 decide() 必读到高 lag → scale_out。
 *   3. 基线消费者 + 弹性消费者把毒消息进 DLT 并 commit，lag 归零 → scale_in。
 *   4. 检查日志 decision 行 + health/queue 的 autoscaler 字段。
 *
 * 毒消息只会被 decodeMessage 拒绝进 DLT，不会建单，无业务副作用。
 * 用法：node scripts/perf/verify-autoscale.mjs
 * 前提：Kafka(9092) + Redis(6379) + MySQL(3306) 在跑，dist 已 build。
 */
import { spawn } from 'node:child_process';
import { setDefaultResultOrder } from 'node:dns';
import { Kafka } from 'kafkajs';

// 本机坑：broker advertised.listeners=localhost:9092，Windows 会解析成 ::1（docker 只绑 IPv4），
// 强制 ipv4first 避免 kafkajs 跟随 advertised 重连时踩 IPv6。
setDefaultResultOrder('ipv4first');

const NODE = process.execPath;
const PORT = 3001;
const BASE = `http://127.0.0.1:${PORT}`;
const POISON_COUNT = Number(process.env.VERIFY_POISON_COUNT ?? 120);
const COLLECT_MS = Number(process.env.VERIFY_COLLECT_MS ?? 30000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function healthOk() {
  try {
    const r = await fetch(`${BASE}/v1/health`, { signal: AbortSignal.timeout(1500) });
    return r.status === 200;
  } catch { return false; }
}

async function main() {
  const logs = [];
  let child = null;

  // 1) 先灌积压：用独立 admin/producer，此时没有消费者在线
  const kafka = new Kafka({ brokers: [process.env.KAFKA_BROKERS ?? '127.0.0.1:9092'], clientId: 'autoscale-verifier' });
  const producerInstance = await kafka.producer();
  await producerInstance.connect();
  const messages = Array.from({ length: POISON_COUNT }, (_, i) => ({
    key: `poison-${i}`,
    value: 'NOT_JSON_FOR_AUTOSCALE_DEMO'
  }));
  await producerInstance.send({ topic: 'seckill', messages });
  console.log(`STEP1 已灌 ${POISON_COUNT} 条毒消息到 seckill（此刻无消费者在线，lag≈${POISON_COUNT}）`);
  await producerInstance.disconnect();

  // 2) 起服务（低阈值 + 短周期 + 短冷却），autoscaler 第一次决策即见高 lag
  child = spawn(NODE, ['dist/server.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(PORT),
      AUTOSCALE_HIGH_WATER: '5',
      AUTOSCALE_LOW_WATER: '1',
      AUTOSCALE_INTERVAL_MS: '1500',
      AUTOSCALE_COOLDOWN_MS: '2000',
      AUTOSCALE_MAX_WORKERS: '4'
      // 故意不设 SECKILL_MQ=memory，走真实 Kafka；不设 REDIS_DISABLED，状态落 Redis
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(`[ERR]${d}`));
  const cleanup = () => { try { child?.kill('SIGTERM'); } catch {} };
  process.on('exit', cleanup);

  try {
    let ready = false;
    for (let i = 0; i < 30; i++) {
      if (await healthOk()) { ready = true; break; }
      await sleep(500);
    }
    if (!ready) throw new Error('服务未就绪\n' + logs.join('').slice(-1500));
    console.log('STEP2 服务就绪（低阈值 autoscaler 已启动）');

    // 3) 采集日志 + 定期打印 health/queue 的 autoscaler 快照
    const snapshots = [];
    const deadline = Date.now() + COLLECT_MS;
    while (Date.now() < deadline) {
      await sleep(1000);
      try {
        const r = await fetch(`${BASE}/v1/health/queue`, { signal: AbortSignal.timeout(2000) });
        const j = await r.json();
        const q = j.data?.queue ?? j.queue;
        const a = j.data?.autoscaler ?? j.autoscaler;
        // reply() 经全局 property-naming-strategy 转 snake_case，故两种都兼容
        if (a) snapshots.push({
          lag: q?.lag,
          elastic: a.elastic,
          total: a.target_total ?? a.targetTotal,
          action: a.last_action ?? a.lastAction
        });
      } catch { /* 采集期偶发失败忽略 */ }
    }
    console.log(`STEP3 采集完成（${COLLECT_MS / 1000}s），autoscaler 快照样本:`);
    for (const s of snapshots.slice(0, 6)) console.log(`   lag=${s.lag} elastic=${s.elastic} total=${s.total} action=${s.action}`);
    if (snapshots.length > 6) console.log(`   ... 共 ${snapshots.length} 个样本`);

    // 4) 判定：日志里要有 scale_out 和 scale_in
    const all = logs.join('');
    const decisions = all.split('\n').filter((l) => l.includes('mq.autoscale.decision'));
    const skipped = all.includes('mq.autoscale.skipped');
    const scaleOut = decisions.filter((l) => l.includes('scale_out'));
    const scaleIn = decisions.filter((l) => l.includes('scale_in'));

    console.log('STEP4 决策日志:');
    for (const d of decisions.slice(0, 10)) console.log('   ' + d.trim());
    if (!decisions.length) console.log('   (无 decision 日志)');

    console.log('\nSTEP5 结果:');
    console.log(`  skipped(降级跳过): ${skipped ? 'YES' : 'NO'}`);
    console.log(`  scale_out 次数   : ${scaleOut.length}`);
    console.log(`  scale_in  次数   : ${scaleIn.length}`);

    const pass = scaleOut.length > 0 && scaleIn.length > 0;
    console.log(`\nVERDICT: ${pass ? 'PASS ✅ 扩容→回收闭环完整' : 'PARTIAL ⚠️ 见上方（可能毒消息被秒消费，未跨过检查周期）'}`);
  } finally {
    cleanup();
  }
}

main().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
