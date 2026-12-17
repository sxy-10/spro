import { hostname } from 'node:os';
import type { Redis } from 'ioredis';
import { getRedis, isRedisReady, redisKey, waitForRedis } from '../db/redis.js';
import { logEvent, type ServerFrame } from './protocol.js';
import { sendToConv } from './hub.js';

/**
 * 跨实例消息广播（板块 10(3)）：Redis Pub/Sub
 * - 每个进程唯一 origin，用来跳过自己发的消息（避免重复推送）
 * - 订阅必须用独立连接：ioredis subscribe 后不能发普通命令，故 duplicate()
 */
export const FANOUT_CHANNEL = 'im:fanout';
export const INSTANCE_ID = `${hostname()}-${process.pid}`;

interface FanoutPayload {
  origin: string;
  convId: string;
  frame: ServerFrame;
  excludeUserId: number;
  sentAt: number;
}

/**
 * 启动订阅。返回停止函数。
 * 内部先等 Redis ready（server 启动时 Redis 是懒连接），再建订阅连接。
 */
export function startFanoutSubscriber(): () => void {
  let stopped = false;
  let sub: Redis | null = null;

  void (async () => {
    const ready = await waitForRedis(5000);
    if (!ready || stopped) {
      logEvent('im.fanout.subscriber_skipped', { reason: 'redis_unavailable' });
      return;
    }
    const redis = getRedis();
    if (!redis) return;

    // 关键：独立连接，主连接仍可正常 GET/SET
    // duplicate() 会继承 lazyConnect:true + enableOfflineQueue:false，
    // 所以订阅连接必须手动 connect()，且覆盖 enableOfflineQueue，否则 subscribe 报
    // "Stream isn't writeable and enableOfflineQueue options is false"。
    sub = redis.duplicate({ enableOfflineQueue: true });
    if (sub.status === 'wait' || sub.status === 'end') await sub.connect();
    sub.on('message', (channel, raw) => {
      if (channel !== FANOUT_CHANNEL) return;
      let payload: FanoutPayload;
      try {
        payload = JSON.parse(raw) as FanoutPayload;
      } catch {
        return;
      }
      // 发布方本地已经推过，跳过自己的回声 => 不重不漏
      if (payload.origin === INSTANCE_ID) return;

      void (async () => {
        try {
          // 推给"本进程"内该会话的在线连接（排除发送者）
          const delivered = await sendToConv(
            payload.convId, payload.frame, { excludeUserId: payload.excludeUserId }
          );
          const seq = 'seq' in payload.frame ? payload.frame.seq : undefined;
          await getRedis()?.incr(redisKey('im:fanout:received')).catch(() => undefined);
          logEvent('im.fanout.received', {
            convId: payload.convId, origin: payload.origin, seq, delivered, self: INSTANCE_ID
          });
        } catch (e) {
          logEvent('im.fanout.receive_failed', {
            message: e instanceof Error ? e.message : String(e)
          });
        }
      })();
    });

    try {
      await sub.subscribe(FANOUT_CHANNEL);
      logEvent('im.fanout.subscriber_ready', { channel: FANOUT_CHANNEL, instance: INSTANCE_ID });
    } catch (e) {
      logEvent('im.fanout.subscribe_failed', { message: String(e) });
    }
  })();

  return () => {
    stopped = true;
    if (sub) {
      void sub.unsubscribe(FANOUT_CHANNEL).catch(() => undefined);
      void sub.quit().catch(() => undefined);
    }
  };
}

/** 落库成功后调用：本地 sendToConv 由调用方做，这里只负责广播给其它实例 */
export async function publishFanout(
  convId: string | number,
  frame: ServerFrame,
  excludeUserId: number
): Promise<void> {
  const redis = getRedis();
  if (!redis || !isRedisReady()) return;
  const payload: FanoutPayload = {
    origin: INSTANCE_ID,
    convId: String(convId),
    frame,
    excludeUserId,
    sentAt: Date.now()
  };
  await redis.publish(FANOUT_CHANNEL, JSON.stringify(payload));
  await redis.incr(redisKey('im:fanout:published')).catch(() => undefined);
  logEvent('im.fanout.published', { convId: String(convId), instance: INSTANCE_ID });
}
