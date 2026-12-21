-- ============================================================================
--  18_platform_analytics_perm.sql
--  补齐平台运营数据权限（对应 docs/plan/Node问题单.md #1）
--  现象：super 访问 /platform/overview|orders|analytics|audits 一律 403 / code 20013
--  原因：backend/src/api/platformRouter.ts 用 requireAction('analytics:platform','query')
--        做守卫，但 sys_permission 里从未种子化该权限码，Casbin fail-closed
--  说明：幂等，可重复执行；角色按 code 关联，不写死 role_id
--  执行：mysql -u root -p travel_agent_db < 18_platform_analytics_perm.sql
-- ============================================================================

SET NAMES utf8mb4;
USE travel_agent_db;

START TRANSACTION;

-- 1. 父菜单：平台运营数据（id 交给自增，避免撞号）
INSERT INTO sys_permission (parent_id, name, code, resource_type, path, icon, sort)
SELECT NULL, '平台运营数据', 'analytics:platform', 'MENU', '/platform/overview', 'chart', 12
WHERE NOT EXISTS (SELECT 1 FROM sys_permission WHERE code = 'analytics:platform');

-- 2. 按钮权限：平台数据查询，挂到上面的菜单下
INSERT INTO sys_permission (parent_id, name, code, resource_type, path, icon, sort)
SELECT p.id, '平台数据查询', 'analytics:platform:query', 'BUTTON', NULL, NULL, 1
FROM sys_permission p
WHERE p.code = 'analytics:platform'
  AND NOT EXISTS (SELECT 1 FROM sys_permission WHERE code = 'analytics:platform:query');

-- 3. 授给超级管理员
INSERT IGNORE INTO sys_role_permission (role_id, permission_id)
SELECT r.id, p.id
FROM sys_role r
JOIN sys_permission p ON p.code IN ('analytics:platform', 'analytics:platform:query')
WHERE r.code = 'SUPER_ADMIN';

COMMIT;

-- 验证：期望 2 行
SELECT p.code, p.resource_type, rp.role_id
FROM sys_permission p
LEFT JOIN sys_role_permission rp ON rp.permission_id = p.id
WHERE p.code LIKE 'analytics:platform%';
