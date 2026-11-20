#!/usr/bin/env bash
# 重建 sanshi-engine-test：保留原 env 与挂载，只追加 CORS_ALLOWED_ORIGINS。
# 用 commit 快照作镜像，避免丢失容器可写层里 cp 进去的 .ts 源码。
set -euo pipefail

TS="${1:-}"
if [ -z "$TS" ]; then echo "用法: $0 <commit时间戳，如 20261120-2112>"; exit 1; fi

ENVF="/opt/backups/engine-env-$TS.txt"
IMG="sanshi-engine-test:backup-$TS"
[ -f "$ENVF" ] || { echo "缺少 env 备份: $ENVF"; exit 1; }
docker image inspect "$IMG" >/dev/null 2>&1 || { echo "缺少镜像: $IMG"; exit 1; }

ARGS=()
while IFS= read -r line; do
  [ -z "$line" ] && continue
  case "$line" in
    PATH=*|NODE_VERSION=*|YARN_VERSION=*|HOME=*|HOSTNAME=*|PWD=*|SHLVL=*) continue ;;
  esac
  ARGS+=(-e "$line")
done < "$ENVF"
echo "继承 env ${#ARGS[@]} 条"

docker stop sanshi-engine-test >/dev/null
docker rename sanshi-engine-test "sanshi-engine-test-old-$(date +%H%M%S)"
echo "旧容器已改名保留（回滚用）"

docker run -d --name sanshi-engine-test --restart unless-stopped \
  -p 127.0.0.1:3001:3001 \
  -v /opt/sanshi-base-test/data:/app/data \
  "${ARGS[@]}" \
  -e CORS_ALLOWED_ORIGINS=https://erp.sanshiai.com \
  "$IMG" >/dev/null

echo "新容器已启动，等待就绪..."
for i in $(seq 1 60); do
  code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/api/auth/status || true)
  if [ "$code" = "200" ]; then echo "引擎就绪（${i}0% 左右，实际 ${i} 次探测）"; break; fi
  sleep 2
done
curl -s -o /dev/null -w 'auth/status => %{http_code}\n' http://127.0.0.1:3001/api/auth/status
docker exec sanshi-engine-test sh -c 'env | grep CORS_ALLOWED_ORIGINS'
