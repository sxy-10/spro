import { useCallback, useEffect, useState } from 'react'
import { Alert, Button, Card, Descriptions, Input, Space, Spin, Tag, Typography, message } from 'antd'
import { useNavigate, useParams } from 'react-router-dom'
import { api, ApiError } from '../../lib/http'
import type { PlanActivity, PlanDay, PlanDetail, RawPlanDetail } from '../../lib/types'
import { toPlanDisplay } from '../../lib/planDisplay'
import { PageHeader } from '../../components/common/PageHeader'

const { Text, Paragraph } = Typography

const CATEGORY: Record<string, { text: string; color: string }> = {
  transport: { text: '交通', color: 'blue' },
  meal: { text: '餐饮', color: 'orange' },
  attraction: { text: '景点', color: 'green' },
  hotel: { text: '住宿', color: 'purple' },
  notice: { text: '提示', color: 'default' },
}

/** AI 规划详情（S3）：按天渲染行程 + 下发优化指令 + 导出落库。 */
export default function PlanDetailPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const [plan, setPlan] = useState<PlanDetail | null>(null)
  const [rawPlan, setRawPlan] = useState<RawPlanDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [instruction, setInstruction] = useState('')
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!id) return
    setLoading(true)
    setError(null)
    try {
      const raw = await api.get<RawPlanDetail>(`/api/agency/plans/${id}`)
      setRawPlan(raw)
      // Node 详情返回 planner 原生 snapshot，归一成展示字段后再渲染。
      setPlan(toPlanDisplay(raw))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [id])

  useEffect(() => {
    void load()
  }, [load])

  async function optimize() {
    if (!id || !instruction.trim()) {
      setActionError('请先填写优化指令')
      return
    }
    setBusy(true)
    setActionError(null)
    try {
      await api.patch(`/api/agency/plans/${id}`, { instruction: instruction.trim() })
      message.success('行程已按指令优化')
      setInstruction('')
      await load()
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function exportPlan() {
    if (!id || !rawPlan) return
    setBusy(true)
    setActionError(null)
    try {
      // 导出落库要 planner 原始 snapshot（非展示字段），用未转换的 rawPlan。
      const itinerary = rawPlan.app_itinerary ?? rawPlan
      await api.post('/api/agency/plans/snapshot', itinerary)
      message.success('方案已导出落库')
      await load()
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const days: PlanDay[] = plan?.days ?? []

  return (
    <>
      <PageHeader
        title={plan?.title ?? '行程方案详情'}
        description={`版本 v${plan?.version ?? '-'} · ${plan?.status ?? '-'}`}
        extra={
          <Space>
            <Button onClick={() => navigate('/agency/plans')}>返回列表</Button>
            <Button loading={busy} onClick={() => void exportPlan()} disabled={!plan}>
              导出落库
            </Button>
          </Space>
        }
      />

      {actionError && (
        <Alert type="error" showIcon message={actionError} style={{ marginBottom: 16 }} closable onClose={() => setActionError(null)} />
      )}

      {loading ? (
        <Card><Spin tip="加载行程中…" /></Card>
      ) : error ? (
        <Card><Alert type="error" showIcon message={error} /></Card>
      ) : !plan ? (
        <Card><Text type="secondary">未找到该方案。</Text></Card>
      ) : (
        <Space direction="vertical" size={16} style={{ width: '100%' }}>
          <Card title="方案概览">
            <Descriptions size="small" column={2} bordered>
              <Descriptions.Item label="标题">{plan.title ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="路线">{plan.route_text ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="时长">{plan.duration_summary ?? `${days.length}天`}</Descriptions.Item>
              <Descriptions.Item label="预算">
                {plan.budget_summary_rmb != null
                  ? `¥${Number(plan.budget_summary_rmb).toLocaleString('zh-CN')}${plan.is_estimated ? '（约）' : ''}`
                  : '—'}
              </Descriptions.Item>
              <Descriptions.Item label="偏好">{plan.sub_tag_text || '—'}</Descriptions.Item>
              <Descriptions.Item label="状态">
                <Tag color="blue">{plan.status}</Tag>
              </Descriptions.Item>
            </Descriptions>
          </Card>

          <Card title="优化行程">
            <Space.Compact style={{ width: '100%' }}>
              <Input
                placeholder="如：第三天改成轻松一点的安排，避开爬山"
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                onPressEnter={() => void optimize()}
                maxLength={500}
              />
              <Button type="primary" loading={busy} onClick={() => void optimize()}>
                下发优化
              </Button>
            </Space.Compact>
            <Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0, fontSize: 12 }}>
              仅「草稿 / 待确认」状态的方案可优化；下发后生成新版本。
            </Paragraph>
          </Card>

          {days.map((day) => (
            <Card key={day.dayIndex} title={day.dayLabel} extra={<Text type="secondary">{day.cityTheme}</Text>}>
              <Space direction="vertical" size={10} style={{ width: '100%' }}>
                {(day.items ?? []).map((item: PlanActivity, index: number) => (
                  <div key={`${day.dayIndex}-${index}`} style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                    <Text code style={{ whiteSpace: 'nowrap' }}>{item.timeString || '安排'}</Text>
                    <Tag color={CATEGORY[item.category]?.color ?? 'default'} style={{ margin: 0 }}>
                      {CATEGORY[item.category]?.text ?? item.category}
                    </Tag>
                    <div>
                      <div style={{ fontWeight: 600 }}>{item.title}</div>
                      {item.description && (
                        <div style={{ color: 'var(--ops-color-text-tertiary)', fontSize: 12 }}>{item.description}</div>
                      )}
                    </div>
                  </div>
                ))}
                {!(day.items ?? []).length && <Text type="secondary">这一天暂无安排</Text>}
              </Space>
            </Card>
          ))}
        </Space>
      )}
    </>
  )
}
