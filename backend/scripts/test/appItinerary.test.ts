import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appItinerary, replanAppItinerary } from '../../src/api/appItinerary.js';

test('重新规划只接受完整的新每日安排，失败时保留原行程', async t => {
  process.env.DEEPSEEK_API_KEY='test-replan-fixture';
  process.env.AI_DISABLED='0';
  const original=appItinerary.parse({
    planId:'draft_test',title:'成都两日游',subTagText:'慢节奏',routeText:'成都',durationSummary:'2天1晚',
    budgetSummaryRmb:800,judgeOptimalityScore:'',judgeCertification:{statusTitle:'',detailMessage:'',verifiedBadgeText:''},
    days:[1,2].map(dayIndex=>({
      dayIndex,dayLabel:`第${dayIndex}天`,cityTheme:'成都',weatherText:'',temperatureText:'',weatherIcon:'',
      items:[{timeString:'09:00',category:'attraction',title:'人民公园',description:'游览'}]
    }))
  });
  const before=JSON.stringify(original);
  const fetchOriginal=globalThis.fetch;
  let modelOutput:unknown;
  globalThis.fetch=async (_url,options)=>{
    const body=JSON.parse(String(options?.body));
    assert.equal(body.response_format.type,'json_object');
    return new Response(JSON.stringify({
      choices:[{message:{content:JSON.stringify(modelOutput)},finish_reason:'stop'}]
    }),{status:200,headers:{'Content-Type':'application/json'}});
  };
  t.after(()=>{globalThis.fetch=fetchOriginal;});
  await t.test('返回的完整每日活动替换原安排，保留目的地与预算',async()=>{
    modelOutput={days:original.days.map(d=>({dayIndex:d.dayIndex,items:[{
      timeString:'10:00',category:'attraction',title:'四川博物院',description:'参观后留出休息时间'
    }]}))};
    const changed=await replanAppItinerary(original,new AbortController().signal);
    assert.equal(changed.days[1].items[0].title,'四川博物院');
    assert.equal(changed.budgetSummaryRmb,800);
    assert.equal(changed.replanned,true);
    assert.equal(JSON.stringify(original),before);
  });
  await t.test('缺少一天与原样返回都拒绝',async()=>{
    modelOutput={days:original.days.slice(0,1)};
    await assert.rejects(replanAppItinerary(original,new AbortController().signal),/不完整/);
    modelOutput={days:original.days};
    await assert.rejects(replanAppItinerary(original,new AbortController().signal),/没有调整/);
    assert.equal(JSON.stringify(original),before);
  });
});
