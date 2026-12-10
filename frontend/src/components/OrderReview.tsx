import { useEffect, useState } from 'react';
import { request } from '../lib/http';

type Review = {rating:number;content:string};

export function OrderReview({orderId}:{orderId:string}) {
  const [existing,setExisting]=useState<Review|null>(null);
  const [rating,setRating]=useState(5);
  const [content,setContent]=useState('');
  const [open,setOpen]=useState(false);
  const [state,setState]=useState<'loading'|'ready'|'failed'>('loading');
  const [version,reload]=useState(0);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const endpoint=`/orders/${orderId}/review`;
  useEffect(()=>{
    let active=true;
    setState('loading');setExisting(null);
    void request<Review|null>(endpoint).then(value=>{
      if(active){setExisting(value);setState('ready');}
    }).catch(()=>{if(active)setState('failed');});
    return ()=>{active=false;};
  },[endpoint,version]);
  if(state==='loading') return <p role="status">正在查询评价…</p>;
  if(state==='failed') return <p role="alert">评价读取失败 <button type="button" onClick={()=>reload(n=>n+1)}>重试</button></p>;
  if(existing) return <p>已评价 · {existing.rating} 星<br/>{existing.content}</p>;
  if(!open) return <button className="order-btn primary" type="button" onClick={()=>setOpen(true)}>去评价</button>;
  return <form onSubmit={async event=>{
    event.preventDefault();setSaving(true);setError('');
    try{setExisting(await request<Review>(endpoint,'POST',{rating,content:content.trim()}));setOpen(false);}
    catch(err){setError(err instanceof Error ? err.message : '评价提交失败');}
    finally{setSaving(false);}
  }}>
    <label>评分 <select value={rating} onChange={e=>setRating(Number(e.target.value))}>
      {[5,4,3,2,1].map(star=><option key={star} value={star}>{star} 星</option>)}
    </select></label>
    <label>评价内容<textarea required maxLength={1000} value={content} onChange={e=>setContent(e.target.value)}/></label>
    {error && <p role="alert">{error}</p>}
    <button type="button" disabled={saving} onClick={()=>setOpen(false)}>返回</button>
    <button className="order-btn primary" type="submit" disabled={saving || !content.trim()}>提交评价</button>
  </form>;
}
