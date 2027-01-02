/**
 * Complete 144-tile Chinese Official Mahjong (MCR) Game Engine.
 * Ported from MCR-Masters-Game (GameManager, RoundManager, RoundFSM) with:
 *  - Match lengths: one_round (1), east (4), half (8), full (16, default)
 *  - Official 16-round international seat rotation (_DEAL_TABLE)
 *  - Initial & mid-round Flower Replacement (8 flowers: F0..F7)
 *  - Chi, Pon, Daiminkan, Shominkan (+ Robbing the Kong), Ankan
 *  - 81-fan scoring with 8-fan minimum (excluding flowers), 8+N payment settlement
 *  - Simultaneous Botzone-compatible event recording for all AI engines & replay export
 */

import { BlockType, type ScoreBlock, type ScoreHand } from './handDivider.ts';
import { type ScoreResult, type WinningConditions, calculateMcrScore } from './scoreCalculator.ts';
import { MINIMUM_HU_SCORE } from './tenpaiCalculator.ts';
import {
  TileId,
  isFlowerTile,
  isNumberTile,
  sortTileIds,
  tileIdToBotzone,
  tileIdToCode,
  tileNumber,
} from './tiles.ts';

export type MatchLength = 'one_round' | 'east' | 'half' | 'full';

export const MATCH_LENGTH_ROUNDS: Record<MatchLength, number> = {
  one_round: 1,
  east: 4,
  half: 8,
  full: 16,
};

export const MATCH_LENGTH_LABELS: Record<MatchLength, string> = {
  one_round: '일국전',
  east: '동풍전',
  half: '반장전',
  full: '일장전',
};

/**
 * Official 16-round MCR seat rotation table (ported 1:1 from MCR-Masters-Game _DEAL_TABLE).
 * DEAL_TABLE[deal][playerIdx] = absoluteSeat (0=E, 1=S, 2=W, 3=N).
 */
export const DEAL_TABLE: readonly (readonly [number, number, number, number])[] = [
  [0, 1, 2, 3], // 1  E1
  [3, 0, 1, 2], // 2  E2
  [2, 3, 0, 1], // 3  E3
  [1, 2, 3, 0], // 4  E4
  [1, 0, 3, 2], // 5  S1
  [0, 3, 2, 1], // 6  S2
  [3, 2, 1, 0], // 7  S3
  [2, 1, 0, 3], // 8  S4
  [3, 2, 0, 1], // 9  W1
  [2, 1, 3, 0], // 10 W2
  [1, 0, 2, 3], // 11 W3
  [0, 3, 1, 2], // 12 W4
  [2, 3, 1, 0], // 13 N1
  [1, 2, 0, 3], // 14 N2
  [0, 1, 3, 2], // 15 N3
  [3, 0, 2, 1], // 16 N4
];

export type MeldType = 'chi' | 'pon' | 'daiminkan' | 'shominkan' | 'ankan';

export interface McrMeld {
  type: MeldType;
  /** Ordered tile IDs in this meld (3 for chi/pon, 4 for kongs). */
  tiles: number[];
  /** First/base tile ID (lowest tile for chi, repeated tile for pon/kong). */
  firstTile: number;
  /** Seat wind (0..3) from whom the tile was claimed, or own seat for ankan. */
  fromSeat: number;
  /** Which tile was claimed (for chi highlight / sideways rendering). */
  calledTile: number;
}

export interface RiverTile {
  tile: number;
  tsumogiri: boolean;
  claimed?: boolean;
  /** True when imported from photo recognition with uncertain/unknown opponent discard */
  unknown?: boolean;
}

export interface FlowerStep {
  seat: number;
  flowerTile: number;
  replacementTile: number;
  isInitial: boolean;
}

export type McrActionType =
  | 'discard'
  | 'flower'
  | 'chi'
  | 'pon'
  | 'daiminkan'
  | 'shominkan'
  | 'ankan'
  | 'hu'
  | 'skip';

export interface McrLegalAction {
  type: McrActionType;
  /** Primary tile: discarded tile, flower tile, called tile, or kong tile */
  tile?: number;
  /** For chi: the two tiles consumed from hand (sorted) */
  consume?: [number, number];
  /** For chi: center tile of the sequence (e.g. 234 -> 3) for Botzone compatibility */
  chiMidTile?: number;
  /** For hu: precomputed pure yaku score result */
  huScore?: ScoreResult;
}

export interface McrPlayerConfig {
  playerIdx: number;
  name: string;
  isHuman: boolean;
  aiModelId?: string;
  voiceId: string;
  avatarIconId?: string;
}

export interface McrSeatRuntime {
  seat: number; // 0=E, 1=S, 2=W, 3=N
  playerIdx: number;
  hand: number[]; // concealed tiles (sorted except drawnTile may be tracked)
  drawnTile: number | null;
  melds: McrMeld[];
  flowers: number[];
  river: RiverTile[];
}

export type McrRoundPhase = 'turn' | 'claim' | 'robbing_kong' | 'round_end' | 'match_end';

export interface McrRoundSettlement {
  kind: 'hu' | 'draw';
  winnerSeat?: number;
  winnerPlayerIdx?: number;
  loserSeat?: number; // undefined for tsumo
  loserPlayerIdx?: number;
  winningTile?: number;
  isTsumo?: boolean;
  isRobbingKong?: boolean;
  scoreResult?: ScoreResult;
  flowerCount?: number;
  totalPointsWithFlowers?: number;
  /** Score deltas indexed by playerIdx (0..3) */
  scoreDeltas: [number, number, number, number];
  /** Final scores after this round indexed by playerIdx (0..3) */
  scoresAfter: [number, number, number, number];
  revealedHands: [number[], number[], number[], number[]];
  revealedMelds: [McrMeld[], McrMeld[], McrMeld[], McrMeld[]];
  revealedFlowers: [number[], number[], number[], number[]];
}

export interface BotzoneStepEvent {
  seq: number;
  type:
    | 'wind'
    | 'deal'
    | 'flower'
    | 'draw'
    | 'play'
    | 'chi'
    | 'pon'
    | 'daiminkan'
    | 'shominkan'
    | 'ankan'
    | 'hu'
    | 'huang';
  seat: number;
  tile?: number;
  /** For chi: center tile of sequence */
  midTile?: number;
  /** For deal: 13 initial non-flower tiles per seat (4x13) */
  hands?: number[][];
  /** Prevalent wind 0..3 */
  roundWind?: number;
}

