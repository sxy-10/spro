/**
 * S3 / T3-a —— Elasticsearch REST 客户端（纯 fetch 实现，不引入额外 npm 依赖）
 *
 * 为什么不用 @elastic/elasticsearch 官方客户端：
 *   1. 课程环境离线/半离线，backend 的 node_modules 已固化；新增依赖会破坏 `npm ci` 的可复现性；
 *   2. ES 的 HTTP API 本身足够稳定，搜索 DSL 用 JSON 拼装反而更直观、便于答辩时逐行定位；
 *   3. fetch 是 Node 18+ 内置能力，本项目 Node 20/22 均满足。
 *
 * 职责边界（对应任务卡 T3-a / T3-e）：
 *   - 连接管理：基址、超时、API Key / Basic 可选鉴权、健康检查；
 *   - 索引管理：create / exists / delete / reindex / alias / refresh / mapping；
 *   - 写入：single / bulk（bulk 是 T6 百万数据的核心）；
 *   - 查询：search / explain / count / terms 聚合由调用方拼 DSL，这里只负责运输与错误翻译。
 *
 * 关键约定：
 *   - **写后必须 refresh**（任务卡 T6 检查项）：bulk 之后调用 refresh()，保证"导完立刻能搜到"。
 *   - bulk 的 NDJSON 每行必须独立成行，末尾必须有换行符，否则 ES 报 "Malformed action/metadata line"。
 *   - 所有错误统一抛 EsClientError，带 status + ES 原始 error 类型，便于上层区分 404/超时/映射冲突。
 */

import { logger } from '../lib/logger.js';

/** ES 客户端配置（从环境变量读，dev/prod 隔离见 T3-e） */
export interface EsClientOptions {
  /** ES 基址，例如 http://127.0.0.1:9200 */
  node: string;
  /** 请求超时毫秒 */
  timeoutMs?: number;
  /**
   * 长任务超时毫秒（_reindex / _delete_by_query 这类同步等待型接口）。
   * 默认 8000 的普通超时对十万级以上 reindex 必然不够，实测 20 万条就会 408。
   */
  longTimeoutMs?: number;
  /** 可选：Cloud ID / API Key，生产用 */
  apiKey?: string;
  /** 用户名（Basic 鉴权） */
  username?: string;
  /** 密码（Basic 鉴权） */
  password?: string;
}

/** ES 返回的统一错误，含 HTTP 状态与 ES 错误类型 */
export class EsClientError extends Error {
  readonly status: number;
  readonly esType: string | null;
  readonly reason: string | null;

  constructor(message: string, status: number, esType: string | null = null, reason: string | null = null) {
    super(message);
    this.name = 'EsClientError';
    this.status = status;
    this.esType = esType;
    this.reason = reason;
  }

  get isNotFound(): boolean {
    return this.status === 404;
  }

  get isTimeout(): boolean {
    return this.status === 408 || this.status === 504;
  }

  get isUnavailable(): boolean {
    return this.status === 0 || this.status >= 502;
  }
}

/** bulk 单项结果 */
export interface BulkItemResult {
  ok: boolean;
  op: 'index' | 'create' | 'update' | 'delete';
  id: string;
  status: number;
  error?: string;
}

/** bulk 汇总结果 */
export interface BulkResult {
  took: number;
  errors: boolean;
  total: number;
  succeeded: number;
  failed: number;
  items: BulkItemResult[];
}

/** 通用 ES 响应（足够覆盖本项目用到的字段） */
export interface EsSearchResponse<T = Record<string, unknown>> {
  took: number;
  timed_out: boolean;
  hits: {
    total: { value: number; relation: string } | number;
    max_score: number | null;
    hits: Array<{
      _index: string;
      _id: string;
      _score: number | null;
      _source: T;
      highlight?: Record<string, string[]>;
      _explanation?: unknown;
      sort?: unknown[];
    }>;
  };
  aggregations?: Record<string, unknown>;
  suggest?: Record<string, unknown>;
  shards?: { total: number; successful: number; failed: number };
}

// bulk 构造器拆到 bulk.ts（纯函数，便于离线单元测试）；这里 re-export 保持向后兼容
export { buildBulkLines, buildBulkDeleteLines } from './bulk.js';

/**
 * ES REST 客户端。
 *
 * 与 NodeApiClient / InternalApiClient 的设计一致：一个出口、统一剥包络、统一错误翻译。
 * 区别是 ES 的响应**不是** {code,message,data} 包络，所以这里直接返回原始 JSON。
 */
export class EsClient {
  private readonly node: string;
  private readonly timeoutMs: number;
  private readonly longTimeoutMs: number;
  private readonly headers: Record<string, string>;

  constructor(options: EsClientOptions) {
    this.node = options.node.replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.longTimeoutMs = options.longTimeoutMs ?? 600000;
    this.headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
    if (options.apiKey) {
      this.headers.Authorization = `ApiKey ${options.apiKey}`;
    } else if (options.username && options.password) {
      const token = Buffer.from(`${options.username}:${options.password}`).toString('base64');
      this.headers.Authorization = `Basic ${token}`;
    }
  }

