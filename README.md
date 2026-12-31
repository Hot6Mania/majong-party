# 작연 (雀宴 · Mahjong Party)

**브라우저 안에서 100% 로컬로 실행되는 국표마작(MCR · 중국공식마작) AI 대국 · 실시간 어시스트 · 패보 복기 플랫폼**

- 🌐 **라이브 사이트**: [https://mahjong-party.cnabe.stream](https://mahjong-party.cnabe.stream)
- 📦 **GitHub**: [https://github.com/Hot6Mania/majong-party](https://github.com/Hot6Mania/majong-party)

---

## 주요 기능

### 1. 144매 공식 국표마작(MCR) 엔진 & 81역 자동 채점
- **81종 공식 역(Yaku) & 8점 최소 화료 규칙** 완전 지원 (배타 원칙·불중복 원칙·최대 점수 분해)
- **8종 화패(春·夏·秋·冬·梅·蘭·菊·竹)** 전용 붓그림 SVG 제작 및 개국 **Flower Phase → Round Start** 보화 연출
- **일국전 · 동풍전 · 반장전 · 일장전(북4국까지, 기본값)** 공식 좌석 회전 지원
- 향후 온라인 멀티플레이어(WebSocket)로 바로 확장 가능한 `McrGameSession` 추상화 구조

### 2. 브라우저 온디바이스 로컬 MCR AI (9종 FP16 ONNX + 내장 봇 3종)
모든 딥러닝 추론은 서버 없이 내 기기 브라우저(Web Worker + ONNX Runtime WASM SIMD)에서 직접 실행되며, 모델 가중치는 브라우저 OPFS / IndexedDB에 영구 캐싱됩니다.

| 모델 | 난이도 | 특징 | 아키텍처 / 출처 |
|---|---|---|---|
| **KDens3 앙상블** | 최상급 | IJCAI-2026 대회 2위 최강 3모델 앙상블 | 128×40 Fused ResNet × 3 (`Dannibal/ijcai-mahjong-ckpts-2026`) |
| **KDens-S0** | 고급 | 3배 빠른 추천 기본 고수 AI | 128×40 Fused ResNet 단일 |
| **Aug-BC 40B** | 고급 | 교과서 정석 수순 · 후로 판단 | 40B ResNet 행동복제 기준선 |
| **FieldClone** | 고급 | 위험패 회피 · 방총 억제 특화 수비형 | 40B ResNet 방총 억제 학습 |
| **Arthals ResNet20** | 고급 | 샹텐 벡터 기반 패 효율 정석형 | 20B ResNet (`MCR-Masters-Agents`) |
| **Mars Transformer PPO** | 고급 | **7-헤드 멀티출력(EV · 화료율 · 방총률 · 8점 달성률 · 타점 5구간)** — 코치·복기 추천 | Token Transformer V2 PPO (`Mars-Dingdang`) |
| **Mars Transformer BC** | 고급 | 공개 이벤트 어텐션 흐름 읽기형 | Token Transformer V2 BC |
| **DealIn-PC-V2** | 보조 엔진 | 1,230만 표본 학습 전용 **8점 론 방총률 예측기** | 39×4×9 Fused ResNet (보조 방총 분석) |
| **연회 초심자 / 전술 / 고득점 봇** | 초급~중급 | 다운로드 없이 즉시 플레이 가능한 내장 엔진 | 0 MB 휴리스틱 |

### 3. 경량 3D / 2D 탁자 & 실전 편의 어시스트
- **3D 원근 캔버스 탁자** + **2D 풍차형(700×610) 평면 탁자** 실시간 전환
- **탁자 스타일 커스터마이징** (로비·대국 중 공통): `탁자 색상 · 이미지`(+ 로컬 이미지 보관함 관리), `탁자 바깥`(`자동` 조화 배경 / 직접 선택), `패 배면 색상`, `색상 초기화`
- **실시간 AI 가이드**: `OFF` / `버린 직후` 판정 오버레이 / `항상 보기` 손패 상단 추천 확률 막대
- **손패 하단 정밀 방총률 막대**, **목표 8점+ 역 로드맵**, **후로 8점 안전 경고**, **텐파이 대기패(쯔모/론 점수·남은 매수)**, **바닥 동일패 강조**
- **수동 리패(자동 정리 OFF 드래그)**, **AI 속도 5단계(`즉시/빠름/보통/느림/자연`)**, **우클릭·더블탭 쯔모기리/패스**
- **멀티채널 사운드 믹서**: 마스터 / 효과음 / 4인 캐릭터 발성 음성(즌다몬·츠무기·메탄·히마리) / 타패·후로 알림·화료 임팩트·AI 일치 콤보·AI 악수 효과음 개별 조절 & 미리듣기
- **대국 중 즉시 피드백**: 로비·대국 중·복기 화면 어디서나 Discord로 버그 제보 및 건의 전송

### 4. 패보 보기 & 온디바이스 AI 복기
- 대국 종료 후 모든 국·순·수 단위 재생, 툴바 ON/OFF, 패산·전 좌석 손패 공개
- 설치된 로컬 AI로 전체 대국을 자동 복기하고 **국면 EV 추이 그래프**, **악수 자동 해설**, **후보 수별 EV·방총률·8점 달성률·타점 구간**을 비교할 수 있습니다.

---

## 로컬 개발 & 실행

```bash
npm install
npm run dev
```

로컬에서 전체 9종 ONNX 모델을 직접 변환/배치하려면:

```bash
python3 scripts/prepare_mcr_models.py --targets all --verify
```

테스트 및 프로덕션 빌드:

```bash
npm test
npm run build
```

---

## 크레딧 및 참고 프로젝트
- UI/UX 및 2D/3D 테이블 설계 참고: [paipu-review](https://github.com/Hot6Mania/paipu-review)
- 국표마작 규칙·음성·그래픽 에셋 참고: `MCR-Masters-Game`, `MCR-Masters-Unity`, `MCR-Masters-Agents`
- 오픈소스 국표마작 AI 체크포인트: `Dannibal/ijcai-mahjong-ckpts-2026` (MIT), `Mars-Dingdang/Botzone-Chinese-Standard-Mahjong`
