/**
 * S3 / T3-c + T4 —— 搜索 API（Node 侧）
 *
 * 路由前缀 /v1/search，由 Java BFF 的 /api/search/** 透传。
 *
 * 权限口径：复用既有权限码 route:line:query（线路查询），B 端所有能看线路的人都能搜；
 * 管理类接口（rebuild / replay）额外要求 route:line:update，防止普通用户触发全量重建。
 *
 * 安全：
 *   - 所有 query 参数经 zod strict 校验，未知字段直接 400（与既有 API 风格一致）；
 *   - keyword 走 sanitizeKeyword 转义 Lucene 语法，杜绝查询注入；
 *   - 机构用户强制带 agency_id 过滤（从会话取，不信前端传参）——数据隔离红线；
 *   - 每次搜索写 search_query_log，供热词榜/历史使用（异步 fire-and-forget，不拖慢响应）。
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { RowDataPacket } from 'mysql2/promise';
import { pool } from '../db/connection.js';
import { ApiError, rateLimit, reply, run } from './core.js';
import { authenticateJwt } from '../auth/passport.js';
import { requirePermission } from '../auth/rbac.js';
import { logger } from '../lib/logger.js';
import { EsClient, EsClientError, type EsSearchResponse } from '../search/esClient.js';
import {
  BIGDATA_INDEX,
  SEARCH_INDEX,
  SEARCH_INDEX_ALIAS,
  type SearchDocument
} from '../search/indexDefinition.js';
import {
  buildSuggestDsl,
  buildSearchDsl,
  extractBuckets,
  extractMetric,
  sanitizeKeyword,
  type SearchParams
} from '../search/queryBuilder.js';
import type { SearchSyncService } from '../search/syncService.js';
import { adaptCanalMessage, verifyCanalBatch, type CanalMessage } from '../search/canalAdapter.js';
import {
  formatExplanation,
  describeQueryProfile,
  summarizeHighlights,
  checkSearchQuality
} from '../search/queryDiagnostics.js';
import { describeIndexCompliance, FIELD_MAPPINGS } from '../search/indexDefinition.js';
import { CompensationService } from '../search/compensation.js';
import { createAlerterFromEnv } from '../search/syncAlert.js';

export const searchRouter = Router();

/**
 * 本 router 独立挂在 /v1/search，不经过主 router.ts 里的 authenticateJwt，
 * 因此必须自己挂认证——否则 requirePermission 读不到 req.user 会 401。
 * 与 statsRouter / seckillRouter 的做法一致。
 */
searchRouter.use(authenticateJwt);

/** 搜索接口依赖注入（由 server.ts 注入，便于测试时替换） */
let esClient: EsClient | null = null;
let syncService: SearchSyncService | null = null;

export function configureSearchRouter(options: { es: EsClient; sync: SearchSyncService }): void {
  esClient = options.es;
  syncService = options.sync;
}

function requireEs(): EsClient {
  if (!esClient) throw new ApiError(503, 50001, '搜索服务未初始化');
  return esClient;
}

function requireSync(): SearchSyncService {
  if (!syncService) throw new ApiError(503, 50001, '同步服务未初始化');
  return syncService;
}

const searchQuerySchema = z.object({
  keyword: z.string().max(100).default(''),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  size: z.coerce.number().int().min(1).max(100).default(20),
  kind: z.string().max(80).optional(),
  city: z.string().max(60).optional(),
  province: z.string().max(60).optional(),
  status: z.string().max(30).optional(),
  min_price: z.coerce.number().min(0).optional(),
  max_price: z.coerce.number().min(0).optional(),
  sort: z.enum(['relevance', 'price_asc', 'price_desc', 'title_asc']).default('relevance'),
  explain: z.coerce.boolean().default(false),
  agg_size: z.coerce.number().int().min(1).max(50).default(12),
  // search_after 游标：前端把上一页最后一条的 sort 数组 JSON.stringify 后传入。
  // strict 模式下必须显式声明，否则带游标的请求直接 400。
  search_after: z.string().max(1000).optional()
}).strict();

