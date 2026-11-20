#!/usr/bin/env bash
# 同机发布：把任意 Node 应用跑成这台服务器上的一个独立应用（systemd + nginx 子域 + 证书）。
#
# 在服务器上执行（root）。设计原则：
#   · 幂等：同一个 --slug 重复跑 = 重建单元 + 复用/更新 server 块，不会长出两份
#   · 不碰老配置：只**追加**一个新的 server{}，不修改任何既有 server 块
#   · 失败可退：改 nginx.conf 前备份，nginx -t 不过就自动还原
#
# 用法：
#   ./publish.sh --slug video --dir /opt/video-app --port 8901 --domain video.sanshiai.com
#   ./publish.sh --slug video --dir /opt/video-app --port 8901 --domain video.sanshiai.com --dry-run
#
# 做完之后再用 connect.mjs 把应用登记进市场（脚本末尾会打印现成命令）。
set -euo pipefail

NGINX_CONF=/opt/waimai-ai/deploy/nginx.conf
NGINX_CT=waimai-nginx
CERTS_DIR=/opt/waimai-ai/deploy/certs
LE_DIR=/opt/waimai-ai/deploy/letsencrypt
WEBROOT=/opt/waimai-ai/deploy/certbot/www
NODE_BIN=$(command -v node || echo /usr/local/bin/node)

SLUG=""; DIR=""; PORT=""; DOMAIN=""; HEALTH_PATH="/"; START_CMD=""; DRY=0; CERT=1
while [ $# -gt 0 ]; do
  case "$1" in
    --slug) SLUG="$2"; shift 2;;
    --dir) DIR="$2"; shift 2;;
    --port) PORT="$2"; shift 2;;
    --domain) DOMAIN="$2"; shift 2;;
    --health-path) HEALTH_PATH="$2"; shift 2;;
    --start) START_CMD="$2"; shift 2;;
    --no-cert) CERT=0; shift;;
    --dry-run) DRY=1; shift;;
    *) echo "未知参数：$1"; exit 1;;
  esac
done

die() { echo "✗ $*" >&2; exit 1; }
run() { if [ "$DRY" = 1 ]; then echo "  [dry] $*"; else eval "$@"; fi; }

[ -n "$SLUG" ]   || die "缺 --slug"
[ -n "$DIR" ]    || die "缺 --dir（应用代码目录）"
[ -n "$PORT" ]   || die "缺 --port（宿主机端口，8900–8999）"
[ -n "$DOMAIN" ] || die "缺 --domain（如 video.sanshiai.com）"

[ -d "$DIR" ] || die "目录不存在：$DIR"

# 单入口 Node 应用不用给 --start；其它运行时（Python / Go / 容器 / 编译产物）必须给。
if [ -z "$START_CMD" ]; then
  [ -f "$DIR/server.mjs" ] || die "$DIR 里没有 server.mjs。非 Node 单入口请加 --start \"<启动命令>\"（如 --start \"./venv/bin/python main.py\"）"
  START_CMD="$NODE_BIN server.mjs"
fi

[ -f "$DIR/.env" ] || echo "  ! 提醒：$DIR/.env 不存在，应用可能起不来（onboard.sh 会先跑 connect.mjs 生成）"

UNIT="/etc/systemd/system/${SLUG}-app.service"

echo "· 1/5 写 systemd 单元 $UNIT"
if [ "$DRY" = 1 ]; then
  echo "  [dry] 生成 ${UNIT}（WorkingDirectory=$DIR, PORT=$PORT, ExecStart=$START_CMD）"
else
  cat > "$UNIT" <<EOF
[Unit]
Description=${SLUG} app (same-host external app, port ${PORT})
After=network.target

[Service]
Type=simple
WorkingDirectory=${DIR}

# .env 由 connect.mjs / onboard.sh 生成。放在 Environment= 之前，
# 下面几行会把 PORT/HOST 再钉死一次，避免 .env 里的旧值把端口带回默认。
# 注意：.env 的值**不要加引号**，systemd 不剥引号。
EnvironmentFile=-${DIR}/.env
Environment=PORT=${PORT}
Environment=HOST=0.0.0.0
Environment=NODE_ENV=production

ExecStart=${START_CMD}
Restart=on-failure
RestartSec=5
StandardOutput=append:/var/log/${SLUG}-app.log
StandardError=append:/var/log/${SLUG}-app.log

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable "${SLUG}-app" >/dev/null 2>&1 || true
  systemctl restart "${SLUG}-app"
  echo "  ✓ 已启动 ${SLUG}-app"
fi

echo "· 2/5 等端口 $PORT 起来"
if [ "$DRY" = 1 ]; then
  echo "  [dry] curl http://127.0.0.1:$PORT$HEALTH_PATH（不通则试 172.17.0.1）"
