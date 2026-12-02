/**
 * S3 / T4-b —— 防抖 hook 集合
 *
 * 输入防抖：用户每敲一个字都会触发 onChange，但只有停止输入 delay 毫秒后才真正发请求。
 * 避免"打一个关键词发 8 次请求"打爆 ES，也是任务卡明确的三件套之一。
 *
 * 五个导出（覆盖搜索页所有节流场景）：
 *   - useDebounce<T>：值防抖，绑定输入状态和副作用
 *   - useDebouncedCallback：回调防抖，只要最后一次结果（联想请求）
 *   - useDebouncedSearch：搜索专用，组合值防抖 + 竞态取消 + loading/error 状态
 *   - useThrottleCallback：节流（按钮防重复提交，与防抖互补）
 *   - useDebouncedHistory：把已确认的搜索词防抖写入 localStorage（本地历史兜底）
 *
 * 细节：
 *   - 用 useRef 存 timer，组件卸载时 clearTimeout，防止卸载后 setState 警告；
 *   - 竞态用 requestSeq 计数，只接受最后一次请求响应（输入快时不会出现旧结果覆盖新结果）；
 *   - 依赖数组支持外部变化（如 delay 改了能重新计时）。
 */

import { useCallback, useEffect, useRef, useState } from 'react'

/** 值防抖：value 稳定 delay 毫秒后才更新返回值 */
export function useDebounce<T>(value: T, delay = 300): T {
  const [debounced, setDebounced] = useState<T>(value)

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay)
    return () => window.clearTimeout(timer)
  }, [value, delay])

  return debounced
}

/** 回调防抖：返回一个稳定引用，连续调用只在最后一次 delay 后执行 */
export function useDebouncedCallback<Args extends unknown[]>(
  callback: (...args: Args) => void,
  delay = 300
): (...args: Args) => void {
  const callbackRef = useRef(callback)
  const timerRef = useRef<number | undefined>(undefined)

  useEffect(() => {
    callbackRef.current = callback
  }, [callback])

  useEffect(() => () => {
    if (timerRef.current !== undefined) window.clearTimeout(timerRef.current)
  }, [])

  return useCallback(
    (...args: Args) => {
      if (timerRef.current !== undefined) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => {
        timerRef.current = undefined
        callbackRef.current(...args)
      }, delay)
    },
    [delay]
  )
}

/** 搜索请求状态（供 useDebouncedSearch 返回） */
export interface DebouncedSearchState<T> {
  /** 防抖后的关键词 */
  keyword: string
  /** 是否正在请求 */
  loading: boolean
  /** 错误信息（成功时为 null） */
  error: string | null
  /** 请求结果 */
  data: T | null
  /** 立即触发一次（用于回车/点热词，跳过防抖） */
  trigger: (keyword?: string) => void
  /** 取消当前请求与待执行的防抖 */
  cancel: () => void
}

/**
 * 搜索专用防抖 hook：组合值防抖 + 竞态保护 + 状态管理。
 *
 * 用法：
 *   const { keyword, loading, data, error, trigger } = useDebouncedSearch(
 *     input, (kw) => search({ keyword: kw, ... }), 400
 *   )
 *
 * 竞态：每次发请求 seq++，只有 seq 仍是最新时才 setState，
 * 避免"先发的慢请求后返回，覆盖新请求结果"。
 */
export function useDebouncedSearch<T>(
  input: string,
  fetcher: (keyword: string) => Promise<T>,
  delay = 400
): DebouncedSearchState<T> {
  const keyword = useDebounce(input, delay)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [data, setData] = useState<T | null>(null)
  const seqRef = useRef(0)
  const timerRef = useRef<number | undefined>(undefined)
  const fetcherRef = useRef(fetcher)

  useEffect(() => {
    fetcherRef.current = fetcher
  }, [fetcher])

  const run = useCallback((kw: string) => {
    const seq = ++seqRef.current
    if (!kw.trim()) {
      setLoading(false)
      setError(null)
      setData(null)
      return
    }
    setLoading(true)
    setError(null)
    fetcherRef.current(kw)
      .then((result) => {
        if (seq !== seqRef.current) return
        setData(result)
      })
      .catch((err: unknown) => {
        if (seq !== seqRef.current) return
        setError(err instanceof Error ? err.message : '搜索失败')
      })
      .finally(() => {
        if (seq === seqRef.current) setLoading(false)
      })
  }, [])

  useEffect(() => {
    run(keyword)
  }, [keyword, run])

  const trigger = useCallback((kw?: string) => {
    if (timerRef.current !== undefined) window.clearTimeout(timerRef.current)
    run(kw ?? input)
  }, [run, input])

  const cancel = useCallback(() => {
    seqRef.current += 1
    if (timerRef.current !== undefined) window.clearTimeout(timerRef.current)
    setLoading(false)
  }, [])

  useEffect(() => () => {
    seqRef.current += 1
    if (timerRef.current !== undefined) window.clearTimeout(timerRef.current)
  }, [])

  return { keyword, loading, error, data, trigger, cancel }
}

/**
 * 节流回调：delay 内最多执行一次。
 * 与防抖区别：防抖是"停手后才执行"，节流是"第一次立即执行、之后间隔执行"。
 * 搜索页用它做"重建索引"按钮防重复提交（loading 之外再加一层保险）。
 */
export function useThrottleCallback<Args extends unknown[]>(
  callback: (...args: Args) => void,
  interval = 1000
): (...args: Args) => void {
  const lastRunRef = useRef(0)
  const callbackRef = useRef(callback)
  useEffect(() => {
    callbackRef.current = callback
  }, [callback])

  return useCallback(
    (...args: Args) => {
      const now = Date.now()
      if (now - lastRunRef.current < interval) return
      lastRunRef.current = now
      callbackRef.current(...args)
    },
    [interval]
  )
}

/** 本地搜索历史：防抖写入 localStorage，作为后端 query_log 的兜底（后端不可用时仍有历史） */
const HISTORY_KEY = 'agency-web:search-history'
const HISTORY_LIMIT = 20

export function useDebouncedHistory(delay = 800): {
  history: string[]
  add: (keyword: string) => void
  clear: () => void
} {
  const [history, setHistory] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem(HISTORY_KEY)
      const parsed = raw ? (JSON.parse(raw) as unknown) : []
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
    } catch {
      return []
    }
  })

  const flush = useDebouncedCallback((next: string[]) => {
    try {
      window.localStorage.setItem(HISTORY_KEY, JSON.stringify(next))
    } catch {
      // localStorage 不可用（隐私模式）时静默降级，不影响搜索
    }
  }, delay)

  const add = useCallback((keyword: string) => {
    const word = keyword.trim()
    if (!word) return
    setHistory((prev) => {
      const next = [word, ...prev.filter((item) => item !== word)].slice(0, HISTORY_LIMIT)
      flush(next)
      return next
    })
  }, [flush])

  const clear = useCallback(() => {
    setHistory([])
    flush([])
  }, [flush])

  return { history, add, clear }
}
