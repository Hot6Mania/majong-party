/**
 * Zero-Leak 10-Minute Delayed Spectating Relay (`SpectatorRelay`).
 *
 * Security & traffic invariants:
 *  - Ranked & Tournament matches strictly enforce `delayMs = 600_000` (10 minutes).
 *  - Spectators NEVER read live unmasked room state; they ONLY receive canonical events
 *    whose `serverTs <= now - delayMs`.
 *  - When `now < match.startedAt + delayMs`, spectators receive a countdown (`spectate_waiting`).
 *  - Fan-out efficiency: newly unlocked events are collected once per room per tick
 *    and broadcast to all subscribed spectators.
 */

import type {
  CanonicalMatchEvent,
  ServerWsMessage,
  SpectateMatchSummary,
} from '../../../src/online/protocol.ts';
import type { OnlineMatchRoom } from './onlineMatchRoom.ts';

interface SpectatorRoomState {
  room: OnlineMatchRoom;
  /** userId -> last delivered canonical event seq (0 = still waiting / not initialized) */
  subscribers: Map<string, number>;
  /** Keep finished matches spectatable until their 10-minute delayed tail finishes draining */
  finishedAt: number | null;
}

export class SpectatorRelay {
  private rooms = new Map<string, SpectatorRoomState>();
  private userToMatch = new Map<string, string>();
  private readonly sendToUser: (userId: string, msg: ServerWsMessage) => void;
  private readonly nowFn: () => number;
  private tickTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    sendToUser: (userId: string, msg: ServerWsMessage) => void,
    options?: { nowFn?: () => number; tickIntervalMs?: number; autoStartTicker?: boolean },
  ) {
    this.sendToUser = sendToUser;
    this.nowFn = options?.nowFn ?? (() => Date.now());
    if (options?.autoStartTicker !== false) {
      this.tickTimer = setInterval(() => this.tick(), options?.tickIntervalMs ?? 1_000);
    }
  }

  registerMatch(room: OnlineMatchRoom): void {
    this.rooms.set(room.matchId, {
      room,
      subscribers: new Map(),
      finishedAt: null,
    });
  }

  markMatchFinished(matchId: string): void {
    const st = this.rooms.get(matchId);
    if (st) st.finishedAt = this.nowFn();
  }

  unregisterMatch(matchId: string): void {
    const st = this.rooms.get(matchId);
    if (!st) return;
    for (const uid of st.subscribers.keys()) {
      this.userToMatch.delete(uid);
    }
    this.rooms.delete(matchId);
  }

  getSpectatorCount(matchId: string): number {
    return this.rooms.get(matchId)?.subscribers.size ?? 0;
  }

  listSpectatableMatches(): SpectateMatchSummary[] {
    const out: SpectateMatchSummary[] = [];
    for (const st of this.rooms.values()) {
      const sum = st.room.getSummaryForSpectatorList();
      sum.spectatorCount = st.subscribers.size;
      out.push(sum);
    }
    return out.sort((a, b) => b.avgRating - a.avgRating || b.startedAt - a.startedAt);
  }

  subscribe(userId: string, matchId: string): { ok: true } | { ok: false; error: string } {
    this.unsubscribe(userId);
    const st = this.rooms.get(matchId);
    if (!st) {
      return { ok: false, error: '관전 가능한 대국을 찾을 수 없어요.' };
    }
    // Players in the match cannot spectate their own match
    if (st.room.getPlayerIdxByUserId(userId) >= 0) {
      return { ok: false, error: '본인이 참가 중인 대국은 관전할 수 없어요.' };
    }

    st.subscribers.set(userId, 0);
    this.userToMatch.set(userId, matchId);
    this.pushStateForSubscriber(st, userId, true);
    return { ok: true };
  }

  unsubscribe(userId: string): void {
    const matchId = this.userToMatch.get(userId);
    if (!matchId) return;
    this.userToMatch.delete(userId);
    const st = this.rooms.get(matchId);
    if (st) st.subscribers.delete(userId);
  }

  /** Periodic delivery tick (also callable synchronously in tests) */
  tick(): void {
    const now = this.nowFn();
    for (const [matchId, st] of this.rooms.entries()) {
      const delayMs = st.room.spectateDelaySec * 1000;
      const cutoffTs = now - delayMs;

      for (const [userId, lastSeq] of st.subscribers.entries()) {
        this.pushStateForSubscriber(st, userId, lastSeq === 0, now, cutoffTs);
      }

      // Clean up finished matches once their full delayed tail has drained (+ 60s grace)
      if (st.finishedAt !== null && now > st.finishedAt + delayMs + 60_000 && st.subscribers.size === 0) {
        this.rooms.delete(matchId);
      }
    }
  }

  private pushStateForSubscriber(
    st: SpectatorRoomState,
    userId: string,
    isInit: boolean,
    now = this.nowFn(),
    cutoffTs?: number,
  ): void {
    const delayMs = st.room.spectateDelaySec * 1000;
    const effCutoff = cutoffTs ?? now - delayMs;
    const availableAt = st.room.getSpectateAvailableAt();

    if (now < availableAt) {
      // Strictly enforce delay: zero events sent until delay has elapsed!
      if (isInit || Math.floor(now / 1000) % 5 === 0) {
        this.sendToUser(userId, {
          type: 'spectate_waiting',
          matchId: st.room.matchId,
          availableAt,
          serverNow: now,
          spectateDelaySec: st.room.spectateDelaySec,
          spectatorCount: st.subscribers.size,
        });
      }
      return;
    }

    const lastSeq = st.subscribers.get(userId) ?? 0;
    const unlocked: CanonicalMatchEvent[] = [];
    for (const ev of st.room.canonicalEvents) {
      if (ev.seq <= lastSeq) continue;
      if (ev.serverTs > effCutoff) break; // Strict anti-ghosting barrier!
      unlocked.push(ev);
    }

    if (lastSeq === 0) {
      if (unlocked.length === 0) {
        // Never leave a newly-subscribed spectator silently frozen on an empty placeholder!
        if (isInit || Math.floor(now / 1000) % 5 === 0) {
          this.sendToUser(userId, {
            type: 'spectate_waiting',
            matchId: st.room.matchId,
            availableAt: Math.max(availableAt, now + 2_000),
            serverNow: now,
            spectateDelaySec: st.room.spectateDelaySec,
            spectatorCount: st.subscribers.size,
          });
        }
        return;
      }
      st.subscribers.set(userId, unlocked[unlocked.length - 1].seq);
      this.sendToUser(userId, {
        type: 'spectate_init',
        matchId: st.room.matchId,
        mode: st.room.mode,
        spectateDelaySec: st.room.spectateDelaySec,
        spectatorCount: st.subscribers.size,
        events: unlocked,
        serverNow: now,
      });
    } else if (unlocked.length > 0) {
      st.subscribers.set(userId, unlocked[unlocked.length - 1].seq);
      this.sendToUser(userId, {
        type: 'spectate_events',
        matchId: st.room.matchId,
        events: unlocked,
        spectatorCount: st.subscribers.size,
        serverNow: now,
      });
    }
  }

  dispose(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.rooms.clear();
    this.userToMatch.clear();
  }
}
