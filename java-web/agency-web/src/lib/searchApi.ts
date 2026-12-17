/**
 * S3 / T4 —— 搜索 API 前端封装
 *
 * 统一走同源 /api/search/**（BFF），不直接访问 Node 或 ES。
 * 全部用项目既有的 api.get/post + qs，自动带 XSRF、统一解包络、统一抛 ApiError。
 */

import { api, qs } from './http'
import type {
  AnalyticsResult,
  BigdataResult,
  HistoryEntry,
  HotWord,
  SearchQuery,
  SearchResult,
  SearchStatus,
  SuggestResult
} from './searchTypes'

/** 主搜索 */
export function search(query: SearchQuery): Promise<SearchResult> {
  return api.get<SearchResult>(
    '/api/search/query' +
      qs({
        keyword: query.keyword,
        page: query.page,
        size: query.size,
        kind: query.kind,
        city: query.city,
        province: query.province,
        status: query.status,
        min_price: query.minPrice,
        max_price: query.maxPrice,
        sort: query.sort,
        explain: query.explain ? 'true' : undefined,
        // 后端 schema 收字符串；qs 只接受 string/number，数组需 stringify
        search_after: query.searchAfter && query.searchAfter.length > 0
          ? JSON.stringify(query.searchAfter)
          : undefined
      })
  )
}

/** 下拉联想（防抖后调用） */
export function suggest(prefix: string, limit = 8): Promise<SuggestResult> {
  return api.get<SuggestResult>('/api/search/suggest' + qs({ prefix, limit }))
}

/** 聚合分析 */
export function analytics(keyword: string, kind?: string, city?: string): Promise<AnalyticsResult> {
  return api.get<AnalyticsResult>('/api/search/analytics' + qs({ keyword, kind, city, agg_size: 20 }))
}

/** 热词榜 */
export function hotWords(): Promise<{ hot_words: HotWord[] }> {
  return api.get<{ hot_words: HotWord[] }>('/api/search/hot-words')
}

/** 个人搜索历史 */
export function searchHistory(): Promise<{ history: HistoryEntry[] }> {
  return api.get<{ history: HistoryEntry[] }>('/api/search/history')
}

/**
 * 服务状态（ES 健康 + 同步进度）
 *
 * Node 的 /v1/search/status 返回的是蛇形字段（doc_count / lag_seconds），
 * 而页面按 ts 类型读 docCount / lagSeconds；不做这层兼容，状态条上
 * "文档数""同步延迟"会渲染成空白（pending/dead 字段名恰好一致才没暴露）。
 */
export async function searchStatus(): Promise<SearchStatus> {
  const raw = await api.get<SearchStatus & { sync?: Record<string, unknown> }>('/api/search/status')
  const sync = raw?.sync as (SearchStatus['sync'] & Record<string, unknown>) | undefined
  if (!sync) return raw
  return {
    ...raw,
    sync: {
      ...raw.sync,
      docCount: (sync.docCount ?? sync.doc_count ?? 0) as number,
      lagSeconds: (sync.lagSeconds ?? sync.lag_seconds ?? 0) as number
    }
  }
}

/** 全量重建索引（管理操作） */
export function rebuildIndex(): Promise<{ indexed: number; esCount: number; mysqlCount: number; consistent: boolean }> {
  return api.post('/api/search/admin/rebuild')
}

/** 重放死信 */
export function replayDeadLetters(): Promise<{ replayed: number }> {
  return api.post('/api/search/admin/replay')
}

/** T6 百万数据压测查询 */
export function queryBigdata(keyword: string, size = 20): Promise<BigdataResult> {
  return api.get<BigdataResult>('/api/search/bigdata/query' + qs({ keyword, size }))
}
