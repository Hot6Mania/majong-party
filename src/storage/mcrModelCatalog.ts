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

export interface McrModelBenchmarkStats {
  /** 7종 9,240국(245 가상 일장전) 복식 리그 실측 순위 */
  rank: number;
  /** 16국 가상 일장전 공식 4·2·1·0 평균 표준점수 (기준 1.75 MP) */
  avgMp: number;
  /** Plackett-Luce Elo */
  elo: number;
  /** 일장전 1위율 (%) */
  firstRatePct: number;
  /** 전체 9,240국 화료율 (%) */
  winRatePct: number;
  /** 전체 9,240국 방총률 (%) */
  dealInRatePct: number;
  /** 전체 9,240국 후로국 비율 (%) */
  meldRatePct: number;
  /** 화료 시 평균 순수 역점 */
  avgPureFan: number;
  /** 1:3 평균 상성 국당 득실 */
  h2h1v3AvgPts: number;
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
  /** Empirical 9,240-round (245 virtual full matches) duplicate-mahjong benchmark stats */
  benchmarkStats?: McrModelBenchmarkStats;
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
    id: 'aug-bc-s0',
    name: 'Aug-BC 40B',
    shortName: 'Aug-BC',
    engine: 'resfused38',
    tier: '최상급',
    styleTag: '실측 1위 · 추천 코치 1순위 · 교과서 정석',
    sizeLabel: '28.7 MB',
    sizeBytes: 28_730_000,
    friendlyDesc: '9,240국 복식 리그 실측 종합 1위(2.46 MP · 화료율 29.5%)에 빛나는 교과서형 최상급 AI예요. 인간 고수 기보의 직관적인 정석 수순을 그대로 배울 수 있어 실시간 AI 코치 1순위로 추천해요.',
    techSpec: '증강 기보 행동복제 40블록 ResNet · 38×4×9 입력 · 실측 9,240국 종합 1위 (2.46 MP · 1:3 평균 +5.50점/국)',
    benchmarkStats: {
      rank: 1,
      avgMp: 2.46,
      elo: 1564,
      firstRatePct: 41,
      winRatePct: 29.5,
      dealInRatePct: 16.6,
      meldRatePct: 62.6,
      avgPureFan: 13.5,
      h2h1v3AvgPts: 5.5,
    },
    detailedGuide: {
      strengths: [
        '9,240국(245 일장전) 복식 리그 종합 1위 (일장전 평균 2.46 MP · 국당 +4.75점 · 1:3 평균 상성 +5.50점 1위)',
        '6개 상대 전원과의 1:3 양방향 상성에서 모두 우위 · 화료율 29.5%(1위) & 추론 속도 12.3ms(공동 1위)',
        '인간 고수 기보에 가장 가까운 직관적 정석 수순으로 실시간 코칭·복기 학습 효과가 가장 뛰어남',
      ],
      playstyle: '군더더기 없는 교과서형 최상위 강자. 62.6%의 경쾌한 후로 전개와 12.5순의 빠른 화료 속도로 8점 이상 역을 안정적으로 완성합니다.',
      architecture: '좌우/수패 대칭 데이터 증강(Augmentation) 기보 기반 행동복제(BC) 40블록 Fused ResNet (38×4×9 특징맵).',
      bestFor: '실시간 AI 코칭(추천 1순위), 정석 기준선 패보 복기, 최상위 진검승부',
      caveats: 'EV·방총률·8점 달성률 보조 지표를 함께 보고 싶을 때는 복기 엔진 비교에서 Mars-PPO를 같이 켜 두면 좋습니다.',
      sourceUrl: 'https://huggingface.co/Dannibal/ijcai-mahjong-ckpts-2026',
      deepSpecs: [
        { label: '원본 체크포인트', value: 'ckpt/aug/aug_128x40_s0.pkl' },
        { label: '입력 텐서', value: 'obs (1, 38, 4, 9) + mask (1, 235)' },
        { label: '신경망 백본', value: 'ResFused 128ch × 40 Residual Blocks (28.7 MB FP16 ONNX)' },
        { label: '학습 방식', value: '수패(만·통·삭) 순열·좌우 대칭 증강(Data Augmentation) 기반 지도학습 행동복제(BC)' },
        { label: '실측 성적 (9,240국)', value: '종합 1위 · 일장전 2.46 MP (1위율 41%) · Elo 1564 · 화료 29.5% · 방총 16.6%' },
      ],
      repoNotes: [
        'Dannibal 레포지토리의 대칭 증강 행동복제(Behavioral Cloning) 40블록 체크포인트입니다.',
        '작연 9,240국 복식 리그 실측에서 KDens-S0·KDens3와 함께 압도적 최상급 3강을 형성하며, 1:3 평균 상성(+5.50점/국)과 화료율(29.5%) 1위를 기록했습니다.',
      ],
    },
    description: '9,240국 복식 리그 실측 종합 1위(2.46 MP · 화료율 29.5%)에 빛나는 교과서형 최상급 AI예요. 실시간 AI 코치 1순위로 추천해요.',
    sourceRepo: 'Dannibal/ijcai-mahjong-ckpts-2026',
    license: 'MIT',
    localFiles: ['aug_s0.fp16.onnx'],
    remoteUrls: ['/api/model-proxy?file=aug_s0.fp16.onnx'],
    installHint: 'npm run prepare:models 또는 아래 파일 등록으로 aug_s0.fp16.onnx를 추가할 수 있어요.',
    accentColor: '#ec4899', // Aug-BC: 로즈 핑크
  },
  {
    id: 'kdens-s0',
    name: 'KDens-S0',
    shortName: 'KDens-S0',
    engine: 'resfused38',
    tier: '최상급',
    styleTag: '실측 공동 1위 · 1위율 42% · 최속 고수',
    sizeLabel: '26.5 MB',
    sizeBytes: 26_564_407,
    friendlyDesc: '9,240국 복식 리그 일장전 평균 2.46 MP 공동 1위 · 1위율 42%(전체 1위)를 기록한 최상급 단일 모델이에요. KDens3보다 3배 빠른 속도로 최강급 진검승부를 즐길 수 있어요.',
    techSpec: 'KDens3 단일 증류 128×40 Fused ResNet · 26.5 MB · 실측 9,240국 공동 1위 (2.46 MP · 1위율 42%)',
    benchmarkStats: {
      rank: 2,
      avgMp: 2.46,
      elo: 1550,
      firstRatePct: 42,
      winRatePct: 29.2,
      dealInRatePct: 17.1,
      meldRatePct: 60.2,
      avgPureFan: 13.3,
      h2h1v3AvgPts: 4.76,
    },
    detailedGuide: {
      strengths: [
        '9,240국 복식 리그 일장전 평균 2.46 MP 공동 1위 · 일장전 1위율 42%(전체 최다)',
        'KDens3 앙상블 대비 용량·추론 시간 1/3 수준(12.3ms)으로 최상급 기력을 가장 쾌적하게 실행',
        '하위 티어 상대로 1:3 압살력(FieldClone 상대 4.00 MP 전승급)이 탁월함',
      ],
      playstyle: '빠르고 날카로운 실전 최상급 밸런스형. 12.5순의 빠른 템포와 매끄러운 8점 복합역 구성으로 일장전 톱(1위)을 가장 자주 차지합니다.',
      architecture: 'KDens3 앙상블의 s0 단일 지식 증류 체크포인트(128×40 Fused ResNet, 38×4×9 입력, FP16 ONNX).',
      bestFor: '빠른 속도와 최상급 기력을 동시에 원할 때, Aug-BC와 함께 2종 정밀 복기 조합',
      caveats: 'EV·방총률·8점 달성률 등 멀티헤드 보조 지표는 Mars-PPO에서 별도로 제공합니다.',
      sourceUrl: 'https://huggingface.co/Dannibal/ijcai-mahjong-ckpts-2026',
      deepSpecs: [
        { label: '원본 체크포인트', value: 'champion/kdens_s0_fp16.npz (KDens3 단일 학생 s0)' },
        { label: '입력 텐서', value: 'obs (1, 38, 4, 9) + mask (1, 235)' },
        { label: '신경망 백본', value: 'ResFused 128ch × 40 Residual Blocks (80 Conv3×3 + Stem + 2-Layer MLP)' },
        { label: '실측 성적 (9,240국)', value: '공동 1위 · 일장전 2.46 MP (1위율 42%) · Elo 1550 · 화료 29.2% · 방총 17.1%' },
      ],
      repoNotes: [
        'KDens3 앙상블을 구성하는 3개의 지식 증류 학생 중 대표 체크포인트(s0)만 단독 추출한 모델입니다.',
        '작연 9,240국 실측에서 앙상블 본체(KDens3) 및 Aug-BC와 오차범위 내 동급 최상위 3강(2.46 MP)을 기록하면서도 추론 속도는 3배 빠릅니다.',
      ],
    },
    description: '9,240국 복식 리그 일장전 2.46 MP 공동 1위 · 1위율 42%를 기록한 최상급 단일 AI예요. 3배 빠른 속도로 최강급 승부를 즐기기 좋아요.',
    sourceRepo: 'Dannibal/ijcai-mahjong-ckpts-2026',
    license: 'MIT',
    localFiles: ['kdens_s0.fp16.onnx'],
    remoteUrls: ['/api/model-proxy?file=kdens_s0.fp16.onnx'],
    accentColor: '#f59e0b', // KDens-S0: 앰버 골드
  },
  {
    id: 'kdens3-master',
    name: 'KDens3 앙상블',
    shortName: 'KDens3',
    engine: 'resfused38',
    tier: '최상급',
    styleTag: '대회 2위 · Elo 1위 · 추천 복기 (최상급)',
    sizeLabel: '79.5 MB',
    sizeBytes: 79_694_054,
    friendlyDesc: 'IJCAI-2026 대회 2위 3모델 앙상블이에요. 9,240국 실측 Plackett-Luce Elo 1위(1567)와 최저 4위율(7%)로 가장 흔들림 없는 완성형 에이스 상대예요.',
    techSpec: 'IJCAI-2026 국표마작 2위 · 128×40 Fused ResNet 3모델 앙상블 · 실측 Elo 1위 (1567) · 4위율 7% 최저',
    benchmarkStats: {
      rank: 3,
      avgMp: 2.36,
      elo: 1567,
      firstRatePct: 36,
      winRatePct: 29.1,
      dealInRatePct: 16.8,
      meldRatePct: 61.8,
      avgPureFan: 13.2,
      h2h1v3AvgPts: 4.22,
    },
    detailedGuide: {
      strengths: [
        'IJCAI-2026 국표마작 AI 대회 2위 · 작연 9,240국 실측 Plackett-Luce Elo 1위(1567)',
        '서로 다른 3개 40블록 ResNet의 소프트맥스 확률을 앙상블해 일장전 4위율(7%)이 전체 최저',
        '안정적인 공방 밸런스로 편차 없는 정밀 복기 기준점 역할 수행',
      ],
      playstyle: '기복이 가장 적은 안정형 최상급 밸런스. 1~2위 합산 비율이 71%에 달하며 좀처럼 4위(라스)로 무너지지 않는 단단한 운영을 보여줍니다.',
      architecture: '38채널×4×9 보드 텐서 입력 → 128채널 40블록 Fused ResNet 3개(s0·s1·s2)를 각각 FP16 ONNX로 추론한 뒤 소프트맥스 확률 평균 앙상블.',
      bestFor: '최상급 3강 진검승부, 중요한 대국의 다중 엔진 정밀 비교 기준점',
      caveats: '3개 모델을 모두 실행하므로 용량(79.5 MB)과 추론 시간(36.7ms)이 단일 모델 대비 약 3배 큽니다. 빠른 대국에는 Aug-BC나 KDens-S0가 쾌적합니다.',
      sourceUrl: 'https://huggingface.co/Dannibal/ijcai-mahjong-ckpts-2026',
      deepSpecs: [
        { label: '원본 체크포인트', value: 'champion/kdens_s{0,1,2}_fp16.npz (3-Model Ensemble)' },
        { label: '입력 텐서', value: 'obs (1, 38, 4, 9) 보드 특징맵 + mask (1, 235) 합법 액션 마스크' },
        { label: '신경망 백본', value: 'ResFused 128ch × 40 Residual Blocks × 3 Softmax Ensemble' },
        { label: '실측 성적 (9,240국)', value: 'Elo 1567(1위) · 일장전 2.36 MP (라스율 7% 최저) · 화료 29.1% · 방총 16.8%' },
      ],
      repoNotes: [
        'Dannibal의 IJCAI-2026 국표마작 챔피언 체크포인트로, 다수 교사(Teacher) 모델의 정책 분포를 3개의 40블록 Fused ResNet 학생(s0·s1·s2)으로 지식 증류(Knowledge Distillation)해 학습한 앙상블입니다.',
        '작연 9,240국 실측에서 3모델 평균 효과로 일장전 4위율(7%) 최저 및 Plackett-Luce Elo 1위(1567)의 뛰어난 안정성을 입증했습니다.',
      ],
    },
    description: 'IJCAI-2026 대회 2위 3모델 앙상블이에요. 실측 Elo 1위(1567)와 최저 4위율(7%)로 가장 흔들림 없는 완성형 에이스예요.',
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
    id: 'arthals-resnet20',
    name: 'Arthals ResNet20',
    shortName: 'Arthals20',
    engine: 'arthals60',
    tier: '고급',
    styleTag: '최저 방총률 16.2% · 패 효율 균형형',
    sizeLabel: '30.0 MB',
    sizeBytes: 30_000_000,
    friendlyDesc: '9,240국 실측 전체 최저 방총률(16.2%)을 기록한 패 효율·균형형 고급 AI예요. 샹텐 수와 유효패를 정교하게 계산해 군더더기 없이 패를 정리해요.',
    techSpec: 'MCR-Masters 20블록 ResNet · 60×4×9 + 117-vec · 실측 4위 (1.70 MP · 최저 방총률 16.2%)',
    benchmarkStats: {
      rank: 4,
      avgMp: 1.7,
      elo: 1499,
      firstRatePct: 19,
      winRatePct: 22.6,
      dealInRatePct: 16.2,
      meldRatePct: 62.3,
      avgPureFan: 13.5,
      h2h1v3AvgPts: 0.73,
    },
    detailedGuide: {
      strengths: [
        '9,240국 실측 전체 최저 방총률(16.2%) · 일장전 평균 1.70 MP(Elo 1499, 고급 중위권 선두)',
        '117차원 정밀 샹텐·유효패 특징 벡터를 신경망에 직접 입력하는 독자 하이브리드 구조',
        '12.5순의 빠른 화료 속도와 깔끔한 패 효율(우케이레) 감각',
      ],
      playstyle: '방총을 억제하면서도 62.3%의 활발한 후로와 빠른 패 효율로 탄탄하게 운영하는 균형형 고급 AI입니다.',
      architecture: '60채널×4×9 보드 특징맵과 117차원 샹텐/형태 벡터를 결합한 20블록 ResNet (MCR-Masters 계열).',
      bestFor: '패 효율(우케이레) 중심 복기, 최상급 3강 도전 전 탄탄한 고급 실전 스파링',
      caveats: '최상급 3강(Aug-BC·KDens 계열) 대비 화료율(22.6% vs ~29.3%)에서 격차가 있어 중상급 실전 상대로 가장 적합합니다.',
      deepSpecs: [
        { label: '원본 구조', value: 'MCR-Masters-Agents SelfVecModel (checkpoint.pkl → FP16 ONNX)' },
        { label: '이중 입력', value: 'obs (1, 60, 4, 9) 60채널 보드맵 + vec (1, 117) 샹텐/형태 벡터 + mask (1, 235)' },
        { label: '신경망 백본', value: '2× Stem Conv(60→128) + 20 Residual Blocks (Conv3×3 + BatchNorm2d + GELU)' },
        { label: '실측 성적 (9,240국)', value: '종합 4위 · 일장전 1.70 MP · Elo 1499 · 화료 22.6% · 방총 16.2%(최저)' },
      ],
      repoNotes: [
        '순수 보드 텐서만 입력하는 ResFused(38ch)와 달리, 60채널 확장 보드 특징맵에 117차원 정밀 샹텐·유효패·특수형 벡터(`vec`)를 MLP 말단에서 결합합니다.',
        '작연 9,240국 실측에서 전체 최저 방총률(16.2%)과 중위권 기준선(국당 +0.00점, 1.70 MP)을 기록했습니다.',
      ],
    },
    description: '9,240국 실측 최저 방총률(16.2%)을 기록한 패 효율·균형형 고급 AI예요.',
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
    styleTag: '유일한 멘젠 고타점파 · 후로율 36% 최저',
    sizeLabel: '9.8 MB',
    sizeBytes: 9_800_000,
    friendlyDesc: '9.8 MB 초경량 Transformer AI예요. 후로율 36.2%(전체 최저)로 손패를 단단히 쥐고 24점+ 큰 역(13.3%)을 노리는 유일한 멘젠 고타점 정통파예요.',
    techSpec: 'Token Transformer V2 BC · 9.8 MB 초경량 · 실측 5위 (1.60 MP · Elo 1499 · 최저 후로율 36.2%)',
    benchmarkStats: {
      rank: 5,
      avgMp: 1.6,
      elo: 1499,
      firstRatePct: 18,
      winRatePct: 22.4,
      dealInRatePct: 16.3,
      meldRatePct: 36.2,
      avgPureFan: 13.8,
      h2h1v3AvgPts: 0.19,
    },
    detailedGuide: {
      strengths: [
        '9.8 MB 초경량 크기에 Arthals20과 동급 실전 기력(Elo 1499 · 화료 22.4% · 방총 16.3%)',
        '다른 ResNet AI들(후로율 ~62%)과 완전히 다른 멘젠 고타점 기풍(후로율 36.2% 최저 · 24점+ 13.3%)',
        '타패·후로의 전체 시간 순서를 Transformer 어텐션으로 직접 읽어 흐름 대응',
      ],
      playstyle: '후로를 최대한 아끼고 멘젠으로 크게 키우는 정통파. 방총률(16.3%)도 전체 2위로 안정적이며, Mars-PPO보다 실전 기력이 한 단계 높습니다.',
      architecture: '공개 이벤트 시퀀스를 토큰화해 Self-Attention으로 처리하는 Token Transformer V2 (행동복제 사전학습 버전).',
      bestFor: '멘젠 고타점 관점으로 수순을 비교하고 싶을 때, 초경량 용량으로 고급 AI 대국',
      caveats: 'EV·방총률·8점 달성률 보조 헤드 출력은 강화학습 버전인 Mars-PPO에서 제공됩니다.',
      sourceUrl: 'https://github.com/Mars-Dingdang/Botzone-Chinese-Standard-Mahjong',
      deepSpecs: [
        { label: '원본 체크포인트', value: 'artifacts/botzone_model_bc.pt (TokenTransformer V2 BC)' },
        { label: '입력 토큰', value: 'features (1, 256, 12) 이벤트 시퀀스 + actions (1, A, 4, 12) 동적 후보 토큰' },
        { label: '신경망 백본', value: 'Event-Token Self-Attention Transformer (9.8 MB FP16 ONNX)' },
        { label: '실측 성적 (9,240국)', value: '종합 5위 · 일장전 1.60 MP · Elo 1499 · 후로율 36.2%(최저) · 방총 16.3%' },
      ],
      repoNotes: [
        'Mars-Dingdang의 Botzone 국표마작 AI 프로젝트에서 지도학습 행동복제(BC)로 사전학습된 체크포인트입니다.',
        '작연 9,240국 복식 리그에서 후속 PPO 모델(Mars-PPO)보다 뚜렷하게 높은 승률(1.60 MP vs 0.90 MP)과 가장 뚜렷한 멘젠 고타점 개성(후로율 36.2%)을 입증했습니다.',
      ],
    },
    description: '9.8 MB 초경량 Transformer AI예요. 후로율 36.2%(최저)로 큰 역을 노리는 유일한 멘젠 고타점파예요.',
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
    styleTag: 'EV/방총/8점 보조 지표 · 멘젠 고타점형',
    sizeLabel: '10.6 MB',
    sizeBytes: 10_640_000,
    friendlyDesc: '기대 점수(EV)·방총률·8점 달성률·타점 구간까지 7개 지표를 동시에 출력하는 분석 특화 AI예요. 순수 대국 기력은 Aug-BC·KDens 계열보다 낮아 보조 지표 참고용으로 활용하세요.',
    techSpec: 'Token Transformer V2 PPO · 7-헤드 멀티출력(EV/방총/8점) · 실측 6위 (0.90 MP · 평균 역점 13.9점)',
    benchmarkStats: {
      rank: 6,
      avgMp: 0.9,
      elo: 1411,
      firstRatePct: 11,
      winRatePct: 16.3,
      dealInRatePct: 17.2,
      meldRatePct: 37.9,
      avgPureFan: 13.9,
      h2h1v3AvgPts: -4.11,
    },
    detailedGuide: {
      strengths: [
        '작연에서 유일하게 기대점수(EV)·방총률·8점 달성률·화료 확률·타점 5구간을 1회 추론으로 동시 산출',
        '10.6 MB 초경량 크기 · 24점+ 고타점 화료 비율 14.2%(평균 역점 13.9점)',
        '패보 복기의 국면 기대 EV 추이 그래프 및 보조 지표 교차 확인에 유용',
      ],
      playstyle: '낮은 후로율(37.9%)과 고타점 지향(24점+ 14.2%)의 하이리스크형. 강화학습(PPO) 특성상 화료율(16.3%)이 낮아져 순수 기력은 Mars-BC 및 최상급 3강 대비 한 수 아래입니다.',
      architecture: 'Mars-BC(Token Transformer V2) 기반 PPO 자기대국 강화학습 + 7개 멀티태스크 보조 헤드.',
      bestFor: '국면 EV 추이 · 8점 달성률 참고, Aug-BC·KDens-S0와 다중 엔진 교차 비교, 중상급 입문 대국',
      caveats: '9,240국 실측에서 순수 실전 기력은 Aug-BC(2.46 MP)·KDens-S0(2.46 MP)·Mars-BC(1.60 MP)보다 낮게 측정됐으므로, 실전 코칭 기본값은 Aug-BC를 권장합니다.',
      sourceUrl: 'https://github.com/Mars-Dingdang/Botzone-Chinese-Standard-Mahjong',
      deepSpecs: [
        { label: '원본 체크포인트', value: 'artifacts/botzone_model.pt (TokenTransformer V2 PPO)' },
        { label: '입력 토큰', value: 'features (1, 256, 12) + actions (1, A, 4, 12) 동적 액션 축 + 3종 Mask' },
        { label: '7-헤드 멀티출력', value: 'logits · value(EV) · outcome · fan_logits(5구간) · action_outcome · action_fan_logits · belief_logits' },
        { label: '실측 성적 (9,240국)', value: '종합 6위 · 일장전 0.90 MP · Elo 1411 · 화료 16.3% · 평균 역점 13.9점' },
      ],
      repoNotes: [
        'Mars-Dingdang의 Botzone 국표마작 PPO 강화학습 모델로, 상태 기대점수(`value`)와 액션별 화료·방총·8점 확률을 함께 예측하는 7-헤드 멀티태스크 구조입니다.',
        '작연 9,240국 복식 리그에서 BC 모델 대비 화료율 하락(22.4% → 16.3%)이 관찰되어, 기본 코치는 Aug-BC로 두고 Mars-PPO는 EV/방총 보조 지표 비교용으로 포지셔닝했습니다.',
      ],
    },
    description: '기대 점수(EV)·방총률·8점 달성률까지 7개 지표를 동시에 출력하는 분석 특화 AI예요. Aug-BC·KDens-S0와 교차 비교하기 좋아요.',
    sourceRepo: 'Mars-Dingdang/Botzone-Chinese-Standard-Mahjong',
    license: 'Open Source',
    localFiles: ['mars_transformer_ppo.fp16.onnx'],
    remoteUrls: ['/api/model-proxy?file=mars_transformer_ppo.fp16.onnx'],
    accentColor: '#a855f7', // Mars-PPO: 일렉트릭 바이올렛
  },
  {
    id: 'fieldclone-def',
    name: 'FieldClone',
    shortName: 'FieldClone',
    engine: 'resfused38',
    tier: '고급',
    styleTag: '실전 유저 풀 모방 · 최고 고타점 14.2점',
    sizeLabel: '28.7 MB',
    sizeBytes: 28_730_000,
    friendlyDesc: 'Botzone 일반 실전 유저 풀의 기풍을 모방한 딥러닝 입문 상대예요. 최상급 3강이 버거울 때 도전하기 좋고, 화료 시 평균 역점(14.2점 · 24점+ 15.2%)이 전체에서 가장 커요.',
    techSpec: 'Botzone 실전 필드 모방(Field Clone) 40블록 ResNet · 실측 7위 (0.78 MP · 최고 평균 역점 14.2점)',
    benchmarkStats: {
      rank: 7,
      avgMp: 0.78,
      elo: 1411,
      firstRatePct: 7,
      winRatePct: 15.6,
      dealInRatePct: 18.0,
      meldRatePct: 50.2,
      avgPureFan: 14.2,
      h2h1v3AvgPts: -6.18,
    },
    detailedGuide: {
      strengths: [
        'Botzone 일반 유저 풀(Field)의 실제 타패·후로 패턴을 모방해 딥러닝 AI 첫 입문 상대로 적합',
        '9,240국 실측 화료 시 평균 역점 14.2점(1위) · 16점+ 30.3%(1위) · 24점+ 15.2%(1위)의 한 방 화력',
        '12.3ms의 빠른 단일 40블록 ResFused 추론 속도',
      ],
      playstyle: '실제 온라인 일반 대국자 풀을 모방한 한 방 고타점형. 화료율(15.6%)과 수비 정밀도(방총률 18.0%)는 최상급 3강보다 느슨해 기초 봇에서 딥러닝 AI로 넘어가는 징검다리 상대로 좋습니다.',
      architecture: '위험도 예측기(DealIn-PC-V2) 학습용 Botzone 일반 필드 분포 모방 40블록 Fused ResNet (38×4×9 입력).',
      bestFor: '기초 봇은 너무 쉽고 최상급 3강(Aug-BC·KDens)은 아직 버거울 때의 딥러닝 실전 입문 상대',
      caveats: '원래 Botzone 일반 필드 모방 모델이므로 정밀 코칭·복기에는 Aug-BC나 KDens-S0·KDens3를 사용해 주세요.',
      sourceUrl: 'https://huggingface.co/Dannibal/ijcai-mahjong-ckpts-2026',
      deepSpecs: [
        { label: '원본 체크포인트', value: 'ckpt/danger/fieldclone_strong.pkl (Botzone Field Clone)' },
        { label: '입력 텐서', value: 'obs (1, 38, 4, 9) + mask (1, 235)' },
        { label: '신경망 백본', value: 'ResFused 128ch × 40 Residual Blocks (28.7 MB FP16 ONNX)' },
        { label: '실측 성적 (9,240국)', value: '종합 7위 · 일장전 0.78 MP · Elo 1411 · 평균 역점 14.2점(1위) · 방총 18.0%' },
      ],
      repoNotes: [
        'Dannibal 레포지토리의 위험도 예측기(`DealIn-PC-V2`) 학습을 위해 Botzone 일반 대국자 풀(Field)의 버림패 분포를 모방 학습한 체크포인트(`fieldclone_strong`)입니다.',
        '작연 9,240국 실측에서 딥러닝 모델 중 가장 접근하기 쉬운 난이도(0.78 MP)이자 가장 큰 평균 화료 타점(14.2점, 24점+ 15.2%)을 보여 입문용 딥러닝 상대로 자리잡았습니다.',
      ],
    },
    description: 'Botzone 일반 실전 유저 풀을 모방한 딥러닝 입문 상대예요. 화료 시 평균 역점(14.2점)이 가장 크고 최상급 AI 도전 전 연습하기 좋아요.',
    sourceRepo: 'Dannibal/ijcai-mahjong-ckpts-2026',
    license: 'MIT',
    localFiles: ['fieldclone.fp16.onnx'],
    remoteUrls: ['/api/model-proxy?file=fieldclone.fp16.onnx'],
    installHint: 'npm run prepare:models 또는 아래 파일 등록으로 fieldclone.fp16.onnx를 추가할 수 있어요.',
    accentColor: '#14b8a6', // FieldClone: 틸 제이드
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

const SELECTED_REVIEW_MODELS_KEY = 'mahjong_party_review_selected_models_v3';

/**
 * Loads the user's preferred subset of installed deep-learning models for AI review & comparison.
 * Defaults to our top 2 recommended top-tier engines (`Aug-BC` + `KDens3`, falling back to `KDens-S0`
 * if `KDens3` isn't installed yet) so reviews get both #1 textbook policy and #1 Elo 3-model ensemble.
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
  if (avail.has(DEFAULT_COACH_MODEL_ID)) defaults.push(DEFAULT_COACH_MODEL_ID);
  if (avail.has('kdens3-master')) {
    defaults.push('kdens3-master');
  } else if (avail.has('kdens-s0')) {
    defaults.push('kdens-s0');
  }
  if (defaults.length > 0) return defaults;
  for (const pref of ['arthals-resnet20', 'mars-transformer-bc', 'fieldclone-def']) {
    if (avail.has(pref)) return [pref];
  }
  return installedNeuralIds.slice(0, 1);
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
    name: '고급 실전 밸런스 탁',
    tierLabel: '고급',
    tierColor: '#3b82f6',
    desc: '최저 방총 패 효율 · 멘젠 고타점 · 일반 풀 모방 딥러닝 3종과 대국해요',
    techDesc: 'Arthals20 · Mars-BC · FieldClone',
    seats: ['arthals-resnet20', 'mars-transformer-bc', 'fieldclone-def'],
  },
  {
    id: 'defense-vs-offense',
    name: '추천 AI 올스타 탁',
    tierLabel: '고급',
    tierColor: '#8b5cf6',
    desc: '실측 1위 정석 코치 · 패 효율 · 멘젠 고타점 등 서로 다른 3대 아키텍처가 모여요',
    techDesc: 'Aug-BC · Arthals20 · Mars-BC',
    seats: ['aug-bc-s0', 'arthals-resnet20', 'mars-transformer-bc'],
  },
  {
    id: 'ace-challenge',
    name: '최상급 3강 진검승부 탁',
    tierLabel: '최상급',
    tierColor: '#ef4444',
    desc: '9,240국 복식 리그 최상위 3강(Aug-BC · KDens-S0 · KDens3)과 진검승부해요',
    techDesc: 'Aug-BC · KDens-S0 · KDens3 앙상블',
    seats: ['aug-bc-s0', 'kdens-s0', 'kdens3-master'],
  },
];
