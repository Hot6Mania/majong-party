/**
 * Phase 1 Local Offline MCR Session.
 * Orchestrates `McrGameEngine` + `McrAiDecisionProvider` in the browser
 * and emits seat-masked `McrTableSnapshot` updates to the UI.
 */

import { McrGameEngine, buildScoreHand } from '../mcr/mcrGame.ts';
import {
  type DiscardTenpaiOption,
  type WaitTileScoreInfo,
  evaluateDiscardTenpaiOptions,
  evaluateTenpaiWaits,
} from '../mcr/tenpaiCalculator.ts';
import { TileId, isFlowerTile, tileIdToCode } from '../mcr/tiles.ts';
import { diagLog } from '../storage/diagLogger.ts';
import { isCoachAndReviewAllowedModelId } from '../storage/mcrModelCatalog.ts';
import type {
  AiCandidateHint,
  AiDecisionContext,
  AiPaceMode,
  AiStateEvaluation,
  McrAiDecisionProvider,
  McrGameSession,
  McrPlayerIntent,
  McrSessionStartConfig,
  McrTableSnapshot,
  SeatSnapshot,
} from './types.ts';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function aiPaceToBaseDelayMs(pace: AiPaceMode): number {
  switch (pace) {
    case 'instant': return 0;
    case 'fast': return 160;
    case 'normal': return 420;
    case 'slow': return 860;
    case 'natural': return 480;
  }
}

function computeNaturalAiDelayMs(
  topProb: number,
  isClaimPhase: boolean,
  isSkip: boolean,
): number {
  const jitter = (Math.random() - 0.5) * 140;
  if (isClaimPhase) {
    if (isSkip) return Math.max(90, Math.round(180 + jitter * 0.5));
    return Math.max(240, Math.round(420 + (1 - topProb) * 280 + jitter));
  }
  // Turn discard: decisive moves feel snappy, close decisions pause like a human thinking
  const base = topProb >= 0.72 ? 320 : topProb >= 0.45 ? 560 : 840;
  return Math.max(180, Math.round(base + jitter));
}

export class LocalMcrSession implements McrGameSession {
  readonly kind = 'local' as const;
  readonly engine: McrGameEngine;
  private readonly aiProvider: McrAiDecisionProvider;
  private listeners = new Set<(snap: McrTableSnapshot) => void>();

  private autoFlowerForHuman: boolean;
  private aiDelayMs: number;
  private aiPace: AiPaceMode;
  private coachModelId: string | null;
  private showDealIn: boolean;
  private aiThinkingSeat: number | null = null;
  private coachHints: AiCandidateHint[] | null = null;
  private coachEval: AiStateEvaluation | null = null;
  private coachComputingVersion = -1;
  private version = 0;
  private disposed = false;
  private pumpRunning = false;
  private onStateChanged?: (engine: McrGameEngine) => void;

  constructor(
    config: McrSessionStartConfig,
    aiProvider: McrAiDecisionProvider,
    options?: { initialEngine?: McrGameEngine; onStateChanged?: (engine: McrGameEngine) => void },
  ) {
    this.aiProvider = aiProvider;
    this.onStateChanged = options?.onStateChanged;
    this.autoFlowerForHuman = config.autoFlowerForHuman;
    this.aiPace = config.aiPace ?? (config.aiDelayMs <= 40 ? 'instant' : config.aiDelayMs <= 220 ? 'fast' : config.aiDelayMs <= 600 ? 'normal' : 'slow');
    this.aiDelayMs = config.aiPace ? aiPaceToBaseDelayMs(config.aiPace) : config.aiDelayMs;
    this.coachModelId =
      config.coachModelId && isCoachAndReviewAllowedModelId(config.coachModelId)
        ? config.coachModelId
        : null;
    this.showDealIn = Boolean(config.showDealIn);
    this.engine =
      options?.initialEngine ??
      new McrGameEngine({
        matchLength: config.matchLength,
        players: config.players,
        seed: config.seed,
        autoFlowerForHuman: config.autoFlowerForHuman,
      });

    const seatDesc = this.engine.seats
      .map((s) => {
        const p = this.engine.players[s.playerIdx];
        return `s${s.seat}:${p.isHuman ? 'human' : p.aiModelId ?? 'ai'}`;
      })
      .join(' | ');
    diagLog.setSession({
      sessionId: `local_${Date.now().toString(36)}`,
      kind: 'local',
      summaryLine: `${config.matchLength} pace=${this.aiPace} coach=${this.coachModelId ?? 'off'}`,
      seatsLine: seatDesc,
    });
    diagLog.info('match:session_start', `local ${config.matchLength} seats=[${seatDesc}]`);

    // Kick off AI/auto-flower loop asynchronously after initial subscribe window
    queueMicrotask(() => {
      if (!this.disposed) void this.pumpAutomatedActions();
    });
  }

