/**
 * Single-Pool Rating-Based Matchmaker (`OnlineMatchmaker`).
 *
 * Design highlights:
 *  - No fragmented Bronze/Silver/Gold rooms: single unified rating pool for fast matching.
 *  - Supports multi-length opt-in (`full` > `half` > `east` priority, favoring official 16-round Full).
 *  - Expanding rating window: 0-20s ±150R -> 20-45s ±300R -> 45-75s ±500R -> 75s+ unrestricted.
 *  - 15-second Ready Check before match launch to prevent AFK-from-turn-1 matches.
 *  - 2-Minute (120s) Unanimous-Consent AI Fill: after 120s waiting, offers queued humans
 *    to fill empty seats with server AI at attenuated rating scale (70% / 45% / 25%).
 *  - Also handles isolated Tournament matchmaking queues via `tournamentId`.
 */

import { randomUUID } from 'node:crypto';
import type { MatchLength } from '../../../src/mcr/mcrGame.ts';
import type { OnlineUserProfile, ServerWsMessage } from '../../../src/online/protocol.ts';
import type { OnlineMatchMode } from '../../../src/session/types.ts';
import { AI_FILL_MULTIPLIER } from '../rating/ratingEngine.ts';

export const MATCH_LENGTH_PRIORITY: readonly MatchLength[] = ['full', 'half', 'east'];

export interface MatchmakerConfig {
  /** Wait duration before offering unanimous AI fill (ms). Default: 120_000 (2 minutes) */
  aiFillWaitMs: number;
  /** Ready check timeout (ms). Default: 15_000 */
  readyCheckTimeoutMs: number;
  /** AI fill offer timeout (ms). Default: 15_000 */
  aiFillOfferTimeoutMs: number;
  /** Cooldown applied when a player declines/misses Ready Check (ms). Default: 30_000 */
  readyDeclineCooldownMs: number;
  /** Tick interval (ms). Default: 1_000 */
  tickIntervalMs: number;
}

export const DEFAULT_MATCHMAKER_CONFIG: MatchmakerConfig = {
  aiFillWaitMs: 120_000, // 2 minutes (user requested!)
  readyCheckTimeoutMs: 15_000,
  aiFillOfferTimeoutMs: 15_000,
  readyDeclineCooldownMs: 30_000,
  tickIntervalMs: 1_000,
};

interface QueueEntry {
  user: OnlineUserProfile;
  lengths: Set<MatchLength>;
  tournamentId: string | null;
  joinedAt: number;
  nextAiOfferAt: number;
}

interface PendingProposal {
  proposalId: string;
  kind: 'ready_check' | 'ai_fill';
  mode: OnlineMatchMode;
  tournamentId: string | null;
  matchLength: MatchLength;
  entries: QueueEntry[];
  aiCount: number;
  accepted: Set<string>;
  declined: Set<string>;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
}

export interface MatchStartRequest {
  mode: OnlineMatchMode;
  tournamentId: string | null;
  matchLength: MatchLength;
  humans: OnlineUserProfile[];
  aiCount: number;
}

export interface MatchmakerCallbacks {
  sendToUser: (userId: string, msg: ServerWsMessage) => void;
  onStartMatch: (req: MatchStartRequest) => void;
  isUserInActiveMatch: (userId: string) => boolean;
}

export function getRatingWindowForElapsedMs(elapsedMs: number): number | null {
  if (elapsedMs < 20_000) return 150;
  if (elapsedMs < 45_000) return 300;
  if (elapsedMs < 75_000) return 500;
  return null; // unrestricted
}

export class OnlineMatchmaker {
  readonly config: MatchmakerConfig;
  private readonly cb: MatchmakerCallbacks;
  private queue = new Map<string, QueueEntry>();
  private proposals = new Map<string, PendingProposal>();
  private userToProposal = new Map<string, string>();
  private readyCooldownUntil = new Map<string, number>();
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private nowFn: () => number;

  constructor(
    cb: MatchmakerCallbacks,
    config?: Partial<MatchmakerConfig>,
    options?: { nowFn?: () => number; autoStartTicker?: boolean },
  ) {
    this.cb = cb;
    this.config = { ...DEFAULT_MATCHMAKER_CONFIG, ...config };
    this.nowFn = options?.nowFn ?? (() => Date.now());
    if (options?.autoStartTicker !== false) {
      this.tickTimer = setInterval(() => this.tick(), this.config.tickIntervalMs);
    }
  }

