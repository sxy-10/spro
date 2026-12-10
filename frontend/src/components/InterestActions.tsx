import { useState } from 'react';
import { isLoggedIn } from '../lib/session';
import { addFavorite, addSubscription, type FavoriteTarget } from '../lib/userCenter';
import { Icon } from './Icon';

interface InterestActionsProps {
  favorite: { type: FavoriteTarget; id: string; label: string };
  subscription?: { type: 'CITY' | 'PRODUCT' | 'POI'; id: string; label: string };
  onOpenLogin?: () => void;
  saveInterest?: (kind: 'favorite' | 'subscription') => Promise<unknown>;
}

export function InterestActions({ favorite, subscription, onOpenLogin, saveInterest }: InterestActionsProps) {
  const [pending, setPending] = useState<'favorite' | 'subscription' | null>(null);
  const [savedFavorite, setSavedFavorite] = useState(false);
  const [savedSubscription, setSavedSubscription] = useState(false);
  const [notice, setNotice] = useState('');

  async function save(kind: 'favorite' | 'subscription') {
    if (pending) return;
    if (!isLoggedIn()) {
      if (onOpenLogin) onOpenLogin();
      else setNotice('请登录后保存。');
      return;
    }
    setPending(kind);
    setNotice('');
    try {
      if (kind === 'favorite') {
        if (saveInterest) await saveInterest(kind);
        else await addFavorite(favorite.type, favorite.id);
        setSavedFavorite(true);
        setNotice('已保存到「我的收藏」。');
      } else if (subscription) {
        if (saveInterest) await saveInterest(kind);
        else await addSubscription(subscription.type, subscription.id);
        setSavedSubscription(true);
        setNotice('已保存到「我的订阅」。');
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '保存失败，请重试。');
    } finally {
      setPending(null);
    }
  }

  const favoriteLabel = pending === 'favorite' ? '收藏中…' : savedFavorite ? '已收藏' : favorite.label;
  const subscriptionLabel = pending === 'subscription' ? '订阅中…' : savedSubscription ? '已订阅' : subscription?.label;
  return <div className="interest-actions">
    <div className="interest-action-row">
      <button className="order-btn" type="button" aria-pressed={savedFavorite}
        disabled={Boolean(pending) || savedFavorite} onClick={()=>void save('favorite')}>
        <Icon name="heart" size={16} fill={savedFavorite ? 'currentColor' : 'none'} /> {favoriteLabel}
      </button>
      {subscription && <button className="order-btn" type="button" aria-pressed={savedSubscription}
        disabled={Boolean(pending) || savedSubscription} onClick={()=>void save('subscription')}>
        <Icon name="bell" size={16} fill={savedSubscription ? 'currentColor' : 'none'} /> {subscriptionLabel}
      </button>}
    </div>
    {notice && <p className="interest-action-notice" role="status">{notice}</p>}
  </div>;
}
