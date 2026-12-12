-- =====================================================================
-- 修复 comment:add 权限码缺失（S4 · 权限码表核对发现）
--
-- 现象
--   POST /v1/spots/:id/comments（景点评价提交，router.ts:821）要求 comment:add，
--   而 sys_permission 里只有菜单级 comment（id=594），没有任何 comment:add：
--     tourist03 → 403 {"code":20013}
--     super     → 403 {"code":20013}   ← 连超级管理员都打不开，说明不是"角色没授"，是码本身不存在
--
-- 根因
--   chk_permission_button_code 约束要求 resource_type='BUTTON' 的 code 必须是三段（LIKE '%:%:%'），
--   而 comment:add 只有两段。若按 BUTTON 插入会被约束丢弃（与 09_fix_seckill_permission.sql
--   里 order:seckill 的情形完全一致）。
--   Casbin 只按 code 折算 obj/act，不看 resource_type：
--     两段码 comment:add → obj='comment:add', act='view'
--     requirePermission('comment:add') 的请求同样是 obj='comment:add', act='view'
--   两边口径一致（见 backend/src/auth/permissionCode.ts），因此建成 MENU 级即可放行。
--
-- 本脚本的取舍
--   · 把 comment:add 建成 MENU 级（两段码），父挂在 comment 菜单下，便于平台后台权限树展示；
--   · 授予「游客」（发评价是 C 端动作）+「超级管理员」（便于平台侧排查）；
--   · 幂等：可重复执行，已有则跳过。
--
-- 执行：mysql -uroot -p --default-character-set=utf8mb4 < database/29_fix_comment_permission.sql
-- 生效：Casbin 策略缓存 TTL 30s（backend/src/auth/casbin.ts），等 30s 或重启后端。
-- =====================================================================

USE travel_agent_db;

-- 1) 补 comment:add（MENU 级，两段码；父挂在 comment 下）
INSERT INTO sys_permission (parent_id, name, code, resource_type, path, icon, sort)
SELECT p.id, '提交景点评价', 'comment:add', 'MENU', NULL, NULL, 1
  FROM sys_permission p
 WHERE p.code = 'comment'
   AND NOT EXISTS (SELECT 1 FROM sys_permission e WHERE e.code = 'comment:add');

-- 2) 授予角色：C 端游客发评价；超管兜底
INSERT INTO sys_role_permission (role_id, permission_id)
SELECT r.id, p.id
  FROM sys_role r
  JOIN sys_permission p ON p.code = 'comment:add'
 WHERE r.code IN ('TOURIST', 'SUPER_ADMIN')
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
 WHERE p.code = 'comment:add'
 GROUP BY p.id, p.code, p.resource_type, parent.code;