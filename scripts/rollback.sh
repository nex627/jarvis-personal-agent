#!/usr/bin/env bash
# 回退到指定版本的镜像 —— 不重建、不重新编译，30 秒回到旧状态。
#
# 原理：把目标 tag 重新指向 `:dev`，然后 `docker compose up -d --no-build`。
# 不动 docker-compose.yml，不触发构建，所以不可能因为"重建"引入新问题。
#
# 用法：
#   bash scripts/rollback.sh                    # 列出可回退版本
#   bash scripts/rollback.sh rel-20261120-2015-6bf06b9
#   bash scripts/rollback.sh --code pre-ws-fix-20261120   # 连代码一起回退
set -euo pipefail
cd "$(dirname "$0")/.."

list_versions() {
  echo "可回退的镜像版本："
  docker images sanshi-base-server --format '  {{.Tag}}\t{{.CreatedSince}}' | grep -E 'rel-|pre-|known-' || echo "  （无）"
}

if [ "${1:-}" = "--code" ]; then
  REF="${2:-}"
  [ -z "$REF" ] && { echo "用法: $0 --code <tag>"; exit 1; }
  echo "==> 回退代码到 $REF"
  git rev-parse "$REF" >/dev/null 2>&1 || { echo "git 引用不存在: $REF"; exit 1; }
  git stash push -u -m "rollback-$(date +%Y%m%d-%H%M)" >/dev/null 2>&1 || true
  git checkout "$REF" -- . 2>/dev/null || git checkout "$REF"
  echo "代码已切换到 $REF（未提交改动已 stash，可 git stash list 找回）"
  echo "==> 需要重建镜像才能生效：bash scripts/build-release.sh"
  exit 0
fi

TAG="${1:-}"
if [ -z "$TAG" ]; then
  list_versions
  echo
  echo "用法: $0 <tag>"
  exit 0
fi

for repo in sanshi-base-server sanshi-engine; do
  if ! docker image inspect "$repo:$TAG" >/dev/null 2>&1; then
    echo "✗ 镜像不存在：$repo:$TAG"
    list_versions
    exit 1
  fi
done

echo "==> 回退镜像到 $TAG"
docker tag "sanshi-base-server:$TAG" sanshi-base-server:dev
docker tag "sanshi-engine:$TAG" sanshi-engine:dev
# social-growth 是 219 §9 新增：旧版本没有这个镜像，存在才回退（老版本平台本就没有 /app/ 路由）
if docker image inspect "social-growth:$TAG" >/dev/null 2>&1; then
  docker tag "social-growth:$TAG" social-growth:dev
fi
docker compose up -d --no-build

echo
echo "==> 等待健康"
for i in $(seq 1 20); do
  code=$(curl -s -o /dev/null -w '%{http_code}' --noproxy '*' http://127.0.0.1:8787/ 2>/dev/null || echo 000)
  if [ "$code" = "200" ]; then echo "✓ 已回退，首页 200"; exit 0; fi
  sleep 1
done
echo "⚠ 服务已启动但首页未返回 200（最后状态 $code），请查 docker compose logs"
