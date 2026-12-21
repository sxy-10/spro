-- 22_seckill_activity.sql
-- S1：秒杀活动字段、三端口径字段与 RBAC 权限。
-- 说明：所有 ADD COLUMN 都先查 information_schema，脚本可重复执行。

SET @db := DATABASE();

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=@db AND TABLE_NAME='route_stock' AND COLUMN_NAME='seckill_total_seats') = 0,
  'ALTER TABLE route_stock ADD COLUMN seckill_total_seats INT UNSIGNED NOT NULL DEFAULT 0 AFTER sold_seats',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=@db AND TABLE_NAME='route_stock' AND COLUMN_NAME='seckill_sold_seats') = 0,
  'ALTER TABLE route_stock ADD COLUMN seckill_sold_seats INT UNSIGNED NOT NULL DEFAULT 0 AFTER seckill_total_seats',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=@db AND TABLE_NAME='route_stock' AND COLUMN_NAME='seckill_start_at') = 0,
  'ALTER TABLE route_stock ADD COLUMN seckill_start_at DATETIME NULL AFTER seckill_sold_seats',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=@db AND TABLE_NAME='route_stock' AND COLUMN_NAME='seckill_end_at') = 0,
  'ALTER TABLE route_stock ADD COLUMN seckill_end_at DATETIME NULL AFTER seckill_start_at',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=@db AND TABLE_NAME='route_stock' AND COLUMN_NAME='seckill_enabled') = 0,
  'ALTER TABLE route_stock ADD COLUMN seckill_enabled TINYINT(1) NOT NULL DEFAULT 0 AFTER seckill_end_at',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=@db AND TABLE_NAME='route_stock' AND COLUMN_NAME='seckill_price_rmb') = 0,
  'ALTER TABLE route_stock ADD COLUMN seckill_price_rmb DECIMAL(12,2) NULL AFTER seckill_enabled',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=@db AND TABLE_NAME='route_stock' AND COLUMN_NAME='seckill_per_user_limit') = 0,
  'ALTER TABLE route_stock ADD COLUMN seckill_per_user_limit INT UNSIGNED NOT NULL DEFAULT 1 AFTER seckill_price_rmb',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=@db AND TABLE_NAME='route_stock' AND COLUMN_NAME='seckill_title') = 0,
  'ALTER TABLE route_stock ADD COLUMN seckill_title VARCHAR(60) NULL AFTER seckill_per_user_limit',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 订单侧：P 端订单监督/财务/大屏需要区分秒杀单与秒杀成交价。
SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=@db AND TABLE_NAME='tour_order' AND COLUMN_NAME='order_source') = 0,
  "ALTER TABLE tour_order ADD COLUMN order_source ENUM('NORMAL','SECKILL') NOT NULL DEFAULT 'NORMAL' AFTER total_amount",
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=@db AND TABLE_NAME='tour_order' AND COLUMN_NAME='unit_price_rmb') = 0,
  'ALTER TABLE tour_order ADD COLUMN unit_price_rmb DECIMAL(12,2) NULL AFTER order_source',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA=@db AND TABLE_NAME='tour_order' AND INDEX_NAME='idx_order_seckill') = 0,
  'CREATE INDEX idx_order_seckill ON tour_order (order_source, created_at)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 权限：菜单 + 查询 + 编辑。query/update 是叶子按钮码，和 Node requireAction 同码。
INSERT INTO sys_permission (parent_id, code, name, resource_type, path, icon, sort, status)
SELECT NULL, 'seckill:activity', '秒杀活动', 'MENU', '/agency/seckill', 'fire', 50, 'ENABLED'
WHERE NOT EXISTS (SELECT 1 FROM sys_permission WHERE code='seckill:activity');

INSERT INTO sys_permission (parent_id, code, name, resource_type, path, icon, sort, status)
SELECT id, 'seckill:activity:query', '查看秒杀活动', 'BUTTON', NULL, NULL, 1, 'ENABLED'
FROM sys_permission WHERE code='seckill:activity'
  AND NOT EXISTS (SELECT 1 FROM sys_permission WHERE code='seckill:activity:query');

INSERT INTO sys_permission (parent_id, code, name, resource_type, path, icon, sort, status)
SELECT id, 'seckill:activity:update', '编辑秒杀活动', 'BUTTON', NULL, NULL, 2, 'ENABLED'
FROM sys_permission WHERE code='seckill:activity'
  AND NOT EXISTS (SELECT 1 FROM sys_permission WHERE code='seckill:activity:update');

INSERT INTO sys_role_permission (role_id, permission_id)
SELECT r.id, p.id FROM sys_role r JOIN sys_permission p
 WHERE r.code IN ('SUPER_ADMIN','AGENCY_ADMIN') AND p.code IN ('seckill:activity:query','seckill:activity:update')
   AND NOT EXISTS (SELECT 1 FROM sys_role_permission rp WHERE rp.role_id=r.id AND rp.permission_id=p.id);

