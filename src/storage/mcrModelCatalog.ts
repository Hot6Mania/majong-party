/**
 * Catalog of all supported local MCR (Chinese Official Mahjong) AI models.
 * Terminology follows docs/MCR_GLOSSARY.md (국표룰북번역 + 국표칼럼 1).
 * Uses clear 4-tier difficulty labels (초급 / 중급 / 고급 / 최상급) with distinct
 * color coding and dual Toss-style + technical descriptions.
 */

export type McrAiEngineKind =
  | 'heuristic'
  | 'resfused38'
  | 'arthals60'
  | 'mars_token'
  | 'botzone_bridge';

export type ModelDifficultyTier = '초급' | '중급' | '고급' | '최상급' | '커스텀';

export const TIER_COLORS: Record<ModelDifficultyTier, string> = {
  초급: '#10b981',
  중급: '#3b82f6',
  고급: '#8b5cf6',
  최상급: '#ef4444',
  커스텀: '#64748b',
};

export interface McrModelDetailedGuide {
  /** 이 AI의 핵심 강점 2~3가지 */
  strengths: string[];
  /** 대국 기풍 및 플레이 특징 */
  playstyle: string;
  /** 신경망 구조 · 학습 방식 */
  architecture: string;
  /** 어떤 상황에서 추천하는지 */
  bestFor: string;
  /** 참고 · 주의사항 */
  caveats?: string;
  /** 원 출처 레포지토리 URL (선택) */
  sourceUrl?: string;
  /** 심층 기술 사양표 (입력 텐서, 백본, 출력 헤드, 학습법, 양자화 등) */
  deepSpecs?: Array<{ label: string; value: string }>;
  /** 원 레포지토리 분석 기반 심층 해설 불릿 */
  repoNotes?: string[];
}

export interface McrModelCatalogEntry {
  id: string;
  name: string;
  shortName: string;
  engine: McrAiEngineKind;
  tier: ModelDifficultyTier;
  styleTag: string;
  sizeLabel: string;
  sizeBytes: number;
  /** Toss-style plain Korean explanation for general Mahjong players */
  friendlyDesc: string;
  /** Concise technical explanation for AI developers & power users */
  techSpec: string;
  /** Optional rich detail guide shown when the user clicks "상세 설명" */
  detailedGuide: McrModelDetailedGuide;
  /** Legacy alias kept equal to friendlyDesc */
  description: string;
  sourceRepo: string;
  license: string;
  /** Local prebuilt asset paths inside /models/ (or multiple for ensemble) */
  localFiles: string[];
  /** Optional direct remote download URLs (Hugging Face / CDN / GitHub Releases) */
  remoteUrls?: string[];
  /** Optional install guidance when not bundled */
  installHint?: string;
  /** Accent color aligned with difficulty tier */
  accentColor: string;
}

