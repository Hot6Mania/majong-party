/**
 * Catalog of all supported local MCR (Chinese Official Mahjong) AI models.
 * Terminology follows docs/MCR_GLOSSARY.md.
 * Keeps all user-facing copy concise, factual, and free of hype or parenthetical clutter.
 */

export type McrAiEngineKind =
  | 'heuristic'
  | 'resfused38'
  | 'resfused38_fold'
  | 'arthals60'
  | 'hzl96'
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
  /** 심층 기술 사양표 */
  deepSpecs?: Array<{ label: string; value: string }>;
  /** 원 레포지토리 분석 기반 요약 메모 */
  repoNotes?: string[];
}

export interface McrModelBenchmarkStats {
  /** 정예 9종 10,656국 복식 리그 실측 순위 */
  rank: number;
  /** 16국 가상 일장전 공식 4·2·1·0 평균 표준점수 (기준 1.75 MP) */
  avgMp: number;
  /** Plackett-Luce Elo */
  elo: number;
  /** 일장전 1위율 (%) */
  firstRatePct: number;
  /** 전체 10,656국 화료율 (%) */
  winRatePct: number;
  /** 전체 10,656국 방총률 (%) */
  dealInRatePct: number;
  /** 전체 10,656국 후로국 비율 (%) */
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
  /** 일반 대국자용 간결한 설명 */
  friendlyDesc: string;
  /** 기술 사양 요약 */
  techSpec: string;
  /** 상세 설명 모달 데이터 */
  detailedGuide: McrModelDetailedGuide;
  /** 9종 10,656국 복식 리그 실측 성적 */
  benchmarkStats?: McrModelBenchmarkStats;
  /** Legacy alias kept equal to friendlyDesc */
  description: string;
  sourceRepo: string;
  license: string;
  /** Local prebuilt asset paths inside /models/ (or multiple for ensemble) */
  localFiles: string[];
  /** Remote download URLs */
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
    styleTag: '연습용 규칙 봇 · 코칭/복기 제외',
    sizeLabel: '0 MB',
    sizeBytes: 0,
    friendlyDesc: '별도 설치 없이 룰과 8점 화료 흐름을 익히는 입문용 규칙 봇입니다. 딥러닝 모델이 아니므로 코칭과 복기에는 쓰지 않습니다.',
    techSpec: '내장 규칙 기반 엔진 · 샹텐수 중심 평가 · 연습 대국 전용',
    detailedGuide: {
      strengths: [
        '모델 다운로드 없이 즉시 4인 연습 대국 시작 가능',
        '단순한 수순으로 진행되어 기초 룰과 역 조합을 익히기 좋음',
      ],
      playstyle: '샹텐수를 줄이는 기본 형태 위주로 느슨하게 타패합니다. 수비 판단이나 복잡한 고타점 전환은 거의 하지 않습니다.',
      architecture: '신경망을 쓰지 않는 순수 TypeScript 규칙 기반 평가 함수입니다.',
      bestFor: '국표마작 기본 규칙, 8점 화료 조건, 화패 보충 흐름을 처음 익힐 때',
      caveats: '연습 대국 전용이며 실시간 코칭과 패보 복기에서는 제외됩니다.',
      deepSpecs: [
        { label: '엔진 유형', value: 'Pure TypeScript 규칙 기반 휴리스틱' },
        { label: '핵심 평가식', value: '표준형 샹텐수 감소 및 고립패 정리' },
        { label: '응답 지연', value: '1 ms 미만' },
      ],
      repoNotes: [
        '가중치 다운로드 없이 즉시 연습 대국을 열 수 있도록 내장된 입문 봇입니다.',
      ],
    },
    description: '별도 설치 없이 룰과 8점 화료 흐름을 익히는 입문용 규칙 봇입니다. 딥러닝 모델이 아니므로 코칭과 복기에는 쓰지 않습니다.',
    sourceRepo: '작연 내장 엔진',
    license: 'MIT',
    localFiles: [],
    accentColor: '#10b981',
  },
  {
    id: 'builtin-tactical',
    name: '연회 전술 봇',
    shortName: '전술형',
    engine: 'heuristic',
    tier: '중급',
    styleTag: '연습용 규칙 봇 · 8점 루트 중심',
    sizeLabel: '0 MB',
    sizeBytes: 0,
    friendlyDesc: '혼일색·단요·삼원각 등 8점 이상 실전 역 루트와 기본 안전패를 함께 따지는 중급 연습용 규칙 봇입니다. 코칭과 복기에는 쓰지 않습니다.',
    techSpec: '내장 규칙 기반 엔진 · 8점 역 기대치와 간이 현물 안전도 평가 · 연습 대국 전용',
    detailedGuide: {
      strengths: [
        '다운로드 없이 8점 이상 역 구성을 시도하는 중급 연습 상대',
        '상대 버림패 흐름에 맞춰 기본적인 현물 안전패 선택 시도',
      ],
      playstyle: '국표마작에서 자주 나오는 8점 이상 역 루트에 가중치를 두며 속도와 타점의 균형을 맞춥니다.',
      architecture: '역 기대치, 샹텐 효율, 간이 안전도를 선형 결합한 규칙 기반 엔진입니다.',
      bestFor: '초심자 봇 이후 딥러닝 AI로 넘어가기 전 워밍업 연습',
      caveats: '연습 대국 전용이며 실전 코칭과 패보 복기에는 딥러닝 AI를 사용하세요.',
      deepSpecs: [
        { label: '엔진 유형', value: 'Pure TypeScript 전술 휴리스틱' },
        { label: '핵심 평가식', value: '혼일·단요·삼원각·칠대·청룡 기대치 + 간이 안전도' },
        { label: '응답 지연', value: '2 ms 미만' },
      ],
      repoNotes: [
        '핵심 8점 역 루트 점수와 간이 안전도를 결합해 타패하는 내장 중급 봇입니다.',
      ],
    },
    description: '혼일색·단요·삼원각 등 8점 이상 실전 역 루트와 기본 안전패를 함께 따지는 중급 연습용 규칙 봇입니다. 코칭과 복기에는 쓰지 않습니다.',
    sourceRepo: '작연 내장 엔진',
    license: 'MIT',
    localFiles: [],
    accentColor: '#3b82f6',
  },
  {
    id: 'builtin-aggressive',
    name: '연회 고득점 봇',
    shortName: '고득점형',
    engine: 'heuristic',
    tier: '중급',
    styleTag: '연습용 규칙 봇 · 큰 역 지향',
    sizeLabel: '0 MB',
    sizeBytes: 0,
    friendlyDesc: '청일색·혼일색·팽팽화·칠대 같은 큰 역을 우선 노리는 중급 연습용 규칙 봇입니다. 코칭과 복기에는 쓰지 않습니다.',
    techSpec: '내장 규칙 기반 엔진 · 고타점 역 가중 탐색 · 연습 대국 전용',
    detailedGuide: {
      strengths: [
        '청일색·혼일색·팽팽화 등 큰 역을 지향하는 공격적 연습 상대',
        '상대의 적극적인 후로와 고타점 전개에 대응하는 연습에 유용',
      ],
      playstyle: '빠른 소점 화료보다 큰 역 루트를 유지하는 비중이 높습니다.',
      architecture: '일색계·대자계 역 가중치를 높인 규칙 기반 탐색 엔진입니다.',
      bestFor: '상대의 고타점 후로 압박에 대응하는 연습',
      caveats: '연습 대국 전용이며 코칭과 패보 복기에는 사용할 수 없습니다.',
      deepSpecs: [
        { label: '엔진 유형', value: 'Pure TypeScript 고타점 지향 휴리스틱' },
        { label: '핵심 평가식', value: '청일색·혼일색·팽팽화·칠대·삼원계 가중치 강화' },
        { label: '응답 지연', value: '2 ms 미만' },
      ],
      repoNotes: [
        '고타점 역 유지 가중치를 높여 상대 큰 손 대응 훈련용으로 설계된 내장 봇입니다.',
      ],
    },
    description: '청일색·혼일색·팽팽화·칠대 같은 큰 역을 우선 노리는 중급 연습용 규칙 봇입니다. 코칭과 복기에는 쓰지 않습니다.',
    sourceRepo: '작연 내장 엔진',
    license: 'MIT',
    localFiles: [],
    accentColor: '#f97316',
  },
  {
    id: 'hzl-rlv6-m250',
    name: 'HZL RLV6 m250',
    shortName: 'HZL-RLV6',
    engine: 'hzl96',
    tier: '최상급',
    styleTag: '기본 추천 코치 · 10만국 1위 · 1:3 상성 전승',
    sizeLabel: '93.4 MB',
    sizeBytes: 93_440_000,
    friendlyDesc: 'SE-FiLM ResNet과 공간 어텐션을 결합한 대형 강화학습 AI입니다. 상위 5종 10만국 정밀 평가에서 일장전 1.80 MP, 국당 +0.19점, 화료율 24.9%, 1:3 상성 4종 전승으로 종합 1위를 기록해 기본 추천 코치로 지정되었습니다.',
    techSpec: 'SE-FiLM ResNet20 256ch + 2L 8H Attention + RL · 10만국 1.80 MP 1위 · 1v3 +0.48 · 35.0ms',
    benchmarkStats: {
      rank: 1,
      avgMp: 1.8,
      elo: 1494,
      firstRatePct: 26,
      winRatePct: 24.9,
      dealInRatePct: 17.8,
      meldRatePct: 64.2,
      avgPureFan: 13.1,
      h2h1v3AvgPts: 0.48,
    },
    detailedGuide: {
      strengths: [
        '상위 5종 100,160국 정밀 평가 종합 1위 1.80 MP · 1위율 26.5% · 국당 +0.19점 1위',
        '10만국 1:3 상성 평균 +0.48점 1위로 나머지 4종 전원 상대 순수 우위 기록',
        '9종 10,656국 통합 평가에서도 Elo 1537 · 1:3 +3.53점 · 화료율 26.3% 1위',
      ],
      playstyle: '64.2%의 적극적인 후로와 빠른 진행으로 화료율을 끌어올리며, 1:3 구도와 4인 혼합 탁 모두에서 돌파력이 뛰어납니다.',
      architecture: '96×4×9 보드맵과 196차원 벡터를 20블록 SE-FiLM ResNet, 2층 8헤드 공간 어텐션, 강화학습 어댑터로 처리합니다.',
      bestFor: '기본 실시간 AI 코칭, 정밀 패보 복기, 최강 스파링 대국',
      caveats: '93.4 MB 대형 모델이며 수당 약 35ms가 필요합니다. 저사양 모바일에서 빠른 응답이 필요하면 28.7 MB 경량 고속 모델 KD10을 함께 활용할 수 있습니다.',
      sourceUrl: 'https://github.com/hzl-banana/Chinese-Standard-Mahjong',
      deepSpecs: [
        { label: '원본 체크포인트', value: 'RLV6_AUX_ORIG_SCOREFIX_m250' },
        { label: '이중 입력', value: 'obs [1, 96, 4, 9] + vec [1, 196] + mask [1, 235]' },
        { label: '신경망 백본', value: '20× SE-FiLM ResNet 256ch + 2× 8-Head Spatial Attention' },
        { label: '실측 성적', value: '10만국 1위 1.80 MP · 1v3 +0.48 전승 · 9종 Elo 1537' },
      ],
      repoNotes: [
        'Botzone 최상위권에 오른 SLV3+RLV6 제출 모델 m250을 FP16 ONNX로 변환해 원작 C++ 추론기와 수치 오차 3e-6 이내로 검증했습니다.',
      ],
    },
    description: 'SE-FiLM ResNet과 공간 어텐션을 결합한 대형 강화학습 AI입니다. 상위 5종 10만국 정밀 평가에서 일장전 1.80 MP, 국당 +0.19점, 화료율 24.9%, 1:3 상성 4종 전승으로 종합 1위를 기록해 기본 추천 코치로 지정되었습니다.',
    sourceRepo: 'hzl-banana/Chinese-Standard-Mahjong',
    license: 'Open Source',
    localFiles: ['hzl_rlv6_m250.fp16.onnx'],
    remoteUrls: ['/api/model-proxy?file=hzl_rlv6_m250.fp16.onnx'],
    accentColor: '#e11d48',
  },
  {
    id: 'kdens3-master',
    name: 'KDens3 앙상블',
    shortName: 'KDens3',
    engine: 'resfused38',
    tier: '최상급',
    styleTag: '10만국 2위 · Elo 1525 1위 · 최저 4위율',
    sizeLabel: '79.5 MB',
    sizeBytes: 79_694_054,
    friendlyDesc: '서로 다른 3개 40블록 ResNet의 확률을 합산해 두는 안정형 최상급 AI입니다. 9종 통합 평가 1위, 상위 5종 10만국 정밀 평가 2위와 Elo 1525 1위를 기록했으며 4위율이 가장 낮습니다.',
    techSpec: '128×40 Fused ResNet 3모델 앙상블 · 10만국 1.76 MP 2위 · Elo 1525 · 33.4ms',
    benchmarkStats: {
      rank: 2,
      avgMp: 1.76,
      elo: 1525,
      firstRatePct: 25,
      winRatePct: 24.4,
      dealInRatePct: 17.6,
      meldRatePct: 60.5,
      avgPureFan: 13.2,
      h2h1v3AvgPts: 0.27,
    },
    detailedGuide: {
      strengths: [
        '상위 5종 100,160국 정밀 평가 일장전 1.76 MP 2위 · Elo 1525 1위 · 4위율 24% 최저',
        '10만국 평균 역점 13.2점 1위 · 1:3 상성 평균 +0.27점 2위',
        '9종 10,656국 통합 평가 종합 1위 2.05 MP · 4위율 18% 최저',
      ],
      playstyle: '기복이 적고 순위 방어력이 높습니다. 무리한 승부보다 안정적인 득점과 4위 회피에 강합니다.',
      architecture: '38×4×9 보드 특징맵을 입력받는 128채널 40블록 Fused ResNet 3개의 소프트맥스 확률 평균 앙상블입니다.',
      bestFor: '최상급 스파링 대국, HZL-RLV6와의 정밀 교차 복기 기준선',
      caveats: '3개 모델을 함께 추론하므로 용량 79.5 MB, 수당 약 33ms가 필요합니다. 가벼운 빠른 복기에는 KD10이 더 쾌적합니다.',
      sourceUrl: 'https://huggingface.co/Dannibal/ijcai-mahjong-ckpts-2026',
      deepSpecs: [
        { label: '원본 체크포인트', value: 'champion/kdens_s0, s1, s2 FP16' },
        { label: '입력 텐서', value: 'obs [1, 38, 4, 9] + mask [1, 235]' },
        { label: '신경망 백본', value: 'ResFused 128ch × 40 Blocks × 3 Ensemble' },
        { label: '실측 성적', value: '10만국 2위 1.76 MP · Elo 1525 · 9종 10,656국 1위 2.05 MP' },
      ],
      repoNotes: [
        'IJCAI-2026 국표마작 2위 캠페인의 3모델 지식 증류 앙상블입니다.',
        '9종 통합 평가와 상위 5종 10만국 정밀 평가 모두에서 가장 안정적인 최상위 성적을 유지했습니다.',
      ],
    },
    description: '서로 다른 3개 40블록 ResNet의 확률을 합산해 두는 안정형 최상급 AI입니다. 9종 통합 평가 1위, 상위 5종 10만국 정밀 평가 2위와 Elo 1525 1위를 기록했으며 4위율이 가장 낮습니다.',
    sourceRepo: 'Dannibal/ijcai-mahjong-ckpts-2026',
    license: 'MIT',
    localFiles: ['kdens_s0.fp16.onnx', 'kdens_s1.fp16.onnx', 'kdens_s2.fp16.onnx'],
    remoteUrls: [
      '/api/model-proxy?file=kdens_s0.fp16.onnx',
      '/api/model-proxy?file=kdens_s1.fp16.onnx',
      '/api/model-proxy?file=kdens_s2.fp16.onnx',
    ],
    accentColor: '#ef4444',
  },
  {
    id: 'kd10-s8',
    name: 'KD10-S8',
    shortName: 'KD10',
    engine: 'resfused38',
    tier: '최상급',
    styleTag: '10만국 3위 · 12.6ms 최속 · 고속 코치',
    sizeLabel: '28.7 MB',
    sizeBytes: 28_730_000,
    friendlyDesc: '10개 교사 모델의 기풍을 28.7 MB 단일 신경망으로 압축한 고속 최상급 AI입니다. 상위 5종 10만국 정밀 평가 3위이자 최속 12.6ms 추론 속도로 모바일 코칭과 빠른 일괄 복기에 적합합니다.',
    techSpec: '10-Teacher 증류 128×40 Fused ResNet · 10만국 1.75 MP 3위 · 국당 +0.05점 · 12.6ms',
    benchmarkStats: {
      rank: 3,
      avgMp: 1.75,
      elo: 1500,
      firstRatePct: 25,
      winRatePct: 24.5,
      dealInRatePct: 17.6,
      meldRatePct: 60.4,
      avgPureFan: 13.1,
      h2h1v3AvgPts: -0.04,
    },
    detailedGuide: {
      strengths: [
        '상위 5종 100,160국 정밀 평가 1.75 MP 3위 · 국당 +0.05점 2위 · Elo 1500',
        '28.7 MB 단일 모델로 수당 12.6ms에 추론해 최상급 모델 중 가장 쾌적',
        '9종 10,656국 통합 평가 국당 득실 +1.46점 1위 · 일장전 2.00 MP 2위',
      ],
      playstyle: '속도, 용량, 기력의 균형이 가장 뛰어납니다. 불필요한 손실 없이 원점수 기대값을 높이는 직관적인 수순을 둡니다.',
      architecture: '10개 교사 앙상블 정책을 지식 증류로 학습한 128채널 40블록 Fused ResNet입니다.',
      bestFor: '모바일 실시간 AI 코칭, 빠른 패보 일괄 복기, 경량 최상급 대국',
      sourceUrl: 'https://huggingface.co/Dannibal/ijcai-mahjong-ckpts-2026',
      deepSpecs: [
        { label: '원본 체크포인트', value: 'ckpt/kd10/kd10_s8.pkl' },
        { label: '입력 텐서', value: 'obs [1, 38, 4, 9] + mask [1, 235]' },
        { label: '신경망 백본', value: 'ResFused 128ch × 40 Blocks, 28.7 MB FP16' },
        { label: '실측 성적', value: '10만국 3위 1.75 MP · 국당 +0.05점 · 9종 원점수 1위 · 12.6ms' },
      ],
      repoNotes: [
        '10개 증강 교사 모델의 정책 분포를 단일 학생 모델로 압축해 앙상블급 기력을 단일 속도로 구현했습니다.',
      ],
    },
    description: '10개 교사 모델의 기풍을 28.7 MB 단일 신경망으로 압축한 고속 최상급 AI입니다. 상위 5종 10만국 정밀 평가 3위이자 최속 12.6ms 추론 속도로 모바일 코칭과 빠른 일괄 복기에 적합합니다.',
    sourceRepo: 'Dannibal/ijcai-mahjong-ckpts-2026',
    license: 'MIT',
    localFiles: ['kd10_s8.fp16.onnx'],
    remoteUrls: ['/api/model-proxy?file=kd10_s8.fp16.onnx'],
    accentColor: '#d97706',
  },
  {
    id: 'kdens3-fold',
    name: 'KDens3 수비형',
    shortName: 'KDens-Fold',
    engine: 'resfused38_fold',
    tier: '최상급',
    styleTag: '10만국 최저 방총 17.1% · 후반 하차 수비 · 추가 0 MB',
    sizeLabel: '79.5 MB (KDens3 공유)',
    sizeBytes: 79_694_054,
    friendlyDesc: 'KDens3 앙상블에 10순 이후 후반 하차 수비 규칙을 결합한 AI입니다. 상위 5종 10만국 정밀 평가에서 방총률 17.1%로 가장 낮은 방총률을 기록했으며 KDens3가 설치돼 있으면 추가 용량 없이 바로 쓸 수 있습니다.',
    techSpec: 'KDens3 앙상블 + Coherent-Fold 후반 하차 정책 · 10만국 4위 1.73 MP · 방총률 17.1%',
    benchmarkStats: {
      rank: 4,
      avgMp: 1.73,
      elo: 1493,
      firstRatePct: 24,
      winRatePct: 24.4,
      dealInRatePct: 17.1,
      meldRatePct: 60.2,
      avgPureFan: 13.1,
      h2h1v3AvgPts: -0.03,
    },
    detailedGuide: {
      strengths: [
        '상위 5종 100,160국 정밀 평가 방총률 17.1% 최저 · 일장전 1.73 MP 4위',
        '10만국 1:3 대결에서 KD10 상대 국당 +0.44점 · 1.97 MP 우세',
        'KDens3 가중치 파일 3개를 그대로 공유해 추가 다운로드 부담 없음',
      ],
      playstyle: '초중반에는 KDens3 본체 그대로 운영하다가 10순 이후 상대가 2후로 이상 진행했고 내 손이 멀면 현물과 자패 위주로 하차합니다.',
      architecture: 'KDens3 3모델 앙상블 위에 bot_KDENS_fold32 후반 하차 알고리즘을 결합했습니다.',
      bestFor: '후반 하차 수비 감각 익히기, 방총 억제 중심 대국 연습',
      sourceUrl: 'https://huggingface.co/Dannibal/ijcai-mahjong-ckpts-2026',
      deepSpecs: [
        { label: '원본 전략', value: 'bot_KDENS_fold32 + KDens3 Ensemble' },
        { label: '하차 조건', value: '자가 버림패 10순 이상, 상대 2후로 이상 및 2샹텐 이상 또는 3샹텐 이상' },
        { label: '안전패 우선순위', value: '전원 현물 > 일부 현물 > 3장 이상 노출 자패 > 다수 노출패 > 자패·노두패' },
        { label: '실측 성적', value: '10만국 4위 1.73 MP · 방총률 17.1% 최저 · 9종 4위 1.77 MP' },
      ],
      repoNotes: [
        'KDens3 앙상블 위에 공식 배포된 Coherent-Fold 수비 정책을 그대로 이식했습니다.',
      ],
    },
    description: 'KDens3 앙상블에 10순 이후 후반 하차 수비 규칙을 결합한 AI입니다. 상위 5종 10만국 정밀 평가에서 방총률 17.1%로 가장 낮은 방총률을 기록했으며 KDens3가 설치돼 있으면 추가 용량 없이 바로 쓸 수 있습니다.',
    sourceRepo: 'Dannibal/ijcai-mahjong-ckpts-2026',
    license: 'MIT',
    localFiles: ['kdens_s0.fp16.onnx', 'kdens_s1.fp16.onnx', 'kdens_s2.fp16.onnx'],
    remoteUrls: [
      '/api/model-proxy?file=kdens_s0.fp16.onnx',
      '/api/model-proxy?file=kdens_s1.fp16.onnx',
      '/api/model-proxy?file=kdens_s2.fp16.onnx',
    ],
    accentColor: '#0284c7',
  },
  {
    id: 'arthals-resnet20',
    name: 'Zashiki',
    shortName: 'Zashiki',
    engine: 'arthals60',
    tier: '최상급',
    styleTag: '원조 Bot(Easy) · 10만국 1:3 3위 · 15.5ms 고속',
    sizeLabel: '30.0 MB',
    sizeBytes: 30_000_000,
    friendlyDesc: '과거 작연 초기 Bot(Easy)로 쓰이던 20블록 ResNet AI입니다. 60채널 보드맵과 117차원 샹텐 벡터를 함께 쓰며, 상위 5종 10만국 정밀 평가에서 1:3 상성 3위와 17.5%의 낮은 방총률을 기록했습니다.',
    techSpec: '60×4×9 + 117-vec ResNet20 · 10만국 5위 1.71 MP · 1v3 +0.14 3위 · 15.5ms',
    benchmarkStats: {
      rank: 5,
      avgMp: 1.71,
      elo: 1489,
      firstRatePct: 24,
      winRatePct: 24.3,
      dealInRatePct: 17.5,
      meldRatePct: 63.2,
      avgPureFan: 13.1,
      h2h1v3AvgPts: 0.14,
    },
    detailedGuide: {
      strengths: [
        '상위 5종 100,160국 정밀 평가 1:3 상성 평균 +0.14점 3위 · KD10 상대 1:3 +0.63점',
        '방총률 17.5%로 KDens-Fold 다음 최저 · 추론 속도 15.5ms 고속 동작',
        '9종 10,656국 통합 평가 1:3 상성 +1.80점 전체 2위 · 평균 순수 역점 13.4점 1위',
      ],
      playstyle: '63.2%의 활발한 후로와 빠른 전개 속에서도 방총을 억제하며, 1:3 구도에서 상대 기풍을 흔드는 패 효율 중심 기풍입니다.',
      architecture: '60×4×9 보드맵과 117차원 샹텐·유효패 벡터를 결합한 20블록 ResNet입니다.',
      bestFor: '패 효율 중심 교차 복기, ResFused 계열과 다른 아키텍처 상대 스파링',
      caveats: '4인 혼합 일장전에서는 최상위 3강 대비 국당 0.2~0.36점 근소하게 밀리지만 1:3 구도 경쟁력이 높습니다.',
      deepSpecs: [
        { label: '원본 구조', value: 'Mahjong Party 원조 Bot(Easy) SelfVecModel FP16' },
        { label: '이중 입력', value: 'obs [1, 60, 4, 9] + vec [1, 117] + mask [1, 235]' },
        { label: '신경망 백본', value: '2× Stem Conv + 20 Residual Blocks, 30.0 MB FP16' },
        { label: '실측 성적', value: '10만국 5위 1.71 MP · 1v3 +0.14 3위 · 9종 1v3 +1.80 2위 · 15.5ms' },
      ],
      repoNotes: [
        '과거 작연 초기 Bot(Easy) 모델의 8종 입력 피처 정합성을 원본 학습 분포와 1:1로 복원해 실전 기력을 되살렸습니다.',
      ],
    },
    description: '과거 작연 초기 Bot(Easy)로 쓰이던 20블록 ResNet AI입니다. 60채널 보드맵과 117차원 샹텐 벡터를 함께 쓰며, 상위 5종 10만국 정밀 평가에서 1:3 상성 3위와 17.5%의 낮은 방총률을 기록했습니다.',
    sourceRepo: 'Mahjong Party (원조 Bot(Easy))',
    license: 'MIT',
    localFiles: ['arthals_resnet20.fp16.onnx'],
    remoteUrls: ['/api/model-proxy?file=arthals_resnet20.fp16.onnx'],
    accentColor: '#0ea5e9',
  },
  {
    id: 'kdens-s0',
    name: 'KDens-S0',
    shortName: 'KDens-S0',
    engine: 'resfused38',
    tier: '고급',
    styleTag: '최속 14.0ms · 26.5MB 단일 증류 모델',
    sizeLabel: '26.5 MB',
    sizeBytes: 26_564_407,
    friendlyDesc: 'KDens3 앙상블에서 단일 학생 모델 1개만 분리한 26.5 MB 고속 고급 AI입니다. 9종 중 가장 빠른 14.0ms 추론 속도와 11.8순의 빠른 화료 템포를 보입니다.',
    techSpec: 'KDens3 단일 증류 128×40 Fused ResNet · 26.5 MB · 9종 5위 1.70 MP · 14.0ms',
    benchmarkStats: {
      rank: 5,
      avgMp: 1.7,
      elo: 1492,
      firstRatePct: 24,
      winRatePct: 24.0,
      dealInRatePct: 18.8,
      meldRatePct: 60.8,
      avgPureFan: 12.9,
      h2h1v3AvgPts: 0.01,
    },
    detailedGuide: {
      strengths: [
        '9종 중 가장 빠른 수당 14.0ms 추론 속도와 11.8순 화료 템포',
        '26.5 MB 비교적 작은 용량으로 중상위권 성적 유지',
        'KDens3 설치 시 동일 파일을 재사용해 추가 용량 불필요',
      ],
      playstyle: '빠른 화료 템포로 판을 회전시키는 속도형 운영을 보입니다.',
      architecture: 'KDens3 앙상블의 첫 번째 학생 모델 s0 단독 추론입니다.',
      bestFor: '저사양 기기나 모바일에서 빠른 템포로 대국할 때',
      caveats: '단일 모델이라 3모델 앙상블 본체인 KDens3보다 방총률이 다소 높습니다.',
      sourceUrl: 'https://huggingface.co/Dannibal/ijcai-mahjong-ckpts-2026',
      deepSpecs: [
        { label: '원본 체크포인트', value: 'champion/kdens_s0_fp16.npz' },
        { label: '입력 텐서', value: 'obs [1, 38, 4, 9] + mask [1, 235]' },
        { label: '신경망 백본', value: 'ResFused 128ch × 40 Blocks, 26.5 MB FP16' },
        { label: '실측 성적', value: '9종 10,656국 5위 1.70 MP · 14.0ms' },
      ],
      repoNotes: [
        'KDens3 앙상블 구성 모델 중 s0 체크포인트를 단독으로 실행합니다.',
      ],
    },
    description: 'KDens3 앙상블에서 단일 학생 모델 1개만 분리한 26.5 MB 고속 고급 AI입니다. 9종 중 가장 빠른 14.0ms 추론 속도와 11.8순의 빠른 화료 템포를 보입니다.',
    sourceRepo: 'Dannibal/ijcai-mahjong-ckpts-2026',
    license: 'MIT',
    localFiles: ['kdens_s0.fp16.onnx'],
    remoteUrls: ['/api/model-proxy?file=kdens_s0.fp16.onnx'],
    accentColor: '#f59e0b',
  },
  {
    id: 'rl-league-l7b',
    name: 'RL-League L7b',
    shortName: 'RL-League',
    engine: 'resfused38',
    tier: '고급',
    styleTag: '6,100만 스텝 강화학습 · 16점+ 1위 · 낮은 후로율',
    sizeLabel: '28.7 MB',
    sizeBytes: 28_730_000,
    friendlyDesc: '6,100만 스텝 자기대국 강화학습 리그로 학습한 고급 AI입니다. 9종 중 후로율이 59.2%로 가장 낮고 16점 이상 고타점 비중이 25.0%로 가장 높습니다.',
    techSpec: 'GRP + Oracle Critic RL League 61.5M steps · 9종 Elo 1500 · 16점+ 25.0% · 14.1ms',
    benchmarkStats: {
      rank: 7,
      avgMp: 1.66,
      elo: 1500,
      firstRatePct: 23,
      winRatePct: 23.9,
      dealInRatePct: 18.2,
      meldRatePct: 59.2,
      avgPureFan: 13.4,
      h2h1v3AvgPts: -1.51,
    },
    detailedGuide: {
      strengths: [
        '6,147만 스텝 대규모 자기대국 강화학습을 거친 순수 RL 정책',
        '16점 이상 고타점 화료 비중 25.0% 1위 · 후로율 59.2% 최저',
        '수당 14.1ms 속도로 지도학습 모델과 다른 RL 수순 비교 가능',
      ],
      playstyle: '후로를 아끼고 멘젠 비중을 높여 16점 이상 타점을 노리는 편입니다.',
      architecture: '38×4×9 보드맵 기반 40블록 Fused ResNet을 Oracle Critic과 GRP 리그 강화학습으로 훈련했습니다.',
      bestFor: '지도학습 모델과 다른 강화학습 기풍 스파링, 멘젠 고타점 복기 비교',
      caveats: '후반 수비 특화 모델인 KDens-Fold 상대로는 상성이 불리하게 나타났습니다.',
      sourceUrl: 'https://huggingface.co/Dannibal/ijcai-mahjong-ckpts-2026',
      deepSpecs: [
        { label: '원본 체크포인트', value: 'rl_league/L7b_cap15_lowanch update 1876' },
        { label: '학습 방식', value: 'GRP + Oracle Critic Multi-Agent RL League' },
        { label: '신경망 백본', value: 'ResFused 128ch × 40 Blocks, 28.7 MB FP16' },
        { label: '실측 성적', value: '9종 10,656국 7위 1.66 MP · Elo 1500 · 16점+ 25.0%' },
      ],
      repoNotes: [
        'IJCAI-2026 강화학습 리그 체크포인트에서 정책 파라미터를 추출해 FP16 ONNX로 변환했습니다.',
      ],
    },
    description: '6,100만 스텝 자기대국 강화학습 리그로 학습한 고급 AI입니다. 9종 중 후로율이 59.2%로 가장 낮고 16점 이상 고타점 비중이 25.0%로 가장 높습니다.',
    sourceRepo: 'Dannibal/ijcai-mahjong-ckpts-2026',
    license: 'MIT',
    localFiles: ['rl_l7b.fp16.onnx'],
    remoteUrls: ['/api/model-proxy?file=rl_l7b.fp16.onnx'],
    accentColor: '#059669',
  },
  {
    id: 'aug-bc-s0',
    name: 'Aug-BC 40B',
    shortName: 'Aug-BC',
    engine: 'resfused38',
    tier: '고급',
    styleTag: '인간 기보 정석형 · 저방총 17.2% · 14.1ms',
    sizeLabel: '28.7 MB',
    sizeBytes: 28_730_000,
    friendlyDesc: '인간 고수 기보를 대칭 증강해 지도학습한 고급 정석형 AI입니다. 방총률이 17.2%로 낮고 수순이 직관적이어서 정석 기준선 확인이나 빠른 대국에 쓰기 좋습니다.',
    techSpec: '대칭 증강 행동복제 40블록 ResNet · 9종 국당 ±0.00점 · 방총 17.2% · 14.1ms',
    benchmarkStats: {
      rank: 8,
      avgMp: 1.62,
      elo: 1494,
      firstRatePct: 20,
      winRatePct: 24.7,
      dealInRatePct: 17.2,
      meldRatePct: 61.1,
      avgPureFan: 13.4,
      h2h1v3AvgPts: 1.4,
    },
    detailedGuide: {
      strengths: [
        '인간 기보 기반 지도학습으로 수순이 자연스럽고 이해하기 쉬움',
        '9종 리그 방총률 17.2% 3위 · 1:3 평균 상성 +1.40점 · 국당 ±0.00점 유지',
        '수당 14.1ms의 빠른 추론 속도',
      ],
      playstyle: '무리한 변칙 없이 정석에 가까운 균형 잡힌 타패와 수비를 보여줍니다.',
      architecture: '좌우·문양 대칭 증강 기보로 행동복제 학습한 40블록 Fused ResNet입니다.',
      bestFor: '인간 정석 기준선 확인, 빠른 속도의 실전 스파링',
      caveats: '가장 높은 기력이 필요할 때는 HZL-RLV6·KDens3·KD10을 함께 참고하세요.',
      sourceUrl: 'https://huggingface.co/Dannibal/ijcai-mahjong-ckpts-2026',
      deepSpecs: [
        { label: '원본 체크포인트', value: 'ckpt/aug/aug_128x40_s0.pkl' },
        { label: '입력 텐서', value: 'obs [1, 38, 4, 9] + mask [1, 235]' },
        { label: '신경망 백본', value: 'ResFused 128ch × 40 Blocks, 28.7 MB FP16' },
        { label: '실측 성적', value: '9종 10,656국 8위 1.62 MP · 국당 ±0.00 · 방총 17.2%' },
      ],
      repoNotes: [
        '대칭 증강 기보 행동복제 모델로, 정예 9종 리그에서 원점수 기준선 역할을 합니다.',
      ],
    },
    description: '인간 고수 기보를 대칭 증강해 지도학습한 고급 정석형 AI입니다. 방총률이 17.2%로 낮고 수순이 직관적이어서 정석 기준선 확인이나 빠른 대국에 쓰기 좋습니다.',
    sourceRepo: 'Dannibal/ijcai-mahjong-ckpts-2026',
    license: 'MIT',
    localFiles: ['aug_s0.fp16.onnx'],
    remoteUrls: ['/api/model-proxy?file=aug_s0.fp16.onnx'],
    installHint: '모델 보관함에서 바로 내려받아 추가할 수 있습니다.',
    accentColor: '#ec4899',
  },
  {
    id: 'mars-transformer-bc',
    name: 'Mars Transformer BC',
    shortName: 'Mars-BC',
    engine: 'mars_token',
    tier: '고급',
    styleTag: '9.8MB 경량 Transformer · EV/방총/8점 보조 지표',
    sizeLabel: '9.8 MB',
    sizeBytes: 9_800_000,
    friendlyDesc: '9.8 MB 경량 Transformer AI입니다. 기대 점수, 방총률, 8점 달성률 등 7개 보조 지표를 함께 출력하며 24점 이상 고타점 화료 비중이 10.7%로 가장 높습니다.',
    techSpec: 'Token Transformer V2 BC · 9.8 MB · 7-헤드 멀티출력 · 9종 9위 1.26 MP',
    benchmarkStats: {
      rank: 9,
      avgMp: 1.26,
      elo: 1456,
      firstRatePct: 16,
      winRatePct: 20.8,
      dealInRatePct: 18.0,
      meldRatePct: 60.7,
      avgPureFan: 12.9,
      h2h1v3AvgPts: -2.08,
    },
    detailedGuide: {
      strengths: [
        '기대 점수, 방총률, 8점 달성률, 타점 구간을 1회 추론으로 동시 출력',
        '9.8 MB 작은 용량과 24점 이상 화료 비중 10.7% 1위',
        '이벤트 시퀀스 Transformer 구조로 ResNet 계열과 다른 시각의 복기 참고 가능',
      ],
      playstyle: '24점 이상 큰 역 비중이 높고 국면별 기대치와 위험도를 수치로 함께 보여줍니다.',
      architecture: '공개 이벤트 시퀀스를 토큰화해 Self-Attention으로 처리하는 7-헤드 Token Transformer V2입니다.',
      bestFor: '복기 중 국면 EV·8점 달성률 보조 지표 확인, 초경량 모델 설치',
      caveats: '순수 대국 기력은 상위 8종 대비 한 단계 낮으므로 주력 코칭은 HZL-RLV6·KDens3·KD10과 병행하는 구성을 권장합니다.',
      sourceUrl: 'https://github.com/Mars-Dingdang/Botzone-Chinese-Standard-Mahjong',
      deepSpecs: [
        { label: '원본 체크포인트', value: 'artifacts/botzone_model_bc.pt' },
        { label: '입력 토큰', value: 'features [1, 256, 12] + actions [1, A, 4, 12]' },
        { label: '7-헤드 출력', value: 'logits · value · outcome · fan_logits · action_outcome · action_fan · belief' },
        { label: '실측 성적', value: '9종 10,656국 9위 1.26 MP · Elo 1456 · 24점+ 10.7%' },
      ],
      repoNotes: [
        '516만 결정 기보로 지도학습된 7-헤드 TokenTransformer 체크포인트입니다.',
      ],
    },
    description: '9.8 MB 경량 Transformer AI입니다. 기대 점수, 방총률, 8점 달성률 등 7개 보조 지표를 함께 출력하며 24점 이상 고타점 화료 비중이 10.7%로 가장 높습니다.',
    sourceRepo: 'Mars-Dingdang/Botzone-Chinese-Standard-Mahjong',
    license: 'Open Source',
    localFiles: ['mars_transformer_bc.fp16.onnx'],
    remoteUrls: ['/api/model-proxy?file=mars_transformer_bc.fp16.onnx'],
    accentColor: '#6366f1',
  },
  {
    id: 'fieldclone-def',
    name: 'FieldClone',
    shortName: 'FieldClone',
    engine: 'resfused38',
    tier: '중급',
    styleTag: '중급 입문 상대 · 일반 유저 풀 모방',
    sizeLabel: '28.7 MB',
    sizeBytes: 28_730_000,
    friendlyDesc: 'Botzone 일반 대국자 풀의 타패 패턴을 모방한 중급 연습용 딥러닝 AI입니다. 기초 규칙 봇은 쉽고 최상급 AI가 아직 부담스러울 때 중간 단계로 연습하기 좋습니다.',
    techSpec: 'Botzone 일반 필드 모방 40블록 ResNet · 중급 입문 신경망 · 최상위 9종 리그 제외',
    detailedGuide: {
      strengths: [
        '실제 온라인 일반 유저 풀의 버림패·후로 분포를 모방한 중급 AI 상대',
        '화료 시 평균 역점 14.2점으로 큰 역 전개에 대한 대응 연습 가능',
        '수당 약 12.3ms의 빠른 추론 속도',
      ],
      playstyle: '화료율과 수비 정밀도가 최상급 AI보다 느슨해 기초 봇에서 딥러닝 AI로 넘어가는 단계에 알맞습니다.',
      architecture: '위험도 예측기 학습용으로 일반 유저 풀 분포를 모방한 40블록 Fused ResNet입니다.',
      bestFor: '기초 규칙 봇에서 고급·최상급 딥러닝 AI로 넘어가는 중간 연습',
      caveats: '연습용 입문 신경망으로 최상위 9종 리그에서 제외되었습니다. 코칭과 복기에는 HZL-RLV6·KDens3·KD10을 사용하세요.',
      sourceUrl: 'https://huggingface.co/Dannibal/ijcai-mahjong-ckpts-2026',
      deepSpecs: [
        { label: '원본 체크포인트', value: 'ckpt/danger/fieldclone_strong.pkl' },
        { label: '입력 텐서', value: 'obs [1, 38, 4, 9] + mask [1, 235]' },
        { label: '신경망 백본', value: 'ResFused 128ch × 40 Blocks, 28.7 MB FP16' },
        { label: '사전 평가 성적', value: '입문 연습 등급 · 평균 역점 14.2점 · 최상위 9종 평가 제외' },
      ],
      repoNotes: [
        'Botzone 일반 대국자 풀 분포를 모방 학습한 체크포인트로 중급 AI 상대로 분류했습니다.',
      ],
    },
    description: 'Botzone 일반 대국자 풀의 타패 패턴을 모방한 중급 연습용 딥러닝 AI입니다. 기초 규칙 봇은 쉽고 최상급 AI가 아직 부담스러울 때 중간 단계로 연습하기 좋습니다.',
    sourceRepo: 'Dannibal/ijcai-mahjong-ckpts-2026',
    license: 'MIT',
    localFiles: ['fieldclone.fp16.onnx'],
    remoteUrls: ['/api/model-proxy?file=fieldclone.fp16.onnx'],
    installHint: '모델 보관함에서 바로 내려받아 추가할 수 있습니다.',
    accentColor: '#14b8a6',
  },
  {
    id: 'local-botzone-bridge',
    name: '내 PC 파이썬 AI 연결',
    shortName: 'PyBridge',
    engine: 'botzone_bridge',
    tier: '커스텀',
    styleTag: '개발자용 · 로컬 HTTP 브리지',
    sizeLabel: '외부 실행',
    sizeBytes: 0,
    friendlyDesc: '내 PC의 로컬 파이썬 서버에 연결해 직접 만든 AI를 대국에 참여시킵니다. 서버가 꺼져 있으면 대국이 멈추지 않도록 전술 봇으로 자동 대체됩니다.',
    techSpec: 'localhost:8765 HTTP 브리지 · tools/botzone-bridge/server.py 연동',
    detailedGuide: {
      strengths: [
        'ONNX 변환 없이 로컬 PyTorch·Botzone 파이썬 AI를 바로 대국 투입 가능',
        '직접 개발한 AI와 기존 모델 간 실전 비교 테스트 지원',
      ],
      playstyle: '연결된 외부 파이썬 프로그램의 정책을 그대로 따릅니다.',
      architecture: '브라우저와 localhost:8765 간 로컬 HTTP JSON 브리지입니다.',
      bestFor: '직접 국표마작 AI를 개발·실험하는 개발자',
      caveats: '로컬 브리지 서버가 꺼져 있으면 전술 봇으로 자동 대체됩니다.',
      deepSpecs: [
        { label: '통신 프로토콜', value: 'HTTP JSON POST -> http://localhost:8765/act' },
        { label: '브리지 스크립트', value: 'tools/botzone-bridge/server.py' },
        { label: '폴백 정책', value: '미응답 시 전술 봇 자동 대체' },
      ],
      repoNotes: [
        '직접 개발한 외부 AI 에이전트를 로컬 브라우저 대국에 연결하기 위한 개발자용 브리지입니다.',
      ],
    },
    description: '내 PC의 로컬 파이썬 서버에 연결해 직접 만든 AI를 대국에 참여시킵니다. 서버가 꺼져 있으면 대국이 멈추지 않도록 전술 봇으로 자동 대체됩니다.',
    sourceRepo: 'tools/botzone-bridge',
    license: 'MIT',
    localFiles: [],
    accentColor: '#64748b',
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
    return true;
  }
  return isNeuralCatalogEntry(cat);
}

