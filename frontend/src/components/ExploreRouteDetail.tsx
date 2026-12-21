import { useEffect, useRef, useState } from 'react';
import { request } from '../lib/http';
import { Icon } from './Icon';
import { InterestActions } from './InterestActions';
import type { RecItem } from './RecSection';
import './ExploreRouteDetail.css';

const sampleSchedules: Record<string, string[]> = {
  '云南大理丽江5日沉浸风情游': [
    '抵达昆明。逛翠湖和昆明老街，在市区吃晚饭。',
    '从昆明前往丽江。下午逛大研古城，晚上在古城休息。',
    '上午逛束河古镇，下午去白沙古镇，留时间喝茶和拍照。',
    '从丽江前往大理。下午在洱海生态廊道散步，晚上逛大理古城。',
    '上午去喜洲古镇，在白族民居街区闲逛。下午从大理返程。'
  ],
  '川西川藏南线7日越野风光自驾': [
    '成都出发，经都江堰、映秀前往四姑娘山镇。抵达后休息，适应海拔。',
    '游览四姑娘山双桥沟，下午前往丹巴。',
    '上午游览丹巴甲居藏寨，下午经八美前往新都桥。',
    '从新都桥经雅江、理塘到香格里拉镇。预留足够的车程与休息时间。',
    '游览稻城亚丁，体力允许时走冲古寺一带，下午回镇上休息。',
    '从香格里拉镇经理塘、雅江返回新都桥，途中按路况安排休息。',
    '从新都桥经康定、泸定回成都。出发前确认道路通行和天气。'
  ],
  '云南腾冲银杏村4日温泉养生游': [
    '抵达腾冲。下午逛和顺古镇，沿老巷和水边散步。',
    '前往江东银杏村，步行参观古树和村落，下午回腾冲市区。',
    '上午游览腾冲热海，下午按个人情况选择温泉或自由休息。',
    '上午在市区或和顺补逛，午饭后前往车站或机场返程。'
  ]
};

type Route = {
  title: string;
  description?: string;
  default_days: number;
  destination: string;
  cover_image_url?: string | null;
};

export type RouteDetailItem = Pick<RecItem, 'itemId' | 'title' | 'coverUrl'>;

export function ExploreRouteDetail({ item, backLabel, onBack, onOpenLogin, onPlan }: {
  item: RouteDetailItem;
  backLabel: string;
  onBack: () => void;
  onOpenLogin?: () => void;
  onPlan?: (item: RouteDetailItem) => void;
}) {
  const [route, setRoute] = useState<Route>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const screen = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    screen.current?.scrollIntoView({ block: 'start' });
    heading.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void request<Route>(`/routes/${encodeURIComponent(item.itemId)}`, 'GET', undefined, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setRoute(result); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [item.itemId, attempt]);

  const title = route?.title ?? item.title;
  const schedule = sampleSchedules[title];
  const cover = route?.cover_image_url?.trim() || item.coverUrl;

  return (
    <section ref={screen} className="explore-route-detail route-detail" aria-labelledby="route-detail-title">
      <header className="explore-detail-toolbar">
        <div className="route-detail-toolbar-inner">
          <button type="button" className="route-button" onClick={onBack}>
            <Icon name="arrow-left" size={16} /> {backLabel}
          </button>
        </div>
      </header>
      <main className="route-detail-content">
        <div className={cover ? 'route-hero route-hero-with-cover' : 'route-hero'}>
          {cover && <img className="route-hero-cover" src={cover} alt="" />}
          <div className="route-hero-overview">
            <h1 id="route-detail-title" ref={heading} tabIndex={-1}>{title}</h1>
            {route && <div className="route-detail-meta">
              {route.destination && <span><Icon name="map-pin" size={16} />{route.destination}</span>}
              {route.default_days > 0 && <span><Icon name="calendar" size={16} />{route.default_days} 天</span>}
            </div>}
            {route?.description && <p>{route.description}</p>}
            {!route && <div className="route-detail-status" role="status">
              {failed ? <>暂时无法读取线路信息。 <button type="button" className="route-button" onClick={() => {
                setFailed(false);
                setAttempt(value => value + 1);
              }}>重试</button></> : '正在读取线路…'}
            </div>}
          </div>
        </div>
        {(schedule || route) && <section className="route-schedule" aria-labelledby="route-schedule-title">
          <h2 id="route-schedule-title"><Icon name="calendar" size={20} /> 参考行程</h2>
          {schedule ? <>
            <ol className="route-day-list">
              {schedule.map((day, index) => <li key={day}>
                <strong>第 {index + 1} 天</strong>
                <p>{day}</p>
              </li>)}
            </ol>
            <p className="route-reference-note">具体安排请以出行时确认的信息为准。</p>
          </> : <p className="route-reference-note">这条线路暂无每日安排。</p>}
        </section>}
        <footer className="route-detail-actions">
          <InterestActions favorite={{ type: 'PRODUCT', id: item.itemId, label: '收藏线路' }}
            subscription={{ type: 'PRODUCT', id: item.itemId, label: '订阅线路' }} onOpenLogin={onOpenLogin} />
          {onPlan && <button type="button" className="route-button route-plan-button" onClick={() => onPlan({ ...item, title })}>
            <Icon name="sparkles" size={18} /> 用这条线路规划行程 <Icon name="arrow-right" size={16} />
          </button>}
        </footer>
      </main>
    </section>
  );
}
