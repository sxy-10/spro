import { createServer } from 'node:http';
import { app } from './app.js';
import { secret } from './api/core.js';
import { cleanupExpiredRateLimits } from './api/core.js';
import { reconcileSeckillStock, warmUpAllSeckillStock } from './api/stockCache.js';
import { expireUnpaidOrders } from './api/stock.js';
import { startSeckillConsumer, getQueueStats } from './mq/consumer.js';
import { startAutoscaler, stopAutoscaler } from './mq/autoscaler.js';
import { startImNotifyConsumer, stopImNotifyConsumer } from './mq/imNotifyConsumer.js';
import { disconnectKafkaProducer, ensureKafkaTopics } from './mq/kafka.js';
import { waitForRedis } from './db/redis.js';
import { attachWs } from './im/wsServer.js';
import { startPresenceJanitor } from './im/presence.js';
import { logEvent } from './im/protocol.js';
import { startFanoutSubscriber } from './im/fanout.js';
import { warmCache } from './db/warmup.js';
import { fieldKey } from './lib/fieldCrypto.js';
// S3 / rlzn：ES 全文搜索客户端与同步 worker
import { createEsClientFromEnv, EsClientError } from './search/esClient.js';
import { SearchSyncService } from './search/syncService.js';
import { configureSearchRouter } from './api/searchRouter.js';
import { buildIndexDefinition, SEARCH_INDEX, BIGDATA_INDEX, buildBigdataIndexDefinition } from './search/indexDefinition.js';
secret();
if (!fieldKey() && process.env.NODE_ENV === 'production') {
  throw new Error('生产环境需要配置 FIELD_ENCRYPTION_KEY');
}

/* ------------------------------------------------------------------ *
 * S3 / T3：ES 客户端与同步 worker 初始化
 *
 * 设计取舍：ES 不可用时**不让 Node 启动失败**——业务功能（线路/订单/客服）
 * 与搜索解耦，缺 ES 只是搜索页显示 503。这样课程环境没起 ES 也能跑其它功能。
 * 启动自检会尝试建索引（幂等），失败只打日志，由 /v1/search/admin/index/ensure 手动重试。
 * ------------------------------------------------------------------ */
const es = createEsClientFromEnv();
const searchSync = new SearchSyncService(es);
configureSearchRouter({ es, sync: searchSync });

void (async () => {
  try {
    await es.ping();
    for (const [name, definition] of [
      [SEARCH_INDEX, buildIndexDefinition(SEARCH_INDEX)],
      [BIGDATA_INDEX, buildBigdataIndexDefinition()]
    ] as Array<[string, Record<string, unknown>]>) {
      if (!(await es.indexExists(name))) {
        await es.createIndex(name, definition);
        console.log(JSON.stringify({ event: 'search.index_created', index: name }));
      }
    }
    searchSync.start();
  } catch (error) {
    const message = error instanceof EsClientError || error instanceof Error ? error.message : String(error);
    console.error(JSON.stringify({ event: 'search.es_unavailable', message }));
  }
})();

/* ------------------------------------------------------------------ *
 * 第 2 棒改动：由 app.listen 改为 http.createServer(app) + attachWs
 *
 * 原因：WS 与 HTTP 必须共用一个 3001 端口（分工文档 §2「端口」决策），
 *      而 express 的 app.listen 内部自己建了 server，拿不到句柄去挂 upgrade 事件。
 *      这里显式建 server，先 attachWs 再 listen，顺序不能反 ——
 *      反了的话启动瞬间进来的 upgrade 请求会因为没监听器而被直接销毁。
 * ------------------------------------------------------------------ */
const server = createServer(app);
const wsServer = attachWs(server);

// 跨实例消息广播：订阅 Redis fanout 频道（内部等 Redis ready）
const stopFanout = startFanoutSubscriber();

server.listen(Number(process.env.PORT) || 3001, () => {
  console.log('Travel Agent API started');
  logEvent('im.ws.listening', {
    port: Number(process.env.PORT) || 3001,
    path: '/v1/im/ws'
  });
});
server.requestTimeout = 30000;
server.headersTimeout = 15000;

// Kafka 启动时幂等建 topic：compose 的 kafka-init 是首选，这里是宿主机直连 Kafka 时的兜底。
// 不可用时只降级日志，不阻塞 HTTP 启动（与 ES 的处理方式一致）。
void ensureKafkaTopics().catch((error: unknown) => {
  console.error(JSON.stringify({
    event: 'kafka.topics_unavailable',
    message: error instanceof Error ? error.message : String(error),
  }));
});

