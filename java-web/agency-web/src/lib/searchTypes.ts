/**
 * S3 / T4 —— 搜索相关 TypeScript 类型（与 Node /v1/search 返回结构一一对应）
 *
 * 字段命名沿用全项目的 snake_case 约定（Node → BFF → 前端不改名），
 * 避免"前端一套名、后端一套名"导致定位困难。
 */

import type { ApiEnvelope } from './http'

/** 搜索结果文档（ES _source 归一化后的结构） */
export interface SearchDoc {
  id: string
  kind: 'route' | 'poi' | 'big'
  title: string
  city: string
  province: string
  intro: string
  price: number
  tags: string[]
  status: string
  agency_id?: string
  ref_id: string
  synced_at: string
}

/** 高亮片段：key 是字段名，value 是带 <em> 标签的片段数组 */
export type HighlightMap = Partial<Record<'title' | 'city' | 'intro', string[]>>

/** 单条搜索命中 */
export interface SearchHit {
  id: string
  score: number | null
  source: SearchDoc
  highlight: HighlightMap
  /** explain=true 时返回，答辩演示用 */
  explanation: unknown | null
  /** search_after 游标值（ES 返回的 sort 数组），翻页时把最后一条的它回传 */
  sort: unknown[] | null
}

/** 聚合桶 */
export interface AggBucket {
  key: string
  doc_count: number
}

/** 搜索响应 */
export interface SearchResult {
  keyword: string
  total: number
  page: number
  size: number
  took_ms: number
  hits: SearchHit[]
  /** 下一页游标：本页最后一条的 sort；无结果时为 null */
  next_search_after: unknown[] | null
  aggs: {
    city: AggBucket[]
    province: AggBucket[]
    kind: AggBucket[]
    status: AggBucket[]
    avg_price: number
    min_price: number
    max_price: number
  }
}

/** 搜索请求参数（前端内部状态） */
export interface SearchQuery {
  keyword: string
  page: number
  size: number
  kind?: string
  city?: string
  province?: string
  status?: string
  minPrice?: number
  maxPrice?: number
  sort: 'relevance' | 'price_asc' | 'price_desc' | 'title_asc'
  explain?: boolean
  /** 游标翻页：上一页最后一条的 sort 值；不传则从第一页开始 */
  searchAfter?: unknown[]
}

/** 联想候选词 */
export interface SuggestItem {
  text: string
  count: number
}

export interface SuggestResult {
  prefix: string
  suggestions: SuggestItem[]
  took_ms: number
}

/** 热词 */
export interface HotWord {
  keyword: string
  count: number
  avg_took_ms: number
}

/** 搜索历史 */
export interface HistoryEntry {
  keyword: string
  result_count: number
  created_at: string
}

/** 聚合分析结果 */
export interface AnalyticsResult {
  keyword: string
  by_city: AggBucket[]
  by_province: AggBucket[]
  by_kind: AggBucket[]
  by_status: AggBucket[]
  avg_price: number
  min_price: number
  max_price: number
}

/** 同步状态（搜索页顶部健康提示） */
export interface SearchStatus {
  es: { status: string; error?: string }
  sync: {
    running: boolean
    pending: number
    dead: number
    lagSeconds: number
    lastError: string | null
    docCount: number
    consistent: boolean
    index: string
    alias: string
  }
  index: string
  alias: string
}

/** T6 压测查询返回 */
export interface BigdataResult {
  keyword: string
  total: number
  took_ms: number
  es_took: number
  hits: Array<{
    id: string
    source: SearchDoc
    highlight: HighlightMap
  }>
}

export type SearchEnvelope<T> = ApiEnvelope<T>