  /** 健康探测：用于 /v1/search/status 与 worker 启动自检 */
  async ping(): Promise<{ cluster_name: string; status: string; number_of_nodes: number }> {
    const body = await this.request<{ cluster_name: string; status: string; number_of_nodes: number }>(
      'GET',
      '/_cluster/health'
    );
    return body;
  }

  /** 索引是否存在（404 返回 false，其余错误照常抛出） */
  async indexExists(index: string): Promise<boolean> {
    try {
      await this.request('HEAD', `/${encodeURIComponent(index)}`);
      return true;
    } catch (error) {
      if (error instanceof EsClientError && error.status === 404) return false;
      throw error;
    }
  }

  /** 创建索引（mapping / settings 由 indexDefinition 提供） */
  async createIndex(index: string, definition: Record<string, unknown>): Promise<void> {
    await this.request('PUT', `/${encodeURIComponent(index)}`, definition);
  }

  /** 删除索引（用于重建前的清理；生产建议用 alias 切换，见 reindex） */
  async deleteIndex(index: string): Promise<void> {
    await this.request('DELETE', `/${encodeURIComponent(index)}`);
  }

  /** 取 mapping（自查/验收时用来证明 ik_max_word 生效） */
  async getMapping(index: string): Promise<Record<string, unknown>> {
    return this.request('GET', `/${encodeURIComponent(index)}/_mapping`);
  }

  /** 刷新：让 bulk 写入立刻可查。T6 检查项「refresh 不可少」。 */
  async refresh(index?: string): Promise<void> {
    const path = index ? `/${encodeURIComponent(index)}/_refresh` : '/_all/_refresh';
    await this.request('POST', path);
  }

  /** 单条写入 */
  async indexDocument(index: string, id: string, source: Record<string, unknown>): Promise<void> {
    await this.request('PUT', `/${encodeURIComponent(index)}/_doc/${encodeURIComponent(id)}`, source);
  }

  /** 单条删除 */
  async deleteDocument(index: string, id: string): Promise<void> {
    try {
      await this.request('DELETE', `/${encodeURIComponent(index)}/_doc/${encodeURIComponent(id)}`);
    } catch (error) {
      // 删除幂等：文档本来就不存在时也算成功
      if (!(error instanceof EsClientError && error.status === 404)) throw error;
    }
  }

  /** 按 id 取文档源（补偿任务用） */
  async getDocument<T = Record<string, unknown>>(index: string, id: string): Promise<T | null> {
    try {
      const response = await this.request<{ _source: T }>(
        'GET',
        `/${encodeURIComponent(index)}/_doc/${encodeURIComponent(id)}`
      );
      return response._source;
    } catch (error) {
      if (error instanceof EsClientError && error.status === 404) return null;
      throw error;
    }
  }

  /**
   * bulk 批量写入。
   *
   * @param ndjson 由 buildBulkLines / buildBulkDeleteLines 生成，末尾必须有换行
   */
  async bulk(ndjson: string): Promise<BulkResult> {
    const response = await this.request<{
      took: number;
      errors: boolean;
      items: Array<Record<string, { _id: string; status: number; error?: { type?: string; reason?: string } }>>;
    }>('POST', '/_bulk', ndjson, 'application/x-ndjson');

    const items: BulkItemResult[] = [];
    for (const entry of response.items) {
      const op = Object.keys(entry)[0] as BulkItemResult['op'];
      const detail = entry[op];
      items.push({
        ok: detail.status >= 200 && detail.status < 300,
        op,
        id: detail._id,
        status: detail.status,
        error: detail.error ? `${detail.error.type ?? 'error'}: ${detail.error.reason ?? ''}` : undefined
      });
    }
    const failed = items.filter((item) => !item.ok);
    return {
      took: response.took,
      errors: response.errors,
      total: items.length,
      succeeded: items.length - failed.length,
      failed: failed.length,
      items
    };
  }

  /** 执行搜索 DSL */
  async search<T = Record<string, unknown>>(
    index: string | string[],
    dsl: Record<string, unknown>
  ): Promise<EsSearchResponse<T>> {
    const target = Array.isArray(index) ? index.map(encodeURIComponent).join(',') : encodeURIComponent(index);
    return this.request('POST', `/${target}/_search`, dsl);
  }

  /** 评分明细（任务卡 T3-c 的 explain 参数） */
  async explain(
    index: string,
    id: string,
    dsl: Record<string, unknown>
  ): Promise<{ matched: boolean; explanation: unknown }> {
    return this.request('POST', `/${encodeURIComponent(index)}/_explain/${encodeURIComponent(id)}`, dsl);
  }

  /** 文档总数（一致性校验用：MySQL count vs ES count） */
  async count(index: string, query?: Record<string, unknown>): Promise<number> {
    const dsl = query ? { query } : {};
    const response = await this.request<{ count: number }>(
      'POST',
      `/${encodeURIComponent(index)}/_count`,
      dsl
    );
    return response.count;
  }

