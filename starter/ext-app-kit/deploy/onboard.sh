#!/usr/bin/env bash
# 新应用一条命令上线：预检 → 接入 → 部署 → 验收。
#
# 代码要先在服务器上（用 deploy/ship.sh 从本地传，或 git clone 到 /opt/apps/<slug>）。
#
#   bash onboard.sh --slug myapp --dir /opt/apps/myapp --port 8901 \
#                   --domain myapp.sanshiai.com --name "我的应用"
#
# .env 在第 2 步就写进应用目录，第 3 步 systemd 起来直接读 —— 不需要"先注册完再回填"。
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"

SLUG=""; DIR=""; PORT=""; DOMAIN=""; NAME=""; START_CMD=""; HEALTH="/"
DRY=0; PLATFORM="${PLATFORM_BASE:-http://127.0.0.1:8787}"; ORG="${PLATFORM_ORG:-sszz}"; USERNAME="${PLATFORM_USERNAME:-admin}"
while [ $# -gt 0 ]; do
  case "$1" in
    --slug) SLUG="$2"; shift 2;;
    --dir) DIR="$2"; shift 2;;
    --port) PORT="$2"; shift 2;;
    --domain) DOMAIN="$2"; shift 2;;
    --name) NAME="$2"; shift 2;;
    --start) START_CMD="$2"; shift 2;;
    --health-path) HEALTH="$2"; shift 2;;
    --platform) PLATFORM="$2"; shift 2;;
    --org) ORG="$2"; shift 2;;
    --username) USERNAME="$2"; shift 2;;
    --dry-run) DRY=1; shift;;
    *) echo "未知参数：$1"; exit 1;;
  esac
done

die() { echo "✗ $*" >&2; exit 1; }
say() { echo; echo "· $*"; }
ok()  { echo "  ✓ $*"; }

[ -n "$SLUG" ]   || die "缺 --slug"
[ -n "$DIR" ]    || die "缺 --dir（应用目录，建议 /opt/apps/<slug>）"
[ -n "$PORT" ]   || die "缺 --port（8900–8999 里挑一个空的）"
[ -n "$DOMAIN" ] || die "缺 --domain（如 myapp.sanshiai.com）"
[ -n "$NAME" ]   || die "缺 --name（市场里显示的名字）"

say "1/4 预检"
[ -d "$DIR" ] || die "目录不存在：$DIR（先用 ship.sh 上传代码）"
if [ -z "$START_CMD" ]; then
  [ -f "$DIR/server.mjs" ] || die "$DIR 里没有 server.mjs。非 Node 单入口请加 --start \"<启动命令>\""
  ok "入口 server.mjs"
else
  ok "启动命令 $START_CMD"
fi
if ss -ltn 2>/dev/null | grep -q ":$PORT "; then
  OWNER_PID=$(ss -ltnp 2>/dev/null | grep ":$PORT " | grep -oE 'pid=[0-9]+' | head -1 | cut -d= -f2)
  OWNER_UNIT=$(sed -n 's#.*/\([^/]*\.service\).*#\1#p' "/proc/${OWNER_PID}/cgroup" 2>/dev/null | head -1)
  if [ "$OWNER_UNIT" = "${SLUG}-app.service" ]; then
    ok "端口 $PORT 由本单元 ${SLUG}-app 占用（幂等重跑，会重启它）"
  else
    die "端口 $PORT 被别的进程占了：$(ss -ltnp | grep ":$PORT " | head -1)"
  fi
else
  ok "端口 $PORT 空闲"
fi
RESOLVED=$(getent hosts "$DOMAIN" | awk '{print $1; exit}')
[ "$RESOLVED" = "101.43.152.61" ] && ok "$DOMAIN → 本机" \
  || echo "  ! $DOMAIN 解析到「${RESOLVED:-空}」，不是本机。证书会签不下来，先去加 A 记录"

say "2/4 平台接入（上架 + 白名单 + 开启 + 写 .env）"
CONNECT_ARGS=(--platform "$PLATFORM" --org "$ORG" --username "$USERNAME"
  --slug "$SLUG" --name "$NAME" --origin "https://$DOMAIN" --entry "https://$DOMAIN/"
  --env-out "$DIR" --port "$PORT" --public-url "https://$DOMAIN")
if [ "$DRY" = 1 ]; then
  echo "  [dry] node connect.mjs ${CONNECT_ARGS[*]}"
else
  node "$ROOT/connect.mjs" "${CONNECT_ARGS[@]}" | sed 's/^/  /'
fi

say "3/4 部署（systemd + 证书 + nginx 子域）"
PUB_ARGS=(--slug "$SLUG" --dir "$DIR" --port "$PORT" --domain "$DOMAIN" --health-path "$HEALTH")
[ -n "$START_CMD" ] && PUB_ARGS+=(--start "$START_CMD")
[ "$DRY" = 1 ] && PUB_ARGS+=(--dry-run)
bash "$HERE/publish.sh" "${PUB_ARGS[@]}" 2>&1 | sed 's/^/  /'

say "4/4 票据链验收"
if [ "$DRY" = 1 ]; then
  echo "  [dry] node selfcheck.mjs --org $ORG --username $USERNAME --env $DIR/.env"
else
  node "$ROOT/selfcheck.mjs" --org "$ORG" --username "$USERNAME" --env "$DIR/.env" 2>&1 | sed 's/^/  /' || true
fi

cat <<EOF

✓ 上线完成：$NAME
    目录  $DIR
    端口  $PORT
    入口  https://$DOMAIN/
    市场  $SLUG（已开启给 $ORG）

别忘了登记（否则半年后没人知道 $PORT 上跑的是什么）：
  | $SLUG | $PORT | $DOMAIN | ${SLUG}-app | $NAME | $ORG | $(date +%F) |
  → 抄进 $HERE/REGISTRY.md
EOF
