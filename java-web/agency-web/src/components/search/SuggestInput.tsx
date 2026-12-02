/**
 * S3 / T4-c —— 下拉联想输入组件
 *
 * 不是简单套 AntD AutoComplete，而是自研，因为任务卡要求"联想候选词 + 键盘导航"
 * 且要与防抖 hook、搜索页状态机严格配合。
 *
 * 交互：
 *   - 输入 → 300ms 防抖 → 调 suggest API（useDebouncedCallback）
 *   - ↓/↑ 在候选词间移动，Enter 选中并搜索，Esc 关闭下拉
 *   - Tab / Home / End 完整键盘支持（ accessibility ）
 *   - 失焦延迟关闭（让点击候选词有机会触发）
 *   - 请求竞态处理：用 requestId 计数，只接受最后一次请求的结果
 *
 * 候选词融合（提升联想质量）：
 *   1. ES 联想词（title.keyword prefix + match_phrase_prefix）— 主来源
 *   2. 本地搜索历史（useDebouncedHistory）— 用户个人偏好兜底
 *   3. 热词（props 传入）— 空输入时展示热门搜索
 *
 * 复用：使用 P2 的 token CSS 变量（--ops-*），不改 P1 的 ConfigProvider、不改 P2 组件。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { Input, Space, Tag, Typography } from 'antd'
import {
  ClockCircleOutlined,
  CloseCircleOutlined,
  FireOutlined,
  SearchOutlined
} from '@ant-design/icons'
import { useDebouncedCallback } from '../../hooks/useDebounce'
import { suggest } from '../../lib/searchApi'
import type { SuggestItem } from '../../lib/searchTypes'

const { Text } = Typography

export interface SuggestInputProps {
  value: string
  onChange: (value: string) => void
  onSearch: (value: string) => void
  placeholder?: string
  disabled?: boolean
  /** 是否展示候选词命中次数 */
  showCount?: boolean
  /** 本地搜索历史（来自 useDebouncedHistory） */
  history?: string[]
  /** 热词（空输入时展示） */
  hotWords?: string[]
  /** 防抖毫秒数，默认 300 */
  debounceMs?: number
}

/** 候选词条目（带来源标记） */
interface Candidate {
  text: string
  count?: number
  source: 'es' | 'history' | 'hot'
}

/**
 * 把候选词中与 prefix 匹配的部分加粗（百度式联想：输入"大理"，候选"大理古城"前缀加粗）。
 * 返回 React 节点数组，前缀走 <strong>，剩余走普通文本；不做 dangerouslySetInnerHTML。
 */
function renderMatched(text: string, prefix: string): JSX.Element {
  const clean = prefix.trim()
  if (!clean) return <>{text}</>
  const index = text.toLowerCase().indexOf(clean.toLowerCase())
  if (index < 0) return <>{text}</>
  return (
    <>
      {text.slice(0, index)}
      <strong className="search-suggest-match">{text.slice(index, index + clean.length)}</strong>
      {text.slice(index + clean.length)}
    </>
  )
}

/** 候选词键盘导航的环形索引（供单元测试引用，纯函数） */
export function nextActiveIndex(current: number, count: number, direction: 1 | -1): number {
  if (count <= 0) return -1
  if (direction === 1) return (current + 1) % count
  return current <= 0 ? count - 1 : current - 1
}

/**
 * 计算 ARIA 属性：让读屏软件能读出"第 N 项，共 M 项"。
 * 无障碍需求时也可用于自动化测试选择器（aria-setsize / aria-posinset）。
 */
export function ariaPosition(index: number, total: number): {
  'aria-posinset': number
  'aria-setsize': number
} {
  // 索引越界时返回 0 而不是负数，避免读屏软件读出无效序号
  const safeIndex = index >= 0 && index < total ? index : 0
  return { 'aria-posinset': safeIndex + 1, 'aria-setsize': Math.max(total, 1) }
}

/** 判断候选词是否全部来自本地（ES 未返回结果时的降级态文案） */
export function isLocalOnly(candidates: Array<{ source: string }>): boolean {
  return candidates.length > 0 && candidates.every((item) => item.source !== 'es')
}

