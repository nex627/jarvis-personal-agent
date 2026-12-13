#!/usr/bin/env bash
# 构建并自动版本化镜像 —— 让每次发布都留下可回退的点。
#
# 为什么需要：compose 里写死的是 `:dev`，每次 build 都覆盖同一个 tag，
# 上一版镜像就没了 —— 出问题时只能整体重建或整体回滚代码，没有中间档。
#
# 用法：bash scripts/build-release.sh
# 回退：bash scripts/rollback.sh rel-<时间戳>-<commit>
set -euo pipefail
cd "$(dirname "$0")/.."

REV=$(git rev-parse --short HEAD 2>/dev/null || echo nogit)
DIRTY=""
if ! git diff --quiet HEAD 2>/dev/null; then DIRTY="-dirty"; fi
TS=$(date +%Y%m%d-%H%M)
TAG="rel-${TS}-${REV}${DIRTY}"
KEEP=${KEEP:-3}

echo "==> 构建（基线 $TAG）"
docker compose build sanshi-base-server sanshi-engine social-growth

echo "==> 打版本标签"
docker tag sanshi-base-server:dev "sanshi-base-server:$TAG"
docker tag sanshi-engine:dev "sanshi-engine:$TAG"
docker tag social-growth:dev "social-growth:$TAG"

echo "==> 保留最近 $KEEP 个 rel-* 版本"
for repo in sanshi-base-server sanshi-engine social-growth; do
  old=$(docker images "$repo" --format '{{.Tag}}' | grep '^rel-' | sort -r | tail -n +$((KEEP + 1)) || true)
  for t in $old; do
    docker rmi "$repo:$t" >/dev/null 2>&1 || true
  done
done

echo
echo "完成。当前可回退版本："
docker images sanshi-base-server --format '  {{.Tag}}\t{{.CreatedSince}}' | grep -E 'rel-|dev' || true
