-- =====================================================================
-- 30 · 用户中心权限码补齐到所有角色（S2 · 26_user_center.sql 的收尾）
--
-- 现象
--   C 端「我的」页并发拉 4 个接口（frontend/src/components/ProfileScreen.tsx:124）：
--     GET /v1/favorites              -> favorite:query
--     GET /v1/subscriptions          -> subscription:query
--     GET /v1/footprints             -> footprint:query
--     GET /v1/notifications/unread-count -> notification:query
--   Promise.allSettled 里只要有一个 rejected 就打「部分个人数据加载失败」。
--   26_user_center.sql 把这 14 个码只授给了 TOURIST，
--   管理类账号（AGENCY_ADMIN / AGENCY_STAFF / AGENT / SUPER_ADMIN）进同一页一律 403，
--   于是「所有账号」都看到同一条报错。
--
-- 取舍
--   · 这 6 个模块（favorite / footprint / subscription / ticket / notification / review）
--     只操作「自己的」收藏、足迹、订阅、票券、通知、评价，接口内部一律按 user_id 过滤，
--     不涉及他人数据、也不涉及后台管理面，属于「登录即可用」的自助功能，
--     因此按角色无关的方式授予每个 ENABLED 角色。
--   · 后台管理面仍走各自的 manage 码（order:manage:* / route:line:* 等），本脚本不扩大后台权限。
--   · 幂等：NOT EXISTS 判重，可重复执行。
--
-- 执行：mysql -uroot -p --default-character-set=utf8mb4 < database/30_user_center_all_roles.sql
-- 生效：Casbin 策略缓存 TTL 30s（backend/src/auth/casbin.ts），等 30s 或重启后端即可。
-- =====================================================================

USE travel_agent_db;

INSERT INTO sys_role_permission (role_id, permission_id)
SELECT r.id, p.id
  FROM sys_role r
  CROSS JOIN sys_permission p
 WHERE r.status = 'ENABLED'
   AND SUBSTRING_INDEX(p.code, ':', 1)
       IN ('favorite', 'footprint', 'subscription', 'ticket', 'notification', 'review')
   AND NOT EXISTS (
     SELECT 1
       FROM sys_role_permission e
      WHERE e.role_id = r.id
        AND e.permission_id = p.id
   );