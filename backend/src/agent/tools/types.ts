/**
 * S1 / 组员1 · 智能体工具层公共类型
 *
 * 五类工具的返回结构原样保留（前端与模板引擎都按这些字段取值），
 * 新增三个"证据字段"，让"这条数据是真查到的还是兜底算的"可被追踪：
 *   provider   数据来源：amap / mock / estimate
 *   isEstimated 是否估算（true 时前端预算与价格要显示"约"）
 *   fetchedAt  取数时间（缓存命中也是首次取数时间）
 */

export type ToolName = 'WEATHER' | 'ATTRACTION' | 'TRANSPORT' | 'HOTEL' | 'FOOD';
export type ToolProvider = 'amap' | 'amap-distance' | 'mock';
export type ToolCallStatus = 'SUCCESS' | 'TIMEOUT' | 'FAILED' | 'MOCK_FALLBACK';

export interface ToolMeta {
  provider: ToolProvider;
  isEstimated: boolean;
  fetchedAt: string;
}

export interface WeatherToolResult extends ToolMeta {
  city: string;
  weatherCondition: string;
  temperatureRange: string;
  clothingAdvice: string;
}

export interface AttractionToolResult extends ToolMeta {
  attractionName: string;
  city: string;
  ticketPriceRmb: number;
  /** 门票价是否估算：高德不返回票价，按类型给区间参考值 */
  ticketPriceEstimated: boolean;
  suggestedHours: number;
  openingHours: string;
  bookingNotice: string;
  highlightDescription: string;
  address?: string;
}

export interface TransportToolResult extends ToolMeta {
  origin: string;
  destination: string;
  optimalOption: string;
  priceRangeRmb: string;
  durationString: string;
  recommendationNotes: string;
  /** 直线里程（公里），用于前端展示"约 xxx km" */
  distanceKm?: number;
}

export interface HotelToolResult extends ToolMeta {
  city: string;
  areaName: string;
  recommendedHotel: string;
  averagePriceRmb: number;
  starRating: string;
  perks: string[];
  address?: string;
}

export interface FoodToolResult extends ToolMeta {
  city: string;
  dishName: string;
  restaurantName: string;
  averageCostRmb: number;
  flavorTags: string[];
  address?: string;
}
