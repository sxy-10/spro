-- ============================================================================
-- 棒2 · 表设计与逻辑外键规范化
-- 目标库：travel_agent_db
-- 性质：可重复执行（幂等）。不删列、不改数据类型，只补缺失的逻辑外键索引。
--
-- 【为什么本项目不建物理外键】
-- 1) 写库方只有 Node 一个进程，跨进程的级联语义由业务层显式控制，
--    物理 FK 的 ON DELETE CASCADE 会绕过审计与回溯；
-- 2) 物理 FK 在高并发写入下会引入额外的锁与检查开销，而本项目订单/秒杀链路
--    已经有幂等表、库存锁与定时补偿，不需要再叠一层数据库级约束；
-- 3) 分库分表与逻辑删场景下物理 FK 直接不可用。
-- 因此统一采用「逻辑外键」：列名 xxx_id 指向目标表主键，靠索引保证连接性能，
-- 靠本脚本与巡检查询保证不遗漏。
-- ============================================================================

USE travel_agent_db;

-- ---------------------------------------------------------------------------
-- 一、巡检：找出所有 *_id 列里没有首列索引的（首列索引才能被 JOIN/WHERE 直接命中）
-- ---------------------------------------------------------------------------
SELECT c.TABLE_NAME  AS 表名,
       c.COLUMN_NAME AS 外键列,
       c.IS_NULLABLE AS 可空,
       CASE WHEN s.COLUMN_NAME IS NULL THEN 'MISSING' ELSE 'OK' END AS 索引状态
FROM information_schema.COLUMNS c
LEFT JOIN (
    SELECT DISTINCT TABLE_NAME, COLUMN_NAME
    FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = 'travel_agent_db' AND SEQ_IN_INDEX = 1
) s ON s.TABLE_NAME = c.TABLE_NAME AND s.COLUMN_NAME = c.COLUMN_NAME
WHERE c.TABLE_SCHEMA = 'travel_agent_db'
  AND c.COLUMN_NAME LIKE '%\_id'
  AND c.TABLE_NAME NOT LIKE 'v\_%'
ORDER BY 索引状态 DESC, c.TABLE_NAME, c.COLUMN_NAME;

-- ---------------------------------------------------------------------------
-- 二、幂等补索引工具
-- MySQL 8 没有 CREATE INDEX IF NOT EXISTS，用存储过程判断后再执行 DDL。
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS sp_add_index_if_absent;

DELIMITER $$
CREATE PROCEDURE sp_add_index_if_absent(
    IN p_table VARCHAR(64),
    IN p_index VARCHAR(64),
    IN p_cols  VARCHAR(255)
)
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = p_table
          AND INDEX_NAME = p_index
    ) THEN
        SET @ddl = CONCAT('ALTER TABLE `', p_table, '` ADD INDEX `', p_index, '` (', p_cols, ')');
        PREPARE stmt FROM @ddl;
        EXECUTE stmt;
        DEALLOCATE PREPARE stmt;
    END IF;
END$$
DELIMITER ;

-- ---------------------------------------------------------------------------
-- 三、补齐真正的逻辑外键索引
-- 刻意排除的列（不是逻辑外键，加索引只会增加写放大）：
--   trace_id / client_msg_id / device_id / source_poi_id / last_outbox_id
--   这些是外部系统标识或链路追踪号，不存在"指向某张业务表主键"的语义。
-- ---------------------------------------------------------------------------

-- 订单 → 结算单（结算对账按 settlement_id 反查订单）
CALL sp_add_index_if_absent('tour_order', 'idx_order_settlement', '`settlement_id`');

-- 收藏 / 足迹 / 订阅 → 目标对象（沿用同一套多态 target_id 设计，需按目标反查）
CALL sp_add_index_if_absent('user_favorite', 'idx_favorite_target', '`target_id`');
CALL sp_add_index_if_absent('user_footprint', 'idx_footprint_target', '`target_id`');
CALL sp_add_index_if_absent('user_subscription', 'idx_subscription_target', '`target_id`');

-- 埋点事件 → 订单（转化归因要按 order_id 聚合）
CALL sp_add_index_if_absent('product_stat_event', 'idx_stat_event_order', '`order_id`');

-- 评分聚合 → 目标对象（多态 target_id，评分回写与查询都要用）
CALL sp_add_index_if_absent('rating_agg', 'idx_rating_agg_target', '`target_id`');

DROP PROCEDURE IF EXISTS sp_add_index_if_absent;

-- ---------------------------------------------------------------------------
-- 四、复核：本次补完后，上面六列应全部为 OK
-- ---------------------------------------------------------------------------
SELECT '补索引完成，请重跑第一节巡检确认' AS 提示;
