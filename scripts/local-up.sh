#!/usr/bin/env bash
# ============================================================
# 本地启动 waimao（外贸版）—— 独立实例，不碰线上
#
# 用法：
#   bash scripts/local-up.sh          启动（后台）
#   bash scripts/local-up.sh -f       前台运行（看日志）
#   bash scripts/local-up.sh --down   停止
#   bash scripts/local-up.sh --logs   看日志
#
# 为什么用 Docker 而不是直接跑 node：
#   本机 C:/D: 创建小文件只有约 6 个/秒，node_modules（数万文件）在
#   Windows 侧装一次要数小时；容器跑在 WSL2 的 ext4 上不受这个瓶颈影响。
#   依赖已经固化在卷 hc-waimao-nm 里，启动不用重装。
#
# 端口 3100（3000 被本地 hc-local-engine 占用）
# 数据 data/db/messages.db —— 本地独立副本，改坏了不影响线上
#
# ── 2026-11-05 补：让本地也能跑智能体会话（Docker-in-Docker）────────────
# 引擎本身跑在容器里，而会话执行是「引擎再 docker run 一个 agent 容器」。
# 原来容器里既没有 docker CLI 也没有 docker.sock ⇒ 每轮对话都报
#   Container spawn error: spawn docker ENOENT（code -2）
# ⇒ 本地只能演页面，不能演对话（实测 11-04 22:05 之后再无 AI 回复）。
#
# 解决：
#   ① 挂 `/var/run/docker.sock` —— 让容器能驱动宿主的 docker；
#   ② docker CLI 静态二进制放在持久卷 `/nm/bin/docker`（不进镜像，
#      避免每次重建都下载 76MB），启动时把 /nm/bin 加进 PATH。
# 补装 CLI 的命令（只在卷里没有时跑一次）：
#   docker run --rm -v hc-waimao-nm:/nm alpine sh -c \
#     'mkdir -p /nm/bin && cd /tmp && wget -q -O d.tgz \
#      https://download.docker.com/linux/static/stable/x86_64/docker-27.5.1.tgz \
#      && tar xzf d.tgz && cp docker/docker /nm/bin/ && chmod +x /nm/bin/docker'
# ⚠️ 宿主 curl 走 schannel 会 TLS 握手失败，所以下载必须放在容器里做。
# ──────────────────────────────────────────────────────────────────────
set -euo pipefail

# 🔴 Git Bash 会把 `-w /src`、`/nm` 这类参数当路径转成 C:/... ，
#    docker 收到非法工作目录直接报错。必须关掉这一步转换。
export MSYS_NO_PATHCONV=1

cd "$(dirname "$0")/.."
ROOT="$(pwd)"
NAME=waimao-local
PORT=3100
NM_VOL=hc-waimao-nm

case "${1:-}" in
  --down)
    docker rm -f "$NAME" >/dev/null 2>&1 || true
    echo "已停止 $NAME"
    exit 0
    ;;
  --logs)
    docker logs -f "$NAME"
    exit 0
    ;;
esac

# 前置检查
[ -f "$ROOT/data/db/messages.db" ] || { echo "缺少 data/db/messages.db"; exit 1; }
[ -f "$ROOT/web/dist/index.html" ] || { echo "缺少 web/dist（先构建前端）"; exit 1; }
[ -f "$ROOT/dist/index.js" ] || { echo "缺少 dist/index.js（先构建后端）"; exit 1; }

# ── Odoo 连接（2026-11-05 补）────────────────────────────────────────────
# 🔴 ERP 已全量切 Odoo（见 docs/15-ERP全量切Odoo.md），本地表不再兜底。
#    少了这几个变量，/api/erp/* 全部 502 → 页面报「加载经营总览失败」。
#
# 🔴 地址必须用 host.docker.internal，不能写 127.0.0.1：
#    容器内的 127.0.0.1 是容器自己的回环，宿主的 odoo19（8069）在里面不可达。
#    这条坑在 src/routes/odoo-sso.ts:38 的注释里也记过一次。
#
# 库选 odoo_demo 而不是 odoo：前者是验收灌数库（31 张销售单 / 86 往来 / 97 库存流水，
# 经营总览才有数字可看），后者只有目录数据、没有销售单。
# 优先取环境变量，其次取 .env.local（已 gitignore），保证口令不落进脚本。
ODOO_BASE_URL="${ODOO_BASE_URL:-http://host.docker.internal:8069}"
# 🔴 浏览器视角的 Odoo 地址 —— 与上面的容器内地址是两回事（2026-11-09 补）：
#    ODOO_BASE_URL 给引擎进程自己用（容器内必须 host.docker.internal）；
#    但「ERP 后台」按钮返回的免密票据 URL 是拼给**用户浏览器**的，
#    若不单独指定，src/routes/odoo-sso.ts:55 会回落成 ODOO_BASE_URL
#    ⇒ 签出 http://host.docker.internal:8069/auth/workhub-ticket…
#    ⇒ 用户电脑解析不了这个域名，浏览器直接 HTTP ERROR 502（实测踩过）。
#    本地宿主机已把 odoo19 的 8069 映射出来，所以用 127.0.0.1 即可。
ODOO_PUBLIC_BASE_URL="${ODOO_PUBLIC_BASE_URL:-http://127.0.0.1:8069}"
ODOO_DB="${ODOO_DB:-odoo_demo}"
ODOO_USER="${ODOO_USER:-happyclaw}"
if [ -z "${ODOO_PASSWORD:-}" ] && [ -f "$ROOT/.env.local" ]; then
  ODOO_PASSWORD="$(grep -E '^ODOO_PASSWORD=' "$ROOT/.env.local" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '\r' || true)"
