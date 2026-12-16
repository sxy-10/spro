/**
 * 运营实时大屏（S4 重写，迁自 frontend/agency-web/src/pages/BigScreen.tsx）。
 *
 * 与旧版的三处差别，都是 S4 的口径要求：
 *   1. **四个数字走只读预聚合**：轮询 `GET /api/agency/dashboard-metrics`（数据源是
 *      Redis `dashboard:preagg`，由 `dashboard-preagg` 定时任务覆盖写）。
 *      停掉那个任务后 `generated_at` 不再前进、数字原地停住 —— 验收判据 11；
 *   2. **图表用 ECharts**（按需注册 line/grid/legend/tooltip，不引全量包），
 *      画的是后端保存的每轮预聚合快照（Redis `dashboard:preagg:history`），
 *      而不是前端自己攒的点 —— 刷新页面不丢，数字没变也照记；
 *   3. **实时域仍然走长连接**：`/api/stats/live` 是 SSE，连接前先换一次性 ticket，
 *      URL 里只有票根、没有 token。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import * as echarts from 'echarts/core'
import { LineChart } from 'echarts/charts'
import { GridComponent, LegendComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { api } from '../../lib/http'
import { openLiveStats, type LiveSnapshot } from '../../lib/statsSse'

echarts.use([LineChart, GridComponent, LegendComponent, TooltipComponent, CanvasRenderer])

/** 轮询周期：与预聚合任务的 5 分钟周期解耦，页面 5 秒看一次"快照更新时间"。 */
const POLL_MS = 5000
/** 超过这个时间没更新就判"停更"：预聚合周期 5 分钟 + 1 分钟宽限。 */
const STALE_AFTER_MS = 6 * 60 * 1000

/** 走势图上的一个快照点，字段与 Node 侧 dashboard:preagg:history 一一对应。 */
interface PreaggPoint {
  t: string
  orders: number
  pending: number
  onsale: number
}

interface DashboardMetrics {
  onsale_count: number
  today_orders: number
  pending_confirms: number
  today_amount: string
  generated_at: string | null
  /** 每轮预聚合追加一个点，由后端保存：刷新页面不丢，与其它端看到的一致。 */
  history: PreaggPoint[]
  source: 'preagg' | 'preagg_pending'
}

