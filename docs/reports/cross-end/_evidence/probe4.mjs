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
const H=t=>({'authorization':'Bearer '+t});
const chat=await j('POST','/v1/ai/chat',{message:'帮我规划大理3天行程'},H(tou.token));
log('POST /v1/ai/chat', chat.status, chat.body.code, chat.body.message, JSON.stringify(chat.body.data)?.slice(0,160));
fs.writeFileSync('probe4-out.txt', out.join('\n'));
