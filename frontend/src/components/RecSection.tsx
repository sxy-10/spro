/**
 * S6 · T5 —— 端上「为你推荐」区块（J5 接缝的消费方）
 *
 * 数据：GET /v1/rec/home → { source, count, items: [{ itemId, title, coverUrl, score, reason, rank? }] }
 * S5：source='hot' 且带 rank 时，封面左上角显示热榜名次（前三名高亮）；title 可覆盖区块标题。
 * 后端已经做了冷启动兜底（无画像返回热门 ≥10 条），所以这里只有两种状态：
 * 有数据就渲染，请求失败就整块不显示——推荐是加分项，不能因为它让探索页开天窗。
 *
 * 挂载点：ExploreScreen 底部抽屉「看看大家的收藏夹」上方（见 docs/plan/推荐挂载点.md）。
 */
import React, { useEffect, useRef, useState } from 'react';
import { request } from '../lib/http';
import { track } from '../lib/track';
import { routeCover, uniqueRoutes } from '../../shared/routeCovers';
import { Icon } from './Icon';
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
  realtimeHot?: boolean;
  count: number;
  items: RecItem[];
  /** 独立的热门分组数据（可与个性推荐重叠，供网格布局展示「热门推荐」） */
  hotItems?: RecItem[];
}

interface RecSectionProps {
  /** 点击推荐项后打开线路详情。 */
  onSelect?: (item: RecItem) => void;
  /** 最多展示几条，默认 6（横向滚动） */
  limit?: number;
  /** 区块标题：首页热门区块传「热门推荐」，默认「为你推荐」 */
  title?: string;
  layout?: 'strip' | 'grid';
}

const recommendationTypes = {
  profile: { label: '个性推荐', icon: 'sparkles' },
  hot: { label: '热门推荐', icon: 'flame' }
} as const;

function recommendationType(item: RecItem): keyof typeof recommendationTypes {
  return item.rank || item.reason === '热门推荐' ? 'hot' : 'profile';
}

export const RecSection: React.FC<RecSectionProps> = ({ onSelect, limit = 6, title = '为你推荐', layout = 'strip' }) => {
  const [items, setItems] = useState<RecItem[]>([]);
  const [hotItems, setHotItems] = useState<RecItem[]>([]);
  const [label, setLabel] = useState('热门推荐');
  const [loading, setLoading] = useState(true);
  const mountedRef = useRef(true);
  const shown=useRef(new Set<string>());
  const section=useRef<HTMLDivElement>(null);

  useEffect(() => {
    mountedRef.current = true;
    request<RecHomeResponse>('/rec/home', 'GET')
      .then((data) => {
        if (!mountedRef.current) return;
        const normalize = (list: RecItem[]) => uniqueRoutes(list, (item) => item.title).map((item) => ({
          ...item,
          coverUrl: item.coverUrl?.trim() || routeCover(item.title) || null
        }));
        const recommendations = Array.isArray(data?.items) ? data.items : [];
        setItems(normalize(recommendations));
        setHotItems(Array.isArray(data?.hotItems) ? normalize(data.hotItems) : []);
        if (data?.source === 'profile') {
          setLabel('根据你的浏览与收藏');
        } else if (data?.realtimeHot) {
          setLabel('实时热门榜');
        }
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

  const sectionClass = layout === 'grid' ? 'rec-section rec-section-grid' : 'rec-section';
  if (loading) {
    return (
      <div className={sectionClass} aria-busy="true">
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
  const renderCard = (item: RecItem) => {
    const type = recommendationType(item);
    const { label: category, icon } = recommendationTypes[type];
    return (
      <button
        key={item.itemId}
        type="button"
        className={`rec-card rec-tone-${type}`}
        onClick={() => {
          track('click', 'PRODUCT', item.itemId, { source: 'recommendation' });
          onSelect?.(item);
        }}
        title={`${item.title} · ${item.reason}`}
      >
        <span className="rec-cover">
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
        </span>
        <span className="rec-card-body">
          <span className="rec-card-title">{item.title}</span>
          <span className="rec-card-footer">
            <span className="rec-card-reason">
              <Icon name={icon} size={12} /> {category}
            </span>
            <span className="rec-card-arrow" aria-hidden="true">
              <Icon name="arrow-right" size={13} />
            </span>
          </span>
        </span>
      </button>
    );
  };

  return (
    <div className={sectionClass} ref={section}>
      <div className="rec-section-head">
        <span className="rec-title">{title}</span>
        {layout === 'strip' && label !== title && <span className="rec-reason-tag">{label}</span>}
      </div>
      {layout === 'grid' ? (['profile', 'hot'] as const).map(type => {
        // 分组后各自截取前 3 条；热门分组优先使用后端独立返回的 hotItems，
        // 否则全站线路少、画像覆盖全部线路时热门分组会被去重掉
        const sourceItems = type === 'hot' && hotItems.length > 0 ? hotItems : items;
        const group = sourceItems.filter(item => recommendationType(item) === type).slice(0, 3);
        if (!group.length) return null;
        const { label: category, icon } = recommendationTypes[type];
        return (
          <section className={`rec-group rec-tone-${type}`} key={type} aria-label={category}>
            <h3 className="rec-group-heading"><Icon name={icon} size={17} /> {category}</h3>
            <div className="rec-track">{group.map(renderCard)}</div>
          </section>
        );
      }) : <div className="rec-track">{visible.map(renderCard)}</div>}
    </div>
  );
};
