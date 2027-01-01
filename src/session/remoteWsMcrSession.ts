/**
 * Production WebSocket Sessions for 작연(雀宴 · Mahjong Party) Online Multiplayer:
 *  1. `RemoteWsMcrSession`: Authoritative live online match session (Ranked / Tournament / Friend)
 *     - Implements exact `McrGameSession` contract consumed by `McrTableViewController`
 *     - Strict fair-play: `coachHints` and `coachEval` are ALWAYS `null`
 *     - Strict action idempotency (`roundIndex` + `actionSeq`)
 *     - Automatic reconnect sync (`match_resume` -> `reload_data`)
 *  2. `SpectatorWsMcrSession`: 10-Minute Delayed Spectating session
 *     - Consumes delayed canonical events from `SpectatorRelay`
 *     - Replays through local `McrGameEngine` with 4-hand reveal toggle, perspective rotation, & pause/speed
 */

import {
  type BotzoneStepEvent,
  type MatchLength,
  McrGameEngine,
  type McrPlayerConfig,
  type McrRoundHistoryRecord,
} from '../mcr/mcrGame.ts';
import { tileIdToBotzone, tileIdToCode } from '../mcr/tiles.ts';
import type { OnlineClient } from '../online/onlineClient.ts';
import { diagLog } from '../storage/diagLogger.ts';
import type {
  CanonicalMatchEvent,
  ServerWsMessage,
  WireMcrTableSnapshot,
} from '../online/protocol.ts';
import type {
  McrGameSession,
  McrPlayerIntent,
  McrTableSnapshot,
  OnlineMatchMode,
  SeatSnapshot,
} from './types.ts';

function wireToTableSnapshot(
  wire: WireMcrTableSnapshot,
  wsConnectionState: 'connected' | 'reconnecting' | 'disconnected',
): McrTableSnapshot {
  const { discardTenpaiEntries, ...rest } = wire;
  return {
    ...rest,
    discardTenpaiMap: new Map(discardTenpaiEntries ?? []),
    coachHints: null, // Strictly disabled in online sessions
    coachEval: null,
    wsConnectionState,
  };
}

function makePlaceholderSnapshot(
  matchId: string,
  mode: OnlineMatchMode,
  matchLength: MatchLength,
  isSpectator: boolean,
  spectateDelaySec = 420,
): McrTableSnapshot {
  const totalRounds =
    matchLength === 'one_round' ? 1 : matchLength === 'east' ? 4 : matchLength === 'half' ? 8 : 16;
  const emptySeat = (seat: number): SeatSnapshot => ({
    seat,
    playerIdx: seat,
    name: `좌석 ${seat + 1}`,
    isHuman: true,
    voiceId: 'zundamon',
    score: 0,
    hand: seat === 0 ? [] : null,
    concealedCount: 0,
    drawnTile: null,
    hasDrawn: false,
    melds: [],
    flowers: [],
    river: [],
    connectionState: 'online',
  });
  return {
    sessionKind: 'remote_ws',
    matchId,
    onlineMode: mode,
    matchLength,
    totalRounds,
    roundIndex: 0,
    roundWind: 0,
    roundNumber: 1,
    phase: 'turn',
    viewerSeat: 0,
    viewerPlayerIdx: 0,
    currentSeat: 0,
    wallRemaining: 144,
    lastDiscarder: null,
    lastDiscardedTile: null,
    lastActionLabel: null,
    seats: [emptySeat(0), emptySeat(1), emptySeat(2), emptySeat(3)],
    viewerLegalActions: [],
    discardTenpaiMap: new Map(),
    currentTenpaiWaits: [],
    initFlowerSteps: [],
    recentFlowerStep: null,
    settlement: null,
    completedRounds: [],
    aiThinkingSeat: null,
    coachHints: null,
    coachEval: null,
    version: 0,
    isSpectator,
    spectateDelaySec,
    wsConnectionState: 'connected',
  };
}

