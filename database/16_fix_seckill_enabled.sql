-- =====================================================================
-- 补齐 route_stock.seckill_enabled（成员6 · S6 · 判据5 的第二个阻塞项）
--
-- 现象
--   POST /v1/seckill/1 返回 500：
--     {"code":"INTERNAL_ERROR","message":"Unknown column 'seckill_enabled' in 'field list'"}
--     栈位置：backend/src/api/seckillRouter.ts:88
--   （权限已按 database/09_fix_seckill_permission.sql 修好后，才暴露出这一层）
--
-- 根因
--   database/15_seckill_window.sql 是一条**无法直接执行**的迁移：
--     ALTER TABLE route_stock
--       ADD COLUMN seckill_start_at DATETIME(3) NULL,
--       ADD COLUMN seckill_end_at   DATETIME(3) NULL,
--       ADD COLUMN seckill_enabled  TINYINT(1) NOT NULL DEFAULT 1, ...
--   但 seckill_start_at / seckill_end_at **早就在 06_route_stock.sql 里建过了**，
--   整条 ALTER 会因重复列（1060）失败 → 事务里三条全不生效 → seckill_enabled 永远缺失。
--   本机实测：route_stock 现有列 = route_id, travel_date, total_seats, locked_seats,
--   sold_seats, version, seckill_total_seats, seckill_sold_seats, seckill_start_at, seckill_end_at
--   —— 独缺 seckill_enabled。
--
-- 本脚本
--   1) 只在列不存在时加 seckill_enabled（TINYINT(1) NOT NULL DEFAULT 1）
--   2) 只在索引不存在时加 idx_seckill_window
--   3) 回填：有秒杀名额的场次一律放开（seckill_enabled=1），避免默认值语义不明
--   4) 核对输出
--
-- 幂等：可重复执行（用 information_schema 判存 + 动态 SQL）
-- 执行：mysql -uroot -p --default-character-set=utf8mb4 < database/16_fix_seckill_enabled.sql
-- =====================================================================

USE travel_agent_db;

-- 1) 列
SET @col_exists := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = 'travel_agent_db' AND TABLE_NAME = 'route_stock' AND COLUMN_NAME = 'seckill_enabled'
);
SET @ddl := IF(@col_exists = 0,
  'ALTER TABLE route_stock ADD COLUMN seckill_enabled TINYINT(1) NOT NULL DEFAULT 1 COMMENT ''秒杀开关：1 开放 0 关闭''',
  'DO 0');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 2) 索引
SET @idx_exists := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
   WHERE TABLE_SCHEMA = 'travel_agent_db' AND TABLE_NAME = 'route_stock' AND INDEX_NAME = 'idx_seckill_window'
);
SET @ddl2 := IF(@idx_exists = 0,
  'ALTER TABLE route_stock ADD INDEX idx_seckill_window (seckill_enabled, seckill_start_at, seckill_end_at)',
  'DO 0');
PREPARE stmt2 FROM @ddl2; EXECUTE stmt2; DEALLOCATE PREPARE stmt2;

-- 3) 回填（有秒杀名额的场次放开）
UPDATE route_stock
   SET seckill_enabled = 1
 WHERE seckill_total_seats > 0
   AND seckill_enabled <> 1;

-- 4) 核对
SELECT route_id,
       travel_date,
       seckill_total_seats - seckill_sold_seats AS remain,
       seckill_enabled,
       seckill_start_at,
       seckill_end_at
  FROM route_stock
 WHERE seckill_total_seats > 0
 ORDER BY travel_date, route_id;
