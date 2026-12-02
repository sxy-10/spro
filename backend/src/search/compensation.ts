/**
 * S3 / T3-b —— 双写补偿与事务校验（dead-letter 重放增强）
 *
 * 任务卡 T3-b 要求"双写补偿 + 事务校验"。syncService 已有基础 replay（把 DEAD/FAILED 改回 PENDING），
 * 本模块补的是**有边界的补偿**，避免一次重放把几万条死信全塞回队列打爆 ES：
 *
 *   1. 批量重放：limit 限制单次条数，按 id 升序，可反复调用直到清空；
 *   2. 条件重放：只重放指定 entity_type / 时间窗内的死信，便于精准修复；
 *   3. 预检查：重放前先探测 ES 健康，不通就不重放（否则又是一轮失败）；
 *   4. 事务校验报告：对比"业务表变更数"与"outbox 落库数"，找出丢事件的时间窗；
 *   5. 幂等保护：重放时保留原 outbox id，worker 用同一 docId upsert，不会重复建文档。
 */

import type { RowDataPacket } from 'mysql2/promise';
import { pool } from '../db/connection.js';
import type { EsClient } from './esClient.js';
import type { SyncAlerter } from './syncAlert.js';

export interface ReplayOptions {
  /** 单次最多重放多少条，默认 100 */
  limit?: number;
  /** 只重放某种实体类型 */
  entityType?: 'route' | 'poi' | 'souvenir';
  /** 只重放这个时间之后的死信（ISO 8601） */
  since?: string;
  /** 是否把 FAILED 也算进来（默认只重放 DEAD） */
  includeFailed?: boolean;
}

export interface ReplayResult {
  replayed: number;
  remaining: number;
  batchLimit: number;
  verdict: string;
}

/** 死信/失败行 */
interface FailedRow extends RowDataPacket {
  id: number;
  entity_type: string;
  retry_count: number;
  last_error: string | null;
}

export class CompensationService {
  constructor(
    private readonly es: EsClient,
    private readonly alerter: SyncAlerter
  ) {}

