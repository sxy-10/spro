# syntax=docker/dockerfile:1
# ---------------------------------------------------------------------------
# C 端游客前端 —— React 18 + Vite 6 + TypeScript
# 纯静态 SPA：Vite 构建出 dist/，由 nginx 托管；/v1 接口反代到 Node API。
# 构建上下文必须是仓库根目录：
#   docker build -f frontend/Dockerfile -t spro-web-c:latest .
# ---------------------------------------------------------------------------

# ---------- 阶段 1：Vite 构建静态资源 ----------
FROM node:20-bookworm-slim AS build
WORKDIR /build
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
# package-lock 在 Windows 生成，缺 @rollup/rollup-linux-x64-gnu 条目；
# Linux 容器内直接补装该平台包（与 lock 中 rollup 4.63.2 对应），不改依赖树。
RUN npm pack @rollup/rollup-linux-x64-gnu@4.63.2 --pack-destination /tmp \
 && mkdir -p node_modules/@rollup/rollup-linux-x64-gnu \
 && tar -xzf /tmp/rollup-rollup-linux-x64-gnu-4.63.2.tgz -C node_modules/@rollup/rollup-linux-x64-gnu --strip-components=1
COPY frontend/ ./
# frontend/src/lib 引用 ../../../shared-auth（跨端共享鉴权包，位于仓库根）
COPY shared-auth/ /shared-auth/
# 构建期显式指定 API 源为空（相对路径 /v1），运行时由 nginx 同源反代
RUN VITE_API_BASE_URL="" npm run build

# ---------- 阶段 2：nginx 托管静态 + 反代 ----------
FROM nginx:1.27-alpine AS runtime
COPY --from=build /build/dist /usr/share/nginx/html
COPY deploy/nginx/web-c.conf /etc/nginx/conf.d/default.conf

EXPOSE 80

HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=5 \
  CMD wget -q --spider http://127.0.0.1/ >/dev/null 2>&1 || exit 1