fi
if [ -z "${ODOO_PASSWORD:-}" ]; then
  echo "⚠️  未找到 ODOO_PASSWORD（.env.local 或环境变量）"
  echo "    ERP / CRM 会报「加载经营总览失败」等错误，其余功能不受影响。"
  echo "    补法：echo 'ODOO_PASSWORD=...' >> .env.local 后重启。"
fi

docker rm -f "$NAME" >/dev/null 2>&1 || true

# ── DinD 挂载路径翻译（2026-11-05 补）───────────────────────────────────
# 引擎在容器里，但会话容器由**宿主** docker 起。引擎算出的挂载路径是容器内视角
# （/src/data/env/...），宿主 daemon 不认 ⇒ 自动创建空目录 ⇒ env 文件（含模型凭据）
# 进不了会话容器 ⇒ 每轮对话 authentication_failed，界面上显示"额度用尽"。
# 传宿主真实路径，让 daemon 能解析。见 src/container-runner.ts:translateMountHostPath。
HOST_SRC="$(cd "$ROOT" && pwd -W 2>/dev/null || echo "$ROOT")"
echo "  挂载路径翻译：/src -> $HOST_SRC"

# 本地演示必须用 waimao-agent:local（含 platform_api 等 40 个平台工具）。
# 官方镜像内置 runner 是旧版，没有工具，AI 只会说「没接入数据源」。
# 如确需回退：CONTAINER_IMAGE=riba2534/happyclaw-agent:latest bash scripts/local-up.sh
echo "启动 $NAME（端口 $PORT）…"
docker run -d --name "$NAME" \
  --restart unless-stopped \
  -p "127.0.0.1:${PORT}:${PORT}" \
  -e WEB_PORT="$PORT" \
  -e TZ=Asia/Shanghai \
  -e LOG_LEVEL=info \
  -e HC_TENANT_MODE=single \
  -e WEB_SESSION_SECRET=local-dev-waimao-2026-11-05-do-not-use-in-prod \
  -e TRUST_PROXY=false \
  -e ODOO_BASE_URL="$ODOO_BASE_URL" \
  -e ODOO_PUBLIC_BASE_URL="$ODOO_PUBLIC_BASE_URL" \
  -e ODOO_DB="$ODOO_DB" \
  -e ODOO_USER="$ODOO_USER" \
  -e HC_HOST_PATH_PREFIX_FROM=/src \
  -e HC_HOST_PATH_PREFIX_TO="$HOST_SRC" \
  -e CONTAINER_IMAGE="${CONTAINER_IMAGE:-waimao-agent:local}" \
  ${ODOO_PASSWORD:+-e "ODOO_PASSWORD=$ODOO_PASSWORD"} \
  --add-host host.docker.internal:host-gateway \
  -v "$NM_VOL:/nm" \
  -v "$ROOT:/src" \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -w /src \
  node:22-slim \
  sh -c 'ln -sfn /nm/node_modules /src/node_modules && export PATH=/nm/bin:$PATH && exec node dist/index.js' \
  >/dev/null

# 等端口就绪
# 🔴 探首页而不是 /api/status：后者要登录，未登录返回 401，
#    curl -f 会判失败 → 明明起来了却报"启动超时"（实测踩过）。
for i in $(seq 1 40); do
  if curl -fsS "http://127.0.0.1:${PORT}/" >/dev/null 2>&1; then
    echo "✔ 就绪：http://127.0.0.1:${PORT}"
    echo "  首次访问请用账号登录（数据库沿用线上快照，账号密码与线上一致）"
    exit 0
  fi
  sleep 1
done

echo "✗ 启动超时，日志如下："
docker logs --tail 40 "$NAME"
exit 1
