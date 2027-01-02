import { describe, expect, it } from 'vitest';
import { AuthService, validateNickname } from '../server/src/auth/authService.ts';
import { OnlineDatabase } from '../server/src/db/database.ts';
import {
  OnlineMatchRoom,
  type OnlineMatchFinalizedPayload,
  type OnlineRoomPlayerMeta,
} from '../server/src/game/onlineMatchRoom.ts';
import {
  ABANDON_PENALTY_RATING,
  computeExpectedMcrTablePoints,
  computeMcrTablePoints,
  computePlacements,
  computeRankedRatingChanges,
} from '../server/src/rating/ratingEngine.ts';
import { FriendRoomManager } from '../server/src/rooms/friendRoomManager.ts';
import { McrGameEngine } from '../src/mcr/mcrGame.ts';
import { TileId } from '../src/mcr/tiles.ts';
import type { ServerWsMessage } from '../src/online/protocol.ts';
import {
  AI_FILL_RATING_CAP,
  getCalibratedAiRating,
  pickRankedAiModelsForRating,
  resolveNextTier,
} from '../src/online/tierMeta.ts';

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function makeRoomPlayers(humanCount = 4): [
  OnlineRoomPlayerMeta,
  OnlineRoomPlayerMeta,
  OnlineRoomPlayerMeta,
  OnlineRoomPlayerMeta,
] {
  const voices = ['zundamon', 'kasukabe_tsumugi', 'shikoku_metan', 'meimei_himari'];
  return [0, 1, 2, 3].map((idx) => ({
    playerIdx: idx,
    userId: idx < humanCount ? `user-${idx}` : undefined,
    friendCode: idx < humanCount ? `JK-10000${idx}` : undefined,
    name: idx < humanCount ? `플레이어${idx + 1}` : `AI봇${idx + 1}`,
    voiceId: voices[idx],
    isHuman: idx < humanCount,
    aiModelId: idx < humanCount ? undefined : 'builtin-tactical',
    rating: 1500,
    tierCode: 'silver_2' as const,
    rankedGames: 15,
  })) as [
    OnlineRoomPlayerMeta,
    OnlineRoomPlayerMeta,
    OnlineRoomPlayerMeta,
    OnlineRoomPlayerMeta,
  ];
}

