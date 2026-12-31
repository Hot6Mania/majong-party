# 작연 (雀宴 · Mahjong Party)

국표마작(MCR · 중국공식마작) 로컬 AI 대국, 실시간 어시스트, 패보 복기, 국면 연구 도구입니다.
대국 진행과 딥러닝 AI 추론, 패보 저장을 모두 사용자 기기 안에서 처리합니다.

- 웹 앱: https://mahjong-party.cnabe.stream
- 데스크톱(Windows) · Android 설치 파일: https://github.com/Hot6Mania/majong-party/releases/latest
- 저장소: https://github.com/Hot6Mania/majong-party
- 라이선스: **All Rights Reserved · 열람 전용 소스 공개 (비오픈소스)** — 자세한 내용은 [LICENSE](./LICENSE) 참고

---

## 지원 플랫폼

| 플랫폼 | 실행 환경 | AI 추론 백엔드 | 업데이트 |
|---|---|---|---|
| **Web / PWA** | PC·모바일 브라우저 | Web Worker + ONNX Runtime Web (WASM SIMD), OPFS/IndexedDB 캐싱 | Cloudflare Pages 배포 즉시 반영 |
| **Windows** | Tauri v2 네이티브 앱 (`desktop/`) | Rust `ort` + DirectML GPU / 멀티스레드 CPU, 로컬 디스크 캐싱 | GitHub Releases 앱 내 자동 업데이트 |
| **Android** | Kotlin + WebView (`android/`) | `onnxruntime-android` 네이티브 추론 | 웹 번들 OTA 자동 업데이트 + APK 업데이트(`direct`) |

웹 배포 환경에서는 모델 가중치(`*.fp16.onnx`)를 정적 번들에 포함하지 않고, 필요할 때 Cloudflare Pages Function(`/api/model-proxy`)을 거쳐 GitHub Releases(`models-v1`)에서 받아 로컬에 캐싱합니다.

---

## 현재 구현된 기능

### 1. 국표마작(MCR) 공식 규칙 엔진
- 144매(화패 8종: 春·夏·秋·冬·梅·蘭·菊·竹 포함) 공식 규칙 및 개국 보화(Flower Phase) 진행
- 81종 공식 역 자동 채점 (배타 원칙·불중복 원칙·최대 점수 분해·8점 최소 화료 규칙)
- 일국전 / 동풍전 / 반장전 / 일장전(16국 공식 좌석 회전) 지원
- 진행 중 대국 체크포인트 자동 저장 (새로고침, 로비 이동, 대국 중 패보 확인 후 복귀 가능)

### 2. 온디바이스 로컬 AI
FP16 패킹 ONNX 파일 9종을 기기에서 직접 추론합니다. 입문 연습용 규칙 기반 봇 3종은 대국 상대로만 사용하며, 실시간 코칭과 패보 복기에는 딥러닝 모델만 허용합니다.

| 모델 | 분류 | 용량 | 설명 |
|---|---|---|---|
| **KDens3 앙상블** | 최상급 | 79.5 MB | IJCAI-2026 대회 2위 3모델 소프트맥스 앙상블 (`128×40 Fused ResNet × 3`) |
| **KDens-S0** | 고급 | 26.5 MB | `KDens3` 단일 모델 경량화 버전 (기본 추천 상대) |
| **Aug-BC 40B** | 고급 | 28.7 MB | 증강 기보 행동복제 기준선 (`40B ResNet`) |
| **FieldClone** | 고급 | 28.7 MB | 위험패 회피·방총 억제 특화 수비형 (`40B ResNet`) |
| **Arthals ResNet20** | 고급 | 30.0 MB | `60×4×9` 특징맵 + 117차원 샹텐 벡터 입력 (`20B ResNet`) |
| **Mars Transformer PPO** | 고급 | 10.6 MB | Token Transformer V2 PPO, 7-헤드 멀티출력(정책·EV·화료율·방총률·8점 달성률·타점 5구간·상대패 추론). 코치·복기 기본 추천 |
| **Mars Transformer BC** | 고급 | 9.8 MB | Token Transformer V2 행동복제 모델 |
| **DealIn-PC-V2** | 보조 엔진 | — | 후보 타패별 8점 론 방총률 예측기 (`39×4×9 Fused ResNet`) |
| **연회 초심자 / 전술 / 고득점 봇** | 초급~중급 | 0 MB | 다운로드 없이 바로 둘 수 있는 내장 휴리스틱 봇 (연습 대국 전용) |

- 모델 보관함(`/models`)에서 개별·일괄 다운로드 및 사용자 커스텀 ONNX 파일 직접 등록 지원
- 개발자용 로컬 브리지(`tools/botzone-bridge/server.py`, `localhost:8765`)로 외부 Python/PyTorch Botzone 에이전트 연결 가능