export class RemoteWsMcrSession implements McrGameSession {
  readonly kind = 'remote_ws' as const;
  readonly matchId: string;
  private readonly client: OnlineClient;
  private listeners = new Set<(snap: McrTableSnapshot) => void>();
  private snapshot: McrTableSnapshot;
  private unsubMsg: (() => void) | null = null;
  private unsubState: (() => void) | null = null;
  private hasRealSnapshot = false;
  private resumeRetryTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;

  constructor(
    client: OnlineClient,
    params: {
      matchId: string;
      mode: OnlineMatchMode;
      matchLength: MatchLength;
      initialSnapshot?: WireMcrTableSnapshot;
    },
  ) {
    this.client = client;
    this.matchId = params.matchId;
    const initialWsState = client.getState().wsState;
    this.hasRealSnapshot = Boolean(params.initialSnapshot);
    this.snapshot = params.initialSnapshot
      ? wireToTableSnapshot(params.initialSnapshot, initialWsState)
      : {
          ...makePlaceholderSnapshot(params.matchId, params.mode, params.matchLength, false),
          wsConnectionState: initialWsState,
        };

    this.unsubMsg = this.client.subscribeMessages((msg) => this.handleServerMessage(msg));
    this.unsubState = this.client.subscribeState((st) => {
      if (this.disposed) return;
      const prev = this.snapshot.wsConnectionState;
      this.snapshot = { ...this.snapshot, wsConnectionState: st.wsState };
      if (st.wsState === 'connected' && (prev !== 'connected' || !this.hasRealSnapshot)) {
        this.client.sendWs({ type: 'match_resume', matchId: this.matchId });
      }
      this.emit();
    });

    // Request fresh masked state immediately on attach and retry until first real snapshot arrives
    diagLog.setOnlineMatchActive(this.snapshot.phase !== 'match_end');
    diagLog.setSession({
      sessionId: `online_${this.matchId}`,
      kind: 'online',
      summaryLine: `${params.mode}/${params.matchLength}`,
    });
    diagLog.info('online:match_attach', `matchId=${this.matchId} mode=${params.mode}`);
    if (this.client.getState().wsState === 'disconnected') {
      this.client.connect();
    }
    this.client.sendWs({ type: 'match_resume', matchId: this.matchId });

    if (!this.hasRealSnapshot) {
      this.resumeRetryTimer = setInterval(() => {
        if (this.disposed || this.hasRealSnapshot) {
          if (this.resumeRetryTimer) {
            clearInterval(this.resumeRetryTimer);
            this.resumeRetryTimer = null;
          }
          return;
        }
        if (this.client.getState().wsState === 'disconnected') {
          this.client.connect();
        } else if (this.client.getState().wsState === 'connected') {
          this.client.sendWs({ type: 'match_resume', matchId: this.matchId });
        }
      }, 1500);
    }
  }

