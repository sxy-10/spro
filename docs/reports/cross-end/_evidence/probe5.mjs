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
const tou=await login('13800000003');
const sup=await login('13800000001');
const orders=(await j('GET','/v1/orders?page=1&size=5',null,{'authorization':'Bearer '+tou.token})).body;
log('tourist orders', orders.code, JSON.stringify(orders.data?.list?.map(o=>({id:o.order_id,status:o.status,src:o.order_source,amt:o.amount}))));
const audits=(await j('GET','/v1/platform/audits',null,{'authorization':'Bearer '+sup.token})).body;
log('platform/audits total', audits.data?.total, 'first', JSON.stringify(audits.data?.list?.[0]));
fs.writeFileSync('probe5-out.txt', out.join('\n'));
