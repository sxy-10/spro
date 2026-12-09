import { useCallback, useEffect, useState } from 'react'
import { Button, Card, Form, Input, Select, Space, Tag, Typography } from 'antd'
import { ReloadOutlined } from '@ant-design/icons'
import { api, ApiError, qs } from '../../lib/http'
import type { AgencyRow, PageResult, PlatformOrderRow } from '../../lib/types'
import { PageHeader, SearchForm, SortableTable, type TableSortState } from '../../components/common'

const { Text } = Typography

/**
 * platform 侧 OrdersPage —— 平台订单监督（全量只读）。
 * 注意与 agency 侧同名页面区分：商家端有确认/取消写操作，本页只有查询与排序。
 */

const fmtTime = (value: string | null) => (value ? value.slice(0, 19).replace('T', ' ') : value)

/** 状态口径与商家端订单管理一致；平台端只读监督，没有确认/取消操作。 */
const ORDER_STATUS: Record<PlatformOrderRow['status'], { text: string; color: string }> = {
  PENDING: { text: '待支付', color: 'default' },
  PAID: { text: '待确认', color: 'orange' },
  CONFIRMED: { text: '已确认', color: 'green' },
  CANCELLED: { text: '已取消', color: 'default' },
  COMPLETED: { text: '已完成', color: 'blue' },
  REFUNDED: { text: '已退款', color: 'red' },
}

/** 查询默认值：重置时表单与真实查询条件必须同时回到这里。 */
const DEFAULTS = { agencyId: undefined, status: undefined, keyword: '' } as const

/** 后端排序白名单：created_at / total_amount（见 Node platformRouter page()）。
 *  列 key 直接用后端字段名，方向前缀 '-' 表示 DESC，不伪造全量排序。 */
type SortField = 'created_at' | 'total_amount'
const DEFAULT_SORT = '-created_at' as const

interface OrderFilter {
  agencyId?: string
  status?: PlatformOrderRow['status']
  keyword?: string
}

