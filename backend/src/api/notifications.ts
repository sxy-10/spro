import { ResultSetHeader } from 'mysql2/promise';
import { pool } from '../db/connection.js';
import type { Pool, PoolConnection } from 'mysql2/promise';

export type NotificationCategory = 'ORDER' | 'SECKILL' | 'PAYMENT' | 'REFUND' | 'SYSTEM' | 'IM';

export interface NotificationInput {
  userId: number;
  category: NotificationCategory;
  title: string;
  content: string;
  bizNo?: string | null;
  eventKey: string;
}

/**
 * 写一条用户通知。event_key 唯一，重复消费直接忽略，不抛错。
 * 通知失败不应影响主业务（订单/退款）——调用方按 best-effort 处理。
 */
export async function notifyUser(
  input: NotificationInput,
  executor: Pool | PoolConnection = pool
): Promise<void> {
  await executor.query<ResultSetHeader>(
    `INSERT INTO user_notification (user_id, category, title, content, biz_no, event_key)
     VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE id = id`,
    [
      input.userId,
      input.category,
      input.title.slice(0, 100),
      input.content.slice(0, 500),
      input.bizNo ?? null,
      input.eventKey.slice(0, 128)
    ]
  );
}

export async function notifyUserQuietly(
  input: NotificationInput,
  executor: Pool | PoolConnection = pool
): Promise<void> {
  try {
    await notifyUser(input, executor);
  } catch (error) {
    console.warn(JSON.stringify({
      event: 'notification.write_failed',
      event_key: input.eventKey,
      message: error instanceof Error ? error.message : String(error)
    }));
  }
}
