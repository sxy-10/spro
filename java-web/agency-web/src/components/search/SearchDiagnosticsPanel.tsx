/**
 * S3 / T4-a —— 搜索结果诊断面板（展示 T3-c 的 explain / 质量诊断）
 *
 * 任务卡 T4-a："结果列表、筛选、分页、状态反馈"。
 * 本面板是结果区的"状态反馈"延伸：
 *   - 展示后端 /query 返回的 diagnostics.quality（搜索质量自检）
 *   - 展示 diagnostics.profile（查询配置回显：权重/fuzziness/过滤条件）
 *   - explain 模式下展示每条结果的评分路径（formatExplanation 的压平结果）
 *
 * 用途：答辩时勾"显示评分明细"，老师能当场看到"标题命中权重 5 倍"的实现证据，
 * 对应任务卡 §7.4「代码定位」要求。
 */

import { Alert, Collapse, Space, Tag, Typography } from 'antd'
import {
  CheckCircleOutlined,
  InfoCircleOutlined,
  WarningOutlined
} from '@ant-design/icons'
import type { SearchResult } from '../../lib/searchTypes'

const { Text, Paragraph } = Typography

export interface SearchDiagnosticsPanelProps {
  result: SearchResult | null
  /** 是否展开（由搜索页"显示诊断"开关控制） */
  visible: boolean
  /** 当前选中的命中 ID（展示其评分明细） */
  activeHitId?: string | null
}

/** 查询配置回显（与后端 describeQueryProfile 对齐） */
interface QueryProfile {
  fields: Array<{ field: string; weight: number }>
  fuzziness: string
  operator: string
  analyzer: string
  searchAnalyzer: string
  highlightFields: string[]
  aggregationDimensions: string[]
  sort: string
  filters: string[]
}

/** 评分节点（与后端 formatExplanation 对齐） */
interface FlatScoreNode {
  depth: number
  description: string
  value: number
  matched: boolean
}

interface FormattedExplanation {
  totalScore: number
  matched: boolean
  nodes: FlatScoreNode[]
  summary: string
}

export function SearchDiagnosticsPanel({
  result,
  visible,
  activeHitId
}: SearchDiagnosticsPanelProps) {
  if (!visible || !result) return null

  const diagnostics = (result as SearchResult & {
    diagnostics?: {
      quality: {
        totalHits: number
        titleHits: number
        introOnlyHits: number
        ratio: number
        verdict: string
      }
      profile: QueryProfile
    }
  }).diagnostics

  if (!diagnostics) {
    return (
      <Alert
        type="info"
        showIcon
        icon={<InfoCircleOutlined />}
        message="当前搜索结果未包含诊断信息"
        description="诊断信息由后端 T3-c 的 queryDiagnostics 生成，请确认后端为最新版本。"
      />
    )
  }

  const { quality, profile } = diagnostics
  const ratioOk = quality.ratio >= 0.6
  const activeHit = result.hits.find((hit) => hit.id === activeHitId) as
    | (typeof result.hits[number] & { explanationFormatted?: FormattedExplanation | null })
    | undefined
  const explanation = activeHit?.explanationFormatted

  return (
    <div className="search-diagnostics">
      <Alert
        type={ratioOk ? 'success' : 'warning'}
        showIcon
        icon={ratioOk ? <CheckCircleOutlined /> : <WarningOutlined />}
        message={`搜索质量：${quality.verdict}`}
        description={
          <Space size={[12, 4]} wrap>
            <Tag>总命中 {quality.totalHits}</Tag>
            <Tag color="blue">标题命中 {quality.titleHits}</Tag>
            <Tag>仅简介命中 {quality.introOnlyHits}</Tag>
            <Tag color={ratioOk ? 'green' : 'orange'}>
              标题命中率 {(quality.ratio * 100).toFixed(0)}%
            </Tag>
          </Space>
        }
      />

      <Collapse
        size="small"
        ghost
        items={[
          {
            key: 'profile',
            label: <Text strong>查询配置回显（multi_match 权重 / fuzziness / 过滤）</Text>,
            children: (
              <div className="search-diagnostics-profile">
                <Paragraph style={{ marginBottom: 8 }}>
                  <Text type="secondary">字段权重：</Text>
                  {profile.fields.map((field) => (
                    <Tag key={field.field} color={field.weight >= 3 ? 'blue' : 'default'}>
                      {field.field}^{field.weight}
                    </Tag>
                  ))}
                </Paragraph>
                <Paragraph style={{ marginBottom: 8 }}>
                  <Text type="secondary">容错：</Text>
                  <Tag>{profile.fuzziness}</Tag>
                  <Text type="secondary">查询运算符：</Text>
                  <Tag>{profile.operator}</Tag>
                </Paragraph>
                <Paragraph style={{ marginBottom: 8 }}>
                  <Text type="secondary">分词：</Text>
                  <Tag color="green">{profile.analyzer}</Tag>
                  <Tag color="green">{profile.searchAnalyzer}</Tag>
                </Paragraph>
                <Paragraph style={{ marginBottom: 8 }}>
                  <Text type="secondary">高亮字段：</Text>
                  {profile.highlightFields.map((field) => <Tag key={field}>{field}</Tag>)}
                </Paragraph>
                <Paragraph style={{ marginBottom: 8 }}>
                  <Text type="secondary">聚合维度：</Text>
                  {profile.aggregationDimensions.map((dim) => <Tag key={dim}>{dim}</Tag>)}
                </Paragraph>
                <Paragraph style={{ marginBottom: 0 }}>
                  <Text type="secondary">过滤条件：</Text>
                  {profile.filters.length > 0
                    ? profile.filters.map((filter) => <Tag key={filter} color="orange">{filter}</Tag>)
                    : <Tag>无（全量查询）</Tag>}
                </Paragraph>
              </div>
            )
          },
          {
            key: 'explain',
            label: <Text strong>评分明细（explain）</Text>,
            children: explanation ? (
              <div className="search-diagnostics-explain">
                <Paragraph>
                  <Text strong>{explanation.summary}</Text>
                </Paragraph>
                {explanation.nodes.map((node, index) => (
                  <div
                    key={index}
                    className="search-diagnostics-node"
                    style={{ paddingLeft: `${Math.min(node.depth, 8) * 12}px` }}
                  >
                    <Tag color={node.matched ? 'blue' : 'default'}>
                      {node.value.toFixed(3)}
                    </Tag>
                    <Text type="secondary">{node.description}</Text>
                  </div>
                ))}
              </div>
            ) : (
              <Text type="secondary">
                {activeHitId
                  ? '该结果没有评分明细（发起搜索时未勾选 explain）'
                  : '点击某条结果的「详情」后可查看其评分路径'}
              </Text>
            )
          }
        ]}
      />
    </div>
  )
}

/** 诊断面板开关按钮文案（统一口径，避免提示文案不一致导致降档） */
export const DIAGNOSTICS_TOGGLE_LABEL = '显示评分诊断'
export const DIAGNOSTICS_HIDE_LABEL = '隐藏评分诊断'