  private handleServerMessage(msg: ServerWsMessage): void {
    if (this.disposed) return;

    if (msg.type === 'auth_ok' && !this.hasRealSnapshot) {
      this.client.sendWs({ type: 'match_resume', matchId: this.matchId });
      return;
    }

    if (msg.type === 'error' && msg.code === 'MATCH_NOT_FOUND') {
      this.hasRealSnapshot = true;
      if (this.resumeRetryTimer) {
        clearInterval(this.resumeRetryTimer);
        this.resumeRetryTimer = null;
      }
      this.snapshot = {
        ...this.snapshot,
        abortedReason: msg.message || '해당 대국이 이미 종료되었어요.',
        version: this.snapshot.version + 1,
      };
      this.emit();
      return;
    }

    if ('matchId' in msg && msg.matchId !== this.matchId) return;

    if (msg.type === 'match_snapshot') {
      this.hasRealSnapshot = true;
      if (this.resumeRetryTimer) {
        clearInterval(this.resumeRetryTimer);
        this.resumeRetryTimer = null;
      }
      this.snapshot = wireToTableSnapshot(msg.snapshot, this.client.getState().wsState);
      if (this.snapshot.phase === 'match_end') {
        diagLog.setOnlineMatchActive(false);
      } else if (!this.snapshot.isSpectator) {
        diagLog.setOnlineMatchActive(true);
      }
      if (msg.isReload || this.snapshot.version <= 2) {
        const seatsLine = this.snapshot.seats
          .map((s) => `s${s.seat}:${s.name}(${s.isHuman ? 'H' : s.aiModelId ?? 'AI'})`)
          .join(' | ');
        diagLog.setSession({
          sessionId: `online_${this.matchId}`,
          kind: 'online',
          summaryLine: `${this.snapshot.onlineMode ?? 'ranked'}/${this.snapshot.matchLength} r=${this.snapshot.roundIndex + 1}/${this.snapshot.totalRounds}`,
          seatsLine,
        });
        diagLog.info('online:snapshot', `${msg.isReload ? 'reload' : 'sync'} phase=${this.snapshot.phase} w=${this.snapshot.wallRemaining}`);
      }
      this.emit();
      return;
    }

    if (msg.type === 'match_timer') {
      this.snapshot = {
        ...this.snapshot,
        turnTimer: msg.turnTimer,
        version: this.snapshot.version + 1,
      };
      this.emit();
      return;
    }

    if (msg.type === 'match_seat_conn') {
      diagLog.warn('online:seat_conn', `s=${msg.seat} state=${msg.state}`);
      const seats = this.snapshot.seats.map((s) =>
        s.seat === msg.seat ? { ...s, connectionState: msg.state } : s,
      ) as McrTableSnapshot['seats'];
      this.snapshot = {
        ...this.snapshot,
        seats,
        version: this.snapshot.version + 1,
      };
      this.emit();
      return;
    }

    if (msg.type === 'match_stamp') {
      this.snapshot = {
        ...this.snapshot,
        recentStamp: msg.stamp,
        version: this.snapshot.version + 1,
      };
      this.emit();
      return;
    }

    if (msg.type === 'match_ended') {
      diagLog.setOnlineMatchActive(false);
      this.snapshot = {
        ...this.snapshot,
        onlineEndVote: null,
        onlineSettlement: {
          ratingChanges: msg.ratingChanges,
          paipuMatchId: msg.paipuMatchId,
        },
        version: this.snapshot.version + 1,
      };
      this.emit();
      return;
    }

    if (msg.type === 'match_end_vote_state') {
      this.snapshot = {
        ...this.snapshot,
        onlineEndVote: {
          proposerUserId: msg.proposerUserId,
          proposerName: msg.proposerName,
          acceptedUserIds: msg.acceptedUserIds,
          requiredHumans: msg.requiredHumans,
          expiresAt: msg.expiresAt,
        },
        version: this.snapshot.version + 1,
      };
      this.emit();
      return;
    }

    if (msg.type === 'match_end_vote_cleared') {
      this.snapshot = {
        ...this.snapshot,
        onlineEndVote: null,
        version: this.snapshot.version + 1,
      };
      this.emit();
      return;
    }

    if (msg.type === 'match_aborted') {
      diagLog.setOnlineMatchActive(false);
      this.snapshot = {
        ...this.snapshot,
        onlineEndVote: null,
        abortedReason: msg.reason,
        version: this.snapshot.version + 1,
      };
      this.emit();
    }
  }

  sendEndVote(vote: 'propose' | 'accept' | 'decline'): void {
    this.client.sendWs({ type: 'match_end_vote', matchId: this.matchId, vote });
  }

  getSnapshot(): McrTableSnapshot {
    return this.snapshot;
  }

  subscribe(listener: (snap: McrTableSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const fn of this.listeners) {
      try {
        fn(this.snapshot);
      } catch {
        // ignore
      }
    }
  }