export const MCR_MODEL_CATALOG: readonly McrModelCatalogEntry[] = [
  {
    id: 'builtin-beginner',
    name: '연회 초심자 봇',
    shortName: '초심자',
    engine: 'heuristic',
    tier: '초급',
    styleTag: '연습용 기초 봇 · 코칭/복기 불가',
    sizeLabel: '0 MB',
    sizeBytes: 0,
    friendlyDesc: '입문자가 편안하게 연습하고 이겨볼 수 있는 가벼운 규칙 기반 상대예요. 딥러닝 AI가 아니므로 실시간 코칭·패보 복기에는 쓸 수 없어요.',
    techSpec: '내장 규칙 기반 엔진 · 샹텐수 중심 수순 평가 · 연습 대국 전용 (코칭/복기 불가)',
    detailedGuide: {
      strengths: [
        '별도 모델 다운로드 없이 즉시 연습 대국 가능',
        '무리한 수비나 복잡한 훼이크 없이 규칙과 역 조합을 익히기 좋음',
      ],
      playstyle: '단순 샹텐수 감소와 기본 형태 위주로 느슨하게 타패하며, 8점 역 구성이 완벽하지 않아 초심자가 역을 완성해 보기 편합니다.',
      architecture: '규칙 기반 휴리스틱(Heuristic) 평가 함수. 신경망 추론을 사용하지 않으며 계산량이 거의 없습니다.',
      bestFor: '국표마작 룰·8점 최소 화료 조건·화패 보충 흐름을 처음 익히는 입문 연습',
      caveats: '딥러닝 AI가 아니므로 실시간 AI 코칭 및 패보 복기에는 사용할 수 없습니다.',
      deepSpecs: [
        { label: '엔진 유형', value: 'Pure TypeScript 규칙 기반 휴리스틱 (Zero ONNX)' },
        { label: '핵심 평가식', value: '표준형 샹텐수 감소 + 기본 고립패 우선 정리' },
        { label: '응답 지연', value: '< 1 ms (로컬 JS 메인 스레드)' },
      ],
      repoNotes: [
        '작연 내장 연습 봇으로, 신경망 가중치 다운로드 없이 즉시 4인 연습 대국을 구성할 수 있습니다.',
        '초심자가 8점 조건과 후로 흐름을 체감할 수 있도록 의도적으로 수비 강도와 고타점 전환을 낮췄습니다.',
      ],
    },
    description: '입문자가 편안하게 연습하고 이겨볼 수 있는 가벼운 규칙 기반 상대예요. 딥러닝 AI가 아니므로 실시간 코칭·패보 복기에는 쓸 수 없어요.',
    sourceRepo: '작연 내장 엔진',
    license: 'MIT',
    localFiles: [],
    accentColor: '#10b981', // 초심자: 민트 에메랄드
  },
  {
    id: 'builtin-tactical',
    name: '연회 전술 봇',
    shortName: '전술형',
    engine: 'heuristic',
    tier: '중급',
    styleTag: '연습용 기초 봇 · 코칭/복기 불가',
    sizeLabel: '0 MB',
    sizeBytes: 0,
    friendlyDesc: '화료 최소 조건인 8점을 중심으로 두는 연습용 규칙 기반 상대예요. 딥러닝 AI가 아니므로 실시간 코칭·패보 복기에는 쓸 수 없어요.',
    techSpec: '내장 규칙 기반 엔진 · 혼일·단요·삼원·칠대·청룡 기대치와 안전패 균형 평가 · 연습 대국 전용 (코칭/복기 불가)',
    detailedGuide: {
      strengths: [
        '다운로드 없이 8점 이상 실전 역 루트를 노리는 중급 연습 상대',
        '버림패 흐름에 따라 기본적인 안전패 선택을 시도',
      ],
      playstyle: '혼일색·단요·삼원각·청룡 등 국표마작 핵심 8점+ 루트를 가중 평가해 적당한 속도와 타점 균형을 맞춥니다.',
      architecture: 'MCR 역 기대치 + 샹텐 효율 + 간이 안전도 가중 휴리스틱 엔진.',
      bestFor: '초심자 봇은 너무 쉽고, 딥러닝 AI로 넘어가기 전 워밍업 연습 대국',
      caveats: '휴리스틱 연습 전용 봇이며, 실전 수준의 복기·코칭에는 딥러닝 모델을 사용해 주세요.',
      deepSpecs: [
        { label: '엔진 유형', value: 'Pure TypeScript 규칙 기반 전술 휴리스틱' },
        { label: '핵심 평가식', value: '혼일·단요·삼원각·칠대·청룡 8점 기대치 + 간이 현물 안전도' },
        { label: '응답 지연', value: '< 2 ms' },
      ],
      repoNotes: [
        '최소 화료 조건인 8점을 채우기 위한 핵심 루트 점수와 버림패 기반 간이 안전도를 선형 결합해 타패를 결정합니다.',
        '딥러닝 모델 대비 패턴 일반화나 방총 확률 추정이 불가능해 코칭·패보 복기에서는 원천 차단됩니다.',
      ],
    },
    description: '화료 최소 조건인 8점을 중심으로 두는 연습용 규칙 기반 상대예요. 딥러닝 AI가 아니므로 실시간 코칭·패보 복기에는 쓸 수 없어요.',
    sourceRepo: '작연 내장 엔진',
    license: 'MIT',
    localFiles: [],
    accentColor: '#3b82f6', // 전술형: 코발트 블루
  },
  {
    id: 'builtin-aggressive',
    name: '연회 고득점 봇',
    shortName: '고득점형',
    engine: 'heuristic',
    tier: '중급',
    styleTag: '연습용 기초 봇 · 코칭/복기 불가',
    sizeLabel: '0 MB',
    sizeBytes: 0,
    friendlyDesc: '청일색·혼일색·팽팽화·칠대 같은 큰 역을 노리는 연습용 규칙 기반 상대예요. 딥러닝 AI가 아니므로 실시간 코칭·패보 복기에는 쓸 수 없어요.',
    techSpec: '내장 규칙 기반 엔진 · 고타점 역 가중 휴리스틱 탐색 · 연습 대국 전용 (코칭/복기 불가)',
    detailedGuide: {
      strengths: [
        '청일색·혼일색·팽팽화·칠대 등 대형 역 지향 연습 상대',
        '공격적인 후로와 고타점 경합 상황을 연습하기 좋음',
      ],
      playstyle: '속도보다 고타점 역 완성에 높은 가중치를 두어, 일색계나 대자계로 밀어붙이는 경향이 강합니다.',
      architecture: '고타점 역 가중치 강화 휴리스틱 탐색 엔진.',
      bestFor: '상대의 일색·팽팽화 후로에 대응하거나 고타점 전개 감각을 익히는 연습',
      caveats: '연습 대국 전용 휴리스틱 봇으로, 실시간 코칭·패보 복기에는 사용할 수 없습니다.',
      deepSpecs: [
        { label: '엔진 유형', value: 'Pure TypeScript 고타점 지향 휴리스틱' },
        { label: '핵심 평가식', value: '청일색·혼일색·팽팽화·칠대·삼원계 가중치 2배+ 탐색' },
        { label: '응답 지연', value: '< 2 ms' },
      ],
      repoNotes: [
        '빠른 소점 화료보다 큰 역 루트 유지에 높은 가중치를 두어, 실전 중급 연습에서 상대 고타점 압박에 대응하는 훈련용으로 설계했습니다.',
      ],
    },
    description: '청일색·혼일색·팽팽화·칠대 같은 큰 역을 노리는 연습용 규칙 기반 상대예요. 딥러닝 AI가 아니므로 실시간 코칭·패보 복기에는 쓸 수 없어요.',
    sourceRepo: '작연 내장 엔진',
    license: 'MIT',
    localFiles: [],
    accentColor: '#f97316', // 고득점형: 탠저린 오렌지
  },
  {
    id: 'kdens3-master',
    name: 'KDens3 앙상블',
    shortName: 'KDens3',
    engine: 'resfused38',
    tier: '최상급',
    styleTag: '대회 2위 · 최강 에이스',
    sizeLabel: '79.5 MB',
    sizeBytes: 79_694_054,
    friendlyDesc: '작연에서 가장 강한 에이스 상대예요. 세 AI의 판단을 하나로 모아 수비와 공격 모두 빈틈없이 둬요.',
    techSpec: 'IJCAI-2026 국표마작 대회 2위 · 128×40 Fused ResNet 3모델 소프트맥스 앙상블 · 38×4×9 입력',
    detailedGuide: {
      strengths: [
        'IJCAI-2026 국표마작 AI 대회 2위 입상 기반 최상위 기력',
        '서로 다른 3개 40블록 ResNet의 확률 분포를 앙상블해 편향과 실수를 극소화',
        '후로 타이밍, 8점 역 전환, 종반 수비 판단 모두 압도적인 안정감',
      ],
      playstyle: '공격과 수비 어느 한쪽에 치우치지 않는 완성형 최강 밸런스. 복잡한 복합역(삼색삼동순·화룡·전불고 등) 전환 판단과 방총 회피 정확도가 탁월합니다.',
      architecture: '38채널×4×9 보드 텐서 입력 → 128채널 40블록 Fused ResNet 3개(s0·s1·s2)를 각각 FP16 ONNX로 추론한 뒤 소프트맥스 확률 평균 앙상블.',
      bestFor: '최강 AI 상대 진검승부, 중요한 대국의 정밀 복기 및 다중 엔진 비교 기준점',
      caveats: '3개 모델을 모두 실행하므로 용량(79.5 MB)과 추론 시간이 단일 모델 대비 약 3배 큽니다. 정책(확률) 특화 모델이라 EV 수치는 Mars-PPO와 함께 비교하면 가장 좋습니다.',
      sourceUrl: 'https://huggingface.co/Dannibal/ijcai-mahjong-ckpts-2026',
      deepSpecs: [
        { label: '원본 체크포인트', value: 'champion/kdens_s{0,1,2}_fp16.npz (3-Model Ensemble)' },
        { label: '입력 텐서', value: 'obs (1, 38, 4, 9) 보드 특징맵 + mask (1, 235) 합법 액션 마스크' },
        { label: '신경망 백본', value: 'ResFused 128ch × 40 Residual Blocks (BatchNorm Fused Conv3×3 + ReLU)' },
        { label: '출력 헤드', value: 'Flatten(4608) → FC(512) → ReLU → FC(235) · 3모델 Softmax 확률 평균' },
        { label: '경량화 / 호환성', value: 'ONNX Opset 17 · 가중치 FP16 패킹 + 인라인 Cast(FP32) 연산 (WebGPU/WASM SIMD 100% 호환)' },
        { label: '대회 성적', value: 'IJCAI-2026 국표마작(MCR) AI 대회 2위 입상 챔피언 파이프라인' },
      ],
      repoNotes: [
        'Dannibal의 IJCAI-2026 국표마작 챔피언 체크포인트로, 다수 교사(Teacher) 모델의 정책 분포를 3개의 40블록 Fused ResNet 학생(s0·s1·s2)으로 지식 증류(Knowledge Distillation)해 학습한 앙상블입니다.',
        'BatchNorm을 합성곱 가중치에 사전 융합(Fused Conv)해 추론 그래프를 극도로 단순화했으며, 3개 모델의 235차원 합법 액션 소프트맥스 분포를 평균해 단일 모델의 분산과 오판을 줄입니다.',
        '작연에서는 PyTorch/NPZ 원본과 수치 오차 2e-2 이내 및 Argmax 100% 일치를 검증한 FP16 패킹 ONNX(총 79.5 MB)로 온디바이스 실행합니다.',
      ],
    },
    description: '작연에서 가장 강한 에이스 상대예요. 세 AI의 판단을 하나로 모아 수비와 공격 모두 빈틈없이 둬요.',
    sourceRepo: 'Dannibal/ijcai-mahjong-ckpts-2026',
    license: 'MIT',
    localFiles: ['kdens_s0.fp16.onnx', 'kdens_s1.fp16.onnx', 'kdens_s2.fp16.onnx'],
    remoteUrls: [
      '/api/model-proxy?file=kdens_s0.fp16.onnx',
      '/api/model-proxy?file=kdens_s1.fp16.onnx',
      '/api/model-proxy?file=kdens_s2.fp16.onnx',
    ],
    accentColor: '#ef4444', // KDens3: 크림슨 레드
  },
  {
    id: 'kdens-s0',
    name: 'KDens-S0',
    shortName: 'KDens-S0',
    engine: 'resfused38',
    tier: '고급',
    styleTag: '추천 기본 · 빠른 고수',
    sizeLabel: '26.5 MB',
    sizeBytes: 26_564_407,
    friendlyDesc: '고수 실력은 그대로 지키면서 반응 속도를 3배 높인 추천 기본 AI예요. 쾌적하게 진검승부하기 좋아요.',
    techSpec: 'KDens3 대표 단일 128×40 Fused ResNet · 38×4×9 입력 · FP16 ONNX 경량 추론',
    detailedGuide: {
      strengths: [
        'KDens3 앙상블의 대표 단일 모델로 최상급에 가까운 기력 유지',
        'KDens3 대비 용량·추론 시간 1/3 수준으로 쾌적한 실시간 대국',
        '국표마작 특유의 8점 맞춤 후로와 복합역 구성 능력이 뛰어남',
      ],
      playstyle: '군더더기 없는 실전 정석형 고수. 무리하지 않으면서도 8점 이상 화료 루트를 빠르고 매끄럽게 엮어냅니다.',
      architecture: 'KDens3 앙상블의 s0 단일 체크포인트(128×40 Fused ResNet, 38×4×9 입력, FP16 ONNX).',
      bestFor: '평소 AI 대국 기본 상대, 빠른 속도와 높은 기력을 동시에 원할 때',
      caveats: 'EV·방총률·8점 달성률 등 멀티헤드 보조 지표는 출력하지 않으므로, 지표 기반 코칭은 Mars-PPO가 더 풍부합니다.',
      sourceUrl: 'https://huggingface.co/Dannibal/ijcai-mahjong-ckpts-2026',
      deepSpecs: [
        { label: '원본 체크포인트', value: 'champion/kdens_s0_fp16.npz (KDens3 단일 학생 s0)' },
        { label: '입력 텐서', value: 'obs (1, 38, 4, 9) + mask (1, 235)' },
        { label: '신경망 백본', value: 'ResFused 128ch × 40 Residual Blocks (80 Conv3×3 + Stem + 2-Layer MLP)' },
        { label: '용량 / 속도', value: '26.5 MB (KDens3 대비 1/3 용량 · 3배 빠른 단일 추론)' },
      ],
      repoNotes: [
        'KDens3 앙상블을 구성하는 3개의 지식 증류 학생 중 대표 체크포인트(s0)만 단독 추출한 모델입니다.',
        '지식 증류 과정에서 이미 다수 교사 모델의 앙상블 지식이 압축돼 있어, 단일 모델임에도 행동복제 기준선(Aug-BC)을 상회하는 실전 기력을 보입니다.',
      ],
    },
    description: '고수 실력은 그대로 지키면서 반응 속도를 3배 높인 추천 기본 AI예요. 쾌적하게 진검승부하기 좋아요.',
    sourceRepo: 'Dannibal/ijcai-mahjong-ckpts-2026',
    license: 'MIT',
    localFiles: ['kdens_s0.fp16.onnx'],
    remoteUrls: ['/api/model-proxy?file=kdens_s0.fp16.onnx'],
    accentColor: '#f59e0b', // KDens-S0: 앰버 골드
  },
  {
    id: 'aug-bc-s0',
    name: 'Aug-BC 40B',
    shortName: 'Aug-BC',
    engine: 'resfused38',
    tier: '고급',
    styleTag: '추천 코치 1순위 · 교과서 최상위',
    sizeLabel: '28.7 MB',
    sizeBytes: 28_730_000,
    friendlyDesc: '인간 고수 기보의 정석 수순을 충실히 배우면서도 실전 기력이 최상위권인 교과서 AI예요. 배우기 가장 직관적이고 강력해 실시간 AI 코치 1순위로 추천해요.',
    techSpec: '증강 기보 행동복제 40블록 ResNet · 38×4×9 입력 · FP16 ONNX · 코칭/복기 추천 1순위',
    detailedGuide: {
      strengths: [
        '좌우/수패 대칭 데이터 증강(Augmentation)으로 학습한 탄탄한 정석 기풍과 최상위 실전 기력',
        '인간 고수 기보에 가장 가까운 직관적인 타패·후로 수순으로 학습·코칭 효과가 가장 뛰어남',
      ],
      playstyle: '인간 상급자 기보를 충실히 모방한 교과서형 최상위 강자. 변칙적인 수보다 직관적이고 납득하기 쉬운 정석 수순으로 높은 승률과 안정감을 동시에 냅니다.',
      architecture: '데이터 증강 기보 기반 행동복제(Behavioral Cloning) 40블록 ResNet (38×4×9 특징맵).',
      bestFor: '실시간 AI 코칭(추천 1순위), 정석 기준선 패보 복기, 인간 상급자 스타일 대국',
      caveats: 'EV·방총률·8점 달성률 보조 지표를 함께 보고 싶을 때는 엔진 비교에서 Mars-PPO를 같이 켜 두면 좋습니다.',
      sourceUrl: 'https://huggingface.co/Dannibal/ijcai-mahjong-ckpts-2026',
      deepSpecs: [
        { label: '원본 체크포인트', value: 'ckpt/aug/aug_128x40_s0.pkl' },
        { label: '입력 텐서', value: 'obs (1, 38, 4, 9) + mask (1, 235)' },
        { label: '신경망 백본', value: 'ResFused 128ch × 40 Residual Blocks (28.7 MB FP16 ONNX)' },
        { label: '학습 방식', value: '수패(만·통·삭) 순열·좌우 대칭 증강(Data Augmentation) 기반 지도학습 행동복제(BC)' },
      ],
      repoNotes: [
        'Dannibal 레포지토리의 순수 행동복제(Behavioral Cloning) 기준선 체크포인트입니다.',
        '국표마작의 만·통·삭 수패 치환 및 1↔9 반전 대칭성을 활용한 데이터 증강으로 인간 고수 기보 분포를 충실히 학습해, 가장 "교과서적인 인간 상급자" 판단 기준점으로 활용하기 좋습니다.',
      ],
    },
    description: '실전 기보의 정석 수순과 깔끔한 후로 타이밍을 충실하게 따르는 교과서 스타일 상대예요.',
    sourceRepo: 'Dannibal/ijcai-mahjong-ckpts-2026',
    license: 'MIT',
    localFiles: ['aug_s0.fp16.onnx'],
    remoteUrls: ['/api/model-proxy?file=aug_s0.fp16.onnx'],
    installHint: 'npm run prepare:models 또는 아래 파일 등록으로 aug_s0.fp16.onnx를 추가할 수 있어요.',
    accentColor: '#ec4899', // Aug-BC: 로즈 핑크
  },
  {
    id: 'fieldclone-def',
    name: 'FieldClone',
    shortName: 'FieldClone',
    engine: 'resfused38',
    tier: '고급',
    styleTag: '단단한 수비 · 방총 억제',
    sizeLabel: '28.7 MB',
    sizeBytes: 28_730_000,
    friendlyDesc: '상대의 텐파이 기색을 읽고 위험한 패를 피해 방총을 줄이는 데 강한 수비형 상대예요.',
    techSpec: '위험패 회피 특화 학습 · 40블록 ResNet · 38×4×9 입력 · FP16 ONNX',
    detailedGuide: {
      strengths: [
        '상대 후로·버림패에서 텐파이 위험 신호를 민감하게 포착',
        '방총률을 크게 낮추는 단단한 수비 판단과 회피 수순',
      ],
      playstyle: '실점을 극도로 경계하는 수비 특화형. 상대가 고타점 후로나 종반 텐파이 기색을 보이면 과감히 내리고 현물·안전패를 우선합니다.',
      architecture: '위험패 회피 및 수비 분포 가중 학습을 거친 40블록 Fused ResNet (38×4×9 입력).',
      bestFor: '수비 판단을 배우고 싶을 때, 공격형(Mars-PPO)과 엔진 비교로 "밀지/접을지" 기준을 볼 때',
      caveats: '공격 일변도 국면에서는 다소 신중한(느린) 선택을 추천할 수 있습니다.',
      sourceUrl: 'https://huggingface.co/Dannibal/ijcai-mahjong-ckpts-2026',
      deepSpecs: [
        { label: '원본 체크포인트', value: 'ckpt/danger/fieldclone_strong.pkl' },
        { label: '입력 텐서', value: 'obs (1, 38, 4, 9) + mask (1, 235)' },
        { label: '신경망 백본', value: 'ResFused 128ch × 40 Residual Blocks (28.7 MB FP16 ONNX)' },
        { label: '특화 목표', value: '상대 텐파이 위험도 인지 및 방총 회피 가중치 강화 학습 (Danger-Aware)' },
      ],
      repoNotes: [
        'Dannibal 레포지토리의 `ckpt/danger/` 계열 수비 특화 모델(`fieldclone_strong`)입니다.',
        '같은 레포의 위험도 예측기(`DealIn-PC-V2`, 39×4×9 보정 8점 론 방총 예측기) 연구 흐름과 맞물려 방총 실점을 줄이는 수비 기풍이 뚜렷하며, 공격형 Mars-PPO와 교차 비교하면 공방 분기점이 명확히 드러납니다.',
      ],
    },
    description: '상대의 텐파이 기색을 읽고 위험한 패를 피해 방총을 줄이는 데 강한 수비형 상대예요.',
    sourceRepo: 'Dannibal/ijcai-mahjong-ckpts-2026',
    license: 'MIT',
    localFiles: ['fieldclone.fp16.onnx'],
    remoteUrls: ['/api/model-proxy?file=fieldclone.fp16.onnx'],
    installHint: 'npm run prepare:models 또는 아래 파일 등록으로 fieldclone.fp16.onnx를 추가할 수 있어요.',
    accentColor: '#14b8a6', // FieldClone: 틸 제이드
  },
  {
    id: 'arthals-resnet20',
    name: 'Arthals ResNet20',
    shortName: 'Arthals20',
    engine: 'arthals60',
    tier: '고급',
    styleTag: '패 효율 · 정교한 샹텐 계산',
    sizeLabel: '30.0 MB',
    sizeBytes: 30_000_000,
    friendlyDesc: '텐파이까지 남은 패 수와 유효패를 꼼꼼히 따져 군더더기 없이 패를 정리하는 상대예요.',
    techSpec: 'MCR-Masters 20블록 ResNet · 60×4×9 특징맵 + 117차원 샹텐 벡터 입력',
    detailedGuide: {
      strengths: [
        '117차원 정밀 샹텐·유효패 특징 벡터를 신경망에 직접 입력하는 독자 구조',
        '칠대·전불고·십삼요 등 특수형과 일반형 사이의 패 효율 계산이 매우 정교함',
      ],
      playstyle: '깔끔한 패 효율과 속도 중시형. 버릴 패 후보 중 유효매수 손실을 최소화하며 텐파이로 직행하는 감각이 돋보입니다.',
      architecture: '60채널×4×9 보드 특징맵과 117차원 샹텐/형태 벡터를 결합한 20블록 ResNet (MCR-Masters 계열).',
      bestFor: '패 효율(우케이레) 중심 복기, KDens·Mars 계열과 다른 아키텍처 관점을 비교할 때',
      caveats: '특수 특징 벡터 계산이 함께 수행되지만 20블록 구조라 추론 속도는 쾌적합니다.',
      deepSpecs: [
        { label: '원본 구조', value: 'MCR-Masters-Agents SelfVecModel (checkpoint.pkl → FP16 ONNX)' },
        { label: '이중 입력', value: 'obs (1, 60, 4, 9) 60채널 보드맵 + vec (1, 117) 샹텐/형태 벡터 + mask (1, 235)' },
        { label: '신경망 백본', value: '2× Stem Conv(60→128) + 20 Residual Blocks (Conv3×3 + BatchNorm2d + GELU)' },
        { label: '출력 헤드', value: 'Concat(4608 + 117 = 4725) → 3-Layer GELU MLP → 235 Action Logits' },
      ],
      repoNotes: [
        '순수 보드 텐서만 입력하는 ResFused(38ch)와 달리, 60채널 확장 보드 특징맵에 더해 117차원 정밀 샹텐·유효패·특수형 벡터(`vec`)를 MLP 말단에서 직접 결합하는 하이브리드 구조입니다.',
        '일반형뿐만 아니라 칠대·전불고·십삼요 등 국표마작 특수형의 거리 계산이 명시적 특징으로 전달돼, 패 효율과 형태 정리에서 독자적인 관점을 제공합니다.',
      ],
    },
    description: '텐파이까지 남은 패 수와 유효패를 꼼꼼히 따져 군더더기 없이 패를 정리하는 상대예요.',
    sourceRepo: 'MCR-Masters-Agents',
    license: 'Project Local',
    localFiles: ['arthals_resnet20.fp16.onnx'],
    remoteUrls: ['/api/model-proxy?file=arthals_resnet20.fp16.onnx'],
    accentColor: '#0ea5e9', // Arthals20: 스카이 시안
  },
  {
    id: 'mars-transformer-bc',
    name: 'Mars Transformer BC',
    shortName: 'Mars-BC',
    engine: 'mars_token',
    tier: '고급',
    styleTag: '흐름 읽기 · 정석 기풍',
    sizeLabel: '9.8 MB',
    sizeBytes: 9_800_000,
    friendlyDesc: '바닥에 버려진 패와 후로 순서를 처음부터 끝까지 기억하며 국면 흐름을 읽는 상대예요.',
    techSpec: 'Token Transformer V2 · 공개 이벤트 시퀀스 어텐션 · 행동복제 사전학습',
    detailedGuide: {
      strengths: [
        '9.8 MB 초경량 용량에 빠른 추론 속도',
        '타패·치·퐁·깡의 전체 시간 순서를 Transformer 어텐션으로 직접 읽어 국면 맥락 파악',
      ],
      playstyle: '버림패의 순서와 타이밍(초반에 자패를 모으는지, 중반에 색을 좁히는지 등)을 기억해 정석적인 흐름으로 대응합니다.',
      architecture: '공개 이벤트 시퀀스를 토큰화해 Self-Attention으로 처리하는 Token Transformer V2 (행동복제 사전학습 버전).',
      bestFor: '가벼운 용량으로 Transformer 기반 정석 AI와 대국·비교하고 싶을 때',
      caveats: '사전학습(BC) 단계 모델이므로 EV·방총률·8점 달성률 등 강화학습 멀티헤드는 Mars-PPO에서 제공됩니다.',
      sourceUrl: 'https://github.com/Mars-Dingdang/Botzone-Chinese-Standard-Mahjong',
      deepSpecs: [
        { label: '원본 체크포인트', value: 'artifacts/botzone_model_bc.pt (TokenTransformer V2 BC)' },
        { label: '입력 토큰', value: 'features (1, 256, 12) 이벤트 시퀀스 + actions (1, A, 4, 12) 동적 후보 토큰' },
        { label: '신경망 백본', value: 'Event-Token Self-Attention Transformer (9.8 MB FP16 ONNX)' },
        { label: '학습 단계', value: 'Botzone 국표마작 대국 기보 기반 지도학습 행동복제(BC) 사전학습' },
      ],
      repoNotes: [
        'Mars-Dingdang의 Botzone 국표마작 AI 프로젝트에서 강화학습(PPO) 이전 단계인 지도학습 사전학습(BC) 체크포인트입니다.',
        '4×9 이미지 그리드 대신 "누가 언제 어떤 패를 버리고 후로했는가"를 최대 256개 이벤트 토큰(각 12차원)으로 시퀀스 인코딩해, 타패 순서와 국면 맥락을 어텐션으로 직접 참조합니다.',
      ],
    },
    description: '바닥에 버려진 패와 후로 순서를 처음부터 끝까지 기억하며 국면 흐름을 읽는 상대예요.',
    sourceRepo: 'Mars-Dingdang/Botzone-Chinese-Standard-Mahjong',
    license: 'Open Source',
    localFiles: ['mars_transformer_bc.fp16.onnx'],
    remoteUrls: ['/api/model-proxy?file=mars_transformer_bc.fp16.onnx'],
    accentColor: '#6366f1', // Mars-BC: 라벤더 인디고
  },
  {
    id: 'mars-transformer-ppo',
    name: 'Mars Transformer PPO',
    shortName: 'Mars-PPO',
    engine: 'mars_token',
    tier: '고급',
    styleTag: '공격형 · EV/방총/8점 보조 지표',
    sizeLabel: '10.6 MB',
    sizeBytes: 10_640_000,
    friendlyDesc: '10.6 MB 초경량 공격형 AI예요. 기대 점수(EV)·8점 달성률·방총률·타점 구간까지 함께 분석해 정석 코치(Aug-BC·KDens-S0)와 교차 비교하기 좋아요.',
    techSpec: 'Token Transformer V2 · PPO 강화학습 · 7-헤드 멀티출력 (정책·EV·화료/방총/8점·타점 5구간·상대패 추론)',
    detailedGuide: {
      strengths: [
        '작연에서 유일하게 기대점수(EV)·방총률·8점 달성률·화료 확률·타점 구간을 동시에 산출',
        '10.6 MB 초경량 크기 + PPO 자기대국 강화학습 기반의 과감한 공격·후로 전개',
        '국면 기대 EV 추이 그래프 및 방총 위험도 보조 분석에 최적화',
      ],
      playstyle: '기대점수(EV)를 노리는 실전 공격형. 과감한 치·퐁과 밀어붙이기를 선호하며, 보조 헤드로 방총률과 8점 달성 확률을 수치화해 보여줍니다.',
      architecture: 'Mars-BC(Token Transformer V2)를 기반으로 수만 판 PPO 강화학습 + 7개 멀티태스크 헤드(Policy, Value EV, Hu/Deal-in/8-Fan 확률, 타점 5구간, 상대패 분포) 학습.',
      bestFor: 'EV·방총률·8점 달성률 수치 참고, Aug-BC·KDens-S0와 다중 엔진 교차 비교',
      caveats: '강화학습 특유의 공격적 후로 성향 때문에 순수 실전 기력은 Aug-BC·KDens-S0·KDens3가 더 높으므로, 기본 코칭은 Aug-BC 또는 KDens-S0를 추천합니다.',
      sourceUrl: 'https://github.com/Mars-Dingdang/Botzone-Chinese-Standard-Mahjong',
      deepSpecs: [
        { label: '원본 체크포인트', value: 'artifacts/botzone_model.pt (TokenTransformer V2 PPO)' },
        { label: '입력 토큰', value: 'features (1, 256, 12) + actions (1, A, 4, 12) 동적 액션 축 + 3종 Mask' },
        { label: '7-헤드 멀티출력', value: 'logits · value(EV) · outcome(화료/방총/유국) · fan_logits(5구간) · action_outcome · action_fan_logits · belief_logits' },
        { label: '학습 파이프라인', value: 'Botzone 기보 BC 사전학습 → 수만 판 자기대국 PPO 강화학습 + 보조 헤드 멀티태스크 학습' },
        { label: '용량 / 추론', value: '10.6 MB FP16 ONNX (동적 후보 수 A 지원 · 경량 고속 추론)' },
      ],
      repoNotes: [
        'Mars-Dingdang의 Botzone 국표마작 최종 PPO 강화학습 모델로, 작연에서 실시간 코칭과 패보 복기 EV 그래프를 구동하는 핵심 멀티헤드 엔진입니다.',
        '단순히 "무엇을 버릴지(logits)"만 내는 일반 정책 모델과 달리, 상태 기대점수(`value`), 액션별 화료·방총·8점 달성 확률(`action_outcome`), 기대 타점 5구간(`action_fan_logits`), 상대 비공개 패 추론(`belief_logits`)까지 7개 헤드를 1회 추론으로 동시에 산출합니다.',
        '작연에서는 Mars-PPO의 7-헤드 출력과 실제 144매 공개패 기반 텐파이·방총 계산을 결합해, "왜 이 수가 악수인지"를 기대 EV 손실과 방총률 근거로 자동 설명합니다.',
      ],
    },
    description: '수만 판의 실전 대국으로 단련된 공격형 AI예요. 기대 점수·8점 달성률·방총률·타점 구간까지 함께 분석해 실시간 코치와 복기에 가장 추천해요.',
    sourceRepo: 'Mars-Dingdang/Botzone-Chinese-Standard-Mahjong',
    license: 'Open Source',
    localFiles: ['mars_transformer_ppo.fp16.onnx'],
    remoteUrls: ['/api/model-proxy?file=mars_transformer_ppo.fp16.onnx'],
    accentColor: '#a855f7', // Mars-PPO: 일렉트릭 바이올렛
  },
  {
    id: 'local-botzone-bridge',
    name: '내 PC 파이썬 AI 연결',
    shortName: 'PyBridge',
    engine: 'botzone_bridge',
    tier: '커스텀',
    styleTag: '개발자용 · 외부 서버 필요',
    sizeLabel: '외부 실행',
    sizeBytes: 0,
    friendlyDesc: '내 PC에서 파이썬 서버(localhost:8765)를 직접 켜두었을 때 외부 AI를 연결해요. 서버를 켜지 않고 선택하면 기본 전술 봇으로 자동 대체됩니다.',
    techSpec: 'localhost:8765 HTTP 브리지 · tools/botzone-bridge/server.py 실행 시 연동 (미연결 시 전술 봇 폴백)',
    detailedGuide: {
      strengths: [
        'ONNX 변환 없이 내 PC에서 실행 중인 PyTorch·Botzone 파이썬 AI를 그대로 대국 참여',
        '직접 개발한 국표마작 AI의 실전 테스트 및 기존 모델과의 비교 실험 가능',
      ],
      playstyle: '연결된 외부 파이썬 AI 프로그램의 로직에 따라 동작합니다.',
      architecture: '브라우저 ↔ localhost:8765 로컬 HTTP JSON 브리지 (tools/botzone-bridge/server.py).',
      bestFor: '직접 국표마작 AI를 개발·실험하는 연구자 및 개발자',
      caveats: '로컬 브리지 서버를 켜지 않은 상태에서 선택하면 대국이 멈추지 않도록 기본 전술 봇으로 자동 대체됩니다.',
      deepSpecs: [
        { label: '통신 프로토콜', value: 'HTTP JSON POST → http://localhost:8765/act (Botzone 호환 포맷)' },
        { label: '브리지 스크립트', value: 'tools/botzone-bridge/server.py (로컬 실행)' },
        { label: '폴백 정책', value: '로컬 서버 미응답 시 대국 중단 방지를 위해 전술 봇 자동 대체' },
      ],
      repoNotes: [
        '직접 제작한 PyTorch·ONNX·C++ Botzone 국표마작 에이전트를 브라우저 변환 없이 실시간 대국에 투입하기 위한 개발자용 로컬 HTTP 브리지입니다.',
      ],
    },
    description: '내 PC에서 파이썬 서버(localhost:8765)를 직접 켜두었을 때 외부 AI를 연결해요. 서버를 켜지 않고 선택하면 기본 전술 봇으로 자동 대체됩니다.',
    sourceRepo: 'tools/botzone-bridge',
    license: 'MIT',
    localFiles: [],
    accentColor: '#64748b', // PyBridge: 슬레이트 스틸
  },
];