export interface McrRoundHistoryRecord {
  roundIndex: number;
  roundWind: number;
  roundNumber: number; // 1..4
  seatToPlayer: [number, number, number, number];
  settlement: McrRoundSettlement;
  events: BotzoneStepEvent[];
  /** Exact 144-tile wall order for this round (official MCR: 0..51 dealt via 3x4+1 stacks, 52 East 14th, 53..143 live wall with NO dead wall; tail draws from 143 downward) */
  initialWall?: number[];
  /** 'mcr_stack' = official MCR 3.5.7 3x4 + 跳牌 stack deal; 'sequential' = custom deterministic test deck */
  wallDealStyle?: 'mcr_stack' | 'sequential';
}

export interface McrGameOptions {
  matchLength?: MatchLength;
  players?: McrPlayerConfig[];
  seed?: number;
  /** If true, initial and drawn flowers for human are auto-replaced without clicking Flower button */
  autoFlowerForHuman?: boolean;
  /** Internal: skip startRound(0) when restoring from serialized snapshot */
  _skipInitialStart?: boolean;
}

export interface SerializedMcrGameState {
  version: 1;
  matchLength: MatchLength;
  totalRounds: number;
  seed: number;
  players: McrPlayerConfig[];
  scores: [number, number, number, number];
  completedRounds: McrRoundHistoryRecord[];
  roundIndex: number;
  roundWind: number;
  roundNumber: number;
  playerToSeat: [number, number, number, number];
  seatToPlayer: [number, number, number, number];
  wall: number[];
  wallLeft: number;
  wallRight: number;
  seats: [McrSeatRuntime, McrSeatRuntime, McrSeatRuntime, McrSeatRuntime];
  phase: McrRoundPhase;
  currentSeat: number;
  lastDiscarder: number | null;
  lastDiscardedTile: number | null;
  lastActionLabel: { seat: number; kind: string; tile?: number; seq?: number } | null;
  actionSeq?: number;
  wallDealStyle?: 'mcr_stack' | 'sequential';
  isReplacementTurn: boolean;
  robbingKongSeat: number | null;
  robbingKongTile: number | null;
  visibleCounts: number[];
  pendingActions: Array<[number, McrLegalAction[]]>;
  claimResponses: Array<[number, McrLegalAction]>;
  initFlowerSteps: FlowerStep[];
  recentFlowerStep: FlowerStep | null;
  roundEvents: BotzoneStepEvent[];
  eventSeq: number;
  settlement: McrRoundSettlement | null;
}

/** Deterministic PRNG (Mulberry32) for reproducible tests & duplicate wall replays */
function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createFullMcrDeck(rng: () => number): number[] {
  const deck: number[] = [];
  for (let t = 0; t < 34; t++) {
    for (let k = 0; k < 4; k++) deck.push(t);
  }
  for (let f = 34; f < 42; f++) deck.push(f);
  // Fisher-Yates shuffle
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = deck[i];
    deck[i] = deck[j];
    deck[j] = tmp;
  }
  return deck;
}

export function meldToScoreBlock(m: McrMeld): ScoreBlock {
  if (m.type === 'chi') return { type: BlockType.SEQUENCE, tile: m.firstTile, isOpened: true };
  if (m.type === 'pon') return { type: BlockType.TRIPLET, tile: m.firstTile, isOpened: true };
  if (m.type === 'ankan') return { type: BlockType.QUAD, tile: m.firstTile, isOpened: false };
  return { type: BlockType.QUAD, tile: m.firstTile, isOpened: true };
}

export function buildScoreHand(handTiles: readonly number[], melds: readonly McrMeld[]): ScoreHand {
  const tiles = new Array<number>(35).fill(0);
  for (const t of handTiles) {
    if (t >= 34) tiles[34] += 1;
    else tiles[t] += 1;
  }
  const callBlocks: ScoreBlock[] = [];
  for (const m of melds) {
    for (const t of m.tiles) tiles[t] += 1;
    callBlocks.push(meldToScoreBlock(m));
  }
  return { tiles, callBlocks };
}

export class McrGameEngine {
  readonly matchLength: MatchLength;
  readonly totalRounds: number;
  readonly players: McrPlayerConfig[];
  readonly scores: [number, number, number, number] = [0, 0, 0, 0];
  readonly completedRounds: McrRoundHistoryRecord[] = [];
  readonly seed: number;
  private rng: () => number;

  roundIndex = 0; // 0..totalRounds-1
  roundWind = 0; // 0=E, 1=S, 2=W, 3=N
  roundNumber = 1; // 1..4
  seatToPlayer: [number, number, number, number] = [0, 1, 2, 3];
  playerToSeat: [number, number, number, number] = [0, 1, 2, 3];

  wall: number[] = [];
  wallLeft = 0;
  wallRight = 143;

  seats: [McrSeatRuntime, McrSeatRuntime, McrSeatRuntime, McrSeatRuntime] = [
    this.emptySeat(0, 0),
    this.emptySeat(1, 1),
    this.emptySeat(2, 2),
    this.emptySeat(3, 3),
  ];

  phase: McrRoundPhase = 'turn';
  currentSeat = 0;
  lastDiscarder: number | null = null;
  lastDiscardedTile: number | null = null;
  lastActionLabel: { seat: number; kind: string; tile?: number; seq?: number } | null = null;
  private actionSeq = 0;
  wallDealStyle: 'mcr_stack' | 'sequential' = 'mcr_stack';

  /** Flags for MCR situational yakus */
  isReplacementTurn = false;
  robbingKongSeat: number | null = null;
  robbingKongTile: number | null = null;

  /** Visible tile count across rivers + open melds (0..33) for LastTile (화절장) */
  visibleCounts: number[] = new Array<number>(34).fill(0);

  /** Pending legal actions per seat (0..3) */
  pendingActions: Map<number, McrLegalAction[]> = new Map();
  /** Submitted claim / robbing-kong responses */
  claimResponses: Map<number, McrLegalAction> = new Map();

  /** Step-by-step flower events in the current round (for animations) */
  initFlowerSteps: FlowerStep[] = [];
  recentFlowerStep: FlowerStep | null = null;

  /** Round Botzone-aligned event stream */
  roundEvents: BotzoneStepEvent[] = [];
  private eventSeq = 0;

  settlement: McrRoundSettlement | null = null;

