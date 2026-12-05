import { useCallback, useEffect, useState } from 'react'
import dayjs from 'dayjs'
import { Alert, Button, Card, Descriptions, Drawer, Form, Input, Modal, Select, Space, Spin, Tag, Timeline, message } from 'antd'
import { ReloadOutlined } from '@ant-design/icons'
import { api, ApiError, qs } from '../../lib/http'
import type { OrderDetail, OrderRow, PageResult } from '../../lib/types'
import { Permission } from '../../components/Permission'
import { PageHeader } from '../../components/common/PageHeader'
import { SearchForm } from '../../components/common/SearchForm'
import { SortableTable, type TableSortState } from '../../components/common'

const STATUS: Record<string, { text: string; color: string }> = {
  PENDING: { text: '待支付', color: 'default' },
  PAID: { text: '待确认', color: 'orange' },
  CONFIRMED: { text: '已确认', color: 'green' },
  CANCELLED: { text: '已取消', color: 'default' },
  COMPLETED: { text: '已完成', color: 'blue' },
  REFUNDED: { text: '已退款', color: 'red' },
}

/** 服务端排序白名单：与 backend/src/api/agencyExtRouter.ts:79 完全一致，白名单外字段一律不加 sorter（防注入）。 */
type SortField = 'created_at' | 'total_amount' | 'travel_date'
const SORT_FIELDS: SortField[] = ['created_at', 'total_amount', 'travel_date']
const DEFAULT_SORT = '-created_at'

interface OrderSearchValues {
  keyword?: string
  status?: string
}

