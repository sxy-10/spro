import { hostname } from 'node:os';
import type { Consumer } from 'kafkajs';
import { getRedis, isRedisReady, redisKey } from '../db/redis.js';
import { logEvent } from '../im/protocol.js';
import {
  createKafkaConsumer, publishKafka,
  SECKILL_DLT_TOPIC, SECKILL_GROUP, SECKILL_RETRY_TOPIC, SECKILL_TOPIC
} from './kafka.js';
import { getQueueStats, handleKafkaMessage } from './consumer.js';
import { isMemoryMq } from './memoryQueue.js';

/**
 * 消费者自动扩容（板块 9(4)）
 * 思路：基线消费者由 consumer.ts 常驻（1 个）；本文件按 lag 在同一 group 内
 *       追加/回收弹性消费者。Kafka rebalance 会把 4 个分区摊给多个实例。
 * 硬约束：同组消费者数 ≤ 分区数(4)，再多拿不到分区 → MAX_WORKERS=4。
 */

const INSTANCE_ID = `${hostname()}-${process.pid}`;

/** 高水位：lag 超过它 → 扩一个 */
const HIGH_WATER = Number(process.env.AUTOSCALE_HIGH_WATER ?? 100);
/** 低水位：lag 低于它 → 缩一个（必须 < HIGH_WATER，形成滞回区间） */
const LOW_WATER = Number(process.env.AUTOSCALE_LOW_WATER ?? 20);
/** 检查周期 */
const CHECK_INTERVAL_MS = Number(process.env.AUTOSCALE_INTERVAL_MS ?? 5000);
/** 冷却期：两次动作之间至少等这么久，给 rebalance 稳定的时间 */
const COOLDOWN_MS = Number(process.env.AUTOSCALE_COOLDOWN_MS ?? 30000);
/** 同组消费者总数上限 = 分区数 */
const MAX_WORKERS = Math.max(1, Number(process.env.AUTOSCALE_MAX_WORKERS ?? 4));
/** 基线消费者数量（consumer.ts 常驻） */
const BASE_WORKERS = 1;

interface Worker { id: number; consumer: Consumer; startedAt: number; }
const workers: Worker[] = [];
let nextId = 1;
let timer: NodeJS.Timeout | null = null;
let running = false;
let deciding = false; // 重入锁：decide 是 async，setInterval 不等待上次完成，无锁会并发 spawn 冲破上限
let lastActionAt = 0;

const stats = {
  lastLag: 0,
  targetTotal: BASE_WORKERS,
  elastic: 0,
  lastAction: 'none' as 'none' | 'scale_out' | 'scale_in',
  lastActionAt: 0
};

export function getAutoscalerStats() {
  return {
    ...stats,
    instance: INSTANCE_ID,
    high: HIGH_WATER,
    low: LOW_WATER,
    maxWorkers: MAX_WORKERS
  };
}

/** 把状态写进 Redis，供大屏/健康接口读取（Redis 不可用则静默跳过） */
function persist(): void {
  const redis = getRedis();
  if (!redis || !isRedisReady()) return;
  void redis.multi()
    .set(redisKey('mq:autoscale:target'), String(stats.targetTotal))
    .set(redisKey('mq:autoscale:elastic'), String(workers.length))
    .set(redisKey('mq:autoscale:last_action'), stats.lastAction)
    .exec()
    .catch(() => undefined);
}

