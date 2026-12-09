/**
 * 本地验收用的内存队列（SECKILL_MQ=memory 时启用）。
 *
 * 为什么需要：Kafka 是生产链路，但组员本地答辩电脑不一定常驻 Kafka。
 * 该模式只在单进程内排队，进程退出即丢消息，仅用于 E2E/压测/演示，
 * 默认不开启，生产仍走 Kafka。
 */
export interface MemorySeckillMessage {
  reqId: string;
  userId: number;
  routeId: number;
  date: string;
  people: number;
}

export const isMemoryMq = (): boolean => process.env.SECKILL_MQ === 'memory';

const queue: MemorySeckillMessage[] = [];
const MAX_BACKLOG = 5000;

export function enqueueSeckill(message: MemorySeckillMessage): void {
  if (queue.length >= MAX_BACKLOG) {
    // 队列满说明消费者停了：直接丢弃，调用方仍需负责回补 Redis 预扣。
    throw new Error('seckill_memory_queue_full');
  }
  queue.push(message);
}

export function takeSeckill(): MemorySeckillMessage | undefined {
  return queue.shift();
}

export function memoryQueueDepth(): number {
  return queue.length;
}
