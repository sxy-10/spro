/**
 * S1 / 组员1 · 工具层单测（超时 / 重试 / 缓存 / 降级）
 *
 * 用注入的 fake fetch 模拟三种外部世界：
 *   - 永远不响应 → 验证 10s 超时机制（测试里缩到 30ms）与 3 次重试后返回 TOOL_TIMEOUT；
 *   - 前几次 5xx、之后成功 → 验证退避重试确实生效；
 *   - 404/429 → 验证 4xx 不重试、429 走限流错误码。
 * 另外验证：没有 AMAP_API_KEY 时五个工具全部降级为模板且 isEstimated=true。
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { cacheDel } from '../../db/redis.js';
import {
  fetchJson,
  clearToolCache,
  toolCacheKey,
  withToolCache,
  TOOL_MAX_RETRIES
} from './http.js';
import { queryWeather, fallbackWeather } from './weather.js';
import { searchAttractions, fallbackAttractions } from './attraction.js';
import { compareTransportation, fallbackTransport } from './transport.js';
import { recommendHotels, fallbackHotels } from './hotel.js';
import { findLocalFoods, fallbackFoods } from './food.js';

const okJson = (payload: unknown) => ({
  ok: true,
  status: 200,
  json: async () => payload
});

beforeEach(async () => {
  clearToolCache();
  // 如果本机 Redis 在跑，上一轮跑测试留下的天气缓存会跨用例污染（TTL 5 分钟），这里显式清掉
  await cacheDel(toolCacheKey('weather', '昆明'));
  // 缓存用例自己也会往 Redis 写一份（同 key 归一化结果），不清掉第二次跑测试就会直接命缓存、loaderCalls=0
  await cacheDel(toolCacheKey('demo-weather', '昆明'));
  delete process.env.AMAP_API_KEY;
  process.env.TOOL_MODE = 'mock';
  // 工具调用日志默认关闭，避免单测去连真实 MySQL（logToolCall 内部会静默跳过）
  process.env.TOOL_CALL_LOG_DISABLED = '1';
});

test('fetchJson：上游不响应时按超时返回 TOOL_TIMEOUT，并重试 3 次', async () => {
  const never = () => new Promise(() => {}) as any;
  const result = await fetchJson('https://restapi.amap.com/slow', {
    fetchImpl: never,
    timeoutMs: 30,
    retries: TOOL_MAX_RETRIES,
    retryDelayMs: 1
  });
  assert.equal(result.data, null);
  assert.equal(result.error?.code, 'TOOL_TIMEOUT');
  assert.equal(result.attempts, TOOL_MAX_RETRIES + 1, '首发 1 次 + 重试 3 次');
  assert.ok(result.latencyMs >= 30);
});

test('高德工具拒绝非白名单主机，且禁止跟随跳转', async () => {
  let requests = 0;
  const fetchImpl: typeof fetch = async (_input, options) => {
    requests++;
    assert.equal(options?.redirect, 'error');
    return new Response('{}', { status: 200 });
  };
  const blocked = await fetchJson('https://example.invalid/place', { fetchImpl });
  assert.equal(blocked.attempts, 0);
  assert.equal(requests, 0);
  await fetchJson('https://restapi.amap.com/v3/place/text', { fetchImpl });
  assert.equal(requests, 1);
});

test('fetchJson：5xx 由重试救回，成功时返回数据与真实尝试次数', async () => {
  let calls = 0;
  const flaky = async () => {
    calls += 1;
    if (calls < 3) return { ok: false, status: 503, json: async () => ({}) } as any;
    return okJson({ hello: 'world' }) as any;
  };
  const result = await fetchJson('https://restapi.amap.com/flaky', {
    fetchImpl: flaky, timeoutMs: 100, retries: 3, retryDelayMs: 1
  });
  assert.equal(result.error, null);
  assert.deepEqual(result.data, { hello: 'world' });
  assert.equal(result.attempts, 3);
});

test('fetchJson：4xx 不重试，429 归类为额度错误', async () => {
  const notFound = await fetchJson('https://restapi.amap.com/404', {
    fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) }) as any,
    timeoutMs: 100, retries: 3, retryDelayMs: 1
  });
  assert.equal(notFound.attempts, 1, '参数/权限类 4xx 重试也不会变好');
  assert.equal(notFound.error?.code, 'TOOL_UNAVAILABLE');
  assert.equal(notFound.error?.status, 404);

  const throttled = await fetchJson('https://restapi.amap.com/429', {
    fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({}) }) as any,
    timeoutMs: 100, retries: 3, retryDelayMs: 1
  });
  assert.equal(throttled.error?.code, 'TOOL_QUOTA_EXCEEDED');
  assert.equal(throttled.attempts, 4, '限流应退避重试');
});

test('withToolCache：5 分钟内命中缓存，并发只打一次外部 API', async () => {
  let loaderCalls = 0;
  // 用独立命名空间，避免和 weather 工具真实缓存 key 撞车（Redis 在跑时尤其重要）
  const key = toolCacheKey('demo-weather', '  昆明 ');
  const loader = async () => {
    loaderCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { city: '昆明' };
  };

  const [first, second] = await Promise.all([
    withToolCache(key, loader),
    withToolCache(key, loader)
  ]);
  assert.deepEqual(first, { city: '昆明' });
  assert.deepEqual(second, { city: '昆明' });
  assert.equal(loaderCalls, 1, 'single-flight：并发请求合并成一次');

  const third = await withToolCache(toolCacheKey('demo-weather', '昆明'), loader);
  assert.deepEqual(third, { city: '昆明' });
  assert.equal(loaderCalls, 1, 'key 归一化后空白差异也能命中同一份缓存');
});

test('无 AMAP_API_KEY：五个工具全部降级模板且都标记 isEstimated', async () => {
  const weather = await queryWeather('昆明');
  assert.equal(weather.provider, 'mock');
  assert.equal(weather.isEstimated, true);
  assert.equal(weather.city, '昆明');

  const attractions = await searchAttractions('昆明', ['石林']);
  assert.equal(attractions.length >= 1, true);
  assert.equal(attractions.every((item) => item.isEstimated), true);
  assert.equal(attractions[0].provider, 'mock');

  const transport = await compareTransportation('成都', '昆明');
  assert.equal(transport.isEstimated, true);
  assert.equal(transport.provider, 'mock');

  const hotels = await recommendHotels('昆明', 400, '近景点');
  assert.equal(hotels.every((item) => item.isEstimated), true);

  const foods = await findLocalFoods('昆明', ['不吃辣']);
  assert.equal(foods.every((item) => item.isEstimated), true);
  assert.equal(foods[0].flavorTags.includes('不辣'), true, '饮食禁忌必须体现在推荐里');

  // 兜底模板本身也必须结构完整（planner 直接取值，不能有空字段）
  assert.equal(fallbackWeather('昆明').temperatureRange.includes('℃'), true);
  assert.equal(fallbackAttractions('昆明')[0].bookingNotice.length > 0, true);
  assert.equal(fallbackTransport('成都', '昆明').durationString.length > 0, true);
  assert.equal(fallbackHotels('昆明', 400)[0].perks.length > 0, true);
  assert.equal(fallbackFoods('昆明', [])[0].restaurantName.length > 0, true);
});

test('有 AMAP_API_KEY：天气取到真实数据时 isEstimated=false（降级标记不会被滥用）', async () => {
  process.env.AMAP_API_KEY = 'test-key';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    if (String(url).includes('/geocode/geo')) {
      return okJson({ status: '1', geocodes: [{ adcode: '530100', city: '昆明市' }] }) as any;
    }
    return okJson({
      status: '1',
      forecasts: [{ city: '昆明市', casts: [{ dayweather: '晴', nightweather: '多云', daytemp: '22', nighttemp: '12' }] }]
    }) as any;
  }) as any;

  try {
    const weather = await queryWeather('昆明');
    assert.equal(weather.provider, 'amap');
    assert.equal(weather.isEstimated, false);
    assert.equal(weather.weatherCondition, '晴转多云');
    assert.equal(weather.temperatureRange, '12℃ ~ 22℃');
    assert.match(weather.clothingAdvice, /温差/);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.AMAP_API_KEY;
  }
});
