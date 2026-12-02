/**
 * S3 / T3-b —— binlog / Canal 变更捕获适配器（课程环境的等价实现）
 *
 * 任务卡写的是"Canal/binlog 同步"。课程环境没有 Canal 中间件、MySQL 也没开 binlog，
 * 因此本项目主链路用 transactional outbox（见 outbox.ts + syncService.ts）——
 * 它在语义上等价于 binlog："已提交的业务变更"不会丢。
 *
 * 本文件提供**可选的 Canal 接入适配器**，用途有二：
 *   1. 证明"如果部署环境有 Canal，可直接替换 outbox 生产者"，架构不是死的；
 *   2. 把 Canal 的 RowChange 消息归一化成 outbox 行格式，复用同一套 worker/重试/告警。
 *
 * Canal 消息格式（Canal 1.1.x JSON，经 canal-json 或自写消费者转成的对象）：
 * {
 *   "database": "travel_agent_db", "table": "travel_product",
 *   "type": "INSERT" | "UPDATE" | "DELETE",
 *   "pkNames": ["id"],
 *   "data": [{ "id": "123", "title": "..." }],       // UPDATE/INSERT 后镜像
 *   "old": [{ "id": "123", "title": "..." }],        // UPDATE 前镜像（可选）
 *   "ts": 1700000000000
 * }
 *
 * 接入方式：Canal client 消费到消息 → 调 adaptCanalMessage() → 调 enqueueSearchSync()。
 * 这样"Canal 方案"与"outbox 方案"共用后面的 bulk/refresh/一致性校验整条链路。
 */

/** Canal 行变更类型 */
export type CanalEventType = 'INSERT' | 'UPDATE' | 'DELETE';

/** Canal 消息体（只声明本项目需要的字段） */
export interface CanalMessage {
  database: string;
  table: string;
  type: CanalEventType;
  pkNames: string[];
  data: Array<Record<string, string | null>>;
  old?: Array<Record<string, string | null>>;
  ts?: number;
}

/** 归一化后的变更（与 search_outbox 行对齐） */
export interface NormalizedChange {
  entityType: 'route' | 'poi' | 'souvenir';
  entityId: string;
  op: 'UPSERT' | 'DELETE';
  payload: Record<string, unknown>;
  source: 'canal' | 'outbox';
  traceId: string | null;
}

/** 只同步这几张业务表；其它表的 binlog 直接忽略 */
const SYNC_TABLES: Record<string, NormalizedChange['entityType']> = {
  travel_product: 'route',
  poi: 'poi',
  travel_souvenir: 'souvenir'
};

/** 需要同步的字段白名单：避免 binlog 里的大字段/二进制列进 ES */
const FIELD_WHITELIST: Record<NormalizedChange['entityType'], string[]> = {
  route: ['id', 'product_no', 'title', 'destination', 'default_days', 'style_tag', 'base_price_rmb', 'description', 'status', 'agency_id'],
  poi: ['id', 'name', 'city_name', 'status'],
  souvenir: ['id', 'name', 'category_tag', 'price_rmb', 'status']
};

/**
 * 把一条 Canal 消息归一化成 N 条变更（data 数组可能含多行）。
 * 非同步表返回空数组；字段按白名单裁剪。
 */
export function adaptCanalMessage(message: CanalMessage): NormalizedChange[] {
  const entityType = SYNC_TABLES[message.table];
  if (!entityType) return [];
  if (message.database !== 'travel_agent_db') return [];

  const pkName = message.pkNames?.[0] ?? 'id';
  const whitelist = FIELD_WHITELIST[entityType];

  return (message.data ?? []).map((row) => {
    const payload: Record<string, unknown> = {};
    for (const field of whitelist) {
      const value = row[field];
      if (value !== undefined && value !== null) payload[field] = value;
    }
    // 归一化成 routeRowToPayload 期望的形状（字段对齐 syncService.rebuild）
    const normalized = normalizePayload(entityType, payload);
    return {
      entityType,
      entityId: String(row[pkName] ?? ''),
      op: (message.type === 'DELETE' ? 'DELETE' : 'UPSERT') as NormalizedChange['op'],
      payload: normalized,
      source: 'canal' as const,
      traceId: message.ts ? `canal-${message.ts}` : null
    };
  }).filter((change) => change.entityId !== '');
}

/** 把 Canal 的原始行字段映射成搜索文档载荷（与 outbox.ts 的 routeRowToPayload 一致） */
function normalizePayload(entityType: NormalizedChange['entityType'], row: Record<string, unknown>): Record<string, unknown> {
  if (entityType === 'route') {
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
  if (entityType === 'poi') {
    return {
      kind: 'poi',
      title: String(row.name ?? ''),
      city: String(row.city_name ?? ''),
      province: '',
      intro: '',
      price: 0,
      tags: [],
      status: String(row.status ?? 'ACTIVE'),
      ref_id: String(row.id ?? '')
    };
  }
  return {
    kind: 'souvenir',
    title: String(row.name ?? ''),
    city: '',
    province: '',
    intro: '',
    price: Number(row.price_rmb ?? 0),
    tags: row.category_tag ? [String(row.category_tag)] : [],
    status: String(row.status ?? 'ACTIVE'),
    ref_id: String(row.id ?? '')
  };
}

/**
 * 事务校验：对比 Canal 消息条数与 outbox 落库条数。
 * 若 Canal 消费了 100 条但只有 98 条进了 outbox，说明写库有遗漏，触发告警。
 */
export function verifyCanalBatch(received: number, enqueued: number): {
  ok: boolean;
  missing: number;
  detail: string;
} {
  const missing = received - enqueued;
  return {
    ok: missing === 0,
    missing,
    detail: missing === 0
      ? `Canal 批次 ${received} 条全部落库`
      : `Canal 批次 ${received} 条，仅 ${enqueued} 条落库，缺 ${missing} 条`
  };
}

/** 一致性校验结果（MySQL count vs ES count），供 /admin/sync/verify 输出 */
export interface ConsistencyReport {
  index: string;
  mysqlCount: number;
  esCount: number;
  diff: number;
  consistent: boolean;
  checkedAt: string;
  verdict: string;
}

export function buildConsistencyReport(
  index: string,
  mysqlCount: number,
  esCount: number
): ConsistencyReport {
  const diff = mysqlCount - esCount;
  return {
    index,
    mysqlCount,
    esCount,
    diff,
    consistent: diff === 0,
    checkedAt: new Date().toISOString(),
    verdict: diff === 0
      ? '一致：MySQL 与 ES 文档数相同'
      : diff > 0
        ? `ES 少 ${diff} 条：可能有变更未同步，建议 replay + rebuild`
        : `ES 多 ${-diff} 条：可能有残留文档，建议检查 DELETE 事件`
  };
}