  async dispatch(intent: McrPlayerIntent): Promise<void> {
    if (this.disposed) return;

    if (intent.type === 'action') {
      const roundIndex = this.snapshot.roundIndex;
      const actionSeq = this.snapshot.actionSeq ?? 0;
      // Anti-cheat hygiene: omit tile codes from online action dispatch logs
      diagLog.info('online:dispatch', `${intent.action.type} r=${roundIndex + 1} seq=${actionSeq}`);
      this.client.sendWs({
        type: 'match_action',
        matchId: this.matchId,
        roundIndex,
        actionSeq,
        action: intent.action,
      });
      return;
    }

    if (intent.type === 'next_round') {
      this.client.sendWs({
        type: 'match_next_round',
        matchId: this.matchId,
        roundIndex: this.snapshot.roundIndex,
      });
      return;
    }

    if (intent.type === 'send_stamp') {
      this.client.sendWs({
        type: 'match_stamp',
        matchId: this.matchId,
        stampId: intent.stampId,
      });
      return;
    }

    if (intent.type === 'cancel_afk') {
      this.client.sendWs({
        type: 'match_cancel_afk',
        matchId: this.matchId,
      });
      return;
    }

    // request_coach is strictly ignored in online matches (Fair Play!)
  }

  setOptions(): void {
    // AI coach/delay options are strictly ignored in online sessions
  }

