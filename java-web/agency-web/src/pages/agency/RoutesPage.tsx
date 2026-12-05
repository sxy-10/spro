import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Alert, Button, Card, Form, Input, Select, Space, Tag } from 'antd'
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons'
import { api, ApiError, qs } from '../../lib/http'
import type { PageResult, RouteRow } from '../../lib/types'
import { Permission } from '../../components/Permission'
import { PageHeader } from '../../components/common/PageHeader'
import { SearchForm } from '../../components/common/SearchForm'
import { DataTable } from '../../components/common/DataTable'

const STATUS: Record<string, { text: string; color: string }> = {
  DRAFT: { text: '草稿', color: 'default' },
  ON_SALE: { text: '在售', color: 'green' },
  OFF_SALE: { text: '已下架', color: 'red' },
}

interface RouteSearchValues {
  keyword?: string
  status?: string
}

export default function RoutesPage() {
  const [rows, setRows] = useState<RouteRow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(10)
  const [keyword, setKeyword] = useState('')
  const [status, setStatus] = useState<string | undefined>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await api.get<PageResult<RouteRow>>(
        `/api/agency/routes${qs({ page, size, sort: '-created_at', keyword, status })}`,
      )
      setRows(data.list)
      setTotal(data.total)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [page, size, keyword, status])

  useEffect(() => {
    void load()
  }, [load])

  // 查询/重置统一走 SearchForm：查询回第一页（C2 契约），重置恢复默认条件
  function handleSearch(values: RouteSearchValues) {
    setKeyword((values.keyword ?? '').trim())
    setStatus(values.status || undefined)
    setPage(1)
  }

  function handleReset() {
    setKeyword('')
    setStatus(undefined)
    setPage(1)
  }

  return (
    <>
      <PageHeader
        title="线路管理"
        description="维护旅行社在售线路：新建、编辑与库存入口。"
        extra={
          <Space size={8} wrap>
            <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading} />
            <Permission code="route:line:add">
              <Link to="/agency/routes/new">
                <Button type="primary" icon={<PlusOutlined />}>新建线路</Button>
              </Link>
            </Permission>
          </Space>
        }
      />

      <Card title="线路列表">
        {actionError && (
          <Alert
            type="error"
            showIcon
            message={actionError}
            style={{ marginBottom: 'var(--ops-space-3)' }}
          />
        )}

        <SearchForm<RouteSearchValues> onSearch={handleSearch} onReset={handleReset} loading={loading}>
          <Form.Item name="keyword" label="关键词">
            <Input allowClear placeholder="线路名称 / 产品编号" />
          </Form.Item>
          <Form.Item name="status" label="状态">
            <Select
              allowClear
              placeholder="选择状态"
              options={Object.entries(STATUS).map(([value, meta]) => ({ value, label: meta.text }))}
            />
          </Form.Item>
        </SearchForm>

        <DataTable<RouteRow>
          rowKey="id"
          loading={loading}
          error={error}
          onRetry={() => void load()}
          dataSource={rows}
          scroll={{ x: 1140 }}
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
            { title: '产品编号', dataIndex: 'product_no', width: 160 },
            { title: '线路名称', dataIndex: 'title', width: 220 },
            { title: '目的地', dataIndex: 'destination', width: 120 },
            { title: '天数', dataIndex: 'default_days', width: 70, align: 'center' },
            { title: '风格', dataIndex: 'style_tag', width: 100, render: (value: string | null) => value || '—' },
            {
              title: '基础价',
              dataIndex: 'base_price_rmb',
              width: 110,
              align: 'right',
              render: (value: string) => `¥${value}`,
            },
            {
              title: '状态',
              dataIndex: 'status',
              width: 90,
              render: (value: string) => <Tag color={STATUS[value]?.color}>{STATUS[value]?.text ?? value}</Tag>,
            },
            {
              title: '转化率',
              dataIndex: 'conversion_rate',
              width: 90,
              align: 'right',
              render: (value?: number) => `${value ?? 0}%`,
            },
            {
              title: '操作',
              width: 180,
              render: (_, row) => (
                <Space>
                  <Permission code="route:line:update">
                    <Link to={`/agency/routes/${row.id}/edit`}>编辑</Link>
                  </Permission>
                  <Link to={`/agency/stock?routeId=${row.id}`}>库存</Link>
                </Space>
              ),
            },
          ]}
        />
      </Card>
    </>
  )
}
