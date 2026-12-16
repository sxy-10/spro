#!/usr/bin/env bash
# S6 任务2 一键起服务 + 跑 12 条 E2E（Linux/CI；Windows 用 run.ps1）
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RUNTIME="$ROOT/e2e/.runtime"
mkdir -p "$RUNTIME"
PIDS=()
cleanup() {
  echo "[cleanup] stop services"
  for pid in "${PIDS[@]:-}"; do kill "$pid" 2>/dev/null || true; done
}
trap cleanup EXIT

if [[ "${1:-}" != "--no-build" ]]; then
  echo "[1/6] build backend + java-web"
  (cd "$ROOT/backend" && npm run build)
  if [[ ! -f "$ROOT/java-web/target/admin-web-0.1.0-SNAPSHOT.jar" ]]; then
    echo "java-web jar missing; build it before CI e2e" >&2
    exit 1
  fi
fi

if [[ "${E2E_MODE:-auto}" == "mock" ]]; then
  echo "[2/6] mock mode: skip Node/Java"
else
  echo "[2/6] start Node :3001"
  (cd "$ROOT/backend" && REDIS_DISABLED=0 REDIS_KEY_PREFIX="spro:e2e:$$:$RANDOM:" node dist/server.js >"$RUNTIME/node.log" 2>&1) & PIDS+=("$!")
  echo "[3/6] start Java :8080"
  (cd "$ROOT/java-web" && java -jar target/admin-web-0.1.0-SNAPSHOT.jar >"$RUNTIME/java.log" 2>&1) & PIDS+=("$!")
fi
echo "[4/6] start Vite :5173 / :5174"
(cd "$ROOT/frontend" && VITE_AUTH_PERSIST=1 node node_modules/vite/bin/vite.js --host 127.0.0.1 >"$RUNTIME/frontend.log" 2>&1) & PIDS+=("$!")
(cd "$ROOT/java-web/agency-web" && node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5174 >"$RUNTIME/agency.log" 2>&1) & PIDS+=("$!")

echo "[5/6] wait health"
wait_url() {
  local url="$1"
  for _ in $(seq 1 90); do
    if curl -sf --max-time 2 "$url" >/dev/null; then echo "[ready] $url"; return; fi
    sleep 1
  done
  echo "service not ready: $url (see $RUNTIME)" >&2
  return 1
}
if [[ "${E2E_MODE:-auto}" != "mock" ]]; then
  wait_url http://127.0.0.1:3001/v1/health
  wait_url http://127.0.0.1:3001/v1/auth/captcha
  wait_url http://127.0.0.1:8080/api/ping
fi
wait_url http://127.0.0.1:5173/
wait_url http://127.0.0.1:5174/login

echo "[6/6] playwright"
cd "$ROOT"
npx playwright test --config=e2e/playwright.config.ts