  getQueueCounts(): Record<MatchLength, number> {
    const counts: Record<MatchLength, number> = { one_round: 0, east: 0, half: 0, full: 0 };
    for (const entry of this.queue.values()) {
      if (entry.tournamentId) continue;
      for (const len of entry.lengths) counts[len]++;
    }
    return counts;
  }

  getTournamentQueueCount(tournamentId: string): number {
    let n = 0;
    for (const entry of this.queue.values()) {
      if (entry.tournamentId === tournamentId) n++;
    }
    return n;
  }

  isUserQueued(userId: string): boolean {
    return this.queue.has(userId) || this.userToProposal.has(userId);
  }

  enqueue(
    user: OnlineUserProfile,
    requestedLengths: MatchLength[],
    tournamentId?: string | null,
  ): { ok: true } | { ok: false; error: string } {
    const now = this.nowFn();
    if (this.cb.isUserInActiveMatch(user.id)) {
      return { ok: false, error: '이미 진행 중인 온라인 대국이 있어요. 먼저 대국에 복귀해 주세요.' };
    }
    if (user.matchBanUntil > now) {
      const mins = Math.ceil((user.matchBanUntil - now) / 60_000);
      return { ok: false, error: `이탈 페널티로 인해 ${mins}분 동안 단위전 매칭이 제한되어 있어요.` };
    }
    const cd = this.readyCooldownUntil.get(user.id) ?? 0;
    if (cd > now) {
      const secs = Math.ceil((cd - now) / 1000);
      return { ok: false, error: `매칭 미수락으로 인해 ${secs}초 후 다시 매칭할 수 있어요.` };
    }
    if (this.userToProposal.has(user.id)) {
      return { ok: false, error: '현재 매칭 수락 확인이 진행 중이에요.' };
    }

    const validLengths = requestedLengths.filter(
      (l): l is MatchLength => l === 'full' || l === 'half' || l === 'east',
    );
    const finalLengths: MatchLength[] = validLengths.length > 0 ? validLengths : ['full'];

    const entry: QueueEntry = {
      user,
      lengths: new Set(finalLengths),
      tournamentId: tournamentId ?? null,
      joinedAt: now,
      nextAiOfferAt: now + this.config.aiFillWaitMs,
    };
    this.queue.set(user.id, entry);
    this.emitQueueState(entry, now);
    this.tick();
    return { ok: true };
  }

  dequeue(userId: string): void {
    const removed = this.queue.delete(userId);
    if (removed) {
      this.cb.sendToUser(userId, { type: 'queue_state', inQueue: false, lengths: [] });
    }
    // If inside a proposal, treat disconnect/dequeue as decline
    const propId = this.userToProposal.get(userId);
    if (propId) {
      this.handleProposalReply(userId, propId, false);
    }
  }

  handleProposalReply(userId: string, proposalId: string, accept: boolean): void {
    const prop = this.proposals.get(proposalId);
    if (!prop) return;
    if (!prop.entries.some((e) => e.user.id === userId)) return;

    if (accept) {
      prop.accepted.add(userId);
      // Broadcast updated acceptance count
      const now = this.nowFn();
      for (const e of prop.entries) {
        if (prop.kind === 'ready_check') {
          this.cb.sendToUser(e.user.id, {
            type: 'ready_check',
            proposalId: prop.proposalId,
            matchLength: prop.matchLength,
            mode: prop.mode,
            expiresAt: prop.expiresAt,
            serverNow: now,
            acceptedCount: prop.accepted.size,
            totalHumans: prop.entries.length,
          });
        } else {
          this.cb.sendToUser(e.user.id, {
            type: 'ai_fill_offer',
            proposalId: prop.proposalId,
            matchLength: prop.matchLength,
            humanCount: prop.entries.length,
            aiCount: prop.aiCount,
            ratingScalePct: Math.round((AI_FILL_MULTIPLIER[prop.entries.length] ?? 0) * 100),
            expiresAt: prop.expiresAt,
            serverNow: now,
            acceptedCount: prop.accepted.size,
          });
        }
      }
      if (prop.accepted.size >= prop.entries.length) {
        this.finalizeProposalSuccess(prop);
      }
    } else {
      prop.declined.add(userId);
      this.finalizeProposalFailed(prop);
    }
  }

  /** Periodic matching sweep (also callable synchronously in unit tests) */
  tick(): void {
    const now = this.nowFn();

    // 1. Try 4-human matches first (Ranked prioritized: full -> half -> east, plus tournaments)
    this.tryMatchFourHumans(now);

    // 2. Check 2-minute (120s) unanimous-consent AI fill offers (Ranked only; tournaments stay pure human)
    this.tryOfferAiFill(now);

    // 3. Emit lightweight queue heartbeat updates to waiting players
    for (const entry of this.queue.values()) {
      this.emitQueueState(entry, now);
    }
  }