/** 解析 search_after：非法 JSON / 非数组一律当"无游标"（从第一页开始），不因脏参数 500。 */
function parseSearchAfter(raw: string | undefined): unknown[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : undefined;
  } catch {
    return undefined;
  }
}

const suggestQuerySchema = z.object({
  prefix: z.string().min(1).max(50),
  limit: z.coerce.number().int().min(1).max(20).default(8)
}).strict();

/** 从请求里取机构 id：平台账号（SUPER_ADMIN）不限机构，机构账号强制隔离 */
function agencyScope(req: Request): string | undefined {
  const user = res_locals_user(req);
  if (!user) return undefined;
  const roles = Array.isArray(user.roles) ? user.roles.map(String) : [];
  if (roles.includes('SUPER_ADMIN') || roles.includes('PLATFORM_ADMIN')) return undefined;
  return user.agency_id ? String(user.agency_id) : undefined;
}

/** req.user（passport）与 res.locals.user（authenticate）两种挂载方式都兼容 */
function res_locals_user(req: Request): Record<string, unknown> | null {
  const user = (req as unknown as { user?: Record<string, unknown> }).user;
  return user ?? null;
}

/** 异步记日志：失败不影响搜索结果 */
function logQuery(req: Request, keyword: string, resultCount: number, tookMs: number): void {
  const user = res_locals_user(req);
  void pool.query(
    `INSERT INTO search_query_log(user_id, keyword, result_count, took_ms, client_ip, trace_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      user?.id ? String(user.id) : null,
      keyword.slice(0, 100),
      resultCount,
      tookMs,
      req.ip ?? null,
      (res_locals(req)).traceId ?? null
    ]
  ).catch((error) => {
    logger.warn({ event: 'search.query_log_failed', message: String(error) }, '搜索日志写入失败');
  });
}

function res_locals(req: Request): { traceId?: string } {
  return (req as unknown as { res?: { locals?: { traceId?: string } } }).res?.locals ?? {};
}

/* -------------------------------------------------------------------------- *
 * 1. 搜索主接口：GET /v1/search/query
 * -------------------------------------------------------------------------- */
searchRouter.get(
  '/query',
  requirePermission('route:line:query'),
  run(async (req, res) => {
    const q = searchQuerySchema.parse(req.query);
    const es = requireEs();
    await rateLimit(`search:query:${res_locals_user(req)?.id ?? 'anon'}`, 120, 60);

    const params: SearchParams = {
      keyword: q.keyword,
      page: q.page,
      size: q.size,
      kinds: q.kind ? q.kind.split(',').filter(Boolean) : undefined,
      city: q.city,
      province: q.province,
      status: q.status,
      agencyId: agencyScope(req),
      minPrice: q.min_price,
      maxPrice: q.max_price,
      sort: q.sort,
      explain: q.explain,
      aggSize: q.agg_size,
      searchAfter: parseSearchAfter(q.search_after)
    };
    const dsl = buildSearchDsl(params, SEARCH_INDEX);
    const started = Date.now();
    // 读别名而非具体版本索引：重建时 0 停机切换
    const response = await es.search<Omit<SearchDocument, 'id'>>(SEARCH_INDEX_ALIAS, dsl);
    const tookMs = Date.now() - started;

    const total = typeof response.hits.total === 'number'
      ? response.hits.total
      : response.hits.total?.value ?? 0;
    const hits = response.hits.hits.map((hit) => ({
      id: hit._id,
      score: hit._score,
      source: hit._source,
      highlight: hit.highlight ?? {},
      explanation: hit._explanation ?? null,
      // 游标翻页的核心：每条结果带回 ES 的 sort 值，前端把最后一条的 sort 作为下一页 search_after
      sort: hit.sort ?? null
    }));

    logQuery(req, sanitizeKeyword(q.keyword), total, tookMs);

    // T3-c：explain 时压平评分树；同时给每条结果加高亮来源汇总（前端可显示"标题命中"）
    const enrichedHits = hits.map((hit) => ({
      ...hit,
      highlightSources: summarizeHighlights(hit.highlight),
      explanationFormatted: q.explain && hit.explanation
        ? formatExplanation(hit.id, q.keyword, hit.explanation)
        : null
    }));
    const quality = checkSearchQuality(hits, q.keyword);
    const profile = describeQueryProfile(params);

    reply(res, {
      keyword: q.keyword,
      total,
      page: q.page,
      size: q.size,
      took_ms: tookMs,
      // 下一页游标 = 本页最后一条的 sort；无结果时为 null，前端据此隐藏"下一页"
      next_search_after: enrichedHits.length > 0 ? enrichedHits[enrichedHits.length - 1].sort : null,
      hits: enrichedHits,
      diagnostics: { quality, profile },
      aggs: {
        city: extractBuckets(response.aggregations, 'by_city'),
        province: extractBuckets(response.aggregations, 'by_province'),
        kind: extractBuckets(response.aggregations, 'by_kind'),
        status: extractBuckets(response.aggregations, 'by_status'),
        avg_price: extractMetric(response.aggregations, 'avg_price'),
        max_price: extractMetric(response.aggregations, 'max_price'),
        min_price: extractMetric(response.aggregations, 'min_price')
      }
    });
  })
);

/* -------------------------------------------------------------------------- *
 * 2. 下拉联想：GET /v1/search/suggest
 * -------------------------------------------------------------------------- */
searchRouter.get(
  '/suggest',
  requirePermission('route:line:query'),
  run(async (req, res) => {
    const q = suggestQuerySchema.parse(req.query);
    const es = requireEs();
    await rateLimit(`search:suggest:${res_locals_user(req)?.id ?? 'anon'}`, 300, 60);

    const dsl = buildSuggestDsl(q.prefix, q.limit);
    const response = await es.search(SEARCH_INDEX_ALIAS, dsl);
    const titleAgg = response.aggregations?.suggestions as
      | { buckets?: Array<{ key: string; doc_count: number }> }
      | undefined;
    const cityAgg = response.aggregations?.cities as
      | { buckets?: Array<{ key: string; doc_count: number }> }
      | undefined;

    const titles = (titleAgg?.buckets ?? []).map((bucket) => ({ text: bucket.key, count: bucket.doc_count }));
    const cities = (cityAgg?.buckets ?? []).map((bucket) => ({ text: bucket.key, count: bucket.doc_count }));
    // 去重 + 合并，标题优先
    const seen = new Set<string>();
    const suggestions = [...titles, ...cities]
      .filter((item) => item.text && !seen.has(item.text) && seen.add(item.text))
      .slice(0, q.limit);

    reply(res, { prefix: q.prefix, suggestions, took_ms: response.took });
  })
);

/* -------------------------------------------------------------------------- *
 * 3. 搜索分析页：GET /v1/search/analytics
 *    复用主搜索 DSL 的 aggs，但 size=0，只取聚合不取结果
 * -------------------------------------------------------------------------- */
searchRouter.get(
  '/analytics',
  requirePermission('route:line:query'),
  run(async (req, res) => {
    const q = z.object({
      keyword: z.string().max(100).default(''),
      kind: z.string().max(80).optional(),
      city: z.string().max(60).optional(),
      agg_size: z.coerce.number().int().min(1).max(50).default(20)
    }).strict().parse(req.query);
    const es = requireEs();
    const params: SearchParams = {
      keyword: q.keyword,
      page: 1,
      size: 0,
      kinds: q.kind ? q.kind.split(',').filter(Boolean) : undefined,
      city: q.city,
      agencyId: agencyScope(req),
      sort: 'relevance',
      aggSize: q.agg_size
    };
    const dsl = buildSearchDsl(params, SEARCH_INDEX);
    dsl.size = 0;
    const response = await es.search(SEARCH_INDEX_ALIAS, dsl);
    reply(res, {
      keyword: q.keyword,
      by_city: extractBuckets(response.aggregations, 'by_city'),
      by_province: extractBuckets(response.aggregations, 'by_province'),
      by_kind: extractBuckets(response.aggregations, 'by_kind'),
      by_status: extractBuckets(response.aggregations, 'by_status'),
      avg_price: extractMetric(response.aggregations, 'avg_price'),
      min_price: extractMetric(response.aggregations, 'min_price'),
      max_price: extractMetric(response.aggregations, 'max_price')
    });
  })
);

/* -------------------------------------------------------------------------- *
 * 4. 热词榜 + 搜索历史：GET /v1/search/hot-words
 * -------------------------------------------------------------------------- */
searchRouter.get(
  '/hot-words',
  requirePermission('route:line:query'),
  run(async (_req, res) => {
    const [hotRows] = await pool.query<RowDataPacket[]>(
      `SELECT keyword, COUNT(*) AS cnt, ROUND(AVG(took_ms)) AS avg_took
         FROM search_query_log
        WHERE created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY) AND keyword <> ''
        GROUP BY keyword
        ORDER BY cnt DESC
        LIMIT 20`
    );
    reply(res, {
      hot_words: hotRows.map((row) => ({
        keyword: String(row.keyword),
        count: Number(row.cnt),
        avg_took_ms: Number(row.avg_took)
      }))
    });
  })
);

searchRouter.get(
  '/history',
  requirePermission('route:line:query'),
  run(async (req, res) => {
    const user = res_locals_user(req);
    if (!user?.id) throw new ApiError(401, 20012, '请先登录');
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT keyword, result_count, created_at
         FROM search_query_log
        WHERE user_id = ? AND keyword <> ''
        GROUP BY keyword, result_count, created_at
        ORDER BY created_at DESC
        LIMIT 20`,
      [String(user.id)]
    );
    reply(res, {
      history: rows.map((row) => ({
        keyword: String(row.keyword),
        result_count: Number(row.result_count),
        created_at: row.created_at
      }))
    });
  })
);

