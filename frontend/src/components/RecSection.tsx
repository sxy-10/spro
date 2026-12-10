/**
 * S6 · T5 —— 端上「为你推荐」区块（J5 接缝的消费方）
 *
 * 数据：GET /v1/rec/home → { source, count, items: [{ itemId, title, coverUrl, score, reason }] }
 * 后端已经做了冷启动兜底（无画像返回热门 ≥10 条），所以这里只有两种状态：
 * 有数据就渲染，请求失败就整块不显示——推荐是加分项，不能因为它让探索页开天窗。
 *
 * 挂载点：ExploreScreen 底部抽屉「看看大家的收藏夹」上方（见 docs/plan/推荐挂载点.md）。
 * 注意：S5 实际交付是 Capacitor 壳 + React 前端，不是 Kotlin 原生，
 * 所以 J5 写的 RecSection.kt 在本仓库落到 RecSection.tsx，逻辑一一对应。
 */
import React, { useEffect, useRef, useState } from 'react';
import { request } from '../lib/http';
import { track } from '../lib/track';
import './RecSection.css';

export interface RecItem {
  itemId: string;
  title: string;
  coverUrl: string | null;
  score: number;
  reason: string;
}

interface RecHomeResponse {
  source: 'profile' | 'hot';
  count: number;
  items: RecItem[];
}

interface RecSectionProps {
  /** 点击推荐项：跳去和智能体规划这条线路 */
  onSelect?: (item: RecItem) => void;
  /** 最多展示几条，默认 6（横向滚动） */
  limit?: number;
}

export const RecSection: React.FC<RecSectionProps> = ({ onSelect, limit = 6 }) => {
  const [items, setItems] = useState<RecItem[]>([]);
  const [source, setSource] = useState<'profile' | 'hot'>('hot');
  const [loading, setLoading] = useState(true);
  const mountedRef = useRef(true);
  const shown=useRef(new Set<string>());
  const section=useRef<HTMLDivElement>(null);

  useEffect(() => {
    mountedRef.current = true;
    request<RecHomeResponse>('/rec/home', 'GET')
      .then((data) => {
        if (!mountedRef.current) return;
        setItems(Array.isArray(data?.items) ? data.items : []);
        setSource(data?.source === 'profile' ? 'profile' : 'hot');
      })
      .catch(() => {
        // 静默失败：不打扰用户，也不留空壳
        if (mountedRef.current) setItems([]);
      })
      .finally(() => {
        if (mountedRef.current) setLoading(false);
      });
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(()=>{
    const target=section.current;
    if(!target || !items.length) return;
    const observer=new IntersectionObserver(entries=>{
      if (!entries.some(entry=>entry.isIntersecting)) return;
      items.slice(0,limit).forEach(item=>{
        if(shown.current.has(item.itemId)) return;
        shown.current.add(item.itemId);
        track('impression','PRODUCT',item.itemId,{source:'recommendation'});
      });
      observer.disconnect();
    },{threshold:0.25});
    observer.observe(target);
    return ()=>observer.disconnect();
  },[items,limit]);

  if (loading) {
    return (
      <div className="rec-section" aria-busy="true">
        <div className="rec-section-head">
          <span className="rec-title">为你推荐</span>
        </div>
        <div className="rec-track">
          {[0, 1, 2].map((index) => (
            <div key={index} className="rec-card rec-card-skeleton" />
          ))}
        </div>
      </div>
    );
  }

  if (items.length === 0) return null;

  const visible = items.slice(0, limit);

  return (
    <div className="rec-section" ref={section}>
      <div className="rec-section-head">
        <span className="rec-title">为你推荐</span>
        <span className="rec-reason-tag">{source === 'profile' ? '根据你的浏览与收藏' : '当前热门'}</span>
      </div>
      <div className="rec-track">
        {visible.map((item) => (
          <article className="rec-interest-card" key={item.itemId}>
          <button
            type="button"
            className="rec-card"
            onClick={() => {track('click','PRODUCT',item.itemId,{source:'recommendation'});onSelect?.(item);}}
            title={`${item.title} · ${item.reason}`}
          >
            <div className="rec-cover">
              {item.coverUrl ? (
                <img src={item.coverUrl} alt="" loading="lazy" decoding="async" />
              ) : (
                <span className="rec-cover-fallback" aria-hidden="true">🧭</span>
              )}
            </div>
            <div className="rec-card-body">
              <span className="rec-card-title">{item.title}</span>
              <span className="rec-card-reason">{item.reason}</span>
            </div>
          </button>
          </article>
        ))}
      </div>
    </div>
  );
};
