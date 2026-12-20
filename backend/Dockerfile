# syntax=docker/dockerfile:1
# ---------------------------------------------------------------------------
# Node 业务 API（唯一写库方）—— Node 20 + Express + TypeScript
# 构建上下文必须是仓库根目录：
#   docker build -f backend/Dockerfile -t spro-node-api:latest .
# 原因：backend/package.json 依赖 "travel-agent-system": "file:.."（指向仓库根），
#       npm ci 需要根包的 package.json / package-lock.json 才能解析这个 link。
# ---------------------------------------------------------------------------

# ---------- 阶段 1：安装依赖并编译 TypeScript ----------
FROM node:20-bookworm-slim AS build
WORKDIR /build

# 先复制依赖清单（利用 Docker 层缓存：清单不变则跳过 npm ci）
# 根包清单满足 backend 的 file:.. 依赖
COPY package.json package-lock.json ./
COPY backend/package.json backend/package-lock.json ./backend/

WORKDIR /build/backend
RUN npm ci --no-audit --no-fund

# 复制源码并编译（tsc -> dist/，rootDir=src, outDir=dist）
COPY backend/tsconfig.json ./
COPY backend/src ./src
RUN npm run build

# ---------- 阶段 2：运行时镜像（不含 devDependencies 与源码） ----------
FROM node:20-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=3001 \
    TZ=UTC
WORKDIR /app

# 只带运行所需：编译产物 + 完整 node_modules（含 file:.. 软链的解析目标）
COPY --from=build /build/backend/dist ./dist
COPY backend/src/db/lua ./dist/db/lua
COPY --from=build /build/backend/node_modules ./node_modules
COPY --from=build /build/backend/package.json ./package.json
# One-off field migration for an existing volume, invoked with application writers stopped.
COPY backend/scripts/migrate.ts ./scripts/migrate.ts
COPY backend/src/lib/fieldCrypto.ts ./src/lib/fieldCrypto.ts
COPY database /database
# travel-agent-system 这个 file:.. 依赖在 node_modules 里是指向父目录的软链，
# 其解析目标（根包的 package.json）需放在 /package.json，即 /app/node_modules/ 的上一级。
# 虽未被源码 import，保留可避免个别工具链在 require 时报错。
COPY --from=build /build/package.json /package.json

# 运行期需要写日志与上传目录（aiAttachments.ts 固定 uploads/ai）
RUN mkdir -p /app/logs /app/uploads/ai

EXPOSE 3001

# 健康检查探针（compose 用；curl 由内置 node 探测脚本替代以免依赖 curl）
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=5 \
  CMD node -e "require('http').get('http://127.0.0.1:'+(process.env.PORT||3001)+'/v1/health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

CMD ["node", "dist/server.js"]
