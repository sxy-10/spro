/**
 * S1 / 组员1 · 行程导出格式化（微信长文 / 打印版）
 *
 * 历史实现散在 archive_routes/itineraryRouter.ts 的 handler 里，前端另有一份
 * 完全不同的 App.tsx 字符串拼接 —— 同一份行程两种排版、两处维护。
 * 这里抽成唯一实现：
 *   - 归档路由 POST /api/itinerary/export（demo 兼容）继续用；
 *   - 正式接口 POST /v1/itineraries/:id/export 也用；
 *   - 落库 export_record 的 content 与返回给前端的文本完全一致，可复现、可对账。
 */
import type { TravelPlanItinerary } from '../models/types.js';

export type ExportFormat = 'WECHAT_LONG_TEXT' | 'PRINT';

const safe = (value: unknown, fallback = ''): string =>
  value === null || value === undefined || value === '' ? fallback : String(value);

const money = (value: unknown): string => {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric.toFixed(2) : '0.00';
};

const activitiesOf = (day: any, key: string): any[] =>
  Array.isArray(day?.[key]) ? day[key] : [];

const namesOf = (list: any[]): string => list.map((item) => safe(item?.attractionName, '景点')).join('、');

const mealOf = (day: any, type: 'lunch' | 'dinner') =>
  (Array.isArray(day?.meals) ? day.meals : []).find((meal: any) => meal?.mealType === type);

/** 微信长文：带 emoji 与 Markdown 粗体，适合直接粘贴进微信/文档 */
export function buildWechatLongText(itinerary: TravelPlanItinerary): string {
  const notices: any = itinerary?.essentialKitAndNotices ?? {};
  const budget: any = itinerary?.budgetBreakdown ?? {};
  let text = `# 🧳 【${safe(itinerary?.planTitle, '旅行方案')}】\n\n`;
  text += `> ${safe(itinerary?.summaryDescription, '')}\n\n`;
  text += `💰 **预算总估**: ¥${money(itinerary?.estimatedTotalBudgetRmb)} | 交通¥${money(budget.transportationRmb)} | 住宿¥${money(budget.accommodationRmb)} | 餐饮¥${money(budget.mealsRmb)}\n\n`;
  text += `🌤️ **天气与着装**: ${safe(notices.weatherOverview, '晴好')}。${safe(notices.clothingSuggestions, '穿舒适鞋')}\n\n`;
  text += `--- \n\n`;

  (Array.isArray(itinerary?.days) ? itinerary.days : []).forEach((day: any) => {
    text += `### 📅 ${safe(day?.dateString, `第${day?.dayIndex}天`)} (${safe(day?.cityName)})\n`;
    text += `* **上午**: ${namesOf(activitiesOf(day, 'morningActivities'))}\n`;
    const lunch = mealOf(day, 'lunch');
    text += `* **午餐**: ${safe(lunch?.restaurantName, '特色餐厅')} (人均¥${money(lunch?.averageCostRmb ?? 60)})\n`;
    text += `* **下午**: ${namesOf(activitiesOf(day, 'afternoonActivities'))}\n`;
    const dinner = mealOf(day, 'dinner');
    text += `* **晚餐**: ${safe(dinner?.restaurantName, '特色夜宵')}\n`;
    text += `* **晚上**: ${namesOf(activitiesOf(day, 'eveningActivities'))}\n`;
    if (day?.accommodation) {
      text += `* **住宿推荐**: 🏨 ${safe(day.accommodation.hotelName)} (${safe(day.accommodation.locationSummary)}，约¥${money(day.accommodation.estimatedPricePerNightRmb)}/晚)\n`;
    }
    text += `* **贴士**: ${(Array.isArray(day?.dailyTips) ? day.dailyTips : []).join('；')}\n\n`;
  });

  text += `### ⚠️ 旅行避坑与安全指南\n`;
  (Array.isArray(notices.avoidTrapTips) ? notices.avoidTrapTips : []).forEach((tip: string, index: number) => {
    text += `${index + 1}. ${tip}\n`;
  });
  text += `\n🚑 紧急联络：报警 ${safe(notices.emergencyContacts?.policeNumber, '110')} | 旅游维权 ${safe(notices.emergencyContacts?.touristAssistanceHotline, '12345')}\n`;
  return text;
}

/** 打印版：去掉 Markdown 符号，按 A4 阅读习惯分行，交给浏览器 window.print 或打印店直接用 */
export function buildPrintableText(itinerary: TravelPlanItinerary): string {
  const notices: any = itinerary?.essentialKitAndNotices ?? {};
  const budget: any = itinerary?.budgetBreakdown ?? {};
  const lines: string[] = [];
  lines.push(`旅行计划书 · ${safe(itinerary?.planTitle, '旅行方案')}`);
  lines.push('='.repeat(48));
  lines.push(safe(itinerary?.summaryDescription, ''));
  lines.push('');
  lines.push(`预算合计：约 ${money(itinerary?.estimatedTotalBudgetRmb)} 元`);
  lines.push(`  交通 ${money(budget.transportationRmb)} / 住宿 ${money(budget.accommodationRmb)} / 餐饮 ${money(budget.mealsRmb)} / 门票 ${money(budget.admissionTicketsRmb)}`);
  lines.push(`天气着装：${safe(notices.weatherOverview, '晴好')}，${safe(notices.clothingSuggestions, '穿舒适鞋')}`);
  lines.push('');

  (Array.isArray(itinerary?.days) ? itinerary.days : []).forEach((day: any) => {
    lines.push('-'.repeat(48));
    lines.push(`第 ${safe(day?.dayIndex)} 天 · ${safe(day?.cityName)} · ${safe(day?.themeTitle)}`);
    lines.push(`  上午：${namesOf(activitiesOf(day, 'morningActivities'))}`);
    const lunch = mealOf(day, 'lunch');
    lines.push(`  午餐：${safe(lunch?.restaurantName, '特色餐厅')}（人均 ${money(lunch?.averageCostRmb ?? 60)} 元）`);
    lines.push(`  下午：${namesOf(activitiesOf(day, 'afternoonActivities'))}`);
    const dinner = mealOf(day, 'dinner');
    lines.push(`  晚餐：${safe(dinner?.restaurantName, '特色夜宵')}`);
    lines.push(`  晚上：${namesOf(activitiesOf(day, 'eveningActivities'))}`);
    if (day?.accommodation) {
      lines.push(`  住宿：${safe(day.accommodation.hotelName)}（${safe(day.accommodation.locationSummary)}，约 ${money(day.accommodation.estimatedPricePerNightRmb)} 元/晚）`);
    }
    lines.push(`  贴士：${(Array.isArray(day?.dailyTips) ? day.dailyTips : []).join('；')}`);
    lines.push('');
  });

  lines.push('-'.repeat(48));
  lines.push('旅行避坑与安全指南');
  (Array.isArray(notices.avoidTrapTips) ? notices.avoidTrapTips : []).forEach((tip: string, index: number) => {
    lines.push(`  ${index + 1}. ${tip}`);
  });
  lines.push('');
  lines.push(`紧急联络：报警 ${safe(notices.emergencyContacts?.policeNumber, '110')} | 旅游维权 ${safe(notices.emergencyContacts?.touristAssistanceHotline, '12345')}`);
  return lines.join('\n');
}

/** 统一入口：按格式产出落库与返回给前端的同一份文本 */
export function buildExportContent(itinerary: TravelPlanItinerary, format: ExportFormat): string {
  return format === 'PRINT' ? buildPrintableText(itinerary) : buildWechatLongText(itinerary);
}
