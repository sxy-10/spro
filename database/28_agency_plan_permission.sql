-- ============================================================================
-- S3 / 组员3 · 给旅行社管理员（AGENCY_ADMIN）补行程规划权限码
--
-- 现象
--   B 端「AI 规划」页经 Java BFF 透传到 Node 的 /v1/plans 系列接口：
--     POST   /v1/plans            -> requirePermission('itinerary:plan:add')
--     GET    /v1/plans            -> requirePermission('itinerary:plan:query')
--     GET    /v1/plans/:id        -> requirePermission('itinerary:plan:query')
--     PATCH  /v1/plans/:id        -> requirePermission('itinerary:plan:update')
--     DELETE /v1/plans/:id        -> requirePermission('itinerary:plan:delete')
--   但 08_rbac_complete.sql 只把 itinerary:plan:* 授予了 TOURIST 与 SUPER_ADMIN，
--   AGENCY_ADMIN 一个都没有。B 端管理员持 token 调用会一律 403（20013），
--   页面能渲染但全部接口进不去 —— 典型的「有界面无权限」。
--
-- 取舍
--   · 权限码本身已存在：query/update/delete 在 05_rbac_schema.sql(401/402/403)，
--     add 在 07_web_extension.sql(404)，本脚本不重复 INSERT 权限定义，只补授权。
--   · 只授予 AGENCY_ADMIN，不改 TOURIST / SUPER_ADMIN 的既有授权，
--     不开平台端权限，符合「按端包干、最小放开」。
--   · 幂等：用 NOT EXISTS 判重，可重复执行；不改任何接口契约。
--   · 独立 28 号文件，不动 05/07/08 号（那些文件有归属人，避免冲突）。
--
-- 生效：Casbin 策略缓存 TTL 30s（backend/src/auth/casbin.ts），等 30s 或重启后端即可。
-- ============================================================================

USE travel_agent_db;

-- AGENCY_ADMIN 需要的 5 个行程权限码，按 code 关联角色，不写死 role_id。
INSERT INTO sys_role_permission (role_id, permission_id)
SELECT r.id, p.id
  FROM sys_role r
  JOIN sys_permission p ON p.code IN (
    'itinerary:plan:query',
    'itinerary:plan:add',
    'itinerary:plan:update',
    'itinerary:plan:delete'
  )
 WHERE r.code = 'AGENCY_ADMIN'
   AND NOT EXISTS (
     SELECT 1 FROM sys_role_permission e
      WHERE e.role_id = r.id AND e.permission_id = p.id
   );

-- 说明：export 权限码（itinerary:plan:export）在 08 里被引用，但 05/07 未种子化其权限定义，
-- 且 /v1/plans 系列接口并不校验 export（导出落库走的是 itinerary:plan:add），
-- 因此这里不补 export，避免向 sys_permission 插入不存在的父码导致约束问题。
