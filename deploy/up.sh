#!/usr/bin/env bash
# S6 任务3：一键部署与自愈
# 用法：
#   bash deploy/up.sh
#   bash deploy/up.sh --no-build --once --skip-seed
#   bash deploy/up.sh --no-infra --no-build --once --skip-seed
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RUNTIME="$ROOT/deploy/.runtime"
ENV_FILE="$ROOT/backend/.env"
COMPOSE_FILE="$ROOT/deploy/docker-compose.yml"
NODE_HEALTH="http://127.0.0.1:3001/v1/health"
JAVA_HEALTH="http://127.0.0.1:8080/"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-120}"
RESTART_DELAY="${RESTART_DELAY:-5}"
NO_BUILD=0
NO_INFRA=0
ONCE=0
SKIP_SEED=0

for arg in "$@"; do
  case "$arg" in
    --no-build) NO_BUILD=1 ;;
    --no-infra) NO_INFRA=1 ;;
    --once) ONCE=1 ;;
    --skip-seed) SKIP_SEED=1 ;;
    *) echo "未知参数：$arg" >&2; exit 2 ;;
  esac
done

mkdir -p "$RUNTIME"
# shellcheck disable=SC1090
set -a; source "$ENV_FILE"; set +a
export NODE_BASE_URL="http://127.0.0.1:3001"
NODE_PID=""
JAVA_PID=""

cleanup() {
  if [[ "$ONCE" -eq 1 ]]; then return; fi
  [[ -n "$NODE_PID" ]] && kill "$NODE_PID" 2>/dev/null || true
  [[ -n "$JAVA_PID" ]] && kill "$JAVA_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

# Git Bash 的 /e/... 路径 Java 不认；Windows 下用 cygpath 转成 E:/...。
host_path() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -w "$1"; else printf '%s' "$1"; fi
}

# 只要端口能连上并返回任意 HTTP 状态码就算就绪：Java BFF 根路径未登录会回 404，
# 用 curl -f 会把 404 当失败导致永远判未就绪；这里只看退出码 != 7（连不上/超时）。
url_ok() {
  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "$1" 2>/dev/null || true)"
  [[ -n "$code" && "$code" != "000" ]]
}
wait_url() {
  local url="$1" label="$2" deadline=$((SECONDS + HEALTH_TIMEOUT))
  while [[ $SECONDS -lt $deadline ]]; do
    if url_ok "$url"; then echo "[ready] $label $url"; return 0; fi
    sleep 2
  done
  echo "[fail] $label 在 ${HEALTH_TIMEOUT}s 内未就绪：$url" >&2
  return 1
}

