#!/usr/bin/env bash
# 存量应用接管：把一台机器上**已经在跑**的应用，规范成「systemd 托管 + 独立子域 + 平台接入」。
#
# 与 publish.sh 的区别：
#   publish.sh  从零部署（假定目录空、端口没占、没有 nginx 块）
#   adopt.sh    接管存量（探测现有进程/目录/启动命令，保留代码与数据，只换托管方式和入口）
#
# 一次跑完，不需要「先注册再回填」——.env 在第 2 步就写进应用目录，第 3 步 systemd 起来直接读它。
#
# 用法：
#   bash adopt.sh --slug content-studio --dir /opt/content-factory/backend --port 8901 \
#                 --domain studio.sanshiai.com --name 三施影创 \
#                 --pm2 cf-video-be --cutover
#
#   --pm2 <name>      现有 PM2 进程名（接管成功后停掉它，避免两份进程抢同一个 sqlite）
#   --cutover         把 nginx 里指向老端口的 location 一并切到新端口（老 URL 不断）
#   --patch-port      代码里端口是硬编码时，允许脚本改一行（改成读 CF_PORT/PORT 环境变量）
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
NGINX_CONF=/opt/waimai-ai/deploy/nginx.conf
NGINX_CT=waimai-nginx

SLUG=""; DIR=""; PORT=""; DOMAIN=""; NAME=""; PY=""; PM2_NAME=""; OLD_PORT=""; CUTOVER=0; PATCH_PORT=0; DRY=0
PLATFORM="${PLATFORM_BASE:-http://127.0.0.1:8787}"
ORG="${PLATFORM_ORG:-sszz}"
USERNAME="${PLATFORM_USERNAME:-admin}"
while [ $# -gt 0 ]; do
  case "$1" in
    --slug) SLUG="$2"; shift 2;;
    --dir) DIR="$2"; shift 2;;
    --port) PORT="$2"; shift 2;;
    --domain) DOMAIN="$2"; shift 2;;
    --name) NAME="$2"; shift 2;;
    --python) PY="$2"; shift 2;;
    --pm2) PM2_NAME="$2"; shift 2;;
    --old-port) OLD_PORT="$2"; shift 2;;
    --platform) PLATFORM="$2"; shift 2;;
    --org) ORG="$2"; shift 2;;
    --username) USERNAME="$2"; shift 2;;
    --cutover) CUTOVER=1; shift;;
    --patch-port) PATCH_PORT=1; shift;;
    --dry-run) DRY=1; shift;;
    *) echo "未知参数：$1"; exit 1;;
  esac
done

die() { echo "✗ $*" >&2; exit 1; }
say() { echo "· $*"; }
ok()  { echo "  ✓ $*"; }

[ -n "$SLUG" ]   || die "缺 --slug"
[ -n "$DIR" ]    || die "缺 --dir（应用代码目录）"
[ -n "$PORT" ]   || die "缺 --port（分配一个 8900–8999 的空闲端口）"
[ -n "$DOMAIN" ] || die "缺 --domain（如 studio.sanshiai.com）"
[ -n "$NAME" ]   || die "缺 --name（市场里显示的名字）"
[ -d "$DIR" ]    || die "目录不存在：$DIR"

# ── 1. 预检 ────────────────────────────────────────────────────────────
say "1/6 预检"
if [ -z "$PY" ]; then
  for c in "$DIR/venv-creation-20261104/bin/python" "$DIR/venv/bin/python" "$DIR/.venv/bin/python"; do
    [ -x "$c" ] && PY="$c" && break
  done
fi
[ -n "$PY" ] && [ -x "$PY" ] || die "找不到 python 解释器，用 --python 指定（如 $DIR/venv/bin/python）"
ok "解释器 $PY（$("$PY" -V 2>&1)）"

ENTRY=""
for f in server.py app.py main.py; do [ -f "$DIR/$f" ] && ENTRY="$f" && break; done
[ -n "$ENTRY" ] || die "$DIR 里找不到 server.py / app.py / main.py，用 --start 场景请改用 publish.sh"
ok "入口 $ENTRY"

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
[ "$RESOLVED" = "101.43.152.61" ] || echo "  ! $DOMAIN 解析到「${RESOLVED:-空}」，不是本机。证书会签不下来"

# 端口硬编码检测：端口必须在 8820 附近有常量，否则 systemd 传环境变量也没用
if grep -qE '^PORT *= *[0-9]+' "$DIR/$ENTRY"; then
  HARD=$(grep -m1 -E '^PORT *= *[0-9]+' "$DIR/$ENTRY" | grep -oE '[0-9]+')
  if [ "$HARD" != "$PORT" ]; then
    if [ "$PATCH_PORT" = 1 ]; then
      if [ "$DRY" = 1 ]; then
        echo "  [dry] 把 $ENTRY 里的 PORT=${HARD} 改为读 PORT 环境变量"
      else
        cp "$DIR/$ENTRY" "$DIR/$ENTRY.bak-adopt-$(date +%Y%m%d-%H%M%S)"
        # 用标准名 PORT：systemd 单元里 publish.sh 已经写了 Environment=PORT=
        sed -i "s/^PORT *= *${HARD}.*/PORT = int(os.environ.get(\"PORT\", ${HARD}))/" "$DIR/$ENTRY"
        ok "已把硬编码 PORT=${HARD} 改为读 PORT 环境变量（原文件已备份）"
      fi
    else
      die "$ENTRY 里写死 PORT=${HARD}，改端口不会生效。加 --patch-port 让脚本改这一行（会先备份）"
    fi
  fi