export const MCR_MODEL_MAP: ReadonlyMap<string, McrModelCatalogEntry> = new Map(
  MCR_MODEL_CATALOG.map((m) => [m.id, m]),
);

export function isNeuralCatalogEntry(entry: McrModelCatalogEntry): boolean {
  return entry.engine !== 'heuristic' && entry.engine !== 'botzone_bridge';
}

export function isHeuristicModelId(modelId: string | null | undefined): boolean {
  if (!modelId) return false;
  return MCR_MODEL_MAP.get(modelId)?.engine === 'heuristic';
}

export function isCoachAndReviewAllowedModelId(modelId: string | null | undefined): boolean {
  if (!modelId) return false;
  const cat = MCR_MODEL_MAP.get(modelId);
  if (!cat) {
    // Custom uploaded ONNX/NPZ neural models (`custom:...`)
    return true;
  }
  return isNeuralCatalogEntry(cat);
}

export const DEFAULT_COACH_MODEL_ID = 'aug-bc-s0';

const MODEL_ABBR_MAP: Readonly<Record<string, string>> = {
  'kdens3-master': 'KD3',
  'kdens-s0': 'KS0',
  'aug-bc-s0': 'Aug',
  'fieldclone-def': 'FC',
  'arthals-resnet20': 'Ar2',
  'mars-transformer-bc': 'MBC',
  'mars-transformer-ppo': 'MPO',
  'builtin-beginner': '초급',
  'builtin-tactical': '전술',
  'builtin-aggressive': '고점',
  'local-botzone-bridge': 'Py',
};