  constructor(opts: McrGameOptions = {}) {
    this.matchLength = opts.matchLength ?? 'full';
    this.totalRounds = MATCH_LENGTH_ROUNDS[this.matchLength];
    this.seed = opts.seed ?? Math.floor(Math.random() * 0x7fffffff);
    this.rng = createRng(this.seed);
    this.players = opts.players ?? [
      { playerIdx: 0, name: '나', isHuman: true, voiceId: 'zundamon' },
      { playerIdx: 1, name: '남가 AI', isHuman: false, aiModelId: 'builtin-tactical', voiceId: 'kasukabe_tsumugi' },
      { playerIdx: 2, name: '서가 AI', isHuman: false, aiModelId: 'builtin-tactical', voiceId: 'shikoku_metan' },
      { playerIdx: 3, name: '북가 AI', isHuman: false, aiModelId: 'builtin-tactical', voiceId: 'meimei_himari' },
    ];
    if (!opts._skipInitialStart) {
      this.startRound(0);
    }
  }

  private emptySeat(seat: number, playerIdx: number): McrSeatRuntime {
    return {
      seat,
      playerIdx,
      hand: [],
      drawnTile: null,
      melds: [],
      flowers: [],
      river: [],
    };
  }

  get wallRemaining(): number {
    return Math.max(0, this.wallRight - this.wallLeft + 1);
  }

  getHumanSeat(): number {
    const h = this.players.find((p) => p.isHuman);
    return h ? this.playerToSeat[h.playerIdx] : 0;
  }

  private emitEvent(ev: Omit<BotzoneStepEvent, 'seq'>): void {
    this.roundEvents.push({ ...ev, seq: this.eventSeq++ });
  }

  private setLastAction(seat: number, kind: string, tile?: number): void {
    this.actionSeq++;
    this.lastActionLabel = { seat, kind, tile, seq: this.actionSeq };
  }

  private drawFromFront(): number | null {
    if (this.wallLeft > this.wallRight) return null;
    return this.wall[this.wallLeft++];
  }

  /** Official MCR 3.6.8: Flower & Kong replacements draw from the tail end of the single 144-tile wall (NO dead wall / 왕패 없음). */
  private drawFromBack(): number | null {
    if (this.wallLeft > this.wallRight) return null;
    return this.wall[this.wallRight--];
  }

  /** Start a specific round (0..totalRounds-1), optionally with a custom predetermined deck (for tests). */
  startRound(roundIdx: number, customDeck?: number[], forceOfficialStackDeal = false): void {
    this.roundIndex = roundIdx;
    this.roundWind = Math.floor(roundIdx / 4) % 4;
    this.roundNumber = (roundIdx % 4) + 1;

    const dealRow = DEAL_TABLE[roundIdx % 16];
    this.playerToSeat = [dealRow[0], dealRow[1], dealRow[2], dealRow[3]];
    const s2p: [number, number, number, number] = [0, 0, 0, 0];
    for (let p = 0; p < 4; p++) s2p[dealRow[p]] = p;
    this.seatToPlayer = s2p;

    this.wall = customDeck ? [...customDeck] : createFullMcrDeck(this.rng);
    this.wallLeft = 0;
    this.wallRight = this.wall.length - 1;
    const useStackDeal = !customDeck || forceOfficialStackDeal;
    this.wallDealStyle = useStackDeal ? 'mcr_stack' : 'sequential';

    this.seats = [
      this.emptySeat(0, this.seatToPlayer[0]),
      this.emptySeat(1, this.seatToPlayer[1]),
      this.emptySeat(2, this.seatToPlayer[2]),
      this.emptySeat(3, this.seatToPlayer[3]),
    ];

    this.visibleCounts = new Array<number>(34).fill(0);
    this.phase = 'turn';
    this.currentSeat = 0; // East starts
    this.lastDiscarder = null;
    this.lastDiscardedTile = null;
    this.lastActionLabel = null;
    this.actionSeq = 0;
    this.isReplacementTurn = false;
    this.robbingKongSeat = null;
    this.robbingKongTile = null;
    this.pendingActions.clear();
    this.claimResponses.clear();
    this.initFlowerSteps = [];
    this.recentFlowerStep = null;
    this.roundEvents = [];
    this.eventSeq = 0;
    this.settlement = null;

    let eastFirstDraw: number;
    if (useStackDeal) {
      // Official MCR Rule 3.5.7(5)(4) dealing from 72 two-tile stacks (NO dead wall):
      // 1) 3 clockwise rounds of 2 stacks (4 tiles) per seat -> 48 tiles (wall[0..47])
      for (let cycle = 0; cycle < 3; cycle++) {
        for (let s = 0; s < 4; s++) {
          for (let k = 0; k < 4; k++) {
            this.seats[s].hand.push(this.drawFromFront()!);
          }
        }
      }
      // 2) Stack 24 [48,49]: East top (48), South bottom (49)
      //    Stack 25 [50,51]: West top (50), North bottom (51)
      //    Stack 26 [52,53]: East skip-1-stack (跳牌) top (52) -> 14th tile; wall[53] is South's 1st live draw!
      this.seats[0].hand.push(this.drawFromFront()!); // 48
      this.seats[1].hand.push(this.drawFromFront()!); // 49
      this.seats[2].hand.push(this.drawFromFront()!); // 50
      this.seats[3].hand.push(this.drawFromFront()!); // 51
      eastFirstDraw = this.drawFromFront()!;          // 52
      this.seats[0].hand.push(eastFirstDraw);
    } else {
      // Sequential customDeck layout preserved for deterministic unit tests
      for (let s = 0; s < 4; s++) {
        for (let k = 0; k < 13; k++) {
          const t = this.drawFromFront()!;
          this.seats[s].hand.push(t);
        }
      }
      eastFirstDraw = this.drawFromFront()!;
      this.seats[0].hand.push(eastFirstDraw);
    }
    this.seats[0].drawnTile = eastFirstDraw;

    // Initial Flower Replacement Phase (E -> S -> W -> N, matching MCR-Masters-Game)
    for (let s = 0; s < 4; s++) {
      const st = this.seats[s];
      while (true) {
        const fIdx = st.hand.findIndex((t) => isFlowerTile(t));
        if (fIdx < 0) break;
        const flowerTile = st.hand.splice(fIdx, 1)[0];
        st.flowers.push(flowerTile);
        const repl = this.drawFromBack()!;
        st.hand.push(repl);
        if (s === 0) st.drawnTile = repl;
        this.initFlowerSteps.push({
          seat: s,
          flowerTile,
          replacementTile: repl,
          isInitial: true,
        });
      }
      st.hand = sortTileIds(st.hand);
      // Keep drawnTile valid for East
      if (s === 0) {
        st.drawnTile = st.hand[st.hand.length - 1];
      }
    }

    // Record Botzone Wind + Deal (13 tiles each) + East's 1st Draw
    this.emitEvent({ type: 'wind', seat: 0, roundWind: this.roundWind });
    const eastFirstTile = this.seats[0].drawnTile!;
    const deal13: number[][] = [];
    for (let s = 0; s < 4; s++) {
      if (s === 0) {
        const copy = [...this.seats[0].hand];
        const idx = copy.lastIndexOf(eastFirstTile);
        if (idx >= 0) copy.splice(idx, 1);
        deal13.push(copy);
      } else {
        deal13.push([...this.seats[s].hand]);
      }
    }
    this.emitEvent({ type: 'deal', seat: 0, hands: deal13 });
    for (const fs of this.initFlowerSteps) {
      this.emitEvent({ type: 'flower', seat: fs.seat, tile: fs.flowerTile });
    }
    this.emitEvent({ type: 'draw', seat: 0, tile: eastFirstTile });

    this.computeTurnActions(0);
  }

