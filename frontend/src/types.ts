export type ActiveTabKey = 'plan' | 'itinerary' | 'agent' | 'consult' | 'explore' | 'profile' | 'orders' | 'admin' | 'booking' | 'notifications';

export interface DayActivityItem {
  timeString?: string;
  category: 'transport' | 'meal' | 'attraction' | 'hotel' | 'notice';
  title: string;
  subTitle?: string;
  badgeText?: string;
  description?: string;
  metricsText?: string;
  highlightReason?: string;
}

export interface DayScheduleItem {
  dayIndex: number;
  dayLabel: string;
  cityTheme: string;
  weatherText: string;
  temperatureText: string;
  weatherIcon: string;
  items: DayActivityItem[];
}

export interface DetailedItinerary {
  planId: string;
  title: string;
  subTagText: string;
  routeText: string;
  durationSummary: string;
  budgetSummaryRmb: number;
  /** S1：预算/票价是否含估算（工具层降级时为 true，前端显示"约"） */
  isEstimated?: boolean;
  originRequest?: string;
  replanned?: boolean;
  isExample?: boolean;
  judgeOptimalityScore: string;
  judgeCertification: {
    statusTitle: string;
    detailMessage: string;
    verifiedBadgeText: string;
  };
  days: DayScheduleItem[];
}

export interface ChatMessageItem {
  id: string;
  sender: 'user' | 'agent';
  content: string;
  attachmentNames?: string[];
  itinerary?: DetailedItinerary;
  createdAt: string;
}

export interface ExploreMapPin {
  id: string;
  amapId?: string;
  title: string;
  cityName: string;
  longitude?: number;
  latitude?: number;
  description?: string;
  region?: string;
}

export interface ExploreCollectionItem {
  id: string;
  title: string;
  detailMeta: string;
  description?: string;
  schedule?: string[];
  entries?: { id: string; type: 'PRODUCT' | 'POI'; title: string; city?: string | null }[];
}

export interface AdminPersonaRule {
  id: string;
  title: string;
  description: string;
  statusText: string;
}

export interface AdminProductRoute {
  id: string;
  title: string;
  description: string;
  statusText: string;
}

export interface AdminMetricsData {
  todayPlanCount: number;
  conversionRatePercent: number;
  conversionRateDiffPercent: number;
  personas: AdminPersonaRule[];
  routes: AdminProductRoute[];
}

export interface ProfileFavoriteItem {
  id: string;
  title: string;
  category: '路线' | '景点' | '美食';
  description: string;
  badgeText: string;
  planPrompt: string;
}

export interface ProfileSubscriptionItem {
  id: string;
  title: string;
  description: string;
  frequency: string;
  enabled: boolean;
  checkPrompt: string;
}

export interface ProfileFootprintItem {
  id: string;
  cityName: string;
  provinceName: string;
  yearString: string;
  description: string;
}