  /** 重放前的 ES 健康探测：红色直接拒绝，避免无效重放 */
  async preflight(): Promise<{ ok: boolean; reason: string }> {
    try {
      const health = await this.es.ping();
      if (health.status === 'red') {
        return { ok: false, reason: `ES 集群状态 red（${health.number_of_nodes} 节点）` };
      }
      return { ok: true, reason: `ES ${health.status}，${health.number_of_nodes} 节点` };
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
  }

  /** 有边界地重放死信 */
  async replay(options: ReplayOptions = {}): Promise<ReplayResult> {
    const limit = Math.min(Math.max(options.limit ?? 100, 1), 1000);
    const preflight = await this.preflight();
    if (!preflight.ok) {
      this.alerter.alert({
        level: 'WARN',
        event: 'replay_blocked',
        message: `补偿重放被阻止：${preflight.reason}`,
        detail: { preflight: preflight.reason }
      });
      return {
        replayed: 0,
        remaining: await this.countDead(options),
        batchLimit: limit,
        verdict: `未重放：ES 不可用（${preflight.reason}）`
      };
    }

    // 组装条件：默认只重放 DEAD；includeFailed 时把 FAILED 也纳入
    const statuses = options.includeFailed ? "('DEAD','FAILED')" : "('DEAD')";
    const conditions: string[] = [`status IN ${statuses}`];
    const params: Array<string | number> = [];
    if (options.entityType) {
      conditions.push('entity_type = ?');
      params.push(options.entityType);
    }
    if (options.since) {
      conditions.push('created_at >= ?');
      params.push(options.since);
    }
    const where = conditions.join(' AND ');

    // 先查出要重放的行（记录 last_error 供报告）
    const [rows] = await pool.query<FailedRow[]>(
      `SELECT id, entity_type, retry_count, last_error
         FROM search_outbox
        WHERE ${where}
        ORDER BY id ASC
        LIMIT ?`,
      [...params, limit]
    );
    if (rows.length === 0) {
      return { replayed: 0, remaining: 0, batchLimit: limit, verdict: '没有需要补偿的死信' };
    }

    const ids = rows.map((row) => row.id);
    const placeholders = ids.map(() => '?').join(',');
    const [update] = await pool.query(
      `UPDATE search_outbox
          SET status='PENDING', retry_count=0, last_error=NULL, next_retry_at=NULL, updated_at=NOW(3)
        WHERE id IN (${placeholders})`,
      ids
    );
    const replayed = (update as { affectedRows: number }).affectedRows;
    const remaining = await this.countDead(options);

    this.alerter.alert({
      level: 'INFO',
      event: 'replay_executed',
      message: `补偿重放 ${replayed} 条（剩余 ${remaining} 条）`,
      detail: { replayed, remaining, entityType: options.entityType ?? 'all' }
    });

    return {
      replayed,
      remaining,
      batchLimit: limit,
      verdict: `已重放 ${replayed} 条，剩余 ${remaining} 条；worker 将在 2s 内消费`
    };
  }

  /** 统计符合条件的死信数 */
  private async countDead(options: ReplayOptions): Promise<number> {
    const statuses = options.includeFailed ? "('DEAD','FAILED')" : "('DEAD')";
    const conditions: string[] = [`status IN ${statuses}`];
    const params: Array<string | number> = [];
    if (options.entityType) {
      conditions.push('entity_type = ?');
      params.push(options.entityType);
    }
    if (options.since) {
      conditions.push('created_at >= ?');
      params.push(options.since);
    }
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS n FROM search_outbox WHERE ${conditions.join(' AND ')}`,
      params
    );
    return Number(rows[0]?.n ?? 0);
  }

  /**
   * 事务校验：找出"业务写了但 outbox 没记"的时间窗。
   *
   * 做法：对比 sys_audit_log 的 ROUTE CREATE/UPDATE 次数与 search_outbox 的 route 事件数。
   * 两者应基本一致（审计日志还会记其它操作，所以只做趋势对比，不要求精确相等）。
   */
  async auditOutboxGap(): Promise<{
    auditWrites: number;
    outboxEvents: number;
    gap: number;
    verdict: string;
  }> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT
         (SELECT COUNT(*) FROM sys_audit_log
           WHERE resource_type='ROUTE' AND action IN ('CREATE','UPDATE')
             AND created_at >= DATE_SUB(NOW(), INTERVAL 1 DAY)) AS audit_writes,
         (SELECT COUNT(*) FROM search_outbox
           WHERE entity_type='route' AND created_at >= DATE_SUB(NOW(), INTERVAL 1 DAY)) AS outbox_events`
    );
    const auditWrites = Number(rows[0]?.audit_writes ?? 0);
    const outboxEvents = Number(rows[0]?.outbox_events ?? 0);
    const gap = auditWrites - outboxEvents;
    const verdict = gap > 5
      ? `近 24h 有 ${gap} 条业务写未产生 outbox 事件，疑似双写遗漏，请检查事务`
      : '双写事件数与业务写趋势一致';

    if (gap > 5) {
      this.alerter.alert({
        level: 'WARN',
        event: 'outbox_gap',
        message: verdict,
        detail: { auditWrites, outboxEvents, gap }
      });
    }
    return { auditWrites, outboxEvents, gap, verdict };
  }

  /** 清理已完成的 outbox（默认保留 7 天，避免无限增长） */
  async prune(days = 7): Promise<number> {
    const safeDays = Math.min(Math.max(days, 1), 90);
    const [result] = await pool.query(
      `DELETE FROM search_outbox
        WHERE status='DONE' AND updated_at < DATE_SUB(NOW(), INTERVAL ? DAY)
        LIMIT 10000`,
      [safeDays]
    );
    return (result as { affectedRows: number }).affectedRows;
  }
}
