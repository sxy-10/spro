import { useCallback, useEffect, useState } from 'react'
import dayjs from 'dayjs'
import { Alert, Button, Card, Descriptions, Drawer, Form, Input, Space, Spin, Table, Tag, message } from 'antd'
import { ReloadOutlined } from '@ant-design/icons'
import { api, ApiError, qs } from '../../lib/http'
import type { CustomerDetail, CustomerRow, PageResult } from '../../lib/types'
import { Permission } from '../../components/Permission'
import { PageHeader } from '../../components/common/PageHeader'
import { SearchForm } from '../../components/common/SearchForm'
import { DataTable } from '../../components/common/DataTable'

interface CustomerSearchValues {
  keyword?: string
}

export default function CustomersPage() {
  const [rows, setRows] = useState<CustomerRow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(10)
  const [keyword, setKeyword] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const [detail, setDetail] = useState<CustomerDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [note, setNote] = useState('')
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await api.get<PageResult<CustomerRow>>(
        `/api/agency/customers${qs({ page, size, sort: '-last_order_at', keyword })}`,
      )
      setRows(data.list)
      setTotal(data.total)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [page, size, keyword])

  useEffect(() => {
    void load()
  }, [load])

  async function openDetail(row: CustomerRow) {
    setOpen(true)
    setActionError(null)
    setDetail(null)
    setDetailLoading(true)
    try {
      const data = await api.get<CustomerDetail>(`/api/agency/customers/${row.user_id}`)
      setDetail(data)
      setNote(data.follow_up_note ?? '')
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setDetailLoading(false)
    }
  }

  async function saveNote() {
    if (!detail) return
    setBusy(true)
    setActionError(null)
    try {
      await api.put(`/api/agency/customers/${detail.user_id}/note`, { note })
      message.success('回访备注已保存')
      await load()
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  // 查询/重置统一走 SearchForm：查询回第一页（C2 契约），重置恢复默认条件
  function handleSearch(values: CustomerSearchValues) {
    setKeyword((values.keyword ?? '').trim())
    setPage(1)
  }

  function handleReset() {
    setKeyword('')
    setPage(1)
  }

  return (
    <>
      <PageHeader
        title="客户管理"
        description="查看客户画像、历史订单与维护回访备注。"
        extra={
          <Space size={8} wrap>
            <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading} />
          </Space>
        }
      />

      <Card title="客户列表">
        {actionError && (
          <Alert
            type="error"
            showIcon
            message={actionError}
            style={{ marginBottom: 'var(--ops-space-3)' }}
          />
        )}

        <SearchForm<CustomerSearchValues> onSearch={handleSearch} onReset={handleReset} loading={loading}>
          <Form.Item name="keyword" label="关键词">
            <Input allowClear placeholder="昵称 / 手机号" />
          </Form.Item>
        </SearchForm>

        <DataTable<CustomerRow>
          rowKey="user_id"
          loading={loading}
          error={error}
          onRetry={() => void load()}
          dataSource={rows}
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
            { title: '昵称', dataIndex: 'nickname', render: (value: string | null) => value || '游客' },
            { title: '手机号', dataIndex: 'masked_phone', width: 140 },
            { title: '出发城市', dataIndex: 'departure_city', width: 110, render: (value: string | null) => value || '—' },
            { title: '订单数', dataIndex: 'total_orders', width: 90, align: 'right' },
            { title: '累计消费', dataIndex: 'total_spend', width: 120, align: 'right', render: (value: string) => `¥${value}` },
            { title: '最近下单', dataIndex: 'last_order_at', width: 170, render: (value: string | null) => (value ? dayjs(value).format('YYYY-MM-DD HH:mm') : '—') },
            {
              title: '兴趣标签',
              dataIndex: 'preference_tags',
              render: (tags: string[]) =>
                (tags ?? []).length > 0 ? (
                  <Space wrap size={4}>
                    {tags.map((tag) => (
                      <Tag key={tag} color="blue">
                        {tag}
                      </Tag>
                    ))}
                  </Space>
                ) : (
                  '—'
                ),
            },
            {
              title: '操作',
              width: 90,
              render: (_, row) => <a onClick={() => void openDetail(row)}>详情</a>,
            },
          ]}
        />
      </Card>

      <Drawer
        title={detail ? `客户 ${detail.nickname || detail.user_id}` : '客户详情'}
        open={open}
        width={560}
        onClose={() => setOpen(false)}
      >
        {detailLoading ? (
          <div style={{ textAlign: 'center', padding: 'var(--ops-space-8) 0' }}>
            <Spin />
          </div>
        ) : detail ? (
          <Space direction="vertical" size={16} style={{ width: '100%' }}>
            <Descriptions column={1} size="small" bordered>
              <Descriptions.Item label="手机号">{detail.phone || '—'}</Descriptions.Item>
              <Descriptions.Item label="出发城市">{detail.departure_city || '—'}</Descriptions.Item>
              <Descriptions.Item label="注册时间">
                {detail.register_time ? dayjs(detail.register_time).format('YYYY-MM-DD HH:mm') : '—'}
              </Descriptions.Item>
              <Descriptions.Item label="兴趣标签">
                {(detail.preference_tags ?? []).length > 0
                  ? detail.preference_tags.map((tag) => (
                      <Tag key={tag} color="blue">
                        {tag}
                      </Tag>
                    ))
                  : '—'}
              </Descriptions.Item>
              <Descriptions.Item label="偏好目的地">
                {(detail.preference_destinations ?? []).join('、') || '—'}
              </Descriptions.Item>
            </Descriptions>

            <div>
              <div style={{ marginBottom: 'var(--ops-space-2)', fontWeight: 500 }}>历史订单（最近 20 条）</div>
              {/* 详情抽屉内嵌小表：保留普通 Table（嵌套小表不组件化），rowKey 与空态齐全 */}
              <Table
                rowKey="order_no"
                size="small"
                pagination={false}
                dataSource={detail.orders}
                locale={{ emptyText: '暂无订单' }}
                columns={[
                  { title: '订单号', dataIndex: 'order_no' },
                  { title: '线路', dataIndex: 'route_title' },
                  { title: '金额', dataIndex: 'amount', width: 100, align: 'right', render: (value: string) => `¥${value}` },
                  { title: '状态', dataIndex: 'status', width: 90 },
                ]}
              />
            </div>

            <div>
              <div style={{ marginBottom: 'var(--ops-space-2)', fontWeight: 500 }}>回访备注</div>
              <Input.TextArea
                rows={3}
                maxLength={500}
                showCount
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="记录客户的偏好、顾虑、跟进结论（最多 500 字）"
              />
              <Permission code="customer:customer:update">
                <Button type="primary" style={{ marginTop: 'var(--ops-space-2)' }} loading={busy} onClick={() => void saveNote()}>
                  保存备注
                </Button>
              </Permission>
            </div>
          </Space>
        ) : (
          <div style={{ color: 'var(--ops-color-text-tertiary)' }}>暂无数据</div>
        )}
      </Drawer>
    </>
  )
}
