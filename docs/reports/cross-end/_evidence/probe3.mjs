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
const H=t=>Object.assign({'authorization':'Bearer '+t},{});
// 看 /v1/search/status 内容
log('status', JSON.stringify((await j('GET','/v1/search/status',null,H(agy.token))).body.data).slice(0,400));
// 看 /v1/search/hot-words
log('hot-words', JSON.stringify((await j('GET','/v1/search/hot-words',null,H(agy.token))).body.data).slice(0,200));
// AI chat 用正确字段名：先看 aiAgentRouter 需要的 zod
fs.writeFileSync('probe3-out.txt', out.join('\n'));