else
  # 应用可能绑 0.0.0.0、127.0.0.1 或 172.17.0.1（为了给 nginx 容器访问）。
  # 只探 127.0.0.1 会把「绑了网桥地址」误判成起不来。
  ok=0
  for _ in $(seq 1 20); do
    for host in 127.0.0.1 172.17.0.1; do
      if curl -fsS -o /dev/null --max-time 2 "http://${host}:${PORT}${HEALTH_PATH}" 2>/dev/null; then ok=1; break 2; fi
    done
    sleep 1
  done
  [ "$ok" = 1 ] || die "端口 $PORT 20 秒内没起来，看日志：journalctl -u ${SLUG}-app -n 50  （也可能绑在了别的地址上，ss -ltn | grep $PORT）"
  echo "  ✓ 本地健康检查通过"
fi

echo "· 3/5 证书（$DOMAIN）"
if [ "$CERT" = 1 ] && [ ! -f "$CERTS_DIR/$SLUG/fullchain.pem" ]; then
  # 单独一张证书：**不动**共享的 saas 证书（那张还罩着 demo/test/mingyang/sanshi）
  if [ "$DRY" = 1 ]; then
    echo "  [dry] certbot 为 $DOMAIN 签一张独立证书（cert-name=$SLUG）"
  else
    mkdir -p "$CERTS_DIR/$SLUG" "$LE_DIR" "$WEBROOT"
    docker run --rm \
      -v "$WEBROOT:/var/www/certbot" \
      -v "$LE_DIR:/etc/letsencrypt" \
      certbot/certbot certonly --webroot -w /var/www/certbot \
      -d "$DOMAIN" --agree-tos --register-unsafely-without-email \
      --non-interactive --cert-name "$SLUG" \
      || die "证书签发失败：确认 $DOMAIN 的 A 记录指向本机，且 80 端口可达"
    cp "$LE_DIR/live/$SLUG/fullchain.pem" "$CERTS_DIR/$SLUG/fullchain.pem"
    cp "$LE_DIR/live/$SLUG/privkey.pem"   "$CERTS_DIR/$SLUG/privkey.pem"
    echo "  ✓ 证书已就位（90 天）"
  fi
else
  echo "  · 已有证书或跳过（--no-cert）"
fi

echo "· 4/5 追加 server 块并 reload nginx"
if grep -q "server_name .*\b${DOMAIN}\b" "$NGINX_CONF" 2>/dev/null; then
  echo "  · 已存在 $DOMAIN 的 server 块，跳过（要改端口请手改那一段）"
else
  if [ "$DRY" = 1 ]; then
    echo "  [dry] 追加 server{} 到 $NGINX_CONF（proxy_pass http://172.17.0.1:$PORT）"
  else
    cp "$NGINX_CONF" "${NGINX_CONF}.bak-ext-$(date +%Y%m%d-%H%M%S)"
    cat >> "$NGINX_CONF" <<EOF

# ======================================================================
# EXT-APP: ${SLUG}（publish.sh 追加于 $(date '+%Y-%m-%d %H:%M')）
# 独立子域，独立 origin → 票据链与白名单真实生效。
# 只追加，不修改任何既有 server 块。
# ======================================================================
server {
    listen 443 ssl;
    http2 on;
    server_name ${DOMAIN};

    ssl_certificate     /etc/nginx/certs/${SLUG}/fullchain.pem;
    ssl_certificate_key /etc/nginx/certs/${SLUG}/privkey.pem;

    client_max_body_size 256m;

    location / {
        proxy_pass http://172.17.0.1:${PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 400s;
        proxy_send_timeout 400s;
        proxy_buffering off;
    }
}
EOF
    BACKUP=$(ls -t "${NGINX_CONF}".bak-ext-* | head -1)
    if docker exec "$NGINX_CT" nginx -t 2>/tmp/ngx.err; then
      docker exec "$NGINX_CT" nginx -s reload
      echo "  ✓ nginx 已 reload"
    else
      cp "$BACKUP" "$NGINX_CONF"
      cat /tmp/ngx.err >&2
      die "nginx 配置不合法，已还原备份"
    fi
  fi
fi

echo "· 5/5 外网验证"
if [ "$DRY" = 1 ]; then
  echo "  [dry] curl https://$DOMAIN/"
else
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 12 "https://${DOMAIN}${HEALTH_PATH}" 2>/dev/null)
  code=${code:-000}
  [ "$code" = "200" ] && echo "  ✓ https://${DOMAIN}${HEALTH_PATH} → 200" \
                      || echo "  ! 返回 $code，可能是证书还没生效或 DNS 还没生效"
fi

cat <<EOF

✓ 部署完成：${SLUG} @ ${DOMAIN} → 172.17.0.1:${PORT}

下一步（把应用登记进市场并开启给组织）：

  cd /opt/sanshi-base-test/starter/ext-app-kit   # 或本地这份
  node connect.mjs \\
    --platform http://127.0.0.1:8787 \\
    --org sszz --username admin \\
    --slug ${SLUG} --name "<展示名>" \\
    --origin https://${DOMAIN} \\
    --entry https://${DOMAIN}/

  node selfcheck.mjs --org sszz --username admin

日志：journalctl -u ${SLUG}-app -f   或   tail -f /var/log/${SLUG}-app.log
EOF
