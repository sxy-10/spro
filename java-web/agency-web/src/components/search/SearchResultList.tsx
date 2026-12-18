/**
 * S3 / T4-a —— 搜索结果列表
 *
 * 用 P2 的 SortableTable（表头点击自动排序组件）承载结果表格，
 * 表头列可点击排序（价格 / 标题 / 来源），与任务卡 T5 呼应。
 * 高亮字段用 T4-d 的 HighlightText 渲染，关键词直接标黄。
 *
 * 复用边界：只 import P2 的组件，不修改 components/common/*。
 */

import { useMemo } from 'react'
import { routeCover, uniqueRoutes } from '../../../../../frontend/shared/routeCovers'
import { Button, Space, Tag, Typography } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { SortableTable } from '../common'
import { HighlightText } from './HighlightText'
import type { SearchHit, SearchQuery } from '../../lib/searchTypes'

const { Text, Paragraph } = Typography

export interface SearchResultListProps {
  hits: SearchHit[]
  loading: boolean
  query: SearchQuery
  onSortChange: (sort: SearchQuery['sort']) => void
  onOpen?: (hit: SearchHit) => void
}

/** 来源类型 → 展示文案 / 颜色 */
const KIND_META: Record<string, { label: string; color: string }> = {
  route: { label: '线路', color: 'blue' },
  poi: { label: '景区', color: 'green' },
  big: { label: '压测数据', color: 'default' }
}

export function SearchResultList({ hits, loading, query, onSortChange, onOpen }: SearchResultListProps) {
  const visibleHits = useMemo(
    () => uniqueRoutes(hits, (hit) => hit.source.kind === 'route' ? hit.source.title : undefined),
    [hits]
  )
  const columns = useMemo<ColumnsType<SearchHit>>(
    () => [
      {
        title: '名称 / 简介',
        key: 'title',
        dataIndex: ['source', 'title'],
        width: '42%',
        render: (_value: unknown, hit: SearchHit) => {
          const cover = hit.source.kind === 'route' ? routeCover(hit.source.title) : undefined
          return (
            <div className="search-result-title">
              {cover && <img className="search-route-cover" src={cover} alt="" loading="lazy" decoding="async" />}
              <div className="search-result-copy">
                <div className="search-result-name">
                  <HighlightText
                    fragments={hit.highlight?.title}
                    fallback={hit.source.title}
                  />
                  {hit.score !== null && (
                    <Text className="search-score" type="secondary">
                      {hit.score.toFixed(2)}
                    </Text>
                  )}
                </div>
                <Paragraph className="search-result-intro" ellipsis={{ rows: 2 }}>
                  <HighlightText
                    fragments={hit.highlight?.intro}
                    fallback={hit.source.intro}
                  />
                </Paragraph>
              </div>
            </div>
          )
        }
      },
      {
        title: '城市 / 省份',
        key: 'city',
        width: '16%',
        render: (_value: unknown, hit: SearchHit) => (
          <Space size={4} direction="vertical">
            <HighlightText fragments={hit.highlight?.city} fallback={hit.source.city} />
            {hit.source.province && (
              <Text type="secondary" className="search-province">
                {hit.source.province}
              </Text>
            )}
          </Space>
        )
      },
      {
        title: '类型',
        key: 'kind',
        dataIndex: ['source', 'kind'],
        width: '10%',
        render: (kind: string) => {
          const meta = KIND_META[kind] ?? { label: kind, color: 'default' }
          return <Tag color={meta.color}>{meta.label}</Tag>
        }
      },
      {
        title: '票价（元）',
        key: 'price',
        dataIndex: ['source', 'price'],
        width: '12%',
        // sorter 交给 SortableTable：点击表头自动排序（客户端模式）
        sorter: (a: SearchHit, b: SearchHit) => a.source.price - b.source.price,
        render: (price: number) => <Text strong>¥{Number(price).toFixed(2)}</Text>
      },
      {
        title: '状态',
        key: 'status',
        dataIndex: ['source', 'status'],
        width: '10%',
        render: (status: string) => <Tag>{status}</Tag>
      },
      {
        title: '操作',
        key: 'action',
        width: '10%',
        render: (_value: unknown, hit: SearchHit) =>
          onOpen ? (
            <Button type="link" size="small" onClick={() => onOpen(hit)}>
              查看
            </Button>
          ) : null
      }
    ],
    [onOpen]
  )

  /** 表头排序：受控模式把 AntD 的排序方向映射成后端 sort 值 */
  function handleSortChange(sorter: unknown) {
    const first = Array.isArray(sorter) ? sorter[0] : sorter
    const order = (first as { order?: string | null } | undefined)?.order
    if (order === 'ascend') onSortChange('price_asc')
    else if (order === 'descend') onSortChange('price_desc')
    else onSortChange('relevance')
  }

  return (
    <SortableTable<SearchHit>
      rowKey="id"
      columns={columns}
      dataSource={visibleHits}
      loading={loading}
      mode="client"
      onSortChange={handleSortChange}
      pagination={false}
      size="middle"
      scroll={{ x: 900 }}
      locale={{ emptyText: '没有匹配的结果' }}
    />
  )
}
