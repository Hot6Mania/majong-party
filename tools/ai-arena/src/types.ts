/**
 * Shared types & constants for 작연(雀宴) Local MCR AI Benchmark Arena.
 */

import type { BotzoneStepEvent, McrRoundHistoryRecord } from '../../../src/mcr/mcrGame.ts';

export type ArenaPreset = 'quick' | 'standard' | 'deep';
export type H2HMode = '1v3' | '2v2' | 'none';
export type ArenaStage = 'ffa' | '1v3' | '2v2';

export interface ArenaModelSpec {
  id: string;
  name: string;
  shortName: string;
  abbr: string;
  tier: '최상급' | '고급';
  engine: 'resfused38' | 'resfused38_fold' | 'arthals60' | 'hzl96' | 'mars_token';
  color: string;
  localFiles: string[];
}

/**
 * All 9 Elite Advanced+ pre-trained neural MCR AI models in 작연
 * (excludes heuristic 연회 bots and entry-level FieldClone practice model).
 */
export const ARENA_NEURAL_MODELS: readonly ArenaModelSpec[] = [
  {
    id: 'hzl-rlv6-m250',
    name: 'HZL RLV6 m250',
    shortName: 'HZL-RLV6',
    abbr: 'HZL',
    tier: '최상급',
    engine: 'hzl96',
    color: '#e11d48',
    localFiles: ['hzl_rlv6_m250.fp16.onnx'],
  },
  {
    id: 'kd10-s8',
    name: 'KD10-S8 (10교사 증류)',
    shortName: 'KD10',
    abbr: 'K10',
    tier: '최상급',
    engine: 'resfused38',
    color: '#d97706',
    localFiles: ['kd10_s8.fp16.onnx'],
  },
  {
    id: 'rl-league-l7b',
    name: 'RL-League L7b',
    shortName: 'RL-League',
    abbr: 'RLL',
    tier: '최상급',
    engine: 'resfused38',
    color: '#059669',
    localFiles: ['rl_l7b.fp16.onnx'],
  },
  {
    id: 'kdens3-fold',
    name: 'KDens3 철벽수비',
    shortName: 'KDens-Fold',
    abbr: 'KDF',
    tier: '최상급',
    engine: 'resfused38_fold',
    color: '#0284c7',
    localFiles: ['kdens_s0.fp16.onnx', 'kdens_s1.fp16.onnx', 'kdens_s2.fp16.onnx'],
  },
  {
    id: 'aug-bc-s0',
    name: 'Aug-BC 40B',
    shortName: 'Aug-BC',
    abbr: 'Aug',
    tier: '최상급',
    engine: 'resfused38',
    color: '#ec4899',
    localFiles: ['aug_s0.fp16.onnx'],
  },
  {
    id: 'kdens-s0',
    name: 'KDens-S0',
    shortName: 'KDens-S0',
    abbr: 'KS0',
    tier: '최상급',
    engine: 'resfused38',
    color: '#f59e0b',
    localFiles: ['kdens_s0.fp16.onnx'],
  },
  {
    id: 'kdens3-master',
    name: 'KDens3 앙상블',
    shortName: 'KDens3',
    abbr: 'KD3',
    tier: '최상급',
    engine: 'resfused38',
    color: '#ef4444',
    localFiles: ['kdens_s0.fp16.onnx', 'kdens_s1.fp16.onnx', 'kdens_s2.fp16.onnx'],
  },
  {
    id: 'arthals-resnet20',
    name: 'Zashiki',
    shortName: 'Zashiki',
    abbr: 'ZSK',
    tier: '고급',
    engine: 'arthals60',
    color: '#0ea5e9',
    localFiles: ['arthals_resnet20.fp16.onnx'],
  },
  {
    id: 'mars-transformer-bc',
    name: 'Mars Transformer BC',
    shortName: 'Mars-BC',
    abbr: 'MBC',
    tier: '고급',
    engine: 'mars_token',
    color: '#6366f1',
    localFiles: ['mars_transformer_bc.fp16.onnx'],
  },
];

