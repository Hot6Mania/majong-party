/**
 * Authoritative Online MCR Match Room (`OnlineMatchRoom`).
 *
 * Guarantees:
 *  - Shared 144-tile MCR engine (`src/mcr/mcrGame.ts`) — 100% rule parity with local mode
 *  - Per-room serial execution queue (eliminates simultaneous claim & timer race conditions)
 *  - Strict action idempotency (`roundIndex` + `actionSeq` verification)
 *  - Zero-leak seat-masked `WireMcrTableSnapshot` emission (opponent hands/wall/ankan never sent)
 *  - Authoritative 5+20s timer (per-round 20s bank refill, 250ms auto-flower, 15s round-end advance)
 *  - Full ⚡ 번개맨 (Disconnect) & AFK_AUTO state machine:
 *      • 8s reconnect grace -> DISCONNECTED
 *      • Auto-Hu (600ms turn / 500ms claim & robbing kong) when disconnected or AFK!
 *      • Fast auto-tsumogiri (1200ms disconnected / 1500ms AFK)
 *      • Fast auto-skip claims (300ms) when no Hu available
 *      • Instant zero-loss reconnect (`reload_data`)
 *  - Append-only timestamped canonical event log for 10-minute delayed spectating & gzip paipu
 */

import {
  type MatchLength,
  McrGameEngine,
  type McrLegalAction,
  type McrPlayerConfig,
  type SerializedMcrGameState,
  buildScoreHand,
} from '../../../src/mcr/mcrGame.ts';
import {
  type DiscardTenpaiOption,
  type WaitTileScoreInfo,
  evaluateDiscardTenpaiOptions,
  evaluateTenpaiWaits,
} from '../../../src/mcr/tenpaiCalculator.ts';
import { TileId, isFlowerTile } from '../../../src/mcr/tiles.ts';
import type {
  CanonicalMatchEvent,
  ServerWsMessage,
  WireMcrTableSnapshot,
} from '../../../src/online/protocol.ts';
import { INITIAL_RATING, INITIAL_TIER_CODE, type TierCode } from '../../../src/online/tierMeta.ts';
import type {
  AiDecisionContext,
  OnlineMatchMode,
  OnlineSeatRatingChange,
  OnlineTableStamp,
  OnlineTurnTimerSnapshot,
  SeatConnectionState,
  SeatSnapshot,
} from '../../../src/session/types.ts';
import {
  type RatingParticipantInput,
  computeAbandonCooldownMs,
  computeMcrTablePoints,
  computePlacements,
  computeRankedRatingChanges,
} from '../rating/ratingEngine.ts';
import {
  DefaultServerAiProvider,
  type ServerAiChooser,
  buildServerAiContext,
} from './serverAiProvider.ts';

export interface OnlineRoomPlayerMeta {
  playerIdx: number;
  userId?: string;
  friendCode?: string;
  name: string;
  voiceId: string;
  avatarIconId?: string;
  isHuman: boolean;
  aiModelId?: string;
  rating: number;
  tierCode: TierCode;
  rankedGames: number;
}

export interface OnlineRoomTimingConfig {
  /** Base time per turn/claim in seconds (0 = unlimited for friend rooms). Default: 5 */
  timeBaseSec: number;
  /** Per-round bank seconds (refilled each round). Default: 20 */
  timeBankSec: number;
  /** Reconnect grace before entering ⚡ 번개맨 mode (ms). Default: 8000 */
  reconnectGraceMs: number;
  /** Disconnected fast tsumogiri delay (ms). Default: 1200 */
  disconnectTsumogiriMs: number;
  /** Disconnected auto-Hu delay on own turn (ms). Default: 600 */
  disconnectTurnHuMs: number;
  /** Disconnected auto-Hu delay on claim/robbing_kong (ms). Default: 500 */
  disconnectClaimHuMs: number;
  /** Disconnected auto-skip delay on non-Hu claims (ms). Default: 300 */
  disconnectSkipMs: number;
  /** AFK fast tsumogiri delay (ms). Default: 1500 */
  afkTsumogiriMs: number;
  /** Auto-flower replacement delay (ms). Default: 250 */
  autoFlowerMs: number;
  /** Auto-advance delay on round_end if not all players clicked Ready (ms). Default: 7000 */
  roundEndAutoNextMs: number;
  /** AI thinking delay (ms). Default: 420 */
  aiActionDelayMs: number;
}

export const DEFAULT_RANKED_TIMING: OnlineRoomTimingConfig = {
  timeBaseSec: 5,
  timeBankSec: 20,
  reconnectGraceMs: 8_000,
  disconnectTsumogiriMs: 1_200,
  disconnectTurnHuMs: 600,
  disconnectClaimHuMs: 500,
  disconnectSkipMs: 300,
  afkTsumogiriMs: 1_500,
  autoFlowerMs: 250,
  roundEndAutoNextMs: 7_000,
  aiActionDelayMs: 420,
};

export interface PlayerMatchTelemetry {
  disconnectTurns: number;
  totalTurns: number;
  timeoutCount: number;
  thinkMsSum: number;
  thinkCount: number;
  abandoned: boolean;
}

export interface OnlineMatchRoomCallbacks {
  sendToUser: (userId: string, msg: ServerWsMessage) => void;
  onCanonicalEvent?: (matchId: string, event: CanonicalMatchEvent) => void;
  onCheckpoint?: (matchId: string, stateJson: string) => void;
  onMatchFinished?: (result: OnlineMatchFinalizedPayload) => void;
  onMatchAborted?: (matchId: string, reason: string) => void;
  getSpectatorCount?: (matchId: string) => number;
  /** Delegate high-tier neural ONNX AI inference to a connected human client via public-key encrypted envelope */
  requestDelegatedNeuralMove?: (params: {
    matchId: string;
    aiSeat: number;
    preferredModelId: string;
    ctx: AiDecisionContext;
    candidateUserIds: string[];
  }) => Promise<McrLegalAction | null>;
}

export interface OnlineMatchFinalizedPayload {
  matchId: string;
  mode: OnlineMatchMode;
  tournamentId?: string | null;
  matchLength: MatchLength;
  startedAt: number;
  finishedAt: number;
  players: OnlineRoomPlayerMeta[];
  finalScores: [number, number, number, number];
  placements: [number, number, number, number];
  ratingChanges: OnlineSeatRatingChange[];
  telemetryByPlayerIdx: [
    PlayerMatchTelemetry,
    PlayerMatchTelemetry,
    PlayerMatchTelemetry,
    PlayerMatchTelemetry,
  ];
  rounds: McrGameEngine['completedRounds'];
  botzoneJsonl: string;
}

export interface SerializedOnlineRoomCheckpoint {
  v: 2;
  engine: SerializedMcrGameState;
  currentActionSeq: number;
  version?: number;
  bankRemainingMs: [number, number, number, number];
  allowAiAssist?: boolean;
  startedAt?: number;
  roundReadySeats?: number[];
  canonicalEvents?: CanonicalMatchEvent[];
}

export interface OnlineMatchRoomInit {
  matchId: string;
  mode: OnlineMatchMode;
  tournamentId?: string | null;
  matchLength: MatchLength;
  spectateDelaySec: number;
  /** Strictly allowed ONLY when `mode === 'friend'` */
  allowAiAssist?: boolean;
  players: [
    OnlineRoomPlayerMeta,
    OnlineRoomPlayerMeta,
    OnlineRoomPlayerMeta,
    OnlineRoomPlayerMeta,
  ];
  timing?: Partial<OnlineRoomTimingConfig>;
  seed?: number;
  aiProvider?: ServerAiChooser;
  callbacks: OnlineMatchRoomCallbacks;
  restoredEngineState?: SerializedMcrGameState;
  restoredCheckpoint?: SerializedOnlineRoomCheckpoint;
}

