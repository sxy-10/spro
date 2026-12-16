import { useCallback, useEffect, useState } from 'react'
import {
  Alert, Button, Card, Form, Input, InputNumber, Modal, Select, Space, Switch, Tag, Typography, message,
} from 'antd'
import { EditOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons'
import { api, ApiError, qs } from '../../lib/http'
import { Permission } from '../../components/Permission'
import { PageHeader } from '../../components/common/PageHeader'
import { SearchForm } from '../../components/common/SearchForm'
import { DataTable } from '../../components/common/DataTable'

const { Text } = Typography

type CampaignStatus = 'active' | 'not_started' | 'ended' | 'sold_out' | 'disabled'

interface SeckillSession {
  route_id: string
  route_title: string
  title: string
  travel_date: string
  start_at: string | null
  end_at: string | null
  total_seats: number
  sold_seats: number
  remaining_seats: number
  seckill_price_rmb: string | null
  base_price_rmb: string | null
  per_user_limit: number
  status: CampaignStatus
  enabled: boolean
}

interface SearchValues {
  route_id?: number
  date?: string
  status?: CampaignStatus
}

interface EditValues {
  seckill_total_seats: number
  seckill_price_rmb?: number | null
  seckill_start_at: string
  seckill_end_at: string
  seckill_enabled: boolean
  seckill_per_user_limit: number
  seckill_title?: string
}

/** 新建时多出两项：场次落在哪条线路、哪一天；编辑时这两项由表格行决定，不可改。 */
type FormValues = EditValues & { route_id?: number; travel_date?: string }

const STATUS: Record<CampaignStatus, { text: string; color: string }> = {
  active: { text: '进行中', color: 'green' },
  not_started: { text: '未开始', color: 'blue' },
  ended: { text: '已结束', color: 'default' },
  sold_out: { text: '已售罄', color: 'red' },
  disabled: { text: '已关闭', color: 'orange' },
}

/** ISO → `<input type="datetime-local">` 需要的本地时间，避免 UTC 偏移把 9 点显示成 17 点。 */
function toLocalInput(iso: string | null): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

function fmtWindow(session: SeckillSession): string {
  if (!session.start_at || !session.end_at) return '—'
  const start = session.start_at.slice(5, 16).replace('T', ' ')
  const end = session.end_at.slice(5, 16).replace('T', ' ')
  return `${start} ~ ${end}`
}

export default function SeckillPage() {
  const [rows, setRows] = useState<SeckillSession[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [editing, setEditing] = useState<SeckillSession | null>(null)
  const [creating, setCreating] = useState(false)
  const [routeOptions, setRouteOptions] = useState<Array<{ value: number; label: string }>>([])
  const [routeOptionsError, setRouteOptionsError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [filters, setFilters] = useState<SearchValues>({})
  const [form] = Form.useForm<FormValues>()

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await api.get<{ list: SeckillSession[]; total: number }>(
        `/api/agency/seckill/sessions${qs({
          route_id: filters.route_id,
          date: filters.date,
          status: filters.status,
        })}`,
      )
      setRows(data.list)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e))
      setRows([])
    } finally {
      setLoading(false)
    }
  }, [filters])

  useEffect(() => {
    void load()
  }, [load])

  // 新建场次要选线路：只列在售线路（后端 PUT 只接受 status='ON_SALE' 的线路）
  // 注意 Node 分页上限是 size<=100（core.ts 的 page()），早先传 200 会直接 400，
  // 被 catch 静默吞掉后就表现为"线路管理里有在售线路，这里却说没有"。
  const loadRouteOptions = useCallback(async () => {
    setRouteOptionsError(null)
    try {
      const collected: Array<{ value: number; label: string }> = []
      for (let page = 1; page <= 10; page += 1) {
        const data = await api.get<{ list: Array<{ id: string; title: string }>; total: number }>(
          `/api/agency/routes${qs({ page, size: 100, status: 'ON_SALE', sort: '-created_at' })}`,
        )
        collected.push(...data.list.map((row) => ({ value: Number(row.id), label: row.title })))
        if (data.list.length < 100) break
      }
      setRouteOptions(collected)
    } catch (e) {
      setRouteOptions([])
      setRouteOptionsError(e instanceof ApiError ? e.message : String(e))
    }
  }, [])

  useEffect(() => {
    void loadRouteOptions()
  }, [loadRouteOptions])

  function openCreate() {
    setEditing(null)
    setCreating(true)
    setActionError(null)
    form.resetFields()
    form.setFieldsValue({ seckill_enabled: true, seckill_per_user_limit: 1, seckill_total_seats: 10 })
    // 每次打开都重拉一次：刚在线路管理里上架的线路，不刷新页面也能选到
    void loadRouteOptions()
  }

  function openEdit(row: SeckillSession) {
    setCreating(false)
    setEditing(row)
    setActionError(null)
    form.setFieldsValue({
      seckill_total_seats: row.total_seats,
      seckill_price_rmb: row.seckill_price_rmb === null ? undefined : Number(row.seckill_price_rmb),
      seckill_start_at: toLocalInput(row.start_at),
      seckill_end_at: toLocalInput(row.end_at),
      seckill_enabled: row.enabled,
      seckill_per_user_limit: row.per_user_limit,
      seckill_title: row.title,
    })
  }

  async function submitEdit() {
    const values = await form.validateFields()
    const routeId = creating ? values.route_id : editing ? Number(editing.route_id) : undefined
    const travelDate = creating ? values.travel_date : editing?.travel_date
    if (!routeId || !travelDate) return
    setSaving(true)
    setActionError(null)
    try {
      // 后端 updateSchema 是 .strict()：多传 route_id / travel_date 会被判非法，这里显式挑字段
      await api.put(`/api/agency/seckill/sessions/${routeId}/${travelDate}`, {
        seckill_total_seats: values.seckill_total_seats,
        seckill_price_rmb: values.seckill_price_rmb,
        seckill_start_at: values.seckill_start_at,
        seckill_end_at: values.seckill_end_at,
        seckill_enabled: values.seckill_enabled,
        seckill_per_user_limit: values.seckill_per_user_limit,
        seckill_title: values.seckill_title,
      })
      message.success(creating ? '秒杀活动已创建' : '秒杀活动已保存，Redis 名额已按新配置重刷')
      setCreating(false)
      setEditing(null)
      await load()
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <PageHeader
        title="秒杀活动"
        description="配置本社线路的秒杀名额、场次价、时间窗与每人限购；C 端抢购价与 P 端监控口径都取自这里。"
        extra={
          <Space>
            <Permission code="seckill:activity:update">
              <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
                新建秒杀活动
              </Button>
            </Permission>
            <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
              刷新
            </Button>
          </Space>
        }
      />

      {actionError && <Alert type="error" showIcon message={actionError} style={{ marginBottom: 16 }} />}

      <Card title="场次列表">
        <SearchForm<SearchValues>
          loading={loading}
          onSearch={(values) => setFilters(values)}
          onReset={() => setFilters({})}
        >
          <Form.Item name="route_id" label="路线ID">
            <InputNumber min={1} placeholder="如 1" style={{ width: 120 }} />
          </Form.Item>
          <Form.Item name="date" label="出行日期">
            <Input type="date" />
          </Form.Item>
          <Form.Item name="status" label="状态">
            <Select
              allowClear
              placeholder="全部状态"
              options={Object.entries(STATUS).map(([value, meta]) => ({ value, label: meta.text }))}
            />
          </Form.Item>
        </SearchForm>

        <DataTable<SeckillSession>
          rowKey={(row) => `${row.route_id}-${row.travel_date}`}
          loading={loading}
          error={error}
          onRetry={() => void load()}
          dataSource={rows}
          emptyText="当前还没有秒杀场次，可在「旅行社工作台 → 秒杀活动」新建。"
          pagination={false}
          scroll={{ x: 1280 }}
          columns={[
            { title: '线路', dataIndex: 'route_title', width: 220, ellipsis: true },
            { title: '日期', dataIndex: 'travel_date', width: 110 },
            { title: '活动名称', dataIndex: 'title', width: 220, ellipsis: true },
            { title: '时间窗', key: 'window', width: 210, render: (_: unknown, row) => fmtWindow(row) },
            {
              title: '名额',
              key: 'seats',
              width: 150,
              render: (_: unknown, row) => (
                <Space size={6}>
                  <Text>{row.total_seats}</Text>
                  <Text type="secondary">已售 {row.sold_seats}</Text>
                  <Tag color={row.remaining_seats > 0 ? 'green' : 'red'}>余 {row.remaining_seats}</Tag>
                </Space>
              ),
            },
            {
              title: '秒杀价',
              key: 'price',
              width: 150,
              render: (_: unknown, row) => (
                <Space direction="vertical" size={0}>
                  <Text strong>{row.seckill_price_rmb ? `¥${row.seckill_price_rmb}` : `¥${row.base_price_rmb ?? 0}`}</Text>
                  {row.seckill_price_rmb && (
                    <Text delete type="secondary">原价 ¥{row.base_price_rmb ?? '—'}</Text>
                  )}
                </Space>
              ),
            },
            { title: '每人限购', dataIndex: 'per_user_limit', width: 90, align: 'center' },
            {
              title: '状态',
              dataIndex: 'status',
              width: 100,
              render: (value: CampaignStatus) => <Tag color={STATUS[value].color}>{STATUS[value].text}</Tag>,
            },
            {
              title: '操作',
              key: 'action',
              width: 110,
              fixed: 'right',
              render: (_: unknown, row) => (
                <Permission code="seckill:activity:update">
                  <Button type="link" icon={<EditOutlined />} onClick={() => openEdit(row)}>
                    编辑
                  </Button>
                </Permission>
              ),
            },
          ]}
        />
      </Card>

      <Modal
        title={creating ? '新建秒杀活动' : editing ? `编辑秒杀 · ${editing.route_title}` : '编辑秒杀'}
        open={creating || Boolean(editing)}
        onCancel={() => {
          setCreating(false)
          setEditing(null)
        }}
        onOk={() => void submitEdit()}
        confirmLoading={saving}
        destroyOnClose
        width={620}
      >
        {actionError && <Alert type="error" showIcon message={actionError} style={{ marginBottom: 12 }} />}
        <Form<FormValues> form={form} layout="vertical">
          {creating && (
            <Space size={16} style={{ display: 'flex' }}>
              <Form.Item
                name="route_id"
                label="线路"
                rules={[{ required: true, message: '选线路' }]}
                style={{ flex: 1 }}
              >
                <Select
                  showSearch
                  optionFilterProp="label"
                  placeholder={
                    routeOptions.length ? '选择在售线路' : routeOptionsError ? '线路列表加载失败' : '没有可选的在售线路'
                  }
                  options={routeOptions}
                  notFoundContent={
                    routeOptionsError ? (
                      <Space direction="vertical" size={4}>
                        <span>线路列表加载失败：{routeOptionsError}</span>
                        <Button type="link" size="small" onClick={() => void loadRouteOptions()}>
                          重试
                        </Button>
                      </Space>
                    ) : (
                      '本社暂无在售线路，请先到「线路管理」新建'
                    )
                  }
                />
              </Form.Item>
              <Form.Item
                name="travel_date"
                label="出行日期"
                rules={[{ required: true, message: '选日期' }]}
                style={{ flex: 1 }}
              >
                <Input type="date" />
              </Form.Item>
            </Space>
          )}
          <Form.Item name="seckill_title" label="活动名称" rules={[{ max: 60, message: '最多 60 字' }]}>
            <Input placeholder="如：周末秒杀专场" />
          </Form.Item>
          <Space size={16} style={{ display: 'flex' }}>
            <Form.Item
              name="seckill_total_seats"
              label="秒杀名额"
              rules={[{ required: true, message: '填名额' }]}
              style={{ flex: 1 }}
            >
              <InputNumber min={0} max={99999} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item name="seckill_price_rmb" label="秒杀价（元）" style={{ flex: 1 }}>
              <InputNumber min={0.01} precision={2} style={{ width: '100%' }} placeholder="留空按线路原价" />
            </Form.Item>
            <Form.Item
              name="seckill_per_user_limit"
              label="每人限购"
              rules={[{ required: true, message: '填限购数' }]}
              style={{ flex: 1 }}
            >
              <InputNumber min={1} max={10} precision={0} style={{ width: '100%' }} />
            </Form.Item>
          </Space>
          <Space size={16} style={{ display: 'flex' }}>
            <Form.Item
              name="seckill_start_at"
              label="开始时间"
              rules={[{ required: true, message: '选开始时间' }]}
              style={{ flex: 1 }}
            >
              <Input type="datetime-local" />
            </Form.Item>
            <Form.Item
              name="seckill_end_at"
              label="结束时间"
              rules={[{ required: true, message: '选结束时间' }]}
              style={{ flex: 1 }}
            >
              <Input type="datetime-local" />
            </Form.Item>
          </Space>
          <Form.Item name="seckill_enabled" label="启用活动" valuePropName="checked">
            <Switch checkedChildren="开" unCheckedChildren="关" />
          </Form.Item>
          {editing && (
            <Alert
              type="info"
              showIcon
              message={`改名额不会重置已售 ${editing.sold_seats}；名额不能小于已售。保存后 Redis 会按“名额-已售”重刷。`}
            />
          )}
        </Form>
      </Modal>
    </>
  )
}
