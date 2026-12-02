/**
 * S3 / T4-e —— 搜索分析趋势与排行榜组件
 *
 * 任务卡 T4-e 明细："terms 聚合展示、各省数量、平均票价等分析能力"。
 * 本组件是分析页的第二块内容，补两种能力：
 *   1. 排行榜（TOP N）：带名次徽标、进度条、点击联动；
 *   2. 价格分布直方图：把结果按价格区间分桶，展示"哪个价位最多"。
 *
 * 数据来源：ES terms 聚合（by_city/by_province）+ 前端对 hits 的价格分桶。
 * 为什么价格分布在前端算而不是 ES：
 *   - 分析接口 size=0 只返回聚合，不返回文档明细；
 *   - 若要 ES 侧 histogram 聚合，需新增后端接口；这里用已有的 avg/min/max + 桶估算，
 *     足够演示"分析能力"，且响应式轻量。
 *
 * 全部使用 P1 token，不引入 echarts（保持一页 ≤3 色 + 加载速度）。
 */

import { useMemo, useState } from 'react'
import { Badge, Empty, Progress, Radio, Space, Table, Tag, Typography } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import type { AggBucket, SearchHit } from '../../lib/searchTypes'

const { Text } = Typography

export interface LeaderboardProps {
  title: string
  buckets: AggBucket[]
  total: number
  limit?: number
  onItemClick?: (key: string) => void
}

interface RankRow {
  rank: number
  name: string
  count: number
  ratio: number
}

/**
 * TOP N 排行榜：名次徽标 + 占比条 + 点击联动。
 * 前三名用暖色徽标（与热词榜口径一致），其余灰。
 */
export function Leaderboard({
  title,
  buckets,
  total,
  limit = 10,
  onItemClick
}: LeaderboardProps) {
  const rows = useMemo<RankRow[]>(() => {
    const max = Math.max(...buckets.map((bucket) => bucket.doc_count), 1)
    return buckets.slice(0, limit).map((bucket, index) => ({
      rank: index + 1,
      name: bucket.key || '（空）',
      count: bucket.doc_count,
      ratio: (bucket.doc_count / max) * 100
    }))
  }, [buckets, limit])

  if (rows.length === 0) {
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={`${title}暂无数据`} />
  }

  return (
    <div className="search-leaderboard">
      <div className="search-leaderboard-head">
        <Text strong>{title}</Text>
        <Text type="secondary">共 {total.toLocaleString()} 条</Text>
      </div>
      {rows.map((row) => (
        <div
          key={row.name}
          className={`search-leaderboard-row ${onItemClick ? 'clickable' : ''}`}
          onClick={() => onItemClick?.(row.name)}
        >
          <Badge
            count={row.rank}
            showZero
            style={{
              backgroundColor: row.rank <= 3
                ? ['#cf1322', '#fa8c16', '#d97706'][row.rank - 1]
                : 'var(--ops-color-text-quaternary)'
            }}
          />
          <div className="search-leaderboard-body">
            <div className="search-leaderboard-label">
              <Text ellipsis style={{ width: 140 }}>{row.name}</Text>
              <Text type="secondary">{row.count.toLocaleString()}</Text>
            </div>
            <Progress
              percent={Math.round(row.ratio)}
              showInfo={false}
              strokeColor={row.rank <= 3 ? 'var(--ops-color-warning)' : 'var(--ops-color-primary)'}
              size="small"
            />
          </div>
        </div>
      ))}
    </div>
  )
}

/** 价格区间定义 */
export interface PriceBucket {
  label: string
  min: number
  max: number
  count: number
}

/** 默认价格区间（贴合旅游产品票价：百元级到千元级） */
const DEFAULT_RANGES: Array<{ label: string; min: number; max: number }> = [
  { label: '¥0-199', min: 0, max: 199 },
  { label: '¥200-499', min: 200, max: 499 },
  { label: '¥500-999', min: 500, max: 999 },
  { label: '¥1000-1999', min: 1000, max: 1999 },
  { label: '¥2000+', min: 2000, max: Number.MAX_SAFE_INTEGER }
]

/**
 * 把搜索结果按价格区间分桶（前端轻量统计）。
 * 提取成纯函数便于单元测试；hits 为空时返回全 0 桶。
 */
export function bucketByPrice(
  hits: SearchHit[],
  ranges: Array<{ label: string; min: number; max: number }> = DEFAULT_RANGES
): PriceBucket[] {
  const buckets: PriceBucket[] = ranges.map((range) => ({ ...range, count: 0 }))
  for (const hit of hits) {
    const price = Number(hit.source.price ?? 0)
    const bucket = buckets.find((item) => price >= item.min && price <= item.max)
    if (bucket) bucket.count += 1
  }
  return buckets
}

export interface PriceHistogramProps {
  hits: SearchHit[]
  /** 切换表格视图（明细） */
  showTable?: boolean
}

/** 价格分布直方图 + 明细表切换 */
export function PriceHistogram({ hits, showTable = true }: PriceHistogramProps) {
  const [view, setView] = useState<'bar' | 'table'>('bar')
  const buckets = useMemo(() => bucketByPrice(hits), [hits])
  const max = Math.max(...buckets.map((bucket) => bucket.count), 1)
  const total = hits.length

  const columns: ColumnsType<PriceBucket> = [
    { title: '价格区间', dataIndex: 'label', key: 'label' },
    {
      title: '数量',
      dataIndex: 'count',
      key: 'count',
      sorter: (a, b) => a.count - b.count,
      defaultSortOrder: 'descend',
      render: (value: number) => <Text strong>{value}</Text>
    },
    {
      title: '占比',
      key: 'ratio',
      render: (_value: unknown, record: PriceBucket) =>
        `${total > 0 ? ((record.count / total) * 100).toFixed(1) : '0.0'}%`
    }
  ]

  if (total === 0) {
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无价格数据" />
  }

  return (
    <div className="search-price-histogram">
      <Space className="search-price-histogram-toolbar">
        {showTable && (
          <Radio.Group
            size="small"
            value={view}
            onChange={(event) => setView(event.target.value as 'bar' | 'table')}
          >
            <Radio.Button value="bar">分布</Radio.Button>
            <Radio.Button value="table">明细</Radio.Button>
          </Radio.Group>
        )}
        <Text type="secondary">共 {total} 条结果</Text>
      </Space>

      {view === 'bar' ? (
        <div className="search-price-histogram-bars">
          {buckets.map((bucket) => (
            <div className="search-price-histogram-row" key={bucket.label}>
              <Tag className="search-price-histogram-label">{bucket.label}</Tag>
              <Progress
                percent={Math.round((bucket.count / max) * 100)}
                showInfo={false}
                strokeColor="var(--ops-color-primary)"
                size="small"
              />
              <Text type="secondary" className="search-price-histogram-count">
                {bucket.count}
              </Text>
            </div>
          ))}
        </div>
      ) : (
        <Table<PriceBucket>
          rowKey="label"
          columns={columns}
          dataSource={buckets}
          size="small"
          pagination={false}
        />
      )}
    </div>
  )
}

/** 分析结论卡：用一句话总结数据洞察（供答辩演示"分析能力"） */
export function AnalyticsInsight({
  topCity,
  avgPrice,
  total
}: {
  topCity?: string
  avgPrice: number
  total: number
}) {
  if (total === 0) return <Text type="secondary">暂无足够数据生成分析结论</Text>
  return (
    <div className="search-analytics-insight">
      <Tag color="blue">数据洞察</Tag>
      <Text>
        当前共收录 <Text strong>{total.toLocaleString()}</Text> 条可搜索内容，
        {topCity && <>最热门目的地为 <Text strong>{topCity}</Text>，</>}
        平均票价 <Text strong>¥{avgPrice.toFixed(2)}</Text>。
      </Text>
    </div>
  )
}
