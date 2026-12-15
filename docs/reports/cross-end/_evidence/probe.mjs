import fs from 'node:fs';
import { createHmac, randomUUID } from 'node:crypto';
const NODE='http://127.0.0.1:3001';
const hash=(s)=>createHmac('sha256','x').update(s).digest('hex').slice(0,16); // placeholder only for fingerprint? no
async function j(method,path,body,headers={}){const r=await fetch(NODE+path,{method,headers:{'content-type':'application/json',...headers},body:body?JSON.stringify(body):undefined});const t=await r.text();let b;try{b=JSON.parse(t)}catch{b=t};return {status:r.status,body:b}}
async function login(account){
  const cap=await j('GET','/v1/auth/captcha');
  const r=await j('POST','/v1/auth/login/account',{account,password:'Passw0rd!23',captcha_code:cap.body.data.dev_code},{'X-Captcha-Id':cap.body.data.captcha_id,'Idempotency-Key':cap.body.data.captcha_id});
  if(r.status!==200) throw new Error('login '+account+' '+JSON.stringify(r.body));
  return r.body.data;
}
const out=[];
const log=(...a)=>{const s=a.map(x=>typeof x==='string'?x:JSON.stringify(x)).join(' ');out.push(s);console.log(s)};
const sup=await login('13800000001');
const agy=await login('13800000002');
const tou=await login('13800000003');
const H=t=>({authorization:'Bearer '+t});
log('tokens', {sup:!!sup.token, agy:!!agy.token, tou:!!tou.token, ids:[sup.user_id,agy.user_id,tou.user_id]});
log('\n== 权限码：三端同一接口不同身份 ==');
for (const [name,t] of [['super',sup],['agency',agy],['tourist',tou]]) {
  const r=await j('GET','/v1/users/me/permissions',null,H(t.token));
  const codes=(r.body.data?.buttons||[]).map(b=>b.code);
  log('me/permissions', name, r.status, 'menus='+(r.body.data?.menus||[]).length, 'buttons='+codes.length, codes.slice(0,30).join(','));
}
for (const [name,t] of [['super',sup],['agency',agy],['tourist',tou]]) {
  const r=await j('GET','/v1/notifications',null,H(t.token));
  log('notifications', name, r.status, r.body.code);
}
for (const [name,t] of [['super',sup],['agency',agy],['tourist',tou]]) {
  const r=await j('GET','/v1/platform/overview',null,H(t.token));
  log('platform/overview', name, r.status, r.body.code, r.body.message);
}
log('\n== 推荐/搜索 ==');
const rec=await j('GET','/v1/rec/home');
log('rec/home', rec.status, rec.body.data?.source, rec.body.data?.count, rec.body.data?.items?.slice(0,3).map(i=>i.itemId+':'+i.rank).join(' '));
const recLogin=await j('GET','/v1/rec/home',null,H(tou.token));
log('rec/home tourist', recLogin.status, recLogin.body.data?.source, recLogin.body.data?.count);
const search=await j('GET','/v1/search/query?keyword='+encodeURIComponent('大理'),null,H(agy.token));
log('search 大理 agency', search.status, search.body.code, (search.body.data?.list||[]).length, search.body.message);
const searchT=await j('GET','/v1/search/query?keyword='+encodeURIComponent('大理'),null,H(tou.token));
log('search 大理 tourist', searchT.status, searchT.body.code, (searchT.body.data?.list||[]).length);
fs.writeFileSync('probe-out.txt', out.join('\n'));
