import { useCallback, useEffect, useMemo, useState } from 'react'
import { Alert, Card, Form, Input, Modal, Select, Space, Tag, Typography, message } from 'antd'
import { api, ApiError, qs } from '../../lib/http'
import type { GuideRow, PageResult } from '../../lib/types'
import { Permission } from '../../components/Permission'
import { DataTable } from '../../components/common/DataTable'
import { PageHeader } from '../../components/common/PageHeader'

const { Text } = Typography

type GuideForm = {
  name: string
  gender: '男' | '女'
  phone: string
  license_no: string
  specialty?: string
  bio?: string
}

const STATUS: Record<string, { text: string; color: string }> = {
  ACTIVE: { text: '在用', color: 'green' },
  DISABLED: { text: '已停用', color: 'default' },
}

/** 导游管理（S3）：列表/筛选/新增/编辑/启用停用，权限码与 Node requireAction 同码。 */
export default function GuidesPage() {
  const [rows, setRows] = useState<GuideRow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [keyword, setKeyword] = useState('')
  const [status, setStatus] = useState<string | undefined>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<GuideRow | 'new' | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [form] = Form.useForm<GuideForm>()

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await api.get<PageResult<GuideRow>>(
        `/api/agency/guides${qs({ page, size: 20, keyword, status })}`,
      )
      setRows(data.list)
      setTotal(data.total)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e))
      setRows([])
    } finally {
      setLoading(false)
    }
  }, [page, keyword, status])

  useEffect(() => {
    void load()
  }, [load])

  function openNew() {
    setEditing('new')
    setActionError(null)
    form.resetFields()
    form.setFieldsValue({ gender: '男' })
  }

  function openEdit(row: GuideRow) {
    setEditing(row)
    setActionError(null)
    form.setFieldsValue({
      name: row.name,
      gender: row.gender,
      phone: row.masked_phone ?? '',
      license_no: row.license_no,
      specialty: row.specialty ?? undefined,
      bio: row.bio ?? undefined,
    })
  }

  async function submit() {
    if (!editing) return
    setBusy(true)
    setActionError(null)
    try {
      // 手机号是脱敏回显（138****1234），编辑时必须让用户重新输入完整号码才提交。
      const values = await form.validateFields()
      if (/\*/.test(values.phone)) {
        setActionError('手机号已脱敏，请重新输入完整的 11 位手机号')
        return
      }
      const payload = {
        name: values.name,
        gender: values.gender,
        phone: values.phone,
        license_no: values.license_no,
        specialty: values.specialty,
        bio: values.bio,
      }
      if (editing === 'new') {
        await api.post('/api/agency/guides', payload)
        message.success('导游已新增')
      } else {
        await api.put(`/api/agency/guides/${editing.id}`, payload)
        message.success('导游信息已更新')
      }
      setEditing(null)
      await load()
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function toggleStatus(row: GuideRow) {
    setBusy(true)
    setActionError(null)
    try {
      const next = row.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE'
      await api.patch(`/api/agency/guides/${row.id}`, { status: next })
      message.success(next === 'ACTIVE' ? '导游已启用' : '导游已停用')
      await load()
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const columns = useMemo(
    () => [
      { title: '姓名', dataIndex: 'name', width: 100 },
      { title: '手机号', dataIndex: 'masked_phone', width: 130 },
      { title: '语种/特长', dataIndex: 'specialty', ellipsis: true, render: (v: string | null) => v ?? '—' },
      {
        title: '状态',
        dataIndex: 'status',
        width: 90,
        render: (v: string) => <Tag color={STATUS[v]?.color ?? 'default'}>{STATUS[v]?.text ?? v}</Tag>,
      },
      { title: '接团数', dataIndex: 'team_count', width: 80, align: 'right' as const },
      {
        title: '操作',
        width: 150,
        render: (_: unknown, row: GuideRow) => (
          <Space size={12}>
            <Permission code="guide:guide:update">
              <a onClick={() => openEdit(row)}>编辑</a>
            </Permission>
            <Permission code="guide:guide:delete">
              <a onClick={() => void toggleStatus(row)}>{row.status === 'ACTIVE' ? '停用' : '启用'}</a>
            </Permission>
          </Space>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  return (
    <>
      <PageHeader
        title="导游管理"
        description="维护本社导游档案、语种特长与启用状态；手机号脱敏展示。"
        extra={
          <Permission code="guide:guide:add">
            <a onClick={openNew}>＋ 新增导游</a>
          </Permission>
        }
      />
      <Card>
        <Space style={{ marginBottom: 16 }} wrap>
          <Input.Search
            allowClear
            placeholder="姓名 / 导游证号"
            style={{ width: 240 }}
            onSearch={(v) => {
              setPage(1)
              setKeyword(v)
            }}
          />
          <Select
            allowClear
            placeholder="状态"
            style={{ width: 120 }}
            value={status}
            onChange={(v) => {
              setPage(1)
              setStatus(v)
            }}
            options={[
              { value: 'ACTIVE', label: '在用' },
              { value: 'DISABLED', label: '已停用' },
            ]}
          />
          <Text type="secondary">共 {total} 名导游</Text>
        </Space>
        {actionError && (
          <Alert type="error" showIcon message={actionError} style={{ marginBottom: 16 }} closable onClose={() => setActionError(null)} />
        )}
        <DataTable<GuideRow>
          rowKey={(row) => row.id}
          loading={loading}
          error={error}
          onRetry={() => void load()}
          dataSource={rows}
          emptyText="还没有导游档案，点右上角新增"
          pagination={{ current: page, pageSize: 20, total, onChange: setPage, showTotal: (t) => `共 ${t} 条` }}
          columns={columns}
        />
      </Card>

      <Modal
        title={editing === 'new' ? '新增导游' : '编辑导游'}
        open={Boolean(editing)}
        onCancel={() => setEditing(null)}
        onOk={() => void submit()}
        okText="保存"
        confirmLoading={busy}
        destroyOnClose
      >
        <Form form={form} layout="vertical" style={{ marginTop: 16 }}>
          <Form.Item name="name" label="姓名" rules={[{ required: true, max: 50, message: '请填写姓名' }]}>
            <Input placeholder="导游姓名" />
          </Form.Item>
          <Form.Item name="gender" label="性别" rules={[{ required: true }]}>
            <Select options={[{ value: '男', label: '男' }, { value: '女', label: '女' }]} />
          </Form.Item>
          <Form.Item
            name="phone"
            label="手机号"
            rules={[{ required: true, pattern: /^1\d{10}$/, message: '请填写 11 位手机号' }]}
          >
            <Input placeholder="11 位手机号" maxLength={11} />
          </Form.Item>
          <Form.Item
            name="license_no"
            label="导游证号"
            rules={[{ required: true, min: 4, max: 32, message: '请填写导游证号' }]}
          >
            <Input placeholder="导游证号" />
          </Form.Item>
          <Form.Item name="specialty" label="语种/特长">
            <Input placeholder="如：英语 / 日语 / 亲子" maxLength={50} />
          </Form.Item>
          <Form.Item name="bio" label="简介">
            <Input.TextArea rows={3} maxLength={500} />
          </Form.Item>
        </Form>
      </Modal>
    </>
  )
}