  setOptions(partial: {
    autoFlowerForHuman?: boolean;
    aiDelayMs?: number;
    aiPace?: AiPaceMode;
    coachModelId?: string | null;
    showDealIn?: boolean;
  }): void {
    let needRefreshCoach = false;
    if (partial.autoFlowerForHuman !== undefined) this.autoFlowerForHuman = partial.autoFlowerForHuman;
    if (partial.aiPace !== undefined) {
      this.aiPace = partial.aiPace;
      this.aiDelayMs = aiPaceToBaseDelayMs(partial.aiPace);
    } else if (partial.aiDelayMs !== undefined) {
      this.aiDelayMs = partial.aiDelayMs;
    }
    if (partial.coachModelId !== undefined) {
      const sanitizedCoach =
        partial.coachModelId && isCoachAndReviewAllowedModelId(partial.coachModelId)
          ? partial.coachModelId
          : null;
      if (sanitizedCoach !== this.coachModelId) {
        this.coachModelId = sanitizedCoach;
        this.coachHints = null;
        this.coachEval = null;
        this.coachComputingVersion = -1;
        needRefreshCoach = true;
      }
    }
    if (partial.showDealIn !== undefined && partial.showDealIn !== this.showDealIn) {
      this.showDealIn = partial.showDealIn;
      if (this.showDealIn) needRefreshCoach = true;
    }
    this.emit();
    if (needRefreshCoach && (this.coachModelId || this.showDealIn)) {
      void this.computeCoachHint();
    }
    if (this.autoFlowerForHuman) void this.pumpAutomatedActions();
  }

