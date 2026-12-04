import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button, Card, Form, Input, Space, Tag, Typography } from 'antd'
import { ReloadOutlined } from '@ant-design/icons'
import { api, ApiError } from '../../lib/http'
import type { SystemMeta } from '../../lib/types'
import { DataTable, PageHeader, SearchForm } from '../../components/common'

const { Text } = Typography

const fmtTime = (value: string | null) => (value ? value.slice(0, 19).replace('T', ' ') : value)

/** 查询默认值：一个关键词同时服务字典表（键/值）与审计日志（多字段拼接），重置时同步回这里。 */
const DEFAULTS = { keyword: '' } as const

interface MetaFilter {
  keyword?: string
}

/** sys_dict 里出现过的 dict_type 中文映射；未知类型直接显示原值。 */
const DICT_TYPE_NAMES: Record<string, string> = {
  destination: '目的地',
  category: '特产品类',
  tag: '偏好标签',
  banner: '轮播位',
  common: '通用配置',
  city: '客源城市',
  departure_city: '出发城市',
  ethnic: '民族',
  food: '美食',
  season: '季节',
  style: '玩法风格',
  style_tag: '风格标签',
}

export default function SystemMetaPage() {
  const [metaForm] = Form.useForm<MetaFilter>()
  const [data, setData] = useState<SystemMeta | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [keyword, setKeyword] = useState('')
  const [dictTypeFilter, setDictTypeFilter] = useState<string | undefined>()

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const next = await api.get<SystemMeta>('/api/platform/system-meta')
      setData(next)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const dictTypes = useMemo(
    () => Array.from(new Set((data?.dicts ?? []).map((item) => item.dict_type))),
    [data],
  )

  // 客户端过滤：字典按类型 Tag + 关键词（键/值），审计日志按关键词（多字段拼接），互不干扰
  const filteredDicts = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    return (data?.dicts ?? []).filter((item) => {
      if (dictTypeFilter && item.dict_type !== dictTypeFilter) return false
      if (!kw) return true
      return (
        item.dict_key.toLowerCase().includes(kw) ||
        item.dict_value.toLowerCase().includes(kw)
      )
    })
  }, [data, keyword, dictTypeFilter])

  const filteredLogs = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    if (!kw) return data?.audit_logs ?? []
    return (data?.audit_logs ?? []).filter((item) =>
      [item.operator_name, item.action, item.object_type, item.object_no, item.detail]
        .join(' ')
        .toLowerCase()
        .includes(kw),
    )
  }, [data, keyword])

  return (
    <Space direction="vertical" size={16} style={{ width: '100%' }}>
      <PageHeader
        title="系统参数"
        description="系统字典与操作审计日志只读查询；一个关键词同时过滤下方两张表，审计口径为最近 50 条"
        extra={
          <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
            刷新
          </Button>
        }
      />

      <Card>
        <SearchForm<MetaFilter>
          form={metaForm}
          initialValues={{ ...DEFAULTS }}
          loading={loading}
          onSearch={(values) => setKeyword(values.keyword?.trim() ?? '')}
          onReset={() => {
            setKeyword(DEFAULTS.keyword)
            setDictTypeFilter(undefined)
          }}
        >
          <Form.Item<MetaFilter> name="keyword" label="关键词">
            <Input allowClear placeholder="搜索键 / 值 / 日志字段" style={{ width: 260 }} />
          </Form.Item>
        </SearchForm>
      </Card>

      {error && (
        <Card>
          <DataTable<SystemMeta['dicts'][number]>
            rowKey={(row) => `${row.dict_type}-${row.dict_key}`}
            error={error}
            onRetry={() => void load()}
            dataSource={[]}
          />
        </Card>
      )}

      {!error && (
        <>
          <Card title="系统字典（sys_dict）">
            <Space style={{ marginBottom: 12 }} wrap>
              <Tag
                style={{ cursor: 'pointer' }}
                color={!dictTypeFilter ? 'geekblue' : 'default'}
                onClick={() => setDictTypeFilter(undefined)}
              >
                全部
              </Tag>
              {dictTypes.map((type) => (
                <Tag
                  key={type}
                  style={{ cursor: 'pointer' }}
                  color={dictTypeFilter === type ? 'geekblue' : 'default'}
                  onClick={() => setDictTypeFilter(type)}
                >
                  {DICT_TYPE_NAMES[type] ?? type}
                </Tag>
              ))}
            </Space>
            {/* rowKey = 类型 + 键 组合键，避免与审计日志表的键值口径混淆 */}
            <DataTable
              rowKey={(row) => `${row.dict_type}-${row.dict_key}`}
              loading={loading}
              size="small"
              dataSource={filteredDicts}
              emptyText="暂无字典数据"
              pagination={{ pageSize: 10, showTotal: (value) => `共 ${value} 条` }}
              columns={[
                { title: '类型', dataIndex: 'dict_type', width: 120, render: (v: string) => DICT_TYPE_NAMES[v] ?? v },
                { title: '键', dataIndex: 'dict_key', width: 180, render: (v: string) => <Text code>{v}</Text> },
                { title: '值', dataIndex: 'dict_value', ellipsis: true },
                { title: '排序', dataIndex: 'sort', width: 70, align: 'right' },
              ]}
            />
          </Card>

          <Card title="操作审计日志（最近 50 条，sys_audit_log）">
            {/* 最近 50 条口径、字段与查询逻辑保持服务端原样；rowKey 用 trace+时间+对象号三元组防碰撞 */}
            <DataTable
              rowKey={(row) => `${row.trace_id ?? 'x'}-${row.created_at}-${row.object_no}`}
              loading={loading}
              size="small"
              dataSource={filteredLogs}
              emptyText="暂无审计日志"
              pagination={{ pageSize: 10, showTotal: (value) => `共 ${value} 条` }}
              columns={[
                { title: '操作人', dataIndex: 'operator_name', width: 110, render: (v: string | null) => v || <Text type="secondary">已注销</Text> },
                { title: '动作', dataIndex: 'action', width: 130 },
                {
                  title: '对象类型',
                  dataIndex: 'object_type',
                  width: 110,
                  render: (v: string) => <Tag>{v}</Tag>,
                },
                { title: '对象编号', dataIndex: 'object_no', width: 180, render: (v: string) => <Text code>{v}</Text> },
                { title: '详情', dataIndex: 'detail', ellipsis: true, render: (v: string) => v || '—' },
                {
                  title: '链路ID',
                  dataIndex: 'trace_id',
                  width: 140,
                  render: (v: string | null) => (v ? <Text code style={{ fontSize: 'var(--ops-font-size-xs)' }}>{v.slice(0, 8)}…</Text> : '—'),
                },
                { title: '时间', dataIndex: 'created_at', width: 170, render: fmtTime },
              ]}
            />
          </Card>
        </>
      )}
    </Space>
  )
}
