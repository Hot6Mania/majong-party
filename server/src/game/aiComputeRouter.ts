/**
 * Seamless Distributed Neural AI Compute Router (`AiComputeRouter`).
 *
 * Handles ranked & high-tier online AI turns via public-key encrypted client workers
 * with zero-stall network failover:
 *  1. Per-socket registration (multi-tab & reconnect safe — no stale RSA key mismatch).
 *  2. Health scoring + exponential cooldown on timeouts/errors + EMA latency tracking.
 *  3. Instant failover on socket disconnect (`unregisterSocket`) or explicit client error (`ai_compute_err`).
 *  4. Hedged parallel backup requests (`hedgeDelayMs`, default 1,100ms): if the primary worker's
 *     network silently stalls (e.g. subway tunnel / mobile background throttle), a backup worker
 *     is dispatched automatically and the first valid decrypted response wins immediately.
 *  5. Multi-tier fallback:
 *       Tier 1: In-match connected human players (`candidateUserIds`)
 *       Tier 2: Connected idle/spectator neural workers on the server (when Tier 1 has no healthy worker)
 *       Tier 3: Returns `null` so `OnlineMatchRoom` falls back cleanly to `DefaultServerAiProvider`
 */

import { randomUUID } from 'node:crypto';
import type { McrLegalAction } from '../../../src/mcr/mcrGame.ts';
import type { SealedCryptoEnvelope, ServerWsMessage } from '../../../src/online/protocol.ts';
import type { AiDecisionContext } from '../../../src/session/types.ts';
import type { ServerAiCryptoBox } from '../crypto/aiEnvelope.ts';

export interface RegisteredAiWorker {
  socketId: string;
  userId: string;
  publicKeySpki: string;
  installedNeuralModels: string[];
  paused: boolean;
  inFlightJobs: number;
  emaLatencyMs: number;
  consecutiveFailures: number;
  cooldownUntil: number;
  lastSuccessAt: number;
  registeredAt: number;
}

export interface AiComputeRouterOptions {
  crypto: ServerAiCryptoBox;
  sendToSocket: (socketId: string, msg: ServerWsMessage) => boolean;
  /** Optional predicate to prefer idle (not in active match) workers for Tier-2 global backup */
  isUserInActiveMatch?: (userId: string) => boolean;
  /** Time before launching a hedged backup request to the next worker (ms). Default: 1100 */
  hedgeDelayMs?: number;
  /** Hard total timeout per AI turn across all attempts/hedges (ms). Default: 4800 */
  hardTimeoutMs?: number;
  /** Maximum concurrent hedged requests per turn. Default: 3 */
  maxHedges?: number;
}

interface PendingJob {
  jobId: string;
  turnId: string;
  matchId: string;
  socketId: string;
  userId: string;
  sentAt: number;
}

interface ActiveTurn {
  turnId: string;
  matchId: string;
  aiSeat: number;
  preferredModelId: string;
  ctx: AiDecisionContext;
  candidates: RegisteredAiWorker[];
  nextIdx: number;
  inFlightJobIds: Set<string>;
  settled: boolean;
  hedgeTimer: ReturnType<typeof setTimeout> | null;
  hardTimer: ReturnType<typeof setTimeout> | null;
  resolve: (action: McrLegalAction | null) => void;
}

export class AiComputeRouter {
  private readonly crypto: ServerAiCryptoBox;
  private readonly sendToSocket: (socketId: string, msg: ServerWsMessage) => boolean;
  private readonly isUserInActiveMatch: (userId: string) => boolean;
  private readonly hedgeDelayMs: number;
  private readonly hardTimeoutMs: number;
  private readonly maxHedges: number;

  private readonly workersBySocket = new Map<string, RegisteredAiWorker>();
  private readonly pendingJobs = new Map<string, PendingJob>();
  private readonly activeTurns = new Map<string, ActiveTurn>();
  private rrCursor = 0;

  constructor(opts: AiComputeRouterOptions) {
    this.crypto = opts.crypto;
    this.sendToSocket = opts.sendToSocket;
    this.isUserInActiveMatch = opts.isUserInActiveMatch ?? (() => false);
    this.hedgeDelayMs = opts.hedgeDelayMs ?? 1_100;
    this.hardTimeoutMs = opts.hardTimeoutMs ?? 4_800;
    this.maxHedges = opts.maxHedges ?? 3;
  }

  registerWorker(params: {
    socketId: string;
    userId: string;
    publicKeySpki: string;
    installedNeuralModels: string[];
    paused?: boolean;
  }): void {
    const spki = String(params.publicKeySpki || '').trim();
    if (spki.length <= 100 || spki.length >= 4096) return;
    const neuralOnly = Array.isArray(params.installedNeuralModels)
      ? params.installedNeuralModels
          .map((id) => String(id || '').trim())
          .filter((id) => id.length > 0 && !id.startsWith('builtin-'))
          .slice(0, 24)
      : [];

    const existing = this.workersBySocket.get(params.socketId);
    const now = Date.now();
    const isResuming = Boolean(existing?.paused && !params.paused);
    this.workersBySocket.set(params.socketId, {
      socketId: params.socketId,
      userId: params.userId,
      publicKeySpki: spki,
      installedNeuralModels: neuralOnly,
      paused: Boolean(params.paused),
      inFlightJobs: existing?.inFlightJobs ?? 0,
      emaLatencyMs: existing?.emaLatencyMs ?? 320,
      // Re-registering or resuming foreground clears stale cooldown penalties
      consecutiveFailures: isResuming || !existing ? 0 : existing.consecutiveFailures,
      cooldownUntil: isResuming || !existing ? 0 : existing.cooldownUntil,
      lastSuccessAt: existing?.lastSuccessAt ?? 0,
      registeredAt: existing?.registeredAt ?? now,
    });
  }

  unregisterSocket(socketId: string): void {
    this.workersBySocket.delete(socketId);
    // Immediately fail over any in-flight jobs on this dead socket (0ms wait!)
    for (const [jobId, job] of Array.from(this.pendingJobs.entries())) {
      if (job.socketId === socketId) {
        this.failJob(jobId, 'socket_closed', false);
      }
    }
  }

  handleWorkerResponse(params: {
    socketId: string;
    userId: string;
    matchId: string;
    jobId: string;
    envelope: SealedCryptoEnvelope;
  }): void {
    const job = this.pendingJobs.get(params.jobId);
    if (!job || job.socketId !== params.socketId || job.userId !== params.userId || job.matchId !== params.matchId) {
      return;
    }

    const turn = this.activeTurns.get(job.turnId);
    const worker = this.workersBySocket.get(job.socketId);
    const rttMs = Math.max(1, Date.now() - job.sentAt);

    this.pendingJobs.delete(params.jobId);
    if (worker) {
      worker.inFlightJobs = Math.max(0, worker.inFlightJobs - 1);
    }
    if (turn) {
      turn.inFlightJobIds.delete(params.jobId);
    }

    if (!turn || turn.settled) {
      // Late arrival from a hedged sibling after another worker already won: still record healthy RTT!
      if (worker) {
        worker.emaLatencyMs = Math.round(worker.emaLatencyMs * 0.7 + rttMs * 0.3);
        worker.consecutiveFailures = 0;
        worker.cooldownUntil = 0;
        worker.lastSuccessAt = Date.now();
      }
      return;
    }

    try {
      const decrypted = this.crypto.unsealWithServerPrivateKey<{
        jobId: string;
        chosen?: McrLegalAction;
        modelId?: string;
      }>(params.envelope);
      if (
        decrypted.jobId === params.jobId &&
        decrypted.chosen &&
        decrypted.modelId &&
        !String(decrypted.modelId).startsWith('builtin-')
      ) {
        if (worker) {
          worker.emaLatencyMs = Math.round(worker.emaLatencyMs * 0.7 + rttMs * 0.3);
          worker.consecutiveFailures = 0;
          worker.cooldownUntil = 0;
          worker.lastSuccessAt = Date.now();
        }
        this.settleTurn(turn, decrypted.chosen);
        return;
      }
    } catch {
      // Tampered or corrupt envelope -> penalize worker and immediately fail over
    }

    this.penalizeWorker(worker, true);
    this.advanceTurnAfterFailure(turn);
  }

