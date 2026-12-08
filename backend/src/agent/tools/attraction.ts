/**
 * S1 / 组员1 · 景点工具（真实数据：高德地点搜索）
 *
 * 高德不提供门票价与开放时间，因此：
 *   - 名称/地址/坐标来自高德（isEstimated=false）；
 *   - 门票价、建议时长按 POI 名称关键词给参考值，并用 ticketPriceEstimated 单独标记，
 *     前端对票价加"约"字，不会把参考价说成官方价。
 */
import type { AttractionToolResult } from './types.js';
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
  info?: string;
  pois?: Array<{
    name?: string;
    address?: string | unknown[];
    location?: string;
    typecode?: string;
  }>;
}

const asText = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.filter((v) => typeof v === 'string').join('');
  return '';
};

/** 门票参考价：高德没有票价字段，按景点类型给区间中位数，明确标注"估算" */
export function estimateTicketPrice(name: string): number {
  if (/博物馆|纪念馆|美术馆|展览馆/.test(name)) return 0;
  if (/公园|广场|湿地|古镇|老街|步行街/.test(name)) return 0;
  if (/寺|庙|祠|观|教堂/.test(name)) return 20;
  if (/山|湖|峡|谷|洞|瀑布|森林|草原|岛/.test(name)) return 75;
  return 60;
}

/** 建议游玩时长（小时） */
function estimateHours(name: string): number {
  if (/博物馆|纪念馆|美术馆/.test(name)) return 2;
  if (/公园|广场|古镇|老街/.test(name)) return 2.5;
  if (/山|峡|谷|森林|草原|岛/.test(name)) return 4;
  return 3;
}

export function fallbackAttractions(cityName: string): AttractionToolResult[] {
  const meta = {
    provider: 'mock' as const,
    isEstimated: true,
    fetchedAt: new Date().toISOString()
  };
  return [
    {
      attractionName: `${cityName}核心文化地标`,
      city: cityName,
      ticketPriceRmb: 60,
      ticketPriceEstimated: true,
      suggestedHours: 3,
      openingHours: '08:30 - 17:30 (16:30停止检票)',
      bookingNotice: '需提前在官方公众号进行实名制分时段预约。',
      highlightDescription: '人文历史底蕴深厚，拍照打卡绝佳点位。',
      ...meta
    },
    {
      attractionName: `${cityName}自然风光胜地`,
      city: cityName,
      ticketPriceRmb: 85,
      ticketPriceEstimated: true,
      suggestedHours: 3.5,
      openingHours: '08:00 - 18:00',
      bookingNotice: '旺季建议提前1天预订索道与环保车票。',
      highlightDescription: '山水相依，视野开阔，适合放松漫游。',
      ...meta
    }
  ];
}

async function fetchLiveAttractions(cityName: string, keywords: string[]): Promise<AttractionToolResult[] | null> {
  const key = amapKey();
  if (!key) return null;
  const kw = keywords.length ? keywords.join('|') : '景点';
  const places = await fetchJson<AmapPlaceResponse>(
    `${AMAP_PLACE_URL}?keywords=${encodeURIComponent(kw)}&city=${encodeURIComponent(cityName)}&citylimit=true&types=110000&offset=3&page=1&extensions=base&key=${encodeURIComponent(key)}`
  );
  const pois = (places.data?.pois ?? []).filter((poi) => asText(poi.name));
  if (!pois.length) return null;

  const fetchedAt = new Date().toISOString();
  return pois.slice(0, 3).map((poi) => {
    const name = asText(poi.name);
    return {
      attractionName: name,
      city: cityName,
      ticketPriceRmb: estimateTicketPrice(name),
      ticketPriceEstimated: true,
      suggestedHours: estimateHours(name),
      openingHours: '以景区当日公告为准（建议出行前复核）',
      bookingNotice: '热门景区多为实名分时预约，请提前 1 天在官方渠道预约。',
      highlightDescription: `${cityName}热门人文/自然景点，高德评分与导航可直接查。`,
      address: asText(poi.address) || undefined,
      provider: 'amap' as const,
      isEstimated: false,
      fetchedAt
    };
  });
}

/** 搜索景点：有 key 走高德，无 key / 失败 / 超预算 → 兜底模板（isEstimated=true） */
export async function searchAttractions(
  cityName: string,
  keywords: string[] = []
): Promise<AttractionToolResult[]> {
  const city = (cityName || '目的地').trim();
  const startedAt = Date.now();
  if (!hasEnvKey('AMAP_API_KEY')) {
    await logToolCall({
      tool: 'ATTRACTION', provider: 'mock', requestSummary: `attraction:${city}:${keywords.join(',')}`,
      status: 'MOCK_FALLBACK', retryCount: 0, isMock: true,
      latencyMs: Date.now() - startedAt, errorMessage: 'TOOL_NO_KEY: 未配置 AMAP_API_KEY'
    });
    return fallbackAttractions(city);
  }

  const key = toolCacheKey('attraction', city, keywords.join('|'));
  const cached = await withToolCache<AttractionToolResult[] | null>(key, async () => {
    const { value } = await runWithBudget(() => fetchLiveAttractions(city, keywords));
    return value;
  }, TOOL_CACHE_TTL_SECONDS);

  if (cached && cached.length) {
    await logToolCall({
      tool: 'ATTRACTION', provider: 'amap', requestSummary: `attraction:${city}`, status: 'SUCCESS',
      retryCount: 0, isMock: false, latencyMs: Date.now() - startedAt
    });
    return cached;
  }

  await logToolCall({
    tool: 'ATTRACTION', provider: 'mock', requestSummary: `attraction:${city}`, status: 'MOCK_FALLBACK',
    retryCount: 0, isMock: true, latencyMs: Date.now() - startedAt,
    errorMessage: '高德地点搜索不可用或超出预算，已降级模板'
  });
  return fallbackAttractions(city);
}