/** 追加一个弹性消费者：同一 groupId → 分区在实例间分摊 */
async function spawnWorker(): Promise<boolean> {
  if (workers.length >= MAX_WORKERS - BASE_WORKERS) return false;
  try {
    const consumer = await createKafkaConsumer(SECKILL_GROUP);
    await consumer.subscribe({ topics: [SECKILL_TOPIC, SECKILL_RETRY_TOPIC], fromBeginning: true });
    await consumer.run({
      autoCommit: false,
      eachMessage: async ({ topic, partition, message }) => {
        try {
          await handleKafkaMessage(topic, message.value, message.headers?.attempt);
          await consumer.commitOffsets([{
            topic, partition, offset: (BigInt(message.offset) + 1n).toString()
          }]);
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          // 毒消息与 consumer.ts 口径一致：解析类错误进 DLT，其余抛错让 kafkajs 重投
          if (msg.startsWith('invalid_seckill') || msg === 'empty_seckill_message') {
            await publishKafka(SECKILL_DLT_TOPIC, [{
              key: message.key?.toString() ?? `${topic}-${partition}-${message.offset}`,
              value: JSON.stringify({
                raw: message.value?.toString() ?? null,
                error: msg, from: INSTANCE_ID, failedAt: new Date().toISOString()
              })
            }]);
            await consumer.commitOffsets([{
              topic, partition, offset: (BigInt(message.offset) + 1n).toString()
            }]);
          } else {
            throw error;
          }
        }
      }
    });
    workers.push({ id: nextId++, consumer, startedAt: Date.now() });
    return true;
  } catch (error) {
    logEvent('mq.autoscale.spawn_failed', {
      message: error instanceof Error ? error.message : String(error)
    });
    return false;
  }
}

/** 回收一个弹性消费者（后加的先撤） */
async function retireWorker(): Promise<boolean> {
  const worker = workers.pop();
  if (!worker) return false;
  try {
    await worker.consumer.stop();
    await worker.consumer.disconnect();
  } catch {
    /* 停失败也不阻塞 */
  }
  return true;
}

/** 一次决策：读 lag → 判断是否扩/缩 → 记日志 + 落 Redis */
async function decide(): Promise<void> {
  if (!running || deciding) return; // 重入锁：并发 decide 会各自看到 workers.length 旧值，冲破上限
  deciding = true;
  try {
    let queue;
    try {
      queue = await getQueueStats();
    } catch {
      return;
    }
    if (queue.kafka !== 'ok' || queue.lag === null) return; // Kafka 挂了不动，避免误判
    stats.lastLag = queue.lag;

    const now = Date.now();
    if (now - lastActionAt < COOLDOWN_MS) { persist(); return; } // 冷却期

    let action: typeof stats.lastAction = 'none';
    if (queue.lag > HIGH_WATER && workers.length < MAX_WORKERS - BASE_WORKERS) {
      // 关键：动作前就置位冷却 + 占用名额，避免 await 期间被下一次 decide 重入
      lastActionAt = now;
      if (await spawnWorker()) action = 'scale_out';
      else lastActionAt = 0; // 扩容失败则放开冷却，下次可重试
    } else if (queue.lag < LOW_WATER && workers.length > 0) {
      lastActionAt = now;
      if (await retireWorker()) action = 'scale_in';
      else lastActionAt = 0;
    }

    if (action !== 'none') {
      stats.lastAction = action;
      stats.lastActionAt = now;
      logEvent('mq.autoscale.decision', {
        action, lag: queue.lag, elastic: workers.length, total: BASE_WORKERS + workers.length
      });
    }
    stats.targetTotal = BASE_WORKERS + workers.length;
    persist();
  } finally {
    deciding = false;
  }
}

/**
 * 启动自动扩容。返回停止函数。
 * 内存 MQ 模式 / AUTOSCALE_DISABLED=1 时跳过（跨实例演示时用来关掉其中一台）。
 */
export function startAutoscaler(): () => void {
  if (isMemoryMq() || process.env.AUTOSCALE_DISABLED === '1') {
    logEvent('mq.autoscale.skipped', { reason: isMemoryMq() ? 'memory_mq' : 'disabled' });
    return () => undefined;
  }
  running = true;
  void decide();
  timer = setInterval(() => {
    void decide().catch((e) => logEvent('mq.autoscale.error', { message: String(e) }));
  }, CHECK_INTERVAL_MS);
  timer.unref?.();
  return stopAutoscaler;
}

export function stopAutoscaler(): void {
  running = false;
  if (timer) clearInterval(timer);
  timer = null;
  void (async () => {
    while (workers.length) await retireWorker();
    persist();
  })();
}
