import { useCallback, useEffect, useState } from 'react'
import { Button, Card, Col, Form, Input, Modal, Popconfirm, Row, Select, Space, Statistic, Tag, Typography, message } from 'antd'
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons'
import { api, ApiError, qs } from '../../lib/http'
import type { FinanceSummary, PageResult, RefundRequestRow, RefundRow, SettlementRow } from '../../lib/types'
import { Permission } from '../../components/Permission'
import { DataTable, PageHeader, SearchForm } from '../../components/common'

const { Text } = Typography

/** MySQL DATETIME 经 Node serialize 是 ISO 串，统一转 YYYY-MM-DD HH:mm:ss */
const fmtTime = (value: string | null) => (value ? value.slice(0, 19).replace('T', ' ') : value)

const SETTLE_STATUS: Record<SettlementRow['status'], { text: string; color: string }> = {
  PENDING: { text: '待结算', color: 'orange' },
  SETTLED: { text: '已结算', color: 'green' },
  REJECTED: { text: '已驳回', color: 'red' },
}

type AgencyOption = { agency_id: number | string; agency_name: string }

export default function FinancePage() {
  const [summary, setSummary] = useState<FinanceSummary | null>(null)
  const [rows, setRows] = useState<SettlementRow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(10)
  const [status, setStatus] = useState<string | undefined>()
  const [refunds, setRefunds] = useState<RefundRow[]>([])
  /** C 端已申请、卡在 REFUNDING 的退款单：P 端审批入口（与 B 端商家审批同一条 refundReview） */
  const [pending, setPending] = useState<RefundRequestRow[]>([])
  const [review, setReview] = useState<{ row: RefundRequestRow; action: 'approve' | 'reject' } | null>(null)
  const [remark, setRemark] = useState('')
  const [reviewing, setReviewing] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [agencies, setAgencies] = useState<AgencyOption[]>([])
  const [form] = Form.useForm<{ agency_id: string; period_label: string }>()

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      // 财务四查（summary / settlements / refunds / pending）口径同源：全部来自 finance:platform 域
      const [sum, list, ref, wait] = await Promise.all([
        api.get<FinanceSummary>('/api/platform/finance/summary'),
        api.get<PageResult<SettlementRow>>(
          `/api/platform/settlements${qs({ page, size, sort: '-created_at', status })}`,
        ),
        api.get<{ list: RefundRow[] }>('/api/platform/refunds'),
        api.get<{ list: RefundRequestRow[] }>('/api/platform/refunds/pending'),
      ])
      setSummary(sum)
      setRows(list.list)
      setTotal(list.total)
      setRefunds(ref.list)
      setPending(wait.list)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [page, size, status])

  useEffect(() => {
    void load()
  }, [load])

  // 生成结算单弹窗的机构下拉；平台财务角色同时具备 system:agency:query
  useEffect(() => {
    void api.get<PageResult<AgencyOption>>('/api/platform/agencies?page=1&size=100&status=ACTIVE')
      .then((r) => setAgencies(r.list))
      .catch(() => setAgencies([]))
  }, [])

  async function confirmSettle(row: SettlementRow) {
    setConfirming(row.settlement_id)
    try {
      await api.post(`/api/platform/settlements/${row.settlement_id}/confirm`)
      message.success(`结算单 ${row.settlement_no} 已确认结算`)
      await load()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setConfirming(null)
    }
  }

  async function createSettle(values: { agency_id: string; period_label: string }) {
    setCreating(true)
    try {
      const res = await api.post<{
        settlement_no: string
        order_count: number
        payable_amount: string
      }>('/api/platform/settlements', {
        agency_id: String(values.agency_id),
        period_label: values.period_label.trim(),
      })
      message.success(`已生成 ${res.settlement_no}（${res.order_count} 单，应付 ¥${res.payable_amount}）`)
      setCreateOpen(false)
      form.resetFields()
      await load()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setCreating(false)
    }
  }

  /** P 端审批退款：approve 会回补库存并把订单置 REFUNDED；reject 只是驳回申请，订单回到申请前状态 */
  async function submitReview() {
    if (!review) return
    setReviewing(true)
    try {
      await api.post(`/api/platform/refunds/${review.row.order_id}/${review.action}`, {
        remark: remark.trim() || undefined,
      })
      message.success(
        review.action === 'approve'
          ? `订单 ${review.row.order_no} 退款已通过，库存已回补`
          : `订单 ${review.row.order_no} 退款已驳回`,
      )
      setReview(null)
      setRemark('')
      await load()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setReviewing(false)
    }
  }

  return (
    <Space direction="vertical" size={16} style={{ width: '100%' }}>
      <PageHeader
        title="财务结算"
        description="平台 GMV、机构结算单与退款监控；确认结算为不可逆操作"
        extra={
          <Space>
            <Permission code="finance:platform:settle">
              <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>
                生成结算单
              </Button>
            </Permission>
            <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
              刷新
            </Button>
          </Space>
        }
      />

      <Row gutter={[16, 16]}>
        <Col xs={24} sm={12} lg={6}>
          <Card>
            <Statistic title="平台总 GMV" value={summary?.total_gmv ?? '0'} prefix="¥" />
            <Text type="secondary" style={{ fontSize: 'var(--ops-font-size-xs)' }}>
              其中秒杀 ¥{summary?.seckill_gmv ?? '0'} / {summary?.seckill_order_count ?? 0} 单
            </Text>
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <Card>
            <Statistic
              title="待结算金额"
              value={summary?.pending_settle ?? '0'}
              prefix="¥"
              valueStyle={{ color: Number(summary?.pending_settle ?? 0) > 0 ? 'var(--ops-color-warning)' : undefined }}
            />
            <Text type="secondary" style={{ fontSize: 'var(--ops-font-size-xs)' }}>
              涉及 {summary?.pending_agencies ?? 0} 家机构
            </Text>
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <Card><Statistic title="已结算金额" value={summary?.settled_amount ?? '0'} prefix="¥" /></Card>
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <Card>
            <Statistic
              title="累计退款"
              value={summary?.refund_amount ?? '0'}
              prefix="¥"
              valueStyle={{ color: 'var(--ops-color-danger)' }}
            />
            <Text type="secondary" style={{ fontSize: 'var(--ops-font-size-xs)' }}>
              共 {summary?.refund_count ?? 0} 单；其中秒杀退款 ¥{summary?.seckill_refund_amount ?? '0'}
            </Text>
          </Card>
        </Col>
      </Row>

      <Card title="结算单">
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
          <Form.Item<{ status?: string }> name="status" label="结算状态">
            <Select
              allowClear
              placeholder="全部状态"
              style={{ width: 160 }}
              options={Object.entries(SETTLE_STATUS).map(([value, meta]) => ({ value, label: meta.text }))}
            />
          </Form.Item>
        </SearchForm>

        <DataTable<SettlementRow>
          rowKey="settlement_id"
          loading={loading}
          error={error}
          onRetry={() => void load()}
          dataSource={rows}
          emptyText="暂无结算单"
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
            { title: '结算单号', dataIndex: 'settlement_no', width: 180, render: (v: string) => <Text code>{v}</Text> },
            { title: '机构', dataIndex: 'agency_name', width: 150, ellipsis: true },
            { title: '结算周期', dataIndex: 'period_label', width: 130 },
            { title: '订单数', dataIndex: 'order_count', width: 80, align: 'right', render: (v: string | number) => Number(v) },
            { title: '订单总额', dataIndex: 'gross_amount', width: 110, align: 'right', render: (v: string) => `¥${v}` },
            {
              title: '佣金',
              width: 170,
              align: 'right',
              render: (_, row) => (
                <span>
                  ¥{row.commission_amount}
                  <Text type="secondary" style={{ fontSize: 'var(--ops-font-size-xs)' }}>
                    {' '}
                    （{Number(row.commission_rate) * 100}%）
                  </Text>
                </span>
              ),
            },
            { title: '应付机构', dataIndex: 'payable_amount', width: 110, align: 'right', render: (v: string) => <Text strong>¥{v}</Text> },
            {
              title: '状态',
              dataIndex: 'status',
              width: 90,
              render: (v: SettlementRow['status']) => (
                <Tag color={SETTLE_STATUS[v]?.color}>{SETTLE_STATUS[v]?.text ?? v}</Tag>
              ),
            },
            {
              title: '驳回原因',
              dataIndex: 'reject_reason',
              width: 140,
              ellipsis: true,
              render: (v: string | null) => v || '—',
            },
            { title: '创建时间', dataIndex: 'created_at', width: 170, render: fmtTime },
            {
              title: '结算时间',
              dataIndex: 'settled_at',
              width: 170,
              render: (v: string | null) => fmtTime(v) ?? '—',
            },
            {
              title: '操作',
              width: 110,
              render: (_, row) =>
                row.status === 'PENDING' ? (
                  <Permission code="finance:platform:settle">
                    <Popconfirm
                      title={`确认结算 ${row.settlement_no}？`}
                      description={`将向机构 ${row.agency_name} 支付 ¥${row.payable_amount}。`}
                      okText="确认结算"
                      cancelText="取消"
                      onConfirm={() => void confirmSettle(row)}
                    >
                      <a>确认结算</a>
                    </Popconfirm>
                  </Permission>
                ) : (
                  <Text type="secondary">—</Text>
                ),
            },
          ]}
        />
      </Card>

      <Card title={`待审批退款（${pending.length} 条）`} size="small">
        <DataTable<RefundRequestRow>
          rowKey="order_id"
          size="small"
          pagination={false}
          loading={loading}
          dataSource={pending}
          emptyText="暂无待审批退款"
          className="common-data-table--wrap"
          tableLayout="fixed"
          scroll={{ x: 960 }}
          columns={[
            { title: '订单号', dataIndex: 'order_no', width: 144, render: (v: string) => <Text code>{v}</Text> },
            { title: '线路', dataIndex: 'route_title', width: 148, render: (v: string | null) => v || '—' },
            { title: '机构', dataIndex: 'agency_name', width: 100, render: (v: string | null) => v || '—' },
            { title: '客户', dataIndex: 'customer', width: 82, render: (v: string | null) => v || '—' },
            { title: '人数', dataIndex: 'people_count', width: 54, align: 'right' },
            { title: '退款金额', dataIndex: 'amount', width: 82, align: 'right', render: (v: string) => <Text type="danger">¥{v}</Text> },
            { title: '退款原因', dataIndex: 'refund_reason', width: 136, render: (v: string | null) => v || '—' },
            { title: '申请时间', dataIndex: 'refund_requested_at', width: 126, render: fmtTime },
            {
              title: '操作',
              width: 88,
              render: (_, row) => (
                <Permission code="finance:platform:settle">
                  <Space size={8}>
                    <a onClick={() => { setRemark(''); setReview({ row, action: 'approve' }) }}>通过</a>
                    <a style={{ color: 'var(--ops-color-danger)' }} onClick={() => { setRemark(''); setReview({ row, action: 'reject' }) }}>驳回</a>
                  </Space>
                </Permission>
              ),
            },
          ]}
        />
      </Card>

      <Card title={`最近退款（${refunds.length} 条）`} size="small">
        <DataTable<RefundRow>
          rowKey="order_no"
          size="small"
          pagination={false}
          loading={loading}
          dataSource={refunds}
          emptyText="暂无退款记录"
          scroll={{ x: 760 }}
          columns={[
            { title: '订单号', dataIndex: 'order_no', render: (v: string) => <Text code>{v}</Text> },
            { title: '客户', dataIndex: 'customer', render: (v: string | null) => v || '—' },
            { title: '联系电话', dataIndex: 'masked_phone', width: 130 },
            { title: '机构', dataIndex: 'agency_name', width: 150, ellipsis: true },
            { title: '退款金额', dataIndex: 'amount', width: 100, align: 'right', render: (v: string) => <Text type="danger">¥{v}</Text> },
            { title: '退款原因', dataIndex: 'refund_reason', ellipsis: true, render: (v: string | null) => v || '—' },
            { title: '退款时间', dataIndex: 'refunded_at', width: 170, render: fmtTime },
          ]}
        />
      </Card>

      <Modal
        title="生成结算单"
        open={createOpen}
        okText="生成"
        cancelText="取消"
        confirmLoading={creating}
        onCancel={() => { setCreateOpen(false); form.resetFields() }}
        onOk={() => { void form.validateFields().then(createSettle).catch(() => undefined) }}
      >
        <Form form={form} layout="vertical">
          <Form.Item name="agency_id" label="结算机构" rules={[{ required: true, message: '请选择旅行社' }]}>
            <Select
              showSearch
              placeholder="选择旅行社"
              optionFilterProp="label"
              options={agencies.map((a) => ({ value: String(a.agency_id), label: a.agency_name }))}
            />
          </Form.Item>
          <Form.Item
            name="period_label"
            label="结算周期"
            extra="例：2026-12 上半月（1–15 日支付）／2026-12 下半月（16 日至月末）／2026-12（整月）"
            rules={[
              { required: true, message: '请输入结算周期' },
              { pattern: /^\d{4}-\d{2}(?:\s+(上半月|下半月))?$/, message: '格式应为 YYYY-MM、YYYY-MM 上半月或 YYYY-MM 下半月' },
            ]}
          >
            <Input placeholder="如 2026-12 上半月" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={review?.action === 'approve' ? '通过退款申请' : '驳回退款申请'}
        open={review !== null}
        onCancel={() => { if (!reviewing) setReview(null) }}
        onOk={() => void submitReview()}
        confirmLoading={reviewing}
        okText={review?.action === 'approve' ? '确认退款' : '确认驳回'}
        cancelText="取消"
        destroyOnHidden
      >
        {review && (
          <Space direction="vertical" size={8} style={{ width: '100%' }}>
            <Text>
              订单 <Text code>{review.row.order_no}</Text> · ¥{review.row.amount} · {review.row.agency_name ?? '—'}
            </Text>
            <Text type="secondary" style={{ fontSize: 'var(--ops-font-size-sm)' }}>
              {review.action === 'approve'
                ? '通过后订单置为已退款，秒杀/普通库存回补，财务口径同步变化。'
                : '驳回后订单回到申请前状态，退款金额与库存都不变。'}
            </Text>
            <Input.TextArea
              rows={2}
              maxLength={200}
              showCount
              placeholder="审批备注（选填，会写入订单退款审核备注）"
              value={remark}
              onChange={(e) => setRemark(e.target.value)}
            />
          </Space>
        )}
      </Modal>
    </Space>
  )
}
