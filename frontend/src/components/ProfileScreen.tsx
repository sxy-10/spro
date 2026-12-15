import React, { useState, useMemo, useEffect, useRef } from 'react';
import { Icon } from './Icon';
import { request } from '../api';
import {
  ProfileFavoriteItem,
  ProfileSubscriptionItem,
  ProfileFootprintItem
} from '../types';
import type { Favorite, Footprint, Subscription } from '../lib/userCenter';
import { addSubscription } from '../lib/userCenter';

type ActiveModalType = 'favorites' | 'subscriptions' | 'footprint' | 'settings' | 'editProfile' | null;

interface ProfileScreenProps {
  /** S1：进入「我的订单」下钻页 */
  onOpenOrders?: () => void;
  onOpenNotifications?: () => void;
  /** 进入独立的线路预订单页，而不是在「我的」页内展开 */
  onOpenBooking?: () => void;
  onOpenExplore?: () => void;
  nickname: string;
  isLoggedIn?: boolean;
  onLogout: () => void;
  onOpenLogin?: () => void;
  onNavigateToAgent?: (prompt: string) => void;
}

const AVATAR_EMOJI_OPTIONS = ['🐼', '🏔️', '🎒', '✈️', '🌊', '🧳'];

/** 头像最长边像素。localStorage 只有 5MB，原图直接存会写爆，统一缩到 256 */
const AVATAR_MAX_EDGE = 256;

/** 判断本地存的是本机图片（data URL）还是内置 emoji */
const isImageAvatarValue = (value: string) => value.startsWith('data:image/');

/** 读取本机图片并等比缩小为 JPEG data URL */
function readLocalImageAsAvatar(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      const scale = Math.min(1, AVATAR_MAX_EDGE / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext('2d');
      if (!context) {
        URL.revokeObjectURL(objectUrl);
        reject(new Error('canvas 不可用'));
        return;
      }
      // JPEG 不支持透明，先铺白底，避免 PNG 透明区变黑
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(objectUrl);
      resolve(canvas.toDataURL('image/jpeg', 0.85));
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('图片解码失败'));
    };
    image.src = objectUrl;
  });
}

