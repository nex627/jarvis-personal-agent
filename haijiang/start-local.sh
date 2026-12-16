#!/bin/sh
# 本机联调启动（2026-12-15）
# 为什么需要这个脚本：环境变量名必须和脚本里读的一致，否则静默降级到默认路径
#   crawl-daily.mjs 读 HAIJIANG_WEB_DIR / HAIJIANG_WEB_ROOT（不是 HJ_CRAWL_WEB_DIR）
# 写错觉过一次：采集真跑了，但 leads-data.json 写到了别的目录，页面还显示旧数据。
set -e
DIR="D:/dev/sanshi-base-dev"
HJ_DB_FILE="$DIR/haijiang/db/leads.db" \
HJ_API_PORT=9207 \
HJ_CRAWL_SCRIPT="$DIR/haijiang/crawl-daily.mjs" \
HJ_CRAWL_CWD="$DIR/haijiang" \
HAIJIANG_DATA_DIR="$DIR/haijiang/db" \
HAIJIANG_WEB_DIR="$DIR/haijiang/webdata/leads" \
HAIJIANG_WEB_ROOT="$DIR/haijiang/webdata" \
HJ_GROUPS_DIR="$DIR/data/groups" \
HJ_ENGINE_URL="http://127.0.0.1:3001" \
HJ_BRIDGE_SECRET="39a56ff69e88c77f28b8917176e033d8ffaaa92694bf29deda4df80f0d9030f9" \
HJ_ENGINE_USER="b_sanshi_u_dev_admin" \
HJ_BID_PROFILE="fdf4d576-f56f-48ca-b8b8-136a9d8cda78::staff-bid" \
node "$DIR/haijiang/bid-api.mjs"
