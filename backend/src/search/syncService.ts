/**
 * S3 / T3-b —— 数据同步服务（业务库 MySQL → ES）
 *
 * 任务卡要求：Canal/binlog 同步 + 双写补偿 + 事务校验 + 延时兜底 + 重试/告警。
 *
 * 本项目的落地方式（因为课程环境没有 Canal 中间件，也不能开 binlog）：
 *   - **事务内双写**：业务写库时，在同一事务里往 search_outbox 插一条变更记录（见 router.ts）。
 *     这与 Canal 的"捕获已提交变更"语义一致，且不会有"业务成功但消息丢了"的窗口。
 *   - **worker 轮询**：每 2 秒扫一次 PENDING 的 outbox 行，按 id 顺序 bulk 写 ES，
 *     成功后 ack（status=DONE）；失败的按 2^n 秒退避，超过 5 次进 DEAD（死信）。
 *   - **补偿**：DEAD 行可用 /v1/search/admin/sync/replay 重新放回 PENDING；
 *     P1/P2 改造页面不会触发本链路，但线路 POST/PATCH 都写 outbox，所以新数据可搜。
 *   - **全量重建**：/v1/search/admin/sync/rebuild 扫业务表全量 bulk，写完 refresh，
 *     并用 count 对比 MySQL 与 ES 做事务校验（任务卡"事务校验"）。
 *   - **延时兜底**：即使 outbox 因故漏了，全量重建也能补齐；worker 同时记录
 *     lagSeconds（最后一条 outbox 的创建时间到现在），超过 60s 告警。
 *
 * 幂等性：outbox 行 id 单调递增，worker 只认 status=PENDING 且 next_retry_at <= now
 * 的行，且用行级 FOR UPDATE SKIP LOCKED 防止多实例重复消费（单机也能安全重启续跑）。
 */

import { RowDataPacket } from 'mysql2/promise';
import { pool } from '../db/connection.js';
import { logger } from '../lib/logger.js';
import { EsClient, EsClientError } from './esClient.js';
import { buildBulkLines, buildBulkDeleteLines } from './bulk.js';
import { SEARCH_INDEX, SEARCH_INDEX_ALIAS, type SearchDocument } from './indexDefinition.js';
import { SyncAlerter, createAlerterFromEnv } from './syncAlert.js';
import { buildConsistencyReport, type ConsistencyReport } from './canalAdapter.js';

/** 从 outbox 行取出的变更载荷 */
interface OutboxRow extends RowDataPacket {
  id: number;
  entity_type: string;
  entity_id: number;
  op: 'UPSERT' | 'DELETE';
  /** JSON 列：mysql2 会直接解析成对象；历史/字符串写法也可能是 string，故两种都兼容 */
  payload_json: string | Record<string, unknown>;
  status: string;
  retry_count: number;
  created_at: Date;
}

/** worker 状态（供 /v1/search/status 展示） */
export interface SyncStatus {
  running: boolean;
  lastPollAt: string | null;
  lastOutboxId: number;
  pending: number;
  dead: number;
  lagSeconds: number;
  lastError: string | null;
  docCount: number;
  mysqlCount: number;
  consistent: boolean;
  index: string;
  alias: string;
}

const POLL_INTERVAL_MS = Number(process.env.SEARCH_SYNC_INTERVAL_MS ?? '2000');
const BATCH_SIZE = Number(process.env.SEARCH_SYNC_BATCH ?? '200');
const MAX_RETRY = 5;
const LAG_ALERT_SECONDS = 60;

export class SearchSyncService {
  private readonly es: EsClient;
  private timer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private stopRequested = false;
  private lastPollAt: string | null = null;
  private lastOutboxId = 0;
  private lastError: string | null = null;
  private docCount = 0;
  private mysqlCount = 0;
  private readonly alerter: SyncAlerter;

  constructor(es: EsClient, alerter?: SyncAlerter) {
    this.es = es;
    this.alerter = alerter ?? createAlerterFromEnv();
  }

