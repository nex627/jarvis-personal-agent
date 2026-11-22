#!/usr/bin/env bash
# 修复锚点校验闸门（docs/131 方向 A）
#
# 为什么需要：卡住类 bug 前后修了 9 份文档（110/111/117/118/120/121/123/129），
# 修复散落在源码树和 dist 两处、本地和测试服两个环境。曾出现测试服容器源码树
# 缺 stripCompactionNotice / HELD_NOTICE_PATTERN、还删了 steer-abort-watchdog.ts，
# 按文档部署反而把旧逻辑写回去，同一个 bug "复发"。
#
# 本脚本在每次部署前后 grep 关键锚点，杜绝旧树覆盖。只读，不改任何文件。
#
# 用法：
#   bash scripts/check-fix-anchors.sh local          # 查本地源码树（HEAD checkout）
#   bash scripts/check-fix-anchors.sh container      # 查本地容器 sanshi-engine
#   bash scripts/check-fix-anchors.sh test           # 查测试服容器 sanshi-engine-test（走 ssh）
#
# 退出码：0 = 全部命中；1 = 有锚点缺失（禁止部署/需人工确认）；2 = 参数或环境错误

set -u
TARGET="${1:-}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

# 锚点定义：label|相对路径|grep 关键字
# 注意：110 的 stripCompactionNotice 编译后会被改名，dist 里以 compact_partial 判定
SRC_ANCHORS=(
  "110-stripCompactionNotice|src/index.ts|stripCompactionNotice"
  "110-stripCompactionNotice(reply)|src/reply-delivery.ts|stripCompactionNotice"
  "123-HELD_NOTICE_PATTERN|web/src/stores/chat.ts|HELD_NOTICE_PATTERN"
  "117-steer-abort-watchdog|container/agent-runner/src/steer-abort-watchdog.ts|__FILE__"
  "129-continuesAfterCompaction|container/agent-runner/src/index.ts|continuesAfterCompaction"
  "129-mayContinueAfterSuspectTruncation|container/agent-runner/src/index.ts|mayContinueAfterSuspectTruncation"
  "132-run_held|src/types.ts|run_held"
  "132-run_held-broadcast|src/web.ts|broadcastRunHeld"
  "132-upstream_stalled|src/group-queue.ts|upstream_stalled"
  "132-heldSince|web/src/stores/run-lifecycle.ts|heldSince"
  "132-onHeldStall|src/web-context.ts|onHeldStall"
)
DIST_ANCHORS=(
  "117-steer_abort_timeout|/app/container/agent-runner/dist/|steer_abort_timeout"
  "117-watchdog-file|/app/container/agent-runner/dist/steer-abort-watchdog.js|__FILE__"
  "129-queryRunId|/app/container/agent-runner/dist/|queryRunId"
  "129-hadCompaction|/app/container/agent-runner/dist/|hadCompaction"
  "129-continuesAfterCompaction|/app/container/agent-runner/dist/|continuesAfterCompaction"
  "129-mayContinueAfterSuspectTruncation|/app/container/agent-runner/dist/|mayContinueAfterSuspectTruncation"
  "110-compact_partial(engine)|/app/dist/|compact_partial"
  "132-run_held(engine)|/app/dist/|run_held"
  "132-upstream_stalled(engine)|/app/dist/|upstream_stalled"
  "132-heldSince(web)|/app/web/dist/assets/|heldSince"
)

fail=0
check_local_src() {
  echo "── 本地源码树（$ROOT）──"
  for item in "${SRC_ANCHORS[@]}"; do
    IFS='|' read -r label rel kw <<< "$item"
    f="$ROOT/$rel"
    if [ "$kw" = "__FILE__" ]; then
      if [ -f "$f" ]; then echo "  ✅ $label"; else echo "  ❌ $label  (文件缺失: $rel)"; fail=1; fi
    elif [ ! -f "$f" ]; then
      echo "  ❌ $label  (文件缺失: $rel)"; fail=1
    elif grep -q "$kw" "$f"; then
      echo "  ✅ $label"
    else
      echo "  ❌ $label  (关键字 '$kw' 不在 $rel)"; fail=1
    fi
  done
  echo -n "  118-等待文案: "
  if grep -rq "上下文压缩中" "$ROOT/web/dist/assets/" 2>/dev/null; then
    echo "✅ (web/dist 含文案)"
  else
    echo "⚠️  未构建或文案缺失（非致命，构建后复查）"
  fi
}

