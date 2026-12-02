/**
 * S3 / T4-d —— 高亮渲染组件
 *
 * 任务卡要求："关键字高亮（百度式）+ 前端不重复搜字符串"。
 * ES 在 highlight 字段里返回带 <em>...</em> 的片段，前端直接渲染即可，
 * 不需要再用 indexOf 在前端二次搜索（那会在分词场景算错位置）。
 *
 * 安全（XSS 防线）：
 *   ES 返回的片段里可能包含业务数据（标题/简介），不能无脑 dangerouslySetInnerHTML。
 *   这里用正则把片段切成「普通文本 / <em>高亮」两段：
 *     - 普通文本走 React 文本节点（React 自动转义）
 *     - 高亮段渲染成 <mark className="search-hit">
 *   这样即使后端返回 <script>，也只是文本显示，不会执行。
 *
 * 三个导出：
 *   - HighlightText：单字段高亮（主用）
 *   - MultiHighlight：多字段高亮（结果卡片标题+简介一起渲染）
 *   - HighlightPreview：高亮片段预览（分析页展示命中词分布）
 *
 * fallback：若某字段没有 highlight，就直接显示 source 原文，不截断也不报错。
 */

import type { ReactNode } from 'react'
import { Space, Tag, Typography } from 'antd'

const { Text } = Typography

/** 可配置的高亮标签（默认 ES 返回的 <em>，也兼容其它高亮标记） */
export interface HighlightTags {
  open: string
  close: string
}

const DEFAULT_TAGS: HighlightTags = { open: '<em>', close: '</em>' }

export interface HighlightTextProps {
  /** ES 返回的该字段高亮片段数组（可能为空） */
  fragments?: string[]
  /** 原文（无高亮片段时的兜底） */
  fallback: string
  /** 最多显示几段，默认 2 */
  maxFragments?: number
  /** 为空时显示的内容 */
  emptyText?: string
  /** 高亮标签对（默认 <em></em>） */
  tags?: HighlightTags
  /** 高亮样式类名 */
  markClass?: string
  /** 是否显示片段间的省略号 */
  ellipsisBetween?: boolean
}

/** 把 "<em>高亮</em> 普通" 切成 [{text, hit}] 片段（支持自定义标签） */
export function tokenize(fragment: string, tags: HighlightTags = DEFAULT_TAGS): Array<{ text: string; hit: boolean }> {
  const parts: Array<{ text: string; hit: boolean }> = []
  const open = tags.open.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const close = tags.close.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const regex = new RegExp(`${open}([\\s\\S]*?)${close}`, 'g')
  let cursor = 0
  let match: RegExpExecArray | null
  while ((match = regex.exec(fragment)) !== null) {
    if (match.index > cursor) {
      parts.push({ text: fragment.slice(cursor, match.index), hit: false })
    }
    parts.push({ text: match[1], hit: true })
    cursor = match.index + match[0].length
  }
  if (cursor < fragment.length) {
    parts.push({ text: fragment.slice(cursor), hit: false })
  }
  return parts
}

/** 统计一段文本里高亮词的个数（供 MultiHighlight 显示命中数） */
export function countHits(fragments: string[] | undefined, tags: HighlightTags = DEFAULT_TAGS): number {
  if (!fragments?.length) return 0
  return fragments.reduce((sum, fragment) => sum + tokenize(fragment, tags).filter((part) => part.hit).length, 0)
}

/**
 * 规范化高亮片段：ES 有时返回带 HTML 实体的片段（&amp; / &lt;），
 * 直接渲染会显示成字面量。这里在 tokenize 之前解码常见实体，但**不解析 HTML 标签**
 * （标签仍由 tokenize 按白名单提取，XSS 防护不变）。
 */
export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}

/** 合并相邻高亮片段：ES 有时把"大理"切成两段 <em>大</em><em>理</em>，视觉上应连成一段 */
export function mergeAdjacentHits(parts: Array<{ text: string; hit: boolean }>): Array<{ text: string; hit: boolean }> {
  const merged: Array<{ text: string; hit: boolean }> = []
  for (const part of parts) {
    const last = merged[merged.length - 1]
    if (last && last.hit === part.hit) {
      last.text += part.text
    } else {
      merged.push({ ...part })
    }
  }
  return merged
}

export function HighlightText({
  fragments,
  fallback,
  maxFragments = 2,
  emptyText = '—',
  tags = DEFAULT_TAGS,
  markClass = 'search-hit',
  ellipsisBetween = true
}: HighlightTextProps): JSX.Element {
  if (!fragments || fragments.length === 0) {
    return fallback ? <>{fallback}</> : <span className="search-empty-value">{emptyText}</span>
  }

  const nodes: ReactNode[] = []
  fragments.slice(0, maxFragments).forEach((fragment, fragmentIndex) => {
    if (fragmentIndex > 0 && ellipsisBetween) nodes.push(' … ')
    mergeAdjacentHits(tokenize(decodeHtmlEntities(fragment), tags)).forEach((part, partIndex) => {
      nodes.push(
        part.hit ? (
          <mark className={markClass} key={`h-${fragmentIndex}-${partIndex}`}>
            {part.text}
          </mark>
        ) : (
          <span key={`t-${fragmentIndex}-${partIndex}`}>{part.text}</span>
        )
      )
    })
  })
  return <>{nodes}</>
}

/** 多字段高亮：标题 + 简介一起渲染，并标出命中数（结果卡片用） */
export interface MultiHighlightProps {
  titleFragments?: string[]
  titleFallback: string
  introFragments?: string[]
  introFallback?: string
  showHitCount?: boolean
}

export function MultiHighlight({
  titleFragments,
  titleFallback,
  introFragments,
  introFallback = '',
  showHitCount = false
}: MultiHighlightProps): JSX.Element {
  const titleHits = countHits(titleFragments)
  const introHits = countHits(introFragments)
  const total = titleHits + introHits

  return (
    <Space direction="vertical" size={2} style={{ width: '100%' }}>
      <Space size={6} align="center">
        <Text strong>
          <HighlightText fragments={titleFragments} fallback={titleFallback} />
        </Text>
        {showHitCount && total > 0 && (
          <Tag color="blue" className="search-hit-count">
            命中 {total} 处
          </Tag>
        )}
      </Space>
      {introFallback && (
        <Text type="secondary" className="search-multi-intro">
          <HighlightText fragments={introFragments} fallback={introFallback} maxFragments={2} />
        </Text>
      )}
    </Space>
  )
}

/**
 * 高亮片段预览：把 ES 返回的原始 HTML 片段"安全地"展示成可读文本。
 * 分析页用它展示"哪些字段被命中"，不做 DOM 渲染，纯文本 + 高亮词计数。
 */
export interface HighlightPreviewProps {
  fragments?: Record<string, string[]>
  maxFields?: number
}

export function HighlightPreview({ fragments, maxFields = 4 }: HighlightPreviewProps): JSX.Element {
  if (!fragments || Object.keys(fragments).length === 0) {
    return <Text type="secondary">无高亮片段</Text>
  }
  const entries = Object.entries(fragments)
    .map(([field, parts]) => ({ field, parts, hits: countHits(parts) }))
    .sort((a, b) => b.hits - a.hits)
    .slice(0, maxFields)

  return (
    <Space size={[4, 8]} wrap>
      {entries.map((entry) => (
        <Tag key={entry.field} color={entry.hits > 0 ? 'gold' : 'default'}>
          {entry.field} · {entry.hits} 处
        </Tag>
      ))}
    </Space>
  )
}
