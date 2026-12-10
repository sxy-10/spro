import type { DayActivityItem, DetailedItinerary } from '../types';

export type PlanSummary = {plan_id:string; title:string; days_count:number; nights_count?:number; total_budget_rmb:string|number; start_date?:string|null; end_date?:string|null};
export type LocalPlan = {plan:DetailedItinerary};
const guestKey = 'travel_saved_guest_itineraries_v1';

export function readLocalPlans(): LocalPlan[] {
  try {
    const list:unknown=JSON.parse(localStorage.getItem(guestKey) ?? '[]');
    return Array.isArray(list) ? list.filter(entry=>typeof entry?.plan?.planId==='string' && Array.isArray(entry.plan.days)) : [];
  } catch { return []; }
}

export function saveLocalPlan(plan:DetailedItinerary) {
  const list=[{plan},...readLocalPlans().filter(entry=>entry.plan.planId!==plan.planId)];
  localStorage.setItem(guestKey,JSON.stringify(list));
  return list;
}

export const isExamplePlan=(plan:DetailedItinerary)=>plan.isExample ?? ['plan_yunnan_001','plan_cologne_001'].includes(plan.planId);

export function planDuration(days: number, nights?: number): string {
  const overnightCount = nights !== undefined && Number.isInteger(nights) && nights >= 0 ? nights : Math.max(0, days - 1);
  return overnightCount ? `${days}天${overnightCount}晚` : `${days}天`;
}

export function uniquePlanCards<T>(entries: T[], displayKey: (entry: T) => unknown[]): T[] {
  const seen = new Set<string>();
  return entries.filter(entry => {
    const key = JSON.stringify(displayKey(entry));
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function camel(value:unknown): any {
  if (Array.isArray(value)) return value.map(camel);
  if (value && typeof value==='object') return Object.fromEntries(Object.entries(value)
    .map(([key,entry])=>[key.replace(/_([a-z])/g,(_,char)=>char.toUpperCase()),camel(entry)]));
  return value;
}

export function displayPlan(payload:unknown): DetailedItinerary {
  const detail=camel(payload);
  if (detail?.appItinerary) return normalizeAppPlan({...detail.appItinerary,planId:detail.planId || detail.appItinerary.planId});
  if (detail?.title && Array.isArray(detail.days) && detail.days.every((day:any)=>Array.isArray(day.items))) return normalizeAppPlan(detail);
  if (!Array.isArray(detail?.days) || detail.days.length===0) throw Error('这份行程还没有每日安排。');
  const preference=detail.userPreference;
  const cities=preference?.destinationCities ?? [...new Set(detail.days.map((d:any)=>d.cityName).filter(Boolean))];
  return {
    planId:detail.planId ?? detail.itineraryId,title:detail.planTitle ?? '旅行方案',
    subTagText:detail.summaryDescription ?? '',routeText:[preference?.departureCity,cities.join(' · ')].filter(Boolean).join(' → '),
    durationSummary:planDuration(detail.days.length,preference?.nightsCount),
    budgetSummaryRmb:Number(detail.estimatedTotalBudgetRmb) || 0,isEstimated:detail.isEstimated!==false,
    judgeOptimalityScore:'',judgeCertification:{statusTitle:'',detailMessage:'',verifiedBadgeText:''},
    days:detail.days.map((day:any,index:number)=>{
      const sightseeing=(activities:any[],timeString:string):DayActivityItem[]=>(activities ?? []).map(activity=>({
        timeString,category:'attraction',title:activity.attractionName || '游览地点',description:activity.recommendedReason || activity.bookingNotice
      }));
      return {
        dayIndex:index+1,dayLabel:`第 ${index+1} 天 · ${day.cityName || '目的地'}`,cityTheme:day.themeTitle || '',
        weatherText:'',temperatureText:'',weatherIcon:'',
        items:[
          ...(day.transfers ?? []).map((t:any)=>({timeString:'交通',category:'transport',title:`${t.origin} → ${t.destination}`,description:t.transferTips})),
          ...sightseeing(day.morningActivities,'上午'),
          ...(day.meals ?? []).filter((m:any)=>m.mealType==='lunch').map((m:any)=>({timeString:'午餐',category:'meal',title:m.restaurantName,description:m.reason})),
          ...sightseeing(day.afternoonActivities,'下午'),
          ...(day.meals ?? []).filter((m:any)=>m.mealType!=='lunch').map((m:any)=>({timeString:'晚餐',category:'meal',title:m.restaurantName,description:m.reason})),
          ...sightseeing(day.eveningActivities,'晚上'),
          ...(day.accommodation?.hotelName ? [{timeString:'住宿',category:'hotel',title:day.accommodation.hotelName,description:day.accommodation.locationSummary}] : [])
        ]
      };
    })
  };
}

function normalizeAppPlan(plan:DetailedItinerary): DetailedItinerary {
  if (!Array.isArray(plan.days) || plan.days.length===0) throw Error('没有可显示的每日安排。');
  const nights = plan.durationSummary?.match(/(\d+)\s*晚/)?.[1];
  return {...plan,isExample:isExamplePlan(plan),durationSummary:planDuration(plan.days.length,nights === undefined ? undefined : Number(nights)),budgetSummaryRmb:Number(plan.budgetSummaryRmb),days:plan.days.map((day,index)=>({...day,dayIndex:index+1,items:day.items.map(item=>({
    ...item,category:item.category || 'attraction'
  }))}))};
}

export function localPlanText(plan:DetailedItinerary):string {
  return [`# ${plan.title}`,plan.routeText,`${plan.durationSummary} · 预估预算 ¥${plan.budgetSummaryRmb}`,'',
    ...plan.days.flatMap(day=>[`## ${day.dayLabel}`,...day.items.map(item=>
      `- ${item.timeString || '安排'} ${item.title}${item.description ? `：${item.description}` : ''}`),''])
  ].join('\n');
}
