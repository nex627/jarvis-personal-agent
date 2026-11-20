#!/usr/bin/env bash
# 本地 → 服务器 上传。在**笔记本/开发机**上跑，不在服务器上跑。
#
#   bash deploy/ship.sh --dir ./my-app --slug myapp
#   bash deploy/ship.sh --dir ./my-app --slug myapp --server root@101.43.152.61
#
# 用 tar 管道而不是 rsync：本机没装 rsync；而且解压发生在服务器侧（ext4），
# 本地不产生任何新文件 —— 正好绕开本机「创建小文件只有 6 个/秒」的瓶颈。
#
# 默认排除：node_modules .git .env dist .next .venv __pycache__ *.log
# 默认目标：/opt/apps/<slug>
set -euo pipefail

DIR=""; SLUG=""; SERVER="${DEPLOY_SERVER:-root@101.43.152.61}"; DEST=""; INSTALL=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dir) DIR="$2"; shift 2;;
    --slug) SLUG="$2"; shift 2;;
    --server) SERVER="$2"; shift 2;;
    --dest) DEST="$2"; shift 2;;
    --install) INSTALL="$2"; shift 2;;
    *) echo "未知参数：$1"; exit 1;;
  esac
done

die() { echo "✗ $*" >&2; exit 1; }
[ -n "$DIR" ]  || die "缺 --dir（本地代码目录）"
[ -n "$SLUG" ] || die "缺 --slug（服务器上的目录名，也是市场 slug）"
[ -d "$DIR" ]  || die "目录不存在：$DIR"
[ -n "$DEST" ] || DEST="/opt/apps/$SLUG"

DIR_ABS="$(cd "$DIR" && pwd)"
BASE="$(basename "$DIR_ABS")"
PARENT="$(dirname "$DIR_ABS")"

echo "· 打包 $DIR_ABS（排除 node_modules/.git/.env/dist…）"
echo "· 目标 $SERVER:$DEST"

MSYS_NO_PATHCONV=1 tar czf - -C "$PARENT" \
  --exclude="$BASE/node_modules" \
  --exclude="$BASE/.git" \
  --exclude="$BASE/.env" \
  --exclude="$BASE/dist" \
  --exclude="$BASE/.next" \
  --exclude="$BASE/.venv" \
  --exclude="$BASE/venv" \
  --exclude="$BASE/__pycache__" \
  --exclude="$BASE/*.log" \
  --exclude="$BASE/.DS_Store" \
  "$BASE" \
| MSYS_NO_PATHCONV=1 ssh -o BatchMode=yes "$SERVER" \
    "mkdir -p '$DEST' && tar xzf - -C '$DEST' --strip-components=1 && echo '  ✓ 已解压到 $DEST'"

if [ -n "$INSTALL" ]; then
  echo "· 服务器侧安装依赖：$INSTALL"
  MSYS_NO_PATHCONV=1 ssh -o BatchMode=yes "$SERVER" "cd '$DEST' && $INSTALL" 2>&1 | tail -5
fi

cat <<EOF

✓ 上传完成：$SERVER:$DEST

下一步（在服务器上一条命令）：
  bash /opt/ext-app-kit/deploy/onboard.sh \\
    --slug $SLUG --dir $DEST --port 89xx --domain $SLUG.sanshiai.com --name "<展示名>"

注意：.env 由 onboard 生成，本地那份**不要传**（已在排除列表里）。
EOF
