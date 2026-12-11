import { useCallback, useEffect, useMemo, useState } from 'react'
import { Alert, Button, Card, Drawer, Form, Input, InputNumber, Modal, Select, Space, Table, Tag, Typography, message } from 'antd'
import { api, ApiError, qs } from '../../lib/http'
import type { GuideRow, PageResult, RouteRow, TeamMember, TeamRow, TeamStatus } from '../../lib/types'
import { Permission } from '../../components/Permission'
import { DataTable } from '../../components/common/DataTable'
import { PageHeader } from '../../components/common/PageHeader'

const { Text } = Typography

const STATUS: Record<string, { text: string; color: string }> = {
  RECRUITING: { text: '待出发', color: 'orange' },
  FULL: { text: '已成团', color: 'blue' },
  DEPARTED: { text: '进行中', color: 'geekblue' },
  FINISHED: { text: '已结束', color: 'green' },
}

/** 团队状态只能单向流转，选项由当前状态决定（与 Node 的 FLOW 表一致）。 */
const NEXT_STATUS: Partial<Record<TeamStatus, TeamStatus[]>> = {
  RECRUITING: ['FULL', 'DEPARTED', 'FINISHED'],
  FULL: ['DEPARTED', 'FINISHED'],
  DEPARTED: ['FINISHED'],
  FINISHED: [],
}

type TeamForm = { route_id: string; travel_date: string; max_members: number; remark?: string }
type AssignForm = { guide_id: string; status?: TeamStatus; max_members?: number }