  private tryMatchFourHumans(now: number): void {
    // Group queued entries by tournamentId (null = standard ranked)
    const buckets = new Map<string, QueueEntry[]>();
    for (const entry of this.queue.values()) {
      const key = entry.tournamentId ?? '__ranked__';
      const arr = buckets.get(key) ?? [];
      arr.push(entry);
      buckets.set(key, arr);
    }

    for (const [bucketKey, allEntries] of buckets.entries()) {
      if (allEntries.length < 4) continue;
      const tournamentId = bucketKey === '__ranked__' ? null : bucketKey;

      // Prioritize official Full (16 rounds) -> Half (8) -> East (4)
      for (const length of MATCH_LENGTH_PRIORITY) {
        let matchedOne = true;
        while (matchedOne) {
          matchedOne = false;
          const eligible = allEntries
            .filter((e) => this.queue.has(e.user.id) && e.lengths.has(length))
            .sort((a, b) => a.joinedAt - b.joinedAt); // Longest-waiting anchor first
          if (eligible.length < 4) break;

          const group = this.findBestFourGroup(eligible, now);
          if (!group) break;

          matchedOne = true;
          this.createProposal({
            kind: 'ready_check',
            mode: tournamentId ? 'tournament' : 'ranked',
            tournamentId,
            matchLength: length,
            entries: group,
            aiCount: 0,
            now,
          });
        }
      }
    }
  }

  private findBestFourGroup(eligible: QueueEntry[], now: number): QueueEntry[] | null {
    // Sort by rating for tightest spread while checking expanding-window compatibility
    for (let anchorIdx = 0; anchorIdx < eligible.length; anchorIdx++) {
      const anchor = eligible[anchorIdx];
      const anchorWin = getRatingWindowForElapsedMs(now - anchor.joinedAt);

      const compatible = eligible.filter((cand) => {
        if (cand.user.id === anchor.user.id) return true;
        const candWin = getRatingWindowForElapsedMs(now - cand.joinedAt);
        // Use the wider of the two players' windows so long-waiting players can bridge
        if (anchorWin === null || candWin === null) return true;
        const effWin = Math.max(anchorWin, candWin);
        return Math.abs(cand.user.rating - anchor.user.rating) <= effWin;
      });

      if (compatible.length < 4) continue;

      // Pick the 3 closest-rated companions to anchor
      const companions = compatible
        .filter((c) => c.user.id !== anchor.user.id)
        .sort(
          (a, b) =>
            Math.abs(a.user.rating - anchor.user.rating) - Math.abs(b.user.rating - anchor.user.rating),
        )
        .slice(0, 3);

      return [anchor, ...companions];
    }
    return null;
  }

  private tryOfferAiFill(now: number): void {
    const overdue = Array.from(this.queue.values())
      .filter((e) => !e.tournamentId && now >= e.nextAiOfferAt)
      .sort((a, b) => a.joinedAt - b.joinedAt);
    if (overdue.length === 0) return;

    for (const anchor of overdue) {
      if (!this.queue.has(anchor.user.id)) continue;
      // Pick anchor's highest-priority opted-in length (full > half > east)
      const chosenLength =
        MATCH_LENGTH_PRIORITY.find((l) => anchor.lengths.has(l)) ?? 'full';

      // Include up to 2 other humans waiting for the same length (prefer those also waiting >= 30s)
      const companions = Array.from(this.queue.values())
        .filter(
          (e) =>
            !e.tournamentId &&
            e.user.id !== anchor.user.id &&
            e.lengths.has(chosenLength) &&
            now - e.joinedAt >= 15_000,
        )
        .sort((a, b) => a.joinedAt - b.joinedAt)
        .slice(0, 2);

      const group = [anchor, ...companions];
      const aiCount = 4 - group.length;
      if (aiCount <= 0) continue;

      this.createProposal({
        kind: 'ai_fill',
        mode: 'ranked',
        tournamentId: null,
        matchLength: chosenLength,
        entries: group,
        aiCount,
        now,
      });
    }
  }