compose() { docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" "$@"; }
container_health() {
  local service="$1" id status
  id="$(compose ps -q "$service" | head -n 1)"
  [[ -n "$id" ]] || { echo missing; return; }
  status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id")"
  echo "$status"
}
wait_compose_health() {
  local deadline=$((SECONDS + HEALTH_TIMEOUT)) service status ok
  while [[ $SECONDS -lt $deadline ]]; do
    ok=1
    for service in mysql redis kafka elasticsearch; do
      status="$(container_health "$service")"
      if [[ "$status" != healthy ]]; then ok=0; break; fi
    done
    if [[ $ok -eq 1 ]]; then echo "[ready] mysql/redis/kafka/elasticsearch 全部 healthy"; return 0; fi
    sleep 3
  done
  echo "[fail] 中间件在 ${HEALTH_TIMEOUT}s 内未全部 healthy" >&2
  return 1
}
heal_compose() {
  local service status
  for service in mysql redis kafka elasticsearch; do
    status="$(container_health "$service")"
    if [[ "$status" != healthy ]]; then
      echo "[heal] $service status=$status，执行 up -d/restart"
      compose up -d "$service" >/dev/null 2>&1 || compose restart "$service" >/dev/null 2>&1 || true
    fi
  done
}

start_node() {
  if url_ok "$NODE_HEALTH"; then echo "[reuse] Node 已在运行"; NODE_PID=""; return; fi
  (cd "$ROOT/backend" && exec node dist/server.js) >"$RUNTIME/node.out.log" 2>"$RUNTIME/node.err.log" &
  NODE_PID=$!
  echo "[start] node pid=$NODE_PID log=$RUNTIME/node.out.log"
  wait_url "$NODE_HEALTH" Node
}
start_java() {
  local jar="$1"
  if url_ok "$JAVA_HEALTH"; then echo "[reuse] Java 已在运行"; JAVA_PID=""; return; fi
  local win_jar
  win_jar="$(host_path "$jar")"
  # 环境变量 SERVER__PORT 会被 Spring Boot relaxed binding 当成 server.port（双下划线也是分隔符），
  # 某些宿主进程会注入它导致 Java 绑到随机端口而不是 application.yml 的 8080；显式清掉。
  unset SERVER__PORT
  (cd "$ROOT/java-web" && exec java -jar "$win_jar") >"$RUNTIME/java.out.log" 2>"$RUNTIME/java.err.log" &
  JAVA_PID=$!
  echo "[start] java pid=$JAVA_PID log=$RUNTIME/java.out.log"
  wait_url "$JAVA_HEALTH" "Java BFF"
}

if [[ $NO_INFRA -eq 0 ]]; then
  echo "[1/7] 启动中间件"
  if ! docker version >/dev/null 2>&1; then
    echo "[fail] Docker 引擎不可用；修复 Docker 后重跑，或显式使用 --no-infra 连接已有中间件" >&2
    exit 1
  fi
  compose up -d
  wait_compose_health
else
  echo "[1/7] --no-infra：跳过 Docker，使用现有 MySQL/Redis/Kafka/ES"
fi

echo "[2/7] 数据库迁移"
(cd "$ROOT/backend" && npx tsx scripts/migrate.ts)

if [[ $SKIP_SEED -eq 0 ]]; then
  echo "[3/7] 演示种子（幂等）"
  (cd "$ROOT/backend" && npx tsx scripts/seedDemo.ts)
else
  echo "[3/7] --skip-seed：跳过演示种子"
fi

if [[ $NO_BUILD -eq 0 ]]; then
  echo "[4/7] 构建后端与管理端前端"
  (cd "$ROOT/backend" && npm run build)
  (cd "$ROOT/java-web/agency-web" && npm ci --no-audit --no-fund && npm run build)
  echo "[5/7] 打包 Java BFF（前端已单独构建）"
  MVN_CMD="${MVN_CMD:-}"
  if [[ -z "$MVN_CMD" ]]; then
    if [[ -x "$ROOT/java-web/mvnw" ]] && "$ROOT/java-web/mvnw" -v >/dev/null 2>&1; then
      MVN_CMD="$ROOT/java-web/mvnw"
    elif command -v mvn >/dev/null 2>&1; then
      MVN_CMD="mvn"
    else
      for candidate in "$HOME"/.m2/wrapper/dists/apache-maven-*/bin/mvn; do
        [[ -x "$candidate" ]] && MVN_CMD="$candidate" && break
      done
    fi
  fi
  [[ -n "$MVN_CMD" ]] || { echo "[fail] 找不到可用 Maven；设置 MVN_CMD 后重试" >&2; exit 1; }
  (cd "$ROOT/java-web" && "$MVN_CMD" -q package -DskipTests -Dskip.frontend=true)
else
  echo "[4/7] --no-build：跳过构建"
  echo "[5/7] --no-build：复用已有 jar"
fi

JAR="$(find "$ROOT/java-web/target" -maxdepth 1 -name 'admin-web-*.jar' ! -name '*.original' -printf '%T@ %p\n' 2>/dev/null | sort -nr | head -n 1 | cut -d' ' -f2-)"
[[ -n "$JAR" && -f "$JAR" ]] || { echo "[fail] 缺少 java-web/target/admin-web-*.jar" >&2; exit 1; }

echo "[6/7] 启动 Node 与 Java"
start_node
start_java "$JAR"
wait_url "$NODE_HEALTH" Node
wait_url "$JAVA_HEALTH" "Java BFF"

echo "[7/7] 健康检查通过"
echo "Node: $NODE_HEALTH"
echo "Java: $JAVA_HEALTH"
if [[ $ONCE -eq 1 ]]; then
  echo "[once] 只启动一次并退出；进程继续运行，日志在 deploy/.runtime/"
  exit 0
fi

echo "[monitor] 每 ${RESTART_DELAY}s 检查；Node/Java 退出自动重启，Docker 服务 unhealthy 自动恢复。Ctrl+C 结束守护。"
while true; do
  if [[ -z "$NODE_PID" ]] || ! kill -0 "$NODE_PID" 2>/dev/null; then
    echo "[heal] Node 已退出，重启"
    start_node
  fi
  if [[ -z "$JAVA_PID" ]] || ! kill -0 "$JAVA_PID" 2>/dev/null; then
    echo "[heal] Java 已退出，重启"
    start_java "$JAR"
  fi
  [[ $NO_INFRA -eq 1 ]] || heal_compose
  sleep "$RESTART_DELAY"
done
