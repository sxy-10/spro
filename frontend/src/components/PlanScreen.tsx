import React from 'react';
import { Icon } from './Icon';
import { RecSection } from './RecSection';
import type { RouteDetailItem } from './ExploreRouteDetail';

const daliRoute: RouteDetailItem = {
  itemId: '1',
  title: '云南大理丽江5日沉浸风情游',
  coverUrl: '/route-covers/dali-lijiang.png'
};

export interface PlanScreenProps {
  /** 顶部「新建行程」按钮。 */
  onQuickNewPlanClick?: () => void;
  /** 双核心行动入口之一：「输入目的地，创建行程」一键跳转到【智能体】对话页，引导用户输入行程诉求 */
  onInputDestinationClick?: () => void;
  /** 双核心行动入口之二：「导入行程，检查硬伤 (行程判官)」调起判官算法，自动发送行程诊断指令 */
  onAuditItineraryClick?: () => void;
  /** 兼容历史属性别名 */
  onCreatePlanClick?: () => void;
  /** 点击首页线路卡片后打开线路详情。 */
  onSelectRecommendation?: (item: RouteDetailItem) => void;
}

export const PlanScreen: React.FC<PlanScreenProps> = ({
  onQuickNewPlanClick,
  onInputDestinationClick,
  onAuditItineraryClick,
  onCreatePlanClick,
  onSelectRecommendation
}) => {
  /** 处理右上角「新建行程」点击 */
  const handleQuickNewPlan = () => {
    if (onQuickNewPlanClick) {
      onQuickNewPlanClick();
    } else if (onCreatePlanClick) {
      onCreatePlanClick();
    }
  };

  /** 处理点击「输入目的地，创建行程」 */
  const handleInputDestination = () => {
    if (onInputDestinationClick) {
      onInputDestinationClick();
    } else if (onCreatePlanClick) {
      onCreatePlanClick();
    }
  };

  return (
    <div className="screen-plan-container">
      <div className="plan-top-action-bar">
        <button
          type="button"
          className="btn-new-capsule"
          onClick={handleQuickNewPlan}
        >
          <span className="plan-new-icon"><Icon name="plus" size={16} /></span>
          <span>新建行程</span>
        </button>
      </div>

      <div className="plan-hero-title-box">
        <h1 className="plan-main-title">下一站，<span>去你喜欢的地方</span></h1>
      </div>

      <button
        type="button"
        className="plan-showcase-card"
        onClick={() => onSelectRecommendation?.(daliRoute)}
      >
        <picture className="showcase-card-cover">
          <source media="(min-width: 720px) and (max-height: 844px)" srcSet="/route-covers/dali-three-pagodas-wide.webp" />
          <img src="/route-covers/yunnan-dali.webp" alt="" decoding="async" />
        </picture>
        <span className="showcase-card-footer">
          <span className="showcase-footer-left">
            <span className="showcase-title">大理崇圣寺三塔</span>
            <span className="showcase-subtitle"><Icon name="map-pin" size={14} /> 云南大理 · 大理丽江 5 日游</span>
          </span>
          <span className="showcase-cutin-prompt">查看线路 <Icon name="arrow-right" size={15} /></span>
        </span>
      </button>

      {/* S5：热门推荐区块（数据来自 GET /v1/rec/home，热榜 rank 由 Flink 实时写入 rec:hot） */}
      <RecSection title="热门推荐" limit={3} onSelect={onSelectRecommendation} />

      {/* 双核心行动入口（底部引导文案与行动按钮） */}
      <div className="plan-bottom-action-area">
        <div className="plan-guide-texts">
          <p className="guide-line">还没计划？带你省心做</p>
          <p className="guide-line">已有行程？帮你把关</p>
        </div>

        <div className="plan-button-group">
          {/* 核心入口 1：「输入目的地，创建行程」一键跳转到【智能体】对话页 */}
          <button
            type="button"
            className="btn-green-solid"
            onClick={handleInputDestination}
          >
            输入目的地，创建行程
          </button>

          {/* 核心入口 2：「导入行程，检查硬伤 (行程判官)」调起判官算法，自动发送行程诊断指令 */}
          <button
            type="button"
            className="btn-green-outline"
            onClick={onAuditItineraryClick}
          >
            试用行程检查
          </button>
        </div>
      </div>
    </div>
  );
};
