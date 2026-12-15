#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 棒1 · 镜像交付：把应用镜像导出为可离线分发的 .tar 文件
# 用法：
#   bash deploy/export-images.sh                    # 导出到 deploy/dist/spro-images-<日期>.tar
#   bash deploy/export-images.sh ./my-images.tar    # 指定输出路径
#
# 交付给评委/组员后，对方离线还原：
#   docker load -i spro-images-<日期>.tar
#   bash deploy/container-up.sh --no-build
# ---------------------------------------------------------------------------
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IMAGES=(
  spro-node-api:latest
  spro-java-bff:latest
  spro-gateway:latest
)
OUT="${1:-$ROOT/deploy/dist/spro-images-$(date +%Y%m%d).tar}"

echo "[0/3] 前置检查"
command -v docker >/dev/null 2>&1 || { echo "[fail] 未安装 Docker" >&2; exit 1; }
if ! timeout 10 docker info >/dev/null 2>&1; then
  echo "[fail] Docker 引擎未启动，请先启动 Docker Desktop。" >&2
  exit 1
fi

echo "[1/3] 确认镜像已构建"
missing=0
for img in "${IMAGES[@]}"; do
  if docker image inspect "$img" >/dev/null 2>&1; then
    echo "  ✓ $img"
  else
    echo "  ✗ $img 缺失" >&2
    missing=1
  fi
done
if [[ $missing -eq 1 ]]; then
  echo "[fail] 有镜像缺失，请先执行：bash deploy/container-up.sh" >&2
  exit 1
fi

echo "[2/3] 导出镜像为 tar"
mkdir -p "$(dirname "$OUT")"
docker save -o "$OUT" "${IMAGES[@]}"

echo "[3/3] 校验产物"
if [[ -s "$OUT" ]]; then
  ls -lh "$OUT"
  echo ""
  echo "✅ 镜像交付包已生成：$OUT"
  echo "   还原命令：docker load -i \"$OUT\""
else
  echo "[fail] 导出文件为空" >&2
  exit 1
fi
