-- ============================================================================
-- 17_search_sync.sql —— S3 全文搜索：双写 outbox / 搜索行为日志 / 压测大表
--
-- 负责人：rlzn（S3 搜索全链路 owner）
-- 依赖：01_schema.sql（travel_product / poi / poi_attraction）
--
-- 设计要点（对应任务卡 T3-b「Canal/binlog 同步 + 双写补偿 + 事务校验」）：
--   1. 本项目不引入 Canal 中间件（课程环境没有 MySQL binlog 访问权限），改用
--      「业务事务内写 outbox」——即 transactional outbox 模式：
--      业务写与 outbox 写在同一个 PoolConnection 事务里，要么都成功、要么都回滚。
--      这等价于 binlog 的「不丢变更」语义，且不需要额外组件。
--   2. 同步 worker 轮询 outbox 的 pending 行，bulk 写 ES；成功后 ack，失败按
--      退避重试，超过上限进 dead-letter。补偿任务可重放 dead-letter。
--   3. 全量重建（reindex）走另一条路：直接扫业务表，不依赖 outbox。
--   4. search_query_log 记录搜索词/命中数/耗时，供热词榜与搜索历史使用。
--   5. search_bigdata 仅用于 T6 百万数据实践，与业务表隔离，避免污染演示数据。
-- ============================================================================

USE travel_agent_db;

-- ---------------------------------------------------------------------------
-- 1. 双写 outbox（事务内写入，同步 worker 消费）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS search_outbox (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  entity_type   VARCHAR(32)  NOT NULL COMMENT '实体类型：route / poi / souvenir',
  entity_id     BIGINT UNSIGNED NOT NULL COMMENT '业务主键',
  op            ENUM('UPSERT','DELETE') NOT NULL DEFAULT 'UPSERT',
  -- payload 是同步所需的最小快照（避免 worker 回查导致"读到更新后的值"覆盖旧事件）
  payload_json  JSON         NOT NULL,
  status        ENUM('PENDING','DONE','FAILED','DEAD') NOT NULL DEFAULT 'PENDING',
  retry_count   SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  last_error    VARCHAR(500) NULL,
  next_retry_at DATETIME(3)  NULL COMMENT '退避重试时间，NULL 表示可立即消费',
  trace_id      VARCHAR(64)  NULL,
  created_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_outbox_pending (status, next_retry_at, id),
  KEY idx_outbox_entity  (entity_type, entity_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  COMMENT='S3 全文搜索双写 outbox：业务事务内落库，同步 worker 消费';

-- ---------------------------------------------------------------------------
-- 2. 搜索行为日志（热词 / 搜索历史 / 命中率分析）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS search_query_log (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id      BIGINT UNSIGNED NULL COMMENT 'NULL=匿名（本系统 B 端要求登录，通常非空）',
  keyword      VARCHAR(100) NOT NULL,
  result_count INT NOT NULL DEFAULT 0,
  took_ms      INT NOT NULL DEFAULT 0,
  client_ip    VARCHAR(64)  NULL,
  trace_id     VARCHAR(64)  NULL,
  created_at   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_query_keyword_time (keyword, created_at),
  KEY idx_query_user_time (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  COMMENT='S3 全文搜索行为日志：热词榜与搜索历史数据源';

-- ---------------------------------------------------------------------------
-- 3. T6 压测大表：100 万条模拟景区记录
--    字段严格按任务卡：名称 / 城市 / 省份 / 简介 / 票价
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS search_bigdata (
  id         BIGINT UNSIGNED NOT NULL,
  name       VARCHAR(120) NOT NULL COMMENT '景区名称（低命中率关键词设计）',
  city       VARCHAR(40)  NOT NULL,
  province   VARCHAR(40)  NOT NULL,
  intro      VARCHAR(500) NOT NULL COMMENT '简介',
  price      DECIMAL(10,2) NOT NULL COMMENT '票价',
  created_at DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_bigdata_city (city),
  KEY idx_bigdata_province (province)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  COMMENT='S3/T6 百万级压测数据表（与业务表隔离，仅用于 ES vs MySQL LIKE 对比）';

-- ---------------------------------------------------------------------------
-- 4. 同步状态表：worker 的检查点与告警落库（单表单行，id=1）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS search_sync_state (
  id              TINYINT UNSIGNED NOT NULL PRIMARY KEY,
  last_outbox_id  BIGINT UNSIGNED NOT NULL DEFAULT 0,
  last_full_sync  DATETIME(3) NULL,
  doc_count       INT NOT NULL DEFAULT 0,
  last_error      VARCHAR(500) NULL,
  consecutive_fail SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  updated_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  COMMENT='S3 同步 worker 检查点（重启后从 last_outbox_id 续跑）';

INSERT IGNORE INTO search_sync_state (id, last_outbox_id) VALUES (1, 0);
