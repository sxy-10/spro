import { useCallback, useEffect, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Drawer,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
  message,
} from 'antd'
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons'
import { api, ApiError, qs } from '../../lib/http'
import type { AgencyDetail, AgencyRow, PageResult } from '../../lib/types'
import { Permission } from '../../components/Permission'
import { DataTable, PageHeader, SearchForm } from '../../components/common'

const { Text } = Typography

function statusTag(status: AgencyRow['status']) {
  return status === 'ACTIVE' ? <Tag color="green">启用</Tag> : <Tag color="red">已停用</Tag>
}

/** 查询区字段。关键词与状态都为可选条件。 */
interface AgencySearchValues {
  keyword?: string
  status?: string
}

/** 新增/编辑共用表单字段。编辑时表单会预填整行数据。 */
interface AgencyFormValues {
  agency_name: string
  license_no: string
  contact_name?: string
  contact_phone?: string
  intro?: string
}

export default function AgenciesPage() {
  const [rows, setRows] = useState<AgencyRow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(10)
  const [keyword, setKeyword] = useState('')
  const [status, setStatus] = useState<string | undefined>()
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)

  const [editing, setEditing] = useState<AgencyRow | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [form] = Form.useForm<AgencyFormValues>()
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [togglingId, setTogglingId] = useState<string | null>(null)

  const [detail, setDetail] = useState<AgencyDetail | null>(null)
  const [detailOpen, setDetailOpen] = useState(false)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const data = await api.get<PageResult<AgencyRow>>(
        `/api/platform/agencies${qs({ page, size, sort: '-created_at', keyword, status })}`,
      )
      setRows(data.list)
      setTotal(data.total)
    } catch (e) {
      setLoadError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [page, size, keyword, status])

  useEffect(() => {
    void load()
  }, [load])

  function handleSearch(values: AgencySearchValues) {
    setKeyword((values.keyword ?? '').trim())
    setStatus(values.status)
    setPage(1)
  }

  function handleReset() {
    setKeyword('')
    setStatus(undefined)
    setPage(1)
  }

  function openCreate() {
    setEditing(null)
    form.resetFields()
    setFormOpen(true)
  }

  function openEdit(row: AgencyRow) {
    setEditing(row)
    form.setFieldsValue({
      agency_name: row.agency_name,
      license_no: row.license_no,
      contact_name: row.contact_name ?? undefined,
      contact_phone: row.contact_phone ?? undefined,
    })
    setFormOpen(true)
  }

  async function submitForm() {
    const values = await form.validateFields()
    setActionError(null)
    setBusy(true)
    try {
      if (editing) {
        await api.put(`/api/platform/agencies/${editing.agency_id}`, values)
        message.success('旅行社信息已保存')
      } else {
        await api.post('/api/platform/agencies', values)
        message.success('旅行社已创建')
        setPage(1)
      }
      setFormOpen(false)
      await load()
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function toggleStatus(row: AgencyRow) {
    const next = row.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE'
    setActionError(null)
    setTogglingId(row.agency_id)
    try {
      await api.patch(`/api/platform/agencies/${row.agency_id}`, { status: next })
      message.success(next === 'DISABLED' ? '已停用（旅行社名下管理员账号同步禁用）' : '已启用')
      await load()
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setTogglingId(null)
    }
  }

  async function openDetail(row: AgencyRow) {
    setDetailOpen(true)
    setDetail(null)
    setDetailError(null)
    setDetailLoading(true)
    try {
      const data = await api.get<AgencyDetail>(`/api/platform/agencies/${row.agency_id}`)
      setDetail(data)
    } catch (e) {
      setDetailError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setDetailLoading(false)
    }
  }

  return (
    <>
      <PageHeader
        title="旅行社管理"
        description="维护平台入驻旅行社信息、启用状态与管理员账号。"
        extra={
          <Space size={8} wrap>
            <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading} />
            <Permission code="system:agency:add">
              <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
                新增旅行社
              </Button>
            </Permission>
          </Space>
        }
      />

      <Card title="旅行社列表">
        {actionError && (
          <Alert
            type="error"
            showIcon
            message={actionError}
            style={{ marginBottom: 'var(--ops-space-3)' }}
          />
        )}

        <SearchForm<AgencySearchValues> onSearch={handleSearch} onReset={handleReset} loading={loading}>
          <Form.Item name="keyword" label="关键词">
            <Input allowClear placeholder="旅行社名称 / 许可证号" />
          </Form.Item>
          <Form.Item name="status" label="状态">
            <Select
              allowClear
              placeholder="选择状态"
              options={[
                { value: 'ACTIVE', label: '启用' },
                { value: 'DISABLED', label: '已停用' },
              ]}
            />
          </Form.Item>
        </SearchForm>

        <DataTable<AgencyRow>
          rowKey="agency_id"
          loading={loading}
          error={loadError}
          onRetry={() => void load()}
          dataSource={rows}
          scroll={{ x: 1100 }}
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
            { title: '旅行社名称', dataIndex: 'agency_name', render: (v: string) => <Text strong>{v}</Text> },
            { title: '许可证号', dataIndex: 'license_no', width: 170 },
            { title: '联系人', dataIndex: 'contact_name', width: 110, render: (v: string | null) => v || '—' },
            { title: '联系电话', dataIndex: 'contact_phone', width: 140, render: (v: string | null) => v || '—' },
            { title: '在售产品', dataIndex: 'onsale_products', width: 100, align: 'right' },
            { title: '订单数', dataIndex: 'order_count', width: 90, align: 'right' },
            { title: '状态', dataIndex: 'status', width: 90, render: statusTag },
            { title: '创建时间', dataIndex: 'created_at', width: 170 },
            {
              title: '操作',
              width: 180,
              render: (_, row) => (
                <Space size={8}>
                  <Button type="link" size="small" onClick={() => void openDetail(row)}>
                    详情
                  </Button>
                  <Permission code="system:agency:update">
                    <Button type="link" size="small" onClick={() => openEdit(row)}>
                      编辑
                    </Button>
                    <Popconfirm
                      title={row.status === 'ACTIVE' ? '确认停用该旅行社？' : '确认启用该旅行社？'}
                      description={
                        row.status === 'ACTIVE'
                          ? '旅行社名下的管理员账号将被一并禁用。'
                          : '旅行社名下的管理员账号将恢复可用。'
                      }
                      okText={row.status === 'ACTIVE' ? '停用' : '启用'}
                      cancelText="取消"
                      onConfirm={() => void toggleStatus(row)}
                    >
                      <Button
                        type="link"
                        size="small"
                        danger={row.status === 'ACTIVE'}
                        loading={togglingId === row.agency_id}
                        disabled={togglingId !== null && togglingId !== row.agency_id}
                      >
                        {row.status === 'ACTIVE' ? '停用' : '启用'}
                      </Button>
                    </Popconfirm>
                  </Permission>
                </Space>
              ),
            },
          ]}
        />
      </Card>

      <Modal
        title={editing ? `编辑旅行社：${editing.agency_name}` : '新增旅行社'}
        open={formOpen}
        onCancel={() => setFormOpen(false)}
        onOk={() => void submitForm()}
        confirmLoading={busy}
        okText={editing ? '保存' : '创建'}
        cancelText="取消"
        destroyOnHidden
      >
        <Form form={form} layout="vertical" style={{ marginTop: 'var(--ops-space-2)' }}>
          <Form.Item
            name="agency_name"
            label="旅行社名称"
            rules={[
              { required: true, message: '请输入旅行社名称' },
              { max: 100, message: '不超过 100 字' },
            ]}
          >
            <Input placeholder="如：四川山水行国际旅行社" />
          </Form.Item>
          <Form.Item
            name="license_no"
            label="许可证号"
            rules={[
              { required: true, message: '请输入许可证号' },
              { min: 4, message: '至少 4 个字符' },
              { max: 50, message: '不超过 50 个字符' },
            ]}
          >
            <Input placeholder="如：L-SC-100001" />
          </Form.Item>
          <Form.Item name="contact_name" label="联系人" rules={[{ max: 50, message: '不超过 50 字' }]}>
            <Input />
          </Form.Item>
          <Form.Item name="contact_phone" label="联系电话" rules={[{ max: 20, message: '不超过 20 个字符' }]}>
            <Input />
          </Form.Item>
          <Form.Item name="intro" label="简介" rules={[{ max: 500, message: '不超过 500 字' }]}>
            <Input.TextArea rows={3} showCount maxLength={500} />
          </Form.Item>
        </Form>
      </Modal>

      <Drawer
        title={detail ? `旅行社详情：${detail.agency_name}` : '旅行社详情'}
        open={detailOpen}
        width={560}
        onClose={() => setDetailOpen(false)}
      >
        {detailError ? (
          <Alert type="error" showIcon message={detailError} />
        ) : detail ? (
          <Space direction="vertical" size={16} style={{ width: '100%' }}>
            <Descriptions column={1} size="small" bordered>
              <Descriptions.Item label="状态">{statusTag(detail.status)}</Descriptions.Item>
              <Descriptions.Item label="许可证号">{detail.license_no}</Descriptions.Item>
              <Descriptions.Item label="联系人">{detail.contact_name || '—'}</Descriptions.Item>
              <Descriptions.Item label="联系电话">{detail.contact_phone || '—'}</Descriptions.Item>
              <Descriptions.Item label="创建时间">{detail.created_at}</Descriptions.Item>
              <Descriptions.Item label="在售产品">{detail.stats.onsale_products}</Descriptions.Item>
              <Descriptions.Item label="累计订单">{detail.stats.order_count}</Descriptions.Item>
              <Descriptions.Item label="累计流水">¥{detail.stats.total_amount}</Descriptions.Item>
              <Descriptions.Item label="简介">{detail.intro || '—'}</Descriptions.Item>
            </Descriptions>

            <div>
              <Text strong>旅行社管理员</Text>
              <DataTable
                rowKey="username"
                size="small"
                pagination={false}
                style={{ marginTop: 'var(--ops-space-2)' }}
                dataSource={detail.members}
                emptyText="该旅行社暂无管理员账号"
                columns={[
                  { title: '账号', dataIndex: 'username' },
                  { title: '昵称', dataIndex: 'nickname', render: (v: string | null) => v || '—' },
                  {
                    title: '状态',
                    dataIndex: 'status',
                    width: 90,
                    render: (v: string) => (v === 'ACTIVE' ? <Tag color="green">正常</Tag> : <Tag color="red">禁用</Tag>),
                  },
                  {
                    title: '最近登录',
                    dataIndex: 'last_login_at',
                    width: 170,
                    render: (v: string | null) => v || '从未登录',
                  },
                ]}
              />
            </div>
          </Space>
        ) : (
          <Spin />
        )}
      </Drawer>
    </>
  )
}
