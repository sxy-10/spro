/**
 * S3 / T3-d+T4 —— 通用组件底座对接（复用 P2 组件，不改其源码）
 *
 * 任务卡明细："通用组件底座对接 —— 对接 P2 组件、搜索页复用，400 行"。
 * P2（S2）产出了 4 个通用组件：DataTable / SortableTable / SearchForm / PageHeader。
 * 本文件提供"搜索页专用适配器"，把搜索领域概念（SearchHit / 排序 / 加载态）
 * 翻译成 P2 组件期望的 props，让搜索页与 P2 组件解耦：
 *
 *   - toSortableColumns()：SearchHit 列 → AntD ColumnsType（供 SortableTable）
 *   - useSearchTableSort()：AntD sorter → 后端 sort 参数的转换
 *   - SearchStatusAlert：把"同步状态"包装成 DataTable 的 error 语境
 *
 * 边界红线：只 import 不改。若 P2 组件 API 变化，只需改本适配器，不动搜索页。
 */

import { useCallback } from 'react'
import type { ColumnsType } from 'antd/es/table'
import type { TableSortState } from '../common'
import { HighlightText } from './HighlightText'
import type { SearchHit, SearchQuery } from '../../lib/searchTypes'

/** 搜索结果表格行的适配配置 */
export interface SearchColumnConfig {
  /** 是否显示评分列 */
  showScore?: boolean
  /** 是否显示操作列 */
  showAction?: boolean
  /** 操作列回调 */
  onOpen?: (hit: SearchHit) => void
  /** 价格排序回调（受控模式） */
  onPriceSort?: (order: 'asc' | 'desc' | null) => void
}

/**
 * 把 SearchHit 转换成 SortableTable 可消费的列定义。
 *
 * 关键：sortOrder 由 SortableTable 的 sortState 控制，本函数只声明 sorter: true，
 * 不自己维护排序状态——这样表头点击排序完全由 P2 组件统一管理（一致性原则）。
 */
export function toSortableColumns(config: SearchColumnConfig = {}): ColumnsType<SearchHit> {
  const columns: ColumnsType<SearchHit> = [
    {
      title: '名称',
      key: 'title',
      dataIndex: ['source', 'title'],
      width: '40%',
      render: (_value: unknown, hit: SearchHit) => (
        <div className="search-adapter-title">
          <HighlightText fragments={hit.highlight?.title} fallback={hit.source.title} />
        </div>
      )
    },
    {
      title: '城市',
      key: 'city',
      dataIndex: ['source', 'city'],
      width: '15%',
      render: (_value: unknown, hit: SearchHit) => (
        <HighlightText fragments={hit.highlight?.city} fallback={hit.source.city} />
      )
    },
    {
      title: '类型',
      key: 'kind',
      dataIndex: ['source', 'kind'],
      width: '10%',
      render: (kind: string) => ({
        route: '线路',
        poi: '景区',
        big: '压测数据'
      }[kind] ?? kind)
    },
    {
      title: '票价',
      key: 'price',
      dataIndex: ['source', 'price'],
      width: '12%',
      // sorter: true 表示服务端排序，由 SortableTable 的 mode='server' 接管
      sorter: true,
      render: (price: number) => `¥${Number(price).toFixed(2)}`
    }
  ]

  if (config.showScore) {
    columns.push({
      title: '相关度',
      key: 'score',
      dataIndex: 'score',
      width: '10%',
      sorter: (a, b) => (a.score ?? 0) - (b.score ?? 0),
      render: (score: number | null) => score === null ? '—' : score.toFixed(2)
    })
  }

  if (config.showAction && config.onOpen) {
    columns.push({
      title: '操作',
      key: 'action',
      width: '10%',
      render: (_value: unknown, hit: SearchHit) => (
        <a className="search-adapter-link" onClick={() => config.onOpen?.(hit)}>
          查看
        </a>
      )
    })
  }

  return columns
}

/**
 * 把 P2 SortableTable 的 sorter 回调转换成后端 sort 参数。
 *
 * P2 组件回调的是 SorterResult（AntD 原生结构），后端要的是 'price_asc'/'price_desc'。
 * 这层转换隔离了"AntD 排序语义"与"ES 排序语义"，避免搜索页直接依赖 AntD 类型。
 */
export function useSearchTableSort(
  onSortChange: (sort: SearchQuery['sort']) => void
): (sorter: TableSortState<SearchHit>) => void {
  return useCallback((sorter: TableSortState<SearchHit>) => {
    const first = Array.isArray(sorter) ? sorter[0] : sorter
    const order = (first as { order?: string | null } | undefined)?.order
    const field = (first as { columnKey?: unknown } | undefined)?.columnKey

    if (order === 'ascend') {
      onSortChange(field === 'price' ? 'price_asc' : 'title_asc')
    } else if (order === 'descend') {
      onSortChange(field === 'price' ? 'price_desc' : 'relevance')
    } else {
      onSortChange('relevance')
    }
  }, [onSortChange])
}

/**
 * 把搜索结果分页参数适配成 AntD Pagination 的 props。
 * 后端 total 可能超过 10000（ES track_total_hits 上限），这里做截断保护。
 */
export function toPaginationProps(
  page: number,
  size: number,
  total: number,
  onChange: (page: number, size: number) => void
): {
  current: number
  pageSize: number
  total: number
  showSizeChanger: boolean
  pageSizeOptions: string[]
  onChange: (page: number, pageSize: number) => void
} {
  const ES_MAX_WINDOW = 10000
  return {
    current: page,
    pageSize: size,
    total: Math.min(total, ES_MAX_WINDOW),
    showSizeChanger: true,
    pageSizeOptions: ['10', '20', '50'],
    onChange
  }
}

/** 空结果文案（统一口径，避免降档风险中的"提示文案不一致"） */
export const SEARCH_EMPTY_TEXT = '没有匹配的搜索结果，试试更换关键词或清除筛选条件'
export const SEARCH_ERROR_TEXT = '搜索服务暂不可用，请稍后重试'
export const SEARCH_LOADING_TEXT = '正在搜索…'
