-- ============================================================================
-- 09_stock_version.sql  （组员3 · 阶段二「秒杀后端」）
-- 执行：mysql -uroot -p --default-character-set=utf8mb4 travel_agent_db < database/09_stock_version.sql
-- 幂等：可重复执行，已存在的列会跳过
-- 说明：MySQL 8 不支持 MariaDB 的 ADD COLUMN IF NOT EXISTS 语法，
--       改用 information_schema 判断 + 动态 SQL，保持幂等（棒2 工程规范修正）
-- ============================================================================
USE travel_agent_db;

-- 1) route_stock 加乐观锁版本号（消费者扣减时 WHERE version = ?）
SET @c := (SELECT COUNT(*) FROM information_schema.columns
           WHERE table_schema = DATABASE() AND table_name = 'route_stock' AND column_name = 'version');
SET @s := IF(@c = 0,
  'ALTER TABLE route_stock ADD COLUMN version INT UNSIGNED NOT NULL DEFAULT 0 COMMENT ''乐观锁版本号''',
  'DO 0');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

-- 2) route_stock 加秒杀独立名额（方案A：秒杀与普通下单名额隔离，互不扣减）
SET @c := (SELECT COUNT(*) FROM information_schema.columns
           WHERE table_schema = DATABASE() AND table_name = 'route_stock' AND column_name = 'seckill_total_seats');
SET @s := IF(@c = 0,
  'ALTER TABLE route_stock ADD COLUMN seckill_total_seats INT UNSIGNED NOT NULL DEFAULT 0 COMMENT ''秒杀总名额'', ADD COLUMN seckill_sold_seats INT UNSIGNED NOT NULL DEFAULT 0 COMMENT ''秒杀已售名额''',
  'DO 0');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

-- 3) tour_order 加 req_id（幂等键：消费者按它查重，重复消息不重复建单）
SET @c := (SELECT COUNT(*) FROM information_schema.columns
           WHERE table_schema = DATABASE() AND table_name = 'tour_order' AND column_name = 'req_id');
SET @s := IF(@c = 0,
  'ALTER TABLE tour_order ADD COLUMN req_id VARCHAR(64) NULL COMMENT ''秒杀请求ID（幂等键）''',
  'DO 0');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

-- 3.1) req_id 唯一键
SET @c := (SELECT COUNT(*) FROM information_schema.statistics
           WHERE table_schema = DATABASE() AND table_name = 'tour_order' AND index_name = 'uk_order_req');
SET @s := IF(@c = 0,
  'ALTER TABLE tour_order ADD UNIQUE KEY uk_order_req (req_id)',
  'DO 0');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

-- 4) 给一条测试数据：product_id=1、日期随便挑一个未来日期，秒杀名额=10
--    （你可以根据自己库里实际的 product_id 改）
INSERT INTO route_stock (route_id, travel_date, total_seats, locked_seats, sold_seats, version, seckill_total_seats, seckill_sold_seats)
SELECT 1, '2026-12-01', 50, 0, 0, 0, 10, 0
WHERE NOT EXISTS (
  SELECT 1 FROM route_stock WHERE route_id = 1 AND travel_date = '2026-12-01'
);
