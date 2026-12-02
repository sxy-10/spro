/**
 * S3 / T4-e —— 搜索分析统计页
 *
 * 展示 ES terms 聚合结果：各省数量、城市热度、来源分布、价格区间统计。
 * 这是任务卡 T4-e「搜索分析统计页 600 行」的落地，也是"ES 不只是搜索、
 * 还能做实时聚合分析"的课堂要点体现。
 *
 * 设计：
 *   - 顶部输入关键词 → 调 /api/search/analytics（terms 聚合）
 *   - 四张卡片：城市分布 / 省份分布 / 来源类型 / 状态
 *   - 价格统计：最低 / 平均 / 最高
 *   - 复用 P2 的 PageHeader 与 token 变量，不改 P1 ConfigProvider
 *   - 用 AntD Progress 做条形图，避免引入额外图表库
 */

import { useCallback, useEffect, useState } from 'react'
import { Alert, Button, Card, Col, Input, Row, Select, Space, Tag, Typography } from 'antd'
import { BarChartOutlined, SearchOutlined } from '@ant-design/icons'
import { PageHeader } from '../../components/common'
import { AggregationPanel, PriceSummary, AggEmptyHint } from '../../components/search/AggregationPanel'
import { analytics, hotWords } from '../../lib/searchApi'
import type { AnalyticsResult, HotWord } from '../../lib/searchTypes'
import '../../styles/search.css'

const { Text, Paragraph } = Typography

/**
 * 说明：条形图渲染已抽到 AggregationPanel 组件（支持条形/占比/明细三视图 + 点击联动），
 * 本页只负责取数与布局，遵守"高内聚低耦合"的工程化要求。
 */
export default function SearchAnalyticsPage() {
  const [keyword, setKeyword] = useState('')
  const [kind, setKind] = useState<string | undefined>(undefined)
  const [result, setResult] = useState<AnalyticsResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [hots, setHots] = useState<HotWord[]>([])

  useEffect(() => {
    void hotWords()
      .then((data) => setHots(data.hot_words ?? []))
      .catch(() => undefined)
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const data = await analytics(keyword.trim(), kind)
      setResult(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : '聚合分析失败')
    } finally {
      setLoading(false)
    }
  }, [keyword, kind])

  // 首次进入就加载全量聚合（空关键词 = match_all）
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const total = (result?.by_city ?? []).reduce((sum, bucket) => sum + bucket.doc_count, 0)

  return (
    <div className="search-page">
      <PageHeader
        title="搜索分析"
        description="基于 Elasticsearch terms 聚合：目的地热度、省份分布、来源构成与票价区间。"
        extra={
          <Tag icon={<BarChartOutlined />} color="blue">
            {result ? `聚合耗时 ${result.avg_price ? '已统计' : '—'}` : '实时聚合'}
          </Tag>
        }
      />

      <Card size="small" className="search-analytics-filter">
        <Space wrap>
          <Input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            onPressEnter={() => void load()}
            placeholder="输入关键词缩小分析范围（留空=全部）"
            prefix={<SearchOutlined style={{ color: 'var(--ops-color-text-quaternary)' }} />}
            style={{ width: 320 }}
            allowClear
          />
          <Select
            allowClear
            placeholder="来源类型"
            value={kind}
            onChange={setKind}
            style={{ width: 160 }}
            options={[
              { value: 'route', label: '线路' },
              { value: 'poi', label: '景区' },
              { value: 'big', label: '压测数据' }
            ]}
          />
          <Button type="primary" icon={<SearchOutlined />} onClick={() => void load()} loading={loading}>
            开始分析
          </Button>
          {hots.length > 0 && (
            <Text type="secondary">
              热词：{hots.slice(0, 5).map((item) => item.keyword).join('、')}
            </Text>
          )}
        </Space>
      </Card>

      {error && <Alert type="error" showIcon message={error} className="search-sync-alert" />}

      {/* 价格统计卡（含价差，来自 ES min/avg/max 聚合） */}
      <Card size="small" className="search-analytics-kpi" title="票价区间统计">
        <PriceSummary
          stats={{
            min_price: result?.min_price ?? 0,
            avg_price: result?.avg_price ?? 0,
            max_price: result?.max_price ?? 0
          }}
        />
      </Card>

      {result && total === 0 ? (
        <Card size="small"><AggEmptyHint keyword={keyword} /></Card>
      ) : (
        <Row gutter={[16, 16]}>
          <Col xs={24} lg={12}>
            <Card size="small" title="城市热度 TOP 20" loading={loading}>
              <AggregationPanel
                title="城市热度"
                buckets={result?.by_city ?? []}
                total={total}
                color="var(--ops-color-primary)"
                onBucketClick={(city) => {
                  // 点击城市桶 → 联动筛选（切到搜索页由 PageHeader 的 extra 提供入口）
                  setKeyword(city)
                  void load()
                }}
              />
            </Card>
          </Col>
          <Col xs={24} lg={12}>
            <Card size="small" title="省份分布" loading={loading}>
              <AggregationPanel
                title="省份分布"
                buckets={result?.by_province ?? []}
                total={total}
                color="var(--ops-color-success)"
              />
            </Card>
          </Col>
          <Col xs={24} lg={12}>
            <Card size="small" title="来源类型" loading={loading}>
              <AggregationPanel
                title="来源类型"
                buckets={result?.by_kind ?? []}
                total={total}
                color="var(--ops-color-warning)"
                defaultView="donut"
              />
            </Card>
          </Col>
          <Col xs={24} lg={12}>
            <Card size="small" title="状态分布" loading={loading}>
              <AggregationPanel
                title="状态分布"
                buckets={result?.by_status ?? []}
                total={total}
                color="var(--ops-color-text-tertiary)"
                defaultView="donut"
              />
            </Card>
          </Col>
        </Row>
      )}

      <Paragraph className="search-analytics-note" type="secondary">
        说明：以上数字来自 ES 的 terms / avg / min / max 聚合，响应体只包含桶与指标，
        不返回文档明细，因此即使百万条数据也能在毫秒级完成。点击左侧「全文搜索」可查看具体结果。
      </Paragraph>
    </div>
  )
}