  subscribe(listener: (snap: McrTableSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): McrTableSnapshot {
    const e = this.engine;
    const viewerSeat = e.getHumanSeat();
    const viewerPlayerIdx = e.seatToPlayer[viewerSeat];
    const revealed = e.phase === 'round_end' || e.phase === 'match_end';

    const seats = e.seats.map((st) => {
      const p = e.players[st.playerIdx];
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
        name: p.name,
        isHuman: p.isHuman,
        aiModelId: p.aiModelId,
        voiceId: p.voiceId,
        avatarIconId: p.avatarIconId,
        score: e.scores[st.playerIdx],
        hand: showHand ? [...st.hand] : null,
        concealedCount: st.hand.length,
        drawnTile: showHand ? st.drawnTile : null,
        hasDrawn: st.drawnTile !== null,
        melds,
        flowers: [...st.flowers],
        river: st.river.map((r) => ({ ...r })),
      } satisfies SeatSnapshot;
    }) as [SeatSnapshot, SeatSnapshot, SeatSnapshot, SeatSnapshot];

    const viewerLegalActions = e.pendingActions.get(viewerSeat) ?? [];

    // Compute Tenpai Assist for viewerSeat
    let discardTenpaiMap = new Map<number, DiscardTenpaiOption>();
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
        discardTenpaiMap = evaluateDiscardTenpaiOptions(
          vst.hand,
          scoreBlocks,
          e.visibleCounts,
          TileId.E + viewerSeat,
          TileId.E + e.roundWind,
        );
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
      sessionKind: 'local',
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
      viewerLegalActions: viewerLegalActions.map((a) => ({ ...a })),
      discardTenpaiMap,
      currentTenpaiWaits,
      initFlowerSteps: [...e.initFlowerSteps],
      recentFlowerStep: e.recentFlowerStep ? { ...e.recentFlowerStep } : null,
      settlement: e.settlement,
      completedRounds: [...e.completedRounds],
      aiThinkingSeat: this.aiThinkingSeat,
      coachHints: this.coachHints ? [...this.coachHints] : null,
      coachEval: this.coachEval ? { ...this.coachEval } : null,
      version: this.version,
    };
  }

  private emit(): void {
    this.version++;
    this.onStateChanged?.(this.engine);
    const snap = this.getSnapshot();
    for (const fn of this.listeners) fn(snap);
  }

  async dispatch(intent: McrPlayerIntent): Promise<void> {
    if (this.disposed) return;

    if (intent.type === 'next_round') {
      if (this.engine.phase === 'round_end') {
        this.coachHints = null;
        this.coachEval = null;
        this.coachComputingVersion = -1;
        this.engine.nextRound();
        this.emit();
        await this.pumpAutomatedActions();
      }
      return;
    }

    if (intent.type === 'request_coach') {
      await this.computeCoachHint();
      return;
    }

    if (intent.type === 'action') {
      const viewerSeat = this.engine.getHumanSeat();
      const ok = this.engine.submitAction(viewerSeat, intent.action);
      if (ok) {
        const tileTag = intent.action.tile !== undefined ? `:${tileIdToCode(intent.action.tile)}` : '';
        diagLog.info(
          'turn:human_act',
          `s=${viewerSeat} ${intent.action.type}${tileTag}`,
          `r=${this.engine.roundIndex + 1} w=${this.engine.wallRemaining}`,
        );
        this.coachHints = null;
        this.coachEval = null;
        this.coachComputingVersion = -1;
        this.emit();
        await this.pumpAutomatedActions();
      }
    }
  }

  private buildAiContext(seat: number): AiDecisionContext {
    const e = this.engine;
    const st = e.seats[seat];
    return {
      seat,
      roundWind: e.roundWind,
      hand: [...st.hand],
      drawnTile: st.drawnTile,
      melds: [
        e.seats[0].melds.map((m) => (m.type === 'ankan' && seat !== 0 ? { ...m, tiles: [-1, -1, -1, -1], firstTile: -1 } : { ...m, tiles: [...m.tiles] })),
        e.seats[1].melds.map((m) => (m.type === 'ankan' && seat !== 1 ? { ...m, tiles: [-1, -1, -1, -1], firstTile: -1 } : { ...m, tiles: [...m.tiles] })),
        e.seats[2].melds.map((m) => (m.type === 'ankan' && seat !== 2 ? { ...m, tiles: [-1, -1, -1, -1], firstTile: -1 } : { ...m, tiles: [...m.tiles] })),
        e.seats[3].melds.map((m) => (m.type === 'ankan' && seat !== 3 ? { ...m, tiles: [-1, -1, -1, -1], firstTile: -1 } : { ...m, tiles: [...m.tiles] })),
      ],
      flowers: [
        [...e.seats[0].flowers],
        [...e.seats[1].flowers],
        [...e.seats[2].flowers],
        [...e.seats[3].flowers],
      ],
      rivers: [
        e.seats[0].river.map((r) => ({ ...r })),
        e.seats[1].river.map((r) => ({ ...r })),
        e.seats[2].river.map((r) => ({ ...r })),
        e.seats[3].river.map((r) => ({ ...r })),
      ],
      wallRemaining: e.wallRemaining,
      visibleCounts: [...e.visibleCounts],
      lastDiscarder: e.lastDiscarder,
      lastDiscardedTile: e.lastDiscardedTile,
      phase: e.phase,
      legalActions: [...(e.pendingActions.get(seat) ?? [])],
      roundEvents: [...e.roundEvents],
    };
  }

  private async computeCoachHint(): Promise<void> {
    const modelId =
      this.coachModelId && isCoachAndReviewAllowedModelId(this.coachModelId)
        ? this.coachModelId
        : null;
    const wantDealIn = this.showDealIn;
    if (!modelId && !wantDealIn) return;
    const viewerSeat = this.engine.getHumanSeat();
    const legal = this.engine.pendingActions.get(viewerSeat);
    if (!legal || legal.length === 0) return;
    const snapVer = this.version;
    if (this.coachComputingVersion === snapVer) return;
    this.coachComputingVersion = snapVer;
    try {
      const ctx = this.buildAiContext(viewerSeat);
      const res = this.aiProvider.evaluateForAssist
        ? await this.aiProvider.evaluateForAssist(modelId, ctx, wantDealIn)
        : modelId
          ? await this.aiProvider.chooseAction(modelId, ctx)
          : null;
      if (!this.disposed && res && this.version === snapVer) {
        this.coachHints = res.candidates.length > 0 ? res.candidates.slice(0, 14) : null;
        this.coachEval = res.stateEval ?? null;
        this.emit();
      }
    } catch {
      // Ignore coach failure gracefully
    }
  }

  private async pumpAutomatedActions(): Promise<void> {
    if (this.pumpRunning || this.disposed) return;
    this.pumpRunning = true;

    try {
      while (!this.disposed) {
        const e = this.engine;
        if (e.phase === 'round_end' || e.phase === 'match_end') break;

        const viewerSeat = e.getHumanSeat();
        const viewerActs = e.pendingActions.get(viewerSeat);

        // Auto-replace flower for human if enabled
        if (
          this.autoFlowerForHuman &&
          e.phase === 'turn' &&
          e.currentSeat === viewerSeat &&
          viewerActs?.length === 1 &&
          viewerActs[0].type === 'flower'
        ) {
          if (this.aiDelayMs > 0) await sleep(Math.min(280, this.aiDelayMs));
          if (this.disposed) break;
          e.submitAction(viewerSeat, viewerActs[0]);
          this.emit();
          continue;
        }

        // Collect all AI seats that have pending actions not yet submitted
        const aiSeats: number[] = [];
        for (const [seat, acts] of e.pendingActions.entries()) {
          if (acts.length === 0) continue;
          const player = e.players[e.seatToPlayer[seat]];
          if (!player.isHuman) aiSeats.push(seat);
        }

        if (aiSeats.length === 0) {
          // Waiting for human! If coach or deal-in analyzer is enabled, compute asynchronously
          if ((this.coachModelId || this.showDealIn) && viewerActs && viewerActs.length > 0 && !this.coachHints && !this.coachEval) {
            void this.computeCoachHint();
          }
          break;
        }

        // Execute AI seat decisions
        let madeProgress = false;
        for (const seat of aiSeats) {
          if (this.disposed) break;
          const acts = e.pendingActions.get(seat);
          if (!acts || acts.length === 0) continue;

          const player = e.players[e.seatToPlayer[seat]];
          const modelId = player.aiModelId ?? 'builtin-tactical';

          // Single forced action (e.g. flower replacement) needs no neural inference
          let chosen = acts[0];
          if (acts.length > 1) {
            this.aiThinkingSeat = seat;
            this.emit();
            const startTs = Date.now();
            let topProb = 0.65;
            try {
              const out = await this.aiProvider.chooseAction(modelId, this.buildAiContext(seat));
              chosen = out.chosen;
              if (out.candidates[0]) topProb = out.candidates[0].prob;
            } catch {
              chosen = acts.find((a) => a.type === 'skip') ?? acts[0];
            }
            const elapsed = Date.now() - startTs;
            const isClaim = e.phase !== 'turn';
            const targetWait =
              this.aiPace === 'instant'
                ? 0
                : this.aiPace === 'natural'
                  ? computeNaturalAiDelayMs(topProb, isClaim, chosen.type === 'skip')
                  : isClaim
                    ? chosen.type === 'skip'
                      ? Math.round(this.aiDelayMs * 0.25)
                      : Math.round(this.aiDelayMs * 0.55)
                    : this.aiDelayMs;
            const remain = targetWait - elapsed;
            if (remain > 0) {
              await sleep(remain);
            }
          } else if (this.aiDelayMs > 0) {
            await sleep(Math.min(220, this.aiDelayMs));
          }

          if (this.disposed) break;
          this.aiThinkingSeat = null;
          const ok = e.submitAction(seat, chosen);
          if (ok) {
            const tileTag = chosen.tile !== undefined ? `:${tileIdToCode(chosen.tile)}` : '';
            diagLog.info(
              'turn:ai_act',
              `s=${seat} ${modelId} ${chosen.type}${tileTag}`,
              `r=${e.roundIndex + 1} w=${e.wallRemaining}`,
            );
            madeProgress = true;
            this.emit();
          }
          // If phase transitioned out of claim/robbing_kong, restart outer loop
          const curPhase = this.engine.phase;
          if (curPhase === 'turn' || curPhase === 'round_end' || curPhase === 'match_end') {
            break;
          }
        }

        // If human just drew a flower tile and auto-flower is ON, loop immediately to replace it!
        const viewerActsAfter = e.pendingActions.get(viewerSeat);
        const humanAutoFlowerPending =
          this.autoFlowerForHuman &&
          e.phase === 'turn' &&
          e.currentSeat === viewerSeat &&
          viewerActsAfter?.length === 1 &&
          viewerActsAfter[0].type === 'flower';
        if (humanAutoFlowerPending) {
          continue;
        }

        // If human still needs to decide (turn discard or claim/robbing_kong), stop pumping
        if (e.pendingActions.has(viewerSeat)) {
          if ((this.coachModelId || this.showDealIn) && !this.coachHints && !this.coachEval) {
            void this.computeCoachHint();
          }
          break;
        }
        if (!madeProgress) break;
      }
    } finally {
      this.aiThinkingSeat = null;
      this.pumpRunning = false;
    }
  }

  exportBotzoneJsonl(): string {
    return this.engine.exportBotzoneJsonl();
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
  }
}
