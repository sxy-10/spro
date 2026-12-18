import { useCallback, useEffect, useState } from 'react'
import {
  Button,
  Card,
  Col,
  Form,
  Input,
  Modal,
  Row,
  Select,
  Space,
  Statistic,
  Tag,
  Typography,
  message,
} from 'antd'
import { ReloadOutlined } from '@ant-design/icons'
import { api, ApiError, qs } from '../../lib/http'
import type {
  AgencyFinanceFlow,
  AgencyFinanceSummary,
  PageResult,
  RefundRequestRow,
} from '../../lib/types'
import { Permission } from '../../components/Permission'
import { DataTable, PageHeader, SearchForm } from '../../components/common'

const { Text } = Typography

/** MySQL DATETIME 经 Node serialize 是 ISO 串，统一转 YYYY-MM-DD HH:mm:ss */
const fmtTime = (value: string | null) => (value ? value.slice(0, 19).replace('T', ' ') : value ?? '—')

const ORDER_STATUS: Record<string, { text: string; color: string }> = {
  PENDING: { text: '待支付', color: 'default' },
  PAID: { text: '已支付', color: 'orange' },
  REFUNDING: { text: '退款审核中', color: 'gold' },
  CONFIRMED: { text: '已确认', color: 'blue' },
  COMPLETED: { text: '已完成', color: 'green' },
  REFUNDED: { text: '已退款', color: 'red' },
  CANCELLED: { text: '已取消', color: 'default' },
}

const SETTLE_STATUS: Record<string, { text: string; color: string }> = {
  PENDING: { text: '待结算', color: 'orange' },
  SETTLED: { text: '已结算', color: 'green' },
  REJECTED: { text: '已驳回', color: 'red' },
}

const FLOW_STATUS_OPTIONS = ['PAID', 'REFUNDING', 'CONFIRMED', 'COMPLETED', 'REFUNDED'].map((value) => ({
  value,
  label: ORDER_STATUS[value]?.text ?? value,
}))

type ReviewAction = 'approve' | 'reject'

interface ReviewTarget {
  row: RefundRequestRow
  action: ReviewAction
}

