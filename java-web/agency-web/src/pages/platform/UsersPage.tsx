import { useCallback, useEffect, useState } from 'react'
import {
  Button,
  Card,
  Form,
  Input,
  Modal,
  Radio,
  Select,
  Space,
  Switch,
  Tag,
  Typography,
  message,
} from 'antd'
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons'
import { api, ApiError, qs } from '../../lib/http'
import type { AgencyRow, PageResult, RoleRow, UserRow } from '../../lib/types'
import { Permission } from '../../components/Permission'
import { DataTable, PageHeader, SearchForm } from '../../components/common'

const { Text } = Typography

/** 查询默认值：重置时表单与真实查询条件必须同时回到这里（ALL = 不按类型过滤）。 */
const DEFAULTS = { userType: 'ALL', status: undefined, keyword: '' } as const

interface UserFilter {
  userType: string
  status?: string
  keyword?: string
}

function statusTag(status: UserRow['status']) {
  return status === 'ACTIVE' ? <Tag color="green">正常</Tag> : <Tag color="red">已禁用</Tag>
}

/** 新建账号表单。RBAC 建号口径：手机号即账号名，密码至少 8 位，角色至少 1 个。 */
interface CreateUserValues {
  mobile: string
  password: string
  nickname?: string
  agency_id?: string
  role_ids: string[]
}

/** 编辑表单：昵称 + 全量覆盖角色（Node 的 PUT /admin/users/:id 是 delete-all-then-insert）。 */
interface UpdateUserValues {
  nickname?: string
  role_ids: string[]
}

