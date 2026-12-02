import { useMemo, useState } from 'react'
import { Button, Card, Form, Input, Select, Space, Tag } from 'antd'
import type { ColumnsType, SorterResult } from 'antd/es/table/interface'
import { PageHeader, SearchForm, SortableTable, type TableSortState } from '../../components/common'

interface DemoRoute {
  id: number
  name: string
  city: string
  price: number
  status: '在售' | '草稿'
}

interface DemoSearchValues {
  keyword?: string
  city?: string
}

const routes: DemoRoute[] = [
  { id: 1, name: '江南水乡三日游', city: '苏州', price: 1280, status: '在售' },
  { id: 2, name: '西湖休闲二日游', city: '杭州', price: 860, status: '在售' },
  { id: 3, name: '古城文化五日游', city: '西安', price: 2380, status: '草稿' },
]

const localColumns: ColumnsType<DemoRoute> = [
  { title: '线路名称', dataIndex: 'name', key: 'name' },
  { title: '目的地', dataIndex: 'city', key: 'city' },
  {
    title: '价格',
    dataIndex: 'price',
    key: 'price',
    sorter: (left, right) => left.price - right.price,
    render: (price: number) => `¥${price}`,
  },
  {
    title: '状态',
    dataIndex: 'status',
    key: 'status',
    render: (status: DemoRoute['status']) => <Tag color={status === '在售' ? 'green' : 'default'}>{status}</Tag>,
  },
]

const serverColumns: ColumnsType<DemoRoute> = [
  { title: '线路名称', dataIndex: 'name', key: 'name' },
  { title: '目的地', dataIndex: 'city', key: 'city' },
  {
    title: '价格',
    dataIndex: 'price',
    key: 'price',
    sorter: true,
    render: (price: number) => `¥${price}`,
  },
]

function sortRoutes(data: DemoRoute[], sorter: SorterResult<DemoRoute>) {
  if (sorter.columnKey !== 'price' || !sorter.order) return data
  const direction = sorter.order === 'ascend' ? 1 : -1
  return [...data].sort((left, right) => direction * (left.price - right.price))
}

export default function ComponentDemoPage() {
  const [search, setSearch] = useState<DemoSearchValues>({})
  const [sortState, setSortState] = useState<SorterResult<DemoRoute>>({})
  const [tableError, setTableError] = useState<string | null>(null)
  const filteredRoutes = useMemo(
    () =>
      routes.filter(
        (route) =>
          (!search.keyword || route.name.includes(search.keyword)) &&
          (!search.city || route.city === search.city),
      ),
    [search],
  )
  const serverRows = useMemo(() => sortRoutes(filteredRoutes, sortState), [filteredRoutes, sortState])

  function handleServerSort(sorter: TableSortState<DemoRoute>) {
    const activeSorter = Array.isArray(sorter) ? sorter[0] : sorter
    setSortState(activeSorter ?? {})
  }

  return (
    <>
      <PageHeader
        title="通用组件演示"
        description="S2 组件底座：查询、表格状态和受控排序示例。"
        extra={<Button onClick={() => setTableError((value) => (value ? null : '演示：数据加载失败'))}>切换表格错误态</Button>}
      />

      <Card title="SearchForm + PageHeader">
        <SearchForm<DemoSearchValues>
          onSearch={setSearch}
          onReset={() => setSearch({})}
          extraActions={<Button onClick={() => setSearch({})}>清除条件</Button>}
        >
          <Form.Item name="keyword" label="线路名称">
            <Input allowClear placeholder="输入线路名称" />
          </Form.Item>
          <Form.Item name="city" label="目的地">
            <Select
              allowClear
              placeholder="选择目的地"
              options={['苏州', '杭州', '西安'].map((city) => ({ label: city, value: city }))}
            />
          </Form.Item>
        </SearchForm>
      </Card>

      <Card title="SortableTable · 客户端排序" style={{ marginTop: 'var(--ops-space-4)' }}>
        <SortableTable<DemoRoute>
          rowKey="id"
          columns={localColumns}
          dataSource={filteredRoutes}
          pagination={false}
          error={tableError}
          onRetry={() => setTableError(null)}
        />
      </Card>

      <Card title="SortableTable · 受控服务端排序" style={{ marginTop: 'var(--ops-space-4)' }}>
        <Space direction="vertical" size={8} style={{ width: '100%' }}>
          <div>当前排序：{sortState.order ? `${String(sortState.columnKey)} ${sortState.order}` : '未排序'}</div>
          <SortableTable<DemoRoute>
            rowKey="id"
            mode="server"
            sortState={sortState}
            onSortChange={handleServerSort}
            columns={serverColumns}
            dataSource={serverRows}
            pagination={false}
          />
        </Space>
      </Card>
    </>
  )
}
