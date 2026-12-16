/**
 * S1 / 组员1 · 工具层 HTTP 底座
 *
 * 所有外部 API（高德天气/地点/地理编码）都必须走这里，统一四件事：
 *
 *   1. 超时 10s：AbortController + Promise.race 双保险（即使底层 fetch 不响应 abort 也会按时返回）；
 *   2. 重试 3 次：指数退避 100/200/400ms，4xx（除 429）不重试——重试也改不了参数错；
 *   3. 缓存 5 分钟：先进程内 L1（Redis 挂了也能命中），再 Redis L2，key 归一化避免大小写抖动；
 *   4. 统一错误码：TOOL_NO_KEY / TOOL_TIMEOUT / TOOL_UNAVAILABLE / TOOL_QUOTA_EXCEEDED / TOOL_BAD_RESPONSE。
 *
 * 另外提供 tool_call_log 落库（失败静默），作为"断网降级"的证据链。
 */
import { cacheGetJson, cacheSetJson } from '../../db/redis.js';
import { pool } from '../../db/connection.js';
import { externalHttpsUrl } from '../../lib/outboundUrl.js';

export type ToolErrorCode =
  | 'TOOL_NO_KEY'
  | 'TOOL_TIMEOUT'
  | 'TOOL_UNAVAILABLE'
  | 'TOOL_QUOTA_EXCEEDED'
  | 'TOOL_BAD_RESPONSE';

export class ToolError extends Error {
  constructor(
    public readonly code: ToolErrorCode,
    message: string,
    public readonly attempts = 0,
    public readonly status?: number
  ) {
    super(message);
    this.name = 'ToolError';
  }
}

/** 单次 HTTP 请求超时（毫秒） */
export const TOOL_HTTP_TIMEOUT_MS = Number(process.env.TOOL_HTTP_TIMEOUT_MS ?? 10_000);
/** 失败后的重试次数（首发 1 次 + 重试 3 次 = 最多 4 次尝试） */
export const TOOL_MAX_RETRIES = Number(process.env.TOOL_MAX_RETRIES ?? 3);
/** 工具缓存有效期（秒），默认 5 分钟 */
export const TOOL_CACHE_TTL_SECONDS = Number(process.env.TOOL_CACHE_TTL_SECONDS ?? 300);
/** 单个工具整体预算：超过就降级，避免"5 个工具 × 4 次 × 10s"把请求拖到几分钟 */
export const TOOL_TOTAL_BUDGET_MS = Number(process.env.TOOL_TOTAL_BUDGET_MS ?? 15_000);

export const toolMode = (): string => (process.env.TOOL_MODE ?? 'mock').trim().toLowerCase();
export const hasEnvKey = (name: string): boolean => Boolean((process.env[name] ?? '').trim());
export const amapKey = (): string => (process.env.AMAP_API_KEY ?? '').trim();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface JsonRequestOptions {
  /** 单次尝试超时，默认 TOOL_HTTP_TIMEOUT_MS */
  timeoutMs?: number;
  /** 重试次数，默认 TOOL_MAX_RETRIES；传 0 表示不重试 */
  retries?: number;
  /** 首次退避基数（毫秒），测试里可传 1 */
  retryDelayMs?: number;
  headers?: Record<string, string>;
  /** 注入点：单测替换 fetch，不需要起拦截器 */
  fetchImpl?: typeof fetch;
}

export interface JsonRequestResult<T> {
  data: T | null;
  error: ToolError | null;
  attempts: number;
  latencyMs: number;
}

/**
 * GET 一个 JSON 接口（带超时 + 重试）。
 * 不抛异常：业务层看 result.error 决定"用真数据还是兜底模板"。
 */
export async function fetchJson<T>(
  url: string,
  options: JsonRequestOptions = {}
): Promise<JsonRequestResult<T>> {
  const timeoutMs = Math.max(1, options.timeoutMs ?? TOOL_HTTP_TIMEOUT_MS);
  const retries = Math.max(0, options.retries ?? TOOL_MAX_RETRIES);
  const retryDelayMs = Math.max(0, options.retryDelayMs ?? 100);
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const startedAt = Date.now();
  let endpoint: string;
  try {
    endpoint = externalHttpsUrl(url, ['restapi.amap.com']).toString();
  } catch {
    return { data: null, error: new ToolError('TOOL_UNAVAILABLE', '高德请求地址未获允许'), attempts: 0, latencyMs: 0 };
  }
  let attempts = 0;
  let lastError: ToolError = new ToolError('TOOL_UNAVAILABLE', '尚未发起请求');

  for (attempts = 1; attempts <= retries + 1; attempts++) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new ToolError('TOOL_TIMEOUT', `请求超时（${timeoutMs}ms）`, attempts));
        }, timeoutMs);
      });
      const response = await Promise.race([
        doFetch(endpoint, { signal: controller.signal, headers: options.headers, redirect: 'error' }),
        timeoutPromise
      ]);
      if (!response.ok) {
        const status = response.status;
        lastError = new ToolError(
          status === 429 ? 'TOOL_QUOTA_EXCEEDED' : 'TOOL_UNAVAILABLE',
          `HTTP ${status}`,
          attempts,
          status
        );
        // 4xx（除限流）是参数/密钥问题，重试不会变好
        if (status >= 400 && status < 500 && status !== 429) break;
      } else {
        const data = (await response.json()) as T;
        return { data, error: null, attempts, latencyMs: Date.now() - startedAt };
      }
    } catch (error) {
      const name = (error as any)?.name;
      if (error instanceof ToolError) lastError = error;
      else if (name === 'AbortError') lastError = new ToolError('TOOL_TIMEOUT', `请求超时（${timeoutMs}ms）`, attempts);
      else lastError = new ToolError('TOOL_UNAVAILABLE', (error as Error)?.message ?? '网络不可达', attempts);
    } finally {
      if (timer) clearTimeout(timer);
    }

    if (attempts <= retries) {
      const backoff = retryDelayMs * 2 ** (attempts - 1);
      if (backoff > 0) await sleep(backoff);
    }
  }

  return {
    data: null,
    // for 循环在最后一次迭代后还会自增一次，这里夹回真实尝试次数（首发 + 重试）
    error: new ToolError(lastError.code, lastError.message, Math.min(attempts, retries + 1), lastError.status),
    attempts: Math.min(attempts, retries + 1),
    latencyMs: Date.now() - startedAt
  };
}