export default function AgencyFinancePage() {
  const [summary, setSummary] = useState<AgencyFinanceSummary | null>(null)
  const [rows, setRows] = useState<AgencyFinanceFlow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(10)
  const [status, setStatus] = useState<string | undefined>()
  const [refunds, setRefunds] = useState<RefundRequestRow[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [review, setReview] = useState<ReviewTarget | null>(null)
  const [reviewRemark, setReviewRemark] = useState('')
  const [reviewing, setReviewing] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [sum, flow, ref] = await Promise.all([
        api.get<AgencyFinanceSummary>('/api/agency/finance/summary'),
        api.get<PageResult<AgencyFinanceFlow>>(
          `/api/agency/finance/flows${qs({ page, size, sort: '-created_at', status })}`,
        ),
        api.get<{ list: RefundRequestRow[]; total: number }>('/api/agency/finance/refund-requests'),
      ])
      setSummary(sum)
      setRows(flow.list)
      setTotal(flow.total)
      setRefunds(ref.list)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [page, size, status])

  useEffect(() => {
    void load()
  }, [load])

  function openReview(row: RefundRequestRow, action: ReviewAction) {
    setReview({ row, action })
    setReviewRemark('')
  }

  async function submitReview() {
    if (!review) return
    setReviewing(true)
    try {
      await api.post(
        `/api/agency/orders/${review.row.order_id}/refund/${review.action}`,
        reviewRemark.trim() ? { remark: reviewRemark.trim() } : {},
      )
      message.success(
        review.action === 'approve'
          ? `订单 ${review.row.order_no} 已通过退款`
          : `订单 ${review.row.order_no} 已驳回退款`,
      )
      setReview(null)
      await load()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setReviewing(false)
    }
  }

  const notBound = summary != null && summary.agency_id == null

  return (
    <Space direction="vertical" size={16} style={{ width: '100%' }}>
      <PageHeader
        title="财务对账"
        description="本社收款、结算与退款的统一视图；退款审批通过后名额与资金同时回补"
        extra={
          <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
            刷新
          </Button>
        }
      />

      {notBound ? (
        <Card>
          <Text type="secondary">当前账号未绑定旅行社，B 端收款/退款视图不适用；请用旅行社管理员账号查看。</Text>
        </Card>
      ) : (
        <>
          <Row gutter={[16, 16]}>
            <Col xs={24} sm={12} lg={6}>
              <Card>
                <Statistic
                  title="已支付待确认"
                  value={summary?.pending_confirm_amount ?? '0'}
                  prefix="¥"
                  valueStyle={{
                    color: Number(summary?.pending_confirm_amount ?? 0) > 0 ? 'var(--ops-color-warning)' : undefined,
                  }}
                />
                <Text type="secondary" style={{ fontSize: 'var(--ops-font-size-xs)' }}>
                  {summary?.pending_confirm_count ?? 0} 单待商家确认
                </Text>
              </Card>
            </Col>
            <Col xs={24} sm={12} lg={6}>
              <Card>
                <Statistic title="已确认待结算" value={summary?.unsettled_amount ?? '0'} prefix="¥" />
                <Text type="secondary" style={{ fontSize: 'var(--ops-font-size-xs)' }}>
                  尚未进入结算单
                </Text>
              </Card>
            </Col>
            <Col xs={24} sm={12} lg={6}>
              <Card>
                <Statistic title="已进入结算单" value={summary?.settled_amount ?? '0'} prefix="¥" />
              </Card>
            </Col>
            <Col xs={24} sm={12} lg={6}>
              <Card>
                <Statistic
                  title="累计退款"
                  value={summary?.refunded_amount ?? '0'}
                  prefix="¥"
                  valueStyle={{ color: 'var(--ops-color-danger)' }}
                />
                <Text type="secondary" style={{ fontSize: 'var(--ops-font-size-xs)' }}>
                  共 {summary?.refunded_count ?? 0} 单
                </Text>
              </Card>
            </Col>
          </Row>

          <Card title={`待审批退款（${refunds.length} 笔）`} size="small">
            <DataTable<RefundRequestRow>
              rowKey="order_id"
              size="small"
              pagination={false}
              loading={loading}
              error={error}
              onRetry={() => void load()}
              dataSource={refunds}
              emptyText="暂无待审批退款"
              className="common-data-table--wrap"
              tableLayout="fixed"
              scroll={{ x: 964 }}
              columns={[
                { title: '订单号', dataIndex: 'order_no', width: 144, render: (v: string) => <Text code>{v}</Text> },
                { title: '客户', dataIndex: 'customer', width: 82, render: (v: string | null) => v || '—' },
                { title: '联系电话', dataIndex: 'contact_phone', width: 104, render: (v: string | null) => v || '—' },
                { title: '线路', dataIndex: 'route_title', width: 148, render: (v: string | null) => v || '—' },
                { title: '人数', dataIndex: 'people_count', width: 54, align: 'right' },
                { title: '金额', dataIndex: 'amount', width: 82, align: 'right', render: (v: string) => `¥${v}` },
                { title: '退款原因', dataIndex: 'refund_reason', width: 136, render: (v: string | null) => v || '—' },
                { title: '申请时间', dataIndex: 'refund_requested_at', width: 126, render: fmtTime },
                {
                  title: '操作',
                  width: 88,
                  render: (_, row) => (
                    <Permission code="order:manage:update">
                      <Space size={8}>
                        <a onClick={() => openReview(row, 'approve')}>通过</a>
                        <a style={{ color: 'var(--ops-color-danger)' }} onClick={() => openReview(row, 'reject')}>
                          驳回
                        </a>
                      </Space>
                    </Permission>
                  ),
                },
              ]}
            />
          </Card>

          <Card title="收支明细">
            <SearchForm<{ status?: string }>
              loading={loading}
              onSearch={(values) => {
                setStatus(values.status || undefined)
                setPage(1)
              }}
              onReset={() => {
                setStatus(undefined)
                setPage(1)
              }}
            >
              <Form.Item<{ status?: string }> name="status" label="订单状态">
                <Select allowClear placeholder="全部状态" style={{ width: 160 }} options={FLOW_STATUS_OPTIONS} />
              </Form.Item>
            </SearchForm>

            <DataTable<AgencyFinanceFlow>
              rowKey="order_no"
              loading={loading}
              error={error}
              onRetry={() => void load()}
              dataSource={rows}
              emptyText="暂无流水"
              scroll={{ x: 1620 }}
              pagination={{
                current: page,
                pageSize: size,
                total,
                showSizeChanger: true,
                showTotal: (value) => `共 ${value} 条`,
                onChange: (nextPage, nextSize) => {
                  setPage(nextPage)
                  setSize(nextSize)
                },
              }}
              columns={[
                { title: '订单号', dataIndex: 'order_no', width: 180, render: (v: string) => <Text code>{v}</Text> },
                { title: '线路', dataIndex: 'route_title', ellipsis: true, render: (v: string | null) => v || '—' },
                { title: '人数', dataIndex: 'people_count', width: 70, align: 'right' },
                { title: '金额', dataIndex: 'amount', width: 110, align: 'right', render: (v: string) => <Text strong>¥{v}</Text> },
                {
                  title: '订单状态',
                  dataIndex: 'status',
                  width: 110,
                  render: (v: string) => <Tag color={ORDER_STATUS[v]?.color}>{ORDER_STATUS[v]?.text ?? v}</Tag>,
                },
                {
                  title: '结算状态',
                  dataIndex: 'settle_status',
                  width: 100,
                  render: (v: string) => <Tag color={SETTLE_STATUS[v]?.color}>{SETTLE_STATUS[v]?.text ?? v}</Tag>,
                },
                { title: '结算单号', dataIndex: 'settlement_no', width: 170, render: (v: string | null) => v || '—' },
                { title: '支付渠道', dataIndex: 'pay_channel', width: 100, render: (v: string | null) => v || '—' },
                { title: '交易号', dataIndex: 'trade_no', width: 200, ellipsis: true, render: (v: string | null) => v || '—' },
                {
                  title: '退款原因',
                  dataIndex: 'refund_reason',
                  width: 140,
                  ellipsis: true,
                  render: (v: string | null) => v || '—',
                },
                { title: '下单时间', dataIndex: 'created_at', width: 170, render: fmtTime },
                { title: '支付时间', dataIndex: 'paid_at', width: 170, render: fmtTime },
              ]}
            />
          </Card>
        </>
      )}

      <Modal
        open={review != null}
        title={review?.action === 'approve' ? '通过退款申请' : '驳回退款申请'}
        okText={review?.action === 'approve' ? '确认通过' : '确认驳回'}
        cancelText="取消"
        confirmLoading={reviewing}
        onOk={() => void submitReview()}
        onCancel={() => setReview(null)}
        destroyOnClose
      >
        {review && (
          <Space direction="vertical" size={8} style={{ width: '100%' }}>
            <Text>
              订单 <Text code>{review.row.order_no}</Text> · 金额 ¥{review.row.amount} · {review.row.people_count} 人
            </Text>
            {review.action === 'approve' ? (
              <Text type="secondary">通过后订单置为已退款、支付流水同步退款，名额立即回补可售池。</Text>
            ) : (
              <Text type="secondary">驳回后订单回到申请前状态，名额与资金不动。</Text>
            )}
            <Input.TextArea
              rows={3}
              maxLength={200}
              showCount
              placeholder={review.action === 'approve' ? '审批备注（可选）' : '驳回原因（会记入审计）'}
              value={reviewRemark}
              onChange={(e) => setReviewRemark(e.target.value)}
            />
          </Space>
        )}
      </Modal>
    </Space>
  )
}
