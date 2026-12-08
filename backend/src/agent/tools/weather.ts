/**
 * S1 / 组员1 · 天气工具（真实数据：高德天气）
 *
 * 链路：城市名 → 高德地理编码取 adcode → 高德天气预报取当日天气。
 * 没有 AMAP_API_KEY / 请求失败 / 预算耗尽 → 兜底模板，并强制 isEstimated=true，
 * 前端在预算与天气处显示"约"字（任务分配 §5.1 状态表第 3 条）。
 */
import type { WeatherToolResult } from './types.js';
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
const AMAP_WEATHER_URL = 'https://restapi.amap.com/v3/weather/weatherInfo';

interface AmapGeoResponse {
  status: string;
  info?: string;
  geocodes?: Array<{ adcode?: string; city?: string; location?: string }>;
}

interface AmapWeatherResponse {
  status: string;
  info?: string;
  forecasts?: Array<{
    city?: string;
    casts?: Array<{
      date?: string;
      dayweather?: string;
      nightweather?: string;
      daytemp?: string;
      nighttemp?: string;
      daywind?: string;
      daypower?: string;
    }>;
  }>;
}

/** 按温度给穿衣建议（真实气温也算"估算建议"，不影响 isEstimated 语义） */
export function clothingAdviceByTemperature(min: number, max: number): string {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return '早晚温差可能较大，建议携带薄外套与舒适步行鞋。';
  if (max >= 30) return `白天最高约 ${max}℃，建议速干短袖、遮阳帽与防晒霜，随身补水。`;
  if (min <= 5) return `最低约 ${min}℃，需要厚外套/羽绒服，注意防风保暖与手部保暖。`;
  if (max - min >= 10) return `昼夜温差约 ${max - min}℃，建议"薄外套 + 内搭"分层穿，早晚加衣。`;
  return `气温 ${min}~${max}℃，长袖或薄针织即可，备一件轻便外套应对室内空调。`;
}

/** 兜底：结构与真实返回完全一致，唯一区别是 isEstimated=true + provider=mock */
export function fallbackWeather(cityName: string): WeatherToolResult {
  return {
    city: cityName,
    weatherCondition: '晴转多云',
    temperatureRange: '16℃ ~ 24℃',
    clothingAdvice: '早晚温差较大，建议携带防风外套，白天穿舒适透气棉麻衣物与轻便运动鞋。',
    provider: 'mock',
    isEstimated: true,
    fetchedAt: new Date().toISOString()
  };
}

async function fetchLiveWeather(cityName: string): Promise<WeatherToolResult | null> {
  const key = amapKey();
  if (!key) return null;

  const geo = await fetchJson<AmapGeoResponse>(
    `${AMAP_GEO_URL}?address=${encodeURIComponent(cityName)}&key=${encodeURIComponent(key)}`,
    // 地理编码失败就别再重试三轮：它只是取 adcode 的前置步骤
    { retries: 1 }
  );
  const adcode = geo.data?.geocodes?.[0]?.adcode;
  if (!adcode) return null;

  const weather = await fetchJson<AmapWeatherResponse>(
    `${AMAP_WEATHER_URL}?city=${encodeURIComponent(adcode)}&extensions=all&key=${encodeURIComponent(key)}`
  );
  const cast = weather.data?.forecasts?.[0]?.casts?.[0];
  if (!cast) return null;

  const min = Number(cast.nighttemp);
  const max = Number(cast.daytemp);
  const condition = cast.dayweather && cast.nightweather && cast.dayweather !== cast.nightweather
    ? `${cast.dayweather}转${cast.nightweather}`
    : (cast.dayweather ?? '多云');

  return {
    city: cityName,
    weatherCondition: condition,
    temperatureRange: `${cast.nighttemp ?? '?'}℃ ~ ${cast.daytemp ?? '?'}℃`,
    clothingAdvice: clothingAdviceByTemperature(min, max),
    provider: 'amap',
    isEstimated: false,
    fetchedAt: new Date().toISOString()
  };
}

/** 查询天气：真实优先、失败兜底；缓存 5 分钟（同一城市一次生成只打一次 API） */
export async function queryWeather(cityName: string): Promise<WeatherToolResult> {
  const city = (cityName || '目的地').trim();
  const key = toolCacheKey('weather', city);
  const startedAt = Date.now();

  if (!hasEnvKey('AMAP_API_KEY')) {
    await logToolCall({
      tool: 'WEATHER', provider: 'mock', requestSummary: `weather:${city}`,
      status: 'MOCK_FALLBACK', retryCount: 0, isMock: true,
      latencyMs: Date.now() - startedAt, errorMessage: 'TOOL_NO_KEY: 未配置 AMAP_API_KEY'
    });
    return fallbackWeather(city);
  }

  const cached = await withToolCache<WeatherToolResult | null>(key, async () => {
    const { value } = await runWithBudget(() => fetchLiveWeather(city));
    return value;
  }, TOOL_CACHE_TTL_SECONDS);

  if (cached) {
    await logToolCall({
      tool: 'WEATHER', provider: cached.provider, requestSummary: `weather:${city}`,
      status: 'SUCCESS', retryCount: 0, isMock: false, latencyMs: Date.now() - startedAt
    });
    return cached;
  }

  await logToolCall({
    tool: 'WEATHER', provider: 'mock', requestSummary: `weather:${city}`,
    status: 'MOCK_FALLBACK', retryCount: 0, isMock: true,
    latencyMs: Date.now() - startedAt, errorMessage: '真实天气不可用或超出预算，已降级模板'
  });
  return fallbackWeather(city);
}
