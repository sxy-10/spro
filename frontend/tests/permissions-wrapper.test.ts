// @vitest-environment node
/**
 * 复用 src/lib/permissions.test.ts 里已有的手写自检（导出函数式，无 describe/it）。
 * 一次调用即覆盖 permissions / menuTabs / permissionTree / idempotency 四个 lib 文件，
 * 避免改动组员5写的原始断言文件。
 */
import { describe, it, expect } from 'vitest';
import { runPermissionUnitTests } from '../src/lib/permissions.test';
import { buildEditableTree } from '../src/lib/permissionTree';

describe('权限纯函数自检（复用 src/lib/permissions.test.ts）', () => {
  it('permissions/menuTabs/permissionTree/idempotency 全部断言通过', () => {
    const count = runPermissionUnitTests();
    expect(count).toBeGreaterThanOrEqual(30);
  });

  it('buildEditableTree 把按钮按 parent_id 归位到所属菜单', () => {
    const tree = buildEditableTree(
      [
        { permission_id: '10', name: '系统管理', code: 'system', path: '/admin', children: [
          { permission_id: '11', name: '角色管理', code: 'system:role', path: '/admin/roles' }
        ] }
      ],
      [
        { permission_id: '101', parent_id: '11', name: '新增角色', code: 'system:role:add' },
        { permission_id: '999', parent_id: null, name: '孤儿按钮', code: 'orphan:btn' }
      ]
    );
    expect(tree).toHaveLength(2); // system 根 + 提升为根的孤儿按钮
    expect(tree[0].children?.[0].children?.[0].code).toBe('system:role:add');
    expect(tree[1].code).toBe('orphan:btn');
  });
});