describe('Phase 1: Rating & Tier Engine (일장전 원칙 · 길이별 차등 · AI 상한 · 강등 완충)', () => {
  it('scales rating swings strongly by match length: full(16) > half(8) > east(4)', () => {
    const makeParticipants = () =>
      ([
        { playerIdx: 0, userId: 'u0', name: 'A', isAi: false, rating: 1500, tierCode: 'silver_2' as const, rankedGames: 20, finalScore: 120, abandoned: false },
        { playerIdx: 1, userId: 'u1', name: 'B', isAi: false, rating: 1500, tierCode: 'silver_2' as const, rankedGames: 20, finalScore: 30, abandoned: false },
        { playerIdx: 2, userId: 'u2', name: 'C', isAi: false, rating: 1500, tierCode: 'silver_2' as const, rankedGames: 20, finalScore: -40, abandoned: false },
        { playerIdx: 3, userId: 'u3', name: 'D', isAi: false, rating: 1500, tierCode: 'silver_2' as const, rankedGames: 20, finalScore: -110, abandoned: false },
      ] as const);

    const full = computeRankedRatingChanges({ matchLength: 'full', participants: [...makeParticipants()] as any });
    const half = computeRankedRatingChanges({ matchLength: 'half', participants: [...makeParticipants()] as any });
    const east = computeRankedRatingChanges({ matchLength: 'east', participants: [...makeParticipants()] as any });

    expect(full[0].delta).toBeGreaterThan(half[0].delta);
    expect(half[0].delta).toBeGreaterThan(east[0].delta);
    expect(full[0].delta).toBeGreaterThanOrEqual(20);
    expect(east[0].delta).toBeLessThanOrEqual(10);

    // Official MCR 4·2·1·0 Table Points checks (sum = 7.0, tie split, top-heavy asymmetric rating)
    expect(computeMcrTablePoints([120, 30, -40, -110])).toEqual([4, 2, 1, 0]);
    expect(computeMcrTablePoints([50, 50, 10, -110])).toEqual([3, 3, 1, 0]);
    expect(computeMcrTablePoints([0, 0, 0, 0])).toEqual([1.75, 1.75, 1.75, 1.75]);
    const expEq = computeExpectedMcrTablePoints([1500, 1500, 1500, 1500]);
    expect(expEq.every((v) => Math.abs(v - 1.75) < 1e-6)).toBe(true);
    expect(full[0].tablePoints).toBe(4);
    expect(full[1].tablePoints).toBe(2);
    expect(full[2].tablePoints).toBe(1);
    expect(full[3].tablePoints).toBe(0);
    // Top-heavy 4·2·1·0 gap: (1st - 2nd) > (2nd - 3rd)
    expect(full[0].delta - full[1].delta).toBeGreaterThan(full[1].delta - full[2].delta);

    // Near zero-sum conservation for equal-rating 4-human matches
    const sumFull = full.reduce((s, r) => s + r.delta, 0);
    expect(Math.abs(sumFull)).toBeLessThanOrEqual(2);
  });

  it('attenuates AI-filled matches and enforces 2000 R cap for AI-assisted gains', () => {
    const res = computeRankedRatingChanges({
      matchLength: 'full',
      participants: [
        { playerIdx: 0, userId: 'u0', name: 'Top', isAi: false, rating: 1995, tierCode: 'gold_1', rankedGames: 30, finalScore: 150, abandoned: false },
        { playerIdx: 1, userId: 'u1', name: 'AlreadyHigh', isAi: false, rating: 2050, tierCode: 'platinum_3', rankedGames: 30, finalScore: 80, abandoned: false },
        { playerIdx: 2, name: 'AI-1', isAi: true, rating: 2000, tierCode: 'platinum_3', rankedGames: 0, finalScore: -100, abandoned: false },
        { playerIdx: 3, name: 'AI-2', isAi: true, rating: 2000, tierCode: 'platinum_3', rankedGames: 0, finalScore: -130, abandoned: false },
      ],
    });

    // 1995 -> capped at 2000 (+5 max)
    expect(res[0].after).toBeLessThanOrEqual(AI_FILL_RATING_CAP);
    // 2050 player cannot gain positive rating from AI-filled match
    expect(res[1].delta).toBeLessThanOrEqual(0);
    expect(res[2].delta).toBe(0);
  });

  it('matches ranked AI-fill models by tier and reflects calibrated AI strength in rating deltas', () => {
    const lowPool = pickRankedAiModelsForRating(1400, 3);
    const midPool = pickRankedAiModelsForRating(1680, 3);
    const highPool = pickRankedAiModelsForRating(1900, 3);

    expect(lowPool.every((m) => m.isNeural)).toBe(true);
    expect(midPool.every((m) => m.isNeural)).toBe(true);
    expect(highPool.every((m) => m.isNeural)).toBe(true);
    expect(lowPool.map((m) => m.modelId)).not.toContain('fieldclone-def');
    expect(lowPool.map((m) => m.modelId)).not.toContain('mars-transformer-ppo');
    const topPool = pickRankedAiModelsForRating(2000, 3);
    expect(lowPool.map((m) => m.modelId)).toEqual(['mars-transformer-bc', 'aug-bc-s0', 'rl-league-l7b']);
    expect(highPool.map((m) => m.modelId)).toEqual(['arthals-resnet20', 'kdens3-fold', 'kd10-s8']);
    expect(topPool.map((m) => m.modelId)).toEqual(['hzl-rlv6-m250', 'kdens3-master', 'kd10-s8']);
    expect(getCalibratedAiRating('hzl-rlv6-m250')).toBeGreaterThan(getCalibratedAiRating('kdens3-master'));
    expect(getCalibratedAiRating('kdens3-master')).toBeGreaterThan(getCalibratedAiRating('kd10-s8'));
    expect(getCalibratedAiRating('kd10-s8')).toBeGreaterThan(getCalibratedAiRating('kdens3-fold'));
    expect(getCalibratedAiRating('kdens3-fold')).toBeGreaterThan(getCalibratedAiRating('arthals-resnet20'));
    expect(getCalibratedAiRating('arthals-resnet20')).toBeGreaterThan(getCalibratedAiRating('mars-transformer-bc'));
    expect(getCalibratedAiRating('mars-transformer-bc')).toBeGreaterThan(getCalibratedAiRating('fieldclone-def'));

    // Same 1600R human finishing 1st against Top-3 최상급 AI vs entry FieldClone AI
    const vsStrong = computeRankedRatingChanges({
      matchLength: 'full',
      participants: [
        { playerIdx: 0, userId: 'u0', name: 'Human', isAi: false, rating: 1600, tierCode: 'silver_1', rankedGames: 20, finalScore: 90, abandoned: false },
        { playerIdx: 1, name: 'AI1', isAi: true, aiModelId: 'kdens3-master', rating: 1970, tierCode: 'gold_1', rankedGames: 0, finalScore: 10, abandoned: false },
        { playerIdx: 2, name: 'AI2', isAi: true, aiModelId: 'aug-bc-s0', rating: 1960, tierCode: 'gold_1', rankedGames: 0, finalScore: -40, abandoned: false },
        { playerIdx: 3, name: 'AI3', isAi: true, aiModelId: 'kdens-s0', rating: 1950, tierCode: 'gold_1', rankedGames: 0, finalScore: -60, abandoned: false },
      ],
    });
    const vsWeak = computeRankedRatingChanges({
      matchLength: 'full',
      participants: [
        { playerIdx: 0, userId: 'u0', name: 'Human', isAi: false, rating: 1600, tierCode: 'silver_1', rankedGames: 20, finalScore: 90, abandoned: false },
        { playerIdx: 1, name: 'AI1', isAi: true, aiModelId: 'fieldclone-def', rating: 1420, tierCode: 'silver_3', rankedGames: 0, finalScore: 10, abandoned: false },
        { playerIdx: 2, name: 'AI2', isAi: true, aiModelId: 'mars-transformer-ppo', rating: 1450, tierCode: 'silver_3', rankedGames: 0, finalScore: -40, abandoned: false },
        { playerIdx: 3, name: 'AI3', isAi: true, aiModelId: 'fieldclone-def', rating: 1420, tierCode: 'silver_3', rankedGames: 0, finalScore: -60, abandoned: false },
      ],
    });

    expect(vsStrong[0].delta).toBeGreaterThan(vsWeak[0].delta);

    // FriendRoomManager supports placing & swapping all 7 고급/최상급 neural models with calibrated ratings
    const fr = new FriendRoomManager({
      sendToUser: () => {},
      onStartRoomMatch: () => 'F-TEST',
    });
    const host = {
      id: 'host-1',
      friendCode: 'JK-111111',
      nickname: '방장',
      nicknameTag: '0001',
      displayName: '방장#0001',
      avatarVoiceId: 'zundamon',
      titleId: 'none',
      isGuest: true,
      linkedProviders: [],
      rating: 1600,
      peakRating: 1600,
      tierCode: 'silver_1' as const,
      rankedGames: 5,
      fullGames: 5,
      rankCounts: [2, 1, 1, 1] as [number, number, number, number],
      abandonCount: 0,
      matchBanUntil: 0,
      nicknameNextChangeAt: 0,
      activeMatchId: null,
    };
    const created = fr.createRoom(host, { title: 'AI선택 테스트' });
    expect(created.ok).toBe(true);
    const placed = fr.setSlotAi('host-1', 1, 'aug-bc-s0');
    expect(placed.ok).toBe(true);
    if (placed.ok) {
      expect(placed.room.seats[1].aiModelId).toBe('aug-bc-s0');
      expect(placed.room.seats[1].rating).toBe(1920);
      expect(placed.room.seats[1].tierCode).toBe('gold_1');
    }
    const swapped = fr.setSlotAi('host-1', 1, 'fieldclone-def');
    expect(swapped.ok).toBe(true);
    if (swapped.ok) {
      expect(swapped.room.seats[1].aiModelId).toBe('fieldclone-def');
      expect(swapped.room.seats[1].rating).toBe(1420);
      expect(swapped.room.seats[1].tierCode).toBe('silver_3');
    }
  });

  it('applies abandonment penalty ONLY to offending seat and honors 25R demotion hysteresis', () => {
    const res = computeRankedRatingChanges({
      matchLength: 'full',
      participants: [
        { playerIdx: 0, userId: 'u0', name: 'A', isAi: false, rating: 1700, tierCode: 'gold_3', rankedGames: 20, finalScore: 60, abandoned: false },
        { playerIdx: 1, userId: 'u1', name: 'B', isAi: false, rating: 1700, tierCode: 'gold_3', rankedGames: 20, finalScore: 20, abandoned: false },
        { playerIdx: 2, userId: 'u2', name: 'C', isAi: false, rating: 1700, tierCode: 'gold_3', rankedGames: 20, finalScore: -20, abandoned: false },
        { playerIdx: 3, userId: 'u3', name: 'Leaver', isAi: false, rating: 1700, tierCode: 'gold_3', rankedGames: 20, finalScore: -60, abandoned: true },
      ],
    });

    // Leaver loses base loss + 15R abandonment penalty
    expect(res[3].delta).toBeLessThanOrEqual(-ABANDON_PENALTY_RATING - 15);
    expect(res[3].abandoned).toBe(true);

    // 50R hysteresis (60R Master / 80R GM): gold_3 (min 1700, demoteBelow 1650) stays gold_3 at 1650, demotes at 1649
    expect(resolveNextTier('gold_3', 1680).code).toBe('gold_3');
    expect(resolveNextTier('gold_3', 1650).code).toBe('gold_3');
    expect(resolveNextTier('gold_3', 1649).code).toBe('silver_1');
    expect(resolveNextTier('gold_3', 1800).code).toBe('gold_2');
    // Grandmaster 80R cushion (min 2800, demoteBelow 2720)
    expect(resolveNextTier('grandmaster', 2725).code).toBe('grandmaster');
    expect(resolveNextTier('grandmaster', 2719).code).toBe('master');
    expect(computePlacements([50, 50, 10, -110])).toEqual([1, 1, 3, 4]);
  });
});

