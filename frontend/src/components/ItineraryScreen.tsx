import React, { useEffect, useState } from 'react';
import { DetailedItinerary } from '../types';
import { Icon } from './Icon';
import { addFavorite } from '../lib/userCenter';
import { isLoggedIn } from '../lib/session';
import { isExamplePlan } from '../lib/itineraries';

interface ItineraryScreenProps {
  itinerary: DetailedItinerary;
  onBackClick: () => void;
  onCreatePlan?: () => void;
  onExportClick: () => void;
  onReorderClick: () => void;
  onSaveEdit?: (updated: { title: string; budgetSummaryRmb: number; subTagText: string }) => void;
  isReordering?: boolean;
  isExporting?: boolean;
  notice?: string;
  /** 带着当前方案去问人工顾问（转化入口：看完排期当场就能咨询/预订） */
  onConsultClick?: () => void;
}

export const ItineraryScreen: React.FC<ItineraryScreenProps> = ({
  itinerary,
  onBackClick,
  onCreatePlan,
  onExportClick,
  onReorderClick,
  onSaveEdit,
  isReordering = false,
  isExporting = false,
  notice,
  onConsultClick
}) => {
  const isExample = isExamplePlan(itinerary);
  const [favoriteNotice,setFavoriteNotice]=useState('');
  const [favoritePending,setFavoritePending]=useState(false);
  const [selectedDayIndex, setSelectedDayIndex] = useState<number>(() => itinerary.days[0]?.dayIndex ?? 1);

  // 监听行程切换，确保选中的天数在当前行程的合法区间内
  useEffect(() => {
    const days = itinerary?.days ?? [];
    if (days.length > 0 && !days.some((d) => d.dayIndex === selectedDayIndex)) {
      setSelectedDayIndex(days[0]?.dayIndex ?? 1);
    }
  }, [itinerary, selectedDayIndex]);

  // 编辑行程信息弹窗状态
  const [isEditing, setIsEditing] = useState(false);
  const [editTitle, setEditTitle] = useState(itinerary?.title || '');
  const [editBudget, setEditBudget] = useState(String(itinerary?.budgetSummaryRmb || 7890));
  const [editSubTag, setEditSubTag] = useState(itinerary?.subTagText || '');

  useEffect(() => {
    setEditTitle(itinerary?.title || '');
    setEditBudget(String(itinerary?.budgetSummaryRmb || 7890));
    setEditSubTag(itinerary?.subTagText || '');
  }, [itinerary]);

  const handleOpenEdit = () => {
    setEditTitle(itinerary?.title || '');
    setEditBudget(String(itinerary?.budgetSummaryRmb || 7890));
    setEditSubTag(itinerary?.subTagText || '');
    setIsEditing(true);
  };

  const handleSaveEditSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (onSaveEdit) {
      onSaveEdit({
        title: editTitle.trim() || itinerary.title,
        budgetSummaryRmb: Number(editBudget) || itinerary.budgetSummaryRmb,
        subTagText: editSubTag.trim() || itinerary.subTagText
      });
    }
    setIsEditing(false);
  };

  const safeDays = itinerary?.days ?? [];

  const activeDaySchedule = safeDays.find(
    (day) => day.dayIndex === selectedDayIndex
  ) || safeDays[0];

  return (
    <div className="screen-itinerary-container">
      {/* 顶部导航栏 */}
      <div className="itinerary-top-navbar">
        <button type="button" className="btn-nav-back" onClick={onBackClick}>
          <Icon name="arrow-left" size={16} className="back-arrow-symbol" />
          <span>返回</span>
        </button>
        <div className="itinerary-screen-title">{itinerary?.title || '旅行规划方案'}</div>
        <div className="itinerary-nav-actions">
          {isLoggedIn() && itinerary.planId && /^[0-9A-HJKMNP-TV-Z]{26}$/i.test(itinerary.planId) && (
            <button type="button" className="btn-nav-action-text" disabled={favoritePending} onClick={async ()=>{
              setFavoritePending(true);
              try {await addFavorite('ITINERARY',itinerary.planId!);setFavoriteNotice('已收藏行程');}
              catch(error){setFavoriteNotice(error instanceof Error ? error.message : '收藏失败');}
              finally{setFavoritePending(false);}
            }}>收藏</button>
          )}
          <button type="button" className="btn-nav-action-text" onClick={onExportClick} disabled={isReordering || isExporting}>保存</button>
          <button type="button" className="btn-nav-action-text" onClick={handleOpenEdit} disabled={isReordering || isExporting}>
            编辑
          </button>
        </div>
      </div>
      {favoriteNotice && <p role="status">{favoriteNotice}</p>}
      {notice && <p className="itinerary-operation-notice" role="status">{notice}</p>}

      {/* 核心可滚动区 */}
      <div className="itinerary-scroll-area">
        {isExample && (
          <div className="itinerary-example-note">
            <div><strong>示例行程</strong><p>车次和费用仅供参考。</p></div>
            {onCreatePlan && <button type="button" className="order-btn" onClick={onCreatePlan}>规划我的行程</button>}
          </div>
        )}
        {/* 墨绿色方案概览卡片 */}
        <div className="itinerary-hero-card">
          <div className="hero-subtag-text">{itinerary?.subTagText}</div>
          <div className="hero-route-title">{itinerary?.routeText}</div>

          <div className="hero-metrics-columns">
            <div className="metric-col-item">
              <div className="metric-value-text">{itinerary?.durationSummary || '5天4晚'}</div>
              <div className="metric-label-text">出游天数</div>
            </div>
            <div className="metric-col-item">
              <div className="metric-value-text">
                约 ¥{(itinerary?.budgetSummaryRmb ?? 0).toLocaleString()}
              </div>
              <div className="metric-label-text">预估预算</div>
            </div>
          </div>
        </div>

        <div className="judge-verified-card">
          <div className="judge-verified-left">
            <div className="judge-verified-title">
              <Icon name="calendar" size={16} />
              <span>出发前确认</span>
            </div>
            <div className="judge-verified-desc">
              请确认景点开放时间、预约要求、交通班次和天气。
            </div>
          </div>
        </div>

        {/* 天数导航胶囊 Tab 条 */}
        <div className="day-tabs-slider" role="group" aria-label="按天查看每日安排">
          {safeDays.map((day) => {
            const isDayActive = day.dayIndex === selectedDayIndex;
            return (
              <button
                key={day.dayIndex}
                type="button"
                aria-pressed={isDayActive}
                className={`day-tab-pill ${isDayActive ? 'day-tab-pill-active' : ''}`}
                onClick={() => setSelectedDayIndex(day.dayIndex)}
              >
                <span className="pill-title">{day.dayLabel}</span>
              </button>
            );
          })}
        </div>

        {/* 当日日程时间轴列表 */}
        <div className="day-schedule-timeline">
          {activeDaySchedule?.items?.map((item, idx) => (
            <div key={idx} className="timeline-schedule-card">
              <div className="card-top-header">
                <span className="schedule-time-tag">{item.timeString}</span>
                {item.badgeText && (
                  <span className="schedule-type-badge">{item.badgeText}</span>
                )}
              </div>

              <div className="schedule-main-name">{item.title}</div>

              {item.description && (
                <div className="schedule-detail-desc">{item.description}</div>
              )}

              {item.highlightReason && (
                <div className="schedule-sub-box highlight-box">
                  <span className="sub-box-text">{item.highlightReason}</span>
                </div>
              )}

              {item.metricsText && (
                <div className="schedule-sub-box metrics-box">
                  <span className="sub-box-text">{item.metricsText}</span>
                </div>
              )}
            </div>
          )) ?? (
            <div className="timeline-schedule-card">
              <div className="schedule-detail-desc">该天暂无具体排期明细。</div>
            </div>
          )}
        </div>
      </div>

      {/* 底部悬浮操作按钮条 */}
      <div className="itinerary-bottom-floating-bar">
        <button type="button" className="btn-ai-reorder" onClick={onReorderClick} disabled={isReordering || isExporting}>
          <Icon name="sparkles" size={16} className="ai-wand-icon" />
          <span>{isReordering ? '正在重新规划…' : '重新规划'}</span>
        </button>
        <button type="button" className="btn-export-secondary" onClick={onExportClick} disabled={isReordering || isExporting}>
          {isExporting ? '保存中…' : '保存行程'}
        </button>
        {onConsultClick && (
          <button type="button" className="btn-consult-advisor" onClick={onConsultClick}>
            <Icon name="headset" size={15} />
            <span>咨询此行程</span>
          </button>
        )}
      </div>

      {/* 行程编辑弹窗 */}
      {isEditing && (
        <div className="itinerary-edit-modal-backdrop" onClick={() => setIsEditing(false)}>
          <div className="itinerary-edit-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="edit-modal-header">
              <h3 className="edit-modal-title">编辑行程方案信息</h3>
              <button type="button" className="btn-close-edit-modal" onClick={() => setIsEditing(false)} aria-label="关闭编辑窗口">
                <Icon name="close" size={16} />
              </button>
            </div>

            <form className="edit-modal-form" onSubmit={handleSaveEditSubmit}>
              <div className="edit-modal-field">
                <label className="edit-modal-label">方案标题</label>
                <input
                  type="text"
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="booking-input"
                  placeholder="请输入方案标题"
                  required
                />
              </div>

              <div className="edit-modal-field">
                <label className="edit-modal-label">预算金额 (RMB)</label>
                <input
                  type="number"
                  value={editBudget}
                  onChange={(e) => setEditBudget(e.target.value)}
                  className="booking-input"
                  placeholder="预估总预算"
                />
              </div>

              <div className="edit-modal-field">
                <label className="edit-modal-label">旅行标签 / 风格副标</label>
                <input
                  type="text"
                  value={editSubTag}
                  onChange={(e) => setEditSubTag(e.target.value)}
                  className="booking-input"
                  placeholder="例如：自由行 · 慢调度假 · 无购物"
                />
              </div>

              <button type="submit" className="booking-submit-button" style={{ marginTop: '8px' }}>
                保存修改
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