  private makeWinningConditions(
    seat: number,
    winningTile: number,
    isDiscarded: boolean,
    isRobbingTheKong = false,
  ): WinningConditions {
    const vis = this.visibleCounts[winningTile] ?? 0;
    // In MCR, LastTile (화절장) is when 3 copies are already visible on table (discards/open melds)
    // before the winning tile appears (note: on discard, the discarded tile itself is already counted
    // in visibleCounts if added before checking, so handle carefully!).
    const isLastOfKind = isDiscarded ? vis >= 4 : vis >= 3;
    return {
      winningTile,
      isDiscarded,
      isLastTileInGame: this.wallRemaining === 0,
      isLastTileOfItsKind: isLastOfKind,
      isReplacementTile: !isDiscarded && this.isReplacementTurn,
      isRobbingTheKong,
      seatWind: TileId.E + seat,
      roundWind: TileId.E + this.roundWind,
    };
  }

  /** Compute legal actions for the active seat on its turn (holding 14 - 3*melds tiles). */
  private computeTurnActions(seat: number): void {
    this.phase = 'turn';
    this.currentSeat = seat;
    this.pendingActions.clear();
    this.claimResponses.clear();

    const st = this.seats[seat];
    const actions: McrLegalAction[] = [];

    // If holding a flower tile (drawn mid-round), must replace flower first
    const flowerTile = st.hand.find((t) => isFlowerTile(t));
    if (flowerTile !== undefined) {
      actions.push({ type: 'flower', tile: flowerTile });
      this.pendingActions.set(seat, actions);
      return;
    }

    // 1. Tsumo Hu check (only if drawnTile !== null, i.e., not right after Chi/Pon)
    if (st.drawnTile !== null) {
      const scoreHand = buildScoreHand(st.hand, st.melds);
      const wc = this.makeWinningConditions(seat, st.drawnTile, false, false);
      const sr = calculateMcrScore(scoreHand, wc);
      if (sr.isComplete && sr.totalScore >= MINIMUM_HU_SCORE) {
        actions.push({ type: 'hu', tile: st.drawnTile, huScore: sr });
      }
    }

    // 2. Ankan & Shominkan (only if drawnTile !== null and wallRemaining > 0)
    if (st.drawnTile !== null && this.wallRemaining > 0) {
      const counts = new Map<number, number>();
      for (const t of st.hand) counts.set(t, (counts.get(t) ?? 0) + 1);
      for (const [t, cnt] of counts.entries()) {
        if (cnt === 4) {
          actions.push({ type: 'ankan', tile: t });
        }
      }
      for (const m of st.melds) {
        if (m.type === 'pon' && counts.get(m.firstTile)) {
          actions.push({ type: 'shominkan', tile: m.firstTile });
        }
      }
    }

    // 3. Discard any distinct tile in concealed hand
    const seen = new Set<number>();
    for (const t of st.hand) {
      if (seen.has(t)) continue;
      seen.add(t);
      actions.push({ type: 'discard', tile: t });
    }

    this.pendingActions.set(seat, actions);
  }

  /** Submit an action for a seat. Returns true if accepted. */
  submitAction(seat: number, action: McrLegalAction): boolean {
    const legal = this.pendingActions.get(seat);
    if (!legal || legal.length === 0) return false;

    const matched = legal.find((a) => this.actionsMatch(a, action));
    if (!matched) return false;

    if (this.phase === 'turn') {
      if (seat !== this.currentSeat) return false;
      this.executeTurnAction(seat, matched);
      return true;
    }

    if (this.phase === 'claim' || this.phase === 'robbing_kong') {
      this.claimResponses.set(seat, matched);
      if (this.canResolveClaimsNow()) {
        if (this.phase === 'claim') this.resolveClaims();
        else this.resolveRobbingKong();
      }
      return true;
    }

    return false;
  }

  /**
   * Priority score for official MCR claim hierarchy:
   *   Hu (3) > Daiminkan / Pon (2) > Chi (1) > Skip (0),
   *   with closer counterclockwise seat from origin winning ties (head-bump).
   */
  private claimPriorityScore(type: McrLegalAction['type'], seat: number, origin: number): number {
    const prio =
      type === 'hu'
        ? 3
        : type === 'daiminkan' || type === 'pon'
          ? 2
          : type === 'chi'
            ? 1
            : 0;
    if (prio === 0) return 0;
    const dist = (seat - origin + 4) % 4; // 1, 2, or 3 (smaller wins)
    return prio * 10 + (4 - dist);
  }

  /**
   * Resolve claim / robbing-kong window immediately as soon as either:
   *  1. All pending seats have responded, OR
   *  2. A submitted claim (Hu / Daiminkan / Pon / Chi) strictly cannot be outranked
   *     by any remaining undecided seat's available legal actions.
   */
  private canResolveClaimsNow(): boolean {
    if (this.claimResponses.size >= this.pendingActions.size) return true;
    const origin = this.phase === 'robbing_kong' ? this.robbingKongSeat : this.lastDiscarder;
    if (origin === null) return false;

    let bestSubmitted = 0;
    for (const [s, resp] of this.claimResponses.entries()) {
      const score = this.claimPriorityScore(resp.type, s, origin);
      if (score > bestSubmitted) bestSubmitted = score;
    }
    if (bestSubmitted === 0) return false;

    for (const [u, acts] of this.pendingActions.entries()) {
      if (this.claimResponses.has(u)) continue;
      for (const a of acts) {
        if (this.claimPriorityScore(a.type, u, origin) > bestSubmitted) {
          return false;
        }
      }
    }
    return true;
  }

