/**
 * S1 / 组员1 · 交通比价工具
 *
 * 现实约束：12306 没有对外开放的查询接口，第三方票务接口需要商务密钥。
 * 因此这里用「高德地理编码取两城坐标 → 球面距离 → 里程-时长-票价模型」做比价，
 * 数据来源可追溯（坐标真实），推导结果一律 isEstimated=true，前端标"约"。
 *
 * 拿到正式票务 key 后，只需把 fetchLiveTransport 换成真实查询，接口签名不变。
 */
import type { TransportToolResult } from './types.js';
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

const AMAP_GEO_URL = 'https://restapi.amap.com/v3/geocode/geo';

interface AmapGeoResponse {
  status: string;
  geocodes?: Array<{ location?: string; city?: string; adcode?: string }>;
}

export function haversineKm(a: { lng: number; lat: number }, b: { lng: number; lat: number }): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)));
}

/** 里程 → 高铁时长（含进出站与候车约 45 分钟），按 250km/h 平均运行速度 */
export function estimateRailMinutes(distanceKm: number): number {
  return Math.round((distanceKm / 250) * 60 + 45);
}

/** 里程 → 二等座参考票价：0.45 元/公里，含 80 元起步价，取整到 5 元 */
export function estimateRailPrice(distanceKm: number): number {
  return Math.max(80, Math.round((distanceKm * 0.45) / 5) * 5);
}

export function fallbackTransport(origin: string, destination: string): TransportToolResult {
  return {
    origin,
    destination,
    optimalOption: '高铁二等座 / 经济舱特惠航班',
    priceRangeRmb: '350 - 680 元/人',
    durationString: '约 3 - 4.5 小时',
    recommendationNotes: '时间优先选早班高铁，准点率高且市区车站交通便利。',
    provider: 'mock',
    isEstimated: true,
    fetchedAt: new Date().toISOString()
  };
}

async function cityCoordinate(city: string, key: string): Promise<{ lng: number; lat: number } | null> {
  const geo = await fetchJson<AmapGeoResponse>(
    `${AMAP_GEO_URL}?address=${encodeURIComponent(city)}&key=${encodeURIComponent(key)}`,
    { retries: 1 }
  );
  const location = geo.data?.geocodes?.[0]?.location;
  if (!location) return null;
  const [lng, lat] = location.split(',').map(Number);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  return { lng, lat };
}

async function fetchLiveTransport(origin: string, destination: string): Promise<TransportToolResult | null> {
  const key = amapKey();
  if (!key) return null;
  const [from, to] = await Promise.all([cityCoordinate(origin, key), cityCoordinate(destination, key)]);
  if (!from || !to) return null;

  const distanceKm = haversineKm(from, to);
  if (distanceKm < 10) return null;

  const railMinutes = estimateRailMinutes(distanceKm);
  const railPrice = estimateRailPrice(distanceKm);
  const flightApplicable = distanceKm >= 800;
  const duration = flightApplicable
    ? `${(railMinutes / 60).toFixed(1)} 小时高铁 / 约 2.5 小时飞行`
    : `${(railMinutes / 60).toFixed(1)} 小时`;
  const priceRange = flightApplicable
    ? `${railPrice} - ${Math.round(railPrice * 1.6 / 5) * 5} 元/人`
    : `${Math.round(railPrice * 0.85 / 5) * 5} - ${railPrice} 元/人`;

  return {
    origin,
    destination,
    optimalOption: flightApplicable ? '高铁二等座（首选）/ 经济舱特惠航班' : '高铁二等座',
    priceRangeRmb: priceRange,
    durationString: `约 ${duration}`,
    recommendationNotes: `两地直线约 ${distanceKm}km，按 250km/h 平均运行速度估算；实际以 12306 当日车次为准，建议提前 7 天锁票。`,
    distanceKm,
    provider: 'amap-distance',
    isEstimated: true,
    fetchedAt: new Date().toISOString()
  };
}

/** 交通比价：有 key 用真实坐标推导（仍标估算），无 key 用模板 */
export async function compareTransportation(origin: string, destination: string): Promise<TransportToolResult> {
  const from = (origin || '出发地').trim();
  const to = (destination || '目的地').trim();
  const startedAt = Date.now();

  if (!hasEnvKey('AMAP_API_KEY')) {
    await logToolCall({
      tool: 'TRANSPORT', provider: 'mock', requestSummary: `transport:${from}->${to}`,
      status: 'MOCK_FALLBACK', retryCount: 0, isMock: true,
      latencyMs: Date.now() - startedAt, errorMessage: 'TOOL_NO_KEY: 未配置 AMAP_API_KEY'
    });
    return fallbackTransport(from, to);
  }

  const key = toolCacheKey('transport', from, to);
  const cached = await withToolCache<TransportToolResult | null>(key, async () => {
    const { value } = await runWithBudget(() => fetchLiveTransport(from, to));
    return value;
  }, TOOL_CACHE_TTL_SECONDS);

  if (cached) {
    await logToolCall({
      tool: 'TRANSPORT', provider: cached.provider, requestSummary: `transport:${from}->${to}`,
      status: 'SUCCESS', retryCount: 0, isMock: false, latencyMs: Date.now() - startedAt
    });
    return cached;
  }

  await logToolCall({
    tool: 'TRANSPORT', provider: 'mock', requestSummary: `transport:${from}->${to}`,
    status: 'MOCK_FALLBACK', retryCount: 0, isMock: true, latencyMs: Date.now() - startedAt,
    errorMessage: '地理编码不可用或超出预算，已降级模板'
  });
  return fallbackTransport(from, to);
}
