-- =====================================================================
-- 修复 order:seckill 权限码缺失（成员6 · S6 · 判据5 阻塞项）
--
-- 现象
--   三个账号 POST /v1/seckill/1 一律 403 {"code":20013,"message":"权限不足"}：
--   `seckillRouter.ts` 要求 `order:seckill`，而 sys_permission 里根本没有这个 code
--   （92 条权限中 order% 只有 7 条：order / order:manage / order:booking / …:query / …:update / …:export）。
--
-- 根因（实测结论，比 Node问题单#7 的推测更具体）
--   1) `database/08_rbac_complete.sql` 的写法本身是对的，JOIN 也没问题：
--      手工单跑同一段 SELECT，能命中 parent.id=31(order:manage) / 41(itinerary:plan) 五行。
--      真正被拦的是 CHECK 约束 —— 事务内重放该 INSERT，MySQL 返回 3 条
--        Warning 3819: Check constraint 'chk_permission_button_code' is violated.
--      而 INSERT IGNORE 把「约束违反」降级为 warning 丢弃行，所以看起来像"静默没插"。
--      **注意仓库与库不一致**：本库 sys_permission 上实际是 `code like '%:%:%'`（三段），
--      而仓库 database/05_rbac_schema.sql 第 71 行写的是 `code like '%:%'`（两段）。
--      在三段约束下，order:add / order:query / order:seckill 这种两段码当 BUTTON 插必然被丢；
--      按仓库 05 新装的库则是两段约束、能插进去 —— 这正是"新环境"与"老库"结论不同的来源。
--   2) 另一条硬约束：`chk_permission_button_code` 要求
--        resource_type <> 'BUTTON' OR code LIKE '%:%:%'
--      即 BUTTON 必须是三段码。`order:seckill` 只有两段，**不能建成 BUTTON**，
--      这也是 08 里 order:add / order:query 同样建不出来的原因。
--
-- 本脚本的取舍
--   · 把 `order:seckill` 建成 **MENU 级**权限（两段码，与 order:manage 同型）。
--     Casbin 只按 code 折算 obj/act，不看 resource_type：
--     两段码 → obj='order:seckill', act='view'，与 seckillRouter 的
--     requirePermission('order:seckill') 完全对齐（见 backend/src/auth/permissionCode.ts）。
--   · 只补路由真正需要的这一个码；08 里 order:add / order:query 的修正留给该文件负责人
--     （要么改成三段码，要么同样降为 MENU），避免动别人的脚本。
--   · 幂等：可重复执行。
--
-- 执行：mysql -uroot -p --default-character-set=utf8mb4 < database/09_fix_seckill_permission.sql
-- 生效：Casbin 策略缓存 TTL 30s（backend/src/auth/casbin.ts），等 30s 或重启后端。
-- =====================================================================

USE travel_agent_db;

-- 1) 补 order:seckill（MENU 级，两段码；父挂在 order:manage 下便于后台展示）
INSERT INTO sys_permission (parent_id, name, code, resource_type, path, icon, sort)
SELECT p.id, '秒杀下单', 'order:seckill', 'MENU', NULL, NULL, 6
  FROM sys_permission p
 WHERE p.code = 'order:manage'
   AND NOT EXISTS (SELECT 1 FROM sys_permission e WHERE e.code = 'order:seckill');

-- 2) 授予角色：秒杀是 C 端游客动作 → TOURIST 必须有；管理员侧一并给上便于排查
INSERT INTO sys_role_permission (role_id, permission_id)
SELECT r.id, p.id
  FROM sys_role r
  JOIN sys_permission p ON p.code = 'order:seckill'
 WHERE r.code IN ('TOURIST', 'SUPER_ADMIN', 'AGENCY_ADMIN')
   AND NOT EXISTS (
     SELECT 1 FROM sys_role_permission e
      WHERE e.role_id = r.id AND e.permission_id = p.id
   );

-- 3) 核对
SELECT p.code,
       p.resource_type,
       parent.code AS parent_code,
       GROUP_CONCAT(r.code ORDER BY r.id) AS granted_roles
  FROM sys_permission p
  LEFT JOIN sys_permission parent ON parent.id = p.parent_id
  LEFT JOIN sys_role_permission rp ON rp.permission_id = p.id
  LEFT JOIN sys_role r ON r.id = rp.role_id
 WHERE p.code = 'order:seckill'
 GROUP BY p.id, p.code, p.resource_type, parent.code;