  handleWorkerError(params: {
    socketId: string;
    userId: string;
    matchId: string;
    jobId: string;
    reason?: string;
  }): void {
    const job = this.pendingJobs.get(params.jobId);
    if (!job || job.socketId !== params.socketId || job.userId !== params.userId || job.matchId !== params.matchId) {
      return;
    }
    this.failJob(params.jobId, params.reason ?? 'worker_err', true);
  }

  async delegateCompute(params: {
    matchId: string;
    aiSeat: number;
    preferredModelId: string;
    ctx: AiDecisionContext;
    candidateUserIds: string[];
  }): Promise<McrLegalAction | null> {
    const candidates = this.buildOrderedCandidates(params.candidateUserIds, params.preferredModelId);
    if (candidates.length === 0) return null;

    const turnId = randomUUID();
    return new Promise<McrLegalAction | null>((resolve) => {
      const turn: ActiveTurn = {
        turnId,
        matchId: params.matchId,
        aiSeat: params.aiSeat,
        preferredModelId: params.preferredModelId,
        ctx: params.ctx,
        candidates,
        nextIdx: 0,
        inFlightJobIds: new Set(),
        settled: false,
        hedgeTimer: null,
        hardTimer: null,
        resolve,
      };
      this.activeTurns.set(turnId, turn);

      turn.hardTimer = setTimeout(() => {
        if (turn.settled) return;
        // Penalize any workers that stayed silent past the hard deadline
        for (const jid of Array.from(turn.inFlightJobIds)) {
          const j = this.pendingJobs.get(jid);
          if (j) {
            const w = this.workersBySocket.get(j.socketId);
            if (w) {
              w.inFlightJobs = Math.max(0, w.inFlightJobs - 1);
              this.penalizeWorker(w, true);
            }
            this.pendingJobs.delete(jid);
          }
        }
        this.settleTurn(turn, null);
      }, this.hardTimeoutMs);

      this.dispatchNextCandidate(turn);
    });
  }

  getStats(): { total: number; healthy: number; paused: number; inFlight: number } {
    const now = Date.now();
    let total = 0;
    let healthy = 0;
    let paused = 0;
    let inFlight = 0;
    for (const w of this.workersBySocket.values()) {
      if (w.installedNeuralModels.length === 0) continue;
      total++;
      if (w.paused) paused++;
      else if (w.cooldownUntil <= now) healthy++;
      inFlight += w.inFlightJobs;
    }
    return { total, healthy, paused, inFlight };
  }

  dispose(): void {
    for (const turn of this.activeTurns.values()) {
      if (turn.hedgeTimer) clearTimeout(turn.hedgeTimer);
      if (turn.hardTimer) clearTimeout(turn.hardTimer);
      turn.settled = true;
      turn.resolve(null);
    }
    this.activeTurns.clear();
    this.pendingJobs.clear();
    this.workersBySocket.clear();
  }

