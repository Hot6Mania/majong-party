# 작연(雀宴) 고급 이상 7종 MCR AI 로컬 벤치마크 아레나

작연의 고급 이상 딥러닝 AI 7종(`KDens3`, `KDens-S0`, `Aug-BC`, `FieldClone`, `Arthals20`, `Mars-BC`, `Mars-PPO`)을 **복식 마작(Duplicate Mahjong)** 방식으로 로컬에서 대국시켜 종합 우열·1:3 상성·직격(론) 매트릭스·실전 기풍을 측정합니다.

## 즉시 실행 (Deep · 1:3 양방향 · 총 9,240국)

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

# 빠른 맛보기 (1,540국, 약 3~4분) / 표준 (4,620국, 약 9~11분)
./tools/ai-arena/run-deep.sh --preset quick
./tools/ai-arena/run-deep.sh --preset standard

# 워커 수 수동 지정 (Ryzen 7 7700X 권장: 8~10)
./tools/ai-arena/run-deep.sh --workers 8

# Stage 2를 2:2 대각 복식으로 실행하고 싶을 때
./tools/ai-arena/run-deep.sh --h2h 2v2

# 기존 boards.jsonl로 리포트(report.md / dashboard.html)만 다시 생성
./tools/ai-arena/run-deep.sh --report-only latest
```

## 결과물 위치

`tools/ai-arena/results/<run-id>/` 폴더에 자동 저장됩니다:
- `dashboard.html` — 브라우저로 바로 여는 인터랙티브 리포트 (Elo 신뢰구간 바, 7×7 1:3 상성 히트맵, 7×7 직격 히트맵, 기풍 비교표)
- `report.md` — 마크다운 종합 서열표 & 통계 요약
- `summary.json` — 전체 통계 원본 JSON
- `boards.jsonl` — 패산 단위 체크포인트 로그
- `highlights/*.json` — 24점+ 고타점 화료국·주요 업셋국 (작연 패보 복기 호환 포맷)