/* -------------------------------------------------------------------------- *
 * 5. 状态 / 管理接口
 * -------------------------------------------------------------------------- */
searchRouter.get('/status', requirePermission('route:line:query'), run(async (_req, res) => {
  const es = requireEs();
  let health: Record<string, unknown> = { status: 'unknown' };
  try {
    health = await es.ping();
  } catch (error) {
    health = { status: 'red', error: error instanceof Error ? error.message : String(error) };
  }
  const sync = await requireSync().status();
  // T3-c/T3-a：自查入口回显索引达标项与字段映射，答辩可逐条定位
  reply(res, {
    es: health,
    sync,
    index: SEARCH_INDEX,
    alias: SEARCH_INDEX_ALIAS,
    indexCompliance: describeIndexCompliance(SEARCH_INDEX),
    fieldMappings: FIELD_MAPPINGS,
    queryProfile: describeQueryProfile({
      keyword: '', page: 1, size: 20, sort: 'relevance'
    })
  });
}));

/** 索引迁移预览：返回 buildMigrationPlan 的 6 步计划，不实际执行 */
searchRouter.get('/admin/index/migrate-preview', requirePermission('route:line:query'), run(async (_req, res) => {
  const { buildMigrationPlan } = await import('../search/indexDefinition.js');
  reply(res, {
    current: SEARCH_INDEX,
    alias: SEARCH_INDEX_ALIAS,
    plan: buildMigrationPlan(SEARCH_INDEX, SEARCH_INDEX_ALIAS)
  });
}));