  private buildOrderedCandidates(
    inMatchUserIds: string[],
    preferredModelId: string,
  ): RegisteredAiWorker[] {
    const now = Date.now();
    const inMatchSet = new Set(inMatchUserIds);
    const rrSeed = this.rrCursor++;

    // Deduplicate to the single best socket per userId so hedging always fans out to a *different* person first
    const bestByUser = new Map<string, RegisteredAiWorker>();
    const allEligibleSockets: RegisteredAiWorker[] = [];

    for (const w of this.workersBySocket.values()) {
      if (w.installedNeuralModels.length === 0) continue;
      allEligibleSockets.push(w);
      const prev = bestByUser.get(w.userId);
      if (!prev || this.socketRankScore(w, preferredModelId, now) < this.socketRankScore(prev, preferredModelId, now)) {
        bestByUser.set(w.userId, w);
      }
    }

    const tier1Healthy: RegisteredAiWorker[] = [];
    const tier1Degraded: RegisteredAiWorker[] = [];
    const tier2IdleHealthy: RegisteredAiWorker[] = [];
    const tier2ActiveHealthy: RegisteredAiWorker[] = [];

    for (const w of bestByUser.values()) {
      const isHealthy = !w.paused && w.cooldownUntil <= now;
      if (inMatchSet.has(w.userId)) {
        if (isHealthy) tier1Healthy.push(w);
        else tier1Degraded.push(w);
      } else if (isHealthy) {
        if (!this.isUserInActiveMatch(w.userId)) tier2IdleHealthy.push(w);
        else tier2ActiveHealthy.push(w);
      }
    }

    const sortTier = (list: RegisteredAiWorker[]): RegisteredAiWorker[] => {
      if (list.length <= 1) return list;
      list.sort(
        (a, b) =>
          this.socketRankScore(a, preferredModelId, now) -
          this.socketRankScore(b, preferredModelId, now),
      );
      // Fair round-robin rotation among equally fast healthy peers (within 180ms of fastest & same exact-model match)
      const bestExact = list[0].installedNeuralModels.includes(preferredModelId);
      const bestLat = list[0].emaLatencyMs;
      let tieCount = 1;
      while (
        tieCount < list.length &&
        list[tieCount].installedNeuralModels.includes(preferredModelId) === bestExact &&
        list[tieCount].inFlightJobs === list[0].inFlightJobs &&
        Math.abs(list[tieCount].emaLatencyMs - bestLat) <= 180
      ) {
        tieCount++;
      }
      if (tieCount > 1) {
        const shift = rrSeed % tieCount;
        const rotated = [...list.slice(shift, tieCount), ...list.slice(0, shift)];
        for (let i = 0; i < tieCount; i++) list[i] = rotated[i];
      }
      return list;
    };

    // Priority order:
    //  1) In-match healthy unpaused humans
    //  2) Global idle connected neural workers (lobby/spectators — zero disruption backup when in-match workers fail/drop!)
    //  3) In-match degraded/paused/cooldown humans (last resort if no healthy worker exists)
    //  4) Other connected active-match neural workers (absolute last resort before heuristic fallback)
    const ordered = [
      ...sortTier(tier1Healthy),
      ...sortTier(tier2IdleHealthy),
      ...sortTier(tier1Degraded),
      ...sortTier(tier2ActiveHealthy),
    ];

    // Append secondary tabs of in-match users only as very last backup
    const chosenSockets = new Set(ordered.map((w) => w.socketId));
    for (const w of allEligibleSockets) {
      if (!chosenSockets.has(w.socketId) && inMatchSet.has(w.userId) && !w.paused && w.cooldownUntil <= now) {
        ordered.push(w);
      }
    }

    return ordered;
  }

  private socketRankScore(w: RegisteredAiWorker, preferredModelId: string, now: number): number {
    let score = 0;
    if (w.paused) score += 100_000;
    if (w.cooldownUntil > now) score += 50_000 + Math.min(30_000, w.cooldownUntil - now);
    if (!w.installedNeuralModels.includes(preferredModelId)) score += 10_000;
    score += w.inFlightJobs * 1_500;
    score += Math.min(4_000, w.emaLatencyMs);
    return score;
  }

