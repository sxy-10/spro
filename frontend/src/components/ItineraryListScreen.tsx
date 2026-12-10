import { useEffect, useState } from 'react';
import { request } from '../lib/http';
import { Icon } from './Icon';
import type { DetailedItinerary } from '../types';
import type { LocalPlan, PlanSummary } from '../lib/itineraries';
import { isExamplePlan, planDuration, uniquePlanCards } from '../lib/itineraries';

interface Props {
  owner:string;
  localPlans:LocalPlan[];
  draft:DetailedItinerary|null;
  notice:string;
  onOpenSaved:(id:string)=>Promise<void>;
  onOpenLocal:(plan:DetailedItinerary)=>void;
  onCreate:()=>void;
}

export function ItineraryListScreen({owner,localPlans,draft,notice,onOpenSaved,onOpenLocal,onCreate}:Props) {
  const [rows,setRows]=useState<PlanSummary[]>([]);
  const [page,setPage]=useState(1);
  const [more,setMore]=useState(false);
  const [loading,setLoading]=useState(Boolean(owner));
  const [retry,setRetry]=useState(0);
  const [opening,setOpening]=useState('');
  const [error,setError]=useState('');

  useEffect(()=>{
    if (!owner) return;
    const controller=new AbortController();
    setLoading(true);setError('');
    request<{list:PlanSummary[];has_more:boolean}>(`/users/me/plans?page=${page}&size=20`,'GET',undefined,{signal:controller.signal})
      .then(result=>{if(!controller.signal.aborted){
        setRows(prev=>page===1 ? result.list : [...new Map([...prev,...result.list].map(row=>[row.plan_id,row])).values()]);
        setMore(result.has_more);
      }})
      .catch(()=>{if(!controller.signal.aborted)setError('暂时无法读取你的行程。');})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return ()=>controller.abort();
  },[owner,page,retry]);

  const savedRows = uniquePlanCards(rows, row => [
    row.title.trim(), planDuration(row.days_count, row.nights_count), Number(row.total_budget_rmb),
    row.start_date ?? '', row.end_date ?? ''
  ]);
  const savedLocalPlans = uniquePlanCards(localPlans.filter(({plan}) => !isExamplePlan(plan)), ({plan}) => [
    plan.title.trim(), plan.durationSummary, plan.routeText, plan.budgetSummaryRmb
  ]);
  const hasSavedPlans = owner ? savedRows.length>0 : savedLocalPlans.length>0;
  const showEmpty = !loading && !error && !hasSavedPlans && !draft;

  return <section className="saved-itinerary-page">
    <header>
      <h2>我的行程</h2>
      {!showEmpty && <button className="order-btn primary" type="button" onClick={onCreate}><Icon name="plus" size={16}/> 新建行程</button>}
    </header>
    {notice && <p className="saved-itinerary-state" role="status">{notice}</p>}
    {showEmpty && <div className="saved-itinerary-empty">
      <span className="saved-itinerary-icon"><Icon name="calendar" size={30}/></span>
      <h3>还没有保存的行程</h3>
      <p>从一个想去的地方开始。方案生成后，点「保存行程」就能在这里找到它。</p>
      <button className="order-btn primary" type="button" onClick={onCreate}><Icon name="plus" size={16}/> 新建行程</button>
    </div>}
    {draft && <button type="button" className="saved-itinerary-card" onClick={()=>onOpenLocal(draft)}>
      <span className="saved-itinerary-icon"><Icon name="route" size={22}/></span>
      <span className="saved-itinerary-card-text"><strong>{draft.title}</strong><span>继续查看未保存方案</span></span>
      <Icon name="arrow-right" size={18}/>
    </button>}
    {error && <div className="saved-itinerary-state" role="alert">
      <span>{error}</span> <button className="order-btn" type="button" onClick={()=>setRetry(value=>value+1)}>刷新列表</button>
    </div>}
    {hasSavedPlans && <h3 className="saved-itinerary-section-title">已保存</h3>}
    {owner ? savedRows.map(row=><button type="button" className="saved-itinerary-card" key={row.plan_id} disabled={Boolean(opening)} onClick={async ()=>{
      setOpening(row.plan_id);setError('');
      try {await onOpenSaved(row.plan_id);}catch(err){setError(err instanceof Error ? err.message : '行程打开失败');}
      finally {setOpening('');}
    }}>
      <span className="saved-itinerary-icon"><Icon name="route" size={22}/></span>
      <span className="saved-itinerary-card-text"><strong>{row.title}</strong>
        <span>{opening===row.plan_id ? '正在打开…' : `${planDuration(row.days_count,row.nights_count)} · 预算约 ¥${Number(row.total_budget_rmb).toLocaleString()}`}</span>
      </span><Icon name="arrow-right" size={18}/>
    </button>) : savedLocalPlans.map(({plan})=><button type="button" className="saved-itinerary-card" key={plan.planId} onClick={()=>onOpenLocal(plan)}>
      <span className="saved-itinerary-icon"><Icon name="route" size={22}/></span>
      <span className="saved-itinerary-card-text"><strong>{plan.title}</strong><span>{plan.durationSummary} · {plan.routeText}</span></span>
      <Icon name="arrow-right" size={18}/>
    </button>)}
    {loading && <p className="saved-itinerary-state" role="status">正在加载行程…</p>}
    {more && !loading && <button type="button" className="order-btn" onClick={()=>setPage(value=>value+1)}>加载更多</button>}
    {!owner && <p className="saved-itinerary-summary">未登录时，行程保存在这台设备。</p>}
  </section>;
}