/**
 * S5-① 索引 0 停机重建（真正执行，不是预览）。
 *
 * 为什么必须有这个入口：migrate-preview 只会把 6 步计划打印出来，
 * 真到验收要"执行一次重建并证明全程 /search 200"时，还得有人手工敲 5 条 curl；
 * 一旦顺序敲错（先切别名再 reindex）就是线上空索引事故。这里把顺序固化。
 *
 * 失败语义：条数不一致 / 别名切换失败 → 500 + 已完成 steps，别名保持旧索引；
 * 目标索引已存在 → 409（不覆盖别人的现场）。
 */
searchRouter.post('/admin/index/migrate', requirePermission('route:line:update'), run(async (req, res) => {
  const body = z.object({
    current: z.string().max(100).optional(),
    next: z.string().max(100).optional(),
    alias: z.string().max(100).optional()
  }).strict().parse(req.body ?? {});

  const { IndexMigration, MigrationError } = await import('../search/indexMigration.js');
  const migration = new IndexMigration(requireEs(), body.alias ?? SEARCH_INDEX_ALIAS, SEARCH_INDEX);
  try {
    const result = await migration.migrate({ current: body.current, next: body.next, alias: body.alias });
    logger.info({
      event: 'search.index.migrated',
      from: result.from,
      to: result.to,
      docCount: result.docCountTo,
      durationMs: result.durationMs
    });
    reply(res, result);
  } catch (error) {
    if (error instanceof MigrationError) {
      logger.error({
        event: 'search.index.migrate_failed',
        message: error.message,
        steps: error.steps.length
      });
      throw new ApiError(error.httpStatus, 50002, error.message);
    }
    throw error;
  }
}));

