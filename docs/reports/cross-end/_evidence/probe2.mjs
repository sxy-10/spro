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
const agy=await login('13800000002');
const tou=await login('13800000003');
const H=t=>({authorization:'Bearer '+t});
final:
{
  // 评价审核：order_review 是否已有审核列 + C 端最近订单
  const rev = await j('GET','/v1/orders/9102/review',null,H(tou.token));
  log('review 9102', rev.status, JSON.stringify(rev.body).slice(0,120));
  const reviewPost = await j('POST','/v1/orders/999999/review',{rating:5,content:'x'},H(tou.token));
  log('review post 999999 (无权限码/非法单)', reviewPost.status, reviewPost.body.message, reviewPost.body.code);
  // 搜索 status + 热词
  for (const p of ['/v1/search/status','/v1/search/hot','/v1/search/hot-words']) {
    const r=await j('GET',p,null,H(agy.token));
    log(p, r.status, r.body.code, r.body.message ?? (r.body.data?.available ?? JSON.stringify(r.body.data)?.slice(0,80)));
  }
  // AI chat 与 plan
  const chat=await j('POST','/v1/ai/chat',{message:'帮我规划大理3天行程',session_id:null},H(tou.token));
  log('POST /v1/ai/chat', chat.status, chat.body.code, chat.body.message, JSON.stringify(chat.body.data)?.slice(0,120));
  // platform audits
  const audits=await j('GET','/v1/platform/audits',null,H((await login('13800000001')).token));
  log('GET /v1/platform/audits super', audits.status, audits.body.code, JSON.stringify(audits.body.data)?.slice(0,160));
}
fs.writeFileSync('probe2-out.txt', out.join('\n'));
