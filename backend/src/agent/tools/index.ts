/**
 * S1 / 组员1 · 智能体工具集（对外唯一入口）
 *
 * 五个工具各自独立成模块（weather / attraction / transport / hotel / food），
 * 公共能力收敛在 http.ts（超时、重试、缓存、错误码、调用日志）。
 *
 * AgentToolSet 保留原有方法签名（planner 与 aiAgentRouter 无需改调用点），
 * 额外提供「本轮是否有估算数据」的汇总，供 POST /plans 写 is_estimated。
 */
import { queryWeather } from './weather.js';
import { searchAttractions } from './attraction.js';
import { compareTransportation } from './transport.js';
import { recommendHotels } from './hotel.js';
import { findLocalFoods } from './food.js';
import type {
  AttractionToolResult,
  FoodToolResult,
  HotelToolResult,
  ToolName,
  TransportToolResult,
  WeatherToolResult
} from './types.js';

export class AgentToolSet {
  /** 本轮（一次行程生成）里哪些工具用了估算/兜底数据 */
  private estimated: ToolName[] = [];
  /** 本轮工具真实调用次数（观测用） */
  private calls = 0;

  /** 每次生成行程前重置，避免上一单的降级状态污染下一单的 is_estimated */
  beginRun(): void {
    this.estimated = [];
    this.calls = 0;
  }

  private track(tool: ToolName, isEstimated: boolean): void {
    this.calls += 1;
    if (isEstimated && !this.estimated.includes(tool)) this.estimated.push(tool);
  }

  /** 本轮是否含估算数据（true → 行程 is_estimated=1，前端显示"约"） */
  anyEstimated(): boolean {
    return this.estimated.length > 0;
  }

  estimatedTools(): ToolName[] {
    return [...this.estimated];
  }

  callCount(): number {
    return this.calls;
  }

  /** 1. 天气工具：高德天气，失败兜底 */
  async queryWeather(cityName: string): Promise<WeatherToolResult> {
    const result = await queryWeather(cityName);
    this.track('WEATHER', result.isEstimated);
    return result;
  }

  /** 2. 景点工具：高德地点搜索，失败兜底 */
  async searchAttractions(cityName: string, keywords: string[] = []): Promise<AttractionToolResult[]> {
    const result = await searchAttractions(cityName, keywords);
    this.track('ATTRACTION', result.some((item) => item.isEstimated));
    return result;
  }

  /** 3. 交通比价工具：坐标 + 里程模型，失败兜底 */
  async compareTransportation(origin: string, destination: string): Promise<TransportToolResult> {
    const result = await compareTransportation(origin, destination);
    this.track('TRANSPORT', result.isEstimated);
    return result;
  }

  /** 4. 住宿推荐工具：高德地点搜索 + 档位估价，失败兜底 */
  async recommendHotels(
    cityName: string,
    targetBudget: number,
    preferences = ''
  ): Promise<HotelToolResult[]> {
    const result = await recommendHotels(cityName, targetBudget, preferences);
    this.track('HOTEL', result.some((item) => item.isEstimated));
    return result;
  }

  /** 5. 美食探索工具：高德地点搜索 + 人均估价，失败兜底 */
  async findLocalFoods(cityName: string, dietaryRestrictions: string[] = []): Promise<FoodToolResult[]> {
    const result = await findLocalFoods(cityName, dietaryRestrictions);
    this.track('FOOD', result.some((item) => item.isEstimated));
    return result;
  }
}

export { queryWeather, searchAttractions, compareTransportation, recommendHotels, findLocalFoods };
export {
  clearToolCache,
  fetchJson,
  ToolError,
  toolCacheKey,
  withToolCache,
  TOOL_HTTP_TIMEOUT_MS,
  TOOL_MAX_RETRIES,
  TOOL_CACHE_TTL_SECONDS,
  TOOL_TOTAL_BUDGET_MS
} from './http.js';
export type { ToolErrorCode, JsonRequestResult, JsonRequestOptions } from './http.js';
export type {
  AttractionToolResult,
  FoodToolResult,
  HotelToolResult,
  ToolMeta,
  ToolName,
  ToolProvider,
  TransportToolResult,
  WeatherToolResult
} from './types.js';
