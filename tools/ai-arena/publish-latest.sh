#!/usr/bin/env bash
set -euo pipefail

# Publish an AI Arena benchmark run into public/benchmark/.
# Usage:
#   ./tools/ai-arena/publish-latest.sh [latest|<run-id>]           -> ai-arena-latest.{json,html} (전체 9종 리그)
#   ./tools/ai-arena/publish-latest.sh --finals [latest|<run-id>]  -> ai-arena-finals.{json,html} (최상위 5강 결승전)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
RESULTS_DIR="$SCRIPT_DIR/results"

MODE="latest"
if [ "${1:-}" = "--finals" ]; then
  MODE="finals"
  shift
fi

TARGET_ID="${1:-latest}"

if [ "$TARGET_ID" = "latest" ]; then
  if [ "$MODE" = "finals" ]; then
    RUN_DIR="$(find "$RESULTS_DIR" -mindepth 1 -maxdepth 1 -type d -name "finals_*" -exec test -f "{}/summary.json" \; -print | sort -r | head -n 1)"
  else
    RUN_DIR="$(find "$RESULTS_DIR" -mindepth 1 -maxdepth 1 -type d ! -name "finals_*" ! -name "_test_*" -exec test -f "{}/summary.json" \; -print | sort -r | head -n 1)"
  fi
else
  RUN_DIR="$RESULTS_DIR/$TARGET_ID"
fi

if [ -z "${RUN_DIR:-}" ] || [ ! -f "$RUN_DIR/summary.json" ]; then
  echo "[오류] summary.json이 있는 아레나 결과 폴더를 찾을 수 없습니다: $TARGET_ID (mode=$MODE)" >&2
  exit 1
fi

mkdir -p "$ROOT_DIR/public/benchmark"
OUT_PREFIX="ai-arena-latest"
if [ "$MODE" = "finals" ]; then
  OUT_PREFIX="ai-arena-finals"
fi

cp "$RUN_DIR/summary.json" "$ROOT_DIR/public/benchmark/${OUT_PREFIX}.json"
if [ -f "$RUN_DIR/dashboard.html" ]; then
  cp "$RUN_DIR/dashboard.html" "$ROOT_DIR/public/benchmark/${OUT_PREFIX}.html"
fi

echo "✓ 발행 완료 ($MODE): $(basename "$RUN_DIR") -> public/benchmark/${OUT_PREFIX}.{json,html}"
