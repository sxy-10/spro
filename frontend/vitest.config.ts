import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    // 只扫 tests/ 目录：src/lib/permissions.test.ts 是手写的导出函数式自检，
    // 没有 describe/it，交给 tests/permissions-wrapper.test.ts 包装调用。
    include: ['tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: [
        'src/lib/idempotency.ts',
        'src/lib/menuTabs.ts',
        'src/lib/permissions.ts',
        'src/lib/permissionTree.ts',
      ],
      thresholds: { lines: 60 },
    },
  },
});