/** Compact 2~3-char abbreviation for dense multi-engine comparison tables (hover reveals full name). */
export function getModelAbbr(modelId: string, fallbackName?: string): string {
  const mapped = MODEL_ABBR_MAP[modelId];
  if (mapped) return mapped;
  const raw = (fallbackName || modelId).replace(/^\[[^\]]+\]\s*/, '').trim();
  const alnum = raw.replace(/[^A-Za-z0-9가-힣]/g, '');
  return (alnum.slice(0, 3) || 'AI').toUpperCase();
}

const SELECTED_REVIEW_MODELS_KEY = 'mahjong_party_review_selected_models_v1';

/**
 * Loads the user's preferred subset of installed deep-learning models for AI review & comparison.
 * Defaults to a fast, focused pair (`Mars-PPO` + `KDens-S0`, or top 2 installed) instead of all 7!
 */
export function loadSelectedReviewModelIds(installedNeuralIds: readonly string[]): string[] {
  const avail = new Set(installedNeuralIds);
  if (avail.size === 0) return [];
  try {
    const raw = localStorage.getItem(SELECTED_REVIEW_MODELS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const valid = parsed.filter((id): id is string => typeof id === 'string' && avail.has(id));
        if (valid.length > 0) return valid;
      }
    }
  } catch {
    // ignore
  }
  const defaults: string[] = [];
  for (const pref of ['aug-bc-s0', 'kdens-s0']) {
    if (avail.has(pref)) defaults.push(pref);
  }
  if (defaults.length > 0) return defaults;
  return installedNeuralIds.slice(0, Math.min(2, installedNeuralIds.length));
}

