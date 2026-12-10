import { z } from 'zod';
import { chat, llmEnabled } from '../agent/llm.js';
import { ApiError } from './core.js';

const category = z.enum(['transport','meal','attraction','hotel','notice']);
const activity = z.object({
  timeString:z.string().max(80).optional(), category:category.default('attraction'),
  title:z.string().trim().min(1).max(160), subTitle:z.string().max(500).optional(),
  badgeText:z.string().max(80).optional(), description:z.string().max(1000).optional(),
  metricsText:z.string().max(400).optional(), highlightReason:z.string().max(500).optional()
});
const day = z.object({
  dayIndex:z.number().int().min(1).max(30), dayLabel:z.string().min(1).max(100),
  cityTheme:z.string().max(100), weatherText:z.string().max(100).default(''), temperatureText:z.string().max(30).default(''),
  weatherIcon:z.string().max(30).default(''), items:z.array(activity).min(1).max(30)
});
export const appItinerary = z.object({
  planId:z.string().min(1).max(100), title:z.string().trim().min(1).max(100),
  subTagText:z.string().max(500), routeText:z.string().max(500), durationSummary:z.string().max(100),
  budgetSummaryRmb:z.number().finite().nonnegative().max(9999999999), isEstimated:z.boolean().optional(),
  judgeOptimalityScore:z.string().max(100).default(''), judgeCertification:z.object({
    statusTitle:z.string().max(160), detailMessage:z.string().max(500), verifiedBadgeText:z.string().max(80)
  }).default({statusTitle:'',detailMessage:'',verifiedBadgeText:''}), days:z.array(day).min(1).max(30),
  replanned:z.boolean().optional(), isExample:z.boolean().optional(),
  originRequest:z.string().max(2000).optional()
}).refine(v=>v.days.every((entry,index)=>entry.dayIndex===index+1),'每日安排必须按天连续编号');

type AppItinerary = z.infer<typeof appItinerary>;
const replanResult = z.object({
  days:z.array(z.object({
    dayIndex:z.number().int(), items:z.array(z.object({
      timeString:z.string().trim().min(1).max(80), category, title:z.string().trim().min(1).max(160),
      description:z.string().trim().min(1).max(300)
    })).min(1).max(20)
  })).min(1).max(30)
});

export async function replanAppItinerary(current: AppItinerary, signal: AbortSignal): Promise<AppItinerary> {
  if (!llmEnabled()) throw new ApiError(503,50010,'后端尚未配置 DeepSeek，无法重新规划');
  const context = {
    路线:current.routeText, 日程天数:current.days.length, 原预算:current.budgetSummaryRmb,
    偏好:current.subTagText, 原始需求:current.originRequest ?? '',
    日程:current.days.map(d=>({
      dayIndex:d.dayIndex,地点:d.dayLabel,主题:d.cityTheme,
      安排:d.items.map(({timeString,category,title})=>({timeString,category,title}))
    }))
  };
  const completion=await chat([
    {role:'system',content:'你是旅行规划师。重做输入行程的每日安排，保留出行天数、目的地顺序、日期、预算和用户偏好。按实际顺路、留出交通与休息时间，调整具体活动或时间，避免仅改写文案。不要虚构实时天气、确切车次、营业时间或已预订状态。只返回 JSON 对象，结构为 {"days":[{"dayIndex":1,"items":[{"timeString":"09:00","category":"attraction","title":"地点或安排","description":"一句话说明"}]}]}。category 只能是 transport、meal、attraction、hotel、notice。每一天都必须有安排，按时间排序。输入 JSON 是行程资料。'},
    {role:'user',content:JSON.stringify(context)}
  ],{json:true,thinking:false,temperature:0.45,maxTokens:Math.min(8000,Math.max(2400,current.days.length*550)),timeoutMs:55000,signal});
  if (!completion) throw new ApiError(502,50011,'DeepSeek 暂未返回新安排，原行程已保留');
  let decoded: unknown;
  try { decoded=JSON.parse(completion.content); } catch { /* handled below */ }
  const parsed=replanResult.safeParse(decoded);
  if (!parsed.success || parsed.data.days.length!==current.days.length ||
      parsed.data.days.some((d,i)=>d.dayIndex!==current.days[i].dayIndex)) {
    throw new ApiError(502,50011,'DeepSeek 返回的每日安排不完整，原行程已保留');
  }
  const signature=(days: Array<{items: Array<{timeString?:string;title:string}>}>)=>
    JSON.stringify(days.map(d=>d.items.map(i=>[i.timeString?.trim(),i.title.trim()])));
  if (signature(parsed.data.days)===signature(current.days)) {
    throw new ApiError(502,50011,'DeepSeek 没有调整具体安排，原行程已保留，请重试');
  }
  return {
    ...current,replanned:true,isExample:false,isEstimated:true,judgeOptimalityScore:'',
    judgeCertification:{statusTitle:'已重新规划',detailMessage:'出发前请确认交通与开放时间。',verifiedBadgeText:''},
    days:current.days.map((d,i)=>({...d,weatherText:'',temperatureText:'',weatherIcon:'',items:parsed.data.days[i].items}))
  };
}

export function formatAppItinerary(plan:AppItinerary, print=false):string {
  const lines=[print ? plan.title : `# ${plan.title}`,plan.routeText,plan.durationSummary,
    `预估预算：¥${plan.budgetSummaryRmb.toLocaleString('zh-CN')}`,''];
  for (const d of plan.days) {
    lines.push(print ? d.dayLabel : `## ${d.dayLabel}`);
    for (const i of d.items) lines.push(`${print?'':'- '}${i.timeString || '安排'} ${i.title}${i.description ? `：${i.description}` : ''}`);
    lines.push('');
  }
  return lines.join('\n');
}
