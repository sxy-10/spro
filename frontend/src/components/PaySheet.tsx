/**
 * S1 / 组员1 · 支付确认弹层（PaySheet）
 *
 * 三态：确认金额 → 支付中（含结果轮询）→ 成功 / 失败。
 * 幂等：弹层打开时生成一个支付幂等键，双击「确认支付」或失败重试都用同一个 key，
 * 后端 write() 命中 api_idempotency 重放，payment_record 不会多出第二条。
 */
import React, { useEffect, useState } from 'react';
import { Icon } from './Icon';
import { payOrder, pollPaymentResult, type PaymentChannel, type PayOrderResult } from '../api';
import { track } from '../lib/track';

export interface PayableOrder {
  orderId: string;
  orderNo?: string;
  routeId?: string;
  amount: string;
  title?: string;
}

type PayStage = 'confirm' | 'paying' | 'success' | 'failed';

interface PaySheetProps {
  isOpen: boolean;
  order: PayableOrder | null;
  onClose: () => void;
  onPaid?: (orderId: string) => void;
}

const CHANNELS: Array<{ key: PaymentChannel; label: string; description: string }> = [
  { key: 'WECHAT', label: '微信支付', description: '推荐 · 秒级到账' },
  { key: 'ALIPAY', label: '支付宝', description: '花呗 / 余额可用' },
  { key: 'BALANCE', label: '余额支付', description: '演示环境即时结算' }
];

export const PaySheet: React.FC<PaySheetProps> = ({ isOpen, order, onClose, onPaid }) => {
  const [channel, setChannel] = useState<PaymentChannel>('WECHAT');
  const [stage, setStage] = useState<PayStage>('confirm');
  const [errorText, setErrorText] = useState('');
  const [progress, setProgress] = useState('');
  const [result, setResult] = useState<PayOrderResult | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState('');

  // 每打开一次弹层 = 一次新的支付流程：换一个幂等键；关闭时清空上个订单的残留状态
  useEffect(() => {
    if (!isOpen || !order) return;
    setStage('confirm');
    setErrorText('');
    setProgress('');
    setResult(null);
    setIdempotencyKey(`pay-${order.orderId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
  }, [isOpen, order?.orderId]);

  if (!isOpen || !order) return null;

  const handlePay = async () => {
    if (stage === 'paying') return;
    setStage('paying');
    setErrorText('');
    setProgress('正在提交支付…');
    try {
      const paid = await payOrder(order.orderId, channel, idempotencyKey);
      if (!paid.replayed && paid.status==='PAID' && order.routeId) track('order','PRODUCT',order.routeId,{action:'paid',source:'payment'});
      setResult(paid);
      // 支付接口已落库，这里再轮询几次，覆盖"渠道已扣款、订单状态还在提交中"的窗口
      setProgress('正在确认支付结果…');
      const polled = await pollPaymentResult(order.orderId, 8, 500);
      setStage('success');
      setProgress('');
      onPaid?.(order.orderId);
      if (polled.status === 'timeout' && paid.status !== 'PAID') {
        setStage('failed');
        setErrorText('支付结果确认超时，请到「我的订单」查看最新状态后再操作。');
      }
    } catch (error) {
      setStage('failed');
      setProgress('');
      setErrorText(error instanceof Error ? error.message : '支付失败，请稍后重试');
    }
  };

  return (
    <div className="pay-sheet-backdrop" role="dialog" aria-modal="true" aria-label="确认支付">
      <div className="pay-sheet-card">
        <div className="pay-sheet-header">
          <div>
            <h3 className="pay-sheet-title">确认支付</h3>
            {order.title && <p className="pay-sheet-subtitle">{order.title}</p>}
          </div>
          <button type="button" className="btn-close-modal" onClick={onClose} aria-label="关闭支付窗口">
            <Icon name="close" size={16} />
          </button>
        </div>

        {stage === 'success' ? (
          <div className="pay-sheet-state success">
            <div className="pay-state-icon"><Icon name="check-circle" size={34} /></div>
            <div className="pay-state-title">支付成功</div>
            <div className="pay-state-amount">¥{result?.amount ?? order.amount}</div>
            <div className="pay-state-meta">
              订单号 {order.orderNo ?? order.orderId}
              {result?.trade_no ? ` · 交易号 ${result.trade_no}` : ''}
            </div>
            {result?.replayed && <div className="pay-state-hint">该订单已支付，无需再次付款。</div>}
            <button type="button" className="pay-primary-btn" onClick={onClose}>完成</button>
          </div>
        ) : stage === 'failed' ? (
          <div className="pay-sheet-state failed">
            <div className="pay-state-icon"><Icon name="warning" size={32} /></div>
            <div className="pay-state-title">支付未完成</div>
            <div className="pay-state-error">{errorText || '支付失败，请重试'}</div>
            <div className="pay-state-actions">
              <button type="button" className="pay-ghost-btn" onClick={onClose}>稍后处理</button>
              <button type="button" className="pay-primary-btn" onClick={() => void handlePay()}>重新支付</button>
            </div>
          </div>
        ) : (
          <>
            <div className="pay-amount-block">
              <span className="pay-amount-label">应付金额</span>
              <span className="pay-amount-value">¥{order.amount}</span>
              <span className="pay-amount-tip">支付后名额立即锁定，15 分钟内未支付订单将自动释放</span>
            </div>

            <div className="pay-channel-list">
              {CHANNELS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={`pay-channel-item ${channel === item.key ? 'active' : ''}`}
                  onClick={() => setChannel(item.key)}
                  disabled={stage === 'paying'}
                >
                  <span className="pay-channel-icon"><Icon name="wallet" size={18} /></span>
                  <span className="pay-channel-text">
                    <span className="pay-channel-name">{item.label}</span>
                    <span className="pay-channel-desc">{item.description}</span>
                  </span>
                  {channel === item.key && <Icon name="check" size={16} className="pay-channel-check" />}
                </button>
              ))}
            </div>

            {stage === 'paying' && (
              <div className="pay-progress" role="status" aria-live="polite">
                <span className="pay-progress-spinner" aria-hidden="true" />
                <span>{progress || '支付处理中…'}</span>
              </div>
            )}

            <button
              type="button"
              className="pay-primary-btn"
              onClick={() => void handlePay()}
              disabled={stage === 'paying'}
            >
              {stage === 'paying' ? '支付处理中…' : `确认支付 ¥${order.amount}`}
            </button>
            <p className="pay-sheet-footnote">
              这是演示支付，不会实际扣款。
            </p>
          </>
        )}
      </div>
    </div>
  );
};