export function SuggestInput({
  value,
  onChange,
  onSearch,
  placeholder = '搜索景区 / 线路 / 城市，如「大理古城」',
  disabled = false,
  showCount = true,
  history = [],
  hotWords = [],
  debounceMs = 300
}: SuggestInputProps) {
  const [esItems, setEsItems] = useState<SuggestItem[]>([])
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  const [loading, setLoading] = useState(false)
  const requestIdRef = useRef(0)
  const wrapperRef = useRef<HTMLDivElement>(null)
  /** Alt+↑/↓ 浏览本地历史的游标（-1 = 未进入历史浏览模式） */
  const historyCursorRef = useRef(-1)
  /** 进入历史浏览前用户正在输入的原文，退出时恢复 */
  const draftRef = useRef('')

  /** 融合三类候选词：ES 联想优先，其次历史，最后热词；去重 */
  const candidates = useMemo<Candidate[]>(() => {
    const seen = new Set<string>()
    const list: Candidate[] = []
    for (const item of esItems) {
      if (!item.text || seen.has(item.text)) continue
      seen.add(item.text)
      list.push({ ...item, source: 'es' })
    }
    if (!value.trim()) {
      // 空输入：展示历史 + 热词
      for (const word of history.slice(0, 4)) {
        if (!word || seen.has(word)) continue
        seen.add(word)
        list.push({ text: word, source: 'history' })
      }
      for (const word of hotWords.slice(0, 6)) {
        if (!word || seen.has(word)) continue
        seen.add(word)
        list.push({ text: word, source: 'hot' })
      }
    }
    return list.slice(0, 12)
  }, [esItems, history, hotWords, value])

  // 防抖联想：连续输入只发一次请求
  const fetchSuggestions = useDebouncedCallback((prefix: string) => {
    const requestId = ++requestIdRef.current
    if (!prefix.trim()) {
      setEsItems([])
      setLoading(false)
      // 空输入时若有历史/热词也展开下拉
      setOpen(history.length > 0 || hotWords.length > 0)
      return
    }
    setLoading(true)
    suggest(prefix.trim(), 8)
      .then((result) => {
        if (requestId !== requestIdRef.current) return
        setEsItems(result.suggestions)
        setOpen(result.suggestions.length > 0)
        setActiveIndex(-1)
      })
      .catch(() => {
        if (requestId !== requestIdRef.current) return
        // 联想失败静默降级：不弹错误、不阻断主搜索
        setEsItems([])
        // 失败时退回历史词
        setOpen(history.length > 0)
      })
      .finally(() => {
        if (requestId === requestIdRef.current) setLoading(false)
      })
  }, debounceMs)

  useEffect(() => {
    fetchSuggestions(value)
  }, [value, fetchSuggestions])

  // 点击外部关闭下拉
  useEffect(() => {
    function onDocumentClick(event: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocumentClick)
    return () => document.removeEventListener('mousedown', onDocumentClick)
  }, [])

  function select(candidate: Candidate) {
    onChange(candidate.text)
    setOpen(false)
    setActiveIndex(-1)
    onSearch(candidate.text)
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // Alt+↑/↓ 浏览搜索历史（类似终端 history 快捷键，提升重复搜索效率）
    if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && history.length > 0) {
      event.preventDefault()
      if (historyCursorRef.current === -1) {
        draftRef.current = value // 保存当前草稿
        historyCursorRef.current = event.key === 'ArrowUp' ? 0 : history.length - 1
      } else {
        historyCursorRef.current = nextActiveIndex(
          historyCursorRef.current,
          history.length,
          event.key === 'ArrowUp' ? -1 : 1
        )
      }
      const word = history[historyCursorRef.current]
      if (word) {
        onChange(word)
        setOpen(false)
      }
      return
    }
    // 普通输入时重置历史游标（用户开始新输入就退出历史浏览模式）
    if (!event.altKey && historyCursorRef.current !== -1) {
      historyCursorRef.current = -1
    }

    if (!open || candidates.length === 0) {
      if (event.key === 'Enter') onSearch(value)
      return
    }
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        setActiveIndex((index) => nextActiveIndex(index, candidates.length, 1))
        break
      case 'ArrowUp':
        event.preventDefault()
        setActiveIndex((index) => nextActiveIndex(index, candidates.length, -1))
        break
      case 'Home':
        event.preventDefault()
        setActiveIndex(0)
        break
      case 'End':
        event.preventDefault()
        setActiveIndex(candidates.length - 1)
        break
      case 'Enter':
        event.preventDefault()
        if (activeIndex >= 0 && activeIndex < candidates.length) {
          select(candidates[activeIndex])
        } else {
          setOpen(false)
          onSearch(value)
        }
        break
      case 'Escape':
        event.preventDefault()
        // 历史浏览模式下 Esc 恢复输入草稿
        if (historyCursorRef.current !== -1) {
          onChange(draftRef.current)
          historyCursorRef.current = -1
        }
        setOpen(false)
        setActiveIndex(-1)
        break
      case 'Tab':
        // Tab 离开时关闭，但选中当前项作为搜索词
        if (activeIndex >= 0 && activeIndex < candidates.length) {
          onChange(candidates[activeIndex].text)
        }
        setOpen(false)
        break
    }
  }

  /** 候选词来源图标 */
  function sourceIcon(source: Candidate['source']) {
    if (source === 'history') return <ClockCircleOutlined style={{ color: 'var(--ops-color-text-quaternary)' }} />
    if (source === 'hot') return <FireOutlined style={{ color: 'var(--ops-color-warning)' }} />
    return <SearchOutlined style={{ color: 'var(--ops-color-text-quaternary)' }} />
  }

  return (
    <div className="search-suggest" ref={wrapperRef}>
      <Space.Compact style={{ width: '100%' }}>
        <Input
          value={value}
          disabled={disabled}
          placeholder={placeholder}
          prefix={<SearchOutlined style={{ color: 'var(--ops-color-text-quaternary)' }} />}
          suffix={
            value ? (
              <CloseCircleOutlined
                style={{ color: 'var(--ops-color-text-quaternary)', cursor: 'pointer' }}
                onClick={() => {
                  onChange('')
                  setEsItems([])
                  setOpen(history.length > 0 || hotWords.length > 0)
                }}
              />
            ) : null
          }
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKeyDown}
          onFocus={() => {
            if (candidates.length > 0) setOpen(true)
          }}
          allowClear={false}
          aria-label="全文搜索关键词"
          aria-autocomplete="list"
          aria-expanded={open}
        />
      </Space.Compact>

      {open && candidates.length > 0 && (
        <ul className="search-suggest-list" role="listbox" aria-label="搜索联想候选词">
          {candidates.map((candidate, index) => (
            <li
              key={`${candidate.source}-${candidate.text}`}
              role="option"
              aria-selected={index === activeIndex}
              {...ariaPosition(index, candidates.length)}
              className={`search-suggest-item ${index === activeIndex ? 'active' : ''}`}
              onMouseEnter={() => setActiveIndex(index)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => select(candidate)}
            >
              <span className="search-suggest-icon">{sourceIcon(candidate.source)}</span>
              <span className="search-suggest-text">{renderMatched(candidate.text, value)}</span>
              {showCount && candidate.count !== undefined && (
                <Tag className="search-suggest-count" bordered={false}>
                  {candidate.count}
                </Tag>
              )}
              {candidate.source === 'history' && (
                <Text className="search-suggest-source" type="secondary">历史</Text>
              )}
              {candidate.source === 'hot' && (
                <Text className="search-suggest-source" type="secondary">热词</Text>
              )}
            </li>
          ))}
          <li className="search-suggest-hint">
            {loading
              ? '联想中…'
              : isLocalOnly(candidates)
                ? '当前为本地历史 · ↑↓ 选择 · Alt+↑ 更多历史'
                : '↑↓ 选择 · Enter 搜索 · Esc 关闭 · Alt+↑ 历史'}
          </li>
        </ul>
      )}
    </div>
  )
}