export const ProfileScreen: React.FC<ProfileScreenProps> = ({
  nickname,
  isLoggedIn = true,
  onLogout,
  onOpenLogin,
  onNavigateToAgent,
  onOpenOrders,
  onOpenNotifications,
  onOpenBooking,
  onOpenExplore
}) => {
  // 弹窗状态
  const [activeModal, setActiveModal] = useState<ActiveModalType>(null);

  // S1：待支付订单数（登录后才拉，失败静默 —— 只是入口角标，不影响主流程）
  const [pendingOrderCount, setPendingOrderCount] = useState<number | null>(null);
  useEffect(() => {
    if (!isLoggedIn) {
      setPendingOrderCount(null);
      return;
    }
    let cancelled = false;
    request<{ total: number }>('/orders?page=1&size=1&status=CREATED')
      .then((data) => { if (!cancelled) setPendingOrderCount(Number(data.total) || 0); })
      .catch(() => { if (!cancelled) setPendingOrderCount(null); });
    return () => { cancelled = true; };
  }, [isLoggedIn]);

  // 收藏夹状态
  const [favorites, setFavorites] = useState<Array<ProfileFavoriteItem & {isPublic: boolean; canShare: boolean}>>([]);
  const [favoriteCategory, setFavoriteCategory] = useState<'全部' | '路线' | '景点' | '美食'>('全部');

  // 订阅话题状态
  const [subscriptions, setSubscriptions] = useState<ProfileSubscriptionItem[]>([]);
  const [topic, setTopic] = useState('');

  // 足迹状态
  const [footprints, setFootprints] = useState<ProfileFootprintItem[]>([]);
  const [newCityName, setNewCityName] = useState('');
  const [newCityProvince, setNewCityProvince] = useState('');
  const [showAddCityForm, setShowAddCityForm] = useState(false);

  const [unread,setUnread] = useState(0);
  const [centerLoading,setCenterLoading] = useState(false);
  const [centerError,setCenterError] = useState('');
  const [centerVersion,reloadCenter] = useState(0);
  const refreshCenter = () => reloadCenter(value => value + 1);

  useEffect(() => {
    if (!isLoggedIn) {
      setFavorites([]); setSubscriptions([]); setFootprints([]);
      setUnread(0); setCenterError(''); setCenterLoading(false);
      return;
    }
    let active = true;
    setCenterLoading(true);
    setCenterError('');
    void Promise.allSettled([
      request<Favorite[]>('/favorites?size=100').then(items => {
        if (active) setFavorites(items.map(item => ({
          id:item.id,title:item.title,description:item.subtitle || '',
          category:item.target_type === 'POI' ? '景点' : '路线',badgeText:'已收藏',
          planPrompt:`请把「${item.title}」纳入旅行规划`,isPublic:Boolean(item.is_public),canShare:item.target_type!=='ITINERARY'
        })));
      }),
      request<Subscription[]>('/subscriptions?size=100').then(items => {
        if (active) setSubscriptions(items.map(item => ({
          id:item.id,title:item.title || item.target_id,description:item.topic_type==='PRODUCT' ? '线路' : item.topic_type==='POI' ? '景点' : '旅行话题',frequency:'订阅',enabled:Boolean(item.enabled),
          checkPrompt:`介绍一下「${item.title || item.target_id}」的旅行建议`
        })));
      }),
      request<Footprint[]>('/footprints?size=100').then(items => {
        if (active) setFootprints(items.map(item => ({
          id:item.id,cityName:item.city,provinceName:item.province || '未填写',
          yearString:item.visited_at.slice(0,7),description:item.note || '已打卡'
        })));
      }),
      request<{unread_count:number}>('/notifications/unread-count').then(result => {
        if (active) setUnread(result.unread_count);
      })
    ]).then(results => {
      if (!active) return;
      setCenterLoading(false);
      if (results.some(result => result.status==='rejected')) setCenterError('部分个人数据加载失败');
    });
    return () => { active=false; };
  },[isLoggedIn,centerVersion]);

  function openCenter(modal: ActiveModalType) {
    if (!isLoggedIn) { onOpenLogin?.(); return; }
    setActiveModal(modal);
  }

  // 偏好设置状态
  const [preferences, setPreferences] = useState({
    zeroTurnaround: true,
    purePlayNoShopping: true,
    antiCrowdAlert: true,
    budgetLevel: '品质轻奢 (¥5k-10k)'
  });

  // 用户资料自定义（持久化于本地）
  const [customNickname, setCustomNickname] = useState(() => {
    return localStorage.getItem('profile_nickname') || nickname || '旅行家';
  });
  const [customAvatar, setCustomAvatar] = useState(() => {
    return localStorage.getItem('profile_avatar') || '🐼';
  });
  // 提示信息 Toast
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 2200);
  };

  // 本机图片上传：隐藏的 file input 由「从本机选择图片」按钮触发
  const avatarFileInputRef = useRef<HTMLInputElement>(null);
  const [isReadingAvatarImage, setIsReadingAvatarImage] = useState(false);

  const handleAvatarFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // 同一个文件连续选两次也要能触发 change，所以读完就清空
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showToast('请选择图片文件（JPG / PNG / WebP）');
      return;
    }
    setIsReadingAvatarImage(true);
    try {
      setCustomAvatar(await readLocalImageAsAvatar(file));
    } catch {
      showToast('图片读取失败，请换一张试试');
    } finally {
      setIsReadingAvatarImage(false);
    }
  };

  useEffect(() => {
    if (nickname && nickname !== '旅行家' && !localStorage.getItem('profile_nickname')) {
      setCustomNickname(nickname);
    }
  }, [nickname]);

  // 当弹窗打开时锁定背景滚动，防止蒙层随底层页面上移或漏出底层卡片
  useEffect(() => {
    const screenBody = document.querySelector('.mobile-screen-body') as HTMLElement | null;
    if (!screenBody) return;
    if (activeModal) {
      const prevOverflow = screenBody.style.overflow;
      screenBody.style.overflow = 'hidden';
      return () => {
        screenBody.style.overflow = prevOverflow;
      };
    }
  }, [activeModal]);

  // 过滤后的收藏列表
  const filteredFavorites = useMemo(() => {
    if (favoriteCategory === '全部') return favorites;
    return favorites.filter((f) => f.category === favoriteCategory);
  }, [favorites, favoriteCategory]);

  // 统计已点亮省份
  const visitedProvinces = useMemo(() => {
    const set = new Set<string>();
    footprints.forEach((f) => {
      if (f.provinceName) set.add(f.provinceName);
    });
    return Array.from(set);
  }, [footprints]);

  // 移除收藏
  const handleRemoveFavorite = async (favId: string, favTitle: string) => {
    try {
      // 必须显式传 {}：DELETE 不带请求体时前后端签名摘要不一致（后端按 JSON.stringify(req.body)='{}' 计算），会被判 403 请求签名无效
      await request(`/favorites/${favId}`,'DELETE',{});
      setFavorites(prev => prev.filter(item => item.id !== favId));
      showToast(`已从收藏夹移除「${favTitle}」`);
    } catch (error) { showToast(error instanceof Error ? error.message : '移除失败'); }
  };

  // 切换订阅状态
  const handleToggleSubscription = async (subId: string) => {
    const sub = subscriptions.find(item => item.id===subId);
    if (!sub) return;
    try {
      await request(`/subscriptions/${subId}`,'PATCH',{enabled:!sub.enabled});
      refreshCenter();
    } catch (error) { showToast(error instanceof Error ? error.message : '更新失败'); }
  };

  // 唤起智能体规划
  const handleLaunchAgent = (promptText: string) => {
    setActiveModal(null);
    if (onNavigateToAgent) {
      onNavigateToAgent(promptText);
    }
  };

  // 点亮新城市
  const handleAddFootprint = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCityName.trim()) return;
    try {
      await request('/footprints','POST',{city:newCityName.trim(),province:newCityProvince.trim()});
    } catch (error) { showToast(error instanceof Error ? error.message : '打卡失败'); return; }
    refreshCenter();
    setNewCityName('');
    setNewCityProvince('');
    setShowAddCityForm(false);
    showToast(`已打卡「${newCityName.trim()}」`);
  };

  // 保存个人资料
  const handleSaveProfile = (nick: string, av: string) => {
    setCustomNickname(nick);
    setCustomAvatar(av);
    localStorage.setItem('profile_nickname', nick);
    localStorage.setItem('profile_avatar', av);
    setActiveModal(null);
    showToast('个人资料已成功更新');
  };

  return (
    <div className="screen-profile-container">
      {/* 浮动轻量 Toast 反馈 */}
      {toastMessage && <div className="profile-floating-toast">{toastMessage}</div>}
      {centerLoading && <p role="status">正在加载个人数据…</p>}
      {centerError && <p role="alert">{centerError} <button type="button" onClick={refreshCenter}>重试</button></p>}

      {/* 顶部标题栏 */}
      <div className="profile-top-header">
        <h2 className="profile-header-title">我的</h2>
        <button
          type="button"
          className="nav-icon-button"
          aria-label="设置菜单"
          onClick={() => setActiveModal('settings')}
          title="偏好设置"
        >
          <Icon name="settings" size={22} />
        </button>
      </div>

      {/* 用户基本信息名片 */}
      <div className="profile-user-card">
        <div
          className="user-avatar-circle"
          onClick={() => setActiveModal('editProfile')}
          title="点击更换头像与昵称"
        >
          {isImageAvatarValue(customAvatar) ? (
            <img className="user-avatar-image" src={customAvatar} alt="我的头像" />
          ) : (
            <span>{customAvatar}</span>
          )}
        </div>
        <div className="user-text-info">
          <div className="user-nickname-row">
            <span className="user-nickname">{customNickname}</span>
            <button
              type="button"
              className="btn-edit-nickname-mini"
              onClick={() => setActiveModal('editProfile')}
              aria-label="编辑昵称"
            >
              <Icon name="edit" size={14} />
            </button>
          </div>
          <div className="user-membership-badge">
            {isLoggedIn ? '已登录' : '游客'}
          </div>
        </div>
        {!isLoggedIn && onOpenLogin && (
          <button type="button" className="pill-login-btn" onClick={onOpenLogin}>
            登录/注册
          </button>
        )}
      </div>

      {/* 收藏与订阅双统计卡片 */}
      <div className="profile-stats-grid">
        <div
          className="stat-pill-card"
          role="button"
          tabIndex={0}
          onClick={() => openCenter('favorites')}
        >
          <div className="stat-title-label">我的收藏</div>
          <div className="stat-count-sub">收藏夹 · {favorites.length}</div>
        </div>
        <div
          className="stat-pill-card"
          role="button"
          tabIndex={0}
          onClick={() => openCenter('subscriptions')}
        >
          <div className="stat-title-label">我的订阅</div>
          <div className="stat-count-sub">话题夹 · {subscriptions.filter((s) => s.enabled).length} 活跃</div>
        </div>
      </div>

      {/* 我的足迹卡片 */}
      <div
        className="profile-footprint-card"
        role="button"
        tabIndex={0}
        onClick={() => openCenter('footprint')}
        title="点击查看打卡城市与足迹详情"
      >
        <div className="card-inner-header">
          <div className="footprint-main-title">
            <span>我的足迹</span>
            <Icon name="arrow-right" size={14} className="card-arrow-mini" />
          </div>
          <div className="footprint-subtitle">
            已点亮 {footprints.length} 个城市 · {visitedProvinces.length} 个省份
          </div>
        </div>

        <div className="footprint-tags-row">
          <div className="provinces-chips">
            {visitedProvinces.slice(0, 5).map((prov, idx) => (
              <React.Fragment key={prov}>
                {idx > 0 && <span className="chip-dot">·</span>}
                <span className="province-chip">{prov}</span>
              </React.Fragment>
            ))}
            {visitedProvinces.length > 5 && <span className="province-chip">+{visitedProvinces.length - 5}</span>}
          </div>
        </div>
      </div>

      {/* 我的订单入口（S1） */}
      {isLoggedIn && (
        <div
          className="profile-orders-entry-card"
          role="button"
          tabIndex={0}
          onClick={onOpenOrders}
          title="查看订单、支付与退款"
        >
          <div className="collection-card-title">
            <span>
              我的订单
              {pendingOrderCount ? ` · ${pendingOrderCount} 笔待支付` : ''}
            </span>
            <Icon name="arrow-right" size={14} className="card-arrow-mini" />
          </div>
          <div className="collection-card-desc">
            待支付 / 已支付 / 已退款全状态，支持在线支付、取消与申请退款
          </div>
        </div>
      )}

      {/* 线路预订入口：跳转到独立预订页 */}
      {(!isLoggedIn || onOpenNotifications) && <button type="button" className="booking-launch-card" onClick={() => isLoggedIn ? onOpenNotifications?.() : onOpenLogin?.()}>
        <Icon name="bell" size={18} /> 通知中心{unread > 0 && <strong aria-label={`${unread} 条未读通知`}> ● {unread}</strong>}
      </button>}
      <button type="button" className="booking-launch-card" onClick={onOpenBooking}>
        <span className="booking-launch-icon" aria-hidden="true"><Icon name="ticket" size={20} /></span>
        <span className="booking-launch-copy">
          <strong>出行线路快速预订</strong>
          <small>常规预订 / 限时秒杀 · 选线路、填人数手机号即可下单</small>
        </span>
        <span className="booking-launch-cta">
          去预订 <Icon name="arrow-right" size={14} />
        </span>
      </button>

      {/* 管理中台入口已移除：管理端统一收归 Web（/agency/*、/platform/*） */}

      {/* 登录/退出登录按钮 */}
      {isLoggedIn ? (
        <button type="button" className="profile-logout-button" onClick={onLogout}>
          <Icon name="logout" size={15} />
          <span>退出登录</span>
        </button>
      ) : (
        <button type="button" className="profile-login-button" onClick={onOpenLogin}>
          <span><Icon name="lock" size={15} /> 登录 / 注册账号（同步云端资产）</span>
        </button>
      )}

      {/* ========================================================
          弹窗 1：【我的收藏】（Favorites Modal）
         ======================================================== */}
      {activeModal === 'favorites' && (
        <div className="profile-modal-backdrop" onClick={() => setActiveModal(null)}>
          <div className="profile-modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header-row">
              <div className="modal-title-box">
                <h3 className="modal-title"><Icon name="star" size={17} className="modal-title-icon" />我的收藏</h3>
                <span className="modal-badge-count">{favorites.length} 个灵感</span>
              </div>
              <button type="button" className="btn-modal-close" onClick={() => setActiveModal(null)} aria-label="关闭弹窗"><Icon name="close" size={16} /></button>
            </div>

            {/* 分类过滤 Tab */}
            <div className="modal-segment-tabs">
              {(['全部', '路线', '景点', '美食'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  className={`modal-segment-btn ${favoriteCategory === tab ? 'active' : ''}`}
                  onClick={() => setFavoriteCategory(tab)}
                >
                  {tab}
                </button>
              ))}
            </div>

            {/* 收藏列表 */}
            <div className="modal-scroll-list">
              {filteredFavorites.length === 0 ? (
                <div className="modal-empty-state">
                  <p>{favorites.length ? '这个分类还没有收藏。' : '在探索页的地点和推荐线路上点「收藏」，就会出现在这里。'}</p>
                  <button type="button" className="order-btn" onClick={onOpenExplore}>去探索</button>
                  <button type="button" className="order-btn" onClick={onOpenBooking}>选线路</button>
                </div>
              ) : (
                filteredFavorites.map((item) => (
                  <div key={item.id} className="profile-fav-card">
                    <div className="fav-card-top">
                      <span className="fav-category-tag">{item.category}</span>
                      <h4 className="fav-card-title">{item.title}</h4>
                      <span className="fav-badge-status">{item.badgeText}</span>
                    </div>
                    <p className="fav-card-desc">{item.description}</p>
                    <div className="fav-card-footer">
                      <button
                        type="button"
                        className="btn-ghost-mini danger"
                        onClick={() => handleRemoveFavorite(item.id, item.title)}
                      >
                        取消收藏
                      </button>
                      {item.canShare && <button type="button" className="btn-ghost-mini" onClick={async () => {
                        try { await request(`/favorites/${item.id}`,'PATCH',{is_public:!item.isPublic}); refreshCenter(); }
                        catch (error) { showToast(error instanceof Error ? error.message : '更新失败'); }
                      }}>{item.isPublic ? '设为私密' : '公开收藏'}</button>}
                      <button
                        type="button"
                        className="btn-plan-fav"
                        onClick={() => handleLaunchAgent(item.planPrompt)}
                      >
                        <span><Icon name="sparkles" size={14} /> 规划这些地点</span>
                        <Icon name="arrow-right" size={14} />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          弹窗 2：【我的订阅】（Subscriptions Modal）
         ======================================================== */}
      {activeModal === 'subscriptions' && (
        <div className="profile-modal-backdrop" onClick={() => setActiveModal(null)}>
          <div className="profile-modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header-row">
              <div className="modal-title-box">
                <h3 className="modal-title"><Icon name="bell" size={17} className="modal-title-icon" />我的订阅</h3>
                <span className="modal-badge-count">
                  {subscriptions.filter((s) => s.enabled).length} 个开启中
                </span>
              </div>
              <button type="button" className="btn-modal-close" onClick={() => setActiveModal(null)} aria-label="关闭弹窗"><Icon name="close" size={16} /></button>
            </div>

            <p className="modal-intro-text">
              可以在探索页订阅城市或推荐线路，也可以在这里直接添加城市。
            </p>

            <div className="modal-scroll-list">
              <form className="sub-add-form" onSubmit={async event => {
                event.preventDefault();
                if (!topic.trim()) return;
                try { await addSubscription('CITY',topic.trim()); setTopic(''); refreshCenter(); }
                catch (error) { showToast(error instanceof Error ? error.message : '添加失败'); }
              }}>
                <input className="sub-add-input" value={topic} onChange={e => setTopic(e.target.value)} maxLength={50} placeholder="输入城市名称" aria-label="订阅城市" />
                <button type="submit" className="sub-add-submit" disabled={!topic.trim()}>添加订阅</button>
              </form>
              {!centerLoading && subscriptions.length===0 && (
                <div className="modal-empty-state">
                  <p>还没有订阅，可以去探索看看感兴趣的城市和线路。</p>
                  <button type="button" className="order-btn" onClick={onOpenExplore}>去探索</button>
                </div>
              )}
              {subscriptions.map((sub) => (
                <div key={sub.id} className="profile-sub-card">
                  <div className="sub-card-header">
                    <div className="sub-title-row">
                      <h4 className="sub-card-title">{sub.title}</h4>
                      <span className="sub-freq-chip">{sub.frequency}</span>
                    </div>
                    <label className="toggle-switch-ui" aria-label={`切换订阅 ${sub.title}`}>
                      <input
                        type="checkbox"
                        checked={sub.enabled}
                        onChange={() => handleToggleSubscription(sub.id)}
                      />
                      <span className="toggle-slider"></span>
                    </label>
                  </div>
                  <p className="sub-card-desc">{sub.description}</p>
                  <div className="sub-card-footer">
                    <span className={`sub-status-indicator ${sub.enabled ? 'active' : 'inactive'}`}>
                      {sub.enabled ? (
                        <><span className="status-dot" style={{ background: '#10b981' }} />已开启</>
                      ) : (
                        <><span className="status-dot" style={{ background: '#9ca3af' }} />已暂停</>
                      )}
                    </span>
                    <button
                      type="button"
                      className="btn-check-radar"
                      onClick={() => handleLaunchAgent(sub.checkPrompt)}
                    >
                      <span>了解目的地 <Icon name="arrow-right" size={13} /></span>
                    </button>
                    <button type="button" className="btn-ghost-mini danger" onClick={async ()=>{
                      try { await request(`/subscriptions/${sub.id}`,'DELETE',{}); refreshCenter(); }
                      catch (error) { showToast(error instanceof Error ? error.message : '取消失败'); }
                    }}>取消订阅</button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          弹窗 3：【我的足迹】（Footprints Modal）
         ======================================================== */}
      {activeModal === 'footprint' && (
        <div className="profile-modal-backdrop" onClick={() => setActiveModal(null)}>
          <div className="profile-modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header-row">
              <div className="modal-title-box">
                <h3 className="modal-title"><Icon name="map" size={17} className="modal-title-icon" />我的旅行足迹</h3>
                <span className="modal-badge-count">{footprints.length} 个城市</span>
              </div>
              <button type="button" className="btn-modal-close" onClick={() => setActiveModal(null)} aria-label="关闭弹窗"><Icon name="close" size={16} /></button>
            </div>

            <div className="footprint-stats-summary-bar">
              <div className="fp-summary-item">
                <div className="fp-num">{visitedProvinces.length}</div>
                <div className="fp-label">省份点亮</div>
              </div>
              <div className="fp-summary-item">
                <div className="fp-num">{footprints.length}</div>
                <div className="fp-label">探索城市</div>
              </div>
              <div className="fp-summary-item">
                <div className="fp-num">1,280</div>
                <div className="fp-label">总里程 km</div>
              </div>
            </div>

            {/* 点亮新城市操作 */}
            {!showAddCityForm ? (
              <button
                type="button"
                className="btn-trigger-add-city"
                onClick={() => setShowAddCityForm(true)}
              >
                <span>+ 点亮新探索的城市</span>
              </button>
            ) : (
              <form className="add-city-form" onSubmit={handleAddFootprint}>
                <div className="add-city-inputs">
                  <input
                    type="text"
                    placeholder="城市名称 (如：西安)"
                    value={newCityName}
                    onChange={(e) => setNewCityName(e.target.value)}
                    className="city-input"
                    autoFocus
                    required
                  />
                  <input
                    type="text"
                    placeholder="所属省份 (如：陕西)"
                    value={newCityProvince}
                    onChange={(e) => setNewCityProvince(e.target.value)}
                    className="city-input"
                  />
                </div>
                <div className="add-city-actions">
                  <button type="button" className="btn-cancel-add" onClick={() => setShowAddCityForm(false)}>
                    取消
                  </button>
                  <button type="submit" className="btn-confirm-add">
                    确认点亮
                  </button>
                </div>
              </form>
            )}

            <div className="modal-scroll-list">
              {!centerLoading && footprints.length===0 && <p>还没有打卡记录。</p>}
              {footprints.map((fp) => (
                <div key={fp.id} className="footprint-timeline-item">
                  <Icon name="map-pin" size={17} className="fp-location-icon" />
                  <div className="fp-info-content">
                    <div className="fp-city-row">
                      <span className="fp-city-name">{fp.cityName}</span>
                      <span className="fp-province-name">{fp.provinceName}</span>
                      <span className="fp-year-badge">{fp.yearString}年</span>
                    </div>
                    <p className="fp-desc-text">{fp.description}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          弹窗 5：【设置与偏好】（Settings Modal）
         ======================================================== */}
      {activeModal === 'settings' && (
        <div className="profile-modal-backdrop" onClick={() => setActiveModal(null)}>
          <div className="profile-modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header-row">
              <h3 className="modal-title"><Icon name="settings" size={17} className="modal-title-icon" />偏好设置与系统</h3>
              <button type="button" className="btn-modal-close" onClick={() => setActiveModal(null)} aria-label="关闭弹窗"><Icon name="close" size={16} /></button>
            </div>

            <div className="settings-section-block">
              <div className="settings-section-title">旅行偏好</div>

              <div className="setting-toggle-row">
                <div className="setting-toggle-label">
                  <div className="setting-name">0 回头路优先模式</div>
                  <div className="setting-desc">严格审查闭环单向动线，规避折返逆流</div>
                </div>
                <label className="toggle-switch-ui">
                  <input
                    type="checkbox"
                    checked={preferences.zeroTurnaround}
                    onChange={(e) => setPreferences({ ...preferences, zeroTurnaround: e.target.checked })}
                  />
                  <span className="toggle-slider"></span>
                </label>
              </div>

              <div className="setting-toggle-row">
                <div className="setting-toggle-label">
                  <div className="setting-name">纯玩无购物严选</div>
                  <div className="setting-desc">过滤一切隐形购物店与商业定点提成</div>
                </div>
                <label className="toggle-switch-ui">
                  <input
                    type="checkbox"
                    checked={preferences.purePlayNoShopping}
                    onChange={(e) => setPreferences({ ...preferences, purePlayNoShopping: e.target.checked })}
                  />
                  <span className="toggle-slider"></span>
                </label>
              </div>

              <div className="setting-toggle-row">
                <div className="setting-toggle-label">
                  <div className="setting-name">避挤防堵与错峰预警</div>
                  <div className="setting-desc">优先在非高峰时段排布热门世界遗产地标</div>
                </div>
                <label className="toggle-switch-ui">
                  <input
                    type="checkbox"
                    checked={preferences.antiCrowdAlert}
                    onChange={(e) => setPreferences({ ...preferences, antiCrowdAlert: e.target.checked })}
                  />
                  <span className="toggle-slider"></span>
                </label>
              </div>
            </div>

            <div className="settings-section-block">
              <div className="settings-section-title">预算档位倾向</div>
              <div className="budget-level-selector">
                {['经济舒适 (¥3k-5k)', '品质轻奢 (¥5k-10k)', '高端定制 (¥10k+)'].map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    className={`budget-lvl-btn ${preferences.budgetLevel === lvl ? 'active' : ''}`}
                    onClick={() => {
                      setPreferences({ ...preferences, budgetLevel: lvl });
                      showToast(`预算档位已更新为「${lvl}」`);
                    }}
                  >
                    {lvl}
                  </button>
                ))}
              </div>
            </div>

          </div>
        </div>
      )}

      {/* ========================================================
          弹窗 6：【编辑个人资料】（Edit Profile Modal）
         ======================================================== */}
      {activeModal === 'editProfile' && (
        <div className="profile-modal-backdrop" onClick={() => setActiveModal(null)}>
          <div className="profile-modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header-row">
              <h3 className="modal-title"><Icon name="edit" size={17} className="modal-title-icon" />编辑个人资料</h3>
              <button type="button" className="btn-modal-close" onClick={() => setActiveModal(null)} aria-label="关闭弹窗"><Icon name="close" size={16} /></button>
            </div>

            <div className="edit-profile-form">
              <div className="edit-avatar-group">
                <label className="edit-form-label">选择头像</label>
                <div className="avatar-options-grid">
                  {/* 本机图片：已选时展示为第一个可点选的圆形缩略图 */}
                  <button
                    type="button"
                    className={`avatar-option-pill avatar-upload-pill ${isImageAvatarValue(customAvatar) ? 'active' : ''}`}
                    onClick={() => avatarFileInputRef.current?.click()}
                    disabled={isReadingAvatarImage}
                    title="从本机选择图片"
                    aria-label="从本机选择头像图片"
                  >
                    {isImageAvatarValue(customAvatar) ? (
                      <img className="avatar-option-image" src={customAvatar} alt="当前头像" />
                    ) : (
                      <Icon name="plus" size={18} />
                    )}
                  </button>
                  {AVATAR_EMOJI_OPTIONS.map((av) => (
                    <button
                      key={av}
                      type="button"
                      className={`avatar-option-pill ${customAvatar === av ? 'active' : ''}`}
                      onClick={() => setCustomAvatar(av)}
                    >
                      {av}
                    </button>
                  ))}
                </div>
                <input
                  ref={avatarFileInputRef}
                  type="file"
                  accept="image/*"
                  className="avatar-file-input"
                  onChange={handleAvatarFileChange}
                />
                <span className="edit-form-hint">
                  {isReadingAvatarImage ? '正在读取本机图片…' : '点击 + 从本机选择图片，也可以选下面的内置标识'}
                </span>
              </div>

              <div className="edit-field-group">
                <label className="edit-form-label">我的昵称</label>
                <input
                  type="text"
                  value={customNickname}
                  onChange={(e) => setCustomNickname(e.target.value)}
                  placeholder="输入您的旅行家昵称"
                  className="profile-edit-input"
                  maxLength={16}
                />
              </div>

              <button
                type="button"
                className="btn-save-profile-action"
                onClick={() => handleSaveProfile(customNickname, customAvatar)}
              >
                保存并应用
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
