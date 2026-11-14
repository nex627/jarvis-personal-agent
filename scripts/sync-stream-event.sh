#!/usr/bin/env bash
# Copy canonical shared types to all sub-projects.
# Called by `make build` and `make sync-types`.
# Only copies when content differs, to avoid unnecessary timestamp changes
# that would trigger redundant incremental builds.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

# Copy file only if content differs
sync_file() {
  local src="$1" target="$2"
  if [ ! -f "$target" ] || ! cmp -s "$src" "$target"; then
    cp "$src" "$target"
  fi
}

# --- StreamEvent types (3 targets) ---
SRC_SE="$ROOT/shared/stream-event.ts"
for target in \
  "$ROOT/container/agent-runner/src/stream-event.types.ts" \
  "$ROOT/src/stream-event.types.ts" \
  "$ROOT/web/src/stream-event.types.ts" \
; do
  sync_file "$SRC_SE" "$target"
done

# --- Image detector (2 targets: backend + agent-runner; not needed by web) ---
SRC_ID="$ROOT/shared/image-detector.ts"
for target in \
  "$ROOT/src/image-detector.ts" \
  "$ROOT/container/agent-runner/src/image-detector.ts" \
; do
  sync_file "$SRC_ID" "$target"
done

# --- Channel prefixes (2 targets: backend + agent-runner; not needed by web) ---
SRC_CP="$ROOT/shared/channel-prefixes.ts"
for target in \
  "$ROOT/src/channel-prefixes.ts" \
  "$ROOT/container/agent-runner/src/channel-prefixes.ts" \
; do
  sync_file "$SRC_CP" "$target"
done

# --- Edge doc-fragments rules (2 targets: backend src + desktop-client) ---
# 【T02b】单源 shared/doc-fragments.ts：客户端 pipeline 与服务端 doc-pipeline
# 共用的裁剪/打分/预算/词表规则。改动只改 shared 源，跑 make sync-types 同步。
SRC_DF="$ROOT/../desktop-client"
SRC_DF_FILE="$ROOT/shared/doc-fragments.ts"
for target in \
  "$ROOT/src/services/edge/doc-fragments.rules.ts" \
  "$ROOT/../desktop-client/src/edge/pipeline/fragments-core.ts" \
; do
  sync_file "$SRC_DF_FILE" "$target"
done