export class OnlineMatchRoom {
  readonly matchId: string;
  readonly mode: OnlineMatchMode;
  readonly tournamentId: string | null;
  readonly matchLength: MatchLength;
  readonly spectateDelaySec: number;
  readonly allowAiAssist: boolean;
  readonly startedAt: number;
  readonly players: [
    OnlineRoomPlayerMeta,
    OnlineRoomPlayerMeta,
    OnlineRoomPlayerMeta,
    OnlineRoomPlayerMeta,
  ];
  readonly timing: OnlineRoomTimingConfig;
  readonly engine: McrGameEngine;
  private readonly aiProvider: ServerAiChooser;
  private readonly cb: OnlineMatchRoomCallbacks;

  /** Per-playerIdx (0..3) connection state */
  private connStates: [SeatConnectionState, SeatConnectionState, SeatConnectionState, SeatConnectionState] = [
    'online',
    'online',
    'online',
    'online',
  ];
  /** Per-playerIdx (0..3) remaining bank time in ms (refilled every round) */
  private bankRemainingMs: [number, number, number, number];
  /** Per-playerIdx consecutive online timeouts (2 -> AFK_AUTO) */
  private consecutiveTimeouts: [number, number, number, number] = [0, 0, 0, 0];
  /** Per-playerIdx telemetry */
  private telemetry: [
    PlayerMatchTelemetry,
    PlayerMatchTelemetry,
    PlayerMatchTelemetry,
    PlayerMatchTelemetry,
  ] = [
    { disconnectTurns: 0, totalTurns: 0, timeoutCount: 0, thinkMsSum: 0, thinkCount: 0, abandoned: false },
    { disconnectTurns: 0, totalTurns: 0, timeoutCount: 0, thinkMsSum: 0, thinkCount: 0, abandoned: false },
    { disconnectTurns: 0, totalTurns: 0, timeoutCount: 0, thinkMsSum: 0, thinkCount: 0, abandoned: false },
    { disconnectTurns: 0, totalTurns: 0, timeoutCount: 0, thinkMsSum: 0, thinkCount: 0, abandoned: false },
  ];

  private reconnectGraceTimers = new Map<number, ReturnType<typeof setTimeout>>(); // playerIdx -> timer
  private decisionTimers = new Map<number, ReturnType<typeof setTimeout>>(); // absSeat -> timer
  private roundEndTimer: ReturnType<typeof setTimeout> | null = null;
  private roundEndAutoNextAt: number | null = null;
  private roundReadySeats = new Set<number>();

  private turnStartedAt = Date.now();
  private seatDeadlines = new Map<number, number>(); // absSeat -> deadlineAt
  private currentActionSeq = 0;
  private version = 0;
  private stampSeq = 0;
  private recentStamp: OnlineTableStamp | null = null;
  private lastStampByUser = new Map<string, number>();
  private lastLoggedRoundIndex = -1;
  private lastLoggedRoundEventCount = 0;
  private canonicalSeq = 0;
  readonly canonicalEvents: CanonicalMatchEvent[] = [];

