import { useCallback, useEffect, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  Col,
  Input,
  Modal,
  Progress,
  Row,
  Space,
  Spin,
  Statistic,
  Switch,
  Tag,
  Typography,
  message,
} from 'antd'
import { ApiOutlined, ReloadOutlined } from '@ant-design/icons'
import { api, ApiError } from '../../lib/http'
import type { AiServiceData, AiToolDistribution } from '../../lib/types'
import { useAuth } from '../../lib/auth'
import { DataTable, PageHeader } from '../../components/common'

const { Text } = Typography

const fmtTime = (value: string | null) => (value ? value.slice(0, 19).replace('T', ' ') : value)

/** tools_json 五开关的中文名与顺序。 */
const TOOLS: Array<{ key: string; label: string }> = [
  { key: 'attractions', label: '景点查询' },
  { key: 'transport', label: '交通查询' },
  { key: 'hotel', label: '酒店查询' },
  { key: 'food', label: '美食推荐' },
  { key: 'weather', label: '天气查询' },
]

interface TestResult {
  ok: boolean
  model: string
  latency_ms: number
  tokens: number | null
  reply: string
  provider: string
  base_url: string
}

export default function AiServicePage() {
  const { can } = useAuth()
  const [data, setData] = useState<AiServiceData | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [configOpen, setConfigOpen] = useState(false)
  const [persona, setPersona] = useState('')
  const [modelParams, setModelParams] = useState('')
  const [tools, setTools] = useState<Record<string, boolean>>({})
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<TestResult | null>(null)
  const [testError, setTestError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const next = await api.get<AiServiceData>('/api/platform/ai-service')
      setData(next)
    } catch (e) {
      setLoadError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const canConfig = can('ai:service:config')

  const openConfig = () => {
    if (!data) return
    setPersona(data.config?.persona ?? '')
    setModelParams(data.config?.model_params ?? '')
    let parsed: Record<string, unknown> = {}
    try {
      parsed = data.config?.tools_json ? (JSON.parse(data.config.tools_json) as Record<string, unknown>) : {}
    } catch {
      parsed = {}
    }
    // 未配置过的开关默认开（与客服端默认全开一致）
    setTools(Object.fromEntries(TOOLS.map((t) => [t.key, parsed[t.key] !== false])))
    setSaveError(null)
    setConfigOpen(true)
  }

  const saveConfig = async () => {
    setSaveError(null)
    setSaving(true)
    try {
      await api.put('/api/platform/ai-service/config', {
        persona: persona.trim() || undefined,
        model_params: modelParams.trim() || undefined,
        tools,
      })
      message.success('配置已保存')
      setConfigOpen(false)
      void load()
    } catch (e) {
      setSaveError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  const runTest = async () => {
    setTesting(true)
    setTestResult(null)
    setTestError(null)
    try {
      const result = await api.post<TestResult>('/api/platform/ai-service/test', {})
      setTestResult(result)
    } catch (e) {
      setTestError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setTesting(false)
    }
  }

  // 首次加载失败时不渲染空看板，直接给出可重试的错误状态
  if (!data) {
    return (
      <>
        <PageHeader
          title="AI 智能服务"
          description="监控客服智能体运行状态、工具调用与异常会话。"
          extra={
            <Space size={8} wrap>
              <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading} />
            </Space>
          }
        />
        <Card title="AI 智能服务">
          {loadError ? (
            <Alert
              type="error"
              showIcon
              message={loadError}
              action={
                <Button type="link" onClick={() => void load()}>
                  重试
                </Button>
              }
            />
          ) : (
            <Spin />
          )}
        </Card>
      </>
    )
  }

  const kpi = data.kpi
  const maxCalls = Math.max(...data.tool_distribution.map((item) => Number(item.calls)), 1)
  const unclosedSessions = Number(kpi.unclosed_sessions ?? 0)

  return (
    <Space direction="vertical" size={16} style={{ width: '100%' }}>
      <PageHeader
        title="AI 智能服务"
        description="监控客服智能体运行状态、工具调用与异常会话。"
        extra={
          <Space size={8} wrap>
            {canConfig && (
              <>
                <Button onClick={() => void runTest()} loading={testing} icon={<ApiOutlined />}>
                  连通性测试
                </Button>
                <Button type="primary" onClick={openConfig}>
                  编辑配置
                </Button>
              </>
            )}
            <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading} />
          </Space>
        }
      />

      {loadError && (
        <Alert
          type="error"
          showIcon
          message={loadError}
          action={
            <Button type="link" onClick={() => void load()}>
              重试
            </Button>
          }
        />
      )}

      <Card title="运行概览">
        <Row gutter={[16, 16]}>
          <Col xs={24} sm={12} lg={4}>
            <Card size="small">
              <Statistic title="今日会话" value={Number(kpi.today_sessions ?? 0)} suffix="个" />
            </Card>
          </Col>
          <Col xs={24} sm={12} lg={4}>
            <Card size="small">
              <Statistic title="进行中会话" value={Number(kpi.active_sessions ?? 0)} suffix="个" />
            </Card>
          </Col>
          <Col xs={24} sm={12} lg={4}>
            <Card size="small">
              <Statistic title="今日消息" value={Number(kpi.today_messages ?? 0)} suffix="条" />
            </Card>
          </Col>
          <Col xs={24} sm={12} lg={4}>
            <Card size="small">
              <Statistic title="今日工具调用" value={Number(kpi.today_tool_calls ?? 0)} suffix="次" />
            </Card>
          </Col>
          <Col xs={24} sm={12} lg={4}>
            <Card size="small">
              <Statistic
                title="平均响应耗时"
                value={kpi.avg_latency_ms ? Math.round(Number(kpi.avg_latency_ms)) : 0}
                suffix="ms"
              />
            </Card>
          </Col>
          <Col xs={24} sm={12} lg={4}>
            <Card size="small">
              <Statistic
                title="超24h未关闭"
                value={unclosedSessions}
                suffix="个"
                valueStyle={unclosedSessions > 0 ? { color: 'var(--ops-color-warning)' } : undefined}
              />
            </Card>
          </Col>
        </Row>

        <Space style={{ marginTop: 'var(--ops-space-4)' }} wrap>
          <Tag color={data.llm.enabled ? 'green' : 'red'}>
            {data.llm.enabled ? '智能体服务已启用' : '智能体服务已停用'}
          </Tag>
          <Text type="secondary">
            供应商 {data.llm.provider} · 模型 {data.llm.model} ·{' '}
            {data.llm.key_configured ? '密钥已配置' : '密钥未配置（自检会失败）'}
          </Text>
        </Space>

        {testResult && (
          <Alert
            type="success"
            showIcon
            style={{ marginTop: 'var(--ops-space-3)' }}
            message={`连通正常：${testResult.model} / ${testResult.latency_ms}ms / ${testResult.tokens ?? '-'} tokens`}
            description={`模型回复：${testResult.reply}`}
          />
        )}
        {testError && (
          <Alert
            type="error"
            showIcon
            style={{ marginTop: 'var(--ops-space-3)' }}
            message={`连通失败：${testError}`}
          />
        )}
      </Card>

      <Row gutter={[16, 16]}>
        <Col xs={24} lg={12}>
          <Card title="工具调用分布（累计）">
            {data.tool_distribution.map((item: AiToolDistribution) => (
              <div key={item.tool_name} style={{ marginBottom: 'var(--ops-space-3)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 'var(--ops-space-1)' }}>
                  <Text strong>{item.tool_name}</Text>
                  <Text type="secondary">
                    {item.calls} 次 · 成功 {item.success_calls} / 失败 {item.failed_calls}
                  </Text>
                </div>
                <Progress
                  percent={Math.round((Number(item.calls) / maxCalls) * 100)}
                  showInfo={false}
                  strokeColor={
                    Number(item.failed_calls) > 0
                      ? 'var(--ops-color-warning)'
                      : 'var(--ops-color-primary)'
                  }
                />
              </div>
            ))}
            {data.tool_distribution.length === 0 && <Text type="secondary">暂无调用记录</Text>}
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card title="热门提问 Top5">
            {data.hot_questions.map((item, index) => (
              <div
                key={index}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: 'var(--ops-space-3)',
                  padding: 'var(--ops-space-2) 0',
                  borderBottom: index < data.hot_questions.length - 1 ? '1px solid var(--ops-color-border)' : undefined,
                }}
              >
                <Text style={{ flex: 1, whiteSpace: 'normal', wordBreak: 'break-word' }}>
                  <Text type="secondary" style={{ marginRight: 'var(--ops-space-2)' }}>
                    {index + 1}.
                  </Text>
                  {item.content}
                </Text>
                <Text type="secondary" style={{ flexShrink: 0 }}>
                  {item.cnt} 次
                </Text>
              </div>
            ))}
            {data.hot_questions.length === 0 && <Text type="secondary">暂无提问记录</Text>}
          </Card>
        </Col>
      </Row>

      <Card title="异常会话（工具失败/超时 或 超24小时未关闭）">
        <DataTable
          rowKey="session_id"
          loading={loading}
          dataSource={data.abnormal_sessions}
          emptyText="暂无异常会话"
          scroll={{ x: 880 }}
          pagination={false}
          size="small"
          columns={[
            { title: '会话ID', dataIndex: 'session_id', width: 220, render: (v: string) => <Text code>{v}</Text> },
            { title: '标题', dataIndex: 'title', ellipsis: true, render: (v: string | null) => v || '—' },
            { title: '用户', dataIndex: 'user_id', width: 200 },
            {
              title: '状态',
              dataIndex: 'status',
              width: 100,
              render: (v: string) => (
                <Tag color={v === 'ACTIVE' ? 'orange' : 'default'}>{v === 'ACTIVE' ? '进行中' : '已关闭'}</Tag>
              ),
            },
            { title: '最近活跃', dataIndex: 'last_active_at', width: 170, render: fmtTime },
          ]}
        />
      </Card>

      <Modal
        title="编辑 AI 服务配置"
        open={configOpen}
        onCancel={() => setConfigOpen(false)}
        onOk={() => void saveConfig()}
        confirmLoading={saving}
        okText="保存"
      >
        <Space direction="vertical" style={{ width: '100%' }} size={12}>
          {saveError && <Alert type="error" showIcon message={saveError} />}
          <div>
            <Text strong>人设提示词（persona）</Text>
            <Input.TextArea
              rows={4}
              maxLength={255}
              showCount
              value={persona}
              onChange={(e) => setPersona(e.target.value)}
              placeholder="客服智能体的角色设定，如：你是XX旅行社的贴心客服…"
            />
          </div>
          <div>
            <Text strong>模型参数（model_params）</Text>
            <Input
              maxLength={255}
              value={modelParams}
              onChange={(e) => setModelParams(e.target.value)}
              placeholder="如 temperature=0.6,max_tokens=1024"
            />
          </div>
          <div>
            <Text strong>工具开关</Text>
            <div style={{ marginTop: 'var(--ops-space-2)' }}>
              {TOOLS.map((tool) => (
                <div
                  key={tool.key}
                  style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0' }}
                >
                  <Text>{tool.label}</Text>
                  <Switch
                    checked={tools[tool.key] !== false}
                    onChange={(checked) => setTools((prev) => ({ ...prev, [tool.key]: checked }))}
                  />
                </div>
              ))}
            </div>
          </div>
          <Text type="secondary" style={{ fontSize: 'var(--ops-font-size-xs)' }}>
            工具开关只关闭对应查询能力，不影响基础对话；保存立即生效。
          </Text>
        </Space>
      </Modal>
    </Space>
  )
}
