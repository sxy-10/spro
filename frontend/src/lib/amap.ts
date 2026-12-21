import type { ExploreMapPin } from '../types';

export type Location = [number,number];
type LngLat = Location | {lng?:number;lat?:number;getLng?:()=>number;getLat?:()=>number};
export interface AMapPlace {
  id?: string;
  name?: string;
  lnglat?: LngLat;
  location?: LngLat;
  address?: string;
  cityname?: string;
  pname?: string;
}
export interface MapInstance {
  on(name:'hotspotclick',callback:(place:AMapPlace)=>void):void;
  setZoomAndCenter(zoom:number,center:Location):void;
  destroy(): void;
}
type SearchCallback = (status:string,result:{poiList?:{pois?:AMapPlace[]}} | string)=>void;
export interface PlaceSearch {
  search(query:string,callback:SearchCallback):void;
  getDetails(id:string,callback:SearchCallback):void;
}
export interface AMapApi {
  Map: new (container:HTMLElement, options:{center:Location;zoom:number;viewMode:'2D';isHotspot:boolean;features:string[]}) => MapInstance;
  PlaceSearch?: new (options:{pageSize:number;citylimit:boolean;city?:string})=>PlaceSearch;
  plugin(name:string,callback:()=>void):void;
}

export function mapPlace(place:AMapPlace):ExploreMapPin | null {
  if (!place.id || !place.name) return null;
  const position = place.location ?? place.lnglat;
  const [longitude,latitude] = Array.isArray(position) ? position :
    [position?.getLng?.() ?? position?.lng,position?.getLat?.() ?? position?.lat];
  const city = [place.cityname,place.pname].find(value=>typeof value==='string' && value.trim()) ?? '';
  return {
    id:place.id,amapId:place.id,title:place.name,cityName:city,longitude,latitude,
    description:typeof place.address==='string' ? place.address : undefined
  };
}

export function searchAMap(sdk:AMapApi, value:string, mode:'search'|'getDetails', city?:string):Promise<ExploreMapPin[]> {
  return new Promise((resolve,reject)=>{
    const timer=window.setTimeout(()=>reject(new Error('地点查询超时')),6000);
    sdk.plugin('AMap.PlaceSearch',()=>{
      if (!sdk.PlaceSearch) {
        window.clearTimeout(timer);
        reject(new Error('暂时无法查询地点'));
        return;
      }
      const search=new sdk.PlaceSearch({pageSize:8,citylimit:Boolean(city),city});
      search[mode](value,(status,result)=>{
        window.clearTimeout(timer);
        if (status==='no_data') {resolve([]);return;}
        if (status!=='complete' || typeof result==='string') {reject(new Error('暂时无法查询地点'));return;}
        resolve((result.poiList?.pois ?? []).map(mapPlace).filter((pin):pin is ExploreMapPin=>Boolean(pin)));
      });
    });
  });
}
type MapWindow=Window & { AMap?:AMapApi; _AMapSecurityConfig?:{securityJsCode:string} };
let pending:Promise<AMapApi>|undefined;
type MapConfig={key?:string;security?:string};
export async function readMapConfig(signal?:AbortSignal):Promise<MapConfig> {
  const bundled={key:import.meta.env.VITE_AMAP_KEY?.trim(),security:import.meta.env.VITE_AMAP_SECURITY_CODE?.trim()};
  if (bundled.key) return bundled;
  try {
    const response=await fetch('/web-map-config.json',{cache:'no-store',signal});
    if (!response.ok) return bundled;
    const config:MapConfig|null=await response.json();
    return {
      key:typeof config?.key==='string' ? config.key.trim() : undefined,
      security:typeof config?.security==='string' ? config.security.trim() : undefined
    };
  } catch {
    return bundled;
  }
}

export function loadAMap({key,security}:MapConfig):Promise<AMapApi> {
  if (!key) return Promise.reject(new Error('地图服务未配置'));
  if (!navigator.onLine) return Promise.reject(new Error('当前离线'));
  if (pending) return pending;
  const host=window as MapWindow;
  pending=new Promise<AMapApi>((resolve,reject)=>{
    if (security) host._AMapSecurityConfig={securityJsCode:security};
    const script=document.createElement('script');
    script.async=true;
    script.src=`https://webapi.amap.com/maps?v=2.0&key=${encodeURIComponent(key)}`;
    const timer=window.setTimeout(()=>fail(),8000);
    function fail() {
      window.clearTimeout(timer);
      script.remove();
      reject(new Error('高德地图加载失败'));
    }
    script.onerror=fail;
    script.onload=()=>{
      const sdk=host.AMap;
      if (!sdk) { fail(); return; }
      window.clearTimeout(timer);
      resolve(sdk);
    };
    document.head.appendChild(script);
  }).catch(error=>{pending=undefined;throw error;});
  return pending;
}
