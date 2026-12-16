#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 棒1 · 一键容器化部署（应用 + 中间件 + 网关全栈进容器）
# 用法：
#   bash deploy/container-up.sh                 # build 镜像 + 起全栈 + 健康检查
#   bash deploy/container-up.sh --no-build      # 复用已构建镜像，只起容器
#   bash deploy/container-up.sh --scale 2       # Node API 起 2 个实例（验证多实例负载均衡）
#   bash deploy/container-up.sh --down          # 停掉全部应用容器
#
# 依赖：Docker Desktop 引擎已启动；backend/.env 存在（DB_PASSWORD/JWT_SECRET/INTERNAL_API_SECRET）
# ---------------------------------------------------------------------------
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="$ROOT/backend/.env"
BASE="$ROOT/deploy/docker-compose.yml"
APPS="$ROOT/deploy/docker-compose.apps.yml"
NODE_REPLICAS=1
NO_BUILD=0
DOWN=0

for arg in "$@"; do
  case "$arg" in
    --no-build) NO_BUILD=1 ;;
    --down) DOWN=1 ;;
    --scale) ;; # 下一个参数为副本数
    [0-9]*) NODE_REPLICAS="$arg" ;;
    *) echo "未知参数：$arg" >&2; exit 2 ;;
  esac
done

compose() { docker compose --env-file "$ENV_FILE" -f "$BASE" -f "$APPS" "$@"; }

echo "[0/4] 前置检查"
command -v docker >/dev/null 2>&1 || { echo "[fail] 未安装 Docker" >&2; exit 1; }
if ! timeout 10 docker info >/dev/null 2>&1; then
  echo "[fail] Docker 引擎未启动。请先启动 Docker Desktop 后重试。" >&2
  exit 1
fi
[[ -f "$ENV_FILE" ]] || { echo "[fail] 缺少 $ENV_FILE（参考 backend/.env.example 创建并填好密钥）" >&2; exit 1; }

if [[ $DOWN -eq 1 ]]; then
  echo "[down] 停止并移除应用容器"
  compose down
  echo "[done] 已停止。中间件数据卷保留。"
  exit 0
fi

echo "[1/4] 构建应用镜像（Node / Java BFF / Nginx 网关）"
if [[ $NO_BUILD -eq 1 ]]; then
  echo "  --no-build：跳过"
else
  compose build node-api java-bff gateway
fi

echo "[2/4] 启动全栈（中间件 + 应用 + 网关），Node 副本数=$NODE_REPLICAS"
compose up -d --scale node-api="$NODE_REPLICAS"

echo "[3/4] 等待服务就绪"
# 中间件健康检查由 compose 的 depends_on condition 保证；这里探测网关入口
GATEWAY_PORT="${GATEWAY_PORT:-8080}"
deadline=$((SECONDS + 180))
until curl -s -o /dev/null -w '%{http_code}' --max-time 3 "http://127.0.0.1:${GATEWAY_PORT}/" 2>/dev/null | grep -qE '200|301|302'; do
  if [[ $SECONDS -ge $deadline ]]; then
    echo "[warn] 网关在 180s 内未返回 200，请查看日志：docker compose logs -f gateway" >&2
    break
  fi
  sleep 3
done

echo "[4/4] 容器状态"
compose ps

echo ""
echo "✅ 容器化部署完成"
echo "   C 端 / B 端统一入口 : http://localhost:${GATEWAY_PORT}/"
echo "   验证多实例负载        : bash deploy/container-up.sh --scale 2"
echo "   查看日志              : docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.apps.yml logs -f"
