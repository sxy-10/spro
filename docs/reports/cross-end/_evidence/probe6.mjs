import fs from 'node:fs';
const NODE='http://127.0.0.1:3001';
async function j(method,path,body,headers={}){const r=await fetch(NODE+path,{method,headers:{'content-type':'application/json',...headers},body:body?JSON.stringify(body):undefined});const t=await r.text();let b;try{b=JSON.parse(t)}catch{b=t};return {status:r.status,body:b}}
async function login(account){
  const cap=await j('GET','/v1/auth/captcha');
  const r=await j('POST','/v1/auth/login/account',{account,password:'Passw0rd!23',captcha_code:cap.body.data.dev_code},{'X-Captcha-Id':cap.body.data.captcha_id,'Idempotency-Key':cap.body.data.captcha_id});
  if(r.status!==200) throw new Error('login '+account+' '+JSON.stringify(r.body));
  return r.body.data;
}
const out=[]; const log=(...a)=>{const s=a.map(x=>typeof x==='string'?x:JSON.stringify(x)).join(' ');out.push(s);console.log(s)};
const sup=await login('13800000001'); const agy=await login('13800000002'); const tou=await login('13800000003');
const H=t=>({authorization:'Bearer '+t});
// 通知：tourist 未读数
log('notifications/unread-count tourist', JSON.stringify(await j('GET','/v1/notifications/unread-count',null,H(tou.token))));
// 审计：sudo 读 platform/system-meta
const meta=await j('GET','/v1/platform/system-meta',null,H(sup.token));
log('platform/system-meta super', meta.status, 'audit_logs', meta.body.data?.audit_logs?.length);
log('audit sample', JSON.stringify(meta.body.data?.audit_logs?.slice(0,3)));
// 通知/审计：B 端能读吗
const metaAgy=await j('GET','/v1/platform/system-meta',null,H(agy.token));
log('platform/system-meta agency', metaAgy.status, metaAgy.body.code, metaAgy.body.message);
// 秒杀场次：B 端与 C/P 同源
const ss=await j('GET','/v1/admin/seckill/sessions',null,H(agy.token));
log('admin/seckill/sessions agency', ss.status, JSON.stringify(ss.body.data)?.slice(0,300));
// P 端订单监督
const po=await j('GET','/v1/platform/orders?order_source=SECKILL',null,H(sup.token));
log('platform/orders?order_source=SECKILL', po.status, 'total', po.body.data?.total, JSON.stringify(po.body.data?.list?.[0])?.slice(0,240));
// P 端财务
const pf=await j('GET','/v1/platform/finance/summary',null,H(sup.token));
log('platform/finance/summary', pf.status, JSON.stringify(pf.body.data)?.slice(0,400));
// AI 服务配置
const ai=await j('GET','/v1/platform/ai-service',null,H(sup.token));
log('platform/ai-service', ai.status, JSON.stringify(ai.body.data?.llm));
// 推荐 home + B 端搜索
const rec=await j('GET','/v1/rec/home');
log('rec/home', rec.status, rec.body.data?.source, rec.body.data?.count, rec.body.data?.items?.slice(0,3).map(i=>i.itemId+':'+i.rank).join(' '));
const st=await j('GET','/v1/search/status',null,H(sup.token));
log('search/status', st.status, JSON.stringify(st.body.data)?.slice(0,200));
fs.writeFileSync('probe6-out.txt', out.join('\n'));