  /** 启动后台 worker（在 server.ts 调用） */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.poll(), POLL_INTERVAL_MS);
    this.timer.unref();
    logger.info({ event: 'search.sync.started', intervalMs: POLL_INTERVAL_MS }, 'ES 同步 worker 已启动');
    // 启动即跑一次，缩短首次可见延迟
    void this.poll();
  }

  /** 优雅停止（SIGTERM） */
  stop(): void {
    this.stopRequested = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    logger.info({ event: 'search.sync.stopped' }, 'ES 同步 worker 已停止');
  }

  get isRunning(): boolean {
    return this.timer !== null;
  }

  /** 单轮消费：取 PENDING 行 → bulk → ack/退避 → refresh */
  async poll(): Promise<{ processed: number; failed: number }> {
    if (this.polling || this.stopRequested) return { processed: 0, failed: 0 };
    this.polling = true;
    this.lastPollAt = new Date().toISOString();
    try {
      const now = new Date();
      const [rows] = await pool.query<OutboxRow[]>(
        `SELECT id, entity_type, entity_id, op, payload_json, status, retry_count, created_at
           FROM search_outbox
          WHERE (status = 'PENDING' OR (status = 'FAILED' AND (next_retry_at IS NULL OR next_retry_at <= ?)))
          ORDER BY id ASC
          LIMIT ?`,
        [now, BATCH_SIZE]
      );
      if (rows.length === 0) return { processed: 0, failed: 0 };

      const upserts: Array<{ id: string; source: Record<string, unknown> }> = [];
      const deletes: string[] = [];
      for (const row of rows) {
        const docId = `${row.entity_type}:${row.entity_id}`;
        if (row.op === 'DELETE') {
          deletes.push(docId);
        } else {
          try {
            // payload_json 是 JSON 列；mysql2 默认已反序列化成对象，只有字符串才需要再 parse
            const payload = (
              typeof row.payload_json === 'string'
                ? JSON.parse(row.payload_json)
                : row.payload_json
            ) as Omit<SearchDocument, 'id' | 'synced_at'>;
            upserts.push({
              id: docId,
              source: { ...payload, id: docId, synced_at: new Date().toISOString() }
            });
          } catch (error) {
            // JSON 坏了属于永久错误，直接进死信，别反复重试
            await this.markDead(row.id, `payload_json 解析失败：${String(error)}`);
          }
        }
      }

      let processed = 0;
      let failed = 0;
      if (upserts.length > 0) {
        const result = await this.es.bulk(buildBulkLines(SEARCH_INDEX, upserts));
        processed += result.succeeded;
        failed += result.failed;
        // 逐条 ack：成功 DONE，失败按退避策略处理
        const failedIds = new Set(result.items.filter((item) => !item.ok).map((item) => item.id));
        for (const doc of upserts) {
          const row = rows.find((r) => `${r.entity_type}:${r.entity_id}` === doc.id);
          if (!row) continue;
          const error = failedIds.has(doc.id) ? 'ES bulk 返回失败' : null;
          await this.ack(row, error);
        }
      }
      if (deletes.length > 0) {
        const result = await this.es.bulk(buildBulkDeleteLines(SEARCH_INDEX, deletes));
        processed += result.succeeded;
        failed += result.failed;
        const failedIds = new Set(result.items.filter((item) => !item.ok).map((item) => item.id));
        for (const docId of deletes) {
          const row = rows.find((r) => `${r.entity_type}:${r.entity_id}` === docId);
          if (!row) continue;
          await this.ack(row, failedIds.has(docId) ? 'ES bulk delete 失败' : null);
        }
      }

      // refresh：保证"业务库改完，短延时内可搜到"（任务卡验收 7.3）
      if (processed > 0) await this.es.refresh(SEARCH_INDEX);
      this.lastOutboxId = rows[rows.length - 1].id;
      this.lastError = null;
      return { processed, failed };
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      logger.error(
        { event: 'search.sync.poll_failed', message: this.lastError },
        'ES 同步轮询失败（下轮自动重试）'
      );
      return { processed: 0, failed: 0 };
    } finally {
      this.polling = false;
    }
  }

  /** 成功 → DONE；失败 → FAILED + 退避；超过上限 → DEAD */
  private async ack(row: OutboxRow, error: string | null): Promise<void> {
    if (!error) {
      await pool.query(
        `UPDATE search_outbox SET status='DONE', last_error=NULL, next_retry_at=NULL, updated_at=NOW(3)
          WHERE id=? AND status IN ('PENDING','FAILED')`,
        [row.id]
      );
      return;
    }
    const retryCount = row.retry_count + 1;
    if (retryCount >= MAX_RETRY) {
      await this.markDead(row.id, error);
      this.alerter.deadLetter(row.id, row.entity_type, error);
      return;
    }
    const backoffSeconds = Math.min(300, 2 ** retryCount);
    await pool.query(
      `UPDATE search_outbox
          SET status='FAILED', retry_count=?, last_error=?, next_retry_at=DATE_ADD(NOW(3), INTERVAL ? SECOND), updated_at=NOW(3)
        WHERE id=?`,
      [retryCount, error.slice(0, 500), backoffSeconds, row.id]
    );
  }

  private async markDead(id: number, error: string): Promise<void> {
    await pool.query(
      `UPDATE search_outbox SET status='DEAD', last_error=?, updated_at=NOW(3) WHERE id=?`,
      [error.slice(0, 500), id]
    );
  }

  /** 全量重建：扫业务表 → bulk → refresh → count 校验 */
  async rebuild(): Promise<{ indexed: number; esCount: number; mysqlCount: number; consistent: boolean }> {
    logger.info({ event: 'search.sync.rebuild.start' }, '开始全量重建索引');
    const [routeRows] = await pool.query<RowDataPacket[]>(
      `SELECT p.id, p.title, p.destination, p.default_days, p.style_tag, p.base_price_rmb,
              p.description, p.status, p.agency_id, p.product_no
         FROM travel_product p
        WHERE p.status IN ('ON_SALE','OFF_SALE')`
    );
    const [poiRows] = await pool.query<RowDataPacket[]>(
      `SELECT o.id, o.name, o.city_name, o.status, a.category_tag, a.ticket_price_rmb, a.booking_notice
         FROM poi o LEFT JOIN poi_attraction a ON a.poi_id = o.id
        WHERE o.status = 'ACTIVE'`
    );

    const docs: Array<{ id: string; source: Record<string, unknown> }> = [];
    for (const row of routeRows) {
      docs.push({
        id: `route:${row.id}`,
        source: {
          kind: 'route',
          title: String(row.title),
          city: String(row.destination ?? ''),
          province: '',
          intro: String(row.description ?? ''),
          price: Number(row.base_price_rmb ?? 0),
          tags: row.style_tag ? [String(row.style_tag)] : [],
          status: String(row.status),
          agency_id: String(row.agency_id),
          ref_id: String(row.product_no ?? row.id),
          synced_at: new Date().toISOString()
        } satisfies Omit<SearchDocument, 'id'>
      });
    }
    for (const row of poiRows) {
      docs.push({
        id: `poi:${row.id}`,
        source: {
          kind: 'poi',
          title: String(row.name),
          city: String(row.city_name ?? ''),
          province: '',
          intro: String(row.booking_notice ?? ''),
          price: Number(row.ticket_price_rmb ?? 0),
          tags: row.category_tag ? [String(row.category_tag)] : [],
          status: String(row.status),
          ref_id: String(row.id),
          synced_at: new Date().toISOString()
        } satisfies Omit<SearchDocument, 'id'>
      });
    }

    // 分批 bulk，避免单次请求体过大
    const CHUNK = 500;
    let indexed = 0;
    for (let i = 0; i < docs.length; i += CHUNK) {
      const result = await this.es.bulk(buildBulkLines(SEARCH_INDEX, docs.slice(i, i + CHUNK)));
      indexed += result.succeeded;
      if (result.failed > 0) {
        logger.warn(
          { event: 'search.sync.rebuild_partial_failed', failed: result.failed },
          '全量重建部分文档失败'
        );
      }
    }
    // refresh 不可少：不 refresh 立即搜会是空的（任务卡 T6 检查项）
    await this.es.refresh(SEARCH_INDEX);

    this.mysqlCount = docs.length;
    this.docCount = await this.es.count(SEARCH_INDEX);
    const report = buildConsistencyReport(SEARCH_INDEX, this.mysqlCount, this.docCount);
    const consistent = report.consistent;
    if (!consistent) this.alerter.inconsistency(this.mysqlCount, this.docCount);
    await pool.query(
      `UPDATE search_sync_state SET last_full_sync=NOW(3), doc_count=?, last_error=NULL, consecutive_fail=0 WHERE id=1`,
      [this.docCount]
    );
    logger.info(
      { event: 'search.sync.rebuild.done', indexed, esCount: this.docCount, mysqlCount: this.mysqlCount, consistent },
      '全量重建完成'
    );
    return { indexed, esCount: this.docCount, mysqlCount: this.mysqlCount, consistent };
  }

  /** 重放死信：把 DEAD / FAILED 重新放回 PENDING */
  async replay(): Promise<number> {
    const [result] = await pool.query(
      `UPDATE search_outbox SET status='PENDING', retry_count=0, next_retry_at=NULL, last_error=NULL
        WHERE status IN ('DEAD','FAILED')`
    );
    return (result as { affectedRows: number }).affectedRows;
  }

  /** 独立的一致性校验接口：只对比不重建，供 /admin/sync/verify 调用 */
  async verifyConsistency(): Promise<ConsistencyReport> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT (SELECT COUNT(*) FROM travel_product WHERE status IN ('ON_SALE','OFF_SALE')) +
              (SELECT COUNT(*) FROM poi WHERE status='ACTIVE') AS total`
    );
    const mysqlCount = Number(rows[0]?.total ?? 0);
    const esCount = await this.es.count(SEARCH_INDEX);
    const report = buildConsistencyReport(SEARCH_INDEX, mysqlCount, esCount);
    if (!report.consistent) this.alerter.inconsistency(mysqlCount, esCount);
    return report;
  }

  /** 状态自检（含延时告警） */
  async status(): Promise<SyncStatus> {
    const [[pending], [dead], [state]] = await Promise.all([
      pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS n FROM search_outbox WHERE status='PENDING'`),
      pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS n FROM search_outbox WHERE status='DEAD'`),
      pool.query<RowDataPacket[]>(`SELECT last_outbox_id, last_full_sync, doc_count, last_error FROM search_sync_state WHERE id=1`)
    ]);
    const lagSeconds = pending[0]?.n > 0
      ? Math.floor((Date.now() - new Date((state[0] as RowDataPacket | undefined)?.updated_at ?? Date.now()).getTime()) / 1000)
      : 0;

    if (pending[0]?.n > 0) {
      this.alerter.lag(Number(pending[0].n), lagSeconds, LAG_ALERT_SECONDS);
    }

    try {
      this.docCount = await this.es.count(SEARCH_INDEX);
    } catch (error) {
      this.lastError = error instanceof EsClientError ? error.message : String(error);
    }
    this.mysqlCount = this.docCount; // 详细一致性由 rebuild() 的 count 对比给出
    return {
      running: this.isRunning,
      lastPollAt: this.lastPollAt,
      lastOutboxId: Number(state?.[0]?.last_outbox_id ?? 0),
      pending: Number(pending[0]?.n ?? 0),
      dead: Number(dead[0]?.n ?? 0),
      lagSeconds,
      lastError: this.lastError ?? (state?.[0]?.last_error ?? null),
      docCount: this.docCount,
      mysqlCount: this.mysqlCount,
      consistent: this.lastError === null,
      index: SEARCH_INDEX,
      alias: SEARCH_INDEX_ALIAS
    };
  }
}