fi

# ── 2. 接入：上架 + 白名单 + 开启 + 写 .env ──────────────────────────────
say "2/6 平台接入（slug=$SLUG）"
CONNECT="$(cd "$HERE/.." && pwd)/connect.mjs"
[ -f "$CONNECT" ] || die "找不到 connect.mjs（应在 $HERE/..）"
if [ "$DRY" = 1 ]; then
  echo "  [dry] node connect.mjs --platform $PLATFORM --org $ORG --username $USERNAME \\"
  echo "        --slug $SLUG --name $NAME --origin https://$DOMAIN --entry https://$DOMAIN/ \\"
  echo "        --env-out $DIR --port $PORT --public-url https://$DOMAIN"
else
  node "$CONNECT" \
    --platform "$PLATFORM" --org "$ORG" --username "$USERNAME" \
    --slug "$SLUG" --name "$NAME" \
    --origin "https://$DOMAIN" --entry "https://$DOMAIN/" \
    --env-out "$DIR" --port "$PORT" --public-url "https://$DOMAIN"
  ok ".env 已写入 $DIR（运行期直接读，**不需要再回填**）"
fi

# ── 3. systemd 托管（新端口，与老进程并存 —— 先证明能跑，再动老的）──────
say "3/6 systemd 单元 ${SLUG}-app（$PORT）"
if [ "$DRY" = 1 ]; then
  echo "  [dry] WorkingDirectory=$DIR  ExecStart=$PY $ENTRY  PORT=$PORT"
else
  bash "$HERE/publish.sh" --slug "$SLUG" --dir "$DIR" --port "$PORT" \
       --domain "$DOMAIN" --start "$PY $ENTRY" 2>&1 | sed 's/^/  /'
  echo "  · 老进程仍在跑（$OLD_PORT）—— 新入口已可用，老的没断"
fi

# ── 4. 切老入口（可选）──────────────────────────────────────────────────
if [ "$CUTOVER" = 1 ]; then
  say "4/6 老入口 $OLD_PORT → $PORT，并停掉 PM2 $PM2_NAME"
  [ -n "$OLD_PORT" ] || die "切老入口需要 --old-port（现在监听的端口，如 8820）"
  if [ "$DRY" = 1 ]; then
    echo "  [dry] sed 's#172.17.0.1:$OLD_PORT#172.17.0.1:$PORT#g' $NGINX_CONF"
    echo "  [dry] pm2 stop $PM2_NAME"
  else
    cp "$NGINX_CONF" "${NGINX_CONF}.bak-cutover-$(date +%Y%m%d-%H%M%S)"
    sed -i "s#proxy_pass http://172\.17\.0\.1:${OLD_PORT}#proxy_pass http://172.17.0.1:${PORT}#g" "$NGINX_CONF"
    if docker exec "$NGINX_CT" nginx -t 2>/tmp/ngx-cut.err; then
      docker exec "$NGINX_CT" nginx -s reload
      ok "nginx 已切到 $PORT 并 reload"
      if [ -n "$PM2_NAME" ] && command -v pm2 >/dev/null 2>&1; then
        pm2 stop "$PM2_NAME" >/dev/null 2>&1 && ok "PM2 $PM2_NAME 已停（确认无误后 pm2 delete $PM2_NAME && pm2 save）"
      fi
    else
      cp "$(ls -t "${NGINX_CONF}".bak-cutover-* | head -1)" "$NGINX_CONF"
      cat /tmp/ngx-cut.err >&2
      die "改完 nginx 不合法，已还原；老进程未动，站点仍正常"
    fi
  fi
else
  say "4/6 未加 --cutover：老入口 $OLD_PORT 保持不动，新入口 $DOMAIN 独立可用"
  echo "  ! 两份进程共用同一个 sqlite，只适合短时验证。验证 OK 后请尽快 cutover 或停其中一个。"
fi

# ── 5. 外网验证 ────────────────────────────────────────────────────────
say "5/6 外网验证"
if [ "$DRY" = 1 ]; then
  echo "  [dry] curl https://$DOMAIN/"
else
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "https://$DOMAIN/" 2>/dev/null)
  code=${code:-000}
  [ "$code" = "200" ] && ok "https://$DOMAIN/ → 200" || echo "  ! 返回 $code，看 journalctl -u ${SLUG}-app -n 50"
fi

# ── 6. 验收 ────────────────────────────────────────────────────────────
say "6/6 票据链验收"
SELFCHECK="$(cd "$HERE/.." && pwd)/selfcheck.mjs"
if [ "$DRY" = 1 ]; then
  echo "  [dry] node selfcheck.mjs --org $ORG --username $USERNAME --env $DIR/.env"
else
  node "$SELFCHECK" --org "$ORG" --username "$USERNAME" --env "$DIR/.env" 2>&1 | sed 's/^/  /' || true
fi

cat <<EOF

✓ 接管完成：$NAME
    代码     $DIR（未搬迁，只换了托管方式）
    端口     $PORT
    入口     https://$DOMAIN/
    市场     $SLUG（已开启给 $ORG）

下一步（可选）：
  1. 老入口切端口：见上一步打印的 sed 命令（确认旧端口 = 本应用的再动手）
  2. 彻底取代 PM2：pm2 delete ${PM2_NAME:-<老进程名>} && pm2 save
  3. 登记：把下面一行抄进 $HERE/REGISTRY.md
     | $SLUG | $PORT | $DOMAIN | ${SLUG}-app | $NAME | $ORG | $(date +%F) |
EOF
