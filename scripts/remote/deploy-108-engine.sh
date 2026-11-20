#!/usr/bin/env bash
# 2026-11-20 docs/108 部署：把引擎源码快照成镜像（保住可写层），
# 再用同一份 env 重建容器，额外追加 ALLOW_MEMBER_HOST_WITHOUT_DOCKER=true。
#
# 为什么必须重建：环境变量只能在 docker run 时给，docker update 改不了。
# 为什么必须 commit：源码是 cp 进容器可写层的，recreate 会丢。
set -euo pipefail

TS=$(date +%Y%m%d-%H%M)
ENVF="/opt/backups/engine-env-$TS.txt"
IMG="sanshi-engine-test:h108-$TS"

docker inspect sanshi-engine-test --format '{{range .Config.Env}}{{println .}}{{end}}' > "$ENVF"
echo "env 已导出: $ENVF（$(wc -l < "$ENVF") 行）"

docker commit sanshi-engine-test "$IMG" >/dev/null
echo "快照镜像: $IMG"
docker images --format '{{.Repository}}:{{.Tag}} {{.Size}}' | grep "sanshi-engine-test" | head -5
df -h /opt | tail -1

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
  -e ALLOW_MEMBER_HOST_WITHOUT_DOCKER=true \
  "$IMG" >/dev/null

echo "新容器已启动，等待就绪..."
for i in $(seq 1 60); do
  code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/api/auth/status || true)
  if [ "$code" = "200" ]; then echo "引擎就绪（探测 $i 次）"; break; fi
  sleep 2
done

docker exec sanshi-engine-test sh -c 'env | grep -E "CORS_ALLOWED_ORIGINS|ALLOW_MEMBER_HOST_WITHOUT_DOCKER"'
docker exec sanshi-engine-test sh -c 'ls /app/src/execution-mode-policy.ts && grep -c ALLOW_MEMBER_HOST_WITHOUT_DOCKER /app/src/config.ts'