  private actionsMatch(a: McrLegalAction, b: McrLegalAction): boolean {
    if (a.type !== b.type) return false;
    if (a.type === 'skip' || a.type === 'hu') return true;
    if (a.type === 'chi') {
      if (b.chiMidTile !== undefined && a.chiMidTile !== undefined) {
        return a.chiMidTile === b.chiMidTile;
      }
      if (a.consume && b.consume) {
        return a.consume[0] === b.consume[0] && a.consume[1] === b.consume[1];
      }
      return true;
    }
    return a.tile === b.tile;
  }

  private executeTurnAction(seat: number, action: McrLegalAction): void {
    const st = this.seats[seat];
    this.recentFlowerStep = null;

    if (action.type === 'flower') {
      const fTile = action.tile!;
      const idx = st.hand.indexOf(fTile);
      if (idx >= 0) st.hand.splice(idx, 1);
      st.flowers.push(fTile);
      this.setLastAction(seat, 'flower', fTile);
      this.emitEvent({ type: 'flower', seat, tile: fTile });

      const repl = this.drawFromBack();
      if (repl === null) {
        this.finishAsDraw();
        return;
      }
      st.hand.push(repl);
      st.drawnTile = repl;
      // 공식 국표마작 룰북(p.14, p.43): 화패 보충패로 화료 시 공상개화(8점) 불인정, 자모(1점) 계산
      this.isReplacementTurn = false;
      this.recentFlowerStep = {
        seat,
        flowerTile: fTile,
        replacementTile: repl,
        isInitial: false,
      };
      if (!isFlowerTile(repl)) {
        this.emitEvent({ type: 'draw', seat, tile: repl });
      }
      this.computeTurnActions(seat);
      return;
    }

    if (action.type === 'hu') {
      this.finishAsHu(seat, null, st.drawnTile!, action.huScore!, false);
      return;
    }

    if (action.type === 'ankan') {
      const tile = action.tile!;
      for (let k = 0; k < 4; k++) {
        const idx = st.hand.indexOf(tile);
        if (idx >= 0) st.hand.splice(idx, 1);
      }
      st.melds.push({
        type: 'ankan',
        tiles: [tile, tile, tile, tile],
        firstTile: tile,
        fromSeat: seat,
        calledTile: tile,
      });
      st.hand = sortTileIds(st.hand);
      st.drawnTile = null;
      this.setLastAction(seat, 'ankan', tile);
      this.emitEvent({ type: 'ankan', seat, tile });

      const repl = this.drawFromBack();
      if (repl === null) {
        this.finishAsDraw();
        return;
      }
      st.hand.push(repl);
      st.drawnTile = repl;
      this.isReplacementTurn = true;
      if (!isFlowerTile(repl)) {
        this.emitEvent({ type: 'draw', seat, tile: repl });
      }
      this.computeTurnActions(seat);
      return;
    }

    if (action.type === 'shominkan') {
      const tile = action.tile!;
      const idx = st.hand.indexOf(tile);
      if (idx >= 0) st.hand.splice(idx, 1);
      const ponMeld = st.melds.find((m) => m.type === 'pon' && m.firstTile === tile)!;
      ponMeld.type = 'shominkan';
      ponMeld.tiles = [tile, tile, tile, tile];
      this.visibleCounts[tile] += 1;
      st.hand = sortTileIds(st.hand);
      st.drawnTile = null;
      this.setLastAction(seat, 'shominkan', tile);
      this.emitEvent({ type: 'shominkan', seat, tile });

      // Check Robbing the Kong (창공화) for the other 3 seats
      this.robbingKongSeat = seat;
      this.robbingKongTile = tile;
      this.pendingActions.clear();
      this.claimResponses.clear();

      for (let d = 1; d <= 3; d++) {
        const other = (seat + d) % 4;
        const otherHand = [...this.seats[other].hand, tile];
        const scoreHand = buildScoreHand(otherHand, this.seats[other].melds);
        const wc = this.makeWinningConditions(other, tile, true, true);
        const sr = calculateMcrScore(scoreHand, wc);
        if (sr.isComplete && sr.totalScore >= MINIMUM_HU_SCORE) {
          this.pendingActions.set(other, [
            { type: 'hu', tile, huScore: sr },
            { type: 'skip' },
          ]);
        }
      }

      if (this.pendingActions.size > 0) {
        this.phase = 'robbing_kong';
        return;
      }

      // No one can rob the kong -> draw replacement tile
      this.completeShominkanDraw(seat);
      return;
    }

    if (action.type === 'discard') {
      const tile = action.tile!;
      const tsumogiri = st.drawnTile !== null && st.drawnTile === tile;
      const idx = st.hand.lastIndexOf(tile);
      if (idx >= 0) st.hand.splice(idx, 1);
      st.hand = sortTileIds(st.hand);
      st.drawnTile = null;
      st.river.push({ tile, tsumogiri });
      this.visibleCounts[tile] += 1;
      this.lastDiscarder = seat;
      this.lastDiscardedTile = tile;
      this.isReplacementTurn = false;
      this.setLastAction(seat, 'discard', tile);
      this.emitEvent({ type: 'play', seat, tile });

      this.openClaimWindow(seat, tile);
    }
  }

  private completeShominkanDraw(seat: number): void {
    this.robbingKongSeat = null;
    this.robbingKongTile = null;
    const st = this.seats[seat];
    const repl = this.drawFromBack();
    if (repl === null) {
      this.finishAsDraw();
      return;
    }
    st.hand.push(repl);
    st.drawnTile = repl;
    this.isReplacementTurn = true;
    if (!isFlowerTile(repl)) {
      this.emitEvent({ type: 'draw', seat, tile: repl });
    }
    this.computeTurnActions(seat);
  }

  private resolveRobbingKong(): void {
    const kongSeat = this.robbingKongSeat!;
    const tile = this.robbingKongTile!;
    // Closest seat counterclockwise from kongSeat gets priority
    for (let d = 1; d <= 3; d++) {
      const s = (kongSeat + d) % 4;
      const resp = this.claimResponses.get(s);
      if (resp && resp.type === 'hu') {
        this.finishAsHu(s, kongSeat, tile, resp.huScore!, true);
        return;
      }
    }
    this.completeShominkanDraw(kongSeat);
  }