export function saveSelectedReviewModelIds(ids: readonly string[]): void {
  try {
    localStorage.setItem(SELECTED_REVIEW_MODELS_KEY, JSON.stringify(Array.from(new Set(ids))));
  } catch {
    // ignore
  }
}

export interface TablePreset {
  id: string;
  name: string;
  tierLabel: '초급~중급' | '고급' | '최상급';
  tierColor: string;
  desc: string;
  techDesc: string;
  seats: [string, string, string]; // South, West, North AI model IDs
}

export const TABLE_PRESETS: readonly TablePreset[] = [
  {
    id: 'quick-local',
    name: '입문 연습 탁 (기초 봇)',
    tierLabel: '초급~중급',
    tierColor: '#10b981',
    desc: '입문자가 쉽게 연습해볼 수 있는 규칙 기반 봇 3종과 대국해요 (코칭·복기는 딥러닝 AI 사용)',
    techDesc: '연습용 휴리스틱 봇 3종 · 코칭/복기 제외',
    seats: ['builtin-beginner', 'builtin-tactical', 'builtin-aggressive'],
  },
  {
    id: 'diverse-allstars',
    name: '추천 AI 올스타 탁',
    tierLabel: '고급',
    tierColor: '#3b82f6',
    desc: '빠른 고수 · 실전 공격형 · 샹텐 정석 AI와 대국해요',
    techDesc: 'KDens-S0 · Mars-PPO · Arthals20',
    seats: ['kdens-s0', 'mars-transformer-ppo', 'arthals-resnet20'],
  },
  {
    id: 'defense-vs-offense',
    name: '정석·수비·공격 밸런스 탁',
    tierLabel: '고급',
    tierColor: '#8b5cf6',
    desc: '교과서 정석 · 단단한 수비 · 과감한 공격 AI가 한 탁에 모여요',
    techDesc: 'Aug-BC · FieldClone · Mars-PPO',
    seats: ['aug-bc-s0', 'fieldclone-def', 'mars-transformer-ppo'],
  },
  {
    id: 'ace-challenge',
    name: '에이스 도전 탁',
    tierLabel: '최상급',
    tierColor: '#ef4444',
    desc: '대회 2위 최강 앙상블 포함 최고 실력 AI들과 진검승부해요',
    techDesc: 'KDens3 앙상블 · FieldClone · Aug-BC',
    seats: ['kdens3-master', 'fieldclone-def', 'aug-bc-s0'],
  },
];
