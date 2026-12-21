-- =====================================================================
-- S1 / 组员1 · 补齐订单用户侧权限码（order:add / order:query）
--
-- 现象（实测）
--   `POST /v1/orders`（下单）要求 order:add、`GET /v1/orders`（查单）、
--   `POST /orders/:id/cancel|pay|refund` 要求 order:query，
--   但数据库里根本不存在这两个码：
--     TOURIST       → order:booking:query / order:seckill
--     AGENCY_ADMIN  → order（菜单级）/ order:manage:*
--     SUPER_ADMIN   → order / order:booking:* / order:manage:*
--   结果：所有账号下单与查单都会被 Casbin 判成 403（20013）。
--   这也直接卡住 S1 的「支付闭环」与「我的订单」：页面能渲染，接口进不去。
--
-- 根因
--   `database/08_rbac_complete.sql` 里写了 order:add / order:query，
--   但本库 sys_permission 的 `chk_permission_button_code` 要求
--   `resource_type <> 'BUTTON' OR code LIKE '%:%:%'`（三段码），
--   两段码当 BUTTON 插会被 CHECK 约束拒绝；INSERT IGNORE 把违反约束降级成 warning，
--   于是这两条权限"看起来插了、实际没插"（09_fix_seckill_permission.sql 里已有同样结论）。
--
-- 本脚本的取舍（与 09 保持一致，不动别人的脚本）
--   · 把 order:add / order:query 建成 **MENU 级**（两段码，与 order:manage / order:seckill 同型）；
--     Casbin 只按 code 折算 obj/act，不看 resource_type：
--     两段码 → obj='order', act='add' / 'query'，与路由里的 requirePermission('order:add'|'order:query') 完全对齐。
--   · 只授予 C 端游客角色 TOURIST —— 后台看单走 order:manage:query，不会因为这两个码被放开。
--   · 幂等：可重复执行；不新增任何路由、不改任何接口契约。
--
-- 生效：Casbin 策略缓存 TTL 30s（backend/src/auth/casbin.ts），等 30s 或重启后端即可。
-- =====================================================================

USE travel_agent_db;

-- 1) 补 order:add（用户下单）
INSERT INTO sys_permission (parent_id, name, code, resource_type, path, icon, sort)
SELECT p.id, '用户下单', 'order:add', 'MENU', NULL, NULL, 7
  FROM sys_permission p
 WHERE p.code = 'order:manage'
   AND NOT EXISTS (SELECT 1 FROM sys_permission e WHERE e.code = 'order:add');

-- 2) 补 order:query（用户查单 / 取消 / 支付 / 退款）
INSERT INTO sys_permission (parent_id, name, code, resource_type, path, icon, sort)
SELECT p.id, '用户查单', 'order:query', 'MENU', NULL, NULL, 8
  FROM sys_permission p
 WHERE p.code = 'order:manage'
   AND NOT EXISTS (SELECT 1 FROM sys_permission e WHERE e.code = 'order:query');

-- 3) 授予 TOURIST（C 端唯一需要的角色）
INSERT INTO sys_role_permission (role_id, permission_id)
SELECT r.id, p.id
  FROM sys_role r
  JOIN sys_permission p ON p.code IN ('order:add', 'order:query')
 WHERE r.code = 'TOURIST'
   AND NOT EXISTS (
     SELECT 1 FROM sys_role_permission e
      WHERE e.role_id = r.id AND e.permission_id = p.id
   );