  private openClaimWindow(discarder: number, tile: number): void {
    this.pendingActions.clear();
    this.claimResponses.clear();

    const canCallNonHu = this.wallRemaining > 0;

    for (let d = 1; d <= 3; d++) {
      const seat = (discarder + d) % 4;
      const st = this.seats[seat];
      const acts: McrLegalAction[] = [];

      // 1. Ron Hu check (allowed even on wallRemaining === 0 -> 해저로월!)
      const testHand = [...st.hand, tile];
      const scoreHand = buildScoreHand(testHand, st.melds);
      const wc = this.makeWinningConditions(seat, tile, true, false);
      const sr = calculateMcrScore(scoreHand, wc);
      if (sr.isComplete && sr.totalScore >= MINIMUM_HU_SCORE) {
        acts.push({ type: 'hu', tile, huScore: sr });
      }

      if (canCallNonHu) {
        const cnt = st.hand.filter((t) => t === tile).length;
        if (cnt >= 2) {
          acts.push({ type: 'pon', tile });
        }
        if (cnt === 3) {
          acts.push({ type: 'daiminkan', tile });
        }
        // Chi: only next seat (d === 1) and number tile
        if (d === 1 && isNumberTile(tile)) {
          const num = tileNumber(tile);
          const has = (x: number) => st.hand.includes(x);
          // tile is right (n-2, n-1, [n]) -> mid = tile - 1
          if (num >= 3 && has(tile - 2) && has(tile - 1)) {
            acts.push({ type: 'chi', tile, consume: [tile - 2, tile - 1], chiMidTile: tile - 1 });
          }
          // tile is middle (n-1, [n], n+1) -> mid = tile
          if (num >= 2 && num <= 8 && has(tile - 1) && has(tile + 1)) {
            acts.push({ type: 'chi', tile, consume: [tile - 1, tile + 1], chiMidTile: tile });
          }
          // tile is left ([n], n+1, n+2) -> mid = tile + 1
          if (num <= 7 && has(tile + 1) && has(tile + 2)) {
            acts.push({ type: 'chi', tile, consume: [tile + 1, tile + 2], chiMidTile: tile + 1 });
          }
        }
      }

      if (acts.length > 0) {
        acts.push({ type: 'skip' });
        this.pendingActions.set(seat, acts);
      }
    }

    if (this.pendingActions.size > 0) {
      this.phase = 'claim';
      return;
    }

    this.advanceTurnDraw((discarder + 1) % 4);
  }

  private resolveClaims(): void {
    const discarder = this.lastDiscarder!;
    const tile = this.lastDiscardedTile!;

    // Priority 1: Hu (closest counterclockwise from discarder wins — official MCR)
    for (let d = 1; d <= 3; d++) {
      const s = (discarder + d) % 4;
      const r = this.claimResponses.get(s);
      if (r && r.type === 'hu') {
        this.finishAsHu(s, discarder, tile, r.huScore!, false);
        return;
      }
    }

    // Priority 2: Daiminkan or Pon
    for (let d = 1; d <= 3; d++) {
      const s = (discarder + d) % 4;
      const r = this.claimResponses.get(s);
      if (r && (r.type === 'daiminkan' || r.type === 'pon')) {
        this.executeClaimMeld(s, discarder, tile, r);
        return;
      }
    }

    // Priority 3: Chi (next seat only)
    const nextSeat = (discarder + 1) % 4;
    const chiResp = this.claimResponses.get(nextSeat);
    if (chiResp && chiResp.type === 'chi') {
      this.executeClaimMeld(nextSeat, discarder, tile, chiResp);
      return;
    }

    // Everyone skipped -> next seat draws
    this.advanceTurnDraw(nextSeat);
  }

  private executeClaimMeld(seat: number, discarder: number, tile: number, action: McrLegalAction): void {
    const st = this.seats[seat];
    const discRiver = this.seats[discarder].river;
    if (discRiver.length > 0) discRiver[discRiver.length - 1].claimed = true;

    if (action.type === 'pon') {
      for (let k = 0; k < 2; k++) {
        const idx = st.hand.indexOf(tile);
        if (idx >= 0) st.hand.splice(idx, 1);
      }
      this.visibleCounts[tile] += 2;
      st.melds.push({
        type: 'pon',
        tiles: [tile, tile, tile],
        firstTile: tile,
        fromSeat: discarder,
        calledTile: tile,
      });
      st.hand = sortTileIds(st.hand);
      st.drawnTile = null;
      this.setLastAction(seat, 'pon', tile);
      this.emitEvent({ type: 'pon', seat, tile });
      this.computeTurnActions(seat);
      return;
    }

    if (action.type === 'daiminkan') {
      for (let k = 0; k < 3; k++) {
        const idx = st.hand.indexOf(tile);
        if (idx >= 0) st.hand.splice(idx, 1);
      }
      this.visibleCounts[tile] += 3;
      st.melds.push({
        type: 'daiminkan',
        tiles: [tile, tile, tile, tile],
        firstTile: tile,
        fromSeat: discarder,
        calledTile: tile,
      });
      st.hand = sortTileIds(st.hand);
      st.drawnTile = null;
      this.setLastAction(seat, 'daiminkan', tile);
      this.emitEvent({ type: 'daiminkan', seat, tile });

      const repl = this.drawFromBack();
      if (repl === null) {
        this.finishAsDraw();
        return;
      }
      st.hand.push(repl);
      st.drawnTile = repl;
      this.isReplacementTurn = true;
      if (!isFlowerTile(repl)) {
        this.emitEvent({ type: 'draw', seat, tile: repl });
      }
      this.computeTurnActions(seat);
      return;
    }

    if (action.type === 'chi') {
      const [c1, c2] = action.consume!;
      for (const c of [c1, c2]) {
        const idx = st.hand.indexOf(c);
        if (idx >= 0) st.hand.splice(idx, 1);
        this.visibleCounts[c] += 1;
      }
      const seqTiles = sortTileIds([c1, c2, tile]);
      st.melds.push({
        type: 'chi',
        tiles: seqTiles,
        firstTile: seqTiles[0],
        fromSeat: discarder,
        calledTile: tile,
      });
      st.hand = sortTileIds(st.hand);
      st.drawnTile = null;
      this.setLastAction(seat, 'chi', tile);
      this.emitEvent({ type: 'chi', seat, tile, midTile: seqTiles[1] });
      this.computeTurnActions(seat);
    }
  }

