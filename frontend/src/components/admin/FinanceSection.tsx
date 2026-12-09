import React, { useCallback, useEffect, useState } from 'react';
import {
  fetchAgencyFinanceFlows,
  fetchAgencyFinanceSummary,
  fetchPendingRefunds,
  fetchPlatformFinanceDaily,
  fetchPlatformRefunds,
  reviewRefundOrder,
  type AgencyFinanceFlow,
  type AgencyFinanceSummary,
  type PendingRefundRow,
  type PlatformFinanceDaily,
  type PlatformRefundRow,
  type RefundReviewSide
} from '../../api';
import { usePermission } from '../../hooks/useAuth';

/**
 * S1 补：财务与支付对账 + 退款审批（B 端 / P 端）
 *
 * 只读部分：
 *   B 端（finance:agency:query）
 *     GET /admin/finance/summary  → 待确认 / 待结算 / 已结算 / 已退款 四张卡
 *     GET /admin/finance/flows    → 流水表，带交易号(trade_no)、支付渠道、退款原因
 *   P 端（finance:platform:query）
 *     GET /platform/finance/daily → 读 v_payment_daily 日结（支付笔数/金额、退款笔数/金额）
 *     GET /platform/refunds       → 退款记录（谁退的、哪个商家、什么原因、交易号）
 *
 * 写操作（S1 补：退款审批制）
 *   B 端：GET /admin/finance/refund-requests（列表） + POST /admin/orders/:id/refund/approve|reject
 *   P 端：GET /platform/refunds/pending（列表）     + POST /platform/refunds/:id/approve|reject
 *   通过 → 订单 REFUNDED、回补名额、流水置 REFUNDED；驳回 → 回到申请前状态，C 端可再申请。
 *   两端共用同一份事务实现，先审批的一方生效，后点的一方命中幂等重放。
 *
 * 权限来自 RBAC 按钮码（三端各一套），没有权限的块整块不渲染，避免空表误导。
 */

const STATUS_LABEL: Record<string, string> = {
  PENDING: '待支付',
  PAID: '已支付',
  CONFIRMED: '已确认',
  REFUNDING: '退款审核中',
  COMPLETED: '已完成',
  REFUNDED: '已退款',
  CANCELLED: '已取消'
};

const SETTLE_LABEL: Record<string, string> = {
  PENDING: '待结算',
  SETTLED: '已结算',
  REJECTED: '已驳回'
};

const CHANNEL_LABEL: Record<string, string> = {
  WECHAT: '微信',
  ALIPAY: '支付宝',
  BALANCE: '余额'
};

const money = (value: string | number | null | undefined): string => {
  const num = Number(value ?? 0);
  return Number.isFinite(num) ? `¥${num.toFixed(2)}` : '—';
};

const shortTime = (value: string | null | undefined): string => {
  if (!value) return '—';
  const text = String(value);
  return text.length >= 16 ? text.slice(5, 16).replace('T', ' ') : text;
};

const channel = (value: string | null | undefined): string =>
  value ? CHANNEL_LABEL[value] ?? value : '—';

interface FinanceState {
  summary: AgencyFinanceSummary | null;
  flows: AgencyFinanceFlow[];
  flowTotal: number;
  daily: PlatformFinanceDaily | null;
  refunds: PlatformRefundRow[];
  /** 待审批退款：B 端只看本社、P 端看全平台 */
  pendingAgency: PendingRefundRow[];
  pendingPlatform: PendingRefundRow[];
}

