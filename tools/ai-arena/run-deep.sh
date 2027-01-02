#!/usr/bin/env bash
set -euo pipefail

# 작연(雀宴) 고급 이상 9종 MCR AI 로컬 아레나 — WSL / Linux 즉시 실행 런처
# 기본 실행: Deep (총 10,656국) · Stage 2 1:3 양방향 복식 · 물리 코어 병렬
#
# 예시:
#   ./tools/ai-arena/run-deep.sh                       # Deep 1:3 본 실행 (10,656국 · 약 30분)
#   ./tools/ai-arena/run-deep.sh --preset standard     # Standard 1:3 실행 (4,320국 · 약 12분)
#   ./tools/ai-arena/run-deep.sh --preset quick        # 빠른 검증 (1,080국 · 약 3분)
#   ./tools/ai-arena/run-deep.sh --resume latest       # 중단 후 이어달리기
#   ./tools/ai-arena/run-deep.sh --workers 10          # 워커 수 조정

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPS_DIR="$SCRIPT_DIR/.deps-linux"

if ! command -v node >/dev/null 2>&1; then
  echo "[오류] node가 설치되어 있지 않습니다. Node.js 22.6+ (권장 24.x)를 설치해 주세요." >&2
  exit 1
fi

NODE_VER="$(node -p "process.versions.node")"
NODE_MAJOR="${NODE_VER%%.*}"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "[오류] Node.js 22.6 이상이 필요합니다 (현재: v$NODE_VER)." >&2
  exit 1
fi

if [ ! -d "$DEPS_DIR/node_modules/onnxruntime-node" ]; then
  echo "[초기 설정] WSL/Linux 전용 onnxruntime-node 설치 중 ($DEPS_DIR)…"
  mkdir -p "$DEPS_DIR"
  if [ ! -f "$DEPS_DIR/package.json" ]; then
    printf '{"name":"jakyeon-arena-deps-linux","private":true}\n' > "$DEPS_DIR/package.json"
  fi
  npm --prefix "$DEPS_DIR" install --no-audit --no-fund onnxruntime-node
fi

export NODE_PATH="$DEPS_DIR/node_modules${NODE_PATH:+:$NODE_PATH}"
export NODE_NO_WARNINGS=1

exec node --experimental-transform-types "$SCRIPT_DIR/src/runArena.ts" \
  --preset deep \
  --h2h 1v3 \
  "$@"
