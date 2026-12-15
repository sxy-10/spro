import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { request } from '../api';
import { ADMIN_WEB_URL } from '../lib/config';
import { usePermission } from '../hooks/useAuth';
import { SeckillButton } from './SeckillButton';
import { Icon } from './Icon';

interface Session {
  route_id: string;
  route_title: string;
  title: string;
  travel_date: string;
  start_at: string | null;
  end_at: string | null;
  total_seats: number;
  sold_seats: number;
  remaining_seats: number;
  seckill_price_rmb: string | null;
  base_price_rmb: string | null;
  per_user_limit: number;
  /** 当前登录用户在这场已占用的名额（未登录为 0） */
  my_purchased?: number;
  /** 该场次对本人是否还能抢 */
  can_buy?: boolean;
  status: 'active' | 'not_started' | 'ended' | 'sold_out' | 'disabled';
  enabled: boolean;
}

interface SeckillZoneProps {
  routeId: string;
  travelDate: string;
  peopleCount: number;
  isLoggedIn?: boolean;
  onOpenLogin?: () => void;
  onSuccess?: (orderId: number | string) => void;
  onError?: (message: string) => void;
  onSoldOut?: () => void;
  /** 从全部场次里点“选这场”时，把线路和日期回填到预订表单 */
  onPickSession?: (routeId: string, travelDate: string) => void;
  /** 秒杀页顶部搜索：线路关键字 / 场次日期，不依赖下拉框 */
  searchText?: string;
  searchDate?: string;
  /** 秒杀下单联系人手机号，随预扣消息落到订单 */
  contactMobile?: string;
}

const STATUS_TEXT: Record<Session['status'], string> = {
  active: '进行中',
  not_started: '未开始',
  ended: '已结束',
  sold_out: '已售罄',
  disabled: '已关闭',
};

const timeText = (value: string | null | undefined): string => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
};