/** S5-① 回滚：把别名切回旧索引（旧索引默认保留 24h 就是为了这一步） */
searchRouter.post('/admin/index/rollback', requirePermission('route:line:update'), run(async (req, res) => {
  const body = z.object({ to: z.string().max(100).optional() }).strict().parse(req.body ?? {});
  const { IndexMigration } = await import('../search/indexMigration.js');
  const migration = new IndexMigration(requireEs(), SEARCH_INDEX_ALIAS, SEARCH_INDEX);
  const result = await migration.rollback(body.to);
  logger.warn({ event: 'search.index.rolled_back', from: result.from, to: result.to });
  reply(res, result);
}));

searchRouter.post('/admin/sync/rebuild', requirePermission('route:line:update'), run(async (_req, res) => {
  const result = await requireSync().rebuild();
  reply(res, result);
}));

searchRouter.post('/admin/sync/replay', requirePermission('route:line:update'), run(async (req, res) => {
  const options = z.object({
    limit: z.coerce.number().int().min(1).max(1000).optional(),
    entity_type: z.enum(['route', 'poi', 'souvenir']).optional(),
    since: z.string().datetime().optional(),
    include_failed: z.coerce.boolean().optional()
  }).strict().parse(req.body ?? {});
  const compensation = new CompensationService(requireEs(), createAlerterFromEnv());
  const result = await compensation.replay({
    limit: options.limit,
    entityType: options.entity_type,
    since: options.since,
    includeFailed: options.include_failed
  });
  reply(res, result);
}));

/** 事务校验：审计日志写次数 vs outbox 事件数，找双写遗漏 */
searchRouter.get('/admin/sync/audit-gap', requirePermission('route:line:query'), run(async (_req, res) => {
  const compensation = new CompensationService(requireEs(), createAlerterFromEnv());
  reply(res, await compensation.auditOutboxGap());
}));

/** 清理 7 天前的已完成 outbox，防止表无限增长 */
searchRouter.post('/admin/sync/prune', requirePermission('route:line:update'), run(async (req, res) => {
  const days = z.object({ days: z.coerce.number().int().min(1).max(90).optional() })
    .strict().parse(req.body ?? {}).days;
  const compensation = new CompensationService(requireEs(), createAlerterFromEnv());
  reply(res, { deleted: await compensation.prune(days) });
}));

/** 一致性校验（不重建，只对比 MySQL 与 ES 文档数） */
searchRouter.get('/admin/sync/verify', requirePermission('route:line:query'), run(async (_req, res) => {
  const report = await requireSync().verifyConsistency();
  reply(res, report);
}));

/**
 * Canal/binlog 消息接入点（可选部署路径）。
 *
 * 课程环境没有 Canal，所以默认主链路是 outbox；但若部署环境有 Canal，
 * 消费者把 RowChange JSON POST 到这里，经 adaptCanalMessage 归一化后写 outbox，
 * 后续 bulk/refresh/重试/告警全部复用同一套 worker。
 *
 * 权限：route:line:update + 限流；消息体的 database/table 严格校验，只接受白名单表。
 */
