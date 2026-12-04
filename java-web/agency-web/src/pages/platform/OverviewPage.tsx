import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Button, Card, Col, Progress, Row, Space, Spin, Statistic, Tag, Typography } from 'antd'
import { ReloadOutlined } from '@ant-design/icons'
import { api, ApiError } from '../../lib/http'
import type { DestinationHeat, PlatformOverview, PlatformTopProduct } from '../../lib/types'
import { DataTable, PageHeader } from '../../components/common'
import PlatformTrendChart from '../../components/PlatformTrendChart'

const { Text } = Typography

/**
 * platform 侧 OverviewPage —— 平台总览。
 * KPI 语义色约束（操作方案第 7 节）：待审核/待确认/待结算 >0 用 warning，退款固定 danger，
 * 其余 KPI 不着色；颜色只允许 token，不允许裸色值。
 */
export default function OverviewPage() {
  const [data, setData] = useState<PlatformOverview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const result = await api.get<PlatformOverview>('/api/platform/overview')
      if (mounted.current) setData(result)
    } catch (e) {
      if (mounted.current) {
        setError(e instanceof ApiError ? `${e.message}（HTTP ${e.status} / code ${e.code}）` : String(e))
      }
    } finally {
      if (mounted.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  if (loading && !data) {
    return (
      <div style={{ textAlign: 'center', paddingTop: 80 }}>
        <Spin />
      </div>
    )
  }

  const kpi = data?.kpi
  const maxHeat = Math.max(
    ...(data?.destination_heat ?? []).map((item: DestinationHeat) => Number(item.visits)),
    1,
  )

  return (
    <Space direction="vertical" size={16} style={{ width: '100%' }}>
      <PageHeader
        title="平台总览"
        description="全平台经营一览：规模指标、待办事项、近 14 天趋势与热销榜；实时数据走实时大屏，本页为轮询快照"
        extra={
          <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
            刷新
          </Button>
        }
      />

      {error && <Alert type="error" showIcon message="总览加载失败" description={error} action={<Button size="small" onClick={() => void load()}>重试</Button>} />}

      <Row gutter={[16, 16]}>
        <Col xs={24} sm={12} lg={8} xl={4}>
          <Card><Statistic title="注册游客" value={kpi?.tourist_count ?? 0} suffix="人" /></Card>
        </Col>
        <Col xs={24} sm={12} lg={8} xl={4}>
          <Card><Statistic title="在营机构" value={kpi?.agency_count ?? 0} suffix="家" /></Card>
        </Col>
        <Col xs={24} sm={12} lg={8} xl={4}>
          <Card><Statistic title="在售线路" value={kpi?.route_onsale ?? 0} suffix="条" /></Card>
        </Col>
        <Col xs={24} sm={12} lg={8} xl={4}>
          <Card><Statistic title="在售特产" value={kpi?.souvenir_onsale ?? 0} suffix="件" /></Card>
        </Col>
        <Col xs={24} sm={12} lg={8} xl={4}>
          <Card><Statistic title="今日订单" value={kpi?.today_orders ?? 0} suffix="单" /></Card>
        </Col>
        <Col xs={24} sm={12} lg={8} xl={4}>
          <Card><Statistic title="今日成交额" value={kpi?.today_amount ?? '0'} prefix="¥" /></Card>
        </Col>
      </Row>

      <Row gutter={[16, 16]}>
        <Col xs={24} sm={12} lg={6}>
          <Card>
            <Statistic
              title="待审核（线路 + 特产）"
              value={kpi?.pending_audits ?? 0}
              valueStyle={kpi?.pending_audits ? { color: 'var(--ops-color-warning)' } : undefined}
              suffix="项"
            />
            <Text type="secondary" style={{ fontSize: 'var(--ops-font-size-xs)' }}>
              前往「内容审核」处理
            </Text>
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <Card>
            <Statistic
              title="待确认订单"
              value={kpi?.pending_confirms ?? 0}
              valueStyle={kpi?.pending_confirms ? { color: 'var(--ops-color-warning)' } : undefined}
              suffix="单"
            />
            <Text type="secondary" style={{ fontSize: 'var(--ops-font-size-xs)' }}>
              已支付待旅行社确认
            </Text>
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <Card>
            <Statistic
              title="待结算单"
              value={kpi?.pending_settlements ?? 0}
              valueStyle={kpi?.pending_settlements ? { color: 'var(--ops-color-warning)' } : undefined}
              suffix="笔"
            />
            <Text type="secondary" style={{ fontSize: 'var(--ops-font-size-xs)' }}>
              前往「财务结算」处理
            </Text>
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <Card>
            <Statistic
              title="累计退款金额"
              value={kpi?.refund_amount ?? '0'}
              prefix="¥"
              valueStyle={{ color: 'var(--ops-color-danger)' }}
            />
            <Text type="secondary" style={{ fontSize: 'var(--ops-font-size-xs)' }}>
              全部已退款订单合计
            </Text>
          </Card>
        </Col>
      </Row>

      <Card title="近 14 天平台趋势">
        <PlatformTrendChart data={data?.trend ?? []} />
      </Card>

      <Row gutter={[16, 16]}>
        <Col xs={24} lg={14}>
          <Card title="热销线路 Top5（按转化率）" size="small">
            <DataTable<PlatformTopProduct>
              rowKey="route_id"
              size="small"
              pagination={false}
              dataSource={data?.top_products ?? []}
              emptyText="暂无在售线路"
              columns={[
                { title: '编号', dataIndex: 'product_no', width: 120 },
                { title: '线路', dataIndex: 'title', ellipsis: true },
                { title: '所属机构', dataIndex: 'agency_name', width: 150, ellipsis: true },
                { title: '访问', dataIndex: 'visitor_count', width: 80, align: 'right' },
                { title: '下单', dataIndex: 'order_count', width: 70, align: 'right' },
                {
                  title: '转化率',
                  dataIndex: 'conversion_rate',
                  width: 90,
                  align: 'right',
                  render: (value?: string) => {
                    const percent = Number(value ?? 0) * 100
                    return <Tag color="geekblue">{percent.toFixed(1)}%</Tag>
                  },
                },
              ]}
            />
          </Card>
        </Col>
        <Col xs={24} lg={10}>
          <Card title="目的地热度 Top5（按访问量）" size="small">
            <Space direction="vertical" size={14} style={{ width: '100%' }}>
              {(data?.destination_heat ?? []).length === 0 && (
                <Text type="secondary">暂无访问数据</Text>
              )}
              {(data?.destination_heat ?? []).map((item: DestinationHeat) => (
                <div key={item.destination}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                    <Text strong>{item.destination}</Text>
                    <Text type="secondary">{Number(item.visits)} 人次</Text>
                  </div>
                  <Progress
                    percent={Math.round((Number(item.visits) / maxHeat) * 100)}
                    showInfo={false}
                    size={['100%', 6] as [string, number]}
                    strokeColor="var(--ops-color-primary)"
                  />
                </div>
              ))}
            </Space>
          </Card>
        </Col>
      </Row>
    </Space>
  )
}