check_container() {
  local container="$1" label_name="$2"
  echo "── $label_name 运行态 dist ──"
  local out
  out=$(docker exec "$container" sh -c '
    for kw in steer_abort_timeout queryRunId hadCompaction continuesAfterCompaction mayContinueAfterSuspectTruncation; do
      n=$(grep -l "$kw" /app/container/agent-runner/dist/*.js 2>/dev/null | wc -l)
      echo "RUNNER|$kw|$n"
    done
    test -f /app/container/agent-runner/dist/steer-abort-watchdog.js && echo "FILE|watchdog|1" || echo "FILE|watchdog|0"
    for kw in compact_partial run_held upstream_stalled; do
      n=$(grep -l "$kw" /app/dist/*.js 2>/dev/null | wc -l)
      echo "ENGINE|$kw|$n"
    done
    n=$(grep -l "heldSince" /app/web/dist/assets/*.js 2>/dev/null | wc -l)
    echo "WEB|heldSince|$n"
  ' 2>/dev/null)
  if [ -z "$out" ]; then
    echo "  ❌ 无法读取容器 $container（是否运行？）"; fail=1; return
  fi
  while IFS='|' read -r scope kw n; do
    if [ "$n" -gt 0 ]; then
      echo "  ✅ $scope $kw (命中 $n 文件)"
    else
      echo "  ❌ $scope $kw 缺失"; fail=1
    fi
  done <<< "$out"
}

check_test() {
  echo "── 测试服 sanshi-engine-test（引擎跑 tsx src，前端 dist 在宿主机）──"
  local out
  out=$(ssh -o StrictHostKeyChecking=no -o ConnectTimeout=10 root@101.43.152.61 \
    "docker exec sanshi-engine-test sh -c '
      for kw in steer_abort_timeout queryRunId hadCompaction continuesAfterCompaction mayContinueAfterSuspectTruncation; do
        n=\$(grep -l \"\$kw\" /app/container/agent-runner/dist/*.js 2>/dev/null | wc -l)
        echo \"RUNNER|\$kw|\$n\"
      done
      test -f /app/container/agent-runner/dist/steer-abort-watchdog.js && echo \"FILE|watchdog|1\" || echo \"FILE|watchdog|0\"
      n=\$(grep -l \"compact_partial\" /app/dist/*.js 2>/dev/null | wc -l)
      echo \"ENGINE|compact_partial|\$n\"
      for kw in run_held upstream_stalled onHeldStall; do
        n=\$(grep -l \"\$kw\" /app/src/*.ts 2>/dev/null | wc -l)
        echo \"SRC|\$kw|\$n\"
      done
    '
    echo 'WEB|heldSince|'\$(grep -l heldSince /opt/sanshi-base-test/web/dist/assets/*.js 2>/dev/null | wc -l)
    echo 'WEB|run_held|'\$(grep -l run_held /opt/sanshi-base-test/web/dist/assets/*.js 2>/dev/null | wc -l)
    " 2>/dev/null)
  if [ -z "$out" ]; then
    echo "  ❌ 无法读取测试服容器（ssh/docker 是否可用？）"; fail=1; return
  fi
  while IFS='|' read -r scope kw n; do
    if [ "$n" -gt 0 ]; then
      echo "  ✅ $scope $kw (命中 $n 文件)"
    else
      echo "  ❌ $scope $kw 缺失"; fail=1
    fi
  done <<< "$out"
}

case "$TARGET" in
  local)     check_local_src ;;
  container) check_container sanshi-engine "本地容器 sanshi-engine" ;;
  test)      check_test ;;
  *)
    echo "用法: bash $0 {local|container|test}"; exit 2 ;;
esac

echo "──────────────────────────────────────────────────"
if [ "$fail" -eq 0 ]; then
  echo "✅ 全部锚点命中"
  exit 0
else
  echo "🔴 有锚点缺失 —— 禁止部署，先以本地 HEAD 为源补齐（见 docs/131 §三）"
  exit 1
fi