  private finished = false;
  private disposed = false;
  private finalSettlementPayload: OnlineMatchFinalizedPayload | null = null;
  private endVote: {
    proposerUserId: string;
    proposerName: string;
    acceptedUserIds: Set<string>;
    expiresAt: number;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  /** Serial execution chain to guarantee zero race conditions inside a room */
  private serialQueue: Promise<void> = Promise.resolve();

  constructor(init: OnlineMatchRoomInit) {
    const cp = init.restoredCheckpoint;
    this.matchId = init.matchId;
    this.mode = init.mode;
    this.tournamentId = init.tournamentId ?? null;
    this.matchLength = init.matchLength;
    this.spectateDelaySec = init.spectateDelaySec;
    // Strict fair-play invariant: AI assist can NEVER be enabled in Ranked or Tournament rooms.
    this.allowAiAssist = init.mode === 'friend' && Boolean(cp?.allowAiAssist ?? init.allowAiAssist);
    this.startedAt = cp?.startedAt ?? Date.now();
    this.players = init.players;
    this.timing = { ...DEFAULT_RANKED_TIMING, ...init.timing };
    this.aiProvider = init.aiProvider ?? new DefaultServerAiProvider();
    this.cb = init.callbacks;

    const bankInit = this.timing.timeBankSec * 1000;
    this.bankRemainingMs = cp?.bankRemainingMs
      ? [...cp.bankRemainingMs] as [number, number, number, number]
      : [bankInit, bankInit, bankInit, bankInit];
    if (cp && typeof cp.currentActionSeq === 'number') {
      this.currentActionSeq = cp.currentActionSeq;
    }
    if (cp && typeof cp.version === 'number') {
      this.version = cp.version;
    }
    if (cp?.roundReadySeats) {
      for (const s of cp.roundReadySeats) this.roundReadySeats.add(s);
    }

    const enginePlayers: McrPlayerConfig[] = this.players.map((p) => ({
      playerIdx: p.playerIdx,
      name: p.name,
      isHuman: p.isHuman,
      aiModelId: p.aiModelId,
      voiceId: p.voiceId,
    }));

    const engineState = cp?.engine ?? init.restoredEngineState;
    this.engine = engineState
      ? McrGameEngine.fromSerialized(engineState)
      : new McrGameEngine({
          matchLength: this.matchLength,
          players: enginePlayers,
          seed: init.seed,
          autoFlowerForHuman: false,
        });

    // Restore exact canonical event log with original serverTs across restarts (keeps delayed spectating seamless!)
    if (cp?.canonicalEvents && cp.canonicalEvents.length > 0) {
      this.canonicalEvents.push(...cp.canonicalEvents);
      this.canonicalSeq = cp.canonicalEvents[cp.canonicalEvents.length - 1]?.seq ?? cp.canonicalEvents.length;
      this.lastLoggedRoundIndex = this.engine.roundIndex;
      this.lastLoggedRoundEventCount = this.engine.roundEvents.length;
      this.syncCanonicalEventsFromEngine();
    } else {
      // Fresh match or legacy checkpoint without canonicalEvents
      this.pushCanonicalEvent(
        {
          roundIndex: 0,
          kind: 'match_init',
          matchLength: this.matchLength,
          players: enginePlayers,
        },
        this.startedAt,
      );
      if (this.engine.completedRounds.length > 0) {
        const now = Date.now();
        const totalRoundsSoFar = this.engine.completedRounds.length + 1;
        const elapsed = Math.max(0, now - this.startedAt);
        for (let rIdx = 0; rIdx < this.engine.completedRounds.length; rIdx++) {
          const rec = this.engine.completedRounds[rIdx];
          const rStartTs = this.startedAt + Math.floor((elapsed * rIdx) / totalRoundsSoFar);
          const rEndTs = this.startedAt + Math.floor((elapsed * (rIdx + 1)) / totalRoundsSoFar);
          if (rec.initialWall && rec.initialWall.length > 0) {
            this.pushCanonicalEvent(
              {
                roundIndex: rec.roundIndex,
                kind: 'round_start',
                roundWind: rec.roundWind,
                roundNumber: rec.roundNumber,
                seatToPlayer: [...rec.seatToPlayer] as [number, number, number, number],
                initialWall: [...rec.initialWall],
              },
              rStartTs,
            );
            const evCount = Math.max(1, rec.events.length);
            for (let k = 0; k < rec.events.length; k++) {
              const stepTs = rStartTs + Math.floor(((rEndTs - rStartTs) * k) / evCount);
              this.pushCanonicalEvent(
                {
                  roundIndex: rec.roundIndex,
                  kind: 'step',
                  stepEvent: { ...rec.events[k] },
                },
                stepTs,
              );
            }
            this.pushCanonicalEvent(
              {
                roundIndex: rec.roundIndex,
                kind: 'round_end',
                settlement: { ...rec.settlement },
              },
              rEndTs,
            );
          }
        }
      }
      this.syncCanonicalEventsFromEngine();
    }
  }

  /** Must be called right after room registration so initial snapshots & timers start cleanly */
  start(): void {
    this.enqueue(async () => {
      if (this.disposed) return;
      this.persistCheckpoint();
      this.broadcastSnapshots();
      this.schedulePendingDecisions();
    });
  }

  /**
   * Resume a match restored from SQLite checkpoint after a server restart.
   * Gives all human players a generous reconnect grace window (default 20s) so their
   * clients reconnect seamlessly without triggering premature ⚡ 번개맨 auto-discards.
   */
  startRestored(reconnectGraceMs = 20_000): void {
    this.enqueue(async () => {
      if (this.disposed) return;
      for (const p of this.players) {
        if (!p.isHuman) continue;
        this.connStates[p.playerIdx] = 'reconnecting';
        const graceTimer = setTimeout(() => {
          void this.enqueue(() => {
            if (this.disposed || this.finished) return;
            if (this.connStates[p.playerIdx] !== 'reconnecting') return;
            this.enterDisconnectedState(p.playerIdx);
          });
        }, reconnectGraceMs);
        this.reconnectGraceTimers.set(p.playerIdx, graceTimer);
      }
      if (this.engine.phase === 'round_end') {
        this.scheduleRoundEndAutoAdvance(false);
      } else {
        this.schedulePendingDecisions();
      }
    });
  }

  /** Immediately flush full room state to SQLite checkpoint (used on graceful server shutdown) */
  saveCheckpointNow(): void {
    this.persistCheckpoint();
  }

  /** Serialized task runner for all room state mutations */
  enqueue(task: () => void | Promise<void>): Promise<void> {
    const next = this.serialQueue.then(async () => {
      if (this.disposed) return;
      await task();
    });
    // Keep queue alive even if an individual task throws
    this.serialQueue = next.catch(() => {});
    return next;
  }

  getPlayerIdxByUserId(userId: string): number {
    return this.players.findIndex((p) => p.isHuman && p.userId === userId);
  }

  getSeatByUserId(userId: string): number {
    const pIdx = this.getPlayerIdxByUserId(userId);
    if (pIdx < 0) return -1;
    return this.engine.playerToSeat[pIdx];
  }

  getConnectionStateByPlayerIdx(playerIdx: number): SeatConnectionState {
    return this.connStates[playerIdx] ?? 'online';
  }

  getBankRemainingMsByPlayerIdx(playerIdx: number): number {
    return this.bankRemainingMs[playerIdx] ?? 0;
  }

  getActionSeq(): number {
    return this.currentActionSeq;
  }

  getTelemetry(): readonly [
    PlayerMatchTelemetry,
    PlayerMatchTelemetry,
    PlayerMatchTelemetry,
    PlayerMatchTelemetry,
  ] {
    return this.telemetry;
  }

  isFinished(): boolean {
    return this.finished;
  }

  /** Handle human WS connect / reconnect or disconnect */
  handlePlayerConnectionChange(userId: string, connected: boolean): Promise<void> {
    return this.enqueue(async () => {
      if (this.disposed || this.finished) return;
      const pIdx = this.getPlayerIdxByUserId(userId);
      if (pIdx < 0) return;

      if (connected) {
        const grace = this.reconnectGraceTimers.get(pIdx);
        if (grace) {
          clearTimeout(grace);
          this.reconnectGraceTimers.delete(pIdx);
        }
        const prev = this.connStates[pIdx];
        this.connStates[pIdx] = 'online';
        this.consecutiveTimeouts[pIdx] = 0;

        const absSeat = this.engine.playerToSeat[pIdx];
        if (prev !== 'online') {
          this.broadcastConnState(absSeat, 'online');
          // Reschedule pending timer for this seat with full online allowance if still pending
          if (this.engine.pendingActions.has(absSeat) && !this.engine.claimResponses.has(absSeat)) {
            this.scheduleSingleSeatDecision(absSeat);
            this.broadcastTimerSync();
          }
        }
        // Always push fresh masked reload snapshot to the reconnecting user
        this.sendSnapshotToUser(userId, absSeat, true);
        return;
      }

      // Disconnected: enter RECONNECTING grace window first
      if (this.connStates[pIdx] === 'disconnected' || this.connStates[pIdx] === 'reconnecting') {
        return;
      }
      this.connStates[pIdx] = 'reconnecting';
      const absSeat = this.engine.playerToSeat[pIdx];
      this.broadcastConnState(absSeat, 'reconnecting');

      const existingGrace = this.reconnectGraceTimers.get(pIdx);
      if (existingGrace) clearTimeout(existingGrace);

      const timer = setTimeout(() => {
        void this.enqueue(() => {
          this.reconnectGraceTimers.delete(pIdx);
          if (this.disposed || this.finished) return;
          if (this.connStates[pIdx] !== 'reconnecting') return;
          this.enterDisconnectedState(pIdx);
        });
      }, this.timing.reconnectGraceMs);
      this.reconnectGraceTimers.set(pIdx, timer);
    });
  }

  private enterDisconnectedState(pIdx: number): void {
    this.connStates[pIdx] = 'disconnected';
    const absSeat = this.engine.playerToSeat[pIdx];
    this.broadcastConnState(absSeat, 'disconnected');

    // Immediately switch any pending turn/claim for this seat to fast ⚡ 번개맨 autoplay!
    if (this.engine.phase === 'round_end') {
      this.markSeatRoundReady(absSeat);
    } else if (this.engine.pendingActions.has(absSeat) && !this.engine.claimResponses.has(absSeat)) {
      this.scheduleSingleSeatDecision(absSeat);
      this.broadcastTimerSync();
    }

    // Re-evaluate any active Friend Room end vote so disconnected (⚡ 번개맨) players never block consensus!
    if (this.endVote) {
      this.reconcileEndVoteState();
    }
  }

  /** Handle human explicitly cancelling AFK_AUTO mode */
  handleCancelAfk(userId: string): Promise<void> {
    return this.enqueue(() => {
      if (this.disposed || this.finished) return;
      const pIdx = this.getPlayerIdxByUserId(userId);
      if (pIdx < 0) return;
      if (this.connStates[pIdx] === 'afk') {
        this.connStates[pIdx] = 'online';
        this.consecutiveTimeouts[pIdx] = 0;
        const absSeat = this.engine.playerToSeat[pIdx];
        this.broadcastConnState(absSeat, 'online');
        if (this.engine.pendingActions.has(absSeat) && !this.engine.claimResponses.has(absSeat)) {
          this.scheduleSingleSeatDecision(absSeat);
          this.broadcastTimerSync();
        }
      }
    });
  }

  /** Handle human stamp emote (preset safe emotes only, throttled to prevent accidental double-sends) */
  handleSendStamp(userId: string, stampId: string): Promise<void> {
    return this.enqueue(() => {
      if (this.disposed || this.finished) return;
      const absSeat = this.getSeatByUserId(userId);
      if (absSeat < 0) return;
      const now = Date.now();
      const prevTs = this.lastStampByUser.get(userId) ?? 0;
      if (now - prevTs < 600) return;
      this.lastStampByUser.set(userId, now);
      const safeId = String(stampId || '').slice(0, 24);
      const stamp: OnlineTableStamp = {
        seat: absSeat,
        stampId: safeId,
        seq: ++this.stampSeq,
        ts: now,
      };
      this.recentStamp = stamp;
      for (const p of this.players) {
        if (p.isHuman && p.userId) {
          this.cb.sendToUser(p.userId, { type: 'match_stamp', matchId: this.matchId, stamp });
        }
      }
    });
  }

  /**
   * Handle human action submission with strict idempotency (`roundIndex` + `actionSeq`).
   * Returns true if applied, false if stale/duplicate/illegal.
   */
  handlePlayerAction(
    userId: string,
    roundIndex: number,
    actionSeq: number,
    action: McrLegalAction,
  ): Promise<boolean> {
    let accepted = false;
    return this.enqueue(() => {
      if (this.disposed || this.finished) return;
      const pIdx = this.getPlayerIdxByUserId(userId);
      if (pIdx < 0) return;
      const absSeat = this.engine.playerToSeat[pIdx];

      // Strict idempotency & phase guard
      if (roundIndex !== this.engine.roundIndex || actionSeq !== this.currentActionSeq) {
        // Stale or duplicate click — silently re-sync this player so client never drifts
        this.sendSnapshotToUser(userId, absSeat, false);
        return;
      }

      if (this.engine.phase === 'round_end' || this.engine.phase === 'match_end') return;
      if (!this.engine.pendingActions.has(absSeat)) return;
      if (this.engine.phase !== 'turn' && this.engine.claimResponses.has(absSeat)) return;

      // Manual action cancels AFK immediately
      if (this.connStates[pIdx] === 'afk') {
        this.connStates[pIdx] = 'online';
        this.broadcastConnState(absSeat, 'online');
      }
      this.consecutiveTimeouts[pIdx] = 0;

      // Deduct bank time if elapsed > baseMs
      const now = Date.now();
      const elapsedMs = Math.max(0, now - this.turnStartedAt);
      this.telemetry[pIdx].thinkMsSum += elapsedMs;
      this.telemetry[pIdx].thinkCount += 1;
      if (this.timing.timeBaseSec > 0 || this.timing.timeBankSec > 0) {
        const baseMs = this.timing.timeBaseSec * 1000;
        if (elapsedMs > baseMs) {
          this.bankRemainingMs[pIdx] = Math.max(0, this.bankRemainingMs[pIdx] - (elapsedMs - baseMs));
        }
      }

      accepted = this.applyActionInternal(absSeat, action, 'human');
    }).then(() => accepted);
  }

  /** Handle player clicking "Next Round" during round_end */
  handlePlayerNextRound(userId: string, roundIndex: number): Promise<void> {
    return this.enqueue(() => {
      if (this.disposed || this.finished) return;
      if (this.engine.phase !== 'round_end' || this.engine.roundIndex !== roundIndex) return;
      const absSeat = this.getSeatByUserId(userId);
      if (absSeat < 0) return;
      this.markSeatRoundReady(absSeat);
    });
  }

  private markSeatRoundReady(absSeat: number): void {
    if (this.engine.phase !== 'round_end') return;
    this.roundReadySeats.add(absSeat);

    // Check if all online non-AI seats are ready
    let allReady = true;
    for (let s = 0; s < 4; s++) {
      const pIdx = this.engine.seatToPlayer[s];
      const p = this.players[pIdx];
      if (!p.isHuman) continue;
      if (this.connStates[pIdx] === 'disconnected' || this.connStates[pIdx] === 'afk') continue;
      if (!this.roundReadySeats.has(s)) {
        allReady = false;
        break;
      }
    }

    if (allReady) {
      this.advanceToNextRound();
    } else {
      this.broadcastSnapshots();
    }
  }

  private advanceToNextRound(): void {
    if (this.roundEndTimer) {
      clearTimeout(this.roundEndTimer);
      this.roundEndTimer = null;
    }
    this.roundEndAutoNextAt = null;
    this.roundReadySeats.clear();
    if (this.engine.phase !== 'round_end') return;

    const ok = this.engine.nextRound();
    if (!ok) {
      this.finalizeMatch();
      return;
    }

    // Refill per-round bank (e.g. 20s for 5+20, 60s for 0+60) for all 4 players & reset round clock!
    const bankRefill = this.timing.timeBankSec * 1000;
    this.bankRemainingMs = [bankRefill, bankRefill, bankRefill, bankRefill];
    this.seatDeadlines.clear();
    this.turnStartedAt = Date.now();
    this.currentActionSeq++;
    this.syncCanonicalEventsFromEngine();
    this.persistCheckpoint();
    this.broadcastSnapshots();
    this.schedulePendingDecisions();
  }

  private applyActionInternal(
    absSeat: number,
    action: McrLegalAction,
    source: 'human' | 'ai' | 'timeout' | 'disconnect_auto' | 'afk_auto' | 'auto_flower',
  ): boolean {
    const prevPhase = this.engine.phase;
    const prevRound = this.engine.roundIndex;
    const pIdx = this.engine.seatToPlayer[absSeat];

    if (source !== 'auto_flower' && this.players[pIdx].isHuman) {
      this.telemetry[pIdx].totalTurns += 1;
      if (source === 'disconnect_auto') {
        this.telemetry[pIdx].disconnectTurns += 1;
      }
      if (source === 'timeout') {
        this.telemetry[pIdx].timeoutCount += 1;
      }
    }

    // Clear this seat's decision timer
    const seatTimer = this.decisionTimers.get(absSeat);
    if (seatTimer) {
      clearTimeout(seatTimer);
      this.decisionTimers.delete(absSeat);
    }

    const ok = this.engine.submitAction(absSeat, action);
    if (!ok) return false;

    const phaseChanged = this.engine.phase !== prevPhase || this.engine.roundIndex !== prevRound;
    const resolvedTurnOrClaim =
      prevPhase === 'turn' ||
      phaseChanged ||
      this.engine.pendingActions.size === 0 ||
      this.engine.claimResponses.size === 0;

    if (resolvedTurnOrClaim) {
      this.clearAllDecisionTimers();
      this.currentActionSeq++;
    }

    this.syncCanonicalEventsFromEngine();

    if (this.engine.phase === 'match_end') {
      this.finalizeMatch();
      return true;
    }

    if (this.engine.phase === 'round_end') {
      this.scheduleRoundEndAutoAdvance(true);
      this.persistCheckpoint();
      this.broadcastSnapshots();
      return true;
    }

    if (resolvedTurnOrClaim) {
      this.persistCheckpoint();
      this.broadcastSnapshots();
      this.schedulePendingDecisions();
    } else {
      // Partial claim response received; persist immediately so a restart never drops this seat's claim
      this.persistCheckpoint();
      this.sendSnapshotToSeatIfHuman(absSeat);
    }
    return true;
  }

  private clearAllDecisionTimers(): void {
    for (const t of this.decisionTimers.values()) clearTimeout(t);
    this.decisionTimers.clear();
    this.seatDeadlines.clear();
  }

  private scheduleRoundEndAutoAdvance(clearReady = true): void {
    if (this.roundEndTimer) clearTimeout(this.roundEndTimer);
    if (clearReady) this.roundReadySeats.clear();

    // If zero online humans remain (e.g., all disconnected or testing), advance quickly.
    // On Hu rounds with live timing, leave just enough time for the 3D win slam + yaku callouts,
    // then auto-advance promptly even if nobody clicks "Next Round".
    const hasOnlineHuman = this.players.some(
      (p) => p.isHuman && this.connStates[p.playerIdx] !== 'disconnected' && this.connStates[p.playerIdx] !== 'afk',
    );
    const settle = this.engine.settlement;
    const yakuItems =
      settle?.kind === 'hu'
        ? (settle.scoreResult?.yakus.length ?? 0) + ((settle.flowerCount ?? 0) > 0 ? 1 : 0)
        : 0;
    const huAutoBudgetMs = yakuItems > 0 ? Math.min(16_000, 7_500 + yakuItems * 1_100) : 0;
    const effectiveAutoMs =
      this.timing.roundEndAutoNextMs >= 5_000
        ? Math.max(this.timing.roundEndAutoNextMs, huAutoBudgetMs)
        : this.timing.roundEndAutoNextMs;
    const delayMs = hasOnlineHuman ? effectiveAutoMs : 800;
    this.roundEndAutoNextAt = Date.now() + delayMs;

    this.roundEndTimer = setTimeout(() => {
      void this.enqueue(() => {
        this.roundEndTimer = null;
        this.roundEndAutoNextAt = null;
        if (this.disposed || this.finished || this.engine.phase !== 'round_end') return;
        this.advanceToNextRound();
      });
    }, delayMs);
  }

  private schedulePendingDecisions(): void {
    this.clearAllDecisionTimers();
    if (this.disposed || this.finished) return;
    if (this.engine.phase === 'round_end' || this.engine.phase === 'match_end') return;

    this.turnStartedAt = Date.now();

    for (const [absSeat, acts] of this.engine.pendingActions.entries()) {
      if (acts.length === 0) continue;
      if (this.engine.phase !== 'turn' && this.engine.claimResponses.has(absSeat)) continue;
      this.scheduleSingleSeatDecision(absSeat);
    }

    this.broadcastTimerSync();
  }

  private scheduleSingleSeatDecision(absSeat: number): void {
    const existing = this.decisionTimers.get(absSeat);
    if (existing) clearTimeout(existing);

    const acts = this.engine.pendingActions.get(absSeat);
    if (!acts || acts.length === 0) return;

    const pIdx = this.engine.seatToPlayer[absSeat];
    const player = this.players[pIdx];
    const expectedSeq = this.currentActionSeq;
    const expectedRound = this.engine.roundIndex;

    // 1. Forced single flower replacement -> auto-replace rapidly for everyone (no stall!)
    if (acts.length === 1 && acts[0].type === 'flower') {
      const flowerAct = acts[0];
      const deadline = Date.now() + this.timing.autoFlowerMs;
      this.seatDeadlines.set(absSeat, deadline);
      const timer = setTimeout(() => {
        void this.enqueue(() => {
          if (this.disposed || this.finished) return;
          if (this.engine.roundIndex !== expectedRound || this.currentActionSeq !== expectedSeq) return;
          this.applyActionInternal(absSeat, flowerAct, 'auto_flower');
        });
      }, this.timing.autoFlowerMs);
      this.decisionTimers.set(absSeat, timer);
      return;
    }

    // 2. AI seat -> Delegated Encrypted Local Neural Compute (for Ranked & High-Tier Neural seats) or server fallback
    if (!player.isHuman) {
      const delay = this.timing.aiActionDelayMs;
      this.seatDeadlines.set(absSeat, Date.now() + delay);
      const timer = setTimeout(() => {
        void this.enqueue(async () => {
          if (this.disposed || this.finished) return;
          if (this.engine.roundIndex !== expectedRound || this.currentActionSeq !== expectedSeq) return;
          const legalNow = this.engine.pendingActions.get(absSeat);
          if (!legalNow || legalNow.length === 0) return;

          const modelId = player.aiModelId ?? 'kdens-s0';
          const needsNeural = this.mode === 'ranked' || !modelId.startsWith('builtin-');
          let chosen: McrLegalAction | null = null;

          if (needsNeural && legalNow.length > 1 && this.cb.requestDelegatedNeuralMove) {
            const candidateUserIds = this.players
              .filter((p) => p.isHuman && p.userId && this.connStates[p.playerIdx] === 'online')
              .map((p) => p.userId!);
            try {
              const ctx = buildServerAiContext(this.engine, absSeat);
              chosen = await this.cb.requestDelegatedNeuralMove({
                matchId: this.matchId,
                aiSeat: absSeat,
                preferredModelId: modelId.startsWith('builtin-') ? 'kdens-s0' : modelId,
                ctx,
                candidateUserIds,
              });
            } catch {
              chosen = null;
            }
          }

          if (this.disposed || this.finished) return;
          if (this.engine.roundIndex !== expectedRound || this.currentActionSeq !== expectedSeq) return;

          if (!chosen) {
            try {
              chosen = await this.aiProvider.chooseAction(modelId, this.engine, absSeat);
            } catch {
              chosen = this.pickFallbackAutoAction(absSeat, legalNow, true);
            }
          }
          // Server-side legality check: if delegated move was somehow invalid, safely fallback
          const accepted = this.applyActionInternal(absSeat, chosen, 'ai');
          if (!accepted && !this.disposed && !this.finished) {
            const safeFallback = this.pickFallbackAutoAction(absSeat, legalNow, true);
            this.applyActionInternal(absSeat, safeFallback, 'ai');
          }
        });
      }, delay);
      this.decisionTimers.set(absSeat, timer);
      return;
    }

    // 3. ⚡ 번개맨 (DISCONNECTED) or AFK_AUTO -> fast auto-Hu & fast tsumogiri/skip!
    const conn = this.connStates[pIdx];
    if (conn === 'disconnected' || conn === 'afk') {
      const hasHu = acts.some((a) => a.type === 'hu');
      const isTurn = this.engine.phase === 'turn';
      const delayMs = hasHu
        ? isTurn
          ? this.timing.disconnectTurnHuMs
          : this.timing.disconnectClaimHuMs
        : isTurn
          ? conn === 'disconnected'
            ? this.timing.disconnectTsumogiriMs
            : this.timing.afkTsumogiriMs
          : this.timing.disconnectSkipMs;

      this.seatDeadlines.set(absSeat, Date.now() + delayMs);
      const timer = setTimeout(() => {
        void this.enqueue(() => {
          if (this.disposed || this.finished) return;
          if (this.engine.roundIndex !== expectedRound || this.currentActionSeq !== expectedSeq) return;
          const legalNow = this.engine.pendingActions.get(absSeat);
          if (!legalNow || legalNow.length === 0) return;
          // Auto-Hu enabled for disconnected (번개맨) & AFK!
          const chosen = this.pickFallbackAutoAction(absSeat, legalNow, true);
          this.applyActionInternal(absSeat, chosen, conn === 'disconnected' ? 'disconnect_auto' : 'afk_auto');
        });
      }, delayMs);
      this.decisionTimers.set(absSeat, timer);
      return;
    }

    // 4. ONLINE (or RECONNECTING during 8s grace): authoritative timer (`5+20`, `0+60`, etc.)
    if (this.timing.timeBaseSec <= 0 && this.timing.timeBankSec <= 0) {
      // Truly unlimited timer (custom friend room `0:0`)
      this.seatDeadlines.set(absSeat, 0);
      return;
    }
    const baseMs = this.timing.timeBaseSec * 1000;
    const totalAllowMs = baseMs + this.bankRemainingMs[pIdx];
    const deadline = this.turnStartedAt + totalAllowMs;
    const waitMs = Math.max(20, deadline - Date.now());
    this.seatDeadlines.set(absSeat, deadline);

    const timer = setTimeout(() => {
      void this.enqueue(() => {
        if (this.disposed || this.finished) return;
        if (this.engine.roundIndex !== expectedRound || this.currentActionSeq !== expectedSeq) return;
        const legalNow = this.engine.pendingActions.get(absSeat);
        if (!legalNow || legalNow.length === 0) return;

        // Bank fully drained on timeout
        this.bankRemainingMs[pIdx] = 0;
        this.consecutiveTimeouts[pIdx] += 1;

        if (this.connStates[pIdx] === 'online' && this.consecutiveTimeouts[pIdx] >= 2) {
          this.connStates[pIdx] = 'afk';
          this.broadcastConnState(absSeat, 'afk');
        }

        // Standard timeout: tsumogiri / skip (does NOT auto-hu unless player is disconnected/AFK)
        const chosen = this.pickFallbackAutoAction(absSeat, legalNow, false);
        this.applyActionInternal(absSeat, chosen, 'timeout');
      });
    }, waitMs);
    this.decisionTimers.set(absSeat, timer);
  }

  /**
   * Pick deterministic automatic action:
   * - If `allowAutoHu` is true (⚡ 번개맨 / AFK) and `hu` is legal -> ALWAYS Hu!
   * - In `turn` phase: tsumogiri (`drawnTile`) if available, else rightmost tile in hand.
   * - In `claim` / `robbing_kong` phase: `skip`.
   */
  private pickFallbackAutoAction(
    absSeat: number,
    legalActions: readonly McrLegalAction[],
    allowAutoHu: boolean,
  ): McrLegalAction {
    if (allowAutoHu) {
      const hu = legalActions.find((a) => a.type === 'hu');
      if (hu) return hu;
    }
    const flower = legalActions.find((a) => a.type === 'flower');
    if (flower) return flower;

    if (this.engine.phase === 'turn') {
      const st = this.engine.seats[absSeat];
      if (st.drawnTile !== null) {
        const tsumogiri = legalActions.find((a) => a.type === 'discard' && a.tile === st.drawnTile);
        if (tsumogiri) return tsumogiri;
      }
      // After Chi/Pon (drawnTile === null): discard rightmost concealed tile
      const rightmost = st.hand[st.hand.length - 1];
      const rightDiscard = legalActions.find((a) => a.type === 'discard' && a.tile === rightmost);
      if (rightDiscard) return rightDiscard;
      const anyDiscard = legalActions.find((a) => a.type === 'discard');
      if (anyDiscard) return anyDiscard;
    }

    const skip = legalActions.find((a) => a.type === 'skip');
    if (skip) return skip;
    return legalActions[0];
  }

  private finalizeMatch(): void {
    if (this.finished) return;
    this.finished = true;
    this.clearAllDecisionTimers();
    if (this.roundEndTimer) {
      clearTimeout(this.roundEndTimer);
      this.roundEndTimer = null;
    }
    this.roundEndAutoNextAt = null;
    for (const t of this.reconnectGraceTimers.values()) clearTimeout(t);
    this.reconnectGraceTimers.clear();

    const finishedAt = Date.now();
    const finalScores: [number, number, number, number] = [
      this.engine.scores[0],
      this.engine.scores[1],
      this.engine.scores[2],
      this.engine.scores[3],
    ];
    const placements = computePlacements(finalScores);

    // Evaluate abandonment per player
    for (let i = 0; i < 4; i++) {
      const p = this.players[i];
      if (!p.isHuman) continue;
      const tel = this.telemetry[i];
      const ratio = tel.totalTurns > 0 ? tel.disconnectTurns / tel.totalTurns : 0;
      const chronicDisconnect = tel.totalTurns >= 6 && ratio >= 0.4;
      const endedDisconnected = this.connStates[i] === 'disconnected' && tel.disconnectTurns >= 4;
      tel.abandoned = chronicDisconnect || endedDisconnected;
    }

    // Compute rating changes for ranked matches
    let ratingChanges: OnlineSeatRatingChange[];
    if (this.mode === 'ranked') {
      const participants = this.players.map(
        (p, idx): RatingParticipantInput => ({
          playerIdx: idx,
          userId: p.userId,
          name: p.name,
          isAi: !p.isHuman,
          aiModelId: p.aiModelId,
          rating: p.rating,
          tierCode: p.tierCode,
          rankedGames: p.rankedGames,
          finalScore: finalScores[idx],
          abandoned: this.telemetry[idx].abandoned,
        }),
      ) as [
        RatingParticipantInput,
        RatingParticipantInput,
        RatingParticipantInput,
        RatingParticipantInput,
      ];
      ratingChanges = computeRankedRatingChanges({
        matchLength: this.matchLength,
        participants,
      });
    } else {
      const tablePoints = computeMcrTablePoints(finalScores);
      ratingChanges = this.players.map((p, idx) => ({
        playerIdx: idx,
        userId: p.userId,
        name: p.name,
        isAi: !p.isHuman,
        tablePoints: tablePoints[idx],
        before: p.rating ?? INITIAL_RATING,
        after: p.rating ?? INITIAL_RATING,
        delta: 0,
        tierBefore: p.tierCode ?? INITIAL_TIER_CODE,
        tierAfter: p.tierCode ?? INITIAL_TIER_CODE,
        promoted: false,
        demoted: false,
        abandoned: this.telemetry[idx].abandoned,
      }));
    }

    this.pushCanonicalEvent({
      roundIndex: this.engine.roundIndex,
      kind: 'match_end',
      finalScores,
      ratingChanges,
    });

    this.finalSettlementPayload = {
      matchId: this.matchId,
      mode: this.mode,
      tournamentId: this.tournamentId,
      matchLength: this.matchLength,
      startedAt: this.startedAt,
      finishedAt,
      players: this.players.map((p) => ({ ...p })),
      finalScores,
      placements,
      ratingChanges,
      telemetryByPlayerIdx: [
        { ...this.telemetry[0] },
        { ...this.telemetry[1] },
        { ...this.telemetry[2] },
        { ...this.telemetry[3] },
      ],
      rounds: this.engine.completedRounds.map((r) => ({ ...r })),
      botzoneJsonl: this.engine.exportBotzoneJsonl(),
    };

    // Broadcast final revealed snapshots + match_ended summary
    this.broadcastSnapshots();
    for (const p of this.players) {
      if (p.isHuman && p.userId) {
        this.cb.sendToUser(p.userId, {
          type: 'match_ended',
          matchId: this.matchId,
          ratingChanges,
          paipuMatchId: this.matchId,
        });
      }
    }

    this.cb.onMatchFinished?.(this.finalSettlementPayload);
  }

  private pushCanonicalEvent(
    partial: Omit<CanonicalMatchEvent, 'seq' | 'serverTs'>,
    overrideServerTs?: number,
  ): void {
    const ev: CanonicalMatchEvent = {
      seq: ++this.canonicalSeq,
      serverTs: overrideServerTs ?? Date.now(),
      ...partial,
    };
    this.canonicalEvents.push(ev);
    this.cb.onCanonicalEvent?.(this.matchId, ev);
  }

  private syncCanonicalEventsFromEngine(): void {
    const e = this.engine;
    if (e.roundIndex !== this.lastLoggedRoundIndex) {
      this.lastLoggedRoundIndex = e.roundIndex;
      this.lastLoggedRoundEventCount = 0;
      const serialized = e.serializeState();
      this.pushCanonicalEvent({
        roundIndex: e.roundIndex,
        kind: 'round_start',
        roundWind: e.roundWind,
        roundNumber: e.roundNumber,
        seatToPlayer: [...e.seatToPlayer] as [number, number, number, number],
        initialWall: [...serialized.wall],
      });
    }

    while (this.lastLoggedRoundEventCount < e.roundEvents.length) {
      const step = e.roundEvents[this.lastLoggedRoundEventCount++];
      this.pushCanonicalEvent({
        roundIndex: e.roundIndex,
        kind: 'step',
        stepEvent: { ...step },
      });
    }

    if ((e.phase === 'round_end' || e.phase === 'match_end') && e.settlement) {
      const alreadyLogged = this.canonicalEvents.some(
        (ev) => ev.kind === 'round_end' && ev.roundIndex === e.roundIndex,
      );
      if (!alreadyLogged) {
        this.pushCanonicalEvent({
          roundIndex: e.roundIndex,
          kind: 'round_end',
          settlement: { ...e.settlement },
        });
      }
    }
  }

  private persistCheckpoint(): void {
    if (!this.cb.onCheckpoint || this.finished) return;
    try {
      const payload: SerializedOnlineRoomCheckpoint = {
        v: 2,
        engine: this.engine.serializeState(),
        currentActionSeq: this.currentActionSeq,
        version: this.version,
        bankRemainingMs: [...this.bankRemainingMs] as [number, number, number, number],
        allowAiAssist: this.allowAiAssist,
        startedAt: this.startedAt,
        roundReadySeats: Array.from(this.roundReadySeats),
        canonicalEvents: this.canonicalEvents,
      };
      this.cb.onCheckpoint(this.matchId, JSON.stringify(payload));
    } catch (err) {
      console.warn(`[OnlineMatchRoom] persistCheckpoint failed for ${this.matchId}:`, err);
    }
  }

  /**
   * Build a ZERO-LEAK seat-masked snapshot for `viewerSeat`.
   * Opponent concealed hands, drawn tiles, and unrevealed ankans are strictly stripped!
   */
  buildWireSnapshotForSeat(viewerSeat: number): WireMcrTableSnapshot {
    const e = this.engine;
    const viewerPlayerIdx = e.seatToPlayer[viewerSeat];
    const revealed = e.phase === 'round_end' || e.phase === 'match_end';

    const seats = e.seats.map((st) => {
      const pMeta = this.players[st.playerIdx];
      const showHand = st.seat === viewerSeat || revealed;
      const melds = st.melds.map((m) => {
        if (m.type === 'ankan' && !showHand) {
          return { ...m, tiles: [-1, -1, -1, -1], firstTile: -1, calledTile: -1 };
        }
        return { ...m, tiles: [...m.tiles] };
      });
      return {
        seat: st.seat,
        playerIdx: st.playerIdx,
        name: pMeta.name,
        isHuman: pMeta.isHuman,
        aiModelId: pMeta.aiModelId,
        voiceId: pMeta.voiceId,
        avatarIconId: pMeta.avatarIconId,
        score: e.scores[st.playerIdx],
        hand: showHand ? [...st.hand] : null,
        concealedCount: st.hand.length,
        drawnTile: showHand ? st.drawnTile : null,
        hasDrawn: st.drawnTile !== null,
        melds,
        flowers: [...st.flowers],
        river: st.river.map((r) => ({ ...r })),
        userId: pMeta.userId,
        friendCode: pMeta.friendCode,
        tierCode: pMeta.tierCode,
        rating: pMeta.rating,
        connectionState: pMeta.isHuman ? this.connStates[st.playerIdx] : 'online',
        bankRemainingMs: this.bankRemainingMs[st.playerIdx],
      } satisfies SeatSnapshot;
    }) as [SeatSnapshot, SeatSnapshot, SeatSnapshot, SeatSnapshot];

    // If this seat already submitted a claim response, hide pending legal actions
    const alreadyResponded = e.phase !== 'turn' && e.claimResponses.has(viewerSeat);
    const viewerLegalActions = alreadyResponded
      ? []
      : (e.pendingActions.get(viewerSeat) ?? []).map((a) => ({ ...a }));

    // Compute fair-play Tenpai Assist strictly from viewer's own hand + public visibleCounts
    let discardTenpaiEntries: Array<[number, DiscardTenpaiOption]> = [];
    let currentTenpaiWaits: WaitTileScoreInfo[] = [];
    const vst = e.seats[viewerSeat];
    const hasFlowerInHand = vst.hand.some((t) => isFlowerTile(t));
    if (!revealed && !hasFlowerInHand) {
      const scoreBlocks = vst.melds.map((m) => ({
        type: m.type === 'chi' ? 0 : m.type === 'pon' ? 1 : 2,
        tile: m.firstTile,
        isOpened: m.type !== 'ankan',
      }));
      if (e.phase === 'turn' && e.currentSeat === viewerSeat) {
        const dMap = evaluateDiscardTenpaiOptions(
          vst.hand,
          scoreBlocks,
          e.visibleCounts,
          TileId.E + viewerSeat,
          TileId.E + e.roundWind,
        );
        discardTenpaiEntries = Array.from(dMap.entries());
      } else if (vst.hand.length % 3 === 1) {
        const sh = buildScoreHand(vst.hand, vst.melds);
        currentTenpaiWaits = evaluateTenpaiWaits(
          sh,
          e.visibleCounts,
          TileId.E + viewerSeat,
          TileId.E + e.roundWind,
        );
      }
    }

    return {
      sessionKind: 'remote_ws',
      matchId: this.matchId,
      onlineMode: this.mode,
      allowAiAssist: this.allowAiAssist,
      actionSeq: this.currentActionSeq,
      matchLength: e.matchLength,
      totalRounds: e.totalRounds,
      roundIndex: e.roundIndex,
      roundWind: e.roundWind,
      roundNumber: e.roundNumber,
      phase: e.phase,
      viewerSeat,
      viewerPlayerIdx,
      currentSeat: e.currentSeat,
      wallRemaining: e.wallRemaining,
      lastDiscarder: e.lastDiscarder,
      lastDiscardedTile: e.lastDiscardedTile,
      lastActionLabel: e.lastActionLabel ? { ...e.lastActionLabel } : null,
      seats,
      viewerLegalActions,
      discardTenpaiEntries,
      currentTenpaiWaits,
      initFlowerSteps: [...e.initFlowerSteps],
      recentFlowerStep: e.recentFlowerStep ? { ...e.recentFlowerStep } : null,
      settlement: e.settlement,
      completedRounds: [...e.completedRounds],
      aiThinkingSeat: null,
      coachHints: null, // Strictly disabled in online matches
      coachEval: null,  // Strictly disabled in online matches
      version: this.version,
      isSpectator: false,
      spectateDelaySec: this.spectateDelaySec,
      spectatorCount: this.cb.getSpectatorCount?.(this.matchId) ?? 0,
      turnTimer: this.buildTurnTimerSnapshot(viewerSeat),
      roundReadySeats: Array.from(this.roundReadySeats),
      roundEndAutoNextAt: e.phase === 'round_end' ? this.roundEndAutoNextAt : null,
      recentStamp: this.recentStamp ? { ...this.recentStamp } : null,
      onlineEndVote: this.endVote
        ? {
            proposerUserId: this.endVote.proposerUserId,
            proposerName: this.endVote.proposerName,
            acceptedUserIds: this.getActiveEndVoters()
              .map((p) => p.userId!)
              .filter((uid) => this.endVote!.acceptedUserIds.has(uid)),
            requiredHumans: Math.max(1, this.getActiveEndVoters().length),
            expiresAt: this.endVote.expiresAt,
          }
        : null,
      onlineSettlement: this.finalSettlementPayload
        ? {
            ratingChanges: this.finalSettlementPayload.ratingChanges,
            paipuMatchId: this.matchId,
          }
        : null,
      wsConnectionState: 'connected',
    };
  }

  private buildTurnTimerSnapshot(forSeat?: number): OnlineTurnTimerSnapshot | null {
    const e = this.engine;
    if (e.phase === 'round_end' || e.phase === 'match_end') return null;

    const activeSeats: number[] = [];
    for (const [seat, acts] of e.pendingActions.entries()) {
      if (acts.length === 0) continue;
      if (e.phase !== 'turn' && e.claimResponses.has(seat)) continue;
      activeSeats.push(seat);
    }

    const bankBySeat: [number, number, number, number] = [0, 0, 0, 0];
    for (let s = 0; s < 4; s++) {
      bankBySeat[s] = this.bankRemainingMs[e.seatToPlayer[s]];
    }

    const targetSeat =
      forSeat !== undefined && activeSeats.includes(forSeat)
        ? forSeat
        : (activeSeats[0] ?? e.currentSeat);

    return {
      activeSeats,
      baseTotalMs: this.timing.timeBaseSec * 1000,
      bankTotalMs: this.timing.timeBankSec * 1000,
      bankRemainingMs: bankBySeat,
      turnStartedAt: this.turnStartedAt,
      deadlineAt: this.seatDeadlines.get(targetSeat) ?? 0,
      serverNow: Date.now(),
    };
  }

  private sendSnapshotToUser(userId: string, absSeat: number, isReload: boolean): void {
    const snapshot = this.buildWireSnapshotForSeat(absSeat);
    this.cb.sendToUser(userId, {
      type: 'match_snapshot',
      matchId: this.matchId,
      snapshot,
      isReload,
    });
  }

  private sendSnapshotToSeatIfHuman(absSeat: number): void {
    const pIdx = this.engine.seatToPlayer[absSeat];
    const p = this.players[pIdx];
    if (p.isHuman && p.userId) {
      this.sendSnapshotToUser(p.userId, absSeat, false);
    }
  }

  private broadcastSnapshots(): void {
    this.version++;
    for (let s = 0; s < 4; s++) {
      this.sendSnapshotToSeatIfHuman(s);
    }
  }

  private broadcastTimerSync(): void {
    for (let s = 0; s < 4; s++) {
      const p = this.players[this.engine.seatToPlayer[s]];
      if (!p.isHuman || !p.userId) continue;
      const turnTimer = this.buildTurnTimerSnapshot(s);
      if (turnTimer) {
        this.cb.sendToUser(p.userId, {
          type: 'match_timer',
          matchId: this.matchId,
          turnTimer,
        });
      }
    }
  }

  private broadcastConnState(absSeat: number, state: SeatConnectionState): void {
    for (const p of this.players) {
      if (p.isHuman && p.userId) {
        this.cb.sendToUser(p.userId, {
          type: 'match_seat_conn',
          matchId: this.matchId,
          seat: absSeat,
          state,
        });
      }
    }
  }

  getSummaryForSpectatorList(): {
    matchId: string;
    mode: OnlineMatchMode;
    matchLength: MatchLength;
    roundIndex: number;
    totalRounds: number;
    avgRating: number;
    players: Array<{
      playerIdx: number;
      name: string;
      tierCode?: string;
      rating?: number;
      isAi: boolean;
      score: number;
    }>;
    startedAt: number;
    spectateDelaySec: number;
    availableAt: number;
    spectatorCount: number;
  } {
    const humanRatings = this.players.filter((p) => p.isHuman).map((p) => p.rating);
    const avgRating =
      humanRatings.length > 0
        ? Math.round(humanRatings.reduce((a, b) => a + b, 0) / humanRatings.length)
        : INITIAL_RATING;
    return {
      matchId: this.matchId,
      mode: this.mode,
      matchLength: this.matchLength,
      roundIndex: this.engine.roundIndex,
      totalRounds: this.engine.totalRounds,
      avgRating,
      players: this.players.map((p, idx) => ({
        playerIdx: idx,
        name: p.name,
        tierCode: p.tierCode,
        rating: p.rating,
        isAi: !p.isHuman,
        score: this.engine.scores[idx],
      })),
      startedAt: this.startedAt,
      spectateDelaySec: this.spectateDelaySec,
      availableAt: this.getSpectateAvailableAt(),
      spectatorCount: this.cb.getSpectatorCount?.(this.matchId) ?? 0,
    };
  }

  /** Earliest timestamp at which at least the first `round_start` canonical event can be released */
  getSpectateAvailableAt(): number {
    const delayMs = this.spectateDelaySec * 1000;
    const firstRoundStart = this.canonicalEvents.find((ev) => ev.kind === 'round_start');
    const baseTs = firstRoundStart?.serverTs ?? this.canonicalEvents[0]?.serverTs ?? this.startedAt;
    return Math.max(this.startedAt + delayMs, baseTs + delayMs);
  }

  /** Active (non-disconnected / non-⚡번개맨) human voters eligible for Friend Room end-vote consensus */
  private getActiveEndVoters(): OnlineRoomPlayerMeta[] {
    return this.players.filter(
      (p) => p.isHuman && p.userId && this.connStates[p.playerIdx] !== 'disconnected',
    );
  }

  private reconcileEndVoteState(): void {
    if (!this.endVote || this.finished || this.disposed) return;
    const realHumans = this.players.filter((p) => p.isHuman && p.userId);
    const activeVoters = this.getActiveEndVoters();
    const requiredHumans = Math.max(1, activeVoters.length);
    const acceptedActive = activeVoters
      .map((p) => p.userId!)
      .filter((uid) => this.endVote!.acceptedUserIds.has(uid));

    if (acceptedActive.length >= requiredHumans) {
      clearTimeout(this.endVote.timer);
      this.endVote = null;
      this.abortByVote('접속 중인 모든 플레이어의 동의로 우인전 대국이 종료되었어요.');
      return;
    }

    for (const h of realHumans) {
      this.cb.sendToUser(h.userId!, {
        type: 'match_end_vote_state',
        matchId: this.matchId,
        proposerUserId: this.endVote.proposerUserId,
        proposerName: this.endVote.proposerName,
        acceptedUserIds: acceptedActive,
        requiredHumans,
        expiresAt: this.endVote.expiresAt,
      });
    }
  }

  /** Friend Room (`우인전`) early-end vote among currently connected human players (excludes ⚡ 번개맨) */
  handleEndVote(userId: string, vote: 'propose' | 'accept' | 'decline'): Promise<void> {
    return this.enqueue(async () => {
      if (this.finished || this.disposed) return;
      if (this.mode !== 'friend') {
        this.cb.sendToUser(userId, {
          type: 'error',
          code: 'VOTE_ONLY_FRIEND',
          message: '대국 종료 투표는 우인전에서만 사용할 수 있어요.',
        });
        return;
      }
      const pIdx = this.getPlayerIdxByUserId(userId);
      if (pIdx < 0) return;
      const actor = this.players[pIdx];
      const realHumans = this.players.filter((p) => p.isHuman && p.userId);
      const activeVoters = this.getActiveEndVoters();
      const requiredHumans = Math.max(1, activeVoters.length);

      if (vote === 'decline') {
        if (!this.endVote) return;
        clearTimeout(this.endVote.timer);
        this.endVote = null;
        for (const h of realHumans) {
          this.cb.sendToUser(h.userId!, {
            type: 'match_end_vote_cleared',
            matchId: this.matchId,
            reason: 'declined',
            byName: actor.name,
          });
        }
        return;
      }

      // Single currently connected real player (others are AI or ⚡ 번개맨 disconnected) -> abort immediately!
      if (requiredHumans <= 1) {
        if (this.endVote) {
          clearTimeout(this.endVote.timer);
          this.endVote = null;
        }
        this.abortByVote(`${actor.name}님이 우인전 대국을 종료했어요.`);
        return;
      }

      if (!this.endVote) {
        const expiresAt = Date.now() + 30_000;
        const acceptedUserIds = new Set<string>([userId]);
        const timer = setTimeout(() => {
          if (!this.endVote || this.finished || this.disposed) return;
          this.endVote = null;
          for (const h of realHumans) {
            this.cb.sendToUser(h.userId!, {
              type: 'match_end_vote_cleared',
              matchId: this.matchId,
              reason: 'expired',
            });
          }
        }, 30_000);
        this.endVote = {
          proposerUserId: userId,
          proposerName: actor.name,
          acceptedUserIds,
          expiresAt,
          timer,
        };
      } else {
        this.endVote.acceptedUserIds.add(userId);
      }

      this.reconcileEndVoteState();
    });
  }

  private abortByVote(reason: string): void {
    if (this.finished || this.disposed) return;
    this.finished = true;
    this.clearAllDecisionTimers();
    if (this.roundEndTimer) {
      clearTimeout(this.roundEndTimer);
      this.roundEndTimer = null;
    }
    this.roundEndAutoNextAt = null;
    for (const p of this.players) {
      if (p.isHuman && p.userId) {
        this.cb.sendToUser(p.userId, {
          type: 'match_aborted',
          matchId: this.matchId,
          reason,
        });
      }
    }
    this.cb.onMatchAborted?.(this.matchId, reason);
  }

  dispose(): void {
    this.disposed = true;
    this.clearAllDecisionTimers();
    if (this.roundEndTimer) {
      clearTimeout(this.roundEndTimer);
      this.roundEndTimer = null;
    }
    this.roundEndAutoNextAt = null;
    if (this.endVote) {
      clearTimeout(this.endVote.timer);
      this.endVote = null;
    }
    for (const t of this.reconnectGraceTimers.values()) clearTimeout(t);
    this.reconnectGraceTimers.clear();
  }
}

export { computeAbandonCooldownMs };