  private dispatchNextCandidate(turn: ActiveTurn): void {
    if (turn.settled) return;

    while (turn.nextIdx < turn.candidates.length) {
      const candidate = turn.candidates[turn.nextIdx++];
      const liveWorker = this.workersBySocket.get(candidate.socketId);
      if (!liveWorker) continue;

      const jobId = randomUUID();
      let envelope: SealedCryptoEnvelope;
      try {
        envelope = this.crypto.sealWithPublicKey(liveWorker.publicKeySpki, {
          jobId,
          ctx: turn.ctx,
        });
      } catch {
        this.penalizeWorker(liveWorker, true);
        continue;
      }

      // Register pending job BEFORE sendToSocket so synchronous/ultra-fast responses never race!
      liveWorker.inFlightJobs += 1;
      turn.inFlightJobIds.add(jobId);
      this.pendingJobs.set(jobId, {
        jobId,
        turnId: turn.turnId,
        matchId: turn.matchId,
        socketId: liveWorker.socketId,
        userId: liveWorker.userId,
        sentAt: Date.now(),
      });

      const sent = this.sendToSocket(liveWorker.socketId, {
        type: 'ai_compute_req',
        matchId: turn.matchId,
        jobId,
        aiSeat: turn.aiSeat,
        preferredModelId: turn.preferredModelId,
        envelope,
      });

      if (!sent) {
        this.pendingJobs.delete(jobId);
        turn.inFlightJobIds.delete(jobId);
        liveWorker.inFlightJobs = Math.max(0, liveWorker.inFlightJobs - 1);
        this.workersBySocket.delete(liveWorker.socketId);
        continue;
      }

      if (!turn.settled) {
        this.scheduleHedgeIfNeeded(turn);
      }
      return;
    }

    // No more candidates left to dispatch: if nothing is in-flight either, settle immediately as null!
    if (turn.inFlightJobIds.size === 0) {
      this.settleTurn(turn, null);
    }
  }

  private scheduleHedgeIfNeeded(turn: ActiveTurn): void {
    if (turn.settled) return;
    if (turn.hedgeTimer) {
      clearTimeout(turn.hedgeTimer);
      turn.hedgeTimer = null;
    }
    if (turn.nextIdx >= turn.candidates.length) return;
    if (turn.inFlightJobIds.size >= this.maxHedges) return;

    turn.hedgeTimer = setTimeout(() => {
      turn.hedgeTimer = null;
      if (turn.settled) return;
      this.dispatchNextCandidate(turn);
    }, this.hedgeDelayMs);
  }

  private failJob(jobId: string, _reason: string, penalize: boolean): void {
    const job = this.pendingJobs.get(jobId);
    if (!job) return;
    this.pendingJobs.delete(jobId);

    const worker = this.workersBySocket.get(job.socketId);
    if (worker) {
      worker.inFlightJobs = Math.max(0, worker.inFlightJobs - 1);
      if (penalize) this.penalizeWorker(worker, true);
    }

    const turn = this.activeTurns.get(job.turnId);
    if (!turn || turn.settled) return;
    turn.inFlightJobIds.delete(jobId);
    this.advanceTurnAfterFailure(turn);
  }

  private advanceTurnAfterFailure(turn: ActiveTurn): void {
    if (turn.settled) return;
    if (turn.nextIdx < turn.candidates.length) {
      // Immediately fail over to the next candidate without waiting for hedgeDelayMs!
      if (turn.hedgeTimer) {
        clearTimeout(turn.hedgeTimer);
        turn.hedgeTimer = null;
      }
      this.dispatchNextCandidate(turn);
      return;
    }
    if (turn.inFlightJobIds.size === 0) {
      this.settleTurn(turn, null);
    }
  }

  private penalizeWorker(worker: RegisteredAiWorker | undefined, applyCooldown: boolean): void {
    if (!worker) return;
    worker.consecutiveFailures = Math.min(6, worker.consecutiveFailures + 1);
    if (applyCooldown) {
      // Exponential backoff: 20s -> 45s -> 120s -> 240s
      const backoffMs =
        worker.consecutiveFailures === 1
          ? 20_000
          : worker.consecutiveFailures === 2
            ? 45_000
            : worker.consecutiveFailures === 3
              ? 120_000
              : 240_000;
      worker.cooldownUntil = Date.now() + backoffMs;
    }
  }

  private settleTurn(turn: ActiveTurn, action: McrLegalAction | null): void {
    if (turn.settled) return;
    turn.settled = true;
    if (turn.hedgeTimer) {
      clearTimeout(turn.hedgeTimer);
      turn.hedgeTimer = null;
    }
    if (turn.hardTimer) {
      clearTimeout(turn.hardTimer);
      turn.hardTimer = null;
    }
    this.activeTurns.delete(turn.turnId);
    turn.resolve(action);
  }
}
