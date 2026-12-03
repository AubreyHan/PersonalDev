#!/usr/bin/env bash
set -euo pipefail

# 将 edge-agent 构建为离线 Docker 镜像归档包并输出至 FilamentManager/Release/
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
VERSION="${1:-v1.0.0}"
OUT_FILE="$SCRIPT_DIR/filament-edge-agent-${VERSION}.tar.gz"

echo "Building filament-edge-agent:${VERSION} from ${PROJECT_ROOT}/edge-agent ..."
docker build -t "filament-edge-agent:${VERSION}" "${PROJECT_ROOT}/edge-agent"
docker save "filament-edge-agent:${VERSION}" | gzip > "${OUT_FILE}"
echo "Done! Release artifact saved to: ${OUT_FILE}"
