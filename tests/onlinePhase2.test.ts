import { describe, expect, it } from 'vitest';
import {
  OnlineMatchmaker,
  type MatchStartRequest,
  getRatingWindowForElapsedMs,
} from '../server/src/game/matchmaker.ts';
import { OnlineMatchRoom, type OnlineRoomPlayerMeta } from '../server/src/game/onlineMatchRoom.ts';
import { SpectatorRelay } from '../server/src/game/spectatorRelay.ts';
import { FriendRoomManager } from '../server/src/rooms/friendRoomManager.ts';
import type { OnlineUserProfile, ServerWsMessage } from '../src/online/protocol.ts';

function makeUser(id: string, rating = 1500, nickname = `유저_${id}`): OnlineUserProfile {
  return {
    id,
    friendCode: `JK-${id.padStart(6, '0')}`,
    nickname,
    nicknameTag: '1001',
    displayName: `${nickname}#1001`,
    avatarVoiceId: 'zundamon',
    titleId: 'novice',
    seasonId: 'S0',
    seasonLabel: '시즌 0 · 프리시즌',
    isGuest: true,
    linkedProviders: [],
    rating,
    peakRating: rating,
    tierCode: 'silver_2',
    rankedGames: 10,
    fullGames: 10,
    rankCounts: [3, 3, 2, 2],
    abandonCount: 0,
    matchBanUntil: 0,
    nicknameNextChangeAt: 0,
    activeMatchId: null,
  };
}

