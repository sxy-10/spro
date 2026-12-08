-- ============================================================================
--  S1 / 组员1 · 支付闭环（A1）
--  payment_record：支付流水。一个订单只允许一条成功流水，
--  既是财务对账依据，也是 pay / refund 两个接口的幂等落点。
--
--  设计口径（与 docs/reports/S1-App核心闭环.md 一致）：
--    1. order_id 唯一 —— 同一订单重复支付不会产生第二条流水（幂等第二道保险；
--       第一道是 api_idempotency 的 Idempotency-Key 重放）。
--    2. idempotency_key 唯一 —— 同一幂等键不会被挪用到别的订单上。
--    3. 状态机 PENDING → PAID → REFUNDED；只允许单向流转，跳级由接口层拒绝。
-- ============================================================================

CREATE TABLE IF NOT EXISTS payment_record (
  id               BIGINT UNSIGNED  NOT NULL AUTO_INCREMENT COMMENT '主键',
  order_id         BIGINT UNSIGNED  NOT NULL                COMMENT '关联订单 tour_order.id',
  order_no         VARCHAR(32)      NOT NULL                COMMENT '订单号冗余，便于财务对账',
  user_id          BIGINT UNSIGNED  NOT NULL                COMMENT '付款人',
  channel          ENUM('WECHAT','ALIPAY','BALANCE','MOCK') NOT NULL DEFAULT 'WECHAT' COMMENT '支付渠道',
  amount           DECIMAL(12,2)    NOT NULL                COMMENT '支付金额（元）',
  status           ENUM('PENDING','PAID','REFUNDED','CLOSED') NOT NULL DEFAULT 'PENDING' COMMENT '流水状态',
  idempotency_key  VARCHAR(128)     NOT NULL                COMMENT '支付幂等键（来自 Idempotency-Key 请求头）',
  trade_no         VARCHAR(64)          NULL                COMMENT '支付平台交易号',
  paid_at          DATETIME             NULL                COMMENT '支付成功时间',
  refunded_at      DATETIME             NULL                COMMENT '退款完成时间',
  refund_reason    VARCHAR(255)         NULL                COMMENT '退款原因',
  created_at       DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  updated_at       DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  PRIMARY KEY (id),
  UNIQUE KEY uk_payment_order (order_id),
  UNIQUE KEY uk_payment_idem (idempotency_key),
  KEY idx_payment_user (user_id, created_at),
  CONSTRAINT fk_payment_order FOREIGN KEY (order_id) REFERENCES tour_order (id) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT fk_payment_user  FOREIGN KEY (user_id)  REFERENCES sys_user (id)  ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT chk_payment_amount CHECK (amount >= 0)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci
  COMMENT = '支付流水；order_id 唯一保证"一单一条成功流水"，refund 复用同一条记录';

-- 退款对账视图：B 端财务 / 平台财务按天看"支付-退款"净额时直接查这里。
CREATE OR REPLACE VIEW v_payment_daily AS
SELECT DATE(paid_at)                                       AS stat_date,
       channel,
       COUNT(*)                                            AS paid_count,
       SUM(CASE WHEN status = 'REFUNDED' THEN 1 ELSE 0 END) AS refund_count,
       SUM(amount)                                         AS paid_amount,
       SUM(CASE WHEN status = 'REFUNDED' THEN amount ELSE 0 END) AS refund_amount
  FROM payment_record
 WHERE status IN ('PAID','REFUNDED')
 GROUP BY DATE(paid_at), channel;