  private advanceTurnDraw(nextSeat: number): void {
    const drawn = this.drawFromFront();
    if (drawn === null) {
      this.finishAsDraw();
      return;
    }
    const st = this.seats[nextSeat];
    st.hand.push(drawn);
    st.drawnTile = drawn;
    this.isReplacementTurn = false;
    if (!isFlowerTile(drawn)) {
      this.emitEvent({ type: 'draw', seat: nextSeat, tile: drawn });
    }
    this.computeTurnActions(nextSeat);
  }

  private finishAsHu(
    winnerSeat: number,
    loserSeat: number | null,
    winningTile: number,
    scoreResult: ScoreResult,
    isRobbingKong: boolean,
  ): void {
    const isTsumo = loserSeat === null;
    const winnerPlayerIdx = this.seatToPlayer[winnerSeat];
    const loserPlayerIdx = loserSeat !== null ? this.seatToPlayer[loserSeat] : undefined;
    const flowerCount = this.seats[winnerSeat].flowers.length;
    const totalFan = scoreResult.totalScore + flowerCount;

    const deltas: [number, number, number, number] = [0, 0, 0, 0];
    if (isTsumo) {
      for (let p = 0; p < 4; p++) {
        if (p === winnerPlayerIdx) deltas[p] = (totalFan + 8) * 3;
        else deltas[p] = -(totalFan + 8);
      }
    } else {
      for (let p = 0; p < 4; p++) {
        if (p === winnerPlayerIdx) deltas[p] = totalFan + 24;
        else if (p === loserPlayerIdx) deltas[p] = -(totalFan + 8);
        else deltas[p] = -8;
      }
    }

    for (let p = 0; p < 4; p++) this.scores[p] += deltas[p];

    const revealedHands: [number[], number[], number[], number[]] = [
      sortTileIds(this.seats[0].hand),
      sortTileIds(this.seats[1].hand),
      sortTileIds(this.seats[2].hand),
      sortTileIds(this.seats[3].hand),
    ];
    if (!isTsumo) {
      revealedHands[winnerSeat] = sortTileIds([...this.seats[winnerSeat].hand, winningTile]);
    }

    this.setLastAction(winnerSeat, isTsumo ? 'tsumo' : 'ron', winningTile);
    this.emitEvent({ type: 'hu', seat: winnerSeat, tile: winningTile });

    this.settlement = {
      kind: 'hu',
      winnerSeat,
      winnerPlayerIdx,
      loserSeat: loserSeat ?? undefined,
      loserPlayerIdx,
      winningTile,
      isTsumo,
      isRobbingKong,
      scoreResult,
      flowerCount,
      totalPointsWithFlowers: totalFan,
      scoreDeltas: deltas,
      scoresAfter: [...this.scores] as [number, number, number, number],
      revealedHands,
      revealedMelds: [
        this.seats[0].melds.map((m) => ({ ...m, tiles: [...m.tiles] })),
        this.seats[1].melds.map((m) => ({ ...m, tiles: [...m.tiles] })),
        this.seats[2].melds.map((m) => ({ ...m, tiles: [...m.tiles] })),
        this.seats[3].melds.map((m) => ({ ...m, tiles: [...m.tiles] })),
      ],
      revealedFlowers: [
        [...this.seats[0].flowers],
        [...this.seats[1].flowers],
        [...this.seats[2].flowers],
        [...this.seats[3].flowers],
      ],
    };

    this.completedRounds.push({
      roundIndex: this.roundIndex,
      roundWind: this.roundWind,
      roundNumber: this.roundNumber,
      seatToPlayer: [...this.seatToPlayer] as [number, number, number, number],
      settlement: this.settlement,
      events: [...this.roundEvents],
      initialWall: [...this.wall],
      wallDealStyle: this.wallDealStyle,
    });

    this.pendingActions.clear();
    this.claimResponses.clear();
    this.phase = this.roundIndex + 1 >= this.totalRounds ? 'match_end' : 'round_end';
  }

  private finishAsDraw(): void {
    this.setLastAction(this.currentSeat, 'draw');
    this.emitEvent({ type: 'huang', seat: this.currentSeat });

    this.settlement = {
      kind: 'draw',
      scoreDeltas: [0, 0, 0, 0],
      scoresAfter: [...this.scores] as [number, number, number, number],
      revealedHands: [
        sortTileIds(this.seats[0].hand),
        sortTileIds(this.seats[1].hand),
        sortTileIds(this.seats[2].hand),
        sortTileIds(this.seats[3].hand),
      ],
      revealedMelds: [
        this.seats[0].melds.map((m) => ({ ...m, tiles: [...m.tiles] })),
        this.seats[1].melds.map((m) => ({ ...m, tiles: [...m.tiles] })),
        this.seats[2].melds.map((m) => ({ ...m, tiles: [...m.tiles] })),
        this.seats[3].melds.map((m) => ({ ...m, tiles: [...m.tiles] })),
      ],
      revealedFlowers: [
        [...this.seats[0].flowers],
        [...this.seats[1].flowers],
        [...this.seats[2].flowers],
        [...this.seats[3].flowers],
      ],
    };

    this.completedRounds.push({
      roundIndex: this.roundIndex,
      roundWind: this.roundWind,
      roundNumber: this.roundNumber,
      seatToPlayer: [...this.seatToPlayer] as [number, number, number, number],
      settlement: this.settlement,
      events: [...this.roundEvents],
      initialWall: [...this.wall],
      wallDealStyle: this.wallDealStyle,
    });

    this.pendingActions.clear();
    this.claimResponses.clear();
    this.phase = this.roundIndex + 1 >= this.totalRounds ? 'match_end' : 'round_end';
  }

  /** Advance to the next round after 'round_end'. Returns false if match already ended. */
  nextRound(): boolean {
    if (this.roundIndex + 1 >= this.totalRounds) {
      this.phase = 'match_end';
      return false;
    }
    this.startRound(this.roundIndex + 1);
    return true;
  }

