-- =====================================================================
-- S1 补：退款审批（REFUNDING 中间态）
--
-- 背景
--   原实现：C 端一点「申请退款」，后端直接把订单从 PAID/CONFIRMED/COMPLETED 改成 REFUNDED。
--   问题是资金动作没有第二个人复核：游客自己就能退，商家（B 端）和平台（P 端）只能看到结果。
--
-- 本次改造
--   PENDING ──pay──▶ PAID ──apply──▶ REFUNDING ──approve──▶ REFUNDED
--                                    └──reject──▶ 回到申请前的状态（PAID / CONFIRMED / COMPLETED）
--
--   · refund_prev_status 记录申请前状态，驳回时原样回退，避免把已确认单打回待确认；
--   · 审批人 / 审批时间 / 审批备注都落库，答辩时可以指着字段讲"谁批的、什么时候批的"；
--   · payment_record 只在「审批通过」时才置 REFUNDED，申请阶段资金流水状态仍是 PAID，
--     保证财务视图不会把"还没批的退款"算进已退款金额。
--
-- 幂等：MODIFY COLUMN 天然幂等；ADD COLUMN 依赖迁移账本（同文件不会重复执行）。
-- 注意：MySQL 8 不支持 ADD COLUMN IF NOT EXISTS（那是 MariaDB 语法），这里不写 IF。
-- =====================================================================

USE travel_agent_db;

ALTER TABLE tour_order
  MODIFY COLUMN status
    ENUM('PENDING','PAID','REFUNDING','CONFIRMED','CANCELLED','COMPLETED','REFUNDED')
    NOT NULL DEFAULT 'PENDING'
    COMMENT '订单状态；REFUNDING=退款审核中（等商家/平台审批）';

ALTER TABLE tour_order
  ADD COLUMN refund_requested_at DATETIME NULL COMMENT '退款申请时间',
  ADD COLUMN refund_prev_status  VARCHAR(20) NULL COMMENT '退款申请前的状态（驳回回退用）',
  ADD COLUMN refund_reviewed_by  VARCHAR(50) NULL COMMENT '退款审批人',
  ADD COLUMN refund_reviewed_at  DATETIME NULL COMMENT '退款审批时间',
  ADD COLUMN refund_review_remark VARCHAR(255) NULL COMMENT '审批备注（驳回理由）';

ALTER TABLE tour_order
  ADD INDEX idx_order_refunding (status, refund_requested_at);