  exportBotzoneJsonl(): string {
    const players = this.snapshot.seats
      .slice()
      .sort((a, b) => a.playerIdx - b.playerIdx)
      .map((s) => ({ name: s.name, model: s.isHuman ? 'human' : s.aiModelId ?? 'ai' }));
    return this.snapshot.completedRounds
      .map((r: McrRoundHistoryRecord) =>
        JSON.stringify({
          roundIndex: r.roundIndex,
          roundWind: r.roundWind,
          roundNumber: r.roundNumber,
          seatToPlayer: r.seatToPlayer,
          players,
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

  dispose(): void {
    this.disposed = true;
    diagLog.setOnlineMatchActive(false);
    if (this.resumeRetryTimer) {
      clearInterval(this.resumeRetryTimer);
      this.resumeRetryTimer = null;
    }
    this.unsubMsg?.();
    this.unsubState?.();
    this.listeners.clear();
  }
}

/**
 * 10-Minute Delayed Spectating Session (`SpectatorWsMcrSession`).
 * Replays server-gated canonical events smoothly on the client using `McrGameEngine`.
 */
export class SpectatorWsMcrSession implements McrGameSession {
  readonly kind = 'remote_ws' as const;
  readonly matchId: string;
  private readonly client: OnlineClient;
  private listeners = new Set<(snap: McrTableSnapshot) => void>();
  private snapshot: McrTableSnapshot;

  private engine: McrGameEngine | null = null;
  private players: McrPlayerConfig[] = [];
  private matchLength: MatchLength = 'full';
  private onlineMode: OnlineMatchMode = 'ranked';
  private spectateDelaySec = 420;
  private spectatorCount = 1;
  private waitAvailableAt = 0;

  private viewerSeat = 0;
  private revealAll = true; // Safe because server enforces 10-minute anti-ghosting delay!
  private paused = false;
  private speed = 1;

  private pendingQueue: CanonicalMatchEvent[] = [];
  private playbackTimer: ReturnType<typeof setInterval> | null = null;
  private waitTicker: ReturnType<typeof setInterval> | null = null;
  private unsubMsg: (() => void) | null = null;
  private unsubState: (() => void) | null = null;
  private subscribedOnce = false;
  private version = 0;
  private disposed = false;

  constructor(
    client: OnlineClient,
    params: {
      matchId: string;
      mode: OnlineMatchMode;
      matchLength: MatchLength;
      spectateDelaySec: number;
    },
  ) {
    this.client = client;
    this.matchId = params.matchId;
    this.onlineMode = params.mode;
    this.matchLength = params.matchLength;
    this.spectateDelaySec = params.spectateDelaySec;
    this.snapshot = {
      ...makePlaceholderSnapshot(params.matchId, params.mode, params.matchLength, true, params.spectateDelaySec),
      spectateRevealAll: this.revealAll,
      spectatePaused: this.paused,
      spectateSpeed: this.speed,
    };

    this.unsubMsg = this.client.subscribeMessages((msg) => this.handleServerMessage(msg));
    if (this.client.getState().wsState === 'connected') {
      this.client.sendWs({ type: 'spectate_subscribe', matchId: this.matchId });
    }
    this.unsubState = this.client.subscribeState((st) => {
      if (this.disposed) return;
      if (st.wsState === 'connected' && !this.subscribedOnce) {
        this.subscribedOnce = true;
        this.client.sendWs({ type: 'spectate_subscribe', matchId: this.matchId });
      }
    });

    this.playbackTimer = setInterval(() => this.pumpQueueStep(), 420);
    this.waitTicker = setInterval(() => this.tickWaitCountdown(), 1000);
  }

  private tickWaitCountdown(): void {
    if (this.disposed || this.waitAvailableAt <= 0) return;
    const remSec = Math.max(0, Math.ceil((this.waitAvailableAt - this.client.getServerNow()) / 1000));
    this.snapshot = {
      ...this.snapshot,
      spectateWaitRemainingSec: remSec,
      version: ++this.version,
    };
    this.emit();
    if (remSec <= 0) this.waitAvailableAt = 0;
  }

  private handleServerMessage(msg: ServerWsMessage): void {
    if (this.disposed) return;
    if ('matchId' in msg && msg.matchId !== this.matchId) return;

    if (msg.type === 'spectate_waiting') {
      this.waitAvailableAt = msg.availableAt;
      this.spectatorCount = msg.spectatorCount;
      this.spectateDelaySec = msg.spectateDelaySec;
      this.tickWaitCountdown();
      return;
    }

    if (msg.type === 'error' && msg.code === 'SPECTATE_ERROR') {
      this.snapshot = {
        ...this.snapshot,
        abortedReason: msg.message,
        version: ++this.version,
      };
      this.emit();
      return;
    }

    if (msg.type === 'spectate_init') {
      this.waitAvailableAt = 0;
      this.onlineMode = msg.mode;
      this.spectateDelaySec = msg.spectateDelaySec;
      this.spectatorCount = msg.spectatorCount;
      // ALWAYS apply through the first `round_start` immediately so the 4-seat board renders right away,
      // and fast-forward historical steps up to the last 4 moves for smooth live catch-up!
      let firstRoundStartIdx = msg.events.findIndex((e) => e.kind === 'round_start');
      if (firstRoundStartIdx < 0) firstRoundStartIdx = 0;
      const cutoff = Math.min(msg.events.length, Math.max(firstRoundStartIdx + 1, msg.events.length - 4));
      for (let i = 0; i < cutoff; i++) {
        this.applyCanonicalEvent(msg.events[i]);
      }
      this.pendingQueue.push(...msg.events.slice(cutoff));
      this.rebuildSnapshot();
      this.emit();
      return;
    }

    if (msg.type === 'spectate_events') {
      this.waitAvailableAt = 0;
      this.spectatorCount = msg.spectatorCount;
      this.pendingQueue.push(...msg.events);
    }
  }

  private pumpQueueStep(): void {
    if (this.disposed || this.paused || this.pendingQueue.length === 0) return;
    const stepsPerTick = this.speed >= 2 ? 2 : 1;
    let changed = false;
    for (let i = 0; i < stepsPerTick && this.pendingQueue.length > 0; i++) {
      const ev = this.pendingQueue.shift()!;
      this.applyCanonicalEvent(ev);
      changed = true;
    }
    if (changed) {
      this.rebuildSnapshot();
      this.emit();
    }
  }

  private applyCanonicalEvent(ev: CanonicalMatchEvent): void {
    if (ev.kind === 'match_init') {
      if (ev.matchLength) this.matchLength = ev.matchLength;
      if (ev.players) this.players = ev.players.map((p) => ({ ...p }));
      return;
    }

    if (ev.kind === 'round_start' && ev.initialWall) {
      if (!this.engine) {
        this.engine = new McrGameEngine({
          matchLength: this.matchLength,
          players: this.players.length === 4 ? this.players : undefined,
          autoFlowerForHuman: false,
          _skipInitialStart: true,
        });
      }
      // Start this exact round with the canonical recorded wall using official MCR 3x4 stack deal!
      this.engine.startRound(ev.roundIndex, ev.initialWall, true);
      return;
    }

    if (ev.kind === 'step' && ev.stepEvent && this.engine) {
      this.applyBotzoneStepToEngine(this.engine, ev.stepEvent);
      return;
    }

    if (ev.kind === 'match_end' && this.engine && ev.ratingChanges) {
      this.snapshot = {
        ...this.snapshot,
        onlineSettlement: {
          ratingChanges: ev.ratingChanges,
          paipuMatchId: this.matchId,
        },
      };
    }
  }

  private resolveAllPendingSkips(engine: McrGameEngine): void {
    if (engine.phase !== 'claim' && engine.phase !== 'robbing_kong') return;
    const seats = Array.from(engine.pendingActions.keys());
    for (const s of seats) {
      const acts = engine.pendingActions.get(s);
      const sk = acts?.find((a) => a.type === 'skip');
      if (sk) engine.submitAction(s, sk);
    }
  }

  private applyBotzoneStepToEngine(engine: McrGameEngine, step: BotzoneStepEvent): void {
    if (step.type === 'draw' || step.type === 'play' || step.type === 'flower') {
      // If a previous discard opened a claim window that everyone skipped, advance out of claim phase cleanly!
      if (engine.phase === 'claim' || engine.phase === 'robbing_kong') {
        this.resolveAllPendingSkips(engine);
      }
    }
    const legal = engine.pendingActions.get(step.seat);
    if (!legal || legal.length === 0) return;
    if (step.type === 'play' && step.tile !== undefined) {
      const act = legal.find((a) => a.type === 'discard' && a.tile === step.tile);
      if (act) engine.submitAction(step.seat, act);
      return;
    }
    if (step.type === 'flower') {
      const act = legal.find((a) => a.type === 'flower');
      if (act) engine.submitAction(step.seat, act);
      return;
    }
    if (step.type === 'hu') {
      // Auto-skip other seats if in claim/robbing_kong phase so Hu resolves immediately
      if (engine.phase !== 'turn') {
        for (const [s, acts] of engine.pendingActions.entries()) {
          if (s !== step.seat) {
            const sk = acts.find((a) => a.type === 'skip');
            if (sk) engine.submitAction(s, sk);
          }
        }
      }
      const act = legal.find((a) => a.type === 'hu');
      if (act) engine.submitAction(step.seat, act);
      return;
    }
    if (step.type === 'chi' || step.type === 'pon' || step.type === 'daiminkan') {
      // Skip other pending claimers so the winning claim resolves cleanly
      for (const [s, acts] of engine.pendingActions.entries()) {
        if (s !== step.seat) {
          const sk = acts.find((a) => a.type === 'skip');
          if (sk) engine.submitAction(s, sk);
        }
      }
      const act = legal.find((a) =>
        step.type === 'chi'
          ? a.type === 'chi' && (step.midTile === undefined || a.chiMidTile === step.midTile)
          : a.type === step.type,
      );
      if (act) engine.submitAction(step.seat, act);
      return;
    }
    if (step.type === 'ankan' || step.type === 'shominkan') {
      const act = legal.find((a) => a.type === step.type && a.tile === step.tile);
      if (act) engine.submitAction(step.seat, act);
    }
  }

  private rebuildSnapshot(): void {
    const e = this.engine;
    if (!e) return;
    const revealed = this.revealAll || e.phase === 'round_end' || e.phase === 'match_end';
    const seats = e.seats.map((st) => {
      const p = e.players[st.playerIdx];
      const showHand = st.seat === this.viewerSeat || revealed;
      return {
        seat: st.seat,
        playerIdx: st.playerIdx,
        name: p.name,
        isHuman: p.isHuman,
        aiModelId: p.aiModelId,
        voiceId: p.voiceId,
        score: e.scores[st.playerIdx],
        hand: showHand ? [...st.hand] : null,
        concealedCount: st.hand.length,
        drawnTile: showHand ? st.drawnTile : null,
        hasDrawn: st.drawnTile !== null,
        melds: st.melds.map((m) =>
          m.type === 'ankan' && !showHand
            ? { ...m, tiles: [-1, -1, -1, -1], firstTile: -1, calledTile: -1 }
            : { ...m, tiles: [...m.tiles] },
        ),
        flowers: [...st.flowers],
        river: st.river.map((r) => ({ ...r })),
        connectionState: 'online' as const,
      } satisfies SeatSnapshot;
    }) as [SeatSnapshot, SeatSnapshot, SeatSnapshot, SeatSnapshot];

    this.snapshot = {
      sessionKind: 'remote_ws',
      matchId: this.matchId,
      onlineMode: this.onlineMode,
      matchLength: e.matchLength,
      totalRounds: e.totalRounds,
      roundIndex: e.roundIndex,
      roundWind: e.roundWind,
      roundNumber: e.roundNumber,
      phase: e.phase,
      viewerSeat: this.viewerSeat,
      viewerPlayerIdx: e.seatToPlayer[this.viewerSeat],
      currentSeat: e.currentSeat,
      wallRemaining: e.wallRemaining,
      lastDiscarder: e.lastDiscarder,
      lastDiscardedTile: e.lastDiscardedTile,
      lastActionLabel: e.lastActionLabel ? { ...e.lastActionLabel } : null,
      seats,
      viewerLegalActions: [], // Spectators never act
      discardTenpaiMap: new Map(),
      currentTenpaiWaits: [],
      initFlowerSteps: [...e.initFlowerSteps],
      recentFlowerStep: e.recentFlowerStep ? { ...e.recentFlowerStep } : null,
      settlement: e.settlement,
      completedRounds: [...e.completedRounds],
      aiThinkingSeat: null,
      coachHints: null,
      coachEval: null,
      version: ++this.version,
      isSpectator: true,
      spectateDelaySec: this.spectateDelaySec,
      spectateWaitRemainingSec: 0,
      spectateRevealAll: this.revealAll,
      spectatePaused: this.paused,
      spectateSpeed: this.speed,
      spectatorCount: this.spectatorCount,
      onlineSettlement: this.snapshot.onlineSettlement ?? null,
      wsConnectionState: this.client.getState().wsState,
    };
  }

  getSnapshot(): McrTableSnapshot {
    return this.snapshot;
  }

  subscribe(listener: (snap: McrTableSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const fn of this.listeners) {
      try {
        fn(this.snapshot);
      } catch {
        // ignore
      }
    }
  }

  async dispatch(intent: McrPlayerIntent): Promise<void> {
    if (this.disposed) return;
    if (intent.type === 'spectate_set_seat') {
      this.viewerSeat = ((intent.seat % 4) + 4) % 4;
      this.rebuildSnapshot();
      this.emit();
    } else if (intent.type === 'spectate_toggle_reveal') {
      this.revealAll = intent.revealAll;
      this.rebuildSnapshot();
      this.emit();
    } else if (intent.type === 'spectate_set_playback') {
      if (intent.paused !== undefined) this.paused = intent.paused;
      if (intent.speed !== undefined) this.speed = intent.speed;
      this.snapshot = {
        ...this.snapshot,
        spectatePaused: this.paused,
        spectateSpeed: this.speed,
        version: ++this.version,
      };
      this.emit();
    }
  }

  setOptions(): void {
    // no-op
  }

  exportBotzoneJsonl(): string {
    return this.engine?.exportBotzoneJsonl() ?? '';
  }

  dispose(): void {
    this.disposed = true;
    this.client.sendWs({ type: 'spectate_unsubscribe', matchId: this.matchId });
    this.unsubMsg?.();
    this.unsubState?.();
    if (this.playbackTimer) clearInterval(this.playbackTimer);
    if (this.waitTicker) clearInterval(this.waitTicker);
    this.listeners.clear();
  }
}
