import type { PlanActivity, PlanDay, PlanDetail, RawPlanDay, RawPlanDetail } from './types'

/**
 * B 端 AI 规划详情归一化。
 *
 * 背景：Node /v1/plans 的 detail 直接返回 planner 原生 snapshot（snake_case），
 * 没有走 C 端 aiAgentRouter 里的 appItinerary 转换。字段映射见该函数，
 * 逻辑与 backend/src/api/aiAgentRouter.ts:304-359 保持一致。
 *
 * 只做展示映射，不改数据、不落库。
 */
export function toPlanDisplay(raw: RawPlanDetail): PlanDetail {
  const pref = raw.user_preference ?? {}
  const days: PlanDay[] = (raw.days ?? []).map((d: RawPlanDay, index: number) => ({
    dayIndex: d.day_index ?? index + 1,
    dayLabel: `第 ${index + 1} 天 · ${d.city_name ?? ''}`,
    cityTheme: d.theme_title || `${d.city_name ?? ''}风光漫游`,
    items: buildItems(d),
  }))

  const destination = (pref.destination_cities ?? []).join(' · ') || '目的地'
  const departure = pref.departure_city || '出发地'
  const daysCount = pref.days_count ?? days.length
  const nightsCount = pref.nights_count ?? Math.max(0, daysCount - 1)

  return {
    plan_id: raw.plan_id,
    version: raw.version,
    status: raw.status,
    is_estimated: raw.is_estimated,
    title: raw.plan_title,
    // 路线：出发地 → 目的地，与 C 端一致。
    route_text: `${departure} ➔ ${destination}`,
    duration_summary: `${daysCount}天${nightsCount}晚`,
    sub_tag_text: pref.travel_style || '',
    // 预算：原生是字符串 "5000.00"，转数字供 toLocaleString 展示。
    budget_summary_rmb: raw.estimated_total_budget_rmb != null
      ? Number(raw.estimated_total_budget_rmb)
      : undefined,
    days,
    raw,
  }
}

function buildItems(d: RawPlanDay): PlanActivity[] {
  const sightseeing = (acts: RawPlanDay['morning_activities'], timeString: string): PlanActivity[] =>
    (acts ?? []).map((a) => ({
      timeString,
      category: 'attraction',
      title: a.attraction_name,
      description: a.recommended_reason || a.booking_notice,
      highlightReason: a.suggested_duration_hours ? `建议游玩 ${a.suggested_duration_hours} 小时` : undefined,
    }))

  const meals = (mealType: string): PlanActivity[] =>
    (d.meals ?? []).filter((m) => m.meal_type === mealType).map((m) => ({
      timeString: mealType === 'lunch' ? '午餐' : mealType === 'dinner' ? '晚餐' : '早餐',
      category: 'meal',
      title: m.restaurant_name,
      description: m.reason,
      metricsText: `人均 ¥${m.average_cost_rmb ?? '-'}${m.specialty_dishes?.length ? ` | 招牌：${m.specialty_dishes.join('、')}` : ''}`,
    }))

  const items: PlanActivity[] = [
    ...(d.transfers ?? []).map((t) => ({
      timeString: '大交通',
      category: 'transport' as const,
      badgeText: t.transport_mode,
      title: `${t.origin ?? ''} ➔ ${t.destination ?? ''}`,
      description: `用时 ${t.estimated_duration_minutes ?? '-'}分钟 · 费用约 ¥${t.estimated_cost_rmb ?? '-'}`,
      highlightReason: t.transfer_tips,
    })),
    ...meals('breakfast'),
    ...sightseeing(d.morning_activities, '上午'),
    ...meals('lunch'),
    ...sightseeing(d.afternoon_activities, '下午'),
    ...meals('dinner'),
    ...sightseeing(d.evening_activities, '晚上'),
    ...(d.accommodation?.hotel_name ? [{
      timeString: '住宿',
      category: 'hotel' as const,
      title: d.accommodation.hotel_name,
      description: d.accommodation.location_summary,
    }] : []),
  ]
  return items.length ? items : [{ category: 'notice', title: '当天安排待确认' }]
}