/** 기본 실시간 코칭·학습용 모델: 100,160국 정밀 평가 종합 1위 · 1:3 전승 HZL-RLV6 */
export const DEFAULT_COACH_MODEL_ID = 'hzl-rlv6-m250';

/** 기본 대국 상대 3인: 100,160국 정밀 평가 최상위 3강 (HZL-RLV6 · KDens3 · KD10) */
export const DEFAULT_OPPONENT_MODEL_IDS: readonly [string, string, string] = [
  'hzl-rlv6-m250',
  'kdens3-master',
  'kd10-s8',
];

export interface ReviewModelBundle {
  id: string;
  label: string;
  desc: string;
  modelIds: readonly string[];
}

/** 패보 일괄 복기 추천 묶음 */
export const REVIEW_MODEL_BUNDLES: readonly ReviewModelBundle[] = [
  {
    id: 'recommended',
    label: '최강 2종',
    desc: 'HZL-RLV6 + KDens3 교차 복기',
    modelIds: ['hzl-rlv6-m250', 'kdens3-master'],
  },
  {
    id: 'fast',
    label: '고속 KD10',
    desc: '12.6ms 단일 최상급 빠른 복기',
    modelIds: ['kd10-s8'],
  },
  {
    id: 'multi-arch',
    label: '4대 구조 비교',
    desc: 'HZL-RLV6 · KD10 · Zashiki · Mars-BC',
    modelIds: ['hzl-rlv6-m250', 'kd10-s8', 'arthals-resnet20', 'mars-transformer-bc'],
  },
];

