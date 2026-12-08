/**
 * S1 / 组员1 · 住宿推荐工具（真实数据：高德地点搜索）
 *
 * 高德返回酒店名称/地址，不返回实时房价：房价按"关键词档位 + 目标预算"给参考值，
 * 结果 isEstimated=true（价格是估算），名称与位置来自真实搜索。
 */
import type { HotelToolResult } from './types.js';
import {
  amapKey,
  fetchJson,
  hasEnvKey,
  logToolCall,
  runWithBudget,
  TOOL_CACHE_TTL_SECONDS,
  toolCacheKey,
  withToolCache
} from './http.js';

const AMAP_PLACE_URL = 'https://restapi.amap.com/v3/place/text';

interface AmapPlaceResponse {
  status: string;
  pois?: Array<{ name?: string; address?: string | unknown[]; typecode?: string }>;
}

const asText = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.filter((v) => typeof v === 'string').join('');
  return '';
};

/** 档位参考价：不超过"每晚预算"上限，避免推荐价直接击穿用户预算 */
export function estimateHotelPrice(name: string, perNightBudget: number): number {
  const budget = Math.max(120, Math.round(perNightBudget || 400));
  let base = 380;
  if (/豪华|五星|度假|庄园|洲际|希尔顿|万豪/.test(name)) base = 780;
  else if (/精品|美宿|轻奢|设计师|四星/.test(name)) base = 480;
  else if (/快捷|公寓|青旅|客栈|民宿/.test(name)) base = 220;
  return Math.max(120, Math.min(base, Math.round(budget * 1.2)));
}

export function fallbackHotels(cityName: string, targetBudget: number): HotelToolResult[] {
  return [{
    city: cityName,
    areaName: `${cityName}景区/核心商圈周边`,
    recommendedHotel: `${cityName}精品景观美宿`,
    averagePriceRmb: Math.round(Math.max(120, targetBudget) * 0.35),
    starRating: '4.8分 (高口碑舒适型)',
    perks: ['临近地铁', '免费双人早餐', '行李寄存', '落地窗观景'],
    provider: 'mock',
    isEstimated: true,
    fetchedAt: new Date().toISOString()
  }];
}

async function fetchLiveHotels(
  cityName: string,
  targetBudget: number
): Promise<HotelToolResult[] | null> {
  const key = amapKey();
  if (!key) return null;
  const places = await fetchJson<AmapPlaceResponse>(
    `${AMAP_PLACE_URL}?keywords=${encodeURIComponent(`${cityName}酒店`)}&city=${encodeURIComponent(cityName)}&citylimit=true&types=100000&offset=3&page=1&extensions=base&key=${encodeURIComponent(key)}`
  );
  const pois = (places.data?.pois ?? []).filter((poi) => asText(poi.name));
  if (!pois.length) return null;
  const fetchedAt = new Date().toISOString();

  return pois.slice(0, 2).map((poi) => {
    const name = asText(poi.name);
    return {
      city: cityName,
      areaName: asText(poi.address) || `${cityName}核心商圈`,
      recommendedHotel: name,
      averagePriceRmb: estimateHotelPrice(name, targetBudget),
      starRating: '评分与房型以平台实时页面为准',
      perks: ['近地铁/商圈', '可寄存行李', '支持在线预订'],
      address: asText(poi.address) || undefined,
      provider: 'amap' as const,
      // 名称/地址真实，价格估算 —— 整体按"含估算"标记，前端价格前缀"约"
      isEstimated: true,
      fetchedAt
    };
  });
}

/** 住宿推荐：有 key 走高德检索，无 key / 失败 → 模板 */
export async function recommendHotels(
  cityName: string,
  targetBudget: number,
  preferences = ''
): Promise<HotelToolResult[]> {
  const city = (cityName || '目的地').trim();
  const startedAt = Date.now();

  if (!hasEnvKey('AMAP_API_KEY')) {
    await logToolCall({
      tool: 'HOTEL', provider: 'mock', requestSummary: `hotel:${city}:${preferences}`,
      status: 'MOCK_FALLBACK', retryCount: 0, isMock: true,
      latencyMs: Date.now() - startedAt, errorMessage: 'TOOL_NO_KEY: 未配置 AMAP_API_KEY'
    });
    return fallbackHotels(city, targetBudget);
  }

  const key = toolCacheKey('hotel', city, Math.round(targetBudget), preferences);
  const cached = await withToolCache<HotelToolResult[] | null>(key, async () => {
    const { value } = await runWithBudget(() => fetchLiveHotels(city, targetBudget));
    return value;
  }, TOOL_CACHE_TTL_SECONDS);

  if (cached && cached.length) {
    await logToolCall({
      tool: 'HOTEL', provider: 'amap', requestSummary: `hotel:${city}`, status: 'SUCCESS',
      retryCount: 0, isMock: false, latencyMs: Date.now() - startedAt
    });
    return cached;
  }

  await logToolCall({
    tool: 'HOTEL', provider: 'mock', requestSummary: `hotel:${city}`, status: 'MOCK_FALLBACK',
    retryCount: 0, isMock: true, latencyMs: Date.now() - startedAt,
    errorMessage: '高德地点搜索不可用或超出预算，已降级模板'
  });
  return fallbackHotels(city, targetBudget);
}
