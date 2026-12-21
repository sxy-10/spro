import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { request, isLoggedIn, logout } from './api';
import { useSession } from './hooks/useAuth';
import { restoreSession } from './lib/auth';
import { LoginScreen } from './components/LoginScreen';
import {
  ActiveTabKey,
  DetailedItinerary,
  ChatMessageItem
} from './types';
import {
  defaultPrototypeItinerary,
} from './mockData';
import { MobileShell } from './components/MobileShell';
import { TabBar } from './components/TabBar';
import { Icon } from './components/Icon';
import { ExportModal } from './components/ExportModal';
import { deriveAllowedScreens, deriveVisibleTabs, isScreenAllowed } from './lib/menuTabs';
import { refreshPermissions, watchPermissionChanges } from './lib/permissionSync';
import { track } from './lib/track';
import { ItineraryListScreen } from './components/ItineraryListScreen';
import type { RouteDetailItem } from './components/ExploreRouteDetail';
import { displayPlan, isExamplePlan, localPlanText, readLocalPlans, saveLocalPlan } from './lib/itineraries';

const guestChatKey = 'travel_guest_chat_v1';
function readGuestChat(): ChatMessageItem[] {
  try {
    const value = JSON.parse(localStorage.getItem(guestChatKey) || '[]');
    return Array.isArray(value) ? value.slice(-100).filter(row => typeof row?.content === 'string' && ['user','agent'].includes(row.sender)) : [];
  } catch { return []; }
}

const PlanScreen = lazy(() => import('./components/PlanScreen').then(module => ({ default: module.PlanScreen })));
const ChatScreen = lazy(() => import('./components/ChatScreen').then(module => ({ default: module.ChatScreen })));
const NotificationsScreen = lazy(() => import('./components/NotificationsScreen').then(module => ({ default: module.NotificationsScreen })));
const ItineraryScreen = lazy(() => import('./components/ItineraryScreen').then(module => ({ default: module.ItineraryScreen })));
const ExploreScreen = lazy(() => import('./components/ExploreScreen').then(module => ({ default: module.ExploreScreen })));
const ExploreRouteDetail = lazy(() => import('./components/ExploreRouteDetail').then(module => ({ default: module.ExploreRouteDetail })));
const ConsultChatScreen = lazy(() => import('./components/ConsultChatScreen').then(module => ({ default: module.ConsultChatScreen })));
const ProfileScreen = lazy(() => import('./components/ProfileScreen').then(module => ({ default: module.ProfileScreen })));
const OrdersScreen = lazy(() => import('./components/OrdersScreen').then(module => ({ default: module.OrdersScreen })));
const BookingScreen = lazy(() => import('./components/BookingScreen').then(module => ({ default: module.BookingScreen })));

