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
// P 端全部订单列表（不带参数）
const po=await j('GET','/v1/platform/orders?page=1&size=5',null,H(sup.token));
log('platform/orders', po.status, 'total', po.body.data?.total, 'first', JSON.stringify(po.body.data?.list?.[0]));
// 找一个 SECKILL 订单
const all=await j('GET','/v1/platform/orders?page=1&size=100',null,H(sup.token));
const sk=(all.body.data?.list||[]).filter(o=>o.order_source==='SECKILL');
log('platform/orders SECKILL count', sk.length, JSON.stringify(sk.slice(0,2)));
// 关键字查
if(sk[0]) { const k=await j('GET','/v1/platform/orders?keyword='+encodeURIComponent(sk[0].order_no),null,H(sup.token)); log('platform/orders keyword', sk[0].order_no, k.status, k.body.data?.total, JSON.stringify(k.body.data?.list?.[0])); }
// 通知：找一条未读的（S4 提到 user 13= tourist03）
const un=await j('GET','/v1/notifications/unread-count',null,H(tou.token));
log('unread', JSON.stringify(un.body.data));
const nl=await j('GET','/v1/notifications?page=1&size=3',null,H(tou.token));
log('notifications', nl.status, JSON.stringify(nl.body.data?.list?.slice(0,2)));
// 审计：最近 5 条（platform/system-meta）
const meta=await j('GET','/v1/platform/system-meta',null,H(sup.token));
log('system-meta audit_logs', meta.status, meta.body.data?.audit_logs?.length);
// B 端秒杀场次：一个 active/enabled 场次
const ss=await j('GET','/v1/admin/seckill/sessions',null,H(agy.token));
const s0=(ss.body.data?.list||[])[0];
log('admin/seckill/sessions first', JSON.stringify({route_id:s0?.route_id,travel_date:s0?.travel_date,total_seats:s0?.total_seats,sold_seats:s0?.sold_seats,remaining_seats:s0?.remaining_seats,price:s0?.seckill_price_rmb,status:s0?.status}));
// C 端同一场次（seckill/sessions?route_id=...）
if(s0){ const cs=await j('GET',`/v1/seckill/sessions?route_id=${s0.route_id}`,null,H(tou.token)); log('C seckill/sessions route '+s0.route_id, cs.status, JSON.stringify((cs.body.data?.list||[]).map(x=>({route_id:x.route_id,travel_date:x.travel_date,total_seats:x.total_seats,sold_seats:x.sold_seats,remaining_seats:x.remaining_seats,price:x.seckill_price_rmb,status:x.status}))).slice(0,300)); }
// 平台 AI 服务
const ai=await j('GET','/v1/platform/ai-service',null,H(sup.token));
log('platform/ai-service llm', JSON.stringify(ai.body.data?.llm));
fs.writeFileSync('probe7-out.txt', out.join('\n'));
