import { useCallback, useEffect, useState } from 'react'
import { Alert, Button, Card, DatePicker, Form, Input, InputNumber, Select, Space, Tag, Typography, message } from 'antd'
import { useNavigate } from 'react-router-dom'
import dayjs from 'dayjs'
import { api, ApiError, qs } from '../../lib/http'
import type { PageResult, PlanRow } from '../../lib/types'
import { DataTable } from '../../components/common/DataTable'
import { PageHeader } from '../../components/common/PageHeader'

const { Text } = Typography

const STATUS: Record<string, { text: string; color: string }> = {
  DRAFT: { text: '草稿', color: 'default' },
  PLANNING: { text: '规划中', color: 'blue' },
  PENDING_CONFIRM: { text: '待确认', color: 'orange' },
  OPTIMIZING: { text: '优化中', color: 'geekblue' },
  CONFIRMED: { text: '已确认', color: 'green' },
  EXPORTED: { text: '已导出', color: 'cyan' },
  ARCHIVED: { text: '已归档', color: 'default' },
}

type GenerateForm = {
  destination: string
  range: [dayjs.Dayjs, dayjs.Dayjs]
  budget?: number
  tags?: string[]
  prompt?: string
}

/** AI 规划（S3，分工外补做）：生成行程方案 + 方案列表。复用 C 端 /v1/plans，BFF 只透传。 */
export default function PlansPage() {
  const navigate = useNavigate()
  const [rows, setRows] = useState<PlanRow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [status, setStatus] = useState<string | undefined>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [generating, setGenerating] = useState(false)
  const [form] = Form.useForm<GenerateForm>()

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await api.get<PageResult<PlanRow>>(`/api/agency/plans${qs({ page, size: 20, status })}`)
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

  async function generate() {
    setGenerating(true)
    setError(null)
    try {
      const values = await form.validateFields()
      const [start, end] = values.range
      // Node 的 planInput 要 ISO datetime（无时区偏移，utc schema）；日期补成 UTC 零点。
      // 不用 dayjs 的 utc() 插件（未加载），直接拼 Z 后缀。
      const payload = {
        destination: values.destination,
        start_date: `${start.format('YYYY-MM-DD')}T00:00:00.000Z`,
        end_date: `${end.format('YYYY-MM-DD')}T00:00:00.000Z`,
        budget: values.budget ? String(values.budget) : undefined,
        tags: values.tags,
        prompt: values.prompt,
      }
      const created = await api.post<{ plan_id: string }>('/api/agency/plans', payload)
      message.success('行程方案已生成')
      form.resetFields()
      navigate(`/agency/plans/${created.plan_id}`)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e))
    } finally {
      setGenerating(false)
    }
  }

  const columns = [
    { title: '方案标题', dataIndex: 'title', ellipsis: true },
    {
      title: '状态',
      dataIndex: 'status',
      width: 110,
      render: (v: string) => <Tag color={STATUS[v]?.color ?? 'default'}>{STATUS[v]?.text ?? v}</Tag>,
    },
    {
      title: '天数',
      width: 80,
      align: 'right' as const,
      render: (_: unknown, row: PlanRow) => `${row.days_count}天${row.nights_count}晚`,
    },
    {
      title: '预算',
      dataIndex: 'total_budget_rmb',
      width: 110,
      align: 'right' as const,
      render: (v: string) => `¥${Number(v || 0).toLocaleString('zh-CN')}`,
    },
    {
      title: '创建时间',
      dataIndex: 'created_at',
      width: 170,
      render: (v: string) => v?.slice(0, 19).replace('T', ' '),
    },
    {
      title: '操作',
      width: 80,
      render: (_: unknown, row: PlanRow) => <a onClick={() => navigate(`/agency/plans/${row.plan_id}`)}>查看</a>,
    },
  ]

  return (
    <>
      <PageHeader title="AI 规划" description="输入目的地与出行日期，由 AI 生成可直接查看的行程方案。" />

      <Card title="生成行程方案" style={{ marginBottom: 16 }}>
        {error && (
          <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }} closable onClose={() => setError(null)} />
        )}
        <Form form={form} layout="vertical">
          <Space align="start" size={16} wrap style={{ width: '100%' }}>
            <Form.Item name="destination" label="目的地" rules={[{ required: true, message: '请填写目的地' }]}>
              <Input placeholder="如：成都" style={{ width: 180 }} />
            </Form.Item>
            <Form.Item
              name="range"
              label="出行日期"
              rules={[{ required: true, message: '请选择起止日期（1–30 天）' }]}
            >
              <DatePicker.RangePicker style={{ width: 260 }} />
            </Form.Item>
            <Form.Item name="budget" label="预算（元）">
              <InputNumber min={1} max={999999999} placeholder="如 5000" style={{ width: 140 }} />
            </Form.Item>
            <Form.Item name="tags" label="偏好标签">
              <Select mode="tags" placeholder="如：美食、亲子" style={{ width: 200 }} />
            </Form.Item>
            <Form.Item name="prompt" label="补充需求">
              <Input placeholder="如：带老人，节奏慢些" style={{ width: 220 }} />
            </Form.Item>
          </Space>
          <Button type="primary" loading={generating} onClick={() => void generate()}>
            生成方案
          </Button>
        </Form>
      </Card>

      <Card title="我的方案">
        <Space style={{ marginBottom: 16 }} wrap>
          <Select
            allowClear
            placeholder="状态"
            style={{ width: 140 }}
            value={status}
            onChange={(v) => { setPage(1); setStatus(v) }}
            options={Object.entries(STATUS).map(([value, meta]) => ({ value, label: meta.text }))}
          />
          <Text type="secondary">共 {total} 份方案</Text>
        </Space>
        <DataTable<PlanRow>
          rowKey={(row) => row.plan_id}
          loading={loading}
          error={error}
          onRetry={() => void load()}
          dataSource={rows}
          emptyText="还没有方案，先在上方生成一份"
          pagination={{ current: page, pageSize: 20, total, onChange: setPage, showTotal: (t) => `共 ${t} 条` }}
          columns={columns}
        />
      </Card>
    </>
  )
}