const MODEL_ABBR_MAP: Readonly<Record<string, string>> = {
  'hzl-rlv6-m250': 'HZL',
  'kd10-s8': 'K10',
  'rl-league-l7b': 'RLL',
  'kdens3-fold': 'KDF',
  'kdens3-master': 'KD3',
  'kdens-s0': 'KS0',
  'aug-bc-s0': 'Aug',
  'fieldclone-def': 'FC',
  'arthals-resnet20': 'ZSK',
  'mars-transformer-bc': 'MBC',
  'mars-transformer-ppo': 'MPO',
  'builtin-beginner': '초급',
  'builtin-tactical': '전술',
  'builtin-aggressive': '고점',
  'local-botzone-bridge': 'Py',
};

export function getModelAbbr(modelId: string, fallbackName?: string): string {
  const mapped = MODEL_ABBR_MAP[modelId];
  if (mapped) return mapped;
  const raw = (fallbackName || modelId).replace(/^\[[^\]]+\]\s*/, '').trim();
  const alnum = raw.replace(/[^A-Za-z0-9가-힣]/g, '');
  return (alnum.slice(0, 3) || 'AI').toUpperCase();
}

const SELECTED_REVIEW_MODELS_KEY = 'mahjong_party_review_selected_models_v5';

/**
 * Loads the user's preferred subset of installed deep-learning models for AI review & comparison.
 * Defaults to HZL-RLV6 + KDens3 (falling back smoothly to installed top models).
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
  const priority = [
    'hzl-rlv6-m250',
    'kdens3-master',
    'kd10-s8',
    'kdens3-fold',
    'arthals-resnet20',
    'kdens-s0',
    'rl-league-l7b',
    'aug-bc-s0',
    'mars-transformer-bc',
    'fieldclone-def',
  ];
  const defaults = priority.filter((id) => avail.has(id)).slice(0, 2);
  if (defaults.length > 0) return defaults;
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
  recommendedCoachId?: string;
}

export const TABLE_PRESETS: readonly TablePreset[] = [
  {
    id: 'ace-challenge',
    name: '최상급 3종 대국',
    tierLabel: '최상급',
    tierColor: '#ef4444',
    desc: '10만국 정밀 평가 상위 3종과 겨루는 최고 난이도 구성입니다',
    techDesc: 'HZL-RLV6 · KDens3 · KD10',
    seats: ['hzl-rlv6-m250', 'kdens3-master', 'kd10-s8'],
    recommendedCoachId: 'hzl-rlv6-m250',
  },
  {
    id: 'fast-learning',
    name: '고속 실전·학습 대국',
    tierLabel: '최상급',
    tierColor: '#d97706',
    desc: '응답이 빠른 12~16ms 상위 3종으로 모바일과 코칭 병행에 쾌적합니다',
    techDesc: 'KD10 · Zashiki · Aug-BC',
    seats: ['kd10-s8', 'arthals-resnet20', 'aug-bc-s0'],
    recommendedCoachId: 'kd10-s8',
  },
  {
    id: 'defense-focus',
    name: '수비·고타점 대응 대국',
    tierLabel: '최상급',
    tierColor: '#0284c7',
    desc: '후반 하차 수비형과 멘젠 고타점 RL 모델이 섞인 전술 구성입니다',
    techDesc: 'KDens-Fold · KDens3 · RL-League',
    seats: ['kdens3-fold', 'kdens3-master', 'rl-league-l7b'],
    recommendedCoachId: 'hzl-rlv6-m250',
  },
  {
    id: 'diverse-allstars',
    name: '중급자 대국',
    tierLabel: '고급',
    tierColor: '#8b5cf6',
    desc: '중급에서 상급으로 넘어가는 단계에 알맞은 AI 구성입니다',
    techDesc: 'Zashiki · Mars-BC · FieldClone',
    seats: ['arthals-resnet20', 'mars-transformer-bc', 'fieldclone-def'],
    recommendedCoachId: 'hzl-rlv6-m250',
  },
  {
    id: 'quick-local',
    name: '기초 규칙 연습 탁',
    tierLabel: '초급~중급',
    tierColor: '#10b981',
    desc: '모델 다운로드 없이 8점 룰과 기본 진행을 익히는 기초 연습 탁입니다',
    techDesc: '초심자 · 전술형 · 고득점형',
    seats: ['builtin-beginner', 'builtin-tactical', 'builtin-aggressive'],
  },
];