export default function OrdersPage() {
  const [rows, setRows] = useState<OrderRow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(10)
  const [status, setStatus] = useState<string | undefined>()
  const [keyword, setKeyword] = useState('')
  const [sort, setSort] = useState<string>(DEFAULT_SORT)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const [detail, setDetail] = useState<OrderDetail | null>(null)
  const [detailOpen, setDetailOpen] = useState(false)
  const [confirming, setConfirming] = useState<OrderRow | null>(null)
  const [remark, setRemark] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await api.get<PageResult<OrderRow>>(
        `/api/agency/orders${qs({ page, size, sort, status, keyword })}`,
      )
      setRows(data.list)
      setTotal(data.total)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [page, size, sort, status, keyword])

  useEffect(() => {
    void load()
  }, [load])

  /** 把当前排序串映射回受控表头状态，保证列头箭头与真实请求一致。 */
  const sortState = {
    columnKey: sort.replace(/^-/, ''),
    field: sort.replace(/^-/, ''),
    order: sort.startsWith('-') ? ('descend' as const) : ('ascend' as const),
  } as TableSortState<OrderRow>

  /** 列头排序 → 服务端排序串；取消排序或非白名单字段时回到默认"最新下单"。 */
  const handleSortChange = (sorter: TableSortState<OrderRow>) => {
    const one = Array.isArray(sorter) ? sorter[0] : sorter
    const field = one?.columnKey as SortField | undefined
    if (!field || !one?.order || !SORT_FIELDS.includes(field)) {
      setSort(DEFAULT_SORT)
    } else {
      setSort(one.order === 'ascend' ? field : `-${field}`)
    }
    setPage(1)
  }

  async function openDetail(row: OrderRow) {
    setDetailOpen(true)
    setActionError(null)
    setDetail(null)
    try {
      setDetail(await api.get<OrderDetail>(`/api/agency/orders/${row.order_id}`))
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : String(e))
    }
  }

  async function submitConfirm() {
    if (!confirming) return
    setBusy(true)
    setActionError(null)
    try {
      await api.post(`/api/agency/orders/${confirming.order_id}/confirm`, remark.trim() ? { remark: remark.trim() } : {})
      message.success(`订单 ${confirming.order_no} 已确认`)
      setConfirming(null)
      setRemark('')
      setDetailOpen(false)
      await load()
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  // 查询/重置统一走 SearchForm：查询回第一页（C2 契约），重置恢复默认条件与排序
  function handleSearch(values: OrderSearchValues) {
    setKeyword((values.keyword ?? '').trim())
    setStatus(values.status || undefined)
    setPage(1)
  }

  function handleReset() {
    setKeyword('')
    setStatus(undefined)
    setSort(DEFAULT_SORT)
    setPage(1)
  }

  return (
    <>
      <PageHeader
        title="订单管理"
        description="处理订单确认、查看状态时间线；表头可按下单时间 / 金额 / 出行日期排序。"
        extra={
          <Space size={8} wrap>
            <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading} />
          </Space>
        }
      />

      <Card title="订单列表">
        {actionError && (
          <Alert
            type="error"
            showIcon
            message={actionError}
            style={{ marginBottom: 'var(--ops-space-3)' }}
          />
        )}

        <SearchForm<OrderSearchValues> onSearch={handleSearch} onReset={handleReset} loading={loading}>
          <Form.Item name="keyword" label="关键词">
            <Input allowClear placeholder="订单号 / 手机号 / 联系人" />
          </Form.Item>
          <Form.Item name="status" label="状态">
            <Select
              allowClear
              placeholder="选择状态"
              options={Object.entries(STATUS).map(([value, meta]) => ({ value, label: meta.text }))}
            />
          </Form.Item>
        </SearchForm>

        <SortableTable<OrderRow>
          rowKey="order_id"
          mode="server"
          sortState={sortState}
          onSortChange={handleSortChange}
          loading={loading}
          error={error}
          onRetry={() => void load()}
          dataSource={rows}
          emptyText="暂无订单"
          scroll={{ x: 1320 }}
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
            { title: '订单号', dataIndex: 'order_no', width: 170 },
            { title: '线路', dataIndex: 'route_title', width: 180 },
            {
              title: '出行日期',
              dataIndex: 'travel_date',
              key: 'travel_date',
              width: 110,
              sorter: true,
              // DATE 字段：取 ISO 前 10 位展示纯日历日，避免 UTC→本地偏移导致差一天，也不显示 .000Z
              render: (value: string) => (value ? String(value).slice(0, 10) : '—'),
            },
            { title: '人数', dataIndex: 'people_count', width: 70, align: 'center' },
            {
              title: '金额',
              dataIndex: 'amount',
              key: 'total_amount',
              width: 110,
              align: 'right',
              sorter: true,
              render: (value: string) => `¥${value}`,
            },
            {
              title: '状态',
              dataIndex: 'status',
              width: 100,
              render: (value: string) => <Tag color={STATUS[value]?.color}>{STATUS[value]?.text ?? value}</Tag>,
            },
            { title: '联系人', dataIndex: 'contact_name', width: 100, render: (value?: string | null) => value || '—' },
            { title: '联系电话', dataIndex: 'contact_phone', width: 130 },
            {
              title: '下单时间',
              dataIndex: 'created_at',
              key: 'created_at',
              width: 170,
              sorter: true,
              // 真实时间戳：转本机时区展示，与筛选口径一致（见 LogPage 的时区约定）
              render: (value: string) => (value ? dayjs(value).format('YYYY-MM-DD HH:mm') : '—'),
            },
            {
              title: '操作',
              width: 150,
              fixed: 'right',
              render: (_, row) => (
                <Space>
                  <a onClick={() => void openDetail(row)}>详情</a>
                  {row.status === 'PAID' && (
                    <Permission code="order:manage:update">
                      <a
                        onClick={() => {
                          setConfirming(row)
                          setRemark('')
                        }}
                      >
                        确认
                      </a>
                    </Permission>
                  )}
                </Space>
              ),
            },
          ]}
        />
      </Card>

      <Drawer title={detail ? `订单 ${detail.order_no}` : '订单详情'} open={detailOpen} width={520} onClose={() => setDetailOpen(false)}>
        {detail ? (
          <Space direction="vertical" size={16} style={{ width: '100%' }}>
            <Descriptions column={1} size="small" bordered>
              <Descriptions.Item label="线路">{detail.route_title}</Descriptions.Item>
              <Descriptions.Item label="出行日期">{detail.travel_date}</Descriptions.Item>
              <Descriptions.Item label="人数">{detail.people_count}</Descriptions.Item>
              <Descriptions.Item label="金额">¥{detail.amount}</Descriptions.Item>
              <Descriptions.Item label="状态">
                <Tag color={STATUS[detail.status]?.color}>{STATUS[detail.status]?.text ?? detail.status}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="联系人">{detail.contact_name || '—'}</Descriptions.Item>
              <Descriptions.Item label="联系电话">{detail.contact_phone || '—'}</Descriptions.Item>
            </Descriptions>
            <div>
              <div style={{ marginBottom: 'var(--ops-space-3)', fontWeight: 500 }}>状态时间线</div>
              <Timeline
                items={detail.timeline.map((item) => ({
                  color: item.done ? 'green' : 'gray',
                  children: (
                    <div>
                      <div>{item.step}</div>
                      <div style={{ color: 'var(--ops-color-text-tertiary)' }}>{item.time ?? '—'}</div>
                    </div>
                  ),
                }))}
              />
            </div>
            {detail.status === 'PAID' && (
              <Permission code="order:manage:update">
                <Button
                  type="primary"
                  onClick={() => {
                    setConfirming({ ...detail })
                    setRemark('')
                  }}
                >
                  确认处理
                </Button>
              </Permission>
            )}
          </Space>
        ) : (
          <div style={{ textAlign: 'center', padding: 'var(--ops-space-8) 0' }}>
            <Spin />
          </div>
        )}
      </Drawer>

      <Modal
        title={confirming ? `确认订单 ${confirming.order_no}` : '确认订单'}
        open={Boolean(confirming)}
        onCancel={() => setConfirming(null)}
        onOk={() => void submitConfirm()}
        okText="确认"
        confirmLoading={busy}
      >
        <p style={{ marginTop: 0, color: 'var(--ops-color-text-tertiary)' }}>确认后订单状态变为「已确认」，请确认已与客户核对出行信息。</p>
        <Input.TextArea
          rows={3}
          maxLength={200}
          showCount
          placeholder="处理备注（可选，最多 200 字）"
          value={remark}
          onChange={(event) => setRemark(event.target.value)}
        />
      </Modal>
    </>
  )
}