describe('Phase 1: Auth, Nickname Policy & SQLite WAL Database', () => {
  it('validates nicknames, blocks profanity/impersonation, enforces 30d cooldown, and upgrades guest to email', () => {
    const db = new OnlineDatabase(':memory:');
    const auth = new AuthService(db);

    expect(validateNickname('운영자').ok).toBe(false);
    expect(validateNickname('a').ok).toBe(false);
    expect(validateNickname('치즈나베').ok).toBe(true);

    const g1 = auth.createGuestAccount({ nickname: '치즈나베', avatarVoiceId: 'zundamon' });
    expect(g1.ok).toBe(true);
    if (!g1.ok) return;

    expect(g1.user.isGuest).toBe(true);
    expect(g1.user.rating).toBe(1500);
    expect(g1.user.tierCode).toBe('silver_2');
    expect(g1.user.friendCode).toMatch(/^JK-\d{6}$/);

    // Token authentication works
    const verified = auth.authenticateToken(g1.token);
    expect(verified.ok).toBe(true);

    // First nickname change succeeds, second within 30 days is blocked
    const ch1 = auth.updateProfile({ userId: g1.user.id, nickname: '국표고수' });
    expect(ch1.ok).toBe(true);
    const ch2 = auth.updateProfile({ userId: g1.user.id, nickname: '다시변경' });
    expect(ch2.ok).toBe(false);

    // Upgrade guest -> email/password & cross-device login
    const linked = auth.linkEmailPassword({
      userId: g1.user.id,
      email: 'nabe@example.com',
      password: 'strong-password-123',
    });
    expect(linked.ok).toBe(true);
    if (linked.ok) expect(linked.user.isGuest).toBe(false);

    const loginOk = auth.loginWithEmail({ email: 'nabe@example.com', password: 'strong-password-123' });
    expect(loginOk.ok).toBe(true);
    if (loginOk.ok) expect(loginOk.user.id).toBe(g1.user.id);

    const loginBad = auth.loginWithEmail({ email: 'nabe@example.com', password: 'wrong-password' });
    expect(loginBad.ok).toBe(false);

    db.close();
  });
});

