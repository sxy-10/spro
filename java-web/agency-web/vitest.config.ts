import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'node',
    globals: true,
    include: ['tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      // 口径：只统计已建立单测的目标文件（纯函数/工具层），
      // 不把纯类型定义(types.ts)与 WS 长连接(imWs.ts/imStore.ts)计入分母。
      include: [
        'src/lib/csrf.ts',
        'src/lib/planDisplay.ts',
        'src/hooks/useSearchHistory.ts',
      ],
      thresholds: { lines: 60 },
    },
  },
});