  /** Serialize full in-progress engine state so a match can be restored on the exact turn/step. */
  serializeState(): SerializedMcrGameState {
    return {
      version: 1,
      matchLength: this.matchLength,
      totalRounds: this.totalRounds,
      seed: this.seed,
      players: this.players.map((p) => ({ ...p })),
      scores: [...this.scores] as [number, number, number, number],
      completedRounds: this.completedRounds.map((r) => ({
        ...r,
        seatToPlayer: [...r.seatToPlayer] as [number, number, number, number],
        events: r.events.map((ev) => ({ ...ev })),
        initialWall: r.initialWall ? [...r.initialWall] : undefined,
      })),
      roundIndex: this.roundIndex,
      roundWind: this.roundWind,
      roundNumber: this.roundNumber,
      playerToSeat: [...this.playerToSeat] as [number, number, number, number],
      seatToPlayer: [...this.seatToPlayer] as [number, number, number, number],
      wall: [...this.wall],
      wallLeft: this.wallLeft,
      wallRight: this.wallRight,
      seats: this.seats.map((st) => ({
        seat: st.seat,
        playerIdx: st.playerIdx,
        hand: [...st.hand],
        drawnTile: st.drawnTile,
        melds: st.melds.map((m) => ({ ...m, tiles: [...m.tiles] })),
        flowers: [...st.flowers],
        river: st.river.map((rv) => ({ ...rv })),
      })) as [McrSeatRuntime, McrSeatRuntime, McrSeatRuntime, McrSeatRuntime],
      phase: this.phase,
      currentSeat: this.currentSeat,
      lastDiscarder: this.lastDiscarder,
      lastDiscardedTile: this.lastDiscardedTile,
      lastActionLabel: this.lastActionLabel ? { ...this.lastActionLabel } : null,
      actionSeq: this.actionSeq,
      wallDealStyle: this.wallDealStyle,
      isReplacementTurn: this.isReplacementTurn,
      robbingKongSeat: this.robbingKongSeat,
      robbingKongTile: this.robbingKongTile,
      visibleCounts: [...this.visibleCounts],
      pendingActions: Array.from(this.pendingActions.entries()).map(([seat, acts]) => [
        seat,
        acts.map((a) => ({ ...a })),
      ]),
      claimResponses: Array.from(this.claimResponses.entries()).map(([seat, act]) => [
        seat,
        { ...act },
      ]),
      initFlowerSteps: this.initFlowerSteps.map((fs) => ({ ...fs })),
      recentFlowerStep: this.recentFlowerStep ? { ...this.recentFlowerStep } : null,
      roundEvents: this.roundEvents.map((ev) => ({ ...ev })),
      eventSeq: this.eventSeq,
      settlement: this.settlement ? { ...this.settlement } : null,
    };
  }

  static fromSerialized(data: SerializedMcrGameState): McrGameEngine {
    const eng = new McrGameEngine({
      matchLength: data.matchLength,
      players: data.players.map((p) => ({ ...p })),
      seed: (data.seed ^ ((data.roundIndex + 1) * 0x9e3779b1)) >>> 0,
      _skipInitialStart: true,
    });
    for (let i = 0; i < 4; i++) eng.scores[i] = data.scores[i] ?? 0;
    eng.completedRounds.push(...data.completedRounds.map((r) => ({ ...r })));
    eng.roundIndex = data.roundIndex;
    eng.roundWind = data.roundWind;
    eng.roundNumber = data.roundNumber;
    eng.playerToSeat = [...data.playerToSeat] as [number, number, number, number];
    eng.seatToPlayer = [...data.seatToPlayer] as [number, number, number, number];
    eng.wall = [...data.wall];
    eng.wallLeft = data.wallLeft;
    eng.wallRight = data.wallRight;
    eng.seats = data.seats.map((st) => ({
      seat: st.seat,
      playerIdx: st.playerIdx,
      hand: [...st.hand],
      drawnTile: st.drawnTile,
      melds: st.melds.map((m) => ({ ...m, tiles: [...m.tiles] })),
      flowers: [...st.flowers],
      river: st.river.map((rv) => ({ ...rv })),
    })) as [McrSeatRuntime, McrSeatRuntime, McrSeatRuntime, McrSeatRuntime];
    eng.phase = data.phase;
    eng.currentSeat = data.currentSeat;
    eng.lastDiscarder = data.lastDiscarder;
    eng.lastDiscardedTile = data.lastDiscardedTile;
    eng.lastActionLabel = data.lastActionLabel ? { ...data.lastActionLabel } : null;
    eng.actionSeq = data.actionSeq ?? data.lastActionLabel?.seq ?? 0;
    eng.wallDealStyle = data.wallDealStyle ?? 'mcr_stack';
    eng.isReplacementTurn = data.isReplacementTurn;
    eng.robbingKongSeat = data.robbingKongSeat;
    eng.robbingKongTile = data.robbingKongTile;
    eng.visibleCounts = [...data.visibleCounts];
    eng.pendingActions = new Map(
      data.pendingActions.map(([seat, acts]) => [seat, acts.map((a) => ({ ...a }))]),
    );
    eng.claimResponses = new Map(
      data.claimResponses.map(([seat, act]) => [seat, { ...act }]),
    );
    eng.initFlowerSteps = data.initFlowerSteps.map((fs) => ({ ...fs }));
    eng.recentFlowerStep = data.recentFlowerStep ? { ...data.recentFlowerStep } : null;
    eng.roundEvents = data.roundEvents.map((ev) => ({ ...ev }));
    eng.eventSeq = data.eventSeq;
    eng.settlement = data.settlement ? { ...data.settlement } : null;
    return eng;
  }

  /** Export completed rounds as Botzone-compatible JSON lines for external analysis or replay. */
  exportBotzoneJsonl(): string {
    return this.completedRounds
      .map((r) =>
        JSON.stringify({
          roundIndex: r.roundIndex,
          roundWind: r.roundWind,
          roundNumber: r.roundNumber,
          seatToPlayer: r.seatToPlayer,
          players: this.players.map((p) => ({ name: p.name, model: p.aiModelId ?? 'human' })),
          events: r.events.map((ev) => ({
            seq: ev.seq,
            type: ev.type,
            seat: ev.seat,
            tile: ev.tile !== undefined ? tileIdToBotzone(ev.tile) : undefined,
            midTile: ev.midTile !== undefined ? tileIdToBotzone(ev.midTile) : undefined,
            tileCode: ev.tile !== undefined ? tileIdToCode(ev.tile) : undefined,
          })),
          settlement: {
            kind: r.settlement.kind,
            winnerSeat: r.settlement.winnerSeat,
            loserSeat: r.settlement.loserSeat,
            totalFan: r.settlement.totalPointsWithFlowers ?? 0,
            scoreDeltas: r.settlement.scoreDeltas,
          },
        }),
      )
      .join('\n');
  }
}
