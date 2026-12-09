-- =====================================================================
-- 修正演示秒杀场次的时区（C 端显示 08:00–07:59 / 17:00–05:00 的根因）
--
-- 后端 mysql2 连接统一用 UTC（connection.ts: timezone 'Z'），
-- 但 22_seckill_activity.sql 里的演示场次直接写了本地字面时间 00:00:00 / 23:59:59，
-- 存进库后被当成 UTC，前端按浏览器 +08:00 展示就整体后移 8 小时并跨天。
--
-- 本脚本把已有演示场次的字面时间减 8 小时，改回 UTC 绝对时间：
--   00:00–23:59 → 前端仍显示 00:00–23:59
--   09:00–21:00 → 前端仍显示 09:00–21:00
-- 只匹配执行前的原始值，重复执行不会再次平移。
-- =====================================================================

USE travel_agent_db;

UPDATE route_stock
   SET seckill_start_at = DATE_SUB(seckill_start_at, INTERVAL 8 HOUR),
       seckill_end_at   = DATE_SUB(seckill_end_at,   INTERVAL 8 HOUR)
 WHERE seckill_total_seats > 0
   AND (
        (route_id = 1  AND travel_date = '2026-12-01' AND seckill_start_at = '2026-11-01 00:00:00' AND seckill_end_at = '2026-12-31 23:59:59')
     OR (route_id = 3  AND travel_date = '2026-12-08' AND seckill_start_at = '2026-12-08 09:00:00' AND seckill_end_at = '2026-12-08 21:00:00')
     OR (route_id = 1  AND travel_date = '2026-12-09' AND seckill_start_at = '2026-12-09 00:00:00' AND seckill_end_at = '2026-12-09 23:59:59')
     OR (route_id = 23 AND travel_date = '2026-12-09' AND seckill_start_at = '2026-12-09 01:00:00' AND seckill_end_at = '2026-12-09 13:00:00')
     OR (route_id = 2  AND travel_date = '2026-12-10' AND seckill_start_at = '2026-12-10 09:00:00' AND seckill_end_at = '2026-12-10 21:00:00')
     OR (route_id = 23 AND travel_date = '2026-12-10' AND seckill_start_at = '2026-12-10 01:00:00' AND seckill_end_at = '2026-12-10 13:00:00')
   );

SELECT route_id, travel_date, seckill_start_at, seckill_end_at
  FROM route_stock
 WHERE seckill_total_seats > 0
 ORDER BY travel_date, route_id;