INSERT INTO sys_role_permission (role_id, permission_id)
SELECT r.id, p.id FROM sys_role r JOIN sys_permission p
 WHERE r.code='AGENCY_STAFF' AND p.code='seckill:activity:query'
   AND NOT EXISTS (SELECT 1 FROM sys_role_permission rp WHERE rp.role_id=r.id AND rp.permission_id=p.id);

-- 演示场次：今日进行中、明日待开始、昨日已结束各一条；只动 id=1/2/3 的线路。
INSERT INTO route_stock
  (route_id, travel_date, total_seats, locked_seats, sold_seats, version,
   seckill_total_seats, seckill_sold_seats, seckill_start_at, seckill_end_at,
   seckill_enabled, seckill_price_rmb, seckill_per_user_limit, seckill_title)
SELECT p.id, CURDATE(), 50, 0, 0, 0,
       20, 5, DATE_SUB(TIMESTAMP(CURDATE(), '00:00:00'), INTERVAL 8 HOUR),
       DATE_SUB(TIMESTAMP(CURDATE(), '23:59:59'), INTERVAL 8 HOUR),
       1, 199.00, 1, CONCAT(p.title, ' 今日秒杀')
  FROM travel_product p WHERE p.id = 1
ON DUPLICATE KEY UPDATE
  seckill_total_seats=VALUES(seckill_total_seats), seckill_sold_seats=VALUES(seckill_sold_seats),
  seckill_start_at=VALUES(seckill_start_at), seckill_end_at=VALUES(seckill_end_at),
  seckill_enabled=VALUES(seckill_enabled), seckill_price_rmb=VALUES(seckill_price_rmb),
  seckill_per_user_limit=VALUES(seckill_per_user_limit), seckill_title=VALUES(seckill_title);

INSERT INTO route_stock
  (route_id, travel_date, total_seats, locked_seats, sold_seats, version,
   seckill_total_seats, seckill_sold_seats, seckill_start_at, seckill_end_at,
   seckill_enabled, seckill_price_rmb, seckill_per_user_limit, seckill_title)
SELECT p.id, DATE_ADD(CURDATE(), INTERVAL 1 DAY), 50, 0, 0, 0,
       30, 0, DATE_SUB(TIMESTAMP(DATE_ADD(CURDATE(), INTERVAL 1 DAY), '09:00:00'), INTERVAL 8 HOUR),
       DATE_SUB(TIMESTAMP(DATE_ADD(CURDATE(), INTERVAL 1 DAY), '21:00:00'), INTERVAL 8 HOUR),
       1, 299.00, 2, CONCAT(p.title, ' 明日秒杀')
  FROM travel_product p WHERE p.id = 2
ON DUPLICATE KEY UPDATE
  seckill_total_seats=VALUES(seckill_total_seats), seckill_sold_seats=VALUES(seckill_sold_seats),
  seckill_start_at=VALUES(seckill_start_at), seckill_end_at=VALUES(seckill_end_at),
  seckill_enabled=VALUES(seckill_enabled), seckill_price_rmb=VALUES(seckill_price_rmb),
  seckill_per_user_limit=VALUES(seckill_per_user_limit), seckill_title=VALUES(seckill_title);

INSERT INTO route_stock
  (route_id, travel_date, total_seats, locked_seats, sold_seats, version,
   seckill_total_seats, seckill_sold_seats, seckill_start_at, seckill_end_at,
   seckill_enabled, seckill_price_rmb, seckill_per_user_limit, seckill_title)
SELECT p.id, DATE_SUB(CURDATE(), INTERVAL 1 DAY), 50, 0, 0, 0,
       10, 10, DATE_SUB(TIMESTAMP(DATE_SUB(CURDATE(), INTERVAL 1 DAY), '09:00:00'), INTERVAL 8 HOUR),
       DATE_SUB(TIMESTAMP(DATE_SUB(CURDATE(), INTERVAL 1 DAY), '21:00:00'), INTERVAL 8 HOUR),
       0, 99.00, 1, CONCAT(p.title, ' 昨日场')
  FROM travel_product p WHERE p.id = 3
ON DUPLICATE KEY UPDATE
  seckill_total_seats=VALUES(seckill_total_seats), seckill_sold_seats=VALUES(seckill_sold_seats),
  seckill_start_at=VALUES(seckill_start_at), seckill_end_at=VALUES(seckill_end_at),
  seckill_enabled=VALUES(seckill_enabled), seckill_price_rmb=VALUES(seckill_price_rmb),
  seckill_per_user_limit=VALUES(seckill_per_user_limit), seckill_title=VALUES(seckill_title);