/** 快照时间 → 图上 x 轴刻度（本地时分秒，和页面上「生成时间」同一口径）。 */
const timeLabel = (iso: string): string => {
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return iso
  return parsed.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

const amountText = (value: string): string => {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return `¥ ${value}`
  return `¥ ${parsed.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

const ageText = (millis: number): string => {
  if (millis < 60_000) return `${Math.max(0, Math.round(millis / 1000))} 秒前`
  if (millis < 3_600_000) return `${Math.floor(millis / 60_000)} 分钟前`
  return `${(millis / 3_600_000).toFixed(1)} 小时前`
}

/** 先快后慢：数字滚动到目标值时逐渐「落定」 */
const easeOutCubic = (progress: number): number => 1 - Math.pow(1 - progress, 3)

/**
 * 棒3 · 大屏动画重播用数字滚动 hook：
 *   - 首次挂载：从 0 滚到目标值（入场动画）；
 *   - replayKey 变化（点「重播动画」）：强制从 0 重新滚一遍；
 *   - target 正常刷新（SSE/轮询）：从当前显示值平滑过渡到新值，不突兀归零；
 *   - 系统开启「减弱动态效果」时直接显示目标值。
 */
function useCountUp(target: number, replayKey: number, durationMs = 1200): number {
  const safeTarget = Number.isFinite(target) ? target : 0
  const [display, setDisplay] = useState(0)
  const displayRef = useRef(0)
  const lastReplayRef = useRef(replayKey)

  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const isReplay = lastReplayRef.current !== replayKey
    lastReplayRef.current = replayKey
    const from = isReplay ? 0 : displayRef.current
    if (prefersReduced || typeof requestAnimationFrame !== 'function') {
      displayRef.current = safeTarget
      setDisplay(safeTarget)
      return
    }
    if (isReplay) {
      displayRef.current = 0
      setDisplay(0)
    }
    const duration = isReplay ? durationMs + 250 : Math.min(durationMs, 700)
    const startAt = performance.now()
    let frame = 0
    const step = (now: number) => {
      const progress = Math.min(1, Math.max(0, (now - startAt) / duration))
      const value = progress >= 1 ? safeTarget : from + (safeTarget - from) * easeOutCubic(progress)
      displayRef.current = value
      setDisplay(value)
      if (progress < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [safeTarget, replayKey, durationMs])

  return display
}

export default function BigScreenPage() {
  /* ---------------- 预聚合（四个数字 + 曲线） ---------------- */

  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null)
  /** 走势点直接来自后端历史，前端不再自己攒：刷新页面不会退回单点。 */
  const trend = useMemo<PreaggPoint[]>(() => metrics?.history ?? [], [metrics?.history])
  const [pollError, setPollError] = useState('')
  const [lastPollAt, setLastPollAt] = useState<number>(0)
  const [agesMillis, setAgesMillis] = useState<number>(0)

  /* ---------------- 实时域（SSE） ---------------- */

  const [live, setLive] = useState<LiveSnapshot | null>(null)
  const [liveConnected, setLiveConnected] = useState(false)
  const [liveDown, setLiveDown] = useState('')

  const chartHost = useRef<HTMLDivElement | null>(null)
  /** 用 ReturnType 取实例类型：echarts/core 导出的是 EChartsType，写成 echarts.ECharts 会取不到 */
  const chartRef = useRef<ReturnType<typeof echarts.init> | null>(null)

  /* ---------------- 棒3：大屏动画重播 ---------------- */

  /**
   * replayKey 是「重播动画」的统一触发器：每次点击自增，
   * 驱动 ①卡片入场错峰动画（key 重挂载）②数字从 0 滚动 ③柱状图从底部生长 ④ECharts 清空重画。
   */
  const [replayKey, setReplayKey] = useState(0)
  const handleReplay = () => setReplayKey((key) => key + 1)

  /* 数字滚动：实时域 4 个 + 预聚合 4 个，统一由 replayKey 控制重播 */
  const onlineCount = useCountUp(live?.online_count ?? 0, replayKey)
  const messageCount = useCountUp(live?.message_count ?? 0, replayKey)
  const seckillQps = useCountUp(Number(live?.seckill_qps ?? 0), replayKey)
  const seckillOrders = useCountUp(Number(live?.seckill_orders_today ?? 0), replayKey)
  const onsaleCount = useCountUp(metrics?.onsale_count ?? 0, replayKey)
  const todayOrders = useCountUp(metrics?.today_orders ?? 0, replayKey)
  const pendingConfirms = useCountUp(metrics?.pending_confirms ?? 0, replayKey)
  const todayAmount = useCountUp(Number(metrics?.today_amount ?? 0), replayKey)

  /** 8 张指标卡的错峰序号（行1: 0-3，行2: 4-7），CSS 用 --bs-i 计算 animation-delay */
  const cardAnimProps = (index: number): { key: string; className: string; style: CSSProperties } => ({
    key: `${replayKey}-card-${index}`,
    className: 'bs-card bs-card-anim',
    style: { '--bs-i': index } as CSSProperties,
  })

  const pollMetrics = useCallback(async () => {
    try {
      const data = await api.get<DashboardMetrics>('/api/agency/dashboard-metrics')
      setMetrics(data)
      setPollError('')
      setLastPollAt(Date.now())
    } catch (error) {
      setPollError(error instanceof Error ? error.message : '预聚合读取失败')
    }
  }, [])

  useEffect(() => {
    void pollMetrics()
    const timer = setInterval(() => void pollMetrics(), POLL_MS)
    return () => clearInterval(timer)
  }, [pollMetrics])

  /* 每 1 秒算一次"快照距今多久"：停更时这个数字一直涨，比任何日志都直观 */
  useEffect(() => {
    const tick = () => {
      const generatedAt = metrics?.generated_at
      setAgesMillis(generatedAt ? Date.now() - Date.parse(generatedAt) : 0)
    }
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [metrics?.generated_at])

  /* ---------------- ECharts：初始化一次，数据变化只 setOption ---------------- */

  useEffect(() => {
    const host = chartHost.current
    if (!host) return
    const chart = echarts.init(host)
    chartRef.current = chart
    const resize = () => chart.resize()
    window.addEventListener('resize', resize)
    return () => {
      window.removeEventListener('resize', resize)
      chart.dispose()
      chartRef.current = null
    }
  }, [])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart) return
    // 重播时先清空画布，让 ECharts 的入场动画（线条生长 + 数据点弹出）从头再画一遍
    if (replayKey > 0) chart.clear()
    chart.setOption(
      {
        backgroundColor: 'transparent',
        // 棒3：曲线动画参数 —— 重播时用更长的动画与逐点延迟，数据正常刷新时保持轻量
        animation: true,
        animationDuration: replayKey > 0 ? 1500 : 900,
        animationDurationUpdate: 600,
        animationEasing: 'cubicOut',
        animationDelay: (index: number) => index * 20,
        grid: { left: 56, right: 24, top: 44, bottom: 32 },
        tooltip: { trigger: 'axis' },
        legend: { data: ['今日订单', '待确认', '在售线路'], textStyle: { color: '#cbd5e1' }, top: 6 },
        xAxis: {
          type: 'category',
          data: trend.map((point) => timeLabel(point.t)),
          axisLabel: { color: '#94a3b8' },
          axisLine: { lineStyle: { color: 'rgba(148,163,184,0.4)' } },
        },
        yAxis: {
          type: 'value',
          axisLabel: { color: '#94a3b8' },
          splitLine: { lineStyle: { color: 'rgba(148,163,184,0.18)' } },
        },
        series: [
          { name: '今日订单', type: 'line', smooth: true, symbol: 'circle', symbolSize: 5, data: trend.map((p) => p.orders), color: '#38bdf8' },
          { name: '待确认', type: 'line', smooth: true, symbol: 'circle', symbolSize: 5, data: trend.map((p) => p.pending), color: '#fbbf24' },
          { name: '在售线路', type: 'line', smooth: true, symbol: 'circle', symbolSize: 5, data: trend.map((p) => p.onsale), color: '#34d399' },
        ],
      },
      true,
    )
  }, [trend, replayKey])

  /* ---------------- 实时域 SSE（连接前换 ticket） ---------------- */

  useEffect(() => {
    const handle = openLiveStats({
      onOpen: () => {
        setLiveConnected(true)
        setLiveDown('')
      },
      onStats: (snapshot) => setLive(snapshot),
      onDown: (reason) => {
        setLiveConnected(false)
        setLiveDown(reason)
      },
    })
    return () => handle.close()
  }, [])

  /* ---------------- 派生状态 ---------------- */

  /**
   * 近 24 小时消息分布：Node 每拍都推 hourly_messages（旧→新、最后一桶是本小时），
   * 这里补齐成固定 24 格并换算出钟点刻度。缺字段 / 长度不足时补 0，不抛错。
   */
  const hourlyBuckets = useMemo(() => {
    const source = Array.isArray(live?.hourly_messages) ? live.hourly_messages : []
    const nowHour = new Date().getHours()
    return Array.from({ length: 24 }, (_, index) => {
      const count = Number(source[index] ?? 0)
      // index 23 是本小时，往回每格退一小时（跨 0 点用 +24 取模）
      const hour = (nowHour - (23 - index) + 24) % 24
      return { hour, count: Number.isFinite(count) ? count : 0 }
    })
  }, [live?.hourly_messages])
  const hourlyTotal = hourlyBuckets.reduce((sum, item) => sum + item.count, 0)
  /** 分母兜底 1：全 0 时不能除出 NaN */
  const hourlyMax = Math.max(1, ...hourlyBuckets.map((item) => item.count))
  const hourlyDegraded = Boolean(live?.degraded?.includes('hourly_messages'))

  const stale = Boolean(metrics?.generated_at) && agesMillis > STALE_AFTER_MS
  const pendingPreagg = metrics?.source === 'preagg_pending' || !metrics?.generated_at
  const connText = pollError ? `轮询失败（${pollError}）` : stale ? '预聚合停更' : '预聚合正常'

  const refreshNow = async () => {
    try {
      // force=1：跳过 Node 的"同一分钟内复用结果"，保证每次点击都真跑一轮、多一个快照点
      await api.post('/api/internal/timers/dashboard-preagg?force=1', {})
      await pollMetrics()
    } catch (error) {
      setPollError(error instanceof Error ? error.message : '预聚合任务触发失败')
    }
  }

  return (
    <div className="ops-embed">
      <div className="bigscreen">
        <header className="bs-header">
          <div>
            <h1>运营实时大屏</h1>
            <div className="bs-sub">
              四个数字 = GET /api/agency/dashboard-metrics（只读 Redis 预聚合 · 每 5s 轮询）｜
              实时域 = GET /api/stats/live（SSE · 一次性 ticket 鉴权）
            </div>
          </div>
          <div className="bs-header-actions">
            <button
              type="button"
              className="bs-replay-btn"
              onClick={handleReplay}
              title="重播入场动画、数字滚动、柱状图与预聚合走势图动画"
            >
              <span key={replayKey} className={`bs-replay-icon${replayKey > 0 ? ' spin' : ''}`}>↻</span>
              重播动画
            </button>
            <div className="bs-conn">
              <span className={`bs-conn-dot ${!pollError && !stale ? 'on' : ''}`} />
              <span className={pollError || stale ? 'bs-conn-down' : ''}>{connText}</span>
              {lastPollAt > 0 && (
                <span className="bs-ts">
                  轮询于 {new Date(lastPollAt).toLocaleTimeString('zh-CN')} · 生成于{' '}
                  {pendingPreagg ? '—' : ageText(agesMillis)}
                </span>
              )}
            </div>
          </div>
        </header>

        {pollError && <div className="bs-error-banner">⚠ {pollError}（每 5s 自动重试）</div>}
        {pendingPreagg && !pollError && (
          <div className="bs-down-banner">
            预聚合尚未生成：等 dashboard-preagg 任务跑一轮，或点下方「立即预聚合」。
          </div>
        )}
        {stale && !pollError && (
          <div className="bs-down-banner">
            预聚合已 {ageText(agesMillis)} 未更新（周期 5 分钟）—— 说明 dashboard-preagg 任务没在跑，
            四个数字保持在最后一轮的结果（这正是验收判据 11 的现象）。
          </div>
        )}

        <div className="bs-grid" style={{ gridTemplateColumns: 'repeat(4, 1fr)' }}>
          <div {...cardAnimProps(0)}>
            <div className="bs-label">在线人数（SSE 实时）</div>
            <div className="bs-value">
              <span className="bs-number">{Math.round(onlineCount).toLocaleString('zh-CN')}</span>
              <span className="bs-online-conn">（连接 {live?.online_conn ?? 0}）</span>
            </div>
            <div className="bs-foot">
              {liveConnected ? '实时域已连接 · 每 5s 推送' : liveDown ? `实时域重连中（${liveDown}）` : '连接中…'}
            </div>
          </div>
          <div {...cardAnimProps(1)}>
            <div className="bs-label">消息吞吐（SSE 实时）</div>
            <div className="bs-value">
              <span className="bs-number">{Math.round(messageCount).toLocaleString('zh-CN')}</span>
            </div>
            <div className="bs-foot">Redis im:stat:msg，缺失回退当日 SQL</div>
          </div>
          <div {...cardAnimProps(2)}>
            <div className="bs-label">秒杀 QPS（SSE 实时）</div>
            <div className="bs-value">
              <span className="bs-number">{seckillQps.toFixed(2)}</span>
            </div>
            <div className="bs-foot">最近 10s 成交订单数 ÷ 10</div>
          </div>
          <div {...cardAnimProps(3)}>
            <div className="bs-label">秒杀今日（SSE 实时）</div>
            <div className="bs-value">
              <span className="bs-number">{Math.round(seckillOrders).toLocaleString('zh-CN')}</span>
              <span className="bs-online-conn">单</span>
            </div>
            <div className="bs-foot">
              GMV {amountText(String(live?.seckill_gmv_today ?? 0))} · order_source=SECKILL
            </div>
          </div>
        </div>

        <div className="bs-grid" style={{ marginTop: 18 }}>
          <div {...cardAnimProps(4)}>
            <div className="bs-label">在售线路</div>
            <div className="bs-value">
              <span className="bs-number">{Math.round(onsaleCount).toLocaleString('zh-CN')}</span>
            </div>
            <div className="bs-foot">预聚合：travel_product.status = ON_SALE</div>
          </div>
          <div {...cardAnimProps(5)}>
            <div className="bs-label">今日订单</div>
            <div className="bs-value">
              <span className="bs-number">{Math.round(todayOrders).toLocaleString('zh-CN')}</span>
            </div>
            <div className="bs-foot">预聚合：tour_order 当日起单数（UTC 日界）</div>
          </div>
          <div {...cardAnimProps(6)}>
            <div className="bs-label">待确认</div>
            <div className="bs-value">
              <span className="bs-number">{Math.round(pendingConfirms).toLocaleString('zh-CN')}</span>
            </div>
            <div className="bs-foot">
              PENDING / PAID 未确认订单
              {(metrics?.pending_confirms ?? 0) > 0 && <span className="bs-degraded-tag">需处理</span>}
            </div>
          </div>
          <div {...cardAnimProps(7)}>
            <div className="bs-label">今日成交额</div>
            <div className="bs-value">
              <span className="bs-number" style={{ fontSize: 28 }}>
                {amountText(String(todayAmount))}
              </span>
            </div>
            <div className="bs-foot">预聚合：PAID / CONFIRMED / COMPLETED 合计</div>
          </div>
        </div>

        <div className="bs-card" style={{ marginTop: 18 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div className="bs-label">预聚合走势（{trend.length} 个快照）</div>
            <button
              type="button"
              onClick={() => void refreshNow()}
              style={{
                background: 'rgba(56,189,248,0.16)',
                color: '#7dd3fc',
                border: '1px solid rgba(56,189,248,0.45)',
                borderRadius: 8,
                padding: '4px 12px',
                cursor: 'pointer',
              }}
            >
              立即预聚合
            </button>
          </div>
          <div ref={chartHost} style={{ height: 240, width: '100%' }} />
        </div>

        <div className="bs-card" style={{ marginTop: 18 }}>
          <div className="bs-bars-head">
            <div className="bs-label">
              消息分布（近 24 小时 · 每小时一桶）
              {hourlyDegraded && <span className="bs-degraded-tag">降级</span>}
            </div>
            <div className="bs-bars-summary">
              共 {hourlyTotal} 条 · 峰值 {hourlyTotal === 0 ? 0 : hourlyMax} 条/小时 · 高亮柱为本小时
            </div>
          </div>
          <div className="bs-bars">
            {hourlyBuckets.map((bucket, index) => (
              <div
                /* 重播时 key 变化 → 柱子重挂载 → 生长动画从底部重新播一遍 */
                key={`${replayKey}-bar-${index}`}
                className="bs-bar-col"
                title={`${String(bucket.hour).padStart(2, '0')}:00 – ${String(bucket.hour).padStart(2, '0')}:59　${bucket.count} 条`}
              >
                <div className="bs-bar-track">
                  <div
                    className={`bs-bar${index === 23 ? ' now' : ''}`}
                    // 有数据时按峰值等比映射（最低 8% 保证小值可见）；为 0 时留 2px 基线，别让整块看起来是空的
                    style={{
                      height: bucket.count > 0 ? `${Math.max((bucket.count / hourlyMax) * 100, 8)}%` : 2,
                      // 24 根柱子按时间顺序依次长出来（每根错峰 22ms）
                      animationDelay: `${index * 22}ms`,
                    }}
                  />
                </div>
                <span className="bs-bar-label">
                  {index % 6 === 0 || index === 23 ? String(bucket.hour).padStart(2, '0') : ''}
                </span>
              </div>
            ))}
          </div>
          {hourlyTotal === 0 && (
            <div className="bs-bars-empty">
              {hourlyDegraded
                ? '该指标本次采集失败（degraded: hourly_messages），下一拍会自动重试。'
                : '近 24 小时 im_message 无新增，24 个桶全为 0 —— 在客服台或游客端发一条消息，下一拍（≤5s）即出柱。'}
            </div>
          )}
        </div>

        <footer className="bs-footer">
          演示提示：①「立即预聚合」→ 四个数字与生成时间一起变；②把 application.yml 的
          app.internal.timers-enabled 改成 false（或只停 dashboard-preagg）→ 生成时间不再前进、曲线走平，
          数字停在最后一轮（判据 11）；③游客端发消息 → 「消息吞吐」下一拍 +1，证明 SSE 长连接与票根鉴权都活着。
        </footer>
      </div>
    </div>
  )
}
