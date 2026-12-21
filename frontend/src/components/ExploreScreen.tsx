import React, { useState, useMemo, useEffect } from 'react';
import { ExploreMapPin, ExploreCollectionItem } from '../types';
import { MapCanvas } from './MapCanvas';
import { request } from '../lib/http';
import { InterestActions } from './InterestActions';
import { track } from '../lib/track';
import { Icon } from './Icon';
import { RecSection, type RecItem } from './RecSection';
import { ExploreRouteDetail, type RouteDetailItem } from './ExploreRouteDetail';

interface ExploreScreenProps {
  onSelectPin?: (pin: ExploreMapPin) => void;
  onOpenLogin?: () => void;
  onSelectCollection?: (collection: ExploreCollectionItem) => void;
  /** 从线路详情主动发起规划。 */
  onPlanRoute?: (item: RouteDetailItem) => void;
}

const REGION_OPTIONS = [
  { key: 'all', label: '中国' },
  { key: '四川', label: '四川' },
  { key: '云南', label: '云南' },
  { key: '国际', label: '国际' }
] as const;

const EDITORIAL_COLLECTIONS: ExploreCollectionItem[] = [
  {
    id: 'editorial-lijiang', title: '丽江古街一日游', detailMeta: '精选 · 一日游',
    description: '丽江历史古街区与艺术馆、丽江夜市与观景露台',
    schedule: ['上午：沿古街慢走，逛街巷里的老院子和文创店。', '下午：留时间参观艺术馆，也可以找一处茶馆休息。', '晚上：在夜市吃饭，再去观景露台看古城夜景。']
  },
  {
    id: 'editorial-dali', title: '大理古城和洱海', detailMeta: '精选 · 一日游',
    description: '洱海生态廊道、大理人民路小吃街',
    schedule: ['上午：到洱海生态廊道散步，在龙龛一带看湖。', '下午：前往大理古城，逛复兴路和周边小巷。', '晚上：在人民路小吃街吃晚饭，按体力决定是否继续逛古城。']
  },
  {
    id: 'editorial-kunming', title: '昆明公园与老街', detailMeta: '精选 · 一日游',
    description: '翠湖公园、昆明老街、建新园·传统过桥米线',
    schedule: ['上午：游览翠湖公园，再到附近的云南陆军讲武堂参观。', '中午：步行到昆明老街吃过桥米线。', '下午：从光华街逛到景星街，留时间喝茶。']
  }
];

