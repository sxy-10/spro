import { describe, it, expect } from 'vitest';
import { toPlanDisplay } from '../src/lib/planDisplay';
import type { RawPlanDetail } from '../src/lib/types';

const raw: RawPlanDetail = {
  plan_id: 42,
  version: 2,
  status: 'ready',
  is_estimated: false,
  plan_title: '成都三日游',
  user_preference: {
    destination_cities: ['成都', '都江堰'],
    departure_city: '重庆',
    days_count: 3,
    nights_count: 2,
    travel_style: '美食探索',
  },
  estimated_total_budget_rmb: '5280.50',
  days: [
    {
      day_index: 1,
      city_name: '成都',
      theme_title: '市内经典',
      morning_activities: [{ attraction_name: '武侯祠', suggested_duration_hours: 2, recommended_reason: '三国文化' }],
      afternoon_activities: [],
      evening_activities: [],
      meals: [{ meal_type: 'lunch', restaurant_name: '蜀九香', average_cost_rmb: 120, reason: '火锅', specialty_dishes: ['毛肚', '鸭肠'] }],
      transfers: [],
      accommodation: { hotel_name: '太古里酒店', location_summary: '市中心' },
    },
  ],
} as RawPlanDetail;

describe('planDisplay - AI 规划详情归一化', () => {
  it('标题/状态/版本原样映射', () => {
    const d = toPlanDisplay(raw);
    expect(d.plan_id).toBe(42);
    expect(d.title).toBe('成都三日游');
    expect(d.version).toBe(2);
    expect(d.status).toBe('ready');
  });

  it('路线与天数摘要按口径拼接', () => {
    const d = toPlanDisplay(raw);
    expect(d.route_text).toBe('重庆 ➔ 成都 · 都江堰');
    expect(d.duration_summary).toBe('3天2晚');
    expect(d.sub_tag_text).toBe('美食探索');
  });

  it('预算字符串转数字', () => {
    expect(toPlanDisplay(raw).budget_summary_rmb).toBe(5280.5);
  });

  it('天数缺 preference 时按 days 兜底，晚数 = 天数-1', () => {
    const d = toPlanDisplay({ ...raw, user_preference: {} } as RawPlanDetail);
    expect(d.duration_summary).toBe('1天0晚');
    expect(d.route_text).toBe('出发地 ➔ 目的地');
  });

  it('活动条目按上午/午餐/住宿归类', () => {
    const items = toPlanDisplay(raw).days[0].items;
    expect(items.some((i) => i.title === '武侯祠' && i.timeString === '上午')).toBe(true);
    expect(items.some((i) => i.title === '蜀九香' && i.category === 'meal')).toBe(true);
    expect(items.some((i) => i.title === '太古里酒店' && i.category === 'hotel')).toBe(true);
  });

  it('整天无活动时给占位提示', () => {
    const d = toPlanDisplay({ ...raw, days: [{ day_index: 2, city_name: '都江堰' }] } as RawPlanDetail);
    expect(d.days[0].items[0].title).toBe('当天安排待确认');
  });
});