export const ARENA_MODEL_MAP: ReadonlyMap<string, ArenaModelSpec> = new Map(
  ARENA_NEURAL_MODELS.map((m) => [m.id, m]),
);

export interface PresetConfig {
  ffaBoardsPerCombo: number; // × C(9,4)=126 combos × 4 rotations
  h2h1v3BoardsPerDir: number; // × 9*8=72 directions × 4 rotations
  h2h2v2BoardsPerPair: number; // × C(9,2)=36 pairs × 2 rotations
}

export const ARENA_PRESETS: Readonly<Record<ArenaPreset, PresetConfig>> = {
  quick: {
    ffaBoardsPerCombo: 1, // 504 FFA rounds (14 full 16-round matches/model equiv)
    h2h1v3BoardsPerDir: 2, // 576 1v3 rounds (total 1,080)
    h2h2v2BoardsPerPair: 4, // 288 2v2 rounds
  },
  standard: {
    ffaBoardsPerCombo: 4, // 2,016 FFA rounds (56 full 16-round matches/model)
    h2h1v3BoardsPerDir: 8, // 2,304 1v3 rounds (total 4,320)
    h2h2v2BoardsPerPair: 16, // 1,152 2v2 rounds
  },
  deep: {
    ffaBoardsPerCombo: 12, // 6,048 FFA rounds (168 full 16-round matches/model)
    h2h1v3BoardsPerDir: 16, // 4,608 1v3 rounds (total 10,656)
    h2h2v2BoardsPerPair: 32, // 2,304 2v2 rounds
  },
};

export interface DuplicateBoardTask {
  /** Stable unique ID across resume runs */
  boardId: string;
  stage: ArenaStage;
  /** Deterministic PRNG seed generating the exact 144-tile wall */
  deckSeed: number;
  /** Prevalent wind 0=E, 1=S, 2=W, 3=N */
  roundWind: number;
  /** Base 4-seat lineup [E, S, W, N] */
  baseLineup: [string, string, string, string];
  /** Seat rotations to play on the exact same 144-tile wall */
  rotations: Array<[string, string, string, string]>;
  /** For Stage 2 ('1v3' or '2v2'): primary focal model & opponent model */
  focalModelId?: string;
  opponentModelId?: string;
}

export interface RoundSeatMetrics {
  seat: number;
  modelId: string;
  delta: number;
  rank: number; // 1..4 (fractional average rank on ties)
  won: boolean;
  wonTsumo: boolean;
  wonRon: boolean;
  dealtIn: boolean;
  pureFan: number; // 0 if did not win
  totalFanWithFlowers: number; // 0 if did not win
  meldsCount: number; // chi + pon + daiminkan + shominkan + ankan
  openMeldsCount: number; // chi + pon + daiminkan + shominkan
  decisions: number;
  inferMsSum: number;
}

export interface HighlightCandidate {
  tag: 'high_fan' | 'upset' | 'big_ron';
  title: string;
  boardId: string;
  rotationIdx: number;
  stage: ArenaStage;
  winnerModelId: string;
  loserModelId?: string;
  pureFan: number;
  totalPointsWithFlowers: number;
  seatModels: [string, string, string, string];
  roundRecord: McrRoundHistoryRecord;
  botzoneEvents: BotzoneStepEvent[];
}

export interface RoundResultRecord {
  rotationIdx: number;
  seatModels: [string, string, string, string];
  kind: 'hu' | 'draw';
  isTsumo: boolean;
  winnerSeat?: number;
  winnerModelId?: string;
  loserSeat?: number;
  loserModelId?: string;
  pureFan: number;
  totalPointsWithFlowers: number;
  /** Number of discards before round ended (proxy for round speed) */
  discardCount: number;
  /** Winner's approximate turn number (ceil(discardCount / 4)) */
  winTurn: number;
  seats: [RoundSeatMetrics, RoundSeatMetrics, RoundSeatMetrics, RoundSeatMetrics];
}

