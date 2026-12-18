import { fileURLToPath } from 'node:url'
import { defineConfig, searchForWorkspaceRoot } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: '/',
  plugins: [react()],
  server: {
    port: 5174,
    strictPort: true,
    fs: {
      allow: [
        searchForWorkspaceRoot(process.cwd()),
        fileURLToPath(new URL('../../frontend/shared/routeCovers.ts', import.meta.url)),
        fileURLToPath(new URL('../../frontend/src/assets/route-covers', import.meta.url))
      ]
    },
    // 开发期：前端热更新在 5174，接口同源代理到 Spring Boot :8080（浏览器仍认为同源）
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8080',
        changeOrigin: false,
        // 客服台的 IM 长连接走 /api/im/ws：不开 ws 的话升级请求不会转发，
        // 浏览器表现为连接挂起/被 reset（不是 401，容易误判成鉴权问题）。
        ws: true,
      },
    },
  },
  build: {
    // 直接写进 Maven 的输出目录，随后被 spring-boot-maven-plugin 打进 jar：一个 jar = 后端 + 前端
    outDir: '../target/classes/static',
    emptyOutDir: true,
    sourcemap: false,
    // 本机 Windows：esbuild 在 transform 超过 1MB 的 chunk 时会先写临时文件再删除，
    // vite:esbuild-transpile 的 renderChunk 报 "remove ...esbuild-<hash>: Access is denied"
    // （临时文件被 Defender 一类短暂占用）。target=esnext + minify=terser 时
    // resolveEsbuildTranspileOptions 返回 null（跳过 esbuild），压缩交给纯 JS 的 terser（不调 esbuild.exe）。
    target: 'esnext',
    minify: 'terser',
  },
})