### 3. 2D/3D 탁자 · 실시간 어시스트 · 오디오
- 3D 원근 캔버스 탁자와 2D 풍차형 탁자 실시간 전환
- 탁자 매트 색상·커스텀 이미지(로컬 보관함), 탁자 바깥 배경, 패 배면 색상 커스터마이징
- 실시간 AI 코치 (`OFF` / `버린 직후` / `항상 보기`), 후보별 방총률 막대, 목표 8점+ 역 로드맵, 후로 8점 안전 경고, 텐파이 대기패(쯔모/론 점수·남은 매수), 바닥 동일패 강조
- 수동 리패(자동 정렬 OFF 드래그), PC 1클릭 / 모바일 2탭 입력 설정, 우클릭·더블탭 쯔모기리/패스, AI 진행 속도 5단계
- 멀티채널 사운드 믹서 및 4인 캐릭터 발성(즌다몬·츠무기·메탄·히마리), 화료 시 역 이름 순차 읽기

### 4. 패보 복기 · 국면 스튜디오 · 뭐버릴까(何切る)
- 대국 기록(`/history`) 및 패보 뷰어(`/paipu`): 국·순·수 단위 재생, 12열 패산(벽패) 오버레이, 전 좌석 손패·안깡 공개, Botzone JSONL 내보내기
- 온디바이스 AI 복기: 전체 대국 자동 분석, 국면 EV 추이 그래프, 악수 자동 추출, 후보 수별 EV·방총률·8점 달성률 비교
- 국면 스튜디오(`/studio`): 특정 국면을 자유롭게 편집(What-If)해 텐파이 8점 분석, 목표 역 로드맵, 다중 AI 모델 동시 비교
- 뭐버릴까(何切る) PNG 생성: 문제(정답 숨김) / 정답 / 다중 모델 비교 모드, 닉네임 가리기, 클립보드 복사 및 저장
- 역 도감(`/yaku`): 국표마작 81종 역 검색 및 조건·점수 확인

---

## 앞으로 계획

현재는 싱글 플레이(로컬 AI 대국·복기·연구) 중심으로 동작하며, 아래 기능을 순차적으로 추가할 예정입니다.

1. **온라인 넷플레이 대전**
   - UI와 게임 엔진 사이의 세션 계층(`McrGameSession` / `LocalMcrSession` / `RemoteWsMcrSession`)은 이미 분리해 둔 상태입니다.
   - WebSocket 기반 실시간 방 생성·초대 친선전, 빈 좌석 AI 채우기(사람 + AI 혼합 탁자), 랜덤 매칭(단판·반장·일장전), 전적·레이팅 연동을 제공할 예정입니다.
2. **패보·연구 기능 확장**
   - 외부 패보(Botzone JSONL 등) 불러오기 및 국면 공유 링크 지원
   - 패보 복기 내 다중 모델 동시 비교 및 통계 리포트 보강
3. **플랫폼 및 추론 최적화**
   - macOS 데스크톱 빌드(CoreML 가속) 패키징
   - 브라우저 WebGPU 추론 안정화 및 경량 양자화 모델 지원

---

## 프로젝트 구조

```text
src/
  mcr/        # 국표마작 규칙 엔진, 81역 채점, 수패 분해, 텐파이·역 로드맵 계산
  ai/         # 특징 인코더(caiest38, arthals60, marsTokenV2), Web Worker / Native ONNX 백엔드, 휴리스틱 봇
  session/    # McrGameSession 인터페이스, LocalMcrSession, RemoteWsMcrSession(넷플레이 스캐폴드)
  render/     # 3D 원근 캔버스 탁자, 2D 풍차형 탁자, 멀티채널 오디오/음성 매니저
  replay/     # 패보 재생기 및 온디바이스 AI 복기 엔진
  storage/    # 모델 카탈로그, OPFS/IndexedDB 캐시, 대국 기록·진행 체크포인트, 탁자 외형 설정
  native/     # Windows Tauri / Android WebView 브리지 및 업데이트 연동
  ui/         # 로비, 대국 탁자, 패보 뷰어, 모델 보관함, 국면 스튜디오, 뭐버릴까, 역 도감, SPA 라우터
desktop/      # Tauri v2 (Rust) Windows/macOS 데스크톱 앱
android/      # Kotlin + WebView Android 앱 (onnxruntime-android, OTA/셀프 업데이터)
functions/    # Cloudflare Pages Functions (모델 프록시, 피드백, SPA 라우팅 미들웨어)
scripts/      # 오픈소스 체크포인트 -> FP16 ONNX 변환 및 검증 스크립트
tools/        # 선택적 로컬 Python Botzone HTTP 브리지
```

---

