import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './Icon';

export interface BookingRouteOption {
  route_id?: string | number;
  id?: string | number;
  title: string;
  destination?: string;
  default_days?: number;
  base_price_rmb?: string | number;
}

interface BookingRouteSelectProps {
  routes: BookingRouteOption[];
  value: string;
  onChange: (routeId: string) => void;
  disabled?: boolean;
}

/** 自定义线路下拉：可搜索、带目的地/天数/价格，不再用浏览器原生 select。 */
export function BookingRouteSelect({ routes, value, onChange, disabled = false }: BookingRouteSelectProps) {
  const [open, setOpen] = useState(false);
  const [keyword, setKeyword] = useState('');
  const rootRef = useRef<HTMLDivElement | null>(null);

  const selected = routes.find((item) => String(item.route_id ?? item.id) === String(value));

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  const visible = useMemo(() => {
    const text = keyword.trim().toLowerCase();
    if (!text) return routes;
    return routes.filter((item) =>
      `${item.title} ${item.destination ?? ''}`.toLowerCase().includes(text)
    );
  }, [routes, keyword]);

  return (
    <div className={`booking-dd ${open ? 'open' : ''}`} ref={rootRef}>
      <button
        type="button"
        className="booking-dd-trigger"
        disabled={disabled}
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="booking-dd-value">
          {selected ? (
            <>
              <strong>{selected.title}</strong>
              <small>
                {selected.destination ? `${selected.destination} · ` : ''}
                {selected.default_days ? `${selected.default_days}天 · ` : ''}
                ¥{selected.base_price_rmb}/人
              </small>
            </>
          ) : (
            <span className="booking-dd-placeholder">请选择心仪路线</span>
          )}
        </span>
        <span className="booking-dd-chevron" aria-hidden="true">
          <Icon name="chevron-down" size={14} />
        </span>
      </button>

      {open && (
        <div className="booking-dd-panel">
          <div className="booking-dd-search">
            <Icon name="search" size={14} />
            <input
              autoFocus
              type="search"
              value={keyword}
              placeholder="搜索线路或目的地"
              onChange={(e) => setKeyword(e.target.value)}
            />
          </div>
          <div className="booking-dd-list" role="listbox">
            {visible.length === 0 && <div className="booking-dd-empty">没有匹配的线路</div>}
            {visible.map((item) => {
              const routeId = String(item.route_id ?? item.id);
              const active = routeId === String(value);
              return (
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  key={routeId}
                  className={`booking-dd-option ${active ? 'active' : ''}`}
                  onClick={() => {
                    onChange(routeId);
                    setOpen(false);
                    setKeyword('');
                  }}
                >
                  <span className="booking-dd-option-main">
                    <span className="booking-dd-option-title">{item.title}</span>
                    <span className="booking-dd-option-meta">
                      {item.destination || '—'} · {item.default_days ?? '—'}天
                    </span>
                  </span>
                  <span className="booking-dd-option-price">¥{item.base_price_rmb}<small>/人</small></span>
                  {active && <span className="booking-dd-check"><Icon name="check" size={13} /></span>}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