  /** 官方 reindex API：从一个索引搬到另一个索引（T3-e 索引版本迁移） */
  async reindex(from: string, to: string, batchSize = 2000): Promise<{ total: number; took: number }> {
    // 同步等待型接口：用长超时，否则十万级以上文档会被客户端 8s 超时打断（实测 20 万条即 408）
    const response = await this.request<{ total: number; took: number }>(
      'POST',
      '/_reindex?wait_for_completion=true',
      {
        source: { index: from, size: batchSize },
        dest: { index: to, op_type: 'index' }
      },
      'application/json',
      this.longTimeoutMs
    );
    return response;
  }

  /** 别名当前指向哪些物理索引（404 / 未绑定时返回空数组） */
  async getAliasIndices(alias: string): Promise<string[]> {
    try {
      const response = await this.request<Record<string, unknown>>(
        'GET',
        `/_alias/${encodeURIComponent(alias)}`
      );
      return Object.keys(response);
    } catch (error) {
      if (error instanceof EsClientError && error.status === 404) return [];
      throw error;
    }
  }

  /**
   * 给索引绑别名（0 停机切换：写完新索引 → 把别名指过去）。
   *
   * 先查出别名当前指向的索引再逐个 remove，而不是 `remove: { index: '*' }`：
   * 通配符在部分 ES 版本/安全插件下会被拒绝，一旦 remove 失败整个 _aliases 调用回滚，
   * 迁移就卡在最后一步。显式列索引的行为是确定的。
   */
  async switchAlias(alias: string, index: string): Promise<void> {
    const current = await this.getAliasIndices(alias);
    const actions: Array<Record<string, { index: string; alias: string }>> = current
      .filter((name) => name !== index)
      .map((name) => ({ remove: { index: name, alias } }));
    actions.push({ add: { index, alias } });
    await this.request('POST', '/_aliases', { actions });
  }

  /** 按条件删除（仅用于压测数据清理；业务数据删除走 outbox 的 DELETE） */
  async deleteByQuery(index: string, query: Record<string, unknown>): Promise<number> {
    const response = await this.request<{ deleted: number }>(
      'POST',
      `/${encodeURIComponent(index)}/_delete_by_query?refresh=true`,
      { query, conflicts: 'proceed' }
    );
    return response.deleted;
  }

  /** 底层请求：统一超时、状态翻译、错误日志 */
  private async request<T>(
    method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
    contentType = 'application/json',
    timeoutMs = this.timeoutMs
  ): Promise<T> {
    const url = `${this.node}${path}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const started = Date.now();
    try {
      const response = await fetch(url, {
        method,
        redirect: 'error',
        headers: { ...this.headers, 'Content-Type': contentType },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
        signal: controller.signal
      });
      const text = await response.text();
      const took = Date.now() - started;

      if (!response.ok) {
        let esType: string | null = null;
        let reason: string | null = null;
        if (text) {
          try {
            const parsed = JSON.parse(text) as { error?: { type?: string; reason?: string; root_cause?: Array<{ type?: string; reason?: string }> } };
            esType = parsed.error?.type ?? parsed.error?.root_cause?.[0]?.type ?? null;
            reason = parsed.error?.reason ?? parsed.error?.root_cause?.[0]?.reason ?? null;
          } catch {
            reason = text.slice(0, 300);
          }
        }
        logger.warn(
          { event: 'es.http_error', method, path, status: response.status, esType, reason, took },
          'ES 请求失败'
        );
        throw new EsClientError(
          `ES ${method} ${path} 失败（HTTP ${response.status}）：${reason ?? response.statusText}`,
          response.status,
          esType,
          reason
        );
      }

      // HEAD 无 body；DELETE 某些版本返回空串
      if (!text) return {} as T;
      return JSON.parse(text) as T;
    } catch (error) {
      if (error instanceof EsClientError) throw error;
      if (error instanceof Error && error.name === 'AbortError') {
        throw new EsClientError(`ES ${method} ${path} 超时（${timeoutMs}ms）`, 408);
      }
      if (error instanceof Error && error.message.includes('fetch failed')) {
        throw new EsClientError(`无法连接 ES：${this.node}（${error.message}）`, 0);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** 从环境变量构造客户端（多环境配置隔离，T3-e） */
export function createEsClientFromEnv(): EsClient {
  const node = process.env.ES_NODE ?? 'http://127.0.0.1:9200';
  return new EsClient({
    node,
    timeoutMs: Number(process.env.ES_TIMEOUT_MS ?? '8000'),
    longTimeoutMs: Number(process.env.ES_LONG_TIMEOUT_MS ?? '600000'),
    apiKey: process.env.ES_API_KEY || undefined,
    username: process.env.ES_USERNAME || undefined,
    password: process.env.ES_PASSWORD || undefined
  });
}
