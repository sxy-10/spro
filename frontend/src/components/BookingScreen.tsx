import { useEffect, useState } from 'react';
import { request } from '../api';
import { SeckillZone } from './SeckillZone';
import { BookingRouteSelect } from './BookingRouteSelect';
import { InterestActions } from './InterestActions';
import { track } from '../lib/track';
import { PaySheet, type PayableOrder } from './PaySheet';
import { Icon } from './Icon';

interface BookingScreenProps {
  defaultMobile?: string;
  isLoggedIn?: boolean;
  onOpenLogin?: () => void;
}

export function BookingScreen({ defaultMobile = '', isLoggedIn = true, onOpenLogin }: BookingScreenProps) {
  const [bookingMode, setBookingMode] = useState<'normal' | 'seckill'>('normal');
  const [routes, setRoutes] = useState<any[]>([]);
  const [routeId, setRouteId] = useState('');
  const [date, setDate] = useState('');
  const [people, setPeople] = useState(1);
  const [mobile, setMobile] = useState(defaultMobile);
  const [stock, setStock] = useState<{ total_seats: number; available_seats: number; is_sellable: boolean } | null>(null);
  const [stockLoading, setStockLoading] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // 秒杀页不用下拉框：线路关键字 + 场次日期做过滤，下面直接列全部场次。
  const [seckillSearch, setSeckillSearch] = useState('');
  const [seckillDate, setSeckillDate] = useState('');
  // S1：下单成功后立刻进入支付弹层，而不是只弹一句"请尽快支付"
  const [payTarget, setPayTarget] = useState<PayableOrder | null>(null);

  useEffect(() => {
    let active = true;
    request('/routes?mine=1')
      .then((data) => {
        if (active) setRoutes(data.list || []);
      })
      .catch((e) => {
        if (active) setMessage({ type: 'error', text: e.message });
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    setStock(null);
    setMessage(null);
    if (routeId && date) {
      setStockLoading(true);
      request(`/routes/${routeId}/stock?travel_date=${encodeURIComponent(date)}`)
        .then((data) => {
          if (active) setStock(data);
        })
        .catch((e) => {
          if (active) setMessage({ type: 'error', text: e.message });
        })
        .finally(() => {
          if (active) setStockLoading(false);
        });
    }
    return () => {
      active = false;
    };
  }, [routeId, date]);

  const selectedRoute = routes.find((r) => String(r.route_id || r.id) === String(routeId));
  const totalEstimatedPrice = selectedRoute?.base_price_rmb
    ? (Number(selectedRoute.base_price_rmb) * people).toFixed(2)
    : null;

  const minDate = new Date(Date.now() + 8 * 3600 * 1000).toISOString().split('T')[0];

  /** 打开支付弹层：金额以服务端详情为准（秒杀单的路由回执里没有金额） */
  const openPayForOrder = async (orderId: string, fallbackAmount?: string) => {
    const title = `${routes.find((r) => String(r.route_id ?? r.id) === String(routeId))?.title ?? '出行线路'} · ${date || '待定日期'} · ${people}人`;
    let amount = fallbackAmount ? String(fallbackAmount) : '';
    try {
      const detail = await request(`/orders/${orderId}`);
      amount = String(detail.amount);
    } catch {
      // 详情取不到时用回执金额兜底；两者都没有就让用户去「我的订单」确认
    }
    setPayTarget({ orderId, orderNo: orderId, routeId, amount: amount || '—', title });
  };

  const book = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const latest = await request(`/routes/${routeId}/stock?travel_date=${encodeURIComponent(date)}`);
      setStock(latest);
      if (!latest.is_sellable || latest.available_seats < people) {
        throw new Error('该日期余位不足，请更换出行日期或减少人数');
      }
      const order = await request('/orders', 'POST', {
        route_id: routeId,
        travel_date: date,
        people_count: people,
        contact_mobile: mobile
      });
      track('order','PRODUCT',routeId,{action:'create',source:'booking'});
      setMessage({
        type: 'success',
        text: `🎉 订单 #${order.order_id} 创建成功，金额 ¥${order.amount}，请在 15 分钟内完成支付。`
      });
      await openPayForOrder(String(order.order_id), order.amount);
      setStock(await request(`/routes/${routeId}/stock?travel_date=${encodeURIComponent(date)}`));
    } catch (e) {
      setMessage({ type: 'error', text: e instanceof Error ? e.message : '预订失败，请稍后重试' });
    } finally {
      setBusy(false);
    }
  };

  const isSubmittable =
    !busy &&
    Boolean(routeId) &&
    Boolean(date) &&
    /^1[3-9]\d{9}$/.test(mobile) &&
    people >= 1 &&
    Boolean(stock?.is_sellable) &&
    Number(stock?.available_seats ?? 0) >= people;

  return (
    <div className="profile-booking-card">
      <div className="booking-card-header">
        <div className="booking-header-title-box">
          <span className="booking-header-icon" aria-hidden="true"><Icon name="ticket" size={18} /></span>
          <h3 className="booking-card-title">出行线路快速预订</h3>
        </div>
        <div className="booking-header-actions">
          {bookingMode === 'normal' && (stockLoading ? (
            <span className="booking-stock-pill checking">余位查询中…</span>
          ) : stock ? (
            stock.is_sellable && stock.available_seats >= people ? (
              <span className="booking-stock-pill available">剩余 {stock.available_seats} 席</span>
            ) : (
              <span className="booking-stock-pill soldout">
                {stock.available_seats === 0 ? '已售罄' : `余位不足(${stock.available_seats}席)`}
              </span>
            )
          ) : null)}
        </div>
      </div>

      {/* 预订模式切换 Tab：常规预订 vs 限时秒杀 */}
      <div className="booking-mode-toggle-bar">
        <button
          type="button"
          className={`mode-toggle-btn ${bookingMode === 'normal' ? 'active' : ''}`}
          onClick={() => { setBookingMode('normal'); setMessage(null); }}
        >
          <span><Icon name="ticket" size={15} /> 常规预订</span>
        </button>
        <button
          type="button"
          className={`mode-toggle-btn seckill-mode ${bookingMode === 'seckill' ? 'active' : ''}`}
          onClick={() => { setBookingMode('seckill'); setPeople(1); setMessage(null); }}
        >
          <span className="flash-flame"><Icon name="flame" size={16} /></span>
          <span>限时秒杀专区</span>
          <span className="badge-discount-mini">3折起</span>
        </button>
      </div>

      <form className="booking-form" onSubmit={(e) => {
        e.preventDefault();
        if (bookingMode === 'normal') void book();
      }}>
        {bookingMode === 'normal' ? (
          <>
            <div className="booking-field">
              <label className="booking-label">
                <span>选择旅游路线</span>
                {selectedRoute?.destination && (
                  <span className="booking-label-hint">{selectedRoute.destination} · {selectedRoute.default_days}天</span>
                )}
              </label>
              <div className="booking-select-shell">
                <BookingRouteSelect
                  routes={routes}
                  value={routeId}
                  disabled={busy}
                  onChange={(nextRouteId) => {setRouteId(nextRouteId);track('click','PRODUCT',nextRouteId,{source:'booking'});}}
                />
              </div>
              {selectedRoute && <InterestActions key={routeId}
                favorite={{type:'PRODUCT',id:routeId,label:'收藏线路'}}
                subscription={{type:'PRODUCT',id:routeId,label:'订阅线路'}} onOpenLogin={onOpenLogin} />}
            </div>

            <div className="booking-row-2col">
              <div className="booking-field">
                <label className="booking-label">出行日期</label>
                <input
                  className="booking-input"
                  required
                  disabled={busy}
                  type="date"
                  min={minDate}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
              </div>
              <div className="booking-field">
                <label className="booking-label">出行人数</label>
                <input
                  className="booking-input"
                  required
                  disabled={busy}
                  type="number"
                  min={1}
                  max={50}
                  value={people}
                  onChange={(e) => setPeople(Math.max(1, Number(e.target.value)))}
                />
              </div>
            </div>

            <div className="booking-field">
              <label className="booking-label">联系手机号</label>
              <input
                className="booking-input"
                required
                disabled={busy}
                type="tel"
                inputMode="numeric"
                maxLength={11}
                placeholder="接收行程订单短信"
                value={mobile}
                onChange={(e) => setMobile(e.target.value.replace(/\D/g, '').slice(0, 11))}
              />
            </div>

            {totalEstimatedPrice && (
              <div className="booking-summary-banner">
                <div className="booking-summary-left">
                  <span className="booking-summary-label">预计应付总额</span>
                  <span className="booking-summary-sub">{people} 位旅客 · 包含交通与门票</span>
                </div>
                <span className="booking-summary-price">¥{totalEstimatedPrice}</span>
              </div>
            )}

            {message && (
              <div className={`booking-alert-box ${message.type}`} role="status">
                {message.text}
              </div>
            )}

            <button className="booking-submit-button" disabled={!isSubmittable} type="submit">
              {busy ? '正在锁定名额…' : '立即提交预订'}
            </button>
          </>
        ) : (
          <>
            <div className="seckill-search-panel">
              <div className="seckill-search-field">
                <span className="seckill-search-icon" aria-hidden="true"><Icon name="search" size={15} /></span>
                <input
                  className="seckill-search-input"
                  type="search"
                  placeholder="搜索线路名称，如 荔波 / 大理"
                  value={seckillSearch}
                  onChange={(e) => setSeckillSearch(e.target.value)}
                />
              </div>
              <div className="seckill-search-field date">
                <span className="seckill-search-icon" aria-hidden="true"><Icon name="calendar" size={15} /></span>
                <input
                  className="seckill-search-input"
                  type="date"
                  min={minDate}
                  value={seckillDate}
                  onChange={(e) => setSeckillDate(e.target.value)}
                />
              </div>
              {(seckillSearch || seckillDate) && (
                <button
                  type="button"
                  className="seckill-search-clear"
                  onClick={() => { setSeckillSearch(''); setSeckillDate(''); }}
                >
                  清空
                </button>
              )}
            </div>

            <div className="booking-row-2col">
              <div className="booking-field">
                <label className="booking-label">出行人数 <span className="booking-label-hint">秒杀固定 1 人，不可修改</span></label>
                <input
                  className="booking-input"
                  type="number"
                  min={1}
                  max={1}
                  value={1}
                  disabled
                  readOnly
                />
              </div>
              <div className="booking-field">
                <label className="booking-label">联系手机号</label>
                <input
                  className="booking-input"
                  required
                  type="tel"
                  inputMode="numeric"
                  maxLength={11}
                  placeholder="接收秒杀出票短信"
                  value={mobile}
                  onChange={(e) => setMobile(e.target.value.replace(/\D/g, '').slice(0, 11))}
                />
              </div>
            </div>

            <SeckillZone
              routeId={routeId}
              travelDate={date}
              peopleCount={1}
              contactMobile={mobile}
              searchText={seckillSearch}
              searchDate={seckillDate}
              isLoggedIn={isLoggedIn}
              onOpenLogin={onOpenLogin}
              onSuccess={(orderId) => {
                setMessage({
                  type: 'success',
                  text: `抢购成功！请在「我的订单」查看订单 #${orderId} 并完成支付。`
                });
                void openPayForOrder(String(orderId));
              }}
              onError={(err) => setMessage({ type: 'error', text: err })}
              onSoldOut={() => setMessage({ type: 'error', text: '⚡ 该路线在所选日期的秒杀名额已售罄 (Sold Out)！' })}
              onPickSession={(selectedRouteId, selectedDate) => {
                setRouteId(selectedRouteId);
                setDate(selectedDate);
                setMessage(null);
              }}
            />

            {message && (
              <div className={`booking-alert-box ${message.type}`} role="status">
                {message.text}
              </div>
            )}
          </>
        )}
      </form>

      {/* S1：下单成功 → 支付确认 → 结果轮询，与「我的订单」页共用同一个弹层 */}
      <PaySheet
        isOpen={Boolean(payTarget)}
        order={payTarget}
        onClose={() => setPayTarget(null)}
        onPaid={() => {
          setMessage({ type: 'success', text: '✅ 支付成功，名额已锁定，可在「我的 → 我的订单」查看详情。' });
          if (routeId && date) {
            request(`/routes/${routeId}/stock?travel_date=${encodeURIComponent(date)}`)
              .then(setStock)
              .catch(() => undefined);
          }
        }}
      />
    </div>
  );
}
