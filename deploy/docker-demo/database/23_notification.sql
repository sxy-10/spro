-- 23_notification.sql
-- S1：用户通知表。订单、支付、退款、秒杀成交都写一条，供 C 端通知中心、B 端触发入口、P 端审计查询共用。
-- 幂等：同一业务事件用 event_key 唯一键去重，重复消费不会刷屏。

CREATE TABLE IF NOT EXISTS user_notification (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键',
  user_id     BIGINT UNSIGNED NOT NULL                COMMENT '接收用户',
  category    ENUM('ORDER','SECKILL','PAYMENT','REFUND','SYSTEM') NOT NULL COMMENT '通知分类',
  title       VARCHAR(100)    NOT NULL                COMMENT '标题',
  content     VARCHAR(500)    NOT NULL                COMMENT '正文',
  biz_no      VARCHAR(64)         NULL                COMMENT '关联业务号（订单号/请求号）',
  event_key   VARCHAR(128)    NOT NULL                COMMENT '事件幂等键',
  is_read     TINYINT(1)      NOT NULL DEFAULT 0      COMMENT '是否已读',
  read_at     DATETIME            NULL                COMMENT '阅读时间',
  created_at  DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  PRIMARY KEY (id),
  UNIQUE KEY uk_notification_event (event_key),
  KEY idx_notification_user (user_id, is_read, created_at),
  KEY idx_notification_biz (biz_no),
  CONSTRAINT fk_notification_user FOREIGN KEY (user_id) REFERENCES sys_user (id) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci
  COMMENT = '用户通知；订单/支付/退款/秒杀事件统一落这张表';