## 로컬 개발 및 빌드

```bash
npm install
npm run dev
```

테스트 및 프로덕션 빌드:

```bash
npm test
npm run build
```

오픈소스 체크포인트에서 전체 9종 FP16 ONNX 모델을 직접 변환·검증하려면:

```bash
python3 scripts/prepare_mcr_models.py --targets all --verify
```

외부 Python Botzone 에이전트를 로컬에서 연결하려면:

```bash
python3 tools/botzone-bridge/server.py --port 8765
```

---

## 크레딧 및 참고 프로젝트

작연은 아래 오픈소스 프로젝트와 에셋, 모델 체크포인트를 참고·활용해 제작했습니다.

### UI/UX 및 2D/3D 테이블 설계
- **[paipu-review](https://github.com/Hot6Mania/paipu-review)**
  - 2D 풍차형 / 3D 원근 캔버스 탁자 렌더링 구조, 12열 패산(벽패) 오버레이, 패보 뷰어, 국면 스튜디오, 뭐버릴까(何切る) PNG 생성기, 멀티채널 오디오 믹서, SPA 라우팅, Android/Desktop 네이티브 브리지 및 OTA 업데이트 설계를 참고했습니다.

### 국표마작 규칙 · 음성 · 그래픽 에셋 · 에이전트
- **[MCR-Masters-Game](https://github.com/MCRMasters/MCR-Masters-Game)**
  - 144매 국표마작 진행 상태머신(개국 보화 포함), 16국 공식 좌석 회전표, 81종 역 채점·수패 분해·텐파이 보조 로직, WebSocket 프로토콜 이벤트 구조를 참고했습니다.
- **[MCR-Masters-Unity](https://github.com/MCRMasters/MCR-Masters-Unity)**
  - 마작패 그래픽 구성, 효과음, 4인 캐릭터 발성 및 81역 호명 음성 에셋을 참고했습니다.
  - 캐릭터 음성 원출처: [VOICEVOX](https://voicevox.hiroshiba.jp/) (ずんだもん · 春日部つむぎ · 四国めたん · 冥鳴ひまり)
- **MCR-Masters-Agents** (`MCR Masters` 프로젝트)
  - Arthals `SelfVecModel` (`60×4×9` 특징맵 + 117차원 샹텐 벡터 입력 `ResNet20`) 특징 인코더 및 체크포인트를 참고했습니다.

### 오픈소스 국표마작 AI 체크포인트
- **[Dannibal/ijcai-mahjong-ckpts-2026](https://huggingface.co/Dannibal/ijcai-mahjong-ckpts-2026)** ([SuuTTT/IJCAI-mahjong](https://github.com/SuuTTT/IJCAI-mahjong), **MIT License**)
  - `KDens3` 앙상블(`kdens_s0~s2`), `Aug-BC 40B`(`aug_s0`), `FieldClone`, 8점 론 방총률 예측기 `DealIn-PC-V2` 체크포인트와 `38×4×9` 특징 인코더를 ONNX 변환·포팅해 사용합니다.
- **[Mars-Dingdang/Botzone-Chinese-Standard-Mahjong](https://github.com/Mars-Dingdang/Botzone-Chinese-Standard-Mahjong)**
  - `TokenTransformer V2` (BC / PPO 7-헤드 멀티출력) 체크포인트와 공개 이벤트 시퀀스 토큰 인코더를 ONNX 변환·포팅해 사용합니다.

---

## 라이선스 및 저작권 (All Rights Reserved)

**Copyright (c) 2026-2027 CheeseNabe (Hot6Mania). All Rights Reserved.**

본 저장소는 **오픈소스 라이선스(MIT·Apache·GPL 등)가 아닌 열람 전용 소스 공개(Proprietary Source-Available)** 프로젝트입니다.

- **허용되는 범위**: 공식 서비스(`https://mahjong-party.cnabe.stream`) 및 공식 배포 앱을 통한 비상업적 개인 게임 플레이, 저장소 코드의 개인적 열람, 버그 제보·기여(PR)
- **엄격히 금지되는 행위 (사전 서면 허가 없이 불가)**:
  - 소스 코드·빌드 결과물·서버의 무단 복제, 재배포, 미러링, 자체 호스팅·재서비스 운영
  - 수정본·2차 저작물 제작 및 배포, 리브랜딩
  - 상업적 이용, 광고·유료 서비스 연동
  - 독자 UI/UX, 로고·브랜딩·스탬프 에셋, 대국·복기·온라인 엔진 코드의 타 프로젝트 무단 도용 및 외부 AI 학습용 수집

자세한 조항 및 제3자 오픈소스 라이브러리·체크포인트 귀속 안내는 [LICENSE](./LICENSE) 전문을 확인해 주세요.