export const ExploreScreen: React.FC<ExploreScreenProps> = ({
  onSelectPin,
  onOpenLogin,
  onSelectCollection,
  onPlanRoute
}) => {
  const [pins,setPins]=useState<ExploreMapPin[]>([]);
  const [collections,setCollections]=useState<ExploreCollectionItem[]>([]);
  const [placesState,setPlacesState]=useState<'loading'|'ready'|'failed'>('loading');
  const [collectionsState,setCollectionsState]=useState<'loading'|'ready'|'failed'>('loading');
  const [placesVersion,retryPlaces]=useState(0);
  const [collectionsVersion,retryCollections]=useState(0);
  useEffect(()=>{
    let active=true;
    setPlacesState('loading');
    void request<Array<{id:string; name:string; city_name:string; address:string; longitude:string; latitude:string}>>('/explore/places?size=100')
      .then(rows=>{
        if (!active) return;
        const region = (city:string) => /成都|乐山|阿坝|九寨|绵阳|甘孜/.test(city) ? '四川' : /昆明|丽江|大理|迪庆|保山|西双版纳/.test(city) ? '云南' : undefined;
        setPins(rows.map(row=>({id:row.id,title:row.name,cityName:row.city_name,description:row.address,longitude:Number(row.longitude),latitude:Number(row.latitude),region:region(row.city_name)})));
        setPlacesState('ready');
      }).catch(()=>{if(active)setPlacesState('failed');});
    return ()=>{active=false;};
  },[placesVersion]);

  useEffect(()=>{
    let active=true;
    setCollectionsState('loading');
    void request<Array<{id:string;nickname:string;item_count:number;items:string;entries?:ExploreCollectionItem['entries']}>>('/explore/collections?size=30')
      .then(rows=>{
        if (!active) return;
        setCollections(rows.map(row=>({id:row.id,title:row.nickname+'的收藏夹',detailMeta:row.item_count+' 条收藏',description:row.items,entries:row.entries})));
        setCollectionsState('ready');
      }).catch(()=>{if(active)setCollectionsState('failed');});
    return ()=>{active=false;};
  },[collectionsVersion]);
  const [showGuides, setShowGuides] = useState(false);
  // 搜索关键字
  const [searchKeyword, setSearchKeyword] = useState('');
  const [query, setQuery] = useState('');
  const [isSearchActive, setIsSearchActive] = useState(false);
  // 地区选择
  const [currentRegion, setCurrentRegion] = useState<string>('中国');
  const [isRegionMenuOpen, setIsRegionMenuOpen] = useState(false);
  // 当前选中的图钉（弹出浮层卡片）
  const [selectedPin, setSelectedPin] = useState<ExploreMapPin | null>(null);
  const [selectedRoute, setSelectedRoute] = useState<RecItem | null>(null);

  // 根据地区与搜索关键字过滤图钉
  const filteredPins = useMemo(() => {
    return pins.filter((pin) => {
      const matchRegion = currentRegion === '中国' 
        ? (pin.region !== '国际') 
        : (pin.region === currentRegion || pin.cityName.includes(currentRegion));
      if (!matchRegion) return false;
      if (!searchKeyword.trim()) return true;
      const kw = searchKeyword.trim().toLowerCase();
      return pin.title.toLowerCase().includes(kw) || 
             pin.cityName.toLowerCase().includes(kw);
    });
  }, [pins, currentRegion, searchKeyword]);

  const guideCollections = useMemo(() => {
    const curated = EDITORIAL_COLLECTIONS.map(collection=>({
      ...collection, entries:pins.filter(pin=>collection.description?.split('、').includes(pin.title))
        .map(pin=>({id:pin.id,type:'POI' as const,title:pin.title,city:pin.cityName}))
    }));
    return [...curated, ...collections];
  }, [collections, pins]);

  const handlePinClick = (pin: ExploreMapPin) => {
    setSelectedPin(pin);
    setQuery('');
    if(!pin.amapId) track('click','POI',pin.id,{source:'explore'});
  };

  const handleConfirmPlanPin = (pin: ExploreMapPin) => {
    if (onSelectPin) {
      onSelectPin(pin);
    }
  };

  async function saveMapInterest(pin: ExploreMapPin, kind:'favorite'|'subscription') {
    if (!Number.isFinite(pin.longitude) || !Number.isFinite(pin.latitude)) {
      throw new Error('暂时未读取到景点位置，请再试一次。');
    }
    const action = kind==='favorite' ? 'favorite' : 'subscribe';
    const saved = await request<{place_id:string}>(`/map-places/${action}`,'POST',{
      amap_id:pin.amapId,name:pin.title.slice(0,100),city:pin.cityName.slice(0,50),
      address:pin.description?.slice(0,255),longitude:pin.longitude,latitude:pin.latitude
    });
    if (kind==='favorite') track('favorite','POI',saved.place_id,{source:'explore'});
  }

  return (
    <div className="screen-explore-container">
      {(!showGuides && !selectedRoute) && <>
      {/* 顶部搜索与区域选择控件 */}
      <div className="explore-floating-controls">
        {!isSearchActive ? (
          <>
            <div className="region-dropdown-wrapper">
              <button
                type="button"
                className="pill-region-selector"
                onClick={() => setIsRegionMenuOpen(!isRegionMenuOpen)}
                aria-label="选择探索地区"
              >
                <span>{currentRegion}</span>
                <Icon name="chevron-down" size={14} className="down-caret" />
              </button>

              {isRegionMenuOpen && (
                <div className="region-dropdown-menu">
                  {REGION_OPTIONS.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      className={`region-menu-item ${currentRegion === item.label ? 'region-menu-item-active' : ''}`}
                      onClick={() => {
                        setCurrentRegion(item.label);
                        setIsRegionMenuOpen(false);
                        setSelectedPin(null);
                        setQuery('');
                      }}
                    >
                      <span>{item.label}</span>
                      {currentRegion === item.label && <Icon name="check" size={14} className="check-mark" />}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="explore-map-actions">
            <button type="button" className="pill-region-selector explore-guides-trigger" onClick={() => setShowGuides(true)}>
              <Icon name="compass" size={16} /> 推荐与收藏夹
            </button>
            <button
              type="button"
              className="pill-search-btn"
              aria-label="搜索探索目的地"
              onClick={() => setIsSearchActive(true)}
            >
              <Icon name="search" size={18} />
            </button>
            </div>
          </>
        ) : (
          <form className="explore-search-bar-inline" onSubmit={event=>{
            event.preventDefault();setQuery(searchKeyword.trim());setSelectedPin(null);
          }}>
            <input
              type="text"
              value={searchKeyword}
              onChange={(e) => {
                setSearchKeyword(e.target.value);
                setSelectedPin(null);
                setQuery('');
              }}
              placeholder="搜索景点或地点"
              className="explore-search-input"
              autoFocus
            />
            <button type="submit" className="btn-close-search" aria-label="搜索地点"><Icon name="search" size={16} /></button>
            <button type="button" className="btn-close-search" onClick={() => {
              setIsSearchActive(false); setSearchKeyword(''); setSelectedPin(null); setQuery('');
            }} aria-label="关闭搜索">
              <Icon name="close" size={16} />
            </button>
          </form>
        )}
      </div>

      <div className="explore-map-stage">
        <MapCanvas region={currentRegion} fallbackPins={filteredPins} query={query} onSelect={handlePinClick}
          onEnrich={pin=>setSelectedPin(current=>current?.amapId===pin.amapId ? pin : current)} />
        {/* 点击图钉弹出的详情微卡片 */}
        {selectedPin && (
          <div className="map-pin-popover-card">
            <div className="popover-card-header">
              <div className="popover-title-row">
                {selectedPin.cityName && <span className="popover-city-badge">{selectedPin.cityName}</span>}
                <h4 className="popover-pin-title">{selectedPin.title}</h4>
              </div>
              <button type="button" className="btn-close-popover" onClick={() => setSelectedPin(null)} aria-label="关闭地点详情">
                <Icon name="close" size={15} />
              </button>
            </div>

            {selectedPin.description && (
              <p className="popover-pin-desc">{selectedPin.description}</p>
            )}

            <InterestActions key={selectedPin.id} favorite={{ type:'POI', id:selectedPin.id, label:'收藏景点' }}
              subscription={{type:'POI',id:selectedPin.id,label:'订阅景点'}} onOpenLogin={onOpenLogin}
              saveInterest={selectedPin.amapId ? kind=>saveMapInterest(selectedPin,kind) : undefined} />
            <div className="popover-actions-row">
              <button
                type="button"
                className="btn-popover-plan-action"
                onClick={() => handleConfirmPlanPin(selectedPin)}
              >
                <span><Icon name="robot" size={15} /> 把这里加入行程规划</span>
                <Icon name="arrow-right" size={16} />
              </button>
            </div>
          </div>
        )}
      </div>
      </>}
      {selectedRoute && <ExploreRouteDetail item={selectedRoute} backLabel="返回推荐与收藏夹"
        onBack={()=>setSelectedRoute(null)} onOpenLogin={onOpenLogin} onPlan={onPlanRoute} />}
      {showGuides && !selectedRoute && <section className="explore-route-detail">
        <header className="explore-detail-toolbar">
          <div className="explore-guides-toolbar">
            <button type="button" className="route-button" onClick={()=>setShowGuides(false)}><Icon name="arrow-left" size={16} /> 返回地图</button>
            <h1>推荐与收藏夹</h1>
          </div>
        </header>
        <div className="explore-detail-content explore-guides-content">
          <RecSection layout="grid" onSelect={setSelectedRoute} />
        <div className="sheet-header-row">
          <h3 className="sheet-title">看看大家的收藏夹</h3>
        </div>
          <div className="sheet-collection-list" role="list">
            {placesState==='failed' && <p className="explore-section-status" role="alert">地点加载失败 <button type="button" onClick={()=>retryPlaces(n=>n+1)}>重试地点</button></p>}
            {collectionsState==='loading' && <p className="explore-section-status" role="status">正在加载公开收藏夹…</p>}
            {collectionsState==='failed' && <p className="explore-section-status" role="alert">公开收藏夹加载失败 <button type="button" onClick={()=>retryCollections(n=>n+1)}>重试收藏夹</button></p>}
            {guideCollections.map((item) => (
              <div key={item.id} role="listitem">
                <details className="sheet-collection-card">
                  <summary>
                    <span className="collection-card-left">
                      <span className="collection-card-name">{item.title}</span>
                      <span className="collection-card-meta">{item.detailMeta}</span>
                    </span>
                    <Icon name="chevron-down" size={15} className="collection-card-arrow" />
                  </summary>
                  <div className="collection-card-detail">
                    {item.schedule && <ol className="collection-schedule">{item.schedule.map(step=><li key={step}>{step}</li>)}</ol>}
                    {!item.schedule && !item.entries?.length && item.description && <p className="collection-card-desc">{item.description}</p>}
                    {Boolean(item.entries?.length) && <ul className="collection-entry-list">
                      {item.entries?.map(entry=><li key={`${entry.type}:${entry.id}`}>
                        <span>{entry.title}</span>
                        <InterestActions favorite={{type:entry.type,id:entry.id,label:entry.type==='POI'?'收藏地点':'收藏线路'}}
                          subscription={entry.type==='PRODUCT' ? {type:'PRODUCT',id:entry.id,label:'订阅线路'} :
                            entry.city ? {type:'CITY',id:entry.city,label:`订阅${entry.city}`} : undefined}
                          onOpenLogin={onOpenLogin} />
                      </li>)}
                    </ul>}
                    {onSelectCollection && <button type="button" className="route-button" onClick={() => onSelectCollection(item)}>
                      <Icon name="sparkles" size={16} /> 用这些地点规划行程
                    </button>}
                  </div>
                </details>
              </div>
            ))}
          </div>
        </div>
      </section>}
    </div>
  );
};
