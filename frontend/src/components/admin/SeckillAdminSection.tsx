import { useCallback, useEffect, useMemo, useState } from 'react';
import { request } from '../../api';
import { AuthPermission } from '../AuthPermission';
import { Icon } from '../Icon';

interface RouteOption {
  id: string;
  title: string;
  base_price_rmb: string;
}

interface SeckillSession {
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
  status: 'active' | 'not_started' | 'ended' | 'sold_out' | 'disabled';
  enabled: boolean;
}

const STATUS_TEXT: Record<SeckillSession['status'], string> = {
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

function dateAfter(days: number): string {
  const value = new Date();
  value.setDate(value.getDate() + days);
  return value.toISOString().slice(0, 10);
}

interface SeckillForm {
  routeId: string;
  travelDate: string;
  totalSeats: number;
  price: string;
  perUserLimit: number;
  startTime: string;
  endTime: string;
  title: string;
}

const emptyForm = (): SeckillForm => ({
  routeId: '',
  travelDate: dateAfter(1),
  totalSeats: 20,
  price: '',
  perUserLimit: 1,
  startTime: '09:00',
  endTime: '21:00',
  title: ''
});

/** 秒杀活动管理：选择线路 + 日期，新建/编辑/关闭场次。 */
export function SeckillAdminSection() {
  const [routes, setRoutes] = useState<RouteOption[]>([]);
  const [sessions, setSessions] = useState<SeckillSession[]>([]);
  const [form, setForm] = useState<SeckillForm | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [routeData, sessionData] = await Promise.all([
        request<{ list: RouteOption[] }>('/admin/routes?size=100&sort=-created_at'),
        request<{ list: SeckillSession[] }>('/admin/seckill/sessions')
      ]);
      setRoutes(routeData.list ?? []);
      setSessions(sessionData.list ?? []);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '秒杀活动加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const selectedRoute = useMemo(
    () => routes.find((item) => String(item.id) === String(form?.routeId)),
    [routes, form?.routeId]
  );

  const submit = async () => {
    if (!form) return;
    if (!form.routeId) { setMessage('请先选择线路'); return; }
    setBusy(true);
    setMessage('');
    try {
      const startAt = new Date(`${form.travelDate}T${form.startTime}:00+08:00`).toISOString();
      const endAt = new Date(`${form.travelDate}T${form.endTime}:00+08:00`).toISOString();
      await request(`/admin/seckill/sessions/${form.routeId}/${form.travelDate}`, 'PUT', {
        seckill_total_seats: Number(form.totalSeats),
        seckill_price_rmb: form.price ? Number(form.price) : null,
        seckill_start_at: startAt,
        seckill_end_at: endAt,
        seckill_enabled: true,
        seckill_per_user_limit: Number(form.perUserLimit),
        seckill_title: form.title.trim() || null
      });
      setForm(null);
      await load();
      setMessage('秒杀场次已保存，C 端刷新即可看到');
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '保存秒杀场次失败');
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (session: SeckillSession) => {
    setBusy(true);
    setMessage('');
    try {
      await request(`/admin/seckill/sessions/${session.route_id}/${session.travel_date}`, 'PUT', {
        seckill_total_seats: session.total_seats,
        seckill_price_rmb: session.seckill_price_rmb ? Number(session.seckill_price_rmb) : null,
        seckill_start_at: session.start_at,
        seckill_end_at: session.end_at,
        seckill_enabled: !session.enabled,
        seckill_per_user_limit: session.per_user_limit,
        seckill_title: session.title
      });
      await load();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="admin-section-block">
      <div className="section-title-row">
        <h3 className="section-title">秒杀活动管理</h3>
        <AuthPermission code="seckill:activity:update">
          <button type="button" className="btn-section-action" onClick={() => setForm(emptyForm())}>
            + 新建秒杀场次
          </button>
        </AuthPermission>
      </div>

      {form && (
        <div className="admin-inline-form">
          <div className="admin-form-grid">
            <label className="admin-form-wide">
              线路
              <select value={form.routeId} onChange={(e) => setForm({ ...form, routeId: e.target.value })}>
                <option value="">请选择线路</option>
                {routes.map((route) => (
                  <option key={route.id} value={route.id}>{route.title}（原价 ¥{route.base_price_rmb}）</option>
                ))}
              </select>
            </label>
            <label>
              场次日期
              <input type="date" min={dateAfter(0)} value={form.travelDate} onChange={(e) => setForm({ ...form, travelDate: e.target.value })} />
            </label>
            <label>
              秒杀名额
              <input type="number" min={1} max={99999} value={form.totalSeats} onChange={(e) => setForm({ ...form, totalSeats: Number(e.target.value) })} />
            </label>
            <label>
              秒杀价（元/人）
              <input type="number" min={0.01} step="0.01" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} placeholder={selectedRoute?.base_price_rmb ?? '199.00'} />
            </label>
            <label>
              每人限购
              <input type="number" min={1} max={10} value={form.perUserLimit} onChange={(e) => setForm({ ...form, perUserLimit: Number(e.target.value) })} />
            </label>
            <label>
              开始时间
              <input type="time" value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} />
            </label>
            <label>
              结束时间
              <input type="time" value={form.endTime} onChange={(e) => setForm({ ...form, endTime: e.target.value })} />
            </label>
            <label className="admin-form-wide">
              活动标题
              <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="留空自动用线路名" />
            </label>
          </div>
          <div className="admin-form-actions">
            <button type="button" className="btn-section-action" disabled={busy} onClick={() => void submit()}>
              {busy ? '保存中…' : '保存场次'}
            </button>
            <button type="button" className="btn-status-pill-outline" onClick={() => setForm(null)}>取消</button>
          </div>
        </div>
      )}

      {message && <div className="admin-inline-message">{message}</div>}

      <div className="admin-item-cards-list">
        {loading && sessions.length === 0 && <div className="admin-inline-message">秒杀场次加载中…</div>}
        {sessions.map((session) => (
          <div key={`${session.route_id}-${session.travel_date}`} className="admin-entity-card seckill-admin-card">
            <div className="entity-card-content">
              <div className="entity-card-title">
                {session.title}
                <span className={`admin-session-status ${session.status}`}>{STATUS_TEXT[session.status]}</span>
              </div>
              <div className="entity-card-desc">
                {session.travel_date} · {timeText(session.start_at)}–{timeText(session.end_at)}
                · ¥{session.seckill_price_rmb ?? session.base_price_rmb ?? '—'}/人
                · 剩余 {session.remaining_seats}/{session.total_seats}
                · 限购 {session.per_user_limit} 人
              </div>
            </div>
            <div className="admin-route-actions">
              <AuthPermission code="seckill:activity:update">
                <button
                  type="button"
                  className="admin-mini-btn"
                  disabled={busy}
                  onClick={() => setForm({
                    routeId: session.route_id,
                    travelDate: session.travel_date,
                    totalSeats: session.total_seats,
                    price: session.seckill_price_rmb ?? '',
                    perUserLimit: session.per_user_limit,
                    startTime: timeText(session.start_at),
                    endTime: timeText(session.end_at),
                    title: session.title
                  })}
                >
                  编辑
                </button>
              </AuthPermission>
              <AuthPermission code="seckill:activity:update">
                <button type="button" className="admin-mini-btn danger" disabled={busy} onClick={() => void toggle(session)}>
                  {session.enabled ? '关闭' : '开启'}
                </button>
              </AuthPermission>
            </div>
          </div>
        ))}
        {!loading && sessions.length === 0 && (
          <div className="admin-inline-message">
            <Icon name="flame" size={14} /> 还没有秒杀场次，点右上角“新建秒杀场次”。
          </div>
        )}
      </div>
    </div>
  );
}
