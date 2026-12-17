# syntax=docker/dockerfile:1
# ---------------------------------------------------------------------------
# 统一入口 Nginx 网关（容器化）
#   1) 动静分离：C 端静态资源本地托管 + 长缓存；/v1 与 /api 反向代理
#   2) 负载均衡：upstream travel_api 指向 node-api 多实例（Docker DNS 轮询）
#   3) 统一入口：浏览器只访问本容器 80 端口
# 构建上下文必须是仓库根目录：
#   docker build -f deploy/nginx/Dockerfile -t spro-gateway:latest .
# ---------------------------------------------------------------------------

# ---------- 阶段 1：构建 C 端静态资源（网关一体托管） ----------
FROM node:20-bookworm-slim AS web-build
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
# package-lock 在 Windows 生成，缺 @rollup/rollup-linux-x64-gnu 条目；
# Linux 容器内直接补装该平台包（与 lock 中 rollup 4.63.2 对应），不改依赖树。
RUN npm pack @rollup/rollup-linux-x64-gnu@4.63.2 --pack-destination /tmp \
 && mkdir -p node_modules/@rollup/rollup-linux-x64-gnu \
 && tar -xzf /tmp/rollup-rollup-linux-x64-gnu-4.63.2.tgz -C node_modules/@rollup/rollup-linux-x64-gnu --strip-components=1
COPY frontend/ ./
# frontend/src/lib 引用 ../../../shared-auth（跨端共享鉴权包，位于仓库根）
# 从 /web/src/lib 上溯三层即 /shared-auth，必须一并复制进构建阶段
COPY shared-auth/ /shared-auth/
RUN VITE_API_BASE_URL="" npm run build

# ---------- 阶段 2：Nginx 网关 ----------
FROM nginx:1.27-alpine AS runtime

# 网关配置：多实例 upstream + 动静分离 + 分层代理/限流
COPY deploy/nginx/nginx.conf /etc/nginx/nginx.conf
# C 端静态产物（SPA：静态文件 + index.html 回退）
COPY --from=web-build /web/dist /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=5 \
  CMD wget -q --spider http://127.0.0.1/ >/dev/null 2>&1 || exit 1