/* ------------------------------------------------------------------ */
/* 缓存：L1 进程内 + L2 Redis，5 分钟                                */
/* ------------------------------------------------------------------ */

const memoryCache = new Map<string, { value: unknown; expiresAt: number }>();
const inflight = new Map<string, Promise<unknown>>();
const MEMORY_CACHE_LIMIT = 500;

/** 统一 key：provider + 参数，全部转小写、空白折成下划线，避免"昆明"/" 昆明 "命中两套缓存 */
export function toolCacheKey(provider: string, ...parts: Array<string | number>): string {
  return ['tool', provider, ...parts]
    .map((part) => String(part).trim().toLowerCase().replace(/\s+/g, '_'))
    .join(':');
}

export function clearToolCache(): void {
  memoryCache.clear();
  inflight.clear();
}

/**
 * 读缓存 → 未命中再执行 loader → 回填两级缓存。
 * 同一 key 并发请求合并成一次真实调用（single-flight），秒杀式连点不会打 5 次外部 API。
 */
export async function withToolCache<T>(
  key: string,
  loader: () => Promise<T>,
  ttlSeconds: number = TOOL_CACHE_TTL_SECONDS
): Promise<T> {
  const now = Date.now();
  const hit = memoryCache.get(key);
  if (hit && hit.expiresAt > now) return hit.value as T;

  const redisValue = await cacheGetJson<T>(key);
  if (redisValue !== null && redisValue !== undefined) {
    memoryCache.set(key, { value: redisValue, expiresAt: now + ttlSeconds * 1000 });
    return redisValue;
  }

  const running = inflight.get(key);
  if (running) return running as Promise<T>;

  const task = (async () => {
    const value = await loader();
    memoryCache.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
    if (memoryCache.size > MEMORY_CACHE_LIMIT) {
      const oldest = memoryCache.keys().next().value;
      if (oldest !== undefined) memoryCache.delete(oldest);
    }
    await cacheSetJson(key, value, ttlSeconds);
    return value;
  })();

  inflight.set(key, task);
  try {
    return await task;
  } finally {
    inflight.delete(key);
  }
}

/**
 * 单个工具的总预算：promise 在预算内返回就用真数据，超时立刻走兜底。
 * 这是"外部 API 一共拖 60s"与"用户等行程"之间的闸门。
 */
export async function runWithBudget<T>(
  run: () => Promise<T>,
  budgetMs: number = TOOL_TOTAL_BUDGET_MS
): Promise<{ value: T | null; budgetExceeded: boolean }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), Math.max(1, budgetMs));
  });
  try {
    const value = await Promise.race([run(), budget]);
    return { value, budgetExceeded: value === null };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* 工具调用日志（evidence chain）                                     */
/* ------------------------------------------------------------------ */

export interface ToolCallLogInput {
  tool: 'WEATHER' | 'ATTRACTION' | 'TRANSPORT' | 'HOTEL' | 'FOOD';
  provider: string;
  requestSummary: string;
  status: 'SUCCESS' | 'TIMEOUT' | 'FAILED' | 'MOCK_FALLBACK';
  retryCount: number;
  isMock: boolean;
  latencyMs: number;
  errorMessage?: string;
}

/** 落 tool_call_log；失败静默（观测日志不能反向拖垮业务）。单测可用 TOOL_CALL_LOG_DISABLED=1 关掉，避免连真实库 */
export async function logToolCall(input: ToolCallLogInput): Promise<void> {
  if (process.env.TOOL_CALL_LOG_DISABLED === '1') return;
  try {
    await pool.query(
      `INSERT INTO tool_call_log(tool_name,provider,request_summary,response_status,retry_count,is_mock,latency_ms,error_message)
       VALUES (?,?,?,?,?,?,?,?)`,
      [
        input.tool,
        input.provider.slice(0, 50),
        input.requestSummary.slice(0, 500),
        input.status,
        Math.min(255, Math.max(0, input.retryCount)),
        input.isMock ? 1 : 0,
        Math.min(4_294_967_295, Math.max(0, Math.round(input.latencyMs))),
        input.errorMessage ? input.errorMessage.slice(0, 500) : null
      ]
    );
  } catch {
    /* tool_call_log 缺失/不可写都不影响行程生成 */
  }
}
