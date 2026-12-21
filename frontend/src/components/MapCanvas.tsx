import { useEffect, useRef, useState } from 'react';
import { loadAMap, mapPlace, readMapConfig, searchAMap, type AMapApi, type Location, type MapInstance } from '../lib/amap';
import type { ExploreMapPin } from '../types';

const REGIONS: Record<string, {center:Location;zoom:number}> = {
  '中国': {center:[104.0665,30.5723],zoom:11},
  '四川': {center:[103.9,30.6],zoom:10},
  '云南': {center:[102.718,25.04],zoom:10},
  '国际': {center:[105,32],zoom:3}
};

interface Props {
  region: string;
  fallbackPins: ExploreMapPin[];
  query: string;
  onSelect: (pin: ExploreMapPin) => void;
  onEnrich: (pin: ExploreMapPin) => void;
}

export function MapCanvas({region,fallbackPins,query,onSelect,onEnrich}:Props) {
  const container=useRef<HTMLDivElement>(null);
  const map=useRef<MapInstance>();
  const selection=useRef({onSelect,onEnrich});
  selection.current={onSelect,onEnrich};
  const [online,setOnline]=useState(navigator.onLine);
  const [failed,setFailed]=useState(false);
  const [retry,setRetry]=useState(0);
  const [mapConfig,setMapConfig]=useState<Awaited<ReturnType<typeof readMapConfig>>>();
  const [sdk,setSdk]=useState<AMapApi>();
  const [results,setResults]=useState<ExploreMapPin[]>();
  const [searchFailed,setSearchFailed]=useState(false);

  useEffect(()=>{
    const controller=new AbortController();
    void readMapConfig(controller.signal).then(config=>{
      if (!controller.signal.aborted) setMapConfig(config);
    });
    return ()=>controller.abort();
  },[]);

  useEffect(()=>{
    const update=()=>{setOnline(navigator.onLine);if(navigator.onLine)setFailed(false);};
    window.addEventListener('online',update);
    window.addEventListener('offline',update);
    return ()=>{window.removeEventListener('online',update);window.removeEventListener('offline',update);};
  },[]);

  useEffect(()=>{
    if (!mapConfig?.key || !online || !container.current) return;
    const element=container.current;
    let active=true;
    let view:MapInstance | undefined;
    void loadAMap(mapConfig).then(api=>{
      if(!active) return;
      view=new api.Map(element,{
        ...REGIONS['中国'],viewMode:'2D',isHotspot:true,features:['bg','road','building','point']
      });
      map.current=view;
      view.on('hotspotclick',place=>{
        const pin=mapPlace(place);
        if(!pin?.amapId) return;
        selection.current.onSelect(pin);
        void searchAMap(api,pin.amapId,'getDetails').then(places=>{
          const detail=places.find(item=>item.amapId===pin.amapId);
          if(active && detail) selection.current.onEnrich({...detail,
            longitude:detail.longitude ?? pin.longitude,latitude:detail.latitude ?? pin.latitude});
        }).catch(()=>{});
      });
      setSdk(api);
    }).catch(()=>{if(active)setFailed(true);});
    return ()=>{
      active=false;
      if (map.current===view) map.current=undefined;
      view?.destroy();
      setSdk(undefined);
    };
  },[mapConfig,online,retry]);

  useEffect(()=>{
    const target=REGIONS[region] ?? REGIONS['中国'];
    map.current?.setZoomAndCenter(target.zoom,target.center);
  },[sdk,region]);

  useEffect(()=>{
    setResults(undefined);setSearchFailed(false);
    if(!query || !sdk) return;
    let active=true;
    const city=region==='四川' || region==='云南' ? `${region}省` : undefined;
    void searchAMap(sdk,query,'search',city).then(places=>{
      if(active)setResults(places);
    }).catch(()=>{if(active)setSearchFailed(true);});
    return ()=>{active=false;};
  },[query,sdk,region]);

  const fallback=!online || Boolean(mapConfig && !mapConfig.key) || failed;
  return <>
    <div ref={container} className="explore-sdk-map" aria-label="高德地图" hidden={fallback} />
    {fallback ? <div className="explore-place-list">
      <p role="status">暂时无法显示地图。</p>
      {failed && online && <button type="button" onClick={()=>{setFailed(false);setRetry(n=>n+1);}}>重试地图</button>}
      {fallbackPins.map(pin=><button key={pin.id} className="order-btn" type="button" onClick={()=>onSelect(pin)}>{pin.title} · {pin.cityName}</button>)}
    </div> : query && <section className="explore-map-search-results" aria-label="景点搜索结果">
      {searchFailed ? <p role="alert">暂时无法搜索地点。</p> : !results ? <p role="status">正在搜索地点…</p> :
        results.length===0 ? <p>没有找到匹配的地点。</p> : results.map(pin=>
          <button type="button" key={pin.id} onClick={()=>{
            if(pin.longitude!==undefined && pin.latitude!==undefined)map.current?.setZoomAndCenter(16,[pin.longitude,pin.latitude]);
            onSelect(pin);
          }}>{pin.title}{pin.cityName && ` · ${pin.cityName}`}</button>
        )}
    </section>}
  </>;
}