/** 团队管理（S3）：列表/创建收编/成员抽屉/指派导游/状态流转。 */
export default function TeamsPage() {
  const [rows, setRows] = useState<TeamRow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [status, setStatus] = useState<string | undefined>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [routes, setRoutes] = useState<RouteRow[]>([])
  const [guides, setGuides] = useState<GuideRow[]>([])

  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<TeamRow | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [form] = Form.useForm<TeamForm>()
  const [assignForm] = Form.useForm<AssignForm>()

  const [drawerTeam, setDrawerTeam] = useState<TeamRow | null>(null)
  const [members, setMembers] = useState<TeamMember[]>([])
  const [membersLoading, setMembersLoading] = useState(false)
  const [membersError, setMembersError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await api.get<PageResult<TeamRow>>(`/api/agency/teams${qs({ page, size: 20, status })}`)
      setRows(data.list)
      setTotal(data.total)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e))
      setRows([])
    } finally {
      setLoading(false)
    }
  }, [page, status])

  useEffect(() => {
    void load()
  }, [load])

  // 创建团队要选线路；指派导游要选在用导游。两个下拉一次性拉好。
  useEffect(() => {
    void (async () => {
      try {
        const [routeData, guideData] = await Promise.all([
          api.get<PageResult<RouteRow>>(`/api/agency/routes${qs({ page: 1, size: 100, sort: '-created_at' })}`),
          api.get<PageResult<GuideRow>>(`/api/agency/guides${qs({ page: 1, size: 100, status: 'ACTIVE' })}`),
        ])
        setRoutes(routeData.list)
        setGuides(guideData.list)
      } catch {
        // 下拉拉不到不阻塞主列表；创建/指派时会由接口错误给出提示
      }
    })()
  }, [])

  async function openMembers(row: TeamRow) {
    setDrawerTeam(row)
    setMembers([])
    setMembersError(null)
    setMembersLoading(true)
    try {
      const data = await api.get<PageResult<TeamMember>>(`/api/agency/teams/${row.team_no}/members`)
      setMembers(data.list)
    } catch (e) {
      setMembersError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setMembersLoading(false)
    }
  }

  function openAssign(row: TeamRow) {
    setEditing(row)
    setActionError(null)
    assignForm.resetFields()
    assignForm.setFieldsValue({
      guide_id: row.guide_id ?? undefined,
      status: undefined,
      max_members: row.max_members,
    })
  }

  async function submitCreate() {
    setBusy(true)
    setActionError(null)
    try {
      const values = await form.validateFields()
      await api.post('/api/agency/teams', values)
      message.success('团队已创建，已支付订单成员自动收编')
      setCreating(false)
      form.resetFields()
      setPage(1)
      await load()
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function submitAssign() {
    if (!editing) return
    setBusy(true)
    setActionError(null)
    try {
      const values = await assignForm.validateFields()
      const payload: Record<string, unknown> = {}
      if (values.guide_id) payload.guide_id = values.guide_id
      if (values.status) payload.status = values.status
      if (values.max_members !== undefined) payload.max_members = values.max_members
      await api.put(`/api/agency/teams/${editing.team_no}`, payload)
      message.success('团队已更新')
      setEditing(null)
      await load()
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const columns = useMemo(
    () => [
      { title: '团号', dataIndex: 'team_no', width: 150 },
      { title: '线路', dataIndex: 'route_title', ellipsis: true, render: (v: string | null) => v ?? '—' },
      { title: '出行日期', dataIndex: 'travel_date', width: 120, render: (v: string) => v?.slice(0, 10) },
      { title: '导游', dataIndex: 'guide_name', width: 100, render: (v: string | null) => v ?? '未指派' },
      {
        title: '状态',
        dataIndex: 'status',
        width: 90,
        render: (v: string) => <Tag color={STATUS[v]?.color ?? 'default'}>{STATUS[v]?.text ?? v}</Tag>,
      },
      {
        title: '人数',
        width: 90,
        align: 'right' as const,
        render: (_: unknown, row: TeamRow) => `${row.member_count}/${row.max_members}`,
      },
      {
        title: '操作',
        width: 170,
        render: (_: unknown, row: TeamRow) => (
          <Space size={12}>
            <a onClick={() => void openMembers(row)}>成员</a>
            <Permission code="team:team:update">
              <a onClick={() => openAssign(row)}>调整</a>
            </Permission>
          </Space>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  const assignableStatuses = editing ? (NEXT_STATUS[editing.status] ?? []) : []

  return (
    <>
      <PageHeader
        title="团队管理"
        description="创建团队自动收编该线路该日期的已支付订单成员；状态单向流转，不可回退。"
        extra={
          <Permission code="team:team:add">
            <a onClick={() => { setCreating(true); setActionError(null); form.resetFields() }}>＋ 创建团队</a>
          </Permission>
        }
      />
      <Card>
        <Space style={{ marginBottom: 16 }} wrap>
          <Select
            allowClear
            placeholder="状态"
            style={{ width: 140 }}
            value={status}
            onChange={(v) => { setPage(1); setStatus(v) }}
            options={Object.entries(STATUS).map(([value, meta]) => ({ value, label: meta.text }))}
          />
          <Text type="secondary">共 {total} 个团队</Text>
        </Space>
        {actionError && (
          <Alert type="error" showIcon message={actionError} style={{ marginBottom: 16 }} closable onClose={() => setActionError(null)} />
        )}
        <DataTable<TeamRow>
          rowKey={(row) => row.id}
          loading={loading}
          error={error}
          onRetry={() => void load()}
          dataSource={rows}
          emptyText="还没有团队，点右上角创建"
          pagination={{ current: page, pageSize: 20, total, onChange: setPage, showTotal: (t) => `共 ${t} 条` }}
          columns={columns}
        />
      </Card>

      <Modal
        title="创建团队"
        open={creating}
        onCancel={() => setCreating(false)}
        onOk={() => void submitCreate()}
        okText="创建"
        confirmLoading={busy}
        destroyOnClose
      >
        <Form form={form} layout="vertical" style={{ marginTop: 16 }}>
          <Form.Item name="route_id" label="线路" rules={[{ required: true, message: '请选择线路' }]}>
            <Select
              showSearch
              optionFilterProp="label"
              placeholder="选择线路"
              options={routes.map((r) => ({ value: r.id, label: `${r.product_no} · ${r.title}` }))}
            />
          </Form.Item>
          <Form.Item name="travel_date" label="出行日期" rules={[{ required: true, message: '请选择出行日期' }]}>
            <Input placeholder="YYYY-MM-DD" />
          </Form.Item>
          <Form.Item name="max_members" label="人数上限" rules={[{ required: true }]} initialValue={20}>
            <InputNumber min={1} max={100} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="remark" label="备注">
            <Input.TextArea rows={2} maxLength={255} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={`调整团队 ${editing?.team_no ?? ''}`}
        open={Boolean(editing)}
        onCancel={() => setEditing(null)}
        onOk={() => void submitAssign()}
        okText="保存"
        confirmLoading={busy}
        destroyOnClose
      >
        <Form form={assignForm} layout="vertical" style={{ marginTop: 16 }}>
          <Form.Item name="guide_id" label="指派导游">
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="不选择则保持原导游"
              options={guides.map((g) => ({ value: g.id, label: `${g.name} · ${g.specialty ?? '未填语种'}` }))}
            />
          </Form.Item>
          <Form.Item name="status" label="状态流转">
            <Select
              allowClear
              placeholder={assignableStatuses.length ? '不改变状态' : '已结束，不可再流转'}
              disabled={assignableStatuses.length === 0}
              options={assignableStatuses.map((v) => ({ value: v, label: STATUS[v].text }))}
            />
          </Form.Item>
          <Form.Item name="max_members" label="人数上限">
            <InputNumber min={1} max={100} style={{ width: '100%' }} />
          </Form.Item>
        </Form>
      </Modal>

      <Drawer
        title={`团队成员 · ${drawerTeam?.team_no ?? ''}`}
        open={Boolean(drawerTeam)}
        onClose={() => setDrawerTeam(null)}
        width={640}
      >
        {membersError && <Alert type="error" showIcon message={membersError} />}
        <Table<TeamMember>
          rowKey={(row) => row.id}
          loading={membersLoading}
          dataSource={members}
          pagination={false}
          size="small"
          locale={{ emptyText: '暂无已收编的已支付订单成员' }}
          columns={[
            { title: '订单号', dataIndex: 'order_no', ellipsis: true },
            { title: '成员', dataIndex: 'member_name', width: 100 },
            { title: '手机号', dataIndex: 'member_phone', width: 130 },
            { title: '人数', dataIndex: 'people_count', width: 70, align: 'right' as const },
          ]}
        />
        <Button style={{ marginTop: 16 }} onClick={() => void load()}>
          刷新团队列表
        </Button>
      </Drawer>
    </>
  )
}
