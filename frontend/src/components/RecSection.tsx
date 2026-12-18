/**
 * S6 · T5 —— 端上「为你推荐」区块（J5 接缝的消费方）
 *
 * 数据：GET /v1/rec/home → { source, count, items: [{ itemId, title, coverUrl, score, reason, rank? }] }
 * S5：source='hot' 且带 rank 时，封面左上角显示热榜名次（前三名高亮）；title 可覆盖区块标题。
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
import { routeCover, uniqueRoutes } from '../../shared/routeCovers';
import './RecSection.css';

export interface RecItem {
  itemId: string;
  title: string;
  coverUrl: string | null;
  score: number;
  reason: string;
  /** S5：热门榜排名，从 1 开始；画像推荐项没有该字段 */
  rank?: number;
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
  /** 区块标题：首页热门区块传「热门推荐」，默认「为你推荐」 */
  title?: string;
}

export const RecSection: React.FC<RecSectionProps> = ({ onSelect, limit = 6, title = '为你推荐' }) => {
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
        const recommendations = Array.isArray(data?.items) ? data.items : [];
        setItems(uniqueRoutes(recommendations, (item) => item.title).map((item) => ({
          ...item,
          coverUrl: routeCover(item.title) ?? item.coverUrl
        })));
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
          <span className="rec-title">{title}</span>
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
        <span className="rec-title">{title}</span>
        <span className="rec-reason-tag">{source === 'profile' ? '根据你的浏览与收藏' : '实时热门榜'}</span>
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
              {/* S5：热榜排名徽标（rank 由后端从 rec:hot 倒序编号，从 1 开始） */}
              {item.rank ? (
                <span
                  className={`rec-rank-badge${item.rank <= 3 ? ' is-top' : ''}`}
                  aria-label={`热门第 ${item.rank} 名`}
                >
                  {item.rank}
                </span>
              ) : null}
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