describe('Phase 2: Single-Pool Rating Matchmaker (일장전 우선 · 15s Ready Check · 2분 AI 보충 동의)', () => {
  it('expands rating window over time and prioritizes official full(16) match on multi-queue', () => {
    expect(getRatingWindowForElapsedMs(5_000)).toBe(150);
    expect(getRatingWindowForElapsedMs(30_000)).toBe(300);
    expect(getRatingWindowForElapsedMs(60_000)).toBe(500);
    expect(getRatingWindowForElapsedMs(80_000)).toBeNull();

    let now = 1_000_000;
    const msgs = new Map<string, ServerWsMessage[]>();
    const started: MatchStartRequest[] = [];
    const mm = new OnlineMatchmaker(
      {
        sendToUser: (uid, msg) => {
          const arr = msgs.get(uid) ?? [];
          arr.push(msg);
          msgs.set(uid, arr);
        },
        onStartMatch: (req) => started.push(req),
        isUserInActiveMatch: () => false,
      },
      { aiFillWaitMs: 120_000, readyCheckTimeoutMs: 15_000 },
      { nowFn: () => now, autoStartTicker: false },
    );

    // 4 players all select both full & east -> MUST match as `full` (일장전 우선!)
    for (const id of ['1', '2', '3', '4']) {
      expect(mm.enqueue(makeUser(id, 1520), ['east', 'full']).ok).toBe(true);
    }

    const readyMsg = msgs.get('1')?.find((m) => m.type === 'ready_check');
    expect(readyMsg).toBeDefined();
    if (!readyMsg || readyMsg.type !== 'ready_check') return;
    expect(readyMsg.matchLength).toBe('full');

    for (const id of ['1', '2', '3', '4']) {
      mm.handleProposalReply(id, readyMsg.proposalId, true);
    }
    expect(started.length).toBe(1);
    expect(started[0].matchLength).toBe('full');
    expect(started[0].aiCount).toBe(0);

    mm.dispose();
  });

  it('requeues accepting players and applies cooldown to decliner on Ready Check', () => {
    let now = 2_000_000;
    const msgs = new Map<string, ServerWsMessage[]>();
    const mm = new OnlineMatchmaker(
      {
        sendToUser: (uid, msg) => {
          const arr = msgs.get(uid) ?? [];
          arr.push(msg);
          msgs.set(uid, arr);
        },
        onStartMatch: () => {},
        isUserInActiveMatch: () => false,
      },
      { readyDeclineCooldownMs: 30_000 },
      { nowFn: () => now, autoStartTicker: false },
    );

    for (const id of ['1', '2', '3', '4']) mm.enqueue(makeUser(id, 1500), ['full']);
    const rc = msgs.get('1')!.find((m) => m.type === 'ready_check')!;
    if (rc.type !== 'ready_check') return;

    mm.handleProposalReply('1', rc.proposalId, true);
    mm.handleProposalReply('2', rc.proposalId, true);
    mm.handleProposalReply('3', rc.proposalId, true);
    mm.handleProposalReply('4', rc.proposalId, false); // Declines!

    // 1, 2, 3 remain queued; 4 is removed and blocked by 30s cooldown
    expect(mm.isUserQueued('1')).toBe(true);
    expect(mm.isUserQueued('2')).toBe(true);
    expect(mm.isUserQueued('3')).toBe(true);
    expect(mm.isUserQueued('4')).toBe(false);
    expect(mm.enqueue(makeUser('4', 1500), ['full']).ok).toBe(false);

    mm.dispose();
  });

  it('offers AI fill ONLY after 2 minutes (120s), launches on unanimous accept, and keeps queuing if anyone declines', () => {
    let now = 5_000_000;
    const msgs = new Map<string, ServerWsMessage[]>();
    const started: MatchStartRequest[] = [];
    const mm = new OnlineMatchmaker(
      {
        sendToUser: (uid, msg) => {
          const arr = msgs.get(uid) ?? [];
          arr.push(msg);
          msgs.set(uid, arr);
        },
        onStartMatch: (req) => started.push(req),
        isUserInActiveMatch: () => false,
      },
      { aiFillWaitMs: 120_000 },
      { nowFn: () => now, autoStartTicker: false },
    );

    mm.enqueue(makeUser('1', 1500), ['full']);
    now += 20_000;
    mm.enqueue(makeUser('2', 1530), ['full']);

    // At 115s (< 2 minutes): NO AI fill offer yet!
    now = 5_000_000 + 115_000;
    mm.tick();
    expect(msgs.get('1')?.some((m) => m.type === 'ai_fill_offer')).toBe(false);

    // At 120s (2 minutes): AI fill offer sent to both queued players!
    now = 5_000_000 + 120_000;
    mm.tick();
    const offer1 = msgs.get('1')?.find((m) => m.type === 'ai_fill_offer');
    expect(offer1).toBeDefined();
    if (!offer1 || offer1.type !== 'ai_fill_offer') return;
    expect(offer1.humanCount).toBe(2);
    expect(offer1.aiCount).toBe(2);
    expect(offer1.ratingScalePct).toBe(45);

    // Player 2 declines -> both stay in queue, no match started!
    mm.handleProposalReply('1', offer1.proposalId, true);
    mm.handleProposalReply('2', offer1.proposalId, false);
    expect(started.length).toBe(0);
    expect(mm.isUserQueued('1')).toBe(true);
    expect(mm.isUserQueued('2')).toBe(true);

    // Another 2 minutes later -> re-offered, both accept -> match launches with 2 AI!
    now += 120_000;
    mm.tick();
    const offer2 = [...(msgs.get('1') ?? [])].reverse().find((m) => m.type === 'ai_fill_offer');
    expect(offer2).toBeDefined();
    if (!offer2 || offer2.type !== 'ai_fill_offer') return;
    mm.handleProposalReply('1', offer2.proposalId, true);
    mm.handleProposalReply('2', offer2.proposalId, true);
    expect(started.length).toBe(1);
    expect(started[0].humans.length).toBe(2);
    expect(started[0].aiCount).toBe(2);

    mm.dispose();
  });
});

