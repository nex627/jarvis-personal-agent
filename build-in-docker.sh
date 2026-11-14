#!/bin/sh
# 在容器内构建 waimao：源码走 stdin 传入（走容器 ext4，绕开 Windows 小文件瓶颈），
# 只把编译产物输出到挂载的 /out。
#
# 为什么不用 slim 直接跑：node-pty 无 linux-x64 prebuild，必须现场 node-gyp 编译，
# 需要 python3 + make + g++。
#
# 用法: sh build-in-docker.sh backend|web|agent
set -e

MODE="${1:-backend}"
IMAGE="node:22-slim"
SRC="/d/dev/waimao"
OUT="$SRC/_build"

mkdir -p "$OUT"

APT='apt-get update -qq && apt-get install -y -qq --no-install-recommends python3 make g++ ca-certificates > /dev/null 2>&1'

case "$MODE" in
  backend)
    cd "$SRC"
    tar czf - src shared package.json package-lock.json tsconfig.json 2>/dev/null | \
    docker run --rm -i -v "D:/dev/waimao/_build:/out" "$IMAGE" sh -c "
      set -e
      # 🔴 2026-11-04：不再装 python3/make/g++，npm ci 也跳过 install 脚本。
      #    原因：tsc 只做类型检查与转译，**不需要** node-pty 等原生模块的实际二进制。
      #    而 apt-get 每次构建都要重跑，网络一慢就卡十几分钟（实测卡过 14 分钟无输出）。
      #    需要跑测试时才装 —— 那时另用一条命令。
      mkdir -p /app && cd /app
      tar xzf -
      echo '--- npm ci (ignore-scripts) ---'
      npm ci --no-audit --no-fund --ignore-scripts 2>&1 | tail -4
      echo '--- tsc ---'
      ./node_modules/.bin/tsc 2>&1 | head -40
      test -f dist/index.js && echo 'BUILD_OK dist/index.js' || (echo 'BUILD_FAIL'; exit 1)
      rm -rf /out/dist && cp -r dist /out/dist
      echo \"COPIED \$(find /out/dist -name '*.js' | wc -l) js files\"
    "
    ;;

  web)
    cd "$SRC/web"
    tar czf - src public package.json package-lock.json tsconfig.json vite.config.ts index.html components.json 2>/dev/null | \
    docker run --rm -i -v "D:/dev/waimao/_build:/out" "$IMAGE" sh -c "
      set -e
      mkdir -p /app && cd /app
      tar xzf -
      echo '--- npm ci (web) ---'
      npm ci --no-audit --no-fund 2>&1 | tail -4
      # npm 对 optionalDependencies（@tailwindcss/oxide 原生绑定）有已知 bug，
      # 偶尔装不全 => \"Cannot find native binding\"（npm/cli#4828）。
      # 校验一次，缺失则清 node_modules 重装。
      if ! node -e \"require('@tailwindcss/oxide')\" 2>/dev/null; then
        echo '--- 原生绑定缺失，重装 ---'
        rm -rf node_modules package-lock.json
        npm install --no-audit --no-fund 2>&1 | tail -4
      fi
      echo '--- vite build ---'
      npx vite build 2>&1 | tail -25
      test -f dist/index.html && echo 'BUILD_OK web/dist' || (echo 'BUILD_FAIL'; exit 1)
      rm -rf /out/web-dist && cp -r dist /out/web-dist
      echo \"COPIED \$(find /out/web-dist -type f | wc -l) files\"
    "
    ;;

  agent)
    cd "$SRC/container/agent-runner"
    tar czf - . 2>/dev/null | \
    docker run --rm -i -v "D:/dev/waimao/_build:/out" "$IMAGE" sh -c "
      set -e
      $APT
      mkdir -p /app && cd /app
      tar xzf -
      npm ci --no-audit --no-fund 2>&1 | tail -4
      ./node_modules/.bin/tsc 2>&1 | head -30
      rm -rf /out/agent-dist && cp -r dist /out/agent-dist 2>/dev/null || true
      echo 'AGENT_DONE'
    "
    ;;

  *)
    echo "usage: $0 backend|web|agent"; exit 1
    ;;
esac
