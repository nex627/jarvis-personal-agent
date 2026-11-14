#!/bin/sh
# sanshi-base 启动前置：只在 mock 库不存在时初始化，绝不覆盖已有数据。
# 对应红线 N1 / N2：数据卷是唯一一份真相，容器重建不重建库。
set -e

DB=/app/data/mock/mock-saas.db

if [ ! -f "$DB" ]; then
  echo "[sanshi-base] 首次启动：创建本地 mock 库（M0 + M1 + M2）"
  node scripts/verify-mock.mjs --fresh
  echo "[sanshi-base] 灌入演示数据（幂等）"
  node scripts/seed-dev.mjs
else
  echo "[sanshi-base] 复用已有 mock 库：$DB"
fi

# 后台（平台管理端）账号：与前台用户账号是两套。幂等，已有账号不动。
node scripts/seed-console.mjs

echo "[sanshi-base] secrets=${SECRETS_FILE}（off = 纯 mock，不发任何上游请求）"
exec node base-server/server.mjs
