/**
 * Netplay-Ready Session Abstraction Layer.
 *
 * UI components ONLY consume `McrTableSnapshot` (masked to the viewer's seat)
 * and dispatch `McrPlayerIntent`.
 */

import type {
  BotzoneStepEvent,
  FlowerStep,
  MatchLength,
  McrLegalAction,
  McrMeld,
  McrPlayerConfig,
  McrRoundHistoryRecord,
  McrRoundPhase,
  McrRoundSettlement,
  RiverTile,
} from '../mcr/mcrGame.ts';
import type { DiscardTenpaiOption, WaitTileScoreInfo } from '../mcr/tenpaiCalculator.ts';

export interface SeatSnapshot {
  /** Absolute seat wind 0=E, 1=S, 2=W, 3=N */
  seat: number;
  playerIdx: number;
  name: string;
  isHuman: boolean;
  aiModelId?: string;
  voiceId: string;
  score: number;
  /** Visible concealed hand ONLY for viewerSeat (or when round_end/match_end reveals hands) */
  hand: number[] | null;
  concealedCount: number;
  drawnTile: number | null;
  hasDrawn: boolean;
  /** Public melds (ankan tiles masked as -1 for opponents unless revealed) */
  melds: McrMeld[];
  flowers: number[];
  river: RiverTile[];
}

export interface AiCandidateHint {
  action: McrLegalAction;
  label: string;
  prob: number;
  /** Expected round score in MCR points (from Mars value/action_outcome * 64) */
  ev?: number;
  /** Win probability 0..1 */
  winProb?: number;
  /** Deal-in probability 0..1 */
  dealInProb?: number;
  /** 8+ fan qualifying win probability 0..1 */
  eightFanProb?: number;
  /** Predicted fan distribution: [non-win/under-8, 8~15, 16~23, 24~31, 32+] */
  fanBuckets?: [number, number, number, number, number];
}

export interface AiStateEvaluation {
  /** State-level expected score (EV, points) */
  valueEv?: number;
  /** State-level win probability 0..1 */
  winProb?: number;
  /** State-level deal-in probability 0..1 */
  dealInProb?: number;
  /** State-level 8+ fan win probability 0..1 */
  eightFanProb?: number;
  /** State-level fan bucket distribution [non-win, 8~15, 16~23, 24~31, 32+] */
  fanBuckets?: [number, number, number, number, number];
  /** Per-tile 8-fan Ron deal-in probabilities (tileId 0..33 -> prob 0..1) */
  handDealIn?: Record<number, number>;
  /** Which model produced handDealIn */
  dealInSource?: 'dealin_pc_v2' | 'mars_aux';
}

export interface McrTableSnapshot {
  sessionKind: 'local' | 'remote_ws';
  matchLength: MatchLength;
  totalRounds: number;
  roundIndex: number;
  roundWind: number; // 0=E..3=N
  roundNumber: number; // 1..4
  phase: McrRoundPhase;
  viewerSeat: number;
  viewerPlayerIdx: number;
  currentSeat: number;
  wallRemaining: number;
  lastDiscarder: number | null;
  lastDiscardedTile: number | null;
  lastActionLabel: { seat: number; kind: string; tile?: number; seq?: number } | null;
  seats: [SeatSnapshot, SeatSnapshot, SeatSnapshot, SeatSnapshot];
  /** Legal actions available to viewerSeat right now (empty if waiting for AI/other players) */
  viewerLegalActions: McrLegalAction[];
  /** Tenpai discard options (14-tile turn) for viewerSeat */
  discardTenpaiMap: Map<number, DiscardTenpaiOption>;
  /** Current 13-tile tenpai waits for viewerSeat */
  currentTenpaiWaits: WaitTileScoreInfo[];
  initFlowerSteps: FlowerStep[];
  recentFlowerStep: FlowerStep | null;
  settlement: McrRoundSettlement | null;
  completedRounds: McrRoundHistoryRecord[];
  /** Whether an AI seat is currently thinking */
  aiThinkingSeat: number | null;
  /** Optional real-time AI coach hints for viewerSeat */
  coachHints: AiCandidateHint[] | null;
  /** Optional real-time AI state evaluation (EV, 8-fan %, per-tile deal-in %) */
  coachEval: AiStateEvaluation | null;
  /** Monotonic state version for render diffing */
  version: number;
}

export type McrPlayerIntent =
  | { type: 'action'; action: McrLegalAction }
  | { type: 'next_round' }
  | { type: 'request_coach' };

export interface AiDecisionContext {
  seat: number;
  roundWind: number;
  hand: number[];
  drawnTile: number | null;
  melds: [McrMeld[], McrMeld[], McrMeld[], McrMeld[]];
  flowers: [number[], number[], number[], number[]];
  rivers: [RiverTile[], RiverTile[], RiverTile[], RiverTile[]];
  wallRemaining: number;
  visibleCounts: number[];
  lastDiscarder: number | null;
  lastDiscardedTile: number | null;
  phase: McrRoundPhase;
  legalActions: McrLegalAction[];
  roundEvents: BotzoneStepEvent[];
}

export interface AiDecisionOutput {
  chosen: McrLegalAction;
  candidates: AiCandidateHint[];
  stateEval?: AiStateEvaluation;
  latencyMs: number;
  engineLabel: string;
}

export interface McrAiDecisionProvider {
  chooseAction(modelId: string, ctx: AiDecisionContext): Promise<AiDecisionOutput>;
  evaluateForAssist?(modelId: string | null, ctx: AiDecisionContext, wantDealIn: boolean): Promise<AiDecisionOutput | null>;
  dispose(): void;
}

export type AiPaceMode = 'instant' | 'fast' | 'normal' | 'slow' | 'natural';

export interface McrSessionStartConfig {
  matchLength: MatchLength;
  players: McrPlayerConfig[];
  autoFlowerForHuman: boolean;
  aiDelayMs: number;
  aiPace?: AiPaceMode;
  coachModelId: string | null;
  showDealIn?: boolean;
  seed?: number;
}

export interface McrGameSession {
  readonly kind: 'local' | 'remote_ws';
  getSnapshot(): McrTableSnapshot;
  subscribe(listener: (snap: McrTableSnapshot) => void): () => void;
  dispatch(intent: McrPlayerIntent): Promise<void>;
  setOptions(partial: {
    autoFlowerForHuman?: boolean;
    aiDelayMs?: number;
    aiPace?: AiPaceMode;
    coachModelId?: string | null;
    showDealIn?: boolean;
  }): void;
  exportBotzoneJsonl(): string;
  dispose(): void;
}
