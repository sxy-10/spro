import { useEffect, useRef, useState } from 'react'
import * as d3 from 'd3'
import { Empty } from 'antd'
import type { PlatformTrendPoint } from '../lib/types'

/**
 * 订单日历热力图（d3 原生 SVG）。
 *
 * <p>为什么这一块用 d3 而不是 echarts：日历矩阵要求"按周列、按星期行"的自定义布局，
 * 每个格子的位置由时间推导而不是由系列索引决定，d3 的 timeWeek / scale 组合写起来最直接；
 * echarts 的 calendar 坐标系虽然也能画，但自定义格间距与自绘图例反而更绕。
 *
 * <p>尺寸策略：格子边长按容器实测宽度反算并夹在 [10, 28] 之间，SVG 用像素尺寸而不是
 * viewBox 缩放——否则容器宽度一大，viewBox 会整体等比放大，格子被裁到只剩一角。
 *
 * <p>颜色用 sequential 色阶映射当日订单笔数，空白日（无单）单独用浅灰区分于"有日期但订单为 0"。
 *
 * @author admin-web
 */
export default function D3OrderCalendar({ data }: { data: PlatformTrendPoint[] }) {
  const container = useRef<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)

  // 容器宽度跟着卡片走：窗口缩放、侧边栏折叠都要重算
  useEffect(() => {
    const host = container.current
    if (!host) return undefined
    setWidth(host.clientWidth)
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width ?? 0
      setWidth((prev) => (Math.abs(prev - next) > 1 ? next : prev))
    })
    observer.observe(host)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const host = container.current
    if (!host || width <= 0) return undefined
    host.innerHTML = ''

    // 后端 trend[].day 是 ISO 时间串（2026-11-17T00:00:00.000Z），不是 yyyy-MM-dd，
    // 用 timeParse('%Y-%m-%d') 会全部 parse 成 null 导致整块空白，必须走 Date 构造
    const points = data
      .map((point) => ({ date: new Date(point.day), orders: Number(point.orders), amount: Number(point.amount) }))
      .filter(
        (point): point is { date: Date; orders: number; amount: number } => !Number.isNaN(point.date.getTime()),
      )
    if (points.length === 0) return undefined

    const gap = 4
    const leftPad = 44
    const topPad = 22
    const weekdayLabels = ['一', '二', '三', '四', '五', '六', '日']

    const first = d3.min(points, (point) => point.date) as Date
    const last = d3.max(points, (point) => point.date) as Date
    const startWeek = d3.timeWeek.floor(first)
    const endWeek = d3.timeWeek.floor(last)
    const weeks: Date[] = []
    let cursor = startWeek
    while (cursor <= endWeek) {
      weeks.push(cursor)
      cursor = d3.timeDay.offset(cursor, 7)
    }

    // 格子边长由可用宽度反算，太少周时不让格子无限放大
    const usable = Math.max(width - leftPad - 12, 80)
    const cell = Math.max(10, Math.min(34, usable / weeks.length - gap))
    // 周数少时网格整体在卡片里水平居中，避免全挤在左边
    const gridWidth = weeks.length * (cell + gap) - gap
    const originX = Math.max(leftPad, Math.round((width - gridWidth) / 2))

    const maxOrders = d3.max(points, (point) => point.orders) ?? 0
    const color = d3.scaleSequential(d3.interpolateBlues).domain([0, Math.max(maxOrders, 1)])

    const svgHeight = Math.ceil(topPad + 7 * (cell + gap) + 30)

    const svg = d3
      .select(host)
      .append('svg')
      .attr('width', width)
      .attr('height', svgHeight)
      .attr('role', 'img')
      .attr('aria-label', '订单日历热力图')

    const tooltip = d3
      .select(host)
      .append('div')
      .style('position', 'absolute')
      .style('pointer-events', 'none')
      .style('background', 'rgba(0,0,0,.82)')
      .style('color', '#fff')
      .style('font-size', '12px')
      .style('line-height', '18px')
      .style('padding', '4px 8px')
      .style('border-radius', '4px')
      .style('opacity', '0')
      .style('transition', 'opacity .12s')
      .style('z-index', '10')

    // 星期行标签（隔行标注，避免拥挤）
    svg
      .append('g')
      .selectAll('text')
      .data(weekdayLabels.map((label, index) => ({ label, index })))
      .join('text')
      .attr('x', originX - 8)
      .attr('y', (item) => topPad + item.index * (cell + gap) + cell - 2)
      .attr('text-anchor', 'end')
      .style('font-size', '10px')
      .style('fill', 'var(--ops-text-tertiary, #8c8c8c)')
      .text((item) => (item.index % 2 === 0 ? item.label : ''))

    // 月份标签：该周落在月初 7 天内才标
    svg
      .append('g')
      .selectAll('text')
      .data(weeks)
      .join('text')
      .attr('x', (_week, index) => originX + index * (cell + gap))
      .attr('y', topPad - 8)
      .style('font-size', '10px')
      .style('fill', 'var(--ops-text-tertiary, #8c8c8c)')
      .text((week) => (week.getDate() <= 7 ? d3.timeFormat('%-m月')(week) : ''))

    const index = new Map(points.map((point) => [d3.timeFormat('%Y-%m-%d')(point.date), point]))

    svg
      .append('g')
      .selectAll('rect')
      .data(weeks.flatMap((week, weekIndex) => weekdayLabels.map((_label, dayIndex) => ({ week, weekIndex, dayIndex }))))
      .join('rect')
      .attr('x', (item) => originX + item.weekIndex * (cell + gap))
      .attr('y', (item) => topPad + item.dayIndex * (cell + gap))
      .attr('width', cell)
      .attr('height', cell)
      .attr('rx', 2)
      .style('fill', (item) => {
        const date = d3.timeDay.offset(item.week, item.dayIndex)
        const hit = index.get(d3.timeFormat('%Y-%m-%d')(date))
        if (!hit) return 'var(--ops-fill-quaternary, #f7f8fa)'
        return hit.orders === 0 ? '#eef3f9' : color(hit.orders)
      })
      .style('cursor', 'pointer')
      .on('mousemove', (event: MouseEvent, item) => {
        const date = d3.timeDay.offset(item.week, item.dayIndex)
        const key = d3.timeFormat('%Y-%m-%d')(date)
        const hit = index.get(key)
        const box = host.getBoundingClientRect()
        tooltip
          .style('opacity', '1')
          .style('left', `${event.clientX - box.left + 12}px`)
          .style('top', `${event.clientY - box.top + 12}px`)
          .html(
            `<div>${key}</div><div>订单 ${hit?.orders ?? 0} 笔</div>` +
              `<div>成交额 ¥${(hit?.amount ?? 0).toLocaleString('zh-CN', { minimumFractionDigits: 2 })}</div>`,
          )
      })
      .on('mouseleave', () => {
        tooltip.style('opacity', '0')
      })

    // 图例：少 → 多（峰值）
    const legendY = topPad + 7 * (cell + gap) + 12
    const legendG = svg.append('g').attr('transform', `translate(${originX}, ${legendY})`)
    const legendSteps = 5
    legendG
      .selectAll('rect')
      .data(d3.range(legendSteps))
      .join('rect')
      .attr('x', (_step, i) => i * (cell + 2))
      .attr('width', cell)
      .attr('height', 9)
      .attr('rx', 2)
      .style('fill', (step) => color((step / (legendSteps - 1)) * Math.max(maxOrders, 1)))
    legendG
      .append('text')
      .attr('x', -8)
      .attr('y', 8)
      .attr('text-anchor', 'end')
      .style('font-size', '10px')
      .style('fill', 'var(--ops-text-tertiary, #8c8c8c)')
      .text('少')
    legendG
      .append('text')
      .attr('x', legendSteps * (cell + 2) + 4)
      .attr('y', 8)
      .style('font-size', '10px')
      .style('fill', 'var(--ops-text-tertiary, #8c8c8c)')
      .text(`多（峰值 ${maxOrders} 笔）`)

    return () => {
      host.innerHTML = ''
    }
  }, [data, width])

  if (data.length === 0) {
    return <Empty description="区间内暂无订单数据" />
  }

  return <div ref={container} style={{ position: 'relative', width: '100%', minHeight: 60 }} />
}