export interface DuplicateBoardResult {
  boardId: string;
  stage: ArenaStage;
  deckSeed: number;
  roundWind: number;
  baseLineup: [string, string, string, string];
  focalModelId?: string;
  opponentModelId?: string;
  rounds: RoundResultRecord[];
  /** Elapsed wall-clock time for all rotations of this board (ms) */
  elapsedMs: number;
  /** Optional notable high-fan / upset highlight from this board */
  highlight?: HighlightCandidate;
}

export interface BootstrapCI {
  mean: number;
  se: number;
  ciLow: number;
  ciHigh: number;
  pValue: number; // two-sided test against 0
  n: number;
}

export interface ModelOverallStanding {
  modelId: string;
  name: string;
  shortName: string;
  abbr: string;
  tier: '최상급' | '고급';
  color: string;
  ffaBoards: number;
  ffaRounds: number;
  /** Plackett-Luce 4-player Elo (centered at 1500) */
  elo: number;
  eloCiLow: number;
  eloCiHigh: number;
  /** Duplicate board-paired mean net pts per round */
  netPtsPerRound: BootstrapCI;
  /** Expected net points over a full 16-round MCR match (16 × netPtsPerRound) */
  expected16RoundPts: number;
  avgRank: number;
  firstRate: number;
  fourthRate: number;
  /** Official MCR 16-round Virtual Full Match (4·2·1·0 Table Points, baseline 1.75) */
  fullMatchCount: number;
  fullMatchAvgMp: BootstrapCI;
  fullMatchRawPts: BootstrapCI;
  fullMatchAvgRank: number;
  fullMatchRankRates: [number, number, number, number];
}

export interface DirectedMatchupCell {
  focalId: string;
  opponentId: string;
  boards: number;
  rounds: number;
  /** Focal model's net pts/round when playing 1v3 (or 2v2) vs opponent */
  netPtsPerRound: BootstrapCI;
  /** Fraction of duplicate boards where focal model had net score > 0 */
  boardWinRate: number;
  /** Focal model's average rank (1..4) in this matchup */
  avgRank: number;
  /** 16-round Virtual Full Match 4·2·1·0 Table Points (baseline 1.75) */
  fullMatchCount: number;
  fullMatchAvgMp: BootstrapCI;
}

export interface DirectRonCell {
  winnerId: string;
  loserId: string;
  ronCount: number;
  totalPoints: number;
  /** Shared rounds where winnerId and loserId sat at the same table */
  sharedRounds: number;
  /** Ron rate per 100 shared rounds */
  ronPer100Rounds: number;
}

export interface ModelStyleProfile {
  modelId: string;
  totalRounds: number;
  winRate: number;
  tsumoShareOfWins: number;
  dealInRate: number;
  drawRate: number;
  avgPureFanOnWin: number;
  avgTotalFanOnWin: number;
  highFan16Rate: number; // % of wins >= 16 pure fan
  highFan24Rate: number; // % of wins >= 24 pure fan
  openMeldRoundRate: number; // % of rounds with >= 1 open meld
  avgMeldsPerRound: number;
  avgWinTurn: number;
  avgInferMs: number;
  totalDecisions: number;
}

export interface ArenaSummaryReport {
  runId: string;
  generatedAt: string;
  preset: ArenaPreset;
  h2hMode: H2HMode;
  totalBoards: number;
  totalRounds: number;
  ffaBoards: number;
  ffaRounds: number;
  ffaFullMatches: number;
  h2hBoards: number;
  h2hRounds: number;
  h2hFullMatches: number;
  models: ArenaModelSpec[];
  standings: ModelOverallStanding[];
  /** Keyed by `${focalId}::${opponentId}` */
  h2hMatrix: Record<string, DirectedMatchupCell>;
  /** Keyed by `${winnerId}::${loserId}` */
  directRonMatrix: Record<string, DirectRonCell>;
  /** Pairwise FFA co-occurrence net delta (A - B per shared FFA board) */
  ffaPairwiseDelta: Record<string, BootstrapCI>;
  styleProfiles: Record<string, ModelStyleProfile>;
  insights: string[];
}
