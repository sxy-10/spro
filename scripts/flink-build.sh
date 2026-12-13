#!/usr/bin/env bash
# S5 · 构建 Flink 作业 jar（含单测），Linux/macOS/Git Bash 用
#
#   bash scripts/flink-build.sh
#   bash scripts/flink-build.sh --skip-tests
#
# 产物固定为 flink/target/rec-profile-job.jar（deploy/docker-compose.flink.yml 挂载这个路径）。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
pom="$repo_root/flink/pom.xml"
jar="$repo_root/flink/target/rec-profile-job.jar"
skip_tests=0

for arg in "$@"; do
  case "$arg" in
    --skip-tests) skip_tests=1 ;;
    -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
    *) echo "未知参数：$arg"; exit 1 ;;
  esac
done

if [ ! -f "$pom" ]; then
  echo "[x] 找不到 $pom，请在仓库内执行本脚本" >&2
  exit 1
fi

if ! command -v mvn >/dev/null 2>&1; then
  cat >&2 <<'EOF'
[x] 没找到 mvn。可选：
    1) 安装 Maven 后重试
    2) 用容器构建：docker run --rm -v "$PWD/flink:/app" -w /app maven:3.9-eclipse-temurin-17 mvn -q clean package
EOF
  exit 1
fi

if [ "$skip_tests" -eq 0 ]; then
  echo "[1/2] 跑单测（权重表 / 窗口累加 / TopN / 埋点解析）..."
  mvn -B -f "$pom" test
else
  echo "[1/2] 跳过单测"
fi

echo "[2/2] 打包..."
mvn -B -f "$pom" -DskipTests package

if [ ! -f "$jar" ]; then
  echo "[x] 打包成功但找不到 $jar（检查 pom 的 finalName）" >&2
  exit 1
fi

echo
echo "[OK] 产物：$jar（$(du -h "$jar" | cut -f1)）"
echo "     下一步：bash deploy/flink-up.sh 或 docker compose -f deploy/docker-compose.flink.yml up -d"
