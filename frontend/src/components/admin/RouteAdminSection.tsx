import { useCallback, useEffect, useState } from 'react';
import { request } from '../../api';
import { AuthPermission } from '../AuthPermission';

interface AdminRoute {
  id: string;
  title: string;
  destination: string;
  default_days: number;
  base_price_rmb: string;
  style_tag?: string | null;
  status: 'DRAFT' | 'ON_SALE' | 'OFF_SALE';
}

interface RouteForm {
  id?: string;
  title: string;
  destination: string;
  default_days: number;
  base_price_rmb: string;
  style_tag: string;
}

const EMPTY_FORM: RouteForm = {
  title: '',
  destination: '',
  default_days: 3,
  base_price_rmb: '',
  style_tag: ''
};

const STATUS_TEXT: Record<AdminRoute['status'], string> = {
  ON_SALE: '在售',
  OFF_SALE: '已下架',
  DRAFT: '草稿'
};

/** 线路库：新增、编辑、上下架都在这里，不再用写死的“贵州荔波”占位数据。 */
export function RouteAdminSection() {
  const [routes, setRoutes] = useState<AdminRoute[]>([]);
  const [loading, setLoading] = useState(false);
  const [form, setForm] = useState<RouteForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await request<{ list: AdminRoute[] }>('/admin/routes?size=100&sort=-created_at');
      setRoutes(data.list ?? []);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '线路加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const submit = async () => {
    if (!form) return;
    if (!form.title.trim() || !form.destination.trim() || !form.base_price_rmb.trim()) {
      setMessage('线路名称、目的地、单价都必须填写');
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      const styleTag = form.style_tag.trim();
      const payload = {
        title: form.title.trim(),
        destination: form.destination.trim(),
        default_days: Number(form.default_days),
        base_price_rmb: String(form.base_price_rmb),
        // 新建时 style_tag 是必填；编辑允许清空
        style_tag: styleTag || (form.id ? null : '休闲')
      };
      if (form.id) await request(`/admin/routes/${form.id}`, 'PATCH', payload);
      else await request('/admin/routes', 'POST', payload);
      setForm(null);
      await load();
      setMessage(form.id ? '线路已更新' : '线路已上架，未来 30 天默认每天 50 席');
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const toggleStatus = async (route: AdminRoute) => {
    setBusy(true);
    setMessage('');
    try {
      if (route.status === 'ON_SALE') {
        await request(`/admin/routes/${route.id}`, 'DELETE', {});
      } else {
        await request(`/admin/routes/${route.id}`, 'PATCH', { status: 'ON_SALE' });
      }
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
        <h3 className="section-title">线路库与产品上架</h3>
        <AuthPermission code="route:line:add">
          <button type="button" className="btn-section-action" onClick={() => setForm({ ...EMPTY_FORM })}>
            + 上架新路线
          </button>
        </AuthPermission>
      </div>

      {form && (
        <div className="admin-inline-form">
          <div className="admin-form-grid">
            <label>
              线路名称
              <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="如：贵州荔波黄果树4天3晚" />
            </label>
            <label>
              目的地
              <input value={form.destination} onChange={(e) => setForm({ ...form, destination: e.target.value })} placeholder="如：贵州" />
            </label>
            <label>
              天数
              <input type="number" min={1} max={30} value={form.default_days} onChange={(e) => setForm({ ...form, default_days: Number(e.target.value) })} />
            </label>
            <label>
              单价（元/人）
              <input type="number" min={1} step="0.01" value={form.base_price_rmb} onChange={(e) => setForm({ ...form, base_price_rmb: e.target.value })} placeholder="2680.00" />
            </label>
            <label className="admin-form-wide">
              风格标签
              <input value={form.style_tag} onChange={(e) => setForm({ ...form, style_tag: e.target.value })} placeholder="亲子 / 休闲 / 自然" />
            </label>
          </div>
          <div className="admin-form-actions">
            <button type="button" className="btn-section-action" disabled={busy} onClick={() => void submit()}>
              {busy ? '保存中…' : form.id ? '保存修改' : '确认上架'}
            </button>
            <button type="button" className="btn-status-pill-outline" onClick={() => setForm(null)}>取消</button>
          </div>
        </div>
      )}

      {message && <div className="admin-inline-message">{message}</div>}

      <div className="admin-item-cards-list">
        {loading && routes.length === 0 && <div className="admin-inline-message">线路加载中…</div>}
        {routes.map((route) => (
          <div key={route.id} className="admin-entity-card">
            <div className="entity-card-content">
              <div className="entity-card-title">{route.title}</div>
              <div className="entity-card-desc">
                {route.destination} · {route.default_days}天 · ¥{route.base_price_rmb}
                {route.style_tag ? ` · ${route.style_tag}` : ''}
              </div>
            </div>
            <div className="admin-route-actions">
              <span className={`btn-status-pill-outline ${route.status === 'ON_SALE' ? 'on-sale' : ''}`}>
                {STATUS_TEXT[route.status]}
              </span>
              <AuthPermission code="route:line:update">
                <button
                  type="button"
                  className="admin-mini-btn"
                  disabled={busy}
                  onClick={() => setForm({
                    id: route.id,
                    title: route.title,
                    destination: route.destination,
                    default_days: route.default_days,
                    base_price_rmb: String(route.base_price_rmb),
                    style_tag: route.style_tag ?? ''
                  })}
                >
                  编辑
                </button>
              </AuthPermission>
              <AuthPermission code="route:line:delete">
                <button type="button" className="admin-mini-btn danger" disabled={busy} onClick={() => void toggleStatus(route)}>
                  {route.status === 'ON_SALE' ? '下架' : '重新上架'}
                </button>
              </AuthPermission>
            </div>
          </div>
        ))}
        {!loading && routes.length === 0 && <div className="admin-inline-message">还没有线路，点右上角“上架新路线”。</div>}
      </div>
    </div>
  );
}
