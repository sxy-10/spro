/**
 * S1 / 组员1 · 美食工具（真实数据：高德地点搜索）
 *
 * 高德返回餐厅名称/地址；人均消费按城市与品类给参考价（isEstimated=true）。
 * 不吃辣等饮食禁忌直接体现在 flavorTags 与 dishName 上（模板时代遗留行为保留）。
 */
import type { FoodToolResult } from './types.js';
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

/** 人均参考价：按店名品类档位给区间中位数 */
export function estimateCost(name: string): number {
  if (/米其林|黑珍珠|私房|会所/.test(name)) return 220;
  if (/火锅|烤肉|海鲜/.test(name)) return 110;
  if (/小吃|面馆|粉店|快餐|早点/.test(name)) return 35;
  return 78;
}

export function fallbackFoods(cityName: string, dietaryRestrictions: string[] = []): FoodToolResult[] {
  const isNonSpicy = dietaryRestrictions.includes('不吃辣');
  return [{
    city: cityName,
    dishName: isNonSpicy ? `${cityName}特色养生煲 / 清汤名品` : `${cityName}地道传统招牌风味`,
    restaurantName: `百年老字号 ${cityName}风味食府`,
    averageCostRmb: 78,
    flavorTags: isNonSpicy ? ['鲜香', '不辣', '温润'] : ['麻辣醇香', '地道风味'],
    provider: 'mock',
    isEstimated: true,
    fetchedAt: new Date().toISOString()
  }];
}

async function fetchLiveFoods(
  cityName: string,
  dietaryRestrictions: string[]
): Promise<FoodToolResult[] | null> {
  const key = amapKey();
  if (!key) return null;
  const keyword = dietaryRestrictions.includes('不吃辣') ? `${cityName}私房菜` : `${cityName}特色菜`;
  const places = await fetchJson<AmapPlaceResponse>(
    `${AMAP_PLACE_URL}?keywords=${encodeURIComponent(keyword)}&city=${encodeURIComponent(cityName)}&citylimit=true&types=050000&offset=3&page=1&extensions=base&key=${encodeURIComponent(key)}`
  );
  const pois = (places.data?.pois ?? []).filter((poi) => asText(poi.name));
  if (!pois.length) return null;
  const fetchedAt = new Date().toISOString();

  return pois.slice(0, 3).map((poi) => {
    const name = asText(poi.name);
    return {
      city: cityName,
      dishName: dietaryRestrictions.includes('不吃辣') ? `${cityName}清汤/鲜香招牌菜` : `${cityName}招牌本地菜`,
      restaurantName: name,
      averageCostRmb: estimateCost(name),
      flavorTags: dietaryRestrictions.includes('不吃辣') ? ['鲜香', '不辣', '家常'] : ['本地风味', '口碑店'],
      address: asText(poi.address) || undefined,
      provider: 'amap' as const,
      isEstimated: true,
      fetchedAt
    };
  });
}

/** 美食探索：有 key 走高德检索，无 key / 失败 → 模板 */
export async function findLocalFoods(
  cityName: string,
  dietaryRestrictions: string[] = []
): Promise<FoodToolResult[]> {
  const city = (cityName || '目的地').trim();
  const startedAt = Date.now();

  if (!hasEnvKey('AMAP_API_KEY')) {
    await logToolCall({
      tool: 'FOOD', provider: 'mock', requestSummary: `food:${city}:${dietaryRestrictions.join(',')}`,
      status: 'MOCK_FALLBACK', retryCount: 0, isMock: true,
      latencyMs: Date.now() - startedAt, errorMessage: 'TOOL_NO_KEY: 未配置 AMAP_API_KEY'
    });
    return fallbackFoods(city, dietaryRestrictions);
  }

  const key = toolCacheKey('food', city, dietaryRestrictions.join('|'));
  const cached = await withToolCache<FoodToolResult[] | null>(key, async () => {
    const { value } = await runWithBudget(() => fetchLiveFoods(city, dietaryRestrictions));
    return value;
  }, TOOL_CACHE_TTL_SECONDS);

  if (cached && cached.length) {
    await logToolCall({
      tool: 'FOOD', provider: 'amap', requestSummary: `food:${city}`, status: 'SUCCESS',
      retryCount: 0, isMock: false, latencyMs: Date.now() - startedAt
    });
    return cached;
  }

  await logToolCall({
    tool: 'FOOD', provider: 'mock', requestSummary: `food:${city}`, status: 'MOCK_FALLBACK',
    retryCount: 0, isMock: true, latencyMs: Date.now() - startedAt,
    errorMessage: '高德地点搜索不可用或超出预算，已降级模板'
  });
  return fallbackFoods(city, dietaryRestrictions);
}