const stopSeckillConsumer = startSeckillConsumer();
// 消费者自动扩容（板块9(4)）：基线消费者常驻，这里在其上按 lag 弹性增减
const stopAutoscalerFn = startAutoscaler();
// IM 离线通知消费者（组员3 · 第 3 棒）：读 im:notify，离线参与者 INCR im:offline:{uid}
startImNotifyConsumer();
// 在线状态清理：清掉"进程被 kill 后遗留在 im:online:set 里"的僵尸用户
const stopPresenceJanitor = startPresenceJanitor();

/* ------------------------------------------------------------------ *
 * 启动预热：等 Redis 连上再刷库存
 *
 * 旧代码是 `void warmUpAllSeckillStock()` 直接裸调：Redis 比 Node 慢启动时，
 * 所有 SET 都会静默失败，于是整个秒杀场次"全部售罄"，日志里只有一句 warmup.no_redis。
 * 现在先 waitForRedis，失败再退避重试 3 次。
 * ------------------------------------------------------------------ */
void (async () => {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const ready = await waitForRedis(10000);
    if (!ready) {
      console.log(JSON.stringify({ event: 'seckill.warmup.redis_wait_timeout', attempt }));
      await new Promise((resolve) => setTimeout(resolve, 3000));
      continue;
    }
    await warmUpAllSeckillStock();
    return;
  }
  console.log(JSON.stringify({ event: 'seckill.warmup.give_up' }));
})();

/* ------------------------------------------------------------------ *
 * 定时任务：待支付订单超时取消（15 分钟支付窗口）
 *
 * 普通单回补 locked_seats，秒杀单回补 seckill_sold_seats 与 Redis，
 * 每 20 秒扫一次；用户打开订单列表时也会立即触发一次，保证倒计时归零后马上消失。
 * ------------------------------------------------------------------ */
const expireOrdersTimer = setInterval(() => {
  void expireUnpaidOrders().then((cancelled) => {
    if (cancelled > 0) console.log(JSON.stringify({ event: 'order.expire.cancelled', count: cancelled }));
  }).catch((error: unknown) => {
    console.log(JSON.stringify({
      event: 'order.expire.failed',
      message: error instanceof Error ? error.message : String(error)
    }));
  });
}, 20 * 1000);
expireOrdersTimer.unref();

/* ------------------------------------------------------------------ *
 * 定时任务：限流桶清理（api_rate_limit 不再无限增长）
 * ------------------------------------------------------------------ */
const rateLimitCleanupTimer = setInterval(() => {
  void cleanupExpiredRateLimits().then((deleted) => {
    if (deleted > 0) console.log(JSON.stringify({ event: 'rate_limit.cleanup', deleted }));
  });
}, 5 * 60 * 1000);
rateLimitCleanupTimer.unref();

/* ------------------------------------------------------------------ *
 * 定时任务：秒杀库存对账（Redis 剩余数 vs MySQL 已售数）
 *
 * 只有队列完全空闲时才做：在途消息还要再扣一次库存，重刷会把它们要扣的量补回来 → 超卖。
 * ------------------------------------------------------------------ */
const reconcileTimer = setInterval(async () => {
  try {
    const stats = await getQueueStats();
    if (stats.kafka !== 'ok' || (stats.lag ?? 0) > 0) return;
    const result = await reconcileSeckillStock();
    if (result.refreshed > 0) console.log(JSON.stringify({ event: 'seckill.reconcile.done', ...result }));
  } catch (error: any) {
    console.log(JSON.stringify({ event: 'seckill.reconcile.failed', message: error?.message }));
  }
}, 5 * 60 * 1000);
reconcileTimer.unref();

void warmCache().catch((error: unknown) => {
  console.error(JSON.stringify({
    event: 'catalog.cache.warmup_failed',
    message: error instanceof Error ? error.message : String(error)
  }));
});

server.on('close', () => {
  searchSync.stop();
  stopFanout();
  stopAutoscalerFn();
  stopSeckillConsumer();
  stopImNotifyConsumer();
  stopPresenceJanitor();
  void disconnectKafkaProducer().catch((error: unknown) => {
    console.error(JSON.stringify({
      event: 'kafka.producer.disconnect_failed',
      message: error instanceof Error ? error.message : String(error)
    }));
  });
  clearInterval(rateLimitCleanupTimer);
  clearInterval(reconcileTimer);
  clearInterval(expireOrdersTimer);
  // 给所有 WS 连接发 4005 再关，客户端据此不再重试（换进程重启才有意义）
  void wsServer.close();
});