export default function UsersPage() {
  const [userForm] = Form.useForm<UserFilter>()
  const [rows, setRows] = useState<UserRow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(10)
  const [keyword, setKeyword] = useState('')
  const [userType, setUserType] = useState<string>(DEFAULTS.userType)
  const [status, setStatus] = useState<string | undefined>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [roles, setRoles] = useState<RoleRow[]>([])
  /** 建号时的「所属机构」候选：只列启用中的旅行社，平台运营中心单独放最后 */
  const [agencies, setAgencies] = useState<AgencyRow[]>([])
  const [createOpen, setCreateOpen] = useState(false)
  const [createForm] = Form.useForm<CreateUserValues>()
  const [editing, setEditing] = useState<UserRow | null>(null)
  const [editForm] = Form.useForm<UpdateUserValues>()
  const [busy, setBusy] = useState(false)
  /** 启停开关按行加锁：请求进行中禁用该行开关，避免连续点击发出并发 PATCH */
  const [togglingId, setTogglingId] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await api.get<PageResult<UserRow>>(
        `/api/platform/users${qs({
          page, size, sort: '-created_at', keyword,
          user_type: userType === 'ALL' ? undefined : userType,
          status,
        })}`,
      )
      setRows(data.list)
      setTotal(data.total)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [page, size, keyword, userType, status])

  useEffect(() => {
    void load()
  }, [load])

  /** 角色下拉在打开弹窗时才拉取——页面初始少一次请求，且保证角色数据新鲜。 */
  async function loadRoles() {
    try {
      const data = await api.get<PageResult<RoleRow>>('/api/platform/roles')
      setRoles(data.list.filter((role) => role.status === 'ENABLED'))
    } catch (e) {
      // 角色下拉失败只影响弹窗，不影响列表：弹窗内提示即可
      message.error('角色列表加载失败：' + (e instanceof ApiError ? e.message : String(e)))
    }
  }

  async function loadAgencies() {
    try {
      const data = await api.get<PageResult<AgencyRow>>('/api/platform/agencies?page=1&size=100&sort=-created_at')
      setAgencies(data.list)
    } catch (e) {
      message.error('机构列表加载失败：' + (e instanceof ApiError ? e.message : String(e)))
    }
  }

  async function openCreate() {
    createForm.resetFields()
    setCreateOpen(true)
    await Promise.all([loadRoles(), loadAgencies()])
  }

  async function openEdit(row: UserRow) {
    setEditing(row)
    editForm.resetFields()
    editForm.setFieldsValue({ nickname: row.nickname ?? undefined, role_ids: [] })
    await loadRoles()
    // role_names 是 GROUP_CONCAT 的展示字符串，按名称映射回 role_id 预填
    try {
      const data = await api.get<PageResult<RoleRow>>('/api/platform/roles')
      const currentNames = (row.role_names ?? '').split(',').map((name) => name.trim())
      editForm.setFieldsValue({
        role_ids: data.list.filter((role) => currentNames.includes(role.name)).map((role) => role.role_id),
      })
    } catch {
      /* 角色映射失败时保持空选，用户手动勾选即可 */
    }
  }

  async function submitCreate() {
    const values = await createForm.validateFields()
    setBusy(true)
    try {
      await api.post('/api/platform/users', {
        mobile: values.mobile.trim(),
        password: values.password,
        nickname: values.nickname?.trim() || undefined,
        agency_id: values.agency_id || undefined,
        role_ids: values.role_ids,
      })
      message.success('账号已创建')
      setCreateOpen(false)
      setPage(1)
      await load()
    } catch (e) {
      // 提交失败只在弹窗上下文提示，不顶掉整页列表
      message.error('创建失败：' + (e instanceof ApiError ? e.message : String(e)))
    } finally {
      setBusy(false)
    }
  }

  async function submitEdit() {
    if (!editing) return
    const values = await editForm.validateFields()
    setBusy(true)
    try {
      await api.put(`/api/platform/users/${editing.user_id}`, {
        nickname: values.nickname?.trim() || undefined,
        role_ids: values.role_ids,
      })
      message.success('账号已更新')
      setEditing(null)
      await load()
    } catch (e) {
      message.error('保存失败：' + (e instanceof ApiError ? e.message : String(e)))
    } finally {
      setBusy(false)
    }
  }

  /** 启停用走 platform PATCH（ACTIVE/DISABLED 口径），禁用即撤销该账号全部会话。 */
  async function toggleStatus(row: UserRow, checked: boolean) {
    if (togglingId) return
    setTogglingId(row.user_id)
    try {
      await api.patch(`/api/platform/users/${row.user_id}`, { status: checked ? 'ACTIVE' : 'DISABLED' })
      message.success(checked ? '账号已启用' : '账号已禁用（会话已全部撤销）')
      await load()
    } catch (e) {
      message.error('状态变更失败：' + (e instanceof ApiError ? e.message : String(e)))
    } finally {
      setTogglingId(null)
    }
  }

  return (
    <Space direction="vertical" size={16} style={{ width: '100%' }}>
      <PageHeader
        title="账号管理"
        description="后台账号与游客账号的查询、新建、编辑与启停；禁用会立即撤销该账号全部会话"
        extra={
          <Space>
            <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
              刷新
            </Button>
            <Permission code="system:user:add">
              <Button type="primary" icon={<PlusOutlined />} onClick={() => void openCreate()}>
                新建账号
              </Button>
            </Permission>
          </Space>
        }
      />

      <Card>
        <SearchForm<UserFilter>
          form={userForm}
          initialValues={{ ...DEFAULTS }}
          loading={loading}
          onSearch={(values) => {
            setUserType(values.userType)
            setStatus(values.status)
            setKeyword(values.keyword?.trim() ?? '')
            setPage(1)
          }}
          onReset={() => {
            setUserType(DEFAULTS.userType)
            setStatus(DEFAULTS.status)
            setKeyword(DEFAULTS.keyword)
            setPage(1)
          }}
        >
          <Form.Item<UserFilter> name="userType" label="账号类型">
            {/* 选项少且固定，按操作方案第 10 节用 Radio.Group；"全部"承担清空筛选职责 */}
            <Radio.Group
              optionType="button"
              buttonStyle="solid"
              options={[
                { value: 'ALL', label: '全部' },
                { value: 'ADMIN', label: '后台账号' },
                { value: 'TOURIST', label: '游客' },
              ]}
            />
          </Form.Item>
          <Form.Item<UserFilter> name="status" label="状态">
            <Select
              allowClear
              placeholder="全部状态"
              style={{ width: 140 }}
              options={[
                { value: 'ACTIVE', label: '正常' },
                { value: 'DISABLED', label: '已禁用' },
              ]}
            />
          </Form.Item>
          <Form.Item<UserFilter> name="keyword" label="关键词">
            <Input allowClear placeholder="昵称 / 账号 / 手机号" style={{ width: 220 }} />
          </Form.Item>
        </SearchForm>
      </Card>

      <Card title="账号列表">
        <DataTable<UserRow>
          rowKey="user_id"
          loading={loading}
          error={error}
          onRetry={() => void load()}
          dataSource={rows}
          emptyText="暂无账号"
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
            { title: '账号', dataIndex: 'username', width: 140, render: (v: string) => <Text strong>{v}</Text> },
            { title: '昵称', dataIndex: 'nickname', width: 130, render: (v: string | null) => v || '—' },
            { title: '手机号', dataIndex: 'masked_phone', width: 140, render: (v: string | null) => v || '—' },
            {
              title: '角色',
              dataIndex: 'role_names',
              ellipsis: true,
              render: (v: string | null) =>
                v ? (
                  <Space wrap size={4}>
                    {v.split(',').map((name) => (
                      <Tag key={name} color="geekblue">
                        {name.trim()}
                      </Tag>
                    ))}
                  </Space>
                ) : (
                  '—'
                ),
            },
            {
              title: '所属机构',
              dataIndex: 'agency_name',
              width: 150,
              ellipsis: true,
              render: (v: string | null) => v || <Text type="secondary">平台直管</Text>,
            },
            { title: '最近登录', dataIndex: 'last_login_at', width: 170, render: (v: string | null) => v || '从未登录' },
            {
              title: '状态',
              dataIndex: 'status',
              width: 120,
              render: (v: UserRow['status'], row) =>
                // super 是内置超级管理员，Node 侧禁止变更，开关直接锁死避免点了必报错
                row.username === 'super' ? (
                  <Space size={6}>
                    {statusTag(v)}
                    <Text type="secondary" style={{ fontSize: 'var(--ops-font-size-xs)' }}>
                      内置
                    </Text>
                  </Space>
                ) : (
                  <Permission code="system:user:update">
                    <Switch
                      size="small"
                      checked={v === 'ACTIVE'}
                      disabled={togglingId === row.user_id}
                      onChange={(checked) => void toggleStatus(row, checked)}
                    />
                  </Permission>
                ),
            },
            {
              title: '操作',
              width: 80,
              render: (_, row) =>
                row.username === 'super' ? (
                  <Text type="secondary">—</Text>
                ) : (
                  <Permission code="system:user:update">
                    <a onClick={() => void openEdit(row)}>编辑</a>
                  </Permission>
                ),
            },
          ]}
        />
      </Card>

      <Modal
        title="新建后台账号"
        open={createOpen}
        onCancel={() => { if (!busy) setCreateOpen(false) }}
        onOk={() => void submitCreate()}
        confirmLoading={busy}
        okText="创建"
        cancelText="取消"
        destroyOnHidden
      >
        <Form form={createForm} layout="vertical">
          <Form.Item
            name="mobile"
            label="手机号（登录账号）"
            rules={[
              { required: true, message: '请输入手机号' },
              { pattern: /^1\d{10}$/, message: '请输入 11 位手机号' },
            ]}
            extra="账号名即手机号；创建后可在列表中编辑昵称与角色"
          >
            <Input placeholder="如：13800000001" maxLength={11} />
          </Form.Item>
          <Form.Item
            name="password"
            label="初始密码"
            rules={[
              { required: true, message: '请输入初始密码' },
              { min: 8, message: '至少 8 位' },
              { max: 72, message: '不超过 72 位' },
            ]}
          >
            <Input.Password placeholder="至少 8 位，建议字母 + 数字组合" autoComplete="new-password" />
          </Form.Item>
          <Form.Item name="nickname" label="昵称" rules={[{ max: 50, message: '不超过 50 字' }]}>
            <Input placeholder="选填" />
          </Form.Item>
          <Form.Item
            name="agency_id"
            label="所属机构"
            extra="后台账号必须归属机构：给旅行社建管理员时选该社；不选则挂平台运营中心（平台直管）"
          >
            <Select
              allowClear
              placeholder="不选 = 平台运营中心"
              showSearch
              optionFilterProp="label"
              options={agencies.map((agency) => ({
                value: agency.agency_id,
                label: `${agency.agency_name}（${agency.license_no}）${agency.status === 'ACTIVE' ? '' : ' · 已停用'}`,
              }))}
            />
          </Form.Item>
          <Form.Item
            name="role_ids"
            label="分配角色"
            rules={[{ required: true, message: '至少选择 1 个角色' }]}
          >
            <Select
              mode="multiple"
              placeholder="选择角色"
              options={roles.map((role) => ({
                value: role.role_id,
                label: `${role.name}（${role.code}）`,
              }))}
            />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={editing ? `编辑账号：${editing.username}` : '编辑账号'}
        open={editing !== null}
        onCancel={() => { if (!busy) setEditing(null) }}
        onOk={() => void submitEdit()}
        confirmLoading={busy}
        okText="保存"
        cancelText="取消"
        destroyOnHidden
      >
        {editing && (
          <>
            <Space direction="vertical" size={4} style={{ width: '100%', marginBottom: 12 }}>
              <Text type="warning" style={{ fontSize: 'var(--ops-font-size-sm)' }}>
                保存会全量覆盖角色：只保留本次勾选的角色，未勾选的将被移除。
              </Text>
            </Space>
            <Form form={editForm} layout="vertical">
              <Form.Item name="nickname" label="昵称" rules={[{ max: 50, message: '不超过 50 字' }]}>
                <Input />
              </Form.Item>
              <Form.Item
                name="role_ids"
                label="角色"
                rules={[{ required: true, message: '至少选择 1 个角色' }]}
              >
                <Select
                  mode="multiple"
                  placeholder="选择角色"
                  options={roles.map((role) => ({
                    value: role.role_id,
                    label: `${role.name}（${role.code}）`,
                  }))}
                />
              </Form.Item>
            </Form>
          </>
        )}
      </Modal>
    </Space>
  )
}
