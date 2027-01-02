# 작연(雀宴) 고급 이상 9종 MCR AI 로컬 벤치마크 아레나

작연의 고급 이상 정예 딥러닝 AI 9종(`HZL-RLV6`, `KD10`, `RL-League`, `KDens-Fold`, `Aug-BC`, `KDens-S0`, `KDens3`, `Zashiki`, `Mars-BC`)을 **복식 마작(Duplicate Mahjong)** 방식으로 로컬에서 대국시켜 종합 우열·1:3 상성·직격(론) 매트릭스·실전 기풍을 측정합니다. (연습용 입문 신경망 `FieldClone`은 제외)

## 즉시 실행 (Deep · 1:3 양방향 · 총 10,656국)

- **WSL / Linux**:
  ```bash
  ./tools/ai-arena/run-deep.sh
  ```
- **Windows CMD**:
  ```bat
  tools\ai-arena\run-deep.cmd
  ```

> 첫 실행 시 각 OS에 맞는 `onnxruntime-node` 바이너리를 `.deps-linux/`(WSL) 또는 `.deps-win32/`(CMD)에 자동 설치합니다. WSL과 CMD를 번갈아 실행해도 바이너리가 충돌하지 않습니다.

## 자주 쓰는 옵션

```bash
# 중단(Ctrl+C) 후 마지막 실행 이어달리기 (완료 패산 100% 보존)
./tools/ai-arena/run-deep.sh --resume latest

# 빠른 검증 (1,080국, 약 3분) / 표준 (4,320국, 약 12~13분) / 정밀 Deep (10,656국, 약 29~32분)
./tools/ai-arena/run-deep.sh --preset quick
./tools/ai-arena/run-deep.sh --preset standard
./tools/ai-arena/run-deep.sh --preset deep

# 워커 수 수동 지정 (Ryzen 7 7700X 권장: 8~10)
./tools/ai-arena/run-deep.sh --workers 10

# Stage 2를 2:2 대각 복식으로 실행하고 싶을 때
./tools/ai-arena/run-deep.sh --h2h 2v2

# 기존 boards.jsonl로 리포트(report.md / dashboard.html)만 다시 생성
./tools/ai-arena/run-deep.sh --report-only latest
```

## 결과물 위치

`tools/ai-arena/results/<run-id>/` 폴더에 자동 저장됩니다:
- `dashboard.html` — 브라우저로 바로 여는 인터랙티브 리포트 (Elo 신뢰구간 바, 9×9 1:3 상성 히트맵, 9×9 직격 히트맵, 기풍 비교표)
- `report.md` — 마크다운 종합 서열표 & 통계 요약
- `summary.json` — 전체 통계 원본 JSON
- `boards.jsonl` — 패산 단위 체크포인트 로그
- `highlights/*.json` — 24점+ 고타점 화료국·주요 업셋국 (작연 패보 복기 호환 포맷)

## 최상위 5강 10만국 초정밀 결승전 (GPU 가속 + 무중단 이어달리기)

```bash
# 시작 및 이어달리기 (Ctrl+C · 재부팅 · 정전 후 같은 명령어만 다시 치면 자동 이어달리기!)
./tools/ai-arena/run-finals-100k.sh

# CPU 전용 모드로 돌리고 싶을 때
./tools/ai-arena/run-finals-100k.sh --cpu --workers 10

# 여러 회차 결과(예: 1차 6,880국 + 10만국) 무손실 병합
node --experimental-transform-types tools/ai-arena/src/mergeRuns.ts \
  --out finals_top5_merged finals_top5_20270102 finals_top5_100k

# 웹 /arena 페이지 발행 (전체 9종 리그 / 최상위 5강 결승전)
./tools/ai-arena/publish-latest.sh latest
./tools/ai-arena/publish-latest.sh --finals finals_top5_merged
```
