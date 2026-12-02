/**
 * S3 / T3-b —— 事务内双写 outbox 助手
 *
 * 核心不变式：**业务写与 outbox 写必须在同一个数据库事务里**。
 * 这样不会出现"线路改了但 ES 没同步"的丢失窗口；worker 只需轮询 outbox 即可。
 *
 * 用法（在 `write(req, res, async conn => {...})` 的事务回调里调用）：
 *   await enqueueSearchSync(conn, 'route', row.id, 'UPSERT', payload, traceId);
 *
 * 为什么把 payload 快照一起写进 outbox：
 *   如果只写 entity_id、worker 回查时读到的是"更晚一次修改后的值"，
 *   两次变更会被合并成一次，虽然最终一致但丢失了中间态。写入时快照避免这个问题。
 */

import type { PoolConnection } from 'mysql2/promise';

/** 写入 outbox 一行（必须在业务事务的 conn 上调用） */
export async function enqueueSearchSync(
  conn: PoolConnection,
  entityType: 'route' | 'poi' | 'souvenir',
  entityId: number | string,
  op: 'UPSERT' | 'DELETE',
  payload: Record<string, unknown>,
  traceId?: string | null
): Promise<void> {
  await conn.query(
    `INSERT INTO search_outbox(entity_type, entity_id, op, payload_json, status, trace_id)
     VALUES (?, ?, ?, ?, 'PENDING', ?)`,
    [entityType, String(entityId), op, JSON.stringify(payload), traceId ?? null]
  );
}

/** 把 travel_product 行归一化成搜索文档载荷（与 syncService.rebuild 保持一致） */
export function routeRowToPayload(row: Record<string, unknown>): Record<string, unknown> {
  return {
    kind: 'route',
    title: String(row.title ?? ''),
    city: String(row.destination ?? ''),
    province: '',
    intro: String(row.description ?? ''),
    price: Number(row.base_price_rmb ?? 0),
    tags: row.style_tag ? [String(row.style_tag)] : [],
    status: String(row.status ?? 'DRAFT'),
    agency_id: String(row.agency_id ?? ''),
    ref_id: String(row.product_no ?? row.id ?? '')
  };
}
