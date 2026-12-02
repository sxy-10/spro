/**
 * S3 / T4 —— 搜索历史与热词状态 hook
 *
 * 任务卡明细："搜索历史 / 热词模块 —— 搜索记录、热词榜"。
 * 本 hook 把搜索历史的读写收敛到一处，组件（SearchSidebar / SuggestInput）只消费状态。
 *
 * 两级存储：
 *   - 服务端（search_query_log）：跨设备、带命中数/耗时，是主数据源；
 *   - localStorage：后端不可用时的兜底，保证"历史"功能永远不空白。
 *
 * 合并策略：以关键词为键去重，服务端记录优先（有 result_count），本地记录补充。
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { hotWords, searchHistory } from '../lib/searchApi'
import type { HistoryEntry, HotWord } from '../lib/searchTypes'

const LOCAL_KEY = 'agency-web:search-history-v2'
const MAX_LOCAL = 20

/** 从 localStorage 安全读取（隐私模式/损坏 JSON 不抛错） */
function readLocal(): string[] {
  try {
    const raw = window.localStorage.getItem(LOCAL_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string').slice(0, MAX_LOCAL)
      : []
  } catch {
    return []
  }
}

/** 写入 localStorage（失败静默降级） */
function writeLocal(words: string[]): void {
  try {
    window.localStorage.setItem(LOCAL_KEY, JSON.stringify(words.slice(0, MAX_LOCAL)))
  } catch {
    // 隐私模式下 localStorage 不可写，不影响主流程
  }
}

export interface UseSearchHistoryResult {
  /** 服务端历史（带命中数） */
  remoteHistory: HistoryEntry[]
  /** 本地历史（字符串） */
  localHistory: string[]
  /** 合并后的历史词（去重，服务端优先） */
  merged: string[]
  /** 热词榜 */
  hots: HotWord[]
  /** 加载中 */
  loading: boolean
  /** 记录一次搜索 */
  record: (keyword: string) => void
  /** 清空本地历史（服务端历史由 query_log 管理，不由前端删） */
  clearLocal: () => void
  /** 手动刷新远端数据 */
  refresh: () => void
}

/**
 * 搜索历史 + 热词 hook。
 *
 * 用法：
 *   const { merged, hots, record, clearLocal } = useSearchHistory()
 *   // 搜索成功后 record(keyword)
 */
export function useSearchHistory(): UseSearchHistoryResult {
  const [remoteHistory, setRemoteHistory] = useState<HistoryEntry[]>([])
  const [localHistory, setLocalHistory] = useState<string[]>(() => readLocal())
  const [hots, setHots] = useState<HotWord[]>([])
  const [loading, setLoading] = useState(false)

  /** 拉取服务端历史与热词；任一失败不影响另一个 */
  const refresh = useCallback(() => {
    setLoading(true)
    void Promise.allSettled([searchHistory(), hotWords()]).then(([historyResult, hotResult]) => {
      if (historyResult.status === 'fulfilled') {
        setRemoteHistory(historyResult.value.history ?? [])
      }
      if (hotResult.status === 'fulfilled') {
        setHots(hotResult.value.hot_words ?? [])
      }
      setLoading(false)
    })
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  /** 记录搜索词：本地立即写（体验快），服务端由 /query 的 logQuery 自动记录 */
  const record = useCallback((keyword: string) => {
    const word = keyword.trim()
    if (!word) return
    setLocalHistory((prev) => {
      const next = [word, ...prev.filter((item) => item !== word)].slice(0, MAX_LOCAL)
      writeLocal(next)
      return next
    })
  }, [])

  /** 清空本地历史 */
  const clearLocal = useCallback(() => {
    setLocalHistory([])
    writeLocal([])
  }, [])

  /** 合并：服务端词在前（带命中数），本地词补充，去重 */
  const merged = useMemo(() => {
    const seen = new Set<string>()
    const list: string[] = []
    for (const entry of remoteHistory) {
      const word = entry.keyword?.trim()
      if (!word || seen.has(word)) continue
      seen.add(word)
      list.push(word)
    }
    for (const word of localHistory) {
      const trimmed = word.trim()
      if (!trimmed || seen.has(trimmed)) continue
      seen.add(trimmed)
      list.push(trimmed)
    }
    return list.slice(0, MAX_LOCAL)
  }, [remoteHistory, localHistory])

  /** 热词榜 Top N（按 count 降序，后端已排序，这里再保险排一次） */
  const topHots = useMemo(
    () => [...hots].sort((a, b) => b.count - a.count).slice(0, 10),
    [hots]
  )

  return {
    remoteHistory,
    localHistory,
    merged,
    hots: topHots,
    loading,
    record,
    clearLocal,
    refresh
  }
}

/**
 * 把搜索历史按"今天 / 近 7 天 / 更早"分组（侧栏折叠展示用）。
 * 后端 HistoryEntry.created_at 是 ISO 字符串，这里按本地日期比较。
 */
export function groupHistoryByDate(entries: HistoryEntry[]): {
  today: HistoryEntry[]
  week: HistoryEntry[]
  older: HistoryEntry[]
} {
  const now = new Date()
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const weekStart = todayStart - 6 * 24 * 60 * 60 * 1000

  const today: HistoryEntry[] = []
  const week: HistoryEntry[] = []
  const older: HistoryEntry[] = []
  for (const entry of entries) {
    const time = Date.parse(entry.created_at)
    if (!Number.isFinite(time)) {
      older.push(entry)
    } else if (time >= todayStart) {
      today.push(entry)
    } else if (time >= weekStart) {
      week.push(entry)
    } else {
      older.push(entry)
    }
  }
  return { today, week, older }
}

/**
 * 热词榜可视化数据：把 count 映射成 1-5 级"热度"，用于渲染 FireOutlined 数量或标签颜色。
 * 采用对数刻度，避免头部词 count 过大导致长尾全部挤在 1 级。
 */
export function hotLevel(count: number, maxCount: number): number {
  if (count <= 0 || maxCount <= 0) return 1
  const ratio = Math.log1p(count) / Math.log1p(maxCount)
  return Math.min(5, Math.max(1, Math.round(ratio * 5)))
}

/**
 * 搜索建议的"你是不是想找"纠错提示。
 *
 * 真实场景：用户输入"大理谷城"（错字），ES fuzziness=AUTO 能召回"大理古城"，
 * 但用户不知道自己输错了。本函数基于编辑距离（Levenshtein）从热词里找最相近的词，
 * 给出"你是不是想找：大理古城？"的引导（百度式体验，任务卡 T4-c 的延伸）。
 *
 * 为什么用热词表做候选而不是全量索引：
 *   1. 热词表只有 20 条，O(n·m²) 编辑距离可忽略；全量索引百万条不可能前端算；
 *   2. 用户打错的往往是高频词，热词表覆盖度最高。
 */
export function didYouMean(input: string, candidates: string[], threshold = 2): string | null {
  const word = input.trim()
  if (word.length < 2) return null
  let best: { word: string; distance: number } | null = null
  for (const candidate of candidates) {
    // 完全相同不提示
    if (candidate === word) continue
    // 长度差超过阈值直接跳过（编辑距离至少是长度差）
    if (Math.abs(candidate.length - word.length) > threshold) continue
    const distance = levenshtein(word, candidate)
    if (distance > 0 && distance <= threshold && (best === null || distance < best.distance)) {
      best = { word: candidate, distance }
    }
  }
  return best?.word ?? null
}

/** 标准 Levenshtein 编辑距离（两行滚动数组，O(min(n,m)) 空间） */
function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  if (a.length === 0) return b.length
  if (b.length === 0) return a.length

  // 保证 b 是较短串，空间取 min
  let shorter = b
  let longer = a
  if (a.length < b.length) {
    shorter = a
    longer = b
  }
  let prev = Array.from({ length: shorter.length + 1 }, (_, index) => index)
  let curr = new Array<number>(shorter.length + 1).fill(0)

  for (let i = 1; i <= longer.length; i += 1) {
    curr[0] = i
    for (let j = 1; j <= shorter.length; j += 1) {
      const cost = longer[i - 1] === shorter[j - 1] ? 0 : 1
      curr[j] = Math.min(
        prev[j] + 1, // 删除
        curr[j - 1] + 1, // 插入
        prev[j - 1] + cost // 替换
      )
    }
    const swap = prev
    prev = curr
    curr = swap
  }
  return prev[shorter.length]
}

/**
 * 搜索历史智能清理：去掉过短（<2 字）、纯数字、重复词。
 * 在写入 localStorage 前调用，避免历史被无意义输入污染。
 */
export function sanitizeHistory(words: string[]): string[] {
  const seen = new Set<string>()
  return words.filter((word) => {
    const trimmed = word.trim()
    if (trimmed.length < 2) return false
    if (/^\d+$/.test(trimmed)) return false
    if (seen.has(trimmed)) return false
    seen.add(trimmed)
    return true
  }).slice(0, MAX_LOCAL)
}