describe('Phase 2: Friend Room Manager (`우인전`)', () => {
  it('creates 6-char room, joins friends, fills empty slots with AI, and starts match', () => {
    const launched: string[] = [];
    const mgr = new FriendRoomManager({
      sendToUser: () => {},
      onStartRoomMatch: ({ room }) => {
        launched.push(room.roomCode);
        return `FR-${room.roomCode}`;
      },
    });

    const host = makeUser('1', 1600, '방장');
    const guest = makeUser('2', 1550, '친구');
    const created = mgr.createRoom(host, {
      title: '주말 국표 우인전',
      isPublic: true,
      matchLength: 'half',
      timeBaseSec: 5,
      timeBankSec: 20,
      spectateDelaySec: 180,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const code = created.room.roomCode;
    expect(code).toMatch(/^[A-Z2-9]{6}$/);
    expect(mgr.listPublicRooms().length).toBe(1);

    const joined = mgr.joinRoom(guest, code);
    expect(joined.ok).toBe(true);
    expect(mgr.setSlotAi(host.id, 2, 'builtin-tactical').ok).toBe(true);
    expect(mgr.setSlotAi(host.id, 3, 'builtin-aggressive').ok).toBe(true);

    // Guest not ready -> start blocked
    expect(mgr.startMatch(host.id).ok).toBe(false);
    mgr.toggleReady(guest.id, true);
    const startRes = mgr.startMatch(host.id);
    expect(startRes.ok).toBe(true);
    expect(launched).toEqual([code]);
  });
});

describe('Phase 2: Zero-Leak 10-Minute Delayed Spectating Relay', () => {
  it('strictly blocks all events until 10 minutes (600s) have elapsed, then delivers only events <= now - 600s', () => {
    const players: [
      OnlineRoomPlayerMeta,
      OnlineRoomPlayerMeta,
      OnlineRoomPlayerMeta,
      OnlineRoomPlayerMeta,
    ] = [0, 1, 2, 3].map((idx) => ({
      playerIdx: idx,
      userId: `u${idx}`,
      name: `P${idx + 1}`,
      voiceId: 'zundamon',
      isHuman: true,
      rating: 1500,
      tierCode: 'silver_2' as const,
      rankedGames: 5,
    })) as any;

    const room = new OnlineMatchRoom({
      matchId: 'SPEC-TEST-1',
      mode: 'ranked',
      matchLength: 'full',
      spectateDelaySec: 600,
      players,
      seed: 7777,
      callbacks: { sendToUser: () => {} },
    });

    // Stamp controlled event timestamps: initial events at t0, a "future" event at t0 + 120s
    const t0 = room.startedAt;
    for (const ev of room.canonicalEvents) ev.serverTs = t0;
    const futureSeq = room.canonicalEvents.length + 1;
    room.canonicalEvents.push({
      seq: futureSeq,
      serverTs: t0 + 120_000,
      roundIndex: 0,
      kind: 'step',
      stepEvent: { seq: 99, type: 'play', seat: 0, tile: 0 },
    });

    let now = t0 + 300_000; // Only 5 minutes elapsed!
    const specMsgs: ServerWsMessage[] = [];
    const relay = new SpectatorRelay(
      (_uid, msg) => specMsgs.push(msg),
      { nowFn: () => now, autoStartTicker: false },
    );
    relay.registerMatch(room);

    // Self-spectating by a match player is blocked
    expect(relay.subscribe('u0', 'SPEC-TEST-1').ok).toBe(false);

    // Spectator subscribes at +5 minutes -> MUST receive spectate_waiting, ZERO events!
    expect(relay.subscribe('spectator-1', 'SPEC-TEST-1').ok).toBe(true);
    expect(specMsgs.length).toBe(1);
    expect(specMsgs[0].type).toBe('spectate_waiting');

    // Advance to +10 minutes (t0 + 600s) -> t0 events unlock, but t0 + 120s event MUST STILL BE HIDDEN!
    now = t0 + 600_000;
    relay.tick();
    const initMsg = specMsgs.find((m) => m.type === 'spectate_init');
    expect(initMsg).toBeDefined();
    if (!initMsg || initMsg.type !== 'spectate_init') return;
    expect(initMsg.events.length).toBeGreaterThan(0);
    expect(initMsg.events.some((e) => e.seq === futureSeq)).toBe(false);

    // Advance to +12 minutes (t0 + 720s) -> now the t0 + 120s event unlocks cleanly!
    now = t0 + 720_000;
    relay.tick();
    const batchMsg = specMsgs.find((m) => m.type === 'spectate_events');
    expect(batchMsg).toBeDefined();
    if (!batchMsg || batchMsg.type !== 'spectate_events') return;
    expect(batchMsg.events.some((e) => e.seq === futureSeq)).toBe(true);

    relay.dispose();
    room.dispose();
  });
});