function countdownText(target: string | null): string {
  if (!target) return '';
  const diff = new Date(target).getTime() - Date.now();
  if (!Number.isFinite(diff) || diff <= 0) return '00:00:00';
  const total = Math.floor(diff / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

/**
 * S1 · C 端秒杀专区
 * 从 GET /seckill/sessions 读真实场次（价格、时间窗、剩余、每人限购），
 * 开抢前显示倒计时，到点自动重取；抢购仍交给 SeckillButton 走 Redis + MQ。
 */
export function SeckillZone({
  routeId,
  travelDate,
  peopleCount,
  isLoggedIn = true,
  onOpenLogin,
  onSuccess,
  onError,
  onSoldOut,
  onPickSession,
  searchText = '',
  searchDate = '',
  contactMobile = '',
}: SeckillZoneProps) {
  const [session, setSession] = useState<Session | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const refreshTimer = useRef<number | null>(null);
  // C 端没有管理屏，管理类操作全在 Web（java-web · agency-web）。
  // 这里只做一件事：给有「秒杀活动改」权限的账号在空态里补一条去中台的入口，
  // 游客看不到这条链接，仍是纯 C 端文案。
  const canManageSeckill = usePermission('seckill:activity:update');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      // 不加 mine=1：C 端秒杀专区展示全平台场次，super / 旅行社管理员 / 游客看到的列表一致。
      const data = await request<{ list: Session[]; total: number }>('/seckill/sessions');
      const list = data.list ?? [];
      setSessions(list);
      setSession(routeId && travelDate
        ? list.find((item) => String(item.route_id) === String(routeId) && item.travel_date === travelDate) ?? null
        : null);
    } catch (e) {
      setSessions([]);
      setSession(null);
      setError(e instanceof Error ? e.message : '秒杀场次加载失败');
    } finally {
      setLoading(false);
    }
  }, [routeId, travelDate]);

  useEffect(() => {
    void load();
    refreshTimer.current = window.setInterval(() => void load(), 15000);
    return () => {
      if (refreshTimer.current !== null) window.clearInterval(refreshTimer.current);
    };
  }, [load]);

  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // 到开抢时间单独补一次刷新，不能等 15 秒轮询；tick 只是为了让倒计时重渲染。
  useEffect(() => {
    if (!session?.start_at || session.status !== 'not_started') return;
    const diff = new Date(session.start_at).getTime() - Date.now();
    if (diff <= 0) {
      void load();
      return;
    }
    const timer = window.setTimeout(() => void load(), Math.min(diff + 800, 2147483647));
    return () => window.clearTimeout(timer);
  }, [session?.start_at, session?.status, load]);

  const countdown = useMemo(
    () => (session?.status === 'not_started' ? countdownText(session.start_at) : ''),
    [session?.status, session?.start_at, tick]
  );

  const visibleSessions = useMemo(() => {
    const keyword = searchText.trim().toLowerCase();
    return sessions.filter((item) => {
      if (searchDate && item.travel_date !== searchDate) return false;
      if (!keyword) return true;
      return `${item.title} ${item.route_title}`.toLowerCase().includes(keyword);
    });
  }, [sessions, searchText, searchDate]);

  const renderSessionList = () => {
    if (sessions.length === 0) {
      // 列表只取「出行日期 >= 今天且名额 > 0」的场次，历史上演示场次（12/01、12/08 之类）即使
      // 销售窗口没结束也不会出现在这里 —— 有管理权限的账号要把这层原因讲明白，别让人以为是没建。
      return (
        <div className="seckill-zone-card empty">
          {canManageSeckill ? (
            <>
              <span>当前没有可售的秒杀场次（还没新建，或场次出行日期都早于今天）。</span>
              <a
                className="seckill-zone-admin-link"
                href={`${ADMIN_WEB_URL}/agency/seckill`}
                target="_blank"
                rel="noreferrer"
              >
                去管理中台新建 →
              </a>
            </>
          ) : (
            <span>当前暂无可参与的秒杀活动。</span>
          )}
        </div>
      );
    }
    if (visibleSessions.length === 0) {
      return (
        <div className="seckill-zone-card empty">
          <span>没有匹配的秒杀场次，换一个线路关键字或日期试试。</span>
        </div>
      );
    }
    return (
      <div className="seckill-session-list">
        <div className="seckill-session-list-head">
          <strong>秒杀场次</strong>
          <span>共 {visibleSessions.length} 场，标注剩余名额</span>
        </div>
        {visibleSessions.map((item) => {
          const current = Boolean(routeId && travelDate
            && String(item.route_id) === String(routeId) && item.travel_date === travelDate);
          const price = item.seckill_price_rmb ?? item.base_price_rmb ?? '0';
          // 本人在这场的已购人数已达到限购 → 列表行也不能再写"可抢"，得标出已抢过。
          const mineUsed = (item.my_purchased ?? 0) >= item.per_user_limit;
          return (
            <button
              type="button"
              key={`${item.route_id}-${item.travel_date}`}
              className={`seckill-session-row ${current ? 'current' : ''} ${mineUsed ? 'is-used' : ''} status-${item.status}`}
              disabled={item.status === 'ended' || item.status === 'disabled'}
              onClick={() => onPickSession?.(String(item.route_id), item.travel_date)}
            >
              <div className="seckill-session-main">
                <span className="seckill-session-title">{item.title}</span>
                <span className="seckill-session-sub">
                  {item.travel_date} · {timeText(item.start_at)}–{timeText(item.end_at)}
                </span>
              </div>
              <div className="seckill-session-side">
                <span className="seckill-session-price">¥{price}</span>
                <span className={`seckill-session-stock ${item.status} ${mineUsed ? 'used' : ''}`}>
                  {item.status === 'sold_out' || item.remaining_seats <= 0
                    ? '售罄'
                    : mineUsed
                      ? `你已抢购 ${item.my_purchased} 人 · 不可再抢`
                      : item.status === 'not_started'
                        ? `剩 ${item.remaining_seats} 席 · 未开始`
                        : item.status === 'active'
                          ? `剩 ${item.remaining_seats} 席 · 可抢`
                          : STATUS_TEXT[item.status]}
                </span>
              </div>
            </button>
          );
        })}
      </div>
    );
  };

  if (loading && !session && sessions.length === 0) {
    return <div className="seckill-zone-card empty">秒杀场次加载中…</div>;
  }

  if (error) {
    return (
      <div className="seckill-zone-card empty error">
        <span>{error}</span>
        <button type="button" className="seckill-zone-retry" onClick={() => void load()}>重试</button>
      </div>
    );
  }

  // 还没选线路/日期：直接展示全部场次，点一场就回填表单。
  if (!routeId || !travelDate) {
    return (
      <div className="seckill-zone-card">
        <div className="seckill-zone-empty-tip">先看全部场次，点“有余位”的场次会自动填入线路和日期。</div>
        {renderSessionList()}
      </div>
    );
  }

  if (!session) {
    return (
      <div className="seckill-zone-card">
        <div className="seckill-zone-empty-tip">当前线路在 {travelDate} 没有秒杀场次，可换一场：</div>
        {renderSessionList()}
      </div>
    );
  }

  const price = session.seckill_price_rmb ?? session.base_price_rmb ?? '0';
  const overLimit = peopleCount > session.per_user_limit;
  const mobileValid = /^1[3-9]\d{9}$/.test(contactMobile);
  // 本人在这场已经用满限购（默认每人限购 1 人）→ 按钮直接锁成"已抢购"，不让点进去再被后端 409。
  const alreadyBought = (session.my_purchased ?? 0) >= session.per_user_limit;
  const sellable = session.status === 'active' && session.remaining_seats >= peopleCount
    && !overLimit && mobileValid && !alreadyBought;

  return (
    <div className={`seckill-zone-card status-${session.status}`}>
      <div className="seckill-zone-head">
        <div>
          <div className="seckill-zone-title">
            <span className="badge-pulsing-red">LIVE</span>
            <strong>{session.title}</strong>
          </div>
          <div className="seckill-zone-sub">
            {session.travel_date} · {timeText(session.start_at)}–{timeText(session.end_at)}
          </div>
        </div>
        <span className={`seckill-status-pill ${session.status}`}>{STATUS_TEXT[session.status]}</span>
      </div>

      <div className="seckill-zone-metrics">
        <div>
          <span className="metric-label">秒杀价</span>
          <span className="metric-value price">¥{price}<small>/人</small></span>
          {session.seckill_price_rmb && session.base_price_rmb && (
            <span className="metric-strike">原价 ¥{session.base_price_rmb}</span>
          )}
        </div>
        <div>
          <span className="metric-label">剩余名额</span>
          <span className="metric-value">{session.remaining_seats}<small> / {session.total_seats}</small></span>
        </div>
        <div>
          <span className="metric-label">每人限购</span>
          <span className="metric-value">{session.per_user_limit}<small> 人</small></span>
        </div>
        <div>
          <span className="metric-label">{session.status === 'not_started' ? '距开抢' : '状态'}</span>
          <span className="metric-value">
            {session.status === 'not_started' ? countdown : STATUS_TEXT[session.status]}
          </span>
        </div>
      </div>

      {alreadyBought && (
        <div className="seckill-zone-warn">
          本场你已抢购 {session.my_purchased} 人，每人限购 {session.per_user_limit} 人，当前账号不可再选购。
        </div>
      )}
      {overLimit && (
        <div className="seckill-zone-warn">该场次每人限购 {session.per_user_limit} 人，请减少出行人数。</div>
      )}
      {!mobileValid && (
        <div className="seckill-zone-warn">请先在上方填写 11 位联系手机号，秒杀订单需要它接收出票短信。</div>
      )}

      {session.status === 'not_started' && (
        alreadyBought ? (
          <button type="button" className="seckill-action-button status-sold_out" disabled>
            已抢购 {session.my_purchased} 人 · 本场限购 {session.per_user_limit} 人已用满
          </button>
        ) : (
          <SeckillButton
            routeId={routeId}
            travelDate={travelDate}
            peopleCount={peopleCount}
            contactMobile={contactMobile}
            targetStartTime={session.start_at}
            isLoggedIn={isLoggedIn}
            onOpenLogin={onOpenLogin}
            disabled={overLimit || !mobileValid}
            priceText={`¥${price}`}
            onSuccess={(orderId) => { void load(); onSuccess?.(orderId); }}
            onError={onError}
            onSoldOut={() => { void load(); onSoldOut?.(); }}
          />
        )
      )}

      {session.status === 'active' && (
        alreadyBought ? (
          <button type="button" className="seckill-action-button status-sold_out" disabled>
            已抢购 {session.my_purchased} 人 · 本场限购 {session.per_user_limit} 人已用满，不可再抢
          </button>
        ) : (
          <SeckillButton
            routeId={routeId}
            travelDate={travelDate}
            peopleCount={peopleCount}
            contactMobile={contactMobile}
            isLoggedIn={isLoggedIn}
            onOpenLogin={onOpenLogin}
            disabled={!sellable}
            priceText={`¥${price}`}
            onSuccess={(orderId) => { void load(); onSuccess?.(orderId); }}
            onError={onError}
            onSoldOut={() => { void load(); onSoldOut?.(); }}
          />
        )
      )}

      {session.status !== 'active' && session.status !== 'not_started' && (
        <button type="button" className="seckill-action-button status-sold_out" disabled>
          {session.status === 'sold_out' ? '已售罄（名额已抢完）' : session.status === 'ended' ? '本场秒杀已结束' : '本场秒杀已关闭'}
        </button>
      )}

      <p className="seckill-zone-foot">
        <Icon name="flame" size={13} /> 价格和余位以当前场次为准。
      </p>

      {renderSessionList()}
    </div>
  );
}

export default SeckillZone;
