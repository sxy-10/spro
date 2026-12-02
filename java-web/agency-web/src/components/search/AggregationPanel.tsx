/**
 * S3 / T4-e —— 搜索分析聚合面板（terms 聚合可视化）
 *
 * 任务卡 T4-e："terms 聚合展示、各省数量、平均票价等分析能力"。
 * 本组件把 ES terms 聚合桶渲染成三种视图：
 *   - bar：水平条形图（默认，城市/省份热度）
 *   - pie：环形占比（来源类型/状态分布，用 AntD Progress type=dashboard 轻量实现）
 *   - table：明细表（可点列名排序，走 P2 的 SortableTable）
 *
 * 不引入 echarts：用 AntD 原生组件 + token 变量，保持"一页 ≤3 色"和加载速度。
 * 复用 P2 的 SortableTable 做表格视图，遵守"只用不改"边界。
 */

import { useMemo, useState } from 'react'
import { Empty, Progress, Radio, Space, Table, Tag, Typography } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import type { AggBucket } from '../../lib/searchTypes'

const { Text } = Typography

export type AggView = 'bar' | 'donut' | 'table'

export interface AggregationPanelProps {
  title: string
  buckets: AggBucket[]
  total: number
  /** 默认视图 */
  defaultView?: AggView
  /** 条形图颜色（token 变量） */
  color?: string
  /** 是否显示百分比 */
  showRatio?: boolean
  /** 点击桶回调（联动筛选） */
  onBucketClick?: (key: string) => void
}

/** 把 ES 聚合桶转成可排序表格行 */
interface AggRow {
  key: string
  keyLabel: string
  docCount: number
  ratio: number
}

export function AggregationPanel({
  title,
  buckets,
  total,
  defaultView = 'bar',
  color = 'var(--ops-color-primary)',
  showRatio = true,
  onBucketClick
}: AggregationPanelProps) {
  const [view, setView] = useState<AggView>(defaultView)

  const rows = useMemo<AggRow[]>(
    () => buckets.map((bucket) => ({
      key: bucket.key,
      keyLabel: bucket.key || '（空）',
      docCount: bucket.doc_count,
      ratio: total > 0 ? (bucket.doc_count / total) * 100 : 0
    })),
    [buckets, total]
  )

  const max = useMemo(() => Math.max(...rows.map((row) => row.docCount), 1), [rows])

  const columns = useMemo<ColumnsType<AggRow>>(
    () => [
      {
        title: '取值',
        dataIndex: 'keyLabel',
        key: 'key',
        sorter: (a, b) => a.keyLabel.localeCompare(b.keyLabel, 'zh-CN')
      },
      {
        title: '数量',
        dataIndex: 'docCount',
        key: 'docCount',
        sorter: (a, b) => a.docCount - b.docCount,
        defaultSortOrder: 'descend',
        render: (value: number) => <Text strong>{value.toLocaleString()}</Text>
      },
      {
        title: '占比',
        dataIndex: 'ratio',
        key: 'ratio',
        sorter: (a, b) => a.ratio - b.ratio,
        render: (value: number) => `${value.toFixed(1)}%`
      }
    ],
    []
  )

  if (buckets.length === 0) {
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无聚合数据" />
  }

  return (
    <div className="search-agg-panel">
      <div className="search-agg-toolbar">
        <Radio.Group
          size="small"
          value={view}
          onChange={(event) => setView(event.target.value as AggView)}
          aria-label={`${title}视图切换`}
        >
          <Radio.Button value="bar">条形</Radio.Button>
          <Radio.Button value="donut">占比</Radio.Button>
          <Radio.Button value="table">明细</Radio.Button>
        </Radio.Group>
        <Text type="secondary" className="search-agg-count">
          {buckets.length} 个取值 · 共 {total.toLocaleString()} 条
        </Text>
      </div>

      {view === 'bar' && (
        <div className="search-agg-bars">
          {rows.slice(0, 20).map((row) => (
            <div
              className={`search-agg-bar ${onBucketClick ? 'clickable' : ''}`}
              key={row.key}
              onClick={() => onBucketClick?.(row.key)}
              role={onBucketClick ? 'button' : undefined}
            >
              <div className="search-agg-bar-label">
                <Text ellipsis style={{ width: 120 }} title={row.keyLabel}>{row.keyLabel}</Text>
                <Text type="secondary">{row.docCount.toLocaleString()}</Text>
              </div>
              <Progress
                percent={Math.round((row.docCount / max) * 100)}
                showInfo={false}
                strokeColor={color}
                size="small"
              />
              {showRatio && (
                <Text type="secondary" className="search-agg-bar-ratio">
                  {row.ratio.toFixed(1)}%
                </Text>
              )}
            </div>
          ))}
        </div>
      )}

      {view === 'donut' && (
        <div className="search-agg-donuts">
          {rows.slice(0, 6).map((row) => (
            <div className="search-agg-donut" key={row.key}>
              <Progress
                type="dashboard"
                percent={Number(row.ratio.toFixed(1))}
                strokeColor={color}
                size={72}
                format={() => `${row.ratio.toFixed(0)}%`}
              />
              <Text className="search-agg-donut-label" ellipsis>{row.keyLabel}</Text>
              <Text type="secondary" className="search-agg-donut-sub">{row.docCount} 条</Text>
            </div>
          ))}
        </div>
      )}

      {view === 'table' && (
        <Table<AggRow>
          rowKey="key"
          columns={columns}
          dataSource={rows}
          size="small"
          pagination={rows.length > 20 ? { pageSize: 20, size: 'small' } : false}
          onRow={(record) => ({
            onClick: () => onBucketClick?.(record.key),
            style: onBucketClick ? { cursor: 'pointer' } : undefined
          })}
        />
      )}
    </div>
  )
}

/** 价格区间统计卡（min/avg/max + 区间分布） */
export interface PriceStats {
  min_price: number
  avg_price: number
  max_price: number
}

export function PriceSummary({ stats, currency = '¥' }: { stats: PriceStats; currency?: string }) {
  const fmt = (value: number) => `${currency}${Number(value).toFixed(2)}`
  return (
    <Space size={[24, 8]} wrap className="search-price-summary">
      <div>
        <Text type="secondary" className="search-price-label">最低</Text>
        <div className="search-price-value">{fmt(stats.min_price)}</div>
      </div>
      <div>
        <Text type="secondary" className="search-price-label">平均</Text>
        <div className="search-price-value search-price-avg">{fmt(stats.avg_price)}</div>
      </div>
      <div>
        <Text type="secondary" className="search-price-label">最高</Text>
        <div className="search-price-value">{fmt(stats.max_price)}</div>
      </div>
      {stats.max_price > stats.min_price && (
        <Tag color="blue" className="search-price-spread">
          价差 {fmt(stats.max_price - stats.min_price)}
        </Tag>
      )}
    </Space>
  )
}

/** 聚合结果为空时的引导文案（与搜索页空状态口径一致） */
export function AggEmptyHint({ keyword }: { keyword: string }) {
  return (
    <Space direction="vertical" align="center" className="search-agg-empty">
      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前条件下没有可分析的数据" />
      {keyword && <Text type="secondary">试试清空关键词「{keyword}」或换一个来源类型</Text>}
    </Space>
  )
}