export const FinanceSection: React.FC = () => {
  const canAgency = usePermission('finance:agency:query');
  const canPlatform = usePermission('finance:platform:query');
  const canApproveAgency = usePermission('order:manage:update');
  const canApprovePlatform = usePermission('finance:platform:settle');

  const [state, setState] = useState<FinanceState>({
    summary: null,
    flows: [],
    flowTotal: 0,
    daily: null,
    refunds: [],
    pendingAgency: [],
    pendingPlatform: []
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next: FinanceState = {
        summary: null, flows: [], flowTotal: 0, daily: null, refunds: [], pendingAgency: [], pendingPlatform: []
      };
      if (canAgency) {
        const [summary, flows, pending] = await Promise.all([
          fetchAgencyFinanceSummary(),
          fetchAgencyFinanceFlows(6),
          fetchPendingRefunds('agency')
        ]);
        next.summary = summary;
        next.flows = flows.list ?? [];
        next.flowTotal = flows.total ?? next.flows.length;
        next.pendingAgency = pending.list ?? [];
      }
      if (canPlatform) {
        const [daily, refunds, pending] = await Promise.all([
          fetchPlatformFinanceDaily(7),
          fetchPlatformRefunds(),
          fetchPendingRefunds('platform')
        ]);
        next.daily = daily;
        next.refunds = (refunds.list ?? []).slice(0, 5);
        next.pendingPlatform = pending.list ?? [];
      }
      setState(next);
      setUpdatedAt(new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }));
    } catch (e) {
      setError((e as Error)?.message || '财务数据加载失败');
    } finally {
      setLoading(false);
    }
  }, [canAgency, canPlatform]);

  useEffect(() => {
    if (canAgency || canPlatform) void load();
  }, [canAgency, canPlatform, load]);

  const review = async (side: RefundReviewSide, row: PendingRefundRow, action: 'approve' | 'reject') => {
    let remark = '同意退款';
    if (action === 'reject') {
      const input = window.prompt(`驳回 ${row.order_no} 的退款申请，请填写原因（可留空）：`, '名额已锁定，请改期出行');
      if (input === null) return;
      remark = input.trim() || '驳回退款申请';
    }
    setBusyId(`${row.order_id}-${action}`);
    try {
      await reviewRefundOrder(side, row.order_id, action, remark);
      await load();
    } catch (e) {
      setError((e as Error)?.message || '审批失败');
    } finally {
      setBusyId(null);
    }
  };

  if (!canAgency && !canPlatform) return null;

  const renderPendingRefunds = (
    rows: PendingRefundRow[],
    side: RefundReviewSide,
    canApprove: boolean
  ) => {
    if (rows.length === 0) return <div className="finance-empty">暂无待审批退款</div>;
    const sideLabel = side === 'agency' ? '商家' : '平台';
    return (
      <div className="finance-table-wrap">
        <div className="finance-block-subtitle">
          待审批退款 · {rows.length} 笔
          <span className="finance-block-hint">审批通过即退款并释放名额，驳回返回申请前状态</span>
        </div>
        <table className="finance-table">
          <thead>
            <tr>
              <th>订单 / 客户</th>
              {side === 'platform' && <th>商家</th>}
              <th>线路</th>
              <th>金额</th>
              <th>申请原因</th>
              <th>申请时间</th>
              {canApprove && <th>操作</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.order_id}>
                <td>
                  <div className="finance-cell-main">{row.order_no}</div>
                  <div className="finance-cell-sub">
                    {row.customer ?? '—'} {row.contact_phone ? `· ${row.contact_phone}` : ''} · {row.people_count} 人
                  </div>
                </td>
                {side === 'platform' && <td>{row.agency_name ?? '—'}</td>}
                <td>{row.route_title ?? '—'}</td>
                <td className="finance-cell-amount finance-cell-amount--warn">{money(row.amount)}</td>
                <td>{row.refund_reason ?? '—'}</td>
                <td>{shortTime(row.refund_requested_at)}</td>
                {canApprove && (
                  <td>
                    <div className="finance-review-actions">
                      <button type="button" className="btn-section-action"
                        disabled={busyId !== null}
                        onClick={() => void review(side, row, 'approve')}>
                        {busyId === `${row.order_id}-approve` ? '处理中…' : '通过'}
                      </button>
                      <button type="button" className="btn-section-action finance-reject-btn"
                        disabled={busyId !== null}
                        onClick={() => void review(side, row, 'reject')}>
                        {busyId === `${row.order_id}-reject` ? '处理中…' : '驳回'}
                      </button>
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {!canApprove && (
          <div className="finance-table-foot">
            当前账号只有查看权限，{sideLabel}审批需要 {side === 'agency' ? 'order:manage:update' : 'finance:platform:settle'}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="admin-section-block finance-section">
      <div className="section-title-row">
        <h3 className="section-title">财务与支付对账</h3>
        <div className="finance-header-actions">
          {updatedAt && <span className="finance-updated">更新于 {updatedAt}</span>}
          <button type="button" className="btn-section-action" onClick={() => void load()} disabled={loading}>
            {loading ? '刷新中…' : '刷新'}
          </button>
        </div>
      </div>

      {error && <div className="finance-error">{error}</div>}

      {canAgency && state.summary && !state.summary.agency_id && (
        <div className="finance-empty">
          当前账号未绑定商家，B 端收款/退款视图不适用（平台侧请看下方「平台视角」）
        </div>
      )}

      {canAgency && state.summary?.agency_id && (
        <div className="finance-block">
          <div className="finance-block-title">
            商家视角（B 端）
            <span className="finance-block-hint">
              {state.summary?.agency_name ? `${state.summary.agency_name} 的收款与退款` : '本社订单的收款与退款'}
            </span>
          </div>
          {state.summary && (
            <div className="finance-kpi-grid">
              <div className="finance-kpi-card">
                <span className="finance-kpi-value">{money(state.summary.pending_confirm_amount)}</span>
                <span className="finance-kpi-label">已收款待确认 · {state.summary.pending_confirm_count} 单</span>
              </div>
              <div className="finance-kpi-card">
                <span className="finance-kpi-value">{money(state.summary.unsettled_amount)}</span>
                <span className="finance-kpi-label">已确认待结算</span>
              </div>
              <div className="finance-kpi-card">
                <span className="finance-kpi-value">{money(state.summary.settled_amount)}</span>
                <span className="finance-kpi-label">已进结算单</span>
              </div>
              <div className="finance-kpi-card finance-kpi-card--warn">
                <span className="finance-kpi-value">{money(state.summary.refunded_amount)}</span>
                <span className="finance-kpi-label">已退款 · {state.summary.refunded_count} 单</span>
              </div>
            </div>
          )}

          {renderPendingRefunds(state.pendingAgency, 'agency', canApproveAgency)}

          {state.flows.length > 0 ? (
            <div className="finance-table-wrap">
              <table className="finance-table">
                <thead>
                  <tr>
                    <th>订单号</th>
                    <th>金额</th>
                    <th>支付</th>
                    <th>交易号</th>
                    <th>状态</th>
                    <th>结算</th>
                  </tr>
                </thead>
                <tbody>
                  {state.flows.map((flow) => (
                    <tr key={flow.order_no}>
                      <td>
                        <div className="finance-cell-main">{flow.order_no}</div>
                        <div className="finance-cell-sub">
                          {flow.route_title} · {flow.people_count} 人
                        </div>
                      </td>
                      <td className="finance-cell-amount">{money(flow.amount)}</td>
                      <td>
                        <div className="finance-cell-main">{channel(flow.pay_channel)}</div>
                        <div className="finance-cell-sub">{shortTime(flow.paid_at)}</div>
                      </td>
                      <td>
                        <div className="finance-cell-trade">{flow.trade_no ?? '—'}</div>
                        {flow.refund_reason && (
                          <div className="finance-cell-sub finance-cell-sub--warn">退：{flow.refund_reason}</div>
                        )}
                      </td>
                      <td>{STATUS_LABEL[flow.status] ?? flow.status}</td>
                      <td>{SETTLE_LABEL[flow.settle_status] ?? flow.settle_status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="finance-table-foot">共 {state.flowTotal} 条，展示最近 {state.flows.length} 条</div>
            </div>
          ) : (
            <div className="finance-empty">暂无收款流水</div>
          )}
        </div>
      )}

      {canPlatform && (
        <div className="finance-block">
          <div className="finance-block-title">
            平台视角（P 端）<span className="finance-block-hint">全平台支付与退款日结</span>
          </div>

          {state.daily && (
            <>
              <div className="finance-kpi-grid">
                <div className="finance-kpi-card">
                  <span className="finance-kpi-value">{money(state.daily.totals?.paid_amount)}</span>
                  <span className="finance-kpi-label">累计实收 · {state.daily.totals?.paid_count ?? 0} 笔</span>
                </div>
                <div className="finance-kpi-card finance-kpi-card--warn">
                  <span className="finance-kpi-value">{money(state.daily.totals?.refund_amount)}</span>
                  <span className="finance-kpi-label">累计退款 · {state.daily.totals?.refund_count ?? 0} 笔</span>
                </div>
              </div>

              {state.daily.list.length > 0 ? (
                <div className="finance-table-wrap">
                  <table className="finance-table">
                    <thead>
                      <tr>
                        <th>日期</th>
                        <th>支付笔数</th>
                        <th>实收</th>
                        <th>退款笔数</th>
                        <th>退款金额</th>
                      </tr>
                    </thead>
                    <tbody>
                      {state.daily.list.map((row) => (
                        <tr key={String(row.stat_date)}>
                          <td>{String(row.stat_date).slice(0, 10)}</td>
                          <td>{row.paid_count}</td>
                          <td className="finance-cell-amount">{money(row.paid_amount)}</td>
                          <td>{row.refund_count}</td>
                          <td className="finance-cell-amount finance-cell-amount--warn">{money(row.refund_amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="finance-table-foot">来源：v_payment_daily 视图，按支付日期汇总</div>
                </div>
              ) : (
                <div className="finance-empty">暂无支付流水</div>
              )}
            </>
          )}

          {renderPendingRefunds(state.pendingPlatform, 'platform', canApprovePlatform)}

          {state.refunds.length > 0 && (
            <div className="finance-table-wrap">
              <div className="finance-block-subtitle">最近退款记录</div>
              <table className="finance-table">
                <thead>
                  <tr>
                    <th>订单 / 客户</th>
                    <th>商家</th>
                    <th>金额</th>
                    <th>原因</th>
                    <th>时间</th>
                  </tr>
                </thead>
                <tbody>
                  {state.refunds.map((row) => (
                    <tr key={row.order_no}>
                      <td>
                        <div className="finance-cell-main">{row.order_no}</div>
                        <div className="finance-cell-sub">
                          {row.customer ?? '—'} {row.masked_phone ? `· ${row.masked_phone}` : ''}
                        </div>
                      </td>
                      <td>{row.agency_name}</td>
                      <td className="finance-cell-amount finance-cell-amount--warn">{money(row.amount)}</td>
                      <td>{row.refund_reason ?? '—'}</td>
                      <td>{shortTime(row.refunded_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
