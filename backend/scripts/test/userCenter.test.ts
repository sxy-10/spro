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

  async function request<T>(path:string,{method='GET',body,token,status=200,extraHeaders}:{
    method?:string;body?:unknown;token?:string;status?:number|number[];extraHeaders?:Record<string,string>
  }={}) {
    const headers:Record<string,string>={...extraHeaders};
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

  await t.test('Redis 图形验证码只消费一次，手机号仍可用于统一登录',async()=>{
    const challenge=await request<{captcha_id:string;dev_code:string}>('/auth/captcha');
    const body={account:credentials.mobile,password:credentials.password,captcha_code:challenge.dev_code};
    const options={body,method:'POST',extraHeaders:{'X-Captcha-Id':challenge.captcha_id}};
    await request('/auth/login/account',options);
    await request('/auth/login/account',{...options,status:400});
  });

  await t.test('Redis 短信验证码只消费一次',async()=>{
    const {saveChallenge,consumeChallenge}=await import('../../src/auth/challengeStore.js');
    const loginId=`${credentials.mobile}:login`;
    await saveChallenge('sms',loginId,'432178');
    assert.equal(await consumeChallenge('sms',`${credentials.mobile}:reset`,'432178'),false);
    const consumed=await Promise.all([
      consumeChallenge('sms',loginId,'432178'),consumeChallenge('sms',loginId,'432178')
    ]);
    assert.equal(consumed.filter(Boolean).length,1);
  });

  await t.test('线路空结果短期缓存与同键并发合并',async()=>{
    const {readCatalog,invalidateCatalog,staggeredTtl}=await import('../../src/db/catalogCache.js');
    const key=`test:catalog:${randomUUID()}`;
    let reads=0;
    const loader=async()=>{reads++;return null;};
    try {
      assert.deepEqual(await Promise.all([readCatalog(key,loader,60),readCatalog(key,loader,60)]),[null,null]);
      assert.equal(await readCatalog(key,loader,60),null);
      assert.equal(reads,1);
      await invalidateCatalog(key);
      await readCatalog(key,loader,60);
      assert.equal(reads,2);
      assert(staggeredTtl(60) >= 60 && staggeredTtl(60) <= 72);
    } finally {
      await invalidateCatalog(key);
    }
  });

  if (process.env.FIELD_ENCRYPTION_KEY) {
    await t.test('账号手机号加密存储，用户本人仍可读取自己的手机号',async()=>{
      const [[row]]=await pool.query<RowDataPacket[]>('SELECT phone,phone_lookup,username FROM sys_user WHERE id=?',[owner.user_id]);
      assert.match(row.phone,/^enc:v1:/);
      assert.match(row.phone_lookup,/^[a-f0-9]{64}$/);
      assert.notEqual(row.username,credentials.mobile);
      assert.equal((await request<{phone:string}>('/users/me',{token})).phone,credentials.mobile);
    });
  }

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

  await t.test('HTTP 发送咨询消息会通知对方，重发不会生成第二条通知',async()=>{
    const secondCredentials={
      mobile:`199${String(randomInt(100_000_000)).padStart(8,'0')}`,password:`T9-${randomUUID()}`
    };
    const recipient=await request<{user_id:string}>('/auth/register',{
      method:'POST',body:secondCredentials,status:201
    });
    const {token:recipientToken}=await request<{token:string}>('/auth/login',{method:'POST',body:secondCredentials});
    const {conversation_id}=await request<{conversation_id:string}>('/im/conversations',{
      token,method:'POST',body:{member_ids:[recipient.user_id]},status:201
    });
    const body={conversation_id,client_msg_id:randomUUID(),content:'咨询通知验收'};
    await request('/im/messages',{token,method:'POST',body,status:201});
    await request('/im/messages',{token,method:'POST',body,status:201});
    const notices=await request<Array<{target_id:string;link:string;is_read:boolean|0|1}>>('/notifications?type=IM',{
      token:recipientToken
    });
    assert.deepEqual(notices.map(({target_id,link,is_read})=>({target_id,link,is_read:Boolean(is_read)})),[
      {target_id:conversation_id,link:'consult',is_read:false}
    ]);
    const senderNotices=await request<Array<{target_id:string|null}>>('/notifications?type=IM',{token});
    assert(!senderNotices.some(row=>row.target_id===conversation_id));
  });

  await t.test('实际下单后可以从通知定位该订单',async()=>{
    const travelDate=new Date(Date.now()+14*86_400_000).toISOString().slice(0,10);
    await pool.query(
      'INSERT INTO route_stock (route_id,travel_date,total_seats) VALUES (?,?,20) ON DUPLICATE KEY UPDATE total_seats=total_seats+20',
      [product.id,travelDate]
    );
    const order=await request<{order_id:string|number}>('/orders',{
      token,method:'POST',status:201,
      body:{route_id:product.id,travel_date:travelDate,people_count:1,contact_mobile:credentials.mobile}
    });
    if (process.env.FIELD_ENCRYPTION_KEY) {
      const [[stored]]=await pool.query<RowDataPacket[]>('SELECT contact_phone,contact_phone_lookup FROM tour_order WHERE id=?',[order.order_id]);
      assert.match(stored.contact_phone,/^enc:v1:/);
      assert.match(stored.contact_phone_lookup,/^[a-f0-9]{64}$/);
      const detail=await request<{contact_mobile:string}>(`/orders/${order.order_id}`,{token});
      assert.equal(detail.contact_mobile,`${credentials.mobile.slice(0,3)}****${credentials.mobile.slice(-4)}`);
    }
    const notices=await request<Array<{category:string;target_id:string;link:string}>>('/notifications?type=ORDER',{token});
    assert(notices.some(row=>row.category==='ORDER' && row.target_id===String(order.order_id) && row.link==='orders'));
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
    const notices=await request<Array<{category:string;target_id:string}>>('/notifications?type=ORDER',{token});
    assert.equal(notices.filter(row=>row.category==='PAYMENT' && row.target_id===ticketOrderId).length,1);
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
    await pool.query('UPDATE sys_user SET agency_id=(SELECT MIN(id) FROM travel_agency) WHERE id=?',[owner.user_id]);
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

    if (process.env.FIELD_ENCRYPTION_KEY) {
      const legacyPhone=`197${String(randomInt(100_000_000)).padStart(8,'0')}`;
      await pool.query('INSERT INTO sys_user(username,phone,password_hash) VALUES(?,?,?)',
        [`legacy_${randomUUID()}`,legacyPhone,'test-fixture']);
      await request('/admin/members',{
        token,method:'POST',status:409,
        body:{username:'mixed_data_check',nickname:'迁移验收',password:credentials.password,phone:legacyPhone}
      });
      const phone=`196${String(randomInt(100_000_000)).padStart(8,'0')}`;
      const created=await request<{username:string;user_id:string}>('/admin/members',{
        token,method:'POST',status:201,
        body:{username:phone,nickname:'迁移验收',password:credentials.password,phone}
      });
      const [[stored]]=await pool.query<RowDataPacket[]>('SELECT username,phone FROM sys_user WHERE id=?',[created.user_id]);
      assert.equal(created.username,stored.username);
      assert.notEqual(created.username,phone);
      assert.match(stored.phone,/^enc:v1:/);
    }
  });
});
