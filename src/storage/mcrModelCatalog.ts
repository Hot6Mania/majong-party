/**
 * Catalog of all supported local MCR (Chinese Official Mahjong) AI models.
 * Terminology follows docs/MCR_GLOSSARY.md (국표룰북번역 + 국표칼럼 1).
 * Uses clear 4-tier difficulty labels (초급 / 중급 / 고급 / 최상급) with distinct
 * color coding and dual Toss-style + technical descriptions.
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
    id: 'hzl-rlv6-m250',
    name: 'HZL RLV6 m250',
    shortName: 'HZL-RLV6',
    engine: 'hzl96',
    tier: '최상급',
    styleTag: 'Botzone 1위 · SE-FiLM + Transformer RL (신규 최강)',
    sizeLabel: '93.4 MB',
    sizeBytes: 93_440_000,
    friendlyDesc: '2026 북경대·Botzone 1위 기록을 세운 최신 하이브리드 강화학습 AI예요. 20블록 SE-FiLM ResNet과 공간 어텐션(Transformer)을 결합해 복식 실측에서 기존 최강 Aug-BC를 제치고 1위(+3.21점/국 · 화료율 30.2%)를 기록했어요.',
    techSpec: 'SE-FiLM ResNet20(256ch) + 2L 8H Spatial Attention + RL 잔차 어댑터 · 96×4×9 + 196-vec · 93.4 MB FP16 ONNX',
    detailedGuide: {
      strengths: [
        '작연 복식 검증에서 기존 #1 Aug-BC 및 KD10·KDens3-Fold와 맞대결 종합 1위(+3.21점/국 · 화료율 30.2%)',
        '96채널 정밀 샹텐/유효패 특징맵 + 196차원 벡터 + 20블록 SE-FiLM ResNet + 2층 8헤드 공간 어텐션의 최신 하이브리드 구조',
        'SLV3 지도학습 위에 RLV6 강화학습 잔차 어댑터(Residual Policy Scale)를 결합해 공방 판단력이 매우 예리함',
      ],
      playstyle: '빠른 화료 속도(30.2%)와 12.8점대 탄탄한 역 구성을 동시에 챙기는 완성형 올라운더 최강자. ResNet과 Transformer의 장점을 모두 갖추고 있습니다.',
      architecture: '96×4×9 보드맵 + 196차원 샹텐·유효패·상황 벡터 → 20× SE-FiLM Residual Blocks(256ch) → 2× Spatial Self-Attention(8-Head) → Grouped 8-Action Heads + Residual RL Adapter.',
      bestFor: '현존 최강급 진검승부, 고난도 다중 엔진 교차 복기(ResFused·Transformer와 완전히 다른 제4 아키텍처)',
      caveats: '약 4,500만 파라미터(93.4 MB FP16) 대형 모델이므로 모바일보다는 PC·데스크톱 또는 고사양 기기에서 가장 쾌적합니다.',
      sourceUrl: 'https://github.com/hzl-banana/Chinese-Standard-Mahjong',
      deepSpecs: [
        { label: '원본 체크포인트', value: 'RLV6_AUX_ORIG_SCOREFIX_m250 (PKU 2026 1위 · Botzone 1위)' },
        { label: '이중 입력', value: 'obs (1, 96, 4, 9) 샹텐/유효패 포함 보드맵 + vec (1, 196) + mask (1, 235)' },
        { label: '신경망 백본', value: '20× SE-FiLM ResNet(256ch) + 2× 8-Head Spatial Transformer + Grouped Residual Head' },
        { label: 'C++ 원작 패리티', value: '원작 C++ 추론기 대비 max_abs_diff 0.000003 · 복식 실측 +3.21점/국 (화료 30.2%)' },
      ],
      repoNotes: [
        '북경대 2026 봄 인공지능기초(董豪 반) 1위 및 Botzone 1위를 기록한 SLV3+RLV6 최종 제출 모델(m250)을 FP16 ONNX로 정밀 변환했습니다.',
        '원작 C++ 추론 엔진(`rlv6_hybrid_infer_seq_fp16_v1.cpp`)과 수치 오차 3e-6 이내 1:1 패리티를 검증했습니다.',
      ],
    },
    description: '2026 Botzone 1위 하이브리드 강화학습 최강 AI예요. SE-FiLM ResNet과 공간 어텐션을 결합해 기존 최상급을 웃도는 기력을 보여줘요.',
    sourceRepo: 'hzl-banana/Chinese-Standard-Mahjong',
    license: 'Open Source',
    localFiles: ['hzl_rlv6_m250.fp16.onnx'],
    remoteUrls: ['/api/model-proxy?file=hzl_rlv6_m250.fp16.onnx'],
    accentColor: '#e11d48', // HZL-RLV6: 루비 크림슨
  },
  {
    id: 'kd10-s8',
    name: 'KD10-S8 (10교사 증류)',
    shortName: 'KD10',
    engine: 'resfused38',
    tier: '최상급',
    styleTag: '10-교사 압축 증류 · 12ms 최속 최상급',
    sizeLabel: '28.7 MB',
    sizeBytes: 28_730_000,
    friendlyDesc: '10개 최상위 교사 모델의 기보를 단일 40블록 신경망에 압축 증류한 최속 최상급 AI예요. 28.7 MB 가벼운 용량과 12ms 속도로 복식 실측에서 화료율 29.2% · 방총률 16.7%(+2.49점/국)을 기록했어요.',
    techSpec: '10-Teacher Knowledge Distillation 128×40 Fused ResNet · 28.7 MB · 12ms 초고속 최상급',
    detailedGuide: {
      strengths: [
        '10개 교사 모델의 정책 분포를 단일 28.7 MB 모델에 응축해 KDens3(3모델) 대비 3배 빠른 추론 속도(12ms)',
        '복식 실측에서 Aug-BC·KDens3-Fold 상대로 +2.49점/국 · 화료율 29.2% · 방총률 16.7%의 뛰어난 공방 효율',
        '모바일·웹 WASM에서도 쾌적하게 돌아가는 차세대 단일 최상급 주력 모델',
      ],
      playstyle: '빠른 템포와 날카로운 수비 균형(방총 16.7%)을 겸비한 최상급 올라운더. 단일 모델 중 최고 수준의 가성비(용량·속도 대비 기력)를 보여줍니다.',
      architecture: '10개 증강 교사(Teacher) 앙상블로부터 지식 증류(KD)한 128ch × 40-Block Fused ResNet (38×4×9 입력).',
      bestFor: '빠른 응답 속도로 최상급 진검승부 · 실시간 AI 코칭 · 모바일 쾌적 대국',
      sourceUrl: 'https://huggingface.co/Dannibal/ijcai-mahjong-ckpts-2026',
      deepSpecs: [
        { label: '원본 체크포인트', value: 'ckpt/kd10/kd10_s8.pkl (10-Teacher Distilled Student)' },
        { label: '입력 텐서', value: 'obs (1, 38, 4, 9) + mask (1, 235)' },
        { label: '신경망 백본', value: 'ResFused 128ch × 40 Residual Blocks (28.7 MB FP16 ONNX)' },
        { label: '복식 검증', value: '화료 29.2% · 방총 16.7% · 국당 +2.49점 · 평균 12.0ms' },
      ],
      repoNotes: [
        'IJCAI-2026 2위 캠페인(`Dannibal/ijcai-mahjong-ckpts-2026`)에서 10개 교사 앙상블을 단일 학생 모델로 증류한 `kd10` 체크포인트입니다.',
      ],
    },
    description: '10개 최상위 교사 모델을 단일 신경망에 압축 증류한 12ms 초고속 최상급 AI예요.',
    sourceRepo: 'Dannibal/ijcai-mahjong-ckpts-2026',
    license: 'MIT',
    localFiles: ['kd10_s8.fp16.onnx'],
    remoteUrls: ['/api/model-proxy?file=kd10_s8.fp16.onnx'],
    accentColor: '#d97706', // KD10: 딥 앰버
  },
  {
    id: 'rl-league-l7b',
    name: 'RL-League L7b',
    shortName: 'RL-League',
    engine: 'resfused38',
    tier: '최상급',
    styleTag: '6,100만 스텝 RL 리그 · 초저방총 15.6%',
    sizeLabel: '28.7 MB',
    sizeBytes: 28_730_000,
    friendlyDesc: '6,100만 스텝 이상 Suphx 방식 강화학습 리그(GRP + Oracle Critic)로 단련된 진성 RL 최상급 AI예요. 방총률 15.6%의 철벽 수비와 27.3% 화료율로 지도학습 AI를 정면 돌파해요.',
    techSpec: 'Suphx-Style GRP + Oracle Critic RL League (61.5M steps) · 128×40 ResFused · 방총 15.6% 초저방총',
    detailedGuide: {
      strengths: [
        '6,147만 스텝(1,876 업데이트) 대규모 리그 자기대국 강화학습을 완주한 정통 RL 최상급 정책',
        '복식 실측에서 Aug-BC 상대로 화료율 27.3% · 방총률 15.6%(초저방총) · 국당 +1.37점 우위',
        '순수 지도학습(BC)과 달리 실전 득실과 순위 기대값(GRP)을 직접 최적화한 노련한 밀당 기풍',
      ],
      playstyle: '불필요한 후로를 줄이고(후로율 48.4%) 위험국면에서 칼같이 방총을 피하는(15.6%) 노련한 실전 강화학습 기풍입니다.',
      architecture: '38×4×9 보드맵 기반 128ch × 40-Block Fused ResNet 정책망을 Oracle Critic + GRP(Global Reward Prediction) RL 리그로 6,147만 스텝 강화학습.',
      bestFor: '지도학습 AI와 다른 진짜 강화학습(RL) 기풍 상대, 방총 억제 관점의 교차 복기',
      sourceUrl: 'https://huggingface.co/Dannibal/ijcai-mahjong-ckpts-2026',
      deepSpecs: [
        { label: '원본 체크포인트', value: 'rl_league/L7b_cap15_lowanch/latest.msgpack (61.5M env steps)' },
        { label: '학습 방식', value: 'Suphx-Style GRP + Oracle Critic Multi-Agent RL League (update 1876)' },
        { label: '신경망 백본', value: 'ResFused 128ch × 40 Residual Blocks (28.7 MB FP16 ONNX)' },
        { label: '복식 검증', value: '화료 27.3% · 방총 15.6% · 국당 +1.37점 · 평균 11.4ms' },
      ],
      repoNotes: [
        'Dannibal IJCAI-2026 캠페인의 대표 RL 리그 정책(`L7b_cap15_lowanch`)에서 정책 파라미터(`pparams`)를 정밀 추출해 FP16 ONNX로 변환했습니다.',
      ],
    },
    description: '6,100만 스텝 Suphx 방식 강화학습 리그로 단련된 초저방총(15.6%) 최상급 RL AI예요.',
    sourceRepo: 'Dannibal/ijcai-mahjong-ckpts-2026',
    license: 'MIT',
    localFiles: ['rl_l7b.fp16.onnx'],
    remoteUrls: ['/api/model-proxy?file=rl_l7b.fp16.onnx'],
    accentColor: '#059669', // RL-League: 에메랄드 제이드
  },
  {
    id: 'kdens3-fold',
    name: 'KDens3 철벽수비',
    shortName: 'KDens-Fold',
    engine: 'resfused38_fold',
    tier: '최상급',
    styleTag: 'KDens3 가중치 공유(추가 0MB) · Coherent-Fold 수비',
    sizeLabel: '79.5 MB (KDens3 공유)',
    sizeBytes: 79_694_054,
    friendlyDesc: 'IJCAI 2위 KDens3 앙상블에 원작 Coherent-Fold 수비 전략을 결합한 철벽 방어형 최상급 AI예요. KDens3가 이미 설치되어 있으면 추가 다운로드(0 MB) 없이 바로 쓸 수 있어요.',
    techSpec: 'KDens3 3모델 앙상블 + Coherent-Fold 수비 래치(10순+ 2후로 위협/2샹텐↑ 시 현물·자패 안전하차) · 방총 15.6%',
    detailedGuide: {
      strengths: [
        'KDens3 앙상블 파일 3개를 그대로 공유해 추가 저장 공간 0 MB로 즉시 실행 가능',
        '10순 이후 상대 2후로 이상 위협 시 손패가 멀면(2샹텐 이상) 무리한 추격을 접고 현물·안전패로 완벽 하차(방총률 15.6%)',
        '화료 가능할 때는 즉시 화료하고, 중반 이전에는 KDens3 본체의 최상급 공격력을 그대로 유지',
      ],
      playstyle: '초·중반에는 KDens3 특유의 매끄러운 공방 밸런스로 싸우다가, 후반 불리한 국면에서는 단호하게 수비(오리)로 전환하는 실전형 철벽 수비 기풍입니다.',
      architecture: 'KDens3 3-Model Softmax Ensemble + Dannibal 공식 배포 전략 `bot_KDENS_fold32` (`fold_policy.py`) 1:1 포팅.',
      bestFor: '극단적으로 방총을 억제하는 수비형 고수 상대 연습, 후반 오리(하차) 타이밍 학습',
      sourceUrl: 'https://huggingface.co/Dannibal/ijcai-mahjong-ckpts-2026',
      deepSpecs: [
        { label: '원본 전략', value: 'deploy/bot_KDENS_fold32.zip (fold_policy.py + KDens3)' },
        { label: '하차 조건', value: '자신 버림패 10순 이상 & (상대 2후로↑ & 2샹텐↑ OR 3샹텐↑)' },
        { label: '안전패 우선순위', value: '전 위협 현물 > 일부 위협 현물 > 3장 이상 보인 자패 > 노출 다수 > 자패/노두패' },
        { label: '복식 검증', value: '방총률 15.6% 최저권 · 추가 다운로드 0 MB (KDens3 공유)' },
      ],
      repoNotes: [
        'Dannibal의 공식 배포 패키지 `bot_KDENS_fold32.zip`의 Coherent-Fold 수비 알고리즘을 TypeScript로 1:1 포팅해 KDens3 위에 결합했습니다.',
      ],
    },
    description: 'KDens3 앙상블에 후반 Coherent-Fold 하차 전략을 결합한 철벽 수비형 최상급 AI예요 (KDens3 설치 시 추가 0 MB).',
    sourceRepo: 'Dannibal/ijcai-mahjong-ckpts-2026',
    license: 'MIT',
    localFiles: ['kdens_s0.fp16.onnx', 'kdens_s1.fp16.onnx', 'kdens_s2.fp16.onnx'],
    remoteUrls: [
      '/api/model-proxy?file=kdens_s0.fp16.onnx',
      '/api/model-proxy?file=kdens_s1.fp16.onnx',
      '/api/model-proxy?file=kdens_s2.fp16.onnx',
    ],
    accentColor: '#0284c7', // KDens-Fold: 오션 사파이어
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
      caveats: 'EV·방총률·8점 달성률 보조 지표를 함께 보고 싶을 때는 복기 엔진 비교에서 Mars-BC를 같이 켜 두면 좋습니다.',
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
      caveats: 'EV·방총률·8점 달성률 등 멀티헤드 보조 지표는 Mars-BC에서 별도로 제공합니다.',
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
    styleTag: '9.8MB 초경량 Transformer · EV/방총/8점 7-헤드 지원',
    sizeLabel: '9.8 MB',
    sizeBytes: 9_800_000,
    friendlyDesc: '9.8 MB 초경량 Transformer AI예요. 기대 점수(EV)·방총률·8점 달성률·타점 구간까지 7개 지표를 한 번에 출력하면서도, 치·펑 결합 액션 정밀 인코딩으로 최상급 바로 아래 수준의 단단한 실전 기력을 보여줘요.',
    techSpec: 'Token Transformer V2 BC · 9.8 MB 초경량 · 7-헤드 멀티출력(EV/방총/8점) · 치/펑 결합 액션 정밀 인코딩',
    detailedGuide: {
      strengths: [
        '작연에서 유일하게 기대점수(EV)·방총률·8점 달성률·화료 확률·타점 5구간을 1회 추론으로 동시 산출',
        '9.8 MB 초경량 크기에 Arthals20을 웃도는 실전 기력(상위 탁 복식 실측 화료율 26.3% · 평균 역점 14.3점)',
        '치·펑과 직후 버림패를 결합 평가하는 Token Transformer 어텐션으로 시간 순 흐름에 강함',
      ],
      playstyle: '균형 잡힌 후로 전개(후로율 ~54%)와 14점대 단단한 타점을 겸비한 초경량 Transformer 강자. ResNet 계열(Aug-BC·KDens)과 완전히 다른 아키텍처라 다중 엔진 교차 복기 가치가 높습니다.',
      architecture: '공개 이벤트 시퀀스를 토큰화해 Self-Attention으로 처리하는 Token Transformer V2 (516만 결정 지도학습 BC + 7-헤드 멀티태스크).',
      bestFor: '국면 EV 추이 · 8점 달성률 보조 지표 확인, Aug-BC·KDens와 다른 아키텍처 교차 복기, 초경량 고수 대국',
      sourceUrl: 'https://github.com/Mars-Dingdang/Botzone-Chinese-Standard-Mahjong',
      deepSpecs: [
        { label: '원본 체크포인트', value: 'artifacts/botzone_model_bc.pt (TokenTransformer V2 BC · 516만 샘플 학습)' },
        { label: '입력 토큰', value: 'features (1, 256, 12) 공개 시퀀스 + actions (1, A, 4, 12) 치·펑 결합 액션 확장' },
        { label: '7-헤드 멀티출력', value: 'logits · value(EV) · outcome · fan_logits(5구간) · action_outcome · action_fan_logits · belief_logits' },
        { label: '신경망 백본', value: 'Event-Token Self-Attention Transformer (6L 8H d=256 · 9.8 MB FP16 ONNX)' },
      ],
      repoNotes: [
        'Mars-Dingdang의 Botzone 국표마작 AI 프로젝트에서 516만 결정 기보로 지도학습(BC)된 7-헤드 TokenTransformer 체크포인트입니다.',
        '치·펑과 직후 버림패를 함께 평가하는 원작 결합 액션 인코딩을 1:1 복원해, 9.8 MB 초경량 크기로도 Arthals20을 웃도는 실전 기력과 정교한 EV/8점 보조 지표를 동시에 제공합니다.',
      ],
    },
    description: '9.8 MB 초경량 Transformer AI예요. EV·방총률·8점 달성률 7개 지표를 동시에 출력하고 실전 기력도 탄탄해요.',
    sourceRepo: 'Mars-Dingdang/Botzone-Chinese-Standard-Mahjong',
    license: 'Open Source',
    localFiles: ['mars_transformer_bc.fp16.onnx'],
    remoteUrls: ['/api/model-proxy?file=mars_transformer_bc.fp16.onnx'],
    accentColor: '#6366f1', // Mars-BC: 라벤더 인디고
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
  'hzl-rlv6-m250': 'HZL',
  'kd10-s8': 'K10',
  'rl-league-l7b': 'RLL',
  'kdens3-fold': 'KDF',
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
  {
    id: 'new-champions',
    name: '신규 최강 RL·증류 도전 탁',
    tierLabel: '최상급',
    tierColor: '#e11d48',
    desc: 'Botzone 1위 HZL-RLV6 · 10교사 증류 KD10 · 6,100만 스텝 RL-League 3대 신규 강자와 겨뤄요',
    techDesc: 'HZL-RLV6 · KD10 · RL-League',
    seats: ['hzl-rlv6-m250', 'kd10-s8', 'rl-league-l7b'],
  },
];
