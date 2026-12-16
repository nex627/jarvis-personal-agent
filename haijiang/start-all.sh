#!/bin/sh
# 本机联调一键启动（2026-12-15）
# 背景：只起 bid-api 不够，8787 的 /hj-api、/mat-api 转发还依赖 9207/9208，
#       智能体工具调用依赖 MCP 8905/8906；漏起任一服务就会报 502 或"工具不可用"。
# 用法：在 Git Bash 中执行 sh D:/dev/sanshi-base-dev/haijiang/start-all.sh
# 日志：haijiang/logs/<服务>.log
DIR="${DIR:-D:/dev/sanshi-base-dev}"
HJ="$DIR/haijiang"
LOG="$HJ/logs"
mkdir -p "$LOG"

# 端口已被占用则跳过，避免重复启动
port_up() { curl -s -m 2 -o /dev/null "http://127.0.0.1:$1/" 2>/dev/null || curl -s -m 2 -o /dev/null "http://127.0.0.1:$1/health" 2>/dev/null; }

# 1. MCP 工具服务（8905 标书 bid.* / 8906 物料 material.*）
if ! port_up 8905; then
  HAIJIANG_DATA_DIR="$HJ" \
  HAIJIANG_DB_FILE="$HJ/db/leads.db" \
  HAIJIANG_GROUPS_DIR="$DIR/data/groups" \
  HAIJIANG_DB_PATH="$DIR/data/db/messages.db" \
  BIND_HOST="0.0.0.0" \
  node "$HJ/haijiang-mcp.mjs" >"$LOG/mcp.log" 2>&1 &
  echo "started mcp 8905/8906 pid=$!"
fi

# 2. 投标后端（9207）
if ! port_up 9207; then
  HJ_MCP_URL="http://127.0.0.1:8905/" sh "$HJ/start-local.sh" >"$LOG/bid-api.log" 2>&1 &
  echo "started bid-api 9207 pid=$!"
fi

# 3. 估量后端（9208）
if ! port_up 9208; then
  MAT_DB_FILE="$HJ/db/materials.db" \
  MAT_API_PORT=9208 \
  MAT_MCP_URL="http://127.0.0.1:8906/" \
  BID_API_URL="http://127.0.0.1:9207" \
  node "$HJ/mat-api.mjs" >"$LOG/mat-api.log" 2>&1 &
  echo "started mat-api 9208 pid=$!"
fi

# 4. 本地联调代理（5199，/hj-api→9207 /mat-api→9208 其余→8787）
if ! port_up 5199; then
  node "$HJ/local-proxy.mjs" >"$LOG/local-proxy.log" 2>&1 &
  echo "started local-proxy 5199 pid=$!"
fi

sleep 2
echo "--- 端口自检 ---"
for p in 8905 8906 9207 9208 5199; do
  code=$(curl -s -m 3 -o /dev/null -w "%{http_code}" "http://127.0.0.1:$p/" 2>/dev/null)
  echo "$p -> $code"
done
echo "验收：node $HJ/verify.mjs http://127.0.0.1:5199"
