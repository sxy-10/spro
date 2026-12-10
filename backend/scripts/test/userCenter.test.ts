import assert from 'node:assert/strict';
import { createHash, createHmac, randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';

test('S2 用户中心 API 在独立数据库持久化并校验权限', async (t) => {
  assert.match(process.env.DB_NAME ?? '', /^travel_s2_acceptance_[a-z0-9_]+$/, '请使用 S2 专用验收库');
  process.env.REDIS_KEY_PREFIX = `${process.env.DB_NAME}:`;
  const {app}=await import('../../src/app.js');
  const {pool}=await import('../../src/db/connection.js');
  const {notifyUser}=await import('../../src/api/notifications.js');
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();server.close();await pool.end();});
  const address=server.address();
  assert(address && typeof address!=='string');
  const base=`http://127.0.0.1:${address.port}`;
  const digest=(value:string)=>createHash('sha256').update(value).digest('hex');

  async function request<T>(path:string,{method='GET',body,token,status=200}:{
    method?:string;body?:unknown;token?:string;status?:number|number[]
  }={}) {
    const headers:Record<string,string>={};
    const json=body===undefined ? undefined : JSON.stringify(body);
    if (token) headers.Authorization=`Bearer ${token}`;
    if (method!=='GET') {
      headers['Idempotency-Key']=randomUUID();
      headers['Content-Type']='application/json';
      if (token) {
        const timestamp=new Date().toISOString(),nonce=randomUUID();
        headers['X-Timestamp']=timestamp;
        headers['X-Nonce']=nonce;
        headers['X-Signature']=createHmac('sha256',token)
          .update([method,`/v1${path}`,timestamp,nonce,digest(json ?? '{}')].join('\n')).digest('hex');
      }
    }
    const response=await fetch(`${base}/v1${path}`,{method,headers,body:json});
    const payload=await response.json() as {message:string;data:T};
    assert((Array.isArray(status) ? status : [status]).includes(response.status),
      `${method} ${path} returned ${response.status}: ${payload.message}`);
    return payload.data;
  }
  const credentials={mobile:`199${String(randomInt(100_000_000)).padStart(8,'0')}`,password:`T9-${randomUUID()}`};
  const owner=await request<{user_id:string}>('/auth/register',{method:'POST',body:credentials,status:201});
  const login=()=>request<{token:string}>('/auth/login',{method:'POST',body:credentials});
  let {token}=await login();
  const [[product]]=await pool.query<RowDataPacket[]>("SELECT CAST(id AS CHAR) AS id FROM travel_product WHERE status='ON_SALE' LIMIT 1");
  assert(product);

  await t.test('高德地点可收藏和订阅，重复操作共用一个地点',async()=>{
    const body={
      amap_id:`BTEST${randomUUID().replace(/-/g,'')}`,
      name:'验收景点',city:'成都',longitude:104.06,latitude:30.67
    };
    const save=(action:string)=>request<{place_id:string}>(`/map-places/${action}`,{token,method:'POST',body});
    const favorite=await save('favorite');
    assert.deepEqual(await save('subscribe'),favorite);
    assert.deepEqual(await save('favorite'),favorite);
    const favorites=await request<Array<{id:string;target_id:string;title:string}>>('/favorites',{token});
    const subscriptions=await request<Array<{id:string;target_id:string;title:string;topic_type:string}>>('/subscriptions',{token});
    const matchingFavorites=favorites.filter(item=>item.target_id===favorite.place_id && item.title===body.name);
    const matchingSubscriptions=subscriptions.filter(item=>item.target_id===favorite.place_id && item.title===body.name && item.topic_type==='POI');
    assert.equal(matchingFavorites.length,1);
    assert.equal(matchingSubscriptions.length,1);
    await request(`/favorites/${matchingFavorites[0].id}`,{token,method:'DELETE',body:{}});
    await request(`/subscriptions/${matchingSubscriptions[0].id}`,{token,method:'DELETE',body:{}});
  });

  await t.test('收藏幂等，重新登录仍在，公开后可在社区看到',async()=>{
    const body={target_type:'PRODUCT',target_id:product.id};
    const added=await request<{id:string}>('/favorites',{token,method:'POST',body});
    const again=await request<{id:string}>('/favorites',{token,method:'POST',body});
    assert.equal(added.id,again.id);
    ({token}=await login());
    const list=await request<Array<{id:string;title:string}>>('/favorites',{token});
    assert.equal(list.length,1);assert.equal(list[0].id,added.id);assert(list[0].title);
    await request(`/favorites/${added.id}`,{token,method:'PATCH',body:{is_public:true}});
    const collections=await request<Array<{id:string;item_count:number}>>('/explore/collections');
    assert(collections.some(item=>item.id===owner.user_id && Number(item.item_count)===1));
    await request(`/favorites/${added.id}`,{token,method:'DELETE',body:{}});
    assert.deepEqual(await request('/favorites',{token}),[]);
  });

  await t.test('足迹及订阅保存，开关重新查询后保持',async()=>{
    await request('/footprints',{token,method:'POST',body:{city:'成都'},status:201});
    const footprints=await request<Array<{city:string}>>('/footprints',{token});
    assert.equal(footprints[0].city,'成都');
    const sub=await request<{id:string}>('/subscriptions',{token,method:'POST',body:{topic_type:'CITY',target_id:'成都'}});
    await request(`/subscriptions/${sub.id}`,{token,method:'PATCH',body:{enabled:false}});
    const subs=await request<Array<{enabled:number}>>('/subscriptions',{token});
    assert.equal(subs[0].enabled,0);
  });

  await t.test('订阅推荐线路后，个人列表显示线路名称',async()=>{
    const payload={topic_type:'PRODUCT',target_id:product.id};
    const first=await request<{id:string}>('/subscriptions',{token,method:'POST',body:payload});
    const again=await request<{id:string}>('/subscriptions',{token,method:'POST',body:payload});
    assert.equal(first.id,again.id);
    const list=await request<Array<{id:string;target_id:string;title:string}>>('/subscriptions',{token});
    const saved=list.find(item=>item.id===first.id);
    assert(saved?.title);
    assert.notEqual(saved.title,saved.target_id);
  });

  await t.test('未读数量、一键已读和不同类别',async()=>{
    for (const category of ['ORDER','IM'] as const) await notifyUser({
      userId:Number(owner.user_id),category,title:'S2 验收通知',content:'测试消息',eventKey:randomUUID()
    });
    const count=()=>request<{unread_count:number}>('/notifications/unread-count',{token});
    assert.equal((await count()).unread_count,2);
    const notices=await request<Array<{id:string;category:string}>>('/notifications?type=IM',{token});
    assert.equal(notices.length,1);assert.equal(notices[0].category,'IM');
    await request(`/notifications/${notices[0].id}/read`,{token,method:'PATCH',body:{}});
    assert.equal((await count()).unread_count,1);
    await request('/notifications/read-all',{token,method:'POST',body:{}});
    assert.equal((await count()).unread_count,0);
  });

  await t.test('未完成订单拒评，完成后只允许保存一次并聚合',async()=>{
    const [order]=await pool.query<ResultSetHeader>(
      "INSERT INTO tour_order(order_no,user_id,product_id,total_amount,status) VALUES(?,?,?,10,'PENDING')",
      [`S2-${randomUUID().slice(0,24)}`,owner.user_id,product.id]);
    const path=`/orders/${order.insertId}/review`;
    const review={rating:4,content:'验收评价'};
    await request(path,{token,method:'POST',body:review,status:409});
    await pool.query("UPDATE tour_order SET status='COMPLETED' WHERE id=?",[order.insertId]);
    await request(path,{token,method:'POST',body:review,status:201});
    await request(path,{token,method:'POST',body:review,status:409});
    assert.equal((await request<{rating:number}>(path,{token})).rating,4);
    const reviews=await request<{list:Array<{content:string}>;rating:{review_count:number}}>(`/products/${product.id}/reviews`);
    assert(reviews.list.some(row=>row.content===review.content));
    assert(Number(reviews.rating.review_count)>0);
  });

  let ticketOrderId = '';
  await t.test('按订单取票券，重复支付只签发一次，退款后显示作废',async()=>{
    const [order]=await pool.query<ResultSetHeader>(
      "INSERT INTO tour_order(order_no,user_id,product_id,total_amount,status) VALUES(?,?,?,10,'PENDING')",
      [`S2-${randomUUID().slice(0,24)}`,owner.user_id,product.id]);
    const tickets=()=>request<Array<{order_id:string;status:string}>>('/tickets',{token});
    ticketOrderId=String(order.insertId);
    const orderTickets=()=>request<Array<{order_id:string;status:string;ticket_no:string}>>(
      `/tickets?order_id=${ticketOrderId}`,{token});
    assert.deepEqual(await orderTickets(),[]);
    const path=`/orders/${order.insertId}/pay`;
    await request(path,{token,method:'POST',body:{channel:'BALANCE'}});
    await request(path,{token,method:'POST',body:{channel:'BALANCE'}});
    assert.equal((await tickets()).filter(row=>row.order_id===String(order.insertId) && row.status==='ISSUED').length,1);
    const [ticket]=await orderTickets();
    assert.equal(ticket.order_id,ticketOrderId);
    assert.equal(ticket.status,'ISSUED');
    assert(ticket.ticket_no);
    await pool.query("UPDATE tour_order SET status='REFUNDED' WHERE id=?",[ticketOrderId]);
    assert.equal((await orderTickets())[0].status,'VOID');
  });

  await t.test('地点坐标来自数据库，登录会话能恢复并提交反馈',async()=>{
    const places=await request<Array<{longitude:string;latitude:string}>>('/explore/places');
    assert(places.length && places.every(place=>Math.abs(Number(place.longitude))<=180 && Math.abs(Number(place.latitude))<=90));
    const [chat]=await pool.query<ResultSetHeader>(
      'INSERT INTO chat_session(user_id,title,message_count) VALUES(?,?,1)',[owner.user_id,'S2 会话验收']);
    await pool.query("INSERT INTO chat_message(session_id,sender,content) VALUES(?,'ASSISTANT',?)",[chat.insertId,'会话恢复确认']);
    const thread=await request<{list:Array<{content:string}>}>(`/chat/sessions/${chat.insertId}/messages?sort=-created_at`,{token});
    assert.equal(thread.list[0].content,'会话恢复确认');
    await request(`/chat/sessions/${chat.insertId}/feedback`,{token,method:'POST',body:{helpful:true}});
  });

  await t.test('AI 行程可保存，同一草稿并发保存只生成一条记录',async()=>{
    const plan={
      planId:'draft_acceptance',title:'成都一日游',subTagText:'步行',routeText:'成都',durationSummary:'1天0晚',
      budgetSummaryRmb:200,isEstimated:true,
      days:[{dayIndex:1,dayLabel:'第1天 · 成都',cityTheme:'市区',
        items:[{timeString:'09:00',category:'attraction',title:'人民公园',description:'步行游览'}]}]
    };
    const route='/users/me/plans';
    const save=()=>request<{plan_id:string;version:number}>(route,{token,method:'POST',body:{plan},status:[200,201]});
    const [saved,repeated]=await Promise.all([save(),save()]);
    assert.deepEqual(saved,repeated);
    const list=await request<{list:Array<{plan_id:string;nights_count:number}>}>(route,{token});
    assert.deepEqual(list.list.map(row=>[row.plan_id,row.nights_count]),[[saved.plan_id,0]]);
    const detail=await request<{app_itinerary:{days:Array<{items:Array<{title:string}>}>}}>(`/plans/${saved.plan_id}`,{token});
    assert.equal(detail.app_itinerary.days[0].items[0].title,'人民公园');
    plan.days[0].items[0].title='四川博物院';
    await request('/plans/snapshot',{token,method:'POST',body:{plan,existingId:saved.plan_id,version:saved.version}});
    await request('/plans/snapshot',{token,method:'POST',body:{plan,existingId:saved.plan_id,version:saved.version},status:409});
    const exported=await request<{formatted_content:string}>(`/itineraries/${saved.plan_id}/export`,
      {token,method:'POST',body:{format:'WECHAT_LONG_TEXT'}});
    assert.match(exported.formatted_content,/四川博物院/);
  });

  await t.test('旅行社账号也能访问自己的行程，未登录和其他账号不能访问',async()=>{
    // Exercise a signed-in staff account in the disposable database.
    await pool.query(`UPDATE sys_user_role SET role_id=(SELECT id FROM sys_role WHERE code='AGENCY_ADMIN')
      WHERE user_id=?`,[owner.user_id]);
    const {invalidatePolicyCache}=await import('../../src/auth/casbin.js');
    invalidatePolicyCache('test:personal-plans');
    ({token}=await login());
    await request('/users/me/plans',{status:401});
    const list=await request<{list:Array<{plan_id:string}>}>('/users/me/plans',{token});
    assert.equal(list.list.length,1);
    const path=`/users/me/plans/${list.list[0].plan_id}`;
    await request(path,{token});
    const another={
      mobile:`198${String(randomInt(100_000_000)).padStart(8,'0')}`,password:`T9-${randomUUID()}`
    };
    await request('/auth/register',{method:'POST',body:another,status:201});
    const other=await request<{token:string}>('/auth/login',{method:'POST',body:another});
    assert.deepEqual(await request(`/tickets?order_id=${ticketOrderId}`,{token:other.token}),[]);
    assert.deepEqual((await request<{list:unknown[]}>('/users/me/plans',{token:other.token})).list,[]);
    await request(path,{token:other.token,status:404});
    await request(`${path}/export`,{token:other.token,method:'POST',body:{format:'PRINT'},status:404});
  });
});