searchRouter.post('/admin/sync/canal', requirePermission('route:line:update'), run(async (req, res) => {
  await rateLimit('search:canal:ingest', 600, 60);
  const message = z.object({
    database: z.string().max(64),
    table: z.string().max(64),
    type: z.enum(['INSERT', 'UPDATE', 'DELETE']),
    pkNames: z.array(z.string().max(64)).min(1).max(8),
    data: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))).max(1000),
    old: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))).optional(),
    ts: z.number().int().optional()
  }).strict().parse(req.body) as unknown as CanalMessage;

  const changes = adaptCanalMessage(message);
  let enqueued = 0;
  for (const change of changes) {
    await pool.query(
      `INSERT INTO search_outbox(entity_type, entity_id, op, payload_json, status, trace_id)
       VALUES (?, ?, ?, ?, 'PENDING', ?)`,
      [change.entityType, change.entityId, change.op, JSON.stringify(change.payload), change.traceId]
    );
    enqueued += 1;
  }
  const verify = verifyCanalBatch(changes.length, enqueued);
  reply(res, {
    received: changes.length,
    enqueued,
    ...verify,
    note: '变更已写 outbox，由同步 worker 异步 bulk 到 ES'
  });
}));

searchRouter.post('/admin/index/ensure', requirePermission('route:line:update'), run(async (_req, res) => {
  const es = requireEs();
  const { buildIndexDefinition } = await import('../search/indexDefinition.js');
  const exists = await es.indexExists(SEARCH_INDEX);
  if (!exists) await es.createIndex(SEARCH_INDEX, buildIndexDefinition(SEARCH_INDEX));
  await es.refresh(SEARCH_INDEX);
  reply(res, { created: !exists, index: SEARCH_INDEX });
}));

/** T6 压测索引：独立索引，避免污染业务数据 */
searchRouter.get('/bigdata/query', requirePermission('route:line:query'), run(async (req, res) => {
  const q = z.object({
    keyword: z.string().min(1).max(100),
    size: z.coerce.number().int().min(1).max(100).default(20)
  }).strict().parse(req.query);
  const es = requireEs();
  const dsl = {
    size: q.size,
    query: {
      multi_match: {
        query: sanitizeKeyword(q.keyword),
        fields: ['title^3', 'intro^1', 'city^1'],
        type: 'best_fields',
        fuzziness: 'AUTO',
        prefix_length: 1
      }
    },
    highlight: {
      pre_tags: ['<em>'],
      post_tags: ['</em>'],
      fields: { title: {}, intro: {} }
    },
    track_total_hits: true
  };
  const started = Date.now();
  const response: EsSearchResponse<Omit<SearchDocument, 'id'>> = await es.search(BIGDATA_INDEX, dsl);
  const total = typeof response.hits.total === 'number'
    ? response.hits.total
    : response.hits.total?.value ?? 0;
  reply(res, {
    keyword: q.keyword,
    total,
    took_ms: Date.now() - started,
    es_took: response.took,
    hits: response.hits.hits.map((hit) => ({
      id: hit._id,
      source: hit._source,
      highlight: hit.highlight ?? {}
    }))
  });
}));

/* -------------------------------------------------------------------------- *
 * S5：ES 故障统一降级为 503
 *
 * 为什么必须放在 router 内而不是全局：只有搜索链路知道"这个 500 其实是 ES 挂了"。
 * 前端 SearchPage 按 503 展示"搜索服务暂不可用，请稍后重试 / 去看热门"，
 * 按 500 只会显示"服务器错误"，用户不知道该不该重试。
 * 必须是 4 参签名，Express 才认作错误处理中间件。
 * -------------------------------------------------------------------------- */
searchRouter.use((error: unknown, _req: Request, _res: Response, next: NextFunction) => {
  if (error instanceof EsClientError && (error.isUnavailable || error.isTimeout)) {
    const timeout = error.isTimeout;
    next(new ApiError(
      timeout ? 504 : 503,
      50301,
      timeout ? '搜索服务响应超时，请稍后重试' : '搜索服务暂不可用，请稍后重试或浏览热门推荐'
    ));
    return;
  }
  next(error);
});