export default function App() {
  const [user, setUser] = useState<any>(null);
  // 当前激活的屏幕/标签
  const [currentTab, setCurrentTab] = useState<ActiveTabKey>('plan');
  const [noticeTargetId, setNoticeTargetId] = useState<string | null>(null);
  const [showLoginModal, setShowLoginModal] = useState(false);
  const [homeRoute, setHomeRoute] = useState<RouteDetailItem | null>(null);

  // 组员4：会话仓库是全局真相来源——被 401 踢下线时自动回到登录页
  const session = useSession();
  // 组员5：可见 Tab 与「管理中台」入口全部由 /v1/users/me/permissions 下发，
  // 不再读取 user.role —— 原 App.tsx:41-47 的 ADMIN/SUPER_ADMIN/AGENCY_ADMIN 硬编码已删除。
  const visibleTabs = deriveVisibleTabs(session.permissions, Boolean(session.accessToken));
  // 可达屏 = 可见 Tab + 下钻页。App 端只做 C 端，管理中台已收归 Web（/agency/finance 等）
  const allowedScreens = deriveAllowedScreens(session.permissions, Boolean(session.accessToken));

  useEffect(() => {
    setUser(session.accessToken ? session.user : null);
  }, [session.accessToken, session.user]);

  // 组员4：VITE_AUTH_PERSIST=1 时，刷新页面用 refresh_token 静默续期
  useEffect(() => {
    let alive = true;
    localStorage.removeItem('travel_deepseek_api_key');
    void restoreSession().then((restored) => {
      if (alive && restored) setUser(restored);
    });
    return () => {
      alive = false;
    };
  }, []);

  // 组员5：挂载时 + 窗口重新可见时重新拉一次 menus/buttons。
  // 管理员在后台改完权限，用户刷新页面或切回前台即生效，无需重新登录。
  useEffect(() => {
    if (!session.accessToken) return;
    void refreshPermissions();
    return watchPermissionChanges();
  }, [session.accessToken]);

  // 权限收窄后，停留在已不可达的屏时自动退回首个可用 Tab（渲染层由 MobileShell 再兜一次）
  useEffect(() => {
    const loggedIn = Boolean(session.accessToken);
    if (isScreenAllowed(session.permissions, loggedIn, currentTab)) return;
    setCurrentTab(deriveVisibleTabs(session.permissions, loggedIn)[0]?.key ?? 'plan');
  }, [session.permissions, session.accessToken, currentTab]);
  
  // 方案数据
  const [itinerary, setItinerary] = useState<DetailedItinerary>(defaultPrototypeItinerary);
  const [latestDraft,setLatestDraft]=useState<DetailedItinerary|null>(null);
  const [itineraryDetail,setItineraryDetail]=useState(false);
  const [serverPlan,setServerPlan]=useState<{id:string;version:number}|null>(null);
  const [guestPlans,setGuestPlans]=useState(readLocalPlans);
  const [listNotice,setListNotice]=useState('');
  const [planNotice,setPlanNotice]=useState('');
  const [savingPlan,setSavingPlan]=useState(false);
  const planOperation=useRef<AbortController|null>(null);
  // 消息数据
  const [messages, setMessages] = useState<ChatMessageItem[]>(readGuestChat);
  // 会话 ID 由后端 /ai/chat 首次返回，后续消息带上它才能接着同一会话落库。
  const [chatSessionId, setChatSessionId] = useState<string | null>(null);
  // 智能体生成中状态
  const [isGenerating, setIsGenerating] = useState(false);
  const [isReordering, setIsReordering] = useState(false);

  // 导出弹窗
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [exportContent, setExportContent] = useState('');
  // S1：导出溯源（是否真落库、落了哪条记录、哪个方案）
  const [exportMeta, setExportMeta] = useState<{ planId?: string; title?: string }>({});

  /**
   * 进入【智能体】页时默认落在哪个模式。
   *
   * 行程页的「咨询此行程」要把用户直接送进人工会话，而不是又回到 AI 对话里点一次；
   * ChatScreen 每次切页都会重新挂载，所以用这个值作为它的 initialMode 即可。
   */
  const [agentInitialMode, setAgentInitialMode] = useState<'ai' | 'consult'>('ai');

  const activeChat = useRef<AbortController | null>(null);
  const sessionOwner = session.user?.user_id ? String(session.user.user_id) : '';
  const [chatError,setChatError]=useState('');

  function stopChat() { activeChat.current?.abort(); }

  async function loadChatSessions(signal?:AbortSignal) {
    const result=await request<{list:Array<{session_id:string;title:string}>}>('/chat/sessions?sort=-last_active_at&size=30','GET',undefined,{signal});
    return result.list;
  }

  async function loadChat(id:string, signal?:AbortSignal) {
    const result=await request<{list:Array<{message_id:string;sender:string;content:string;created_at:string}>}>(
      `/chat/sessions/${id}/messages?sort=-created_at&size=100`,'GET',undefined,{signal});
    if (signal?.aborted || activeChat.current) return;
    setMessages([...result.list].reverse().map(row=>({
      id:row.message_id,sender:row.sender==='USER' ? 'user' : 'agent',content:row.content,
      createdAt:new Date(row.created_at).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})
    })));
    setChatSessionId(id);setChatError('');
  }

  useEffect(()=>{
    const controller=new AbortController();
    stopChat();
    setChatSessionId(null);setChatError('');
    if (!sessionOwner) {setMessages(readGuestChat());return;}
    setMessages([]);
    void loadChatSessions(controller.signal).then(list=>{
      if (list[0] && !controller.signal.aborted && !activeChat.current) return loadChat(list[0].session_id,controller.signal);
    }).catch(()=>{if(!controller.signal.aborted)setChatError('会话记录加载失败，可以继续发起新对话。');});
    return ()=>controller.abort();
  },[sessionOwner]);

  async function handleSendMessage(userText:string, attachments:string[]=[], attachmentNames:string[]=[]):Promise<boolean> {
    if (activeChat.current || !userText.trim()) return false;
    const controller=new AbortController();
    activeChat.current=controller;
    const time=()=>new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
    const userMessage:ChatMessageItem={id:`user_${Date.now()}`,sender:'user',content:userText,attachmentNames,createdAt:time()};
    setMessages(prev=>[...prev,userMessage]);setIsGenerating(true);setChatError('');
    try {
      const result=await request<{reply:string;session_id?:string;itinerary?:DetailedItinerary}>('/ai/chat','POST',{
        message:userText,session_id:chatSessionId || undefined,
        history:messages.slice(-6).map(message=>({sender:message.sender,content:message.content})),
        attachments:attachments.length ? attachments : undefined
      },{signal:controller.signal});
      if (controller.signal.aborted) return false;
      if (result.session_id) setChatSessionId(result.session_id);
      const draft=result.itinerary ? displayPlan({...result.itinerary,originRequest:userText}) : undefined;
      if (draft) setLatestDraft(draft);
      const reply:ChatMessageItem={
        id:`agent_${Date.now()}`,sender:'agent',content:result.reply,createdAt:time(),
        itinerary:draft
      };
      setMessages(prev=>[...prev,reply]);
      if (!sessionOwner) {
        try { localStorage.setItem(guestChatKey,JSON.stringify([...messages,userMessage,reply].slice(-100))); } catch {}
      }
      return true;
    } catch(err) {
      setChatError(controller.signal.aborted ? '已停止生成' : '暂时无法回复，请稍后重试。');
      setMessages(prev=>prev.filter(message=>message.id!==userMessage.id));
      return false;
    } finally {
      if (activeChat.current===controller) {
        setIsGenerating(false);
        activeChat.current=null;
      }
      if (controller.signal.aborted) {
        setMessages(prev=>prev.filter(message=>message.id!==userMessage.id));
      }
    }
  }

  function resetChat() {
    if (activeChat.current) return;
    if (messages.length && !window.confirm('开启新对话？')) return;
    setMessages([]);setChatSessionId(null);setChatError('');
    if (!sessionOwner) localStorage.removeItem(guestChatKey);
  }

  useEffect(()=>{
    const id=itinerary.planId;
    if (!itineraryDetail || currentTab!=='itinerary' || !id || id.startsWith('plan_')) return;
    const started=Date.now();
    return ()=>{
      const durationMs=Date.now()-started;
      if (durationMs>=1000) track('dwell','ITINERARY',id,{dwellSeconds:durationMs/1000,source:'itinerary'});
    };
  },[currentTab,itineraryDetail,itinerary.planId]);

  function openLocalPlan(plan:DetailedItinerary) {
    setPlanNotice('');setServerPlan(null);setItinerary(displayPlan(plan));
    setItineraryDetail(true);setCurrentTab('itinerary');
  }

  async function openSavedPlan(id:string) {
    const controller=new AbortController();
    planOperation.current?.abort();
    planOperation.current=controller;
    try {
      const data=await request<{version:number}>(`/users/me/plans/${id}`,'GET',undefined,{signal:controller.signal});
      if(controller.signal.aborted)return;
      setItinerary(displayPlan(data));setServerPlan({id,version:data.version});
      setPlanNotice('');setItineraryDetail(true);
    } finally {if(planOperation.current===controller)planOperation.current=null;}
  }

  function closeItinerary() {
    planOperation.current?.abort();
    planOperation.current=null;
    setIsReordering(false);setSavingPlan(false);setPlanNotice('');
    setItineraryDetail(false);
  }

  useEffect(()=>{
    closeItinerary();
    setLatestDraft(null);setServerPlan(null);setListNotice('');
    setExportModalOpen(false);
  },[sessionOwner]);

  function createItinerary() {
    closeItinerary();setAgentInitialMode('ai');setCurrentTab('agent');
  }

  async function handleReorderItinerary() {
    if (planOperation.current) return;
    const controller=new AbortController();
    planOperation.current=controller;
    setIsReordering(true);setPlanNotice('');
    try {
      const result=await request<unknown>('/ai/replan','POST',itinerary,{signal:controller.signal,timeoutMs:85000});
      if(controller.signal.aborted)return;
      const updated=displayPlan(result);
      if (isExamplePlan(itinerary)) updated.planId=`draft_${crypto.randomUUID()}`;
      setItinerary(updated);
      if (!serverPlan) setLatestDraft(updated);
      setPlanNotice('已更新每日安排。满意后点「保存行程」，保存到我的行程。');
    } catch(err) {
      if (!controller.signal.aborted) setPlanNotice('暂时无法重新规划，原行程已保留。');
    } finally {
      if(planOperation.current===controller){planOperation.current=null;setIsReordering(false);}
    }
  }

  function handleSaveItineraryEdit(updated: {title:string;budgetSummaryRmb:number;subTagText:string}) {
    const edited={...itinerary,...updated};
    setItinerary(edited);
    if (!serverPlan && !isExamplePlan(edited)) setLatestDraft(edited);
    setPlanNotice('修改已更新。点「保存行程」保存到我的行程。');
  }

  async function handleExportItinerary() {
    if (planOperation.current) return;
    const controller=new AbortController();
    planOperation.current=controller;
    setSavingPlan(true);setPlanNotice('');
    const plan=itinerary;
    try {
      const content=localPlanText(plan);
      const meta: { planId?: string; title: string } = { title: plan.title };
      if (sessionOwner && isLoggedIn()) {
        const saved=await request<{plan_id:string;version:number}>('/users/me/plans','POST',{
          plan,existingId:serverPlan?.id,version:serverPlan?.version
        },{signal:controller.signal});
        if(controller.signal.aborted)return;
        setServerPlan({id:saved.plan_id,version:saved.version});
        meta.planId = saved.plan_id;
      } else {
        setGuestPlans(saveLocalPlan(plan));
      }
      if(controller.signal.aborted)return;
      setLatestDraft(prev=>prev?.planId===plan.planId ? null : prev);
      setListNotice('已保存到「我的行程」。');
      setItineraryDetail(false);
      setExportContent(content);setExportMeta(meta);setExportModalOpen(true);
    } catch(err) {
      if(!controller.signal.aborted)setPlanNotice('行程未能保存，请稍后重试。');
    } finally {
      if(planOperation.current===controller){planOperation.current=null;setSavingPlan(false);}
    }
  }

  /**
   * AI 侧方案摘要，供「人工顾问」一键带到会话里。
   *
   * 直接取 itinerary 当前态 —— 和用户在【行程】页看到的是同一份内容，
   * 只带标题/周期/预算/路线这几个客服真正需要的信息，不带逐日明细，避免刷屏。
   */
  const buildPlanSummary = (): string | undefined => {
    if (!itinerary?.title) return undefined;
    return [
      `【AI 已生成方案，请顾问据此跟进】`,
      `标题：${itinerary.title}`,
      `周期：${itinerary.durationSummary}`,
      `路线：${itinerary.routeText}`,
      `预估预算：${itinerary.isEstimated ? '约 ' : ''}¥${itinerary.budgetSummaryRmb}（${itinerary.subTagText}）`
    ].join('\n');
  };

  function planRecommendedRoute(item: RouteDetailItem) {
    setHomeRoute(null);
    setAgentInitialMode('ai');
    setCurrentTab('agent');
    void handleSendMessage(`我想去「${item.title}」，帮我规划一份行程，重点是少折返、日程别太赶`);
  }

  // 渲染单个具体屏幕
  const renderScreenContent = (screenKey: ActiveTabKey) => {
    switch (screenKey) {
      case 'plan':
        if (homeRoute) return (
          <ExploreRouteDetail
            item={homeRoute}
            backLabel="返回首页"
            onBack={() => setHomeRoute(null)}
            onOpenLogin={() => setShowLoginModal(true)}
            onPlan={planRecommendedRoute}
          />
        );
        return (
          <PlanScreen
            onQuickNewPlanClick={() => {
              setAgentInitialMode('ai');
              setCurrentTab('agent');
            }}
            onInputDestinationClick={() => {
              setCurrentTab('agent');
            }}
            onAuditItineraryClick={() => {
              setCurrentTab('agent');
              handleSendMessage('请检查这份示例行程：第 1 天昆明，第 2 天大理，第 3 天丽江。看看路程和每天的安排是否合适。');
            }}
            onSelectRecommendation={setHomeRoute}
          />
        );
      case 'agent':
        return (
          <ChatScreen
            messages={messages}
            onSendMessage={handleSendMessage}
            onOpenItineraryClick={plan => openLocalPlan(
              latestDraft?.planId === plan.planId ? latestDraft :
                guestPlans.find(entry => entry.plan.planId === plan.planId)?.plan ?? plan
            )}
            onExperienceJudgeClick={() => handleSendMessage('请用云南 5 天 4 晚的示例说明，怎么检查每天的路线和活动安排。')}
            onResetChat={resetChat}
            onStop={stopChat}
            chatError={chatError}
            isLoading={isGenerating}
            user={user}
            onOpenLogin={() => {
              setAgentInitialMode('consult');
              setShowLoginModal(true);
            }}
            planSummary={buildPlanSummary()}
            initialMode={agentInitialMode}
          />
        );
      case 'itinerary':
        if (!itineraryDetail) return <ItineraryListScreen
          key={sessionOwner || 'guest'} owner={sessionOwner} localPlans={guestPlans} draft={latestDraft}
          notice={listNotice} onOpenSaved={openSavedPlan} onOpenLocal={openLocalPlan}
          onCreate={createItinerary} />;
        return (
          <ItineraryScreen
            itinerary={itinerary}
            onCreatePlan={createItinerary}
            onBackClick={closeItinerary}
            notice={planNotice}
            isExporting={savingPlan}
            onExportClick={handleExportItinerary}
            onReorderClick={handleReorderItinerary}
            onSaveEdit={handleSaveItineraryEdit}
            isReordering={isReordering}
            onConsultClick={() => {
              setAgentInitialMode('consult');
              setCurrentTab('agent');
            }}
          />
        );
      case 'consult':
        return (
          <ConsultChatScreen
            initialConversationId={noticeTargetId}
            user={user}
            onOpenLogin={() => setShowLoginModal(true)}
          />
        );
      case 'explore':
        return (
          <ExploreScreen
            onOpenLogin={() => setShowLoginModal(true)}
            onSelectPin={(pin) => {
              setCurrentTab('agent');
              handleSendMessage(`我想探索${pin.cityName ? `「${pin.cityName}」的` : ''}「${pin.title}」，帮我排进路线里`);
            }}
            onSelectCollection={(collection) => {
              setCurrentTab('agent');
              handleSendMessage(`请把「${collection.title}」里的地点排进行程${collection.description ? `：${collection.description}` : '。'}`);
            }}
            onPlanRoute={planRecommendedRoute}
          />
        );
      case 'orders':
        // S1：我的订单（「我的」页下钻），未登录直接回登录态，避免列表接口 401
        if (!user || !isLoggedIn()) {
          return (
            <div className="screen-orders-container">
              <div className="itinerary-top-navbar">
                <button type="button" className="btn-nav-back" onClick={() => setCurrentTab('profile')}>
                  <Icon name="arrow-left" size={16} className="back-arrow-symbol" /><span>返回</span>
                </button>
                <div className="itinerary-screen-title">我的订单</div>
                <div className="itinerary-nav-actions" />
              </div>
              <div className="orders-state-block empty">
                <Icon name="lock" size={26} />
                <div className="orders-state-title">登录后查看订单</div>
                <div className="orders-state-text">订单与支付记录只对本人可见。</div>
                <button type="button" className="order-btn primary" onClick={() => setShowLoginModal(true)}>去登录</button>
              </div>
            </div>
          );
        }
        return <OrdersScreen initialOrderId={noticeTargetId} onBack={() => setCurrentTab('profile')} />;
      case 'notifications':
        return <NotificationsScreen onBack={() => setCurrentTab('profile')} onNavigate={(page, targetId) => {
          setNoticeTargetId(targetId ?? null);
          setCurrentTab(page);
        }} />;
      case 'profile':
        const isUserLoggedIn = Boolean(user && isLoggedIn());
        return (
          <ProfileScreen
            nickname={user ? (user.nickname || user.mobile || user.phone || '旅行家') : '游客体验官'}
            isLoggedIn={isUserLoggedIn}
            onOpenLogin={() => setShowLoginModal(true)}
            onLogout={async () => { try { await logout(); setUser(null); setChatSessionId(null); } catch (e) { alert(e instanceof Error ? e.message : '退出失败'); } }}
            onOpenOrders={() => { setNoticeTargetId(null); setCurrentTab('orders'); }}
            onOpenNotifications={allowedScreens.includes('notifications') ? () => setCurrentTab('notifications') : undefined}
            onOpenBooking={() => setCurrentTab('booking')}
            onOpenExplore={() => setCurrentTab('explore')}
            onNavigateToAgent={(prompt) => {
              setCurrentTab('agent');
              handleSendMessage(prompt);
            }}
          />
        );
      case 'booking': {
        // 「出行线路快速预订」必须登录：未登录时直接展示登录页，登录成功后原地进入预订页
        if (!user || !isLoggedIn()) {
          return (
            <LoginScreen
              onLogin={(loggedInUser) => setUser(loggedInUser)}
              onBack={() => setCurrentTab('profile')}
            />
          );
        }
        const rawPhone = String(user?.phone || user?.mobile || '');
        const validPhone = /^1[3-9]\d{9}$/.test(rawPhone) ? rawPhone : '';
        const bookingLoggedIn = Boolean(user && isLoggedIn());
        return (
          <div className="screen-booking-page">
            <div className="itinerary-top-navbar">
              <button type="button" className="btn-nav-back" onClick={() => setCurrentTab('profile')}>
                <Icon name="arrow-left" size={16} className="back-arrow-symbol" /><span>返回</span>
              </button>
              <div className="itinerary-screen-title">出行线路预订</div>
              <div className="itinerary-nav-actions" />
            </div>
            <div className="booking-page-body">
              <BookingScreen
                defaultMobile={validPhone}
                isLoggedIn={bookingLoggedIn}
                onOpenLogin={() => setShowLoginModal(true)}
              />
            </div>
          </div>
        );
      }
      // App 端只做 C 端：管理中台已收归 Web（/agency/finance 等），此处不再渲染 admin 屏
      default:
        return null;
    }
  };

  return (
    <div className="app-root-wrapper">
      {/* 手机界面主体 */}
      <MobileShell
        screenTitle={currentTab}
        allowedScreens={[...allowedScreens, 'booking']}
        onBlockedScreen={() => setCurrentTab(visibleTabs[0]?.key ?? 'plan')}
        footerComponent={
          currentTab !== 'admin' && currentTab !== 'booking' ? (
            <TabBar
              currentTab={currentTab}
              onTabChange={(tab) => {
                setShowLoginModal(false);
                setHomeRoute(null);
                // 手动点底部「智能体」时回到 AI 模式；「咨询此行程」的入口才带 consult
                if (tab === 'agent') setAgentInitialMode('ai');
                closeItinerary();
                setCurrentTab(tab);
              }}
              tabs={visibleTabs}
            />
          ) : undefined
        }
      >
        <Suspense fallback={<div role="status" aria-live="polite">页面加载中…</div>}>
          {showLoginModal ? (
            <LoginScreen
              onLogin={(loggedInUser) => {
                setUser(loggedInUser);
                setShowLoginModal(false);
              }}
              onBack={() => setShowLoginModal(false)}
            />
          ) : renderScreenContent(currentTab)}
        </Suspense>
      </MobileShell>

      {/* 导出长文弹窗 */}
      <ExportModal
        isOpen={exportModalOpen}
        onClose={() => setExportModalOpen(false)}
        exportContent={exportContent}
        planId={exportMeta.planId}
        planTitle={exportMeta.title}
      />
    </div>
  );
}
