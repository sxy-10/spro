import { useEffect, useState } from 'react';
import { request } from '../lib/http';
import type { Notice } from '../lib/userCenter';

const filters = [['','全部'],['ORDER','订单'],['SECKILL','秒杀'],['IM','客服'],['SYSTEM','系统']] as const;

export function NotificationsScreen({onBack,onNavigate}: {onBack:()=>void; onNavigate:(page:'orders'|'consult')=>void}) {
  const [filter,setFilter]=useState('');
  const [items,setItems]=useState<Notice[]>([]);
  const [unread,setUnread]=useState(0);
  const [page,setPage]=useState(1);
  const [version,reload]=useState(0);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  useEffect(() => {
    const controller=new AbortController();
    setLoading(true); setError('');
    void Promise.all([
      request<Notice[]>(`/notifications?page=${page}&size=20${filter ? `&type=${filter}` : ''}`,'GET',undefined,{signal:controller.signal}),
      request<{unread_count:number}>('/notifications/unread-count','GET',undefined,{signal:controller.signal})
    ]).then(([rows,count]) => { if (!controller.signal.aborted) { setItems(rows); setUnread(count.unread_count); } })
      .catch(err => { if (!controller.signal.aborted) setError(err.message || '通知加载失败'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  },[filter,page,version]);

  async function mark(item?:Notice) {
    setBusy(true); setError('');
    try {
      if (!item) await request('/notifications/read-all','POST',{});
      else if (!item.is_read) await request(`/notifications/${item.id}/read`,'PATCH',{});
      if (item?.link) onNavigate(item.link);
      else reload(value => value+1);
    } catch (err) { setError(err instanceof Error ? err.message : '更新失败'); }
    finally { setBusy(false); }
  }

  return <section className="screen-orders-container">
    <header className="itinerary-top-navbar">
      <button type="button" className="btn-nav-back" onClick={onBack}>返回</button>
      <h2>通知中心</h2>
      <button type="button" className="order-btn" disabled={loading || busy || !unread} onClick={()=>void mark()}>全部已读</button>
    </header>
    <p className="notification-count">{unread} 条未读</p>
    <div className="orders-filter-bar" aria-label="通知类型">{filters.map(([key,label])=>
      <button className="order-btn" key={key} type="button" aria-pressed={filter===key} onClick={()=>{setFilter(key);setPage(1);}}>{label}</button>
    )}</div>
    <div className="notification-list">
    {error && <p role="alert">{error} <button type="button" onClick={()=>reload(x=>x+1)}>重试</button></p>}
    {loading ? <p role="status">正在加载通知…</p> : <>
      {!error && items.length===0 && <p>暂无通知。</p>}
      {items.map(item=><article key={item.id} className="order-card">
        <h3>{!item.is_read && '● '}{item.title}</h3><p>{item.content}</p>
        <time dateTime={item.created_at}>{new Date(item.created_at).toLocaleString()}</time>
        {(!item.is_read || item.link) && <button className="order-btn" type="button" disabled={busy} onClick={()=>void mark(item)}>
          {item.link ? '查看' : '标记已读'}
        </button>}
      </article>)}
      {(page>1 || items.length===20) && <nav aria-label="通知分页">
        <button type="button" disabled={page===1} onClick={()=>setPage(n=>n-1)}>上一页</button>
        <button type="button" disabled={items.length!==20} onClick={()=>setPage(n=>n+1)}>下一页</button>
      </nav>}
    </>}
    </div>
  </section>;
}
