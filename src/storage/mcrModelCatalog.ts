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
    styleTag: '정석 수순 · 교과서 기풍',
    sizeLabel: '28.7 MB',
    sizeBytes: 28_730_000,
    friendlyDesc: '실전 기보의 정석 수순과 깔끔한 후로 타이밍을 충실하게 따르는 교과서 스타일 상대예요.',
    techSpec: '증강 기보 행동복제 기준선 · 40블록 ResNet · 38×4×9 입력 · FP16 ONNX',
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
    styleTag: '실전 공격 · EV/방총/8점 분석 추천',
    sizeLabel: '10.6 MB',
    sizeBytes: 10_640_000,
    friendlyDesc: '수만 판의 실전 대국으로 단련된 공격형 AI예요. 기대 점수·8점 달성률·방총률·타점 구간까지 함께 분석해 실시간 코치와 복기에 가장 추천해요.',
    techSpec: 'Token Transformer V2 · PPO 강화학습 · 7-헤드 멀티출력 (정책·EV·화료/방총/8점·타점 5구간·상대패 추론)',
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

export const DEFAULT_COACH_MODEL_ID = 'mars-transformer-ppo';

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