  private createProposal(params: {
    kind: 'ready_check' | 'ai_fill';
    mode: OnlineMatchMode;
    tournamentId: string | null;
    matchLength: MatchLength;
    entries: QueueEntry[];
    aiCount: number;
    now: number;
  }): void {
    const proposalId = randomUUID();
    const timeoutMs =
      params.kind === 'ready_check'
        ? this.config.readyCheckTimeoutMs
        : this.config.aiFillOfferTimeoutMs;
    const expiresAt = params.now + timeoutMs;

    for (const e of params.entries) {
      this.queue.delete(e.user.id);
      this.userToProposal.set(e.user.id, proposalId);
    }

    const timer = setTimeout(() => {
      const p = this.proposals.get(proposalId);
      if (p) this.finalizeProposalFailed(p);
    }, timeoutMs);

    const prop: PendingProposal = {
      proposalId,
      kind: params.kind,
      mode: params.mode,
      tournamentId: params.tournamentId,
      matchLength: params.matchLength,
      entries: params.entries,
      aiCount: params.aiCount,
      accepted: new Set(),
      declined: new Set(),
      expiresAt,
      timer,
    };
    this.proposals.set(proposalId, prop);

    for (const e of params.entries) {
      if (params.kind === 'ready_check') {
        this.cb.sendToUser(e.user.id, {
          type: 'ready_check',
          proposalId,
          matchLength: params.matchLength,
          mode: params.mode,
          expiresAt,
          serverNow: params.now,
          acceptedCount: 0,
          totalHumans: params.entries.length,
        });
      } else {
        this.cb.sendToUser(e.user.id, {
          type: 'ai_fill_offer',
          proposalId,
          matchLength: params.matchLength,
          humanCount: params.entries.length,
          aiCount: params.aiCount,
          ratingScalePct: Math.round((AI_FILL_MULTIPLIER[params.entries.length] ?? 0) * 100),
          expiresAt,
          serverNow: params.now,
          acceptedCount: 0,
        });
      }
    }
  }

  private finalizeProposalSuccess(prop: PendingProposal): void {
    clearTimeout(prop.timer);
    this.proposals.delete(prop.proposalId);
    for (const e of prop.entries) {
      this.userToProposal.delete(e.user.id);
      this.cb.sendToUser(e.user.id, { type: 'queue_state', inQueue: false, lengths: [] });
    }
    this.cb.onStartMatch({
      mode: prop.mode,
      tournamentId: prop.tournamentId,
      matchLength: prop.matchLength,
      humans: prop.entries.map((e) => e.user),
      aiCount: prop.aiCount,
    });
  }

  private finalizeProposalFailed(prop: PendingProposal): void {
    clearTimeout(prop.timer);
    if (!this.proposals.delete(prop.proposalId)) return;
    const now = this.nowFn();

    for (const e of prop.entries) {
      this.userToProposal.delete(e.user.id);
      if (prop.kind === 'ready_check') {
        const didAccept = prop.accepted.has(e.user.id);
        if (didAccept) {
          // Priority requeue preserving original joinedAt
          this.queue.set(e.user.id, e);
          this.emitQueueState(e, now);
        } else {
          // Declined or timed out Ready Check -> remove from queue + 30s cooldown
          this.readyCooldownUntil.set(e.user.id, now + this.config.readyDeclineCooldownMs);
          this.cb.sendToUser(e.user.id, { type: 'queue_state', inQueue: false, lengths: [] });
          this.cb.sendToUser(e.user.id, {
            type: 'error',
            code: 'READY_CHECK_MISSED',
            message: '매칭 수락 시간이 초과되어 대기열에서 제외되었어요.',
          });
        }
      } else {
        // AI fill offer rejected/expired: everyone stays in queue, next offer deferred by another 2 minutes!
        e.nextAiOfferAt = now + this.config.aiFillWaitMs;
        this.queue.set(e.user.id, e);
        this.emitQueueState(e, now);
      }
    }
  }

  private emitQueueState(entry: QueueEntry, now: number): void {
    const elapsedMs = Math.max(0, now - entry.joinedAt);
    this.cb.sendToUser(entry.user.id, {
      type: 'queue_state',
      inQueue: true,
      lengths: Array.from(entry.lengths),
      joinedAt: entry.joinedAt,
      elapsedSec: Math.floor(elapsedMs / 1000),
      estimatedWaitSec: Math.max(5, Math.round((this.config.aiFillWaitMs - elapsedMs) / 1000)),
      currentWindowR: getRatingWindowForElapsedMs(elapsedMs),
      tournamentId: entry.tournamentId ?? undefined,
    });
  }

  dispose(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    for (const p of this.proposals.values()) clearTimeout(p.timer);
    this.proposals.clear();
    this.queue.clear();
    this.userToProposal.clear();
  }
}