export default function OrdersPage() {
  const [orderForm] = Form.useForm<OrderFilter>()
  const [rows, setRows] = useState<PlatformOrderRow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(10)
  const [keyword, setKeyword] = useState('')
  const [status, setStatus] = useState<PlatformOrderRow['status'] | undefined>()
  const [agencyId, setAgencyId] = useState<string | undefined>()
  const [sort, setSort] = useState<string>(DEFAULT_SORT)
  const [agencies, setAgencies] = useState<AgencyRow[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      // 注意参数名是 agency_id（后端 strict 校验，传 agencyId 会被整单拒绝）
      const data = await api.get<PageResult<PlatformOrderRow>>(
        `/api/platform/orders${qs({ page, size, sort, keyword, status, agency_id: agencyId })}`,
      )
      setRows(data.list)
      setTotal(data.total)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [page, size, sort, keyword, status, agencyId])

  useEffect(() => {
    void load()
  }, [load])

  // 机构筛选下拉：一次性拉前 50 家，够演示用
  useEffect(() => {
    api
      .get<PageResult<AgencyRow>>('/api/platform/agencies?page=1&size=50')
      .then((data) => setAgencies(data.list))
      .catch(() => setAgencies([]))
  }, [])

  /** 把当前排序串映射回受控表头状态，保证列头箭头与真实请求一致。 */
  const sortState = {
    columnKey: sort.replace(/^-/, ''),
    field: sort.replace(/^-/, ''),
    order: sort.startsWith('-') ? ('descend' as const) : ('ascend' as const),
  } as TableSortState<PlatformOrderRow>

  /** 列头排序 → 服务端排序串；取消排序时回到默认"最新下单"。 */
  const handleSortChange = (sorter: TableSortState<PlatformOrderRow>) => {
    const one = Array.isArray(sorter) ? sorter[0] : sorter
    const field = one?.columnKey as SortField | undefined
    if (!field || !one?.order || (field !== 'created_at' && field !== 'total_amount')) {
      setSort(DEFAULT_SORT)
    } else {
      setSort(one.order === 'ascend' ? field : `-${field}`)
    }
    setPage(1)
  }

  return (
    <Space direction="vertical" size={16} style={{ width: '100%' }}>
      <PageHeader
        title="订单监督"
        description="平台侧全量订单只读监督：跨机构查询、状态筛选与服务端排序；确认/取消等写操作在商家端"
        extra={
          <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
            刷新
          </Button>
        }
      />

      <Card>
        <SearchForm<OrderFilter>
          form={orderForm}
          initialValues={{ ...DEFAULTS }}
          loading={loading}
          onSearch={(values) => {
            setAgencyId(values.agencyId)
            setStatus(values.status)
            setKeyword(values.keyword?.trim() ?? '')
            setPage(1)
          }}
          onReset={() => {
            setAgencyId(DEFAULTS.agencyId)
            setStatus(DEFAULTS.status)
            setKeyword(DEFAULTS.keyword)
            setPage(1)
          }}
        >
          <Form.Item<OrderFilter> name="agencyId" label="所属机构">
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="全部机构"
              style={{ width: 200 }}
              options={agencies.map((a) => ({ value: a.agency_id, label: a.agency_name }))}
            />
          </Form.Item>
          <Form.Item<OrderFilter> name="status" label="订单状态">
            <Select
              allowClear
              placeholder="全部状态"
              style={{ width: 140 }}
              options={Object.entries(ORDER_STATUS).map(([value, meta]) => ({ value, label: meta.text }))}
            />
          </Form.Item>
          <Form.Item<OrderFilter> name="keyword" label="关键词">
            <Input allowClear placeholder="订单号 / 手机号" style={{ width: 220 }} />
          </Form.Item>
        </SearchForm>
      </Card>

      <Card title="全量订单列表">
        <SortableTable<PlatformOrderRow>
          rowKey="order_id"
          mode="server"
          sortState={sortState}
          onSortChange={handleSortChange}
          loading={loading}
          error={error}
          onRetry={() => void load()}
          dataSource={rows}
          emptyText="暂无订单"
          scroll={{ x: 1200 }}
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
            {
              title: '订单号',
              dataIndex: 'order_no',
              width: 220,
              render: (v: string, row: PlatformOrderRow) => (
                <Space size={6}>
                  <Text code>{v}</Text>
                  {row.order_source === 'SECKILL' && <Tag color="red">秒杀</Tag>}
                </Space>
              ),
            },
            { title: '所属机构', dataIndex: 'agency_name', width: 150, ellipsis: true },
            { title: '线路', dataIndex: 'route_title', ellipsis: true },
            { title: '人数', dataIndex: 'people_count', width: 70, align: 'right' },
            {
              title: '金额',
              dataIndex: 'amount',
              key: 'total_amount',
              width: 130,
              align: 'right',
              sorter: true,
              render: (v: string, row: PlatformOrderRow) => (
                <Space direction="vertical" size={0}>
                  <Text>¥{v}</Text>
                  {row.order_source === 'SECKILL' && row.unit_price_rmb && (
                    <Text type="secondary" style={{ fontSize: 12 }}>秒杀价 ¥{row.unit_price_rmb}/人</Text>
                  )}
                </Space>
              ),
            },
            {
              title: '状态',
              dataIndex: 'status',
              width: 90,
              render: (v: PlatformOrderRow['status']) => <Tag color={ORDER_STATUS[v]?.color}>{ORDER_STATUS[v]?.text ?? v}</Tag>,
            },
            { title: '出行日期', dataIndex: 'travel_date', width: 110, render: (v: string | null) => v?.slice(0, 10) ?? '—' },
            { title: '联系人', dataIndex: 'contact_name', width: 90 },
            { title: '联系电话', dataIndex: 'contact_phone', width: 130 },
            {
              title: '下单时间',
              dataIndex: 'created_at',
              key: 'created_at',
              width: 170,
              sorter: true,
              render: fmtTime,
            },
            {
              title: '支付时间',
              dataIndex: 'paid_at',
              width: 170,
              render: (v: string | null) => fmtTime(v) ?? <Text type="secondary">未支付</Text>,
            },
          ]}
        />
      </Card>
    </Space>
  )
}
