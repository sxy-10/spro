#!/usr/bin/env bash
# 棒3 · canal-server 容器入口：把实例模板里的 ${DB_PASSWORD} 注入后再启动 Canal。
# 口令只从 compose 注入的环境变量读取，不落盘到仓库。
# 启动守护复用官方 /home/admin/app.sh（负责拉起 canal、健康探测、接收 SIGTERM 优雅停止）。
set -euo pipefail

CONF_DIR="${CANAL_CONF_DIR:-/home/admin/canal-server/conf}"
DEST="${CANAL_DESTINATION:-travel_agent_db}"
TEMPLATE="${CANAL_INSTANCE_TEMPLATE:-/tmp/canal-config/instance.properties}"
TARGET_DIR="${CONF_DIR}/${DEST}"
TARGET_FILE="${TARGET_DIR}/instance.properties"

if [ -z "${DB_PASSWORD:-}" ]; then
  echo "[canal] DB_PASSWORD 未设置，拒绝启动" >&2
  exit 1
fi

mkdir -p "${TARGET_DIR}"
# 转义 sed 替换串里的特殊字符（口令可能包含 & | \）
ESCAPED_PASSWORD="$(printf '%s' "${DB_PASSWORD}" | sed -e 's/[\\&|]/\\&/g')"
sed "s|\${DB_PASSWORD}|${ESCAPED_PASSWORD}|g" "${TEMPLATE}" > "${TARGET_FILE}"
chown -R admin:admin "${TARGET_DIR}" 2>/dev/null || true
echo "[canal] 实例配置已生成：${TARGET_FILE}（destination=${DEST}）"

# app.sh 通过环境变量读取 destination / metrics 端口（/etc/profile 里默认是 example）；
# 变量名带点号，bash 的 export 不接受，用 env 注入给子进程。
exec env \
  "canal.destinations=${DEST}" \
  "canal.metrics.pull.port=${CANAL_METRICS_PORT:-11112}" \
  "JAVA_HOME=${JAVA_HOME:-/usr/java/latest}" \
  "PATH=${JAVA_HOME:-/usr/java/latest}/bin:${PATH}" \
  /home/admin/app.sh