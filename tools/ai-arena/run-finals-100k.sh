#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# 작연(雀宴) 최상위 5강 10만국 초정밀 결승전 — 원클릭 실행 & 무중단 이어달리기
# ==============================================================================
# 특징:
#   1. Ctrl+C · 터미널 종료 · 재부팅 · 정전 등 어떤 사고로 꺼져도
#      이 스크립트를 다시 실행하기만 하면 완료된 패산 다음부터 자동 이어달리기합니다.
#   2. 매 패산 완료 시 boards.jsonl에 즉시 기록 + 10패산마다 fsync + 500패산마다
#      중간 리포트(summary.json / report.md / dashboard.html)를 자동 저장합니다.
#   3. NVIDIA GPU(RTX 4070 SUPER 등)가 있으면 onnxruntime-gpu 동적 배칭 서버로
#      자동 가속하며(--gpu), --cpu 옵션으로 CPU 모드 실행도 가능합니다.
#
# 사용법:
#   ./tools/ai-arena/run-finals-100k.sh              # GPU 자동 가속 시작/이어달리기 (100,160국)
#   ./tools/ai-arena/run-finals-100k.sh --cpu        # CPU 전용 모드 (10워커)
#   ./tools/ai-arena/run-finals-100k.sh --workers 8  # 워커 수 조정
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
DEPS_DIR="$SCRIPT_DIR/.deps-linux"
GPU_VENV="$SCRIPT_DIR/.venv-gpu"
RUN_ID="finals_top5_100k"
RUN_DIR="$SCRIPT_DIR/results/$RUN_ID"
MODELS="kdens3-master,kd10-s8,hzl-rlv6-m250,kdens3-fold,arthals-resnet20"
# 5 combos × 3,200 boards = 16,000 FFA boards (64,000 rounds = 4,000 virtual 16-round matches)
# 20 dirs  ×   452 boards =  9,040 1v3 boards (36,160 rounds = 2,260 virtual 16-round matches)
# Total = 25,040 boards = 100,160 rounds (100% independent seed 20270301)
FFA_BOARDS=3200
H2H_BOARDS=452
SEED=20270301

USE_GPU="auto"
WORKERS=""
CONCURRENCY=4
EXTRA_ARGS=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --cpu) USE_GPU="no"; shift ;;
    --gpu) USE_GPU="yes"; shift ;;
    --workers|-w) WORKERS="$2"; shift 2 ;;
    --concurrency) CONCURRENCY="$2"; shift 2 ;;
    --run-id) RUN_ID="$2"; RUN_DIR="$SCRIPT_DIR/results/$RUN_ID"; shift 2 ;;
    *) EXTRA_ARGS+=("$1"); shift ;;
  esac
done

if ! command -v node >/dev/null 2>&1; then
  echo "[오류] node 22.6+가 필요합니다." >&2
  exit 1
fi

if [ ! -d "$DEPS_DIR/node_modules/onnxruntime-node" ]; then
  echo "[초기 설정] WSL/Linux 전용 onnxruntime-node 설치 중…"
  mkdir -p "$DEPS_DIR"
  [ -f "$DEPS_DIR/package.json" ] || printf '{"name":"jakyeon-arena-deps-linux","private":true}\n' > "$DEPS_DIR/package.json"
  npm --prefix "$DEPS_DIR" install --no-audit --no-fund onnxruntime-node
fi

export NODE_PATH="$DEPS_DIR/node_modules${NODE_PATH:+:$NODE_PATH}"
export NODE_NO_WARNINGS=1

# Auto-detect NVIDIA GPU
if [ "$USE_GPU" = "auto" ]; then
  if command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi -L >/dev/null 2>&1; then
    USE_GPU="yes"
  else
    USE_GPU="no"
  fi
fi

GPU_PID=""
SOCK_PATH="/tmp/jakyeon-arena-gpu-$$.sock"

cleanup() {
  if [ -n "$GPU_PID" ] && kill -0 "$GPU_PID" 2>/dev/null; then
    kill "$GPU_PID" 2>/dev/null || true
    wait "$GPU_PID" 2>/dev/null || true
  fi
  rm -f "$SOCK_PATH"
}
trap cleanup EXIT INT TERM

GPU_FLAGS=()
if [ "$USE_GPU" = "yes" ]; then
  echo "[GPU 모드] NVIDIA GPU 감지됨 — 동적 배치 추론 서버 준비 중…"
  # Pin CUDA 12.x compatible onnxruntime-gpu (matches PyTorch cu126 / cuDNN 9.x libs)
  ORT_GPU_SPEC="onnxruntime-gpu==1.22.0"
  if [ ! -x "$GPU_VENV/bin/python" ]; then
    echo "[초기 설정] GPU 전용 가상환경($GPU_VENV) 생성 및 $ORT_GPU_SPEC 설치 중 (최초 1회)…"
    python3 -m venv "$GPU_VENV"
    "$GPU_VENV/bin/pip" install --upgrade pip >/dev/null
    "$GPU_VENV/bin/pip" install --no-cache-dir "$ORT_GPU_SPEC" "onnx<1.20" "numpy<2.3"
  elif ! "$GPU_VENV/bin/python" -c "import onnxruntime as ort; assert ort.__version__.startswith('1.22') and 'CUDAExecutionProvider' in ort.get_available_providers()" 2>/dev/null; then
    echo "[업데이트] CUDA 12 호환 $ORT_GPU_SPEC로 교체 중 (기존 CUDA 13 불일치 해소)…"
    "$GPU_VENV/bin/pip" uninstall -y onnxruntime onnxruntime-gpu >/dev/null 2>&1 || true
    "$GPU_VENV/bin/pip" install --no-cache-dir "$ORT_GPU_SPEC" "onnx<1.20" "numpy<2.3"
  fi

  # Collect CUDA/cuDNN shared library paths from both venv and system/user torch site-packages
  EXTRA_LD="$(python3 - <<'PY' "$GPU_VENV"
import pathlib, sys
venv = pathlib.Path(sys.argv[1])
roots = [
    pathlib.Path.home() / ".local/lib",
    venv / "lib",
]
try:
    import torch
    roots.append(pathlib.Path(torch.__file__).resolve().parent.parent)
except Exception:
    pass
dirs = []
for r in roots:
    if r.exists():
        for p in r.rglob("nvidia/*/lib"):
            if p.is_dir():
                s = str(p)
                if s not in dirs:
                    dirs.append(s)
print(":".join(dirs))
PY
)"
  if [ -n "$EXTRA_LD" ]; then
    export LD_LIBRARY_PATH="${EXTRA_LD}${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
  fi

  GPU_LOG="$SCRIPT_DIR/results/.gpu-server.log"
  mkdir -p "$SCRIPT_DIR/results"
  rm -f "$SOCK_PATH"
  "$GPU_VENV/bin/python" "$SCRIPT_DIR/src/gpuBatchServer.py" \
    --socket "$SOCK_PATH" \
    --models-dir "$ROOT_DIR/public/models" \
    --model-indices "3,4,5,8" \
    --max-batch 48 \
    --min-batch 16 \
    --max-wait-ms 1.5 \
    > "$GPU_LOG" 2>&1 &
  GPU_PID=$!

  echo "  • GPU 배치 서버 부팅 대기 중 (로그: $GPU_LOG)…"
  READY=0
  for _ in $(seq 1 90); do
    if ! kill -0 "$GPU_PID" 2>/dev/null; then
      echo "[오류] GPU 배치 서버가 비정상 종료했습니다. 로그 확인:" >&2
      cat "$GPU_LOG" >&2
      exit 1
    fi
    if [ -S "$SOCK_PATH" ] && grep -q "READY socket=" "$GPU_LOG" 2>/dev/null; then
      READY=1
      break
    fi
    sleep 0.5
  done
  if [ "$READY" -ne 1 ]; then
    echo "[오류] GPU 배치 서버 준비 시간 초과. 로그:" >&2
    cat "$GPU_LOG" >&2
    exit 1
  fi
  grep "Loaded " "$GPU_LOG" || true
  WORKERS="${WORKERS:-8}"
  GPU_FLAGS=(--gpu-socket "$SOCK_PATH" --concurrency "$CONCURRENCY")
else
  WORKERS="${WORKERS:-10}"
fi

# Auto-resume whenever boards.jsonl already exists (survives Ctrl+C, reboot, power loss)
# Note: Do NOT use `exec` here so the EXIT trap always shuts down gpuBatchServer.py cleanly!
if [ -f "$RUN_DIR/boards.jsonl" ] && [ -s "$RUN_DIR/boards.jsonl" ]; then
  echo "🔄 기존 진행 기록($RUN_ID) 감지 — 완료된 패산 다음부터 자동 이어달리기합니다!"
  node --experimental-transform-types "$SCRIPT_DIR/src/runArena.ts" \
    --resume "$RUN_ID" \
    --workers "$WORKERS" \
    --checkpoint-every 500 \
    "${GPU_FLAGS[@]}" \
    "${EXTRA_ARGS[@]}"
else
  echo "🚀 최상위 5강 10만국(100,160국) 초정밀 결승전을 새로 시작합니다! (언제든 Ctrl+C로 중단 후 재실행 가능)"
  node --experimental-transform-types "$SCRIPT_DIR/src/runArena.ts" \
    --run-id "$RUN_ID" \
    --preset deep \
    --h2h 1v3 \
    --models "$MODELS" \
    --ffa-boards "$FFA_BOARDS" \
    --h2h-boards "$H2H_BOARDS" \
    --seed "$SEED" \
    --workers "$WORKERS" \
    --checkpoint-every 500 \
    "${GPU_FLAGS[@]}" \
    "${EXTRA_ARGS[@]}"
fi