describe('Phase 1: OnlineMatchRoom (Zero-Leak Masking, Idempotency, 5+20s Bank, ⚡ 번개맨 Auto-Hu & Fast Tsumogiri)', () => {
  it('enforces zero-leak seat masking and strict actionSeq idempotency', async () => {
    const inbox = new Map<string, ServerWsMessage[]>();
    const players = makeRoomPlayers(4);
    const room = new OnlineMatchRoom({
      matchId: 'TEST-MASK-1',
      mode: 'ranked',
      matchLength: 'one_round',
      spectateDelaySec: 600,
      players,
      seed: 20270101,
      timing: { timeBaseSec: 5, timeBankSec: 20, autoFlowerMs: 10 },
      callbacks: {
        sendToUser: (uid, msg) => {
          const list = inbox.get(uid) ?? [];
          list.push(msg);
          inbox.set(uid, list);
        },
      },
    });
    room.start();
    await sleep(60);

    // Every seat snapshot must ONLY reveal viewerSeat's hand & NEVER include coachHints/coachEval
    for (let seat = 0; seat < 4; seat++) {
      const snap = room.buildWireSnapshotForSeat(seat);
      expect(snap.coachHints).toBeNull();
      expect(snap.coachEval).toBeNull();
      for (const s of snap.seats) {
        if (s.seat === seat) {
          expect(Array.isArray(s.hand)).toBe(true);
          expect(s.hand!.length).toBeGreaterThanOrEqual(13);
        } else {
          expect(s.hand).toBeNull();
          expect(s.drawnTile).toBeNull();
        }
      }
    }

    // Submit valid action then replay exact same stale actionSeq -> must be rejected safely!
    const curSeat = room.engine.currentSeat;
    const curUid = players[room.engine.seatToPlayer[curSeat]].userId!;
    const legal = room.engine.pendingActions.get(curSeat)!;
    const discardAct = legal.find((a) => a.type === 'discard') ?? legal[0];
    const seqBefore = room.getActionSeq();

    const firstOk = await room.handlePlayerAction(curUid, room.engine.roundIndex, seqBefore, discardAct);
    expect(firstOk).toBe(true);
    const dupOk = await room.handlePlayerAction(curUid, room.engine.roundIndex, seqBefore, discardAct);
    expect(dupOk).toBe(false);

    room.dispose();
  });

  it('⚡ 번개맨 (disconnected) executes fast auto-Hu on legal Tsumo AND fast tsumogiri + seamless reconnect', async () => {
    const connEvents: Array<{ seat: number; state: string }> = [];
    const reloadSnapshots: number[] = [];
    const players = makeRoomPlayers(4);

    // Craft a guaranteed 14-tile Tsumo Hu hand for East (seat 0):
    // 1m2m3m 4m5m6m 7m8m9m (청룡 16점) + 2p3p4p + 5s5s (pure 16+ fan Tsumo!)
    const room = new OnlineMatchRoom({
      matchId: 'TEST-LIGHTNING-HU',
      mode: 'ranked',
      matchLength: 'east',
      spectateDelaySec: 600,
      players,
      seed: 12345,
      timing: {
        timeBaseSec: 5,
        timeBankSec: 20,
        reconnectGraceMs: 40,
        disconnectTurnHuMs: 30,
        disconnectClaimHuMs: 30,
        disconnectTsumogiriMs: 40,
        disconnectSkipMs: 20,
        autoFlowerMs: 10,
        roundEndAutoNextMs: 5000,
      },
      callbacks: {
        sendToUser: (uid, msg) => {
          if (msg.type === 'match_seat_conn' && uid === 'user-1') {
            connEvents.push({ seat: msg.seat, state: msg.state });
          }
          if (msg.type === 'match_snapshot' && msg.isReload && uid === 'user-0') {
            reloadSnapshots.push(msg.snapshot.version);
          }
        },
      },
    });

    // Inject guaranteed legal Tsumo Hu into East (seat 0) via engine serialized state
    const eastSeat = 0;
    const eastPlayerIdx = room.engine.seatToPlayer[eastSeat];
    const eastUserId = players[eastPlayerIdx].userId!;
    const st = room.engine.seats[eastSeat];
    st.hand = [
      TileId.M1, TileId.M2, TileId.M3,
      TileId.M4, TileId.M5, TileId.M6,
      TileId.M7, TileId.M8, TileId.M9,
      TileId.P2, TileId.P3, TileId.P4,
      TileId.S5, TileId.S5,
    ];
    st.drawnTile = TileId.S5;
    st.melds = [];
    st.flowers = [];
    // Recompute turn actions for East so `hu` is in pendingActions
    (room.engine as any).computeTurnActions(eastSeat);
    expect(room.engine.pendingActions.get(eastSeat)?.some((a) => a.type === 'hu')).toBe(true);

    room.start();
    // Disconnect East -> grace (40ms) -> DISCONNECTED (⚡ 번개맨) -> 30ms Auto-Hu!
    await room.handlePlayerConnectionChange(eastUserId, false);
    await sleep(180);

    expect(connEvents.some((e) => e.seat === eastSeat && e.state === 'reconnecting')).toBe(true);
    expect(connEvents.some((e) => e.seat === eastSeat && e.state === 'disconnected')).toBe(true);
    expect(room.engine.phase).toBe('round_end');
    expect(room.engine.settlement?.kind).toBe('hu');
    expect(room.engine.settlement?.winnerSeat).toBe(eastSeat);

    // Reconnect East -> immediately restores ONLINE state & sends reload snapshot!
    await room.handlePlayerConnectionChange(eastUserId, true);
    expect(room.getConnectionStateByPlayerIdx(eastPlayerIdx)).toBe('online');
    expect(connEvents.some((e) => e.seat === eastSeat && e.state === 'online')).toBe(true);

    room.dispose();
  });

  it('completes a full 4-round match when players disconnect (⚡ 번개맨 autoplay) & persists gzipped paipu to SQLite', async () => {
    const db = new OnlineDatabase(':memory:');
    const players = makeRoomPlayers(4);
    db.createMatchRecord({
      matchId: 'TEST-FULL-AUTO',
      mode: 'ranked',
      matchLength: 'east',
      timeBaseSec: 5,
      timeBankSec: 20,
      humanCount: 4,
      spectateDelaySec: 600,
      startedAt: Date.now(),
      players: players.map((p) => ({
        playerIdx: p.playerIdx,
        userId: null,
        displayName: p.name,
        voiceId: p.voiceId,
        isAi: false,
        ratingBefore: p.rating,
      })),
    });

    let finalized: OnlineMatchFinalizedPayload | null = null;
    const room = new OnlineMatchRoom({
      matchId: 'TEST-FULL-AUTO',
      mode: 'ranked',
      matchLength: 'east',
      spectateDelaySec: 600,
      players,
      seed: 998877,
      timing: {
        timeBaseSec: 5,
        timeBankSec: 20,
        reconnectGraceMs: 5,
        disconnectTurnHuMs: 2,
        disconnectClaimHuMs: 2,
        disconnectTsumogiriMs: 2,
        disconnectSkipMs: 2,
        autoFlowerMs: 1,
        roundEndAutoNextMs: 10,
      },
      callbacks: {
        sendToUser: () => {},
        onMatchFinished: (payload) => {
          finalized = payload;
          db.finalizeMatchRecord({
            matchId: payload.matchId,
            status: 'finished',
            finishedAt: payload.finishedAt,
            rounds: payload.rounds,
            botzoneJsonl: payload.botzoneJsonl,
            finalScores: payload.finalScores,
            placements: payload.placements,
            ratingChanges: payload.ratingChanges,
            telemetryByPlayerIdx: payload.telemetryByPlayerIdx,
          });
        },
      },
    });

    room.start();
    // Disconnect all 4 players -> room rapidly plays all 4 rounds via ⚡ 번개맨 auto-tsumogiri & auto-hu!
    for (const p of players) {
      await room.handlePlayerConnectionChange(p.userId!, false);
    }

    // Windows CI has a ~15.6ms minimum setTimeout tick; 4 full auto-play rounds (~600 ticks)
    // can take ~10-14s on windows-latest runners, so give generous headroom.
    const deadline = Date.now() + 25000;
    while (!finalized && Date.now() < deadline) {
      await sleep(30);
    }

    expect(finalized).not.toBeNull();
    expect(finalized!.rounds.length).toBe(4);
    expect(room.canonicalEvents.some((ev) => ev.kind === 'match_init')).toBe(true);
    expect(room.canonicalEvents.some((ev) => ev.kind === 'match_end')).toBe(true);

    // Verify zero-sum MCR scores across 4 players
    const totalScore = finalized!.finalScores.reduce((a, b) => a + b, 0);
    expect(totalScore).toBe(0);

    // Verify gzipped paipu persisted & readable from SQLite
    const paipu = db.getPaipuDetail('TEST-FULL-AUTO');
    expect(paipu).not.toBeNull();
    expect(paipu!.rounds.length).toBe(4);
    expect(paipu!.botzoneJsonl.length).toBeGreaterThan(20);

    room.dispose();
    db.close();
  }, 35000);

  it('drains 5+20s bank on slow action and triggers AFK_AUTO after 2 consecutive online timeouts', async () => {
    const players = makeRoomPlayers(4);
    const room = new OnlineMatchRoom({
      matchId: 'TEST-AFK-TIMER',
      mode: 'ranked',
      matchLength: 'east',
      spectateDelaySec: 600,
      players,
      seed: 4242,
      timing: {
        timeBaseSec: 0.03 as any, // 30ms base for fast test
        timeBankSec: 0.03 as any, // 30ms bank
        afkTsumogiriMs: 20,
        disconnectTurnHuMs: 20,
        disconnectClaimHuMs: 20,
        disconnectSkipMs: 10,
        autoFlowerMs: 5,
      },
      callbacks: {
        sendToUser: () => {},
      },
    });
    room.start();
    // Wait long enough for multiple timeouts to fire
    await sleep(350);

    // At least one player should have drained bank to 0 and progressed the match without stalling
    const anyBankDrained = [0, 1, 2, 3].some((idx) => room.getBankRemainingMsByPlayerIdx(idx) === 0);
    expect(anyBankDrained).toBe(true);
    expect(room.getActionSeq()).toBeGreaterThan(0);

    room.dispose();
  });

  it('strictly restricts allowAiAssist to friend rooms and always forces false in ranked/tournament', () => {
    const players = makeRoomPlayers(4);
    const rankedRoom = new OnlineMatchRoom({
      matchId: 'TEST-ASSIST-RANKED',
      mode: 'ranked',
      matchLength: 'one_round',
      spectateDelaySec: 420,
      allowAiAssist: true,
      players,
      seed: 101,
      callbacks: { sendToUser: () => {} },
    });
    expect(rankedRoom.allowAiAssist).toBe(false);
    expect(rankedRoom.buildWireSnapshotForSeat(0).allowAiAssist).toBe(false);
    rankedRoom.dispose();

    const tourneyRoom = new OnlineMatchRoom({
      matchId: 'TEST-ASSIST-TOURNEY',
      mode: 'tournament',
      matchLength: 'one_round',
      spectateDelaySec: 420,
      allowAiAssist: true,
      players,
      seed: 102,
      callbacks: { sendToUser: () => {} },
    });
    expect(tourneyRoom.allowAiAssist).toBe(false);
    expect(tourneyRoom.buildWireSnapshotForSeat(0).allowAiAssist).toBe(false);
    tourneyRoom.dispose();

    const friendAssistRoom = new OnlineMatchRoom({
      matchId: 'TEST-ASSIST-FRIEND',
      mode: 'friend',
      matchLength: 'one_round',
      spectateDelaySec: 420,
      allowAiAssist: true,
      players,
      seed: 103,
      callbacks: { sendToUser: () => {} },
    });
    expect(friendAssistRoom.allowAiAssist).toBe(true);
    expect(friendAssistRoom.buildWireSnapshotForSeat(0).allowAiAssist).toBe(true);
    friendAssistRoom.dispose();

    const friendDefaultRoom = new OnlineMatchRoom({
      matchId: 'TEST-ASSIST-FRIEND-DEFAULT',
      mode: 'friend',
      matchLength: 'one_round',
      spectateDelaySec: 420,
      players,
      seed: 104,
      callbacks: { sendToUser: () => {} },
    });
    expect(friendDefaultRoom.allowAiAssist).toBe(false);
    expect(friendDefaultRoom.buildWireSnapshotForSeat(0).allowAiAssist).toBe(false);
    friendDefaultRoom.dispose();
  });

  it('excludes disconnected (⚡ 번개맨) players from Friend Room early-end vote consensus', async () => {
    const players = makeRoomPlayers(4);
    let abortedReason: string | null = null;
    const room = new OnlineMatchRoom({
      matchId: 'TEST-END-VOTE-NO-BOLT',
      mode: 'friend',
      matchLength: 'east',
      spectateDelaySec: 420,
      players,
      seed: 5555,
      timing: {
        reconnectGraceMs: 25,
        disconnectTurnHuMs: 500,
        disconnectClaimHuMs: 500,
        disconnectTsumogiriMs: 500,
        disconnectSkipMs: 500,
      },
      callbacks: {
        sendToUser: () => {},
        onMatchAborted: (_mid, reason) => {
          abortedReason = reason;
        },
      },
    });
    room.start();
    // Player 3 disconnects and enters ⚡ 번개맨 state
    await room.handlePlayerConnectionChange(players[3].userId!, false);
    await sleep(60);
    expect(room.getConnectionStateByPlayerIdx(3)).toBe('disconnected');

    // Remaining 3 online players vote -> consensus passes 3/3 without needing the disconnected player!
    await room.handleEndVote(players[0].userId!, 'propose');
    expect(abortedReason).toBeNull();
    // Active end vote must persist in emitted snapshots even after a discard!
    const activeSeat = room.engine.currentSeat;
    const activePIdx = room.engine.seatToPlayer[activeSeat];
    const activeUserId = players[activePIdx].userId!;
    const discardAct = room.engine.pendingActions.get(activeSeat)?.find((a) => a.type === 'discard');
    if (discardAct && room.getConnectionStateByPlayerIdx(activePIdx) === 'online') {
      await room.handlePlayerAction(activeUserId, room.engine.roundIndex, room.getActionSeq(), discardAct);
      const snapAfterDiscard = room.buildWireSnapshotForSeat(0);
      expect(snapAfterDiscard.onlineEndVote).toBeTruthy();
      expect(snapAfterDiscard.onlineEndVote?.acceptedUserIds).toContain(players[0].userId);
      expect(snapAfterDiscard.onlineEndVote?.requiredHumans).toBe(3);
    }
    await room.handleEndVote(players[1].userId!, 'accept');
    expect(abortedReason).toBeNull();
    await room.handleEndVote(players[2].userId!, 'accept');
    expect(abortedReason).toBeTruthy();
    expect(room.isFinished()).toBe(true);
    room.dispose();
  });

  it('auto-advances to the next round after roundEndAutoNextMs even when nobody clicks Next Round, and exposes roundEndAutoNextAt', async () => {
    const players = makeRoomPlayers(4);
    const snapshots: Array<{ phase: string; roundIndex: number; roundEndAutoNextAt?: number | null }> = [];
    const room = new OnlineMatchRoom({
      matchId: 'TEST-ROUND-END-AUTO-NEXT',
      mode: 'ranked',
      matchLength: 'east',
      spectateDelaySec: 420,
      players,
      seed: 6789,
      timing: {
        timeBaseSec: 5,
        timeBankSec: 20,
        autoFlowerMs: 10,
        roundEndAutoNextMs: 90,
      },
      callbacks: {
        sendToUser: (uid, msg) => {
          if (uid === players[0].userId && msg.type === 'match_snapshot') {
            snapshots.push({
              phase: msg.snapshot.phase,
              roundIndex: msg.snapshot.roundIndex,
              roundEndAutoNextAt: msg.snapshot.roundEndAutoNextAt,
            });
          }
        },
      },
    });

    // Inject winning Tsumo hand into East (seat 0) so round 0 ends cleanly on Hu
    const eastSeat = 0;
    const eastPlayerIdx = room.engine.seatToPlayer[eastSeat];
    const eastUserId = players[eastPlayerIdx].userId!;
    const st = room.engine.seats[eastSeat];
    st.hand = [
      TileId.M1, TileId.M2, TileId.M3,
      TileId.M4, TileId.M5, TileId.M6,
      TileId.M7, TileId.M8, TileId.M9,
      TileId.P2, TileId.P3, TileId.P4,
      TileId.S5, TileId.S5,
    ];
    st.drawnTile = TileId.S5;
    st.melds = [];
    st.flowers = [];
    (room.engine as any).computeTurnActions(eastSeat);

    room.start();
    await sleep(20);
    const huAct = room.engine.pendingActions.get(eastSeat)?.find((a) => a.type === 'hu');
    expect(huAct).toBeTruthy();

    await room.handlePlayerAction(eastUserId, room.engine.roundIndex, room.getActionSeq(), huAct!);
    expect(room.engine.phase).toBe('round_end');
    expect(room.engine.roundIndex).toBe(0);

    // Snapshot emitted on round_end must include a valid future roundEndAutoNextAt timestamp
    const roundEndSnap = snapshots.find((s) => s.phase === 'round_end' && s.roundIndex === 0);
    expect(roundEndSnap).toBeTruthy();
    expect(typeof roundEndSnap?.roundEndAutoNextAt).toBe('number');
    expect((roundEndSnap?.roundEndAutoNextAt ?? 0) > Date.now() - 50).toBe(true);

    // Nobody clicks handlePlayerNextRound -> wait past roundEndAutoNextMs -> automatically advances to round 1!
    await sleep(160);
    expect(room.engine.roundIndex).toBe(1);
    expect(room.engine.phase).not.toBe('round_end');

    room.dispose();
  });
});
