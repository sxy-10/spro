/**
 * S1 / 组员1 · 我的订单（OrdersScreen）
 *
 * 复用既有接口，不重复造：
 *   GET  /orders            列表（分页 + 状态筛选）
 *   GET  /orders/:id        详情（含支付/取消/退款时间与脱敏手机号）
 *   POST /orders/:id/cancel 取消（仅待支付）
 * 新增闭环动作：
 *   POST /orders/:id/pay    → PaySheet 支付弹层
 *   POST /orders/:id/refund → 申请退款（PAID/CONFIRMED/COMPLETED → REFUNDED）
 *
 * 三态齐全：加载中骨架、空态引导、失败重试；分页用「上一页 / 下一页 + 总数」。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Icon } from './Icon';
import { PaySheet, type PayableOrder } from './PaySheet';
import { request, refundOrder } from '../api';

type OrderStatus = 'CREATED' | 'PAID' | 'CONFIRMED' | 'COMPLETED' | 'REFUNDED' | 'CANCELED' | string;

interface OrderRow {
  order_id: string;
  route_id?: string | null;
  travel_date?: string;
  people_count?: number;
  amount: string;
  status: OrderStatus;
  created_at?: string;
  paid_at?: string | null;
  cancelled_at?: string | null;
  refunded_at?: string | null;
  refund_reason?: string | null;
  contact_mobile?: string | null;
}

const PAGE_SIZE = 10;

const STATUS_TABS: Array<{ key: string; label: string }> = [
  { key: '', label: '全部' },
  { key: 'CREATED', label: '待支付' },
  { key: 'PAID', label: '已支付' },
  { key: 'COMPLETED', label: '已完成' },
  { key: 'REFUNDED', label: '已退款' },
  { key: 'CANCELED', label: '已取消' }
];

const STATUS_LABEL: Record<string, string> = {
  CREATED: '待支付',
  PAID: '已支付',
  CONFIRMED: '已确认',
  COMPLETED: '已完成',
  REFUNDED: '已退款',
  CANCELED: '已取消'
};

const REFUND_REASONS = ['行程有变', '人数调整', '重复下单', '其他原因'];

const formatTime = (value?: string | null): string => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('zh-CN', { hour12: false });
};

interface OrdersScreenProps {
  onBack: () => void;
}

export const OrdersScreen: React.FC<OrdersScreenProps> = ({ onBack }) => {
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [routeTitles, setRouteTitles] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [errorText, setErrorText] = useState('');
  const [toast, setToast] = useState('');

  const [detail, setDetail] = useState<OrderRow | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [refundReason, setRefundReason] = useState('');
  const [busyAction, setBusyAction] = useState<'cancel' | 'refund' | null>(null);
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);

  const [payTarget, setPayTarget] = useState<PayableOrder | null>(null);

  const showToast = (text: string) => {
    setToast(text);
    window.setTimeout(() => setToast(''), 2200);
  };

  // 线路名：一次性拉在售线路做 id → 标题映射；拉不到就退化显示「线路 #id」
  useEffect(() => {
    request<{ list: any[] }>('/routes?size=100')
      .then((data) => {
        const map: Record<string, string> = {};
        (data.list || []).forEach((route: any) => {
          map[String(route.route_id ?? route.id)] = route.title;
        });
        setRouteTitles(map);
      })
      .catch(() => setRouteTitles({}));
  }, []);

  const load = useCallback(async (targetPage: number, targetStatus: string) => {
    setLoading(true);
    setErrorText('');
    try {
      const query = `page=${targetPage}&size=${PAGE_SIZE}${targetStatus ? `&status=${targetStatus}` : ''}`;
      const data = await request<{ list: OrderRow[]; total: number }>(`/orders?${query}`);
      setOrders(data.list || []);
      setTotal(Number(data.total) || 0);
    } catch (error) {
      setOrders([]);
      setTotal(0);
      setErrorText(error instanceof Error ? error.message : '订单加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(page, status);
  }, [load, page, status]);

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const routeTitle = (order: OrderRow): string =>
    (order.route_id && routeTitles[String(order.route_id)]) || `线路 #${order.route_id ?? '—'}`;

  const openDetail = async (order: OrderRow) => {
    setDetail(order);
    setRefundReason('');
    setConfirmCancelId(null);
    setDetailLoading(true);
    try {
      const fresh = await request<OrderRow>(`/orders/${order.order_id}`);
      setDetail(fresh);
    } catch {
      // 详情拉不到时继续用列表数据（列表本身就是真接口返回）
    } finally {
      setDetailLoading(false);
    }
  };

  const refreshAfterAction = async () => {
    await load(page, status);
    if (detail) {
      try {
        setDetail(await request<OrderRow>(`/orders/${detail.order_id}`));
      } catch {
        /* 详情刷新失败不影响列表 */
      }
    }
  };

  const handleCancel = async (order: OrderRow) => {
    if (confirmCancelId !== order.order_id) {
      setConfirmCancelId(order.order_id);
      return;
    }
    setBusyAction('cancel');
    try {
      await request(`/orders/${order.order_id}/cancel`, 'POST');
      showToast('订单已取消，名额已释放');
      setConfirmCancelId(null);
      await refreshAfterAction();
    } catch (error) {
      showToast(error instanceof Error ? error.message : '取消失败');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRefund = async (order: OrderRow) => {
    if (!refundReason.trim()) {
      showToast('请先填写退款原因');
      return;
    }
    setBusyAction('refund');
    try {
      await refundOrder(order.order_id, refundReason.trim());
      showToast('退款已受理，订单状态已更新为已退款');
      setRefundReason('');
      await refreshAfterAction();
    } catch (error) {
      showToast(error instanceof Error ? error.message : '退款失败');
    } finally {
      setBusyAction(null);
    }
  };

  const payOrderFor = (order: OrderRow): PayableOrder => ({
    orderId: order.order_id,
    orderNo: order.order_id,
    amount: String(order.amount),
    title: `${routeTitle(order)} · ${order.travel_date ?? ''} · ${order.people_count ?? 1}人`
  });

  const cardActions = useMemo(
    () => (order: OrderRow) => {
      const actions: React.ReactNode[] = [
        <button key="detail" type="button" className="order-btn ghost" onClick={() => void openDetail(order)}>
          查看详情
        </button>
      ];
      if (order.status === 'CREATED') {
        actions.push(
          <button key="cancel" type="button" className="order-btn ghost danger"
            onClick={() => void handleCancel(order)} disabled={busyAction !== null}>
            {confirmCancelId === order.order_id ? '确认取消？' : '取消订单'}
          </button>,
          <button key="pay" type="button" className="order-btn primary" onClick={() => setPayTarget(payOrderFor(order))}>
            去支付
          </button>
        );
      }
      if (['PAID', 'CONFIRMED', 'COMPLETED'].includes(order.status)) {
        actions.push(
          <button key="refund" type="button" className="order-btn ghost" onClick={() => void openDetail(order)}>
            申请退款
          </button>
        );
      }
      return actions;
    },
    // 依赖项里带上会被读取的状态，避免闭包拿到旧值
    [busyAction, confirmCancelId, routeTitles, detail]
  );

  return (
    <div className="screen-orders-container">
      {toast && <div className="profile-floating-toast">{toast}</div>}

      <div className="itinerary-top-navbar">
        <button type="button" className="btn-nav-back" onClick={onBack}>
          <Icon name="arrow-left" size={16} className="back-arrow-symbol" />
          <span>返回</span>
        </button>
        <div className="itinerary-screen-title">我的订单</div>
        <div className="itinerary-nav-actions">
          <button type="button" className="btn-nav-action-text" onClick={() => void load(page, status)}>刷新</button>
        </div>
      </div>

      <div className="orders-filter-bar">
        {STATUS_TABS.map((tab) => (
          <button
            key={tab.key || 'all'}
            type="button"
            className={`orders-filter-chip ${status === tab.key ? 'active' : ''}`}
            onClick={() => {
              setStatus(tab.key);
              setPage(1);
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="orders-scroll-area">
        <div className="orders-summary-line">
          共 {total} 笔订单 · 第 {page} / {pageCount} 页
        </div>

        {loading ? (
          <div className="orders-state-block" role="status" aria-live="polite">
            <span className="pay-progress-spinner" aria-hidden="true" />
            <span>订单加载中…</span>
          </div>
        ) : errorText ? (
          <div className="orders-state-block error">
            <Icon name="warning" size={22} />
            <div className="orders-state-text">{errorText}</div>
            <button type="button" className="order-btn ghost" onClick={() => void load(page, status)}>重新加载</button>
          </div>
        ) : orders.length === 0 ? (
          <div className="orders-state-block empty">
            <Icon name="box" size={26} />
            <div className="orders-state-title">还没有订单</div>
            <div className="orders-state-text">去「我的 → 出行线路快速预订」下单，支付成功后这里会实时出现记录。</div>
          </div>
        ) : (
          <div className="orders-list">
            {orders.map((order) => (
              <div key={order.order_id} className="order-card">
                <div className="order-card-top">
                  <div className="order-card-title">{routeTitle(order)}</div>
                  <span className={`order-status-badge ${String(order.status).toLowerCase()}`}>
                    {STATUS_LABEL[order.status] ?? order.status}
                  </span>
                </div>
                <div className="order-card-meta">
                  <span><Icon name="calendar" size={13} /> {order.travel_date ?? '未填日期'}</span>
                  <span><Icon name="user" size={13} /> {order.people_count ?? 1} 人</span>
                  <span><Icon name="clock" size={13} /> {formatTime(order.created_at)}</span>
                </div>
                <div className="order-card-bottom">
                  <div className="order-amount">¥{order.amount}</div>
                  <div className="order-actions">{cardActions(order)}</div>
                </div>
              </div>
            ))}
          </div>
        )}

        {pageCount > 1 && (
          <div className="orders-pager">
            <button type="button" className="order-btn ghost" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}>
              上一页
            </button>
            <span className="orders-pager-label">{page} / {pageCount}</span>
            <button type="button" className="order-btn ghost" disabled={page >= pageCount || loading} onClick={() => setPage(page + 1)}>
              下一页
            </button>
          </div>
        )}
      </div>

      {/* 详情抽屉：支付/退款/取消全部在这里完成，避免列表页误触 */}
      {detail && (
        <div className="order-drawer-backdrop" onClick={() => setDetail(null)}>
          <div className="order-drawer-sheet" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header-row">
              <div className="modal-title-box">
                <h3 className="modal-title">订单详情</h3>
                <span className="modal-badge-count">{STATUS_LABEL[detail.status] ?? detail.status}</span>
              </div>
              <button type="button" className="btn-modal-close" onClick={() => setDetail(null)} aria-label="关闭订单详情">
                <Icon name="close" size={16} />
              </button>
            </div>

            {detailLoading ? (
              <div className="orders-state-block" role="status"><span className="pay-progress-spinner" /> 详情加载中…</div>
            ) : (
              <div className="order-detail-body">
                <div className="order-detail-row"><span>订单号</span><strong>{detail.order_id}</strong></div>
                <div className="order-detail-row"><span>线路</span><strong>{routeTitle(detail)}</strong></div>
                <div className="order-detail-row"><span>出行日期</span><strong>{detail.travel_date ?? '—'}</strong></div>
                <div className="order-detail-row"><span>出行人数</span><strong>{detail.people_count ?? 1} 人</strong></div>
                <div className="order-detail-row"><span>联系手机</span><strong>{detail.contact_mobile ?? '—'}</strong></div>
                <div className="order-detail-row"><span>订单金额</span><strong className="order-detail-amount">¥{detail.amount}</strong></div>
                <div className="order-detail-row"><span>下单时间</span><strong>{formatTime(detail.created_at)}</strong></div>
                <div className="order-detail-row"><span>支付时间</span><strong>{formatTime(detail.paid_at)}</strong></div>
                {(detail.refunded_at || detail.refund_reason) && (
                  <div className="order-detail-row"><span>退款</span><strong>{formatTime(detail.refunded_at)} · {detail.refund_reason ?? '—'}</strong></div>
                )}

                {detail.status === 'CREATED' && (
                  <button type="button" className="pay-primary-btn" onClick={() => setPayTarget(payOrderFor(detail))}>
                    去支付 ¥{detail.amount}
                  </button>
                )}

                {['PAID', 'CONFIRMED', 'COMPLETED'].includes(detail.status) && (
                  <div className="order-refund-block">
                    <div className="order-refund-title">申请退款</div>
                    <div className="order-refund-chips">
                      {REFUND_REASONS.map((reason) => (
                        <button key={reason} type="button"
                          className={`orders-filter-chip ${refundReason === reason ? 'active' : ''}`}
                          onClick={() => setRefundReason(reason)}>
                          {reason}
                        </button>
                      ))}
                    </div>
                    <textarea
                      className="order-refund-input"
                      rows={2}
                      maxLength={255}
                      placeholder="请填写退款原因（必填，最多 255 字）"
                      value={refundReason}
                      onChange={(event) => setRefundReason(event.target.value)}
                    />
                    <button type="button" className="order-btn primary" disabled={busyAction !== null}
                      onClick={() => void handleRefund(detail)}>
                      {busyAction === 'refund' ? '退款处理中…' : '提交退款申请'}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <PaySheet
        isOpen={Boolean(payTarget)}
        order={payTarget}
        onClose={() => setPayTarget(null)}
        onPaid={() => { void refreshAfterAction(); }}
      />
    </div>
  );
};
