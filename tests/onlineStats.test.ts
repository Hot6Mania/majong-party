import { describe, expect, it } from 'vitest';
import { OnlineDatabase } from '../server/src/db/database.ts';
import type { McrRoundHistoryRecord } from '../src/mcr/mcrGame.ts';
import { Yaku } from '../src/mcr/yakuCatalog.ts';
import {
  computeDerivedMcrStats,
  extractPerPlayerMatchStats,
  mergeStatsBuckets,
} from '../src/online/statsTypes.ts';

function makeSampleRounds(): McrRoundHistoryRecord[] {
  return [
    // Round 0: seat 0 (player 0) wins Menzen Tsumo 16 fan + 2 flowers (turn 6)
    {
      roundIndex: 0,
      roundWind: 0,
      roundNumber: 1,
      seatToPlayer: [0, 1, 2, 3],
      events: [
        { seq: 1, type: 'play', seat: 0, tile: 0 },
        { seq: 2, type: 'play', seat: 1, tile: 1 },
        { seq: 3, type: 'play', seat: 0, tile: 2 },
        { seq: 4, type: 'pon', seat: 2, tile: 2 },
        { seq: 5, type: 'play', seat: 2, tile: 3 },
        { seq: 6, type: 'hu', seat: 0, tile: 4 },
      ],
      settlement: {
        kind: 'hu',
        winnerSeat: 0,
        winnerPlayerIdx: 0,
        isTsumo: true,
        winningTile: 4,
        scoreResult: {
          isComplete: true,
          totalScore: 16,
          yakus: [
            { yaku: Yaku.PureStraight, count: 1, score: 16 },
          ],
        },
        flowerCount: 2,
        totalPointsWithFlowers: 18,
        scoreDeltas: [78, -26, -26, -26],
        scoresAfter: [78, -26, -26, -26],
        revealedHands: [[], [], [], []],
        revealedMelds: [[], [], [{ type: 'pon', tiles: [2, 2, 2], firstTile: 2, fromSeat: 0, calledTile: 2 }], []],
        revealedFlowers: [[34, 35], [], [], []],
      },
    },
    // Round 1: seat 1 (player 1) deals into seat 2 (player 2) after calling chi (12 fan, 0 flowers)
    {
      roundIndex: 1,
      roundWind: 0,
      roundNumber: 2,
      seatToPlayer: [0, 1, 2, 3],
      events: [
        { seq: 1, type: 'play', seat: 0, tile: 5 },
        { seq: 2, type: 'chi', seat: 1, tile: 5, midTile: 6 },
        { seq: 3, type: 'play', seat: 1, tile: 9 },
        { seq: 4, type: 'hu', seat: 2, tile: 9 },
      ],
      settlement: {
        kind: 'hu',
        winnerSeat: 2,
        winnerPlayerIdx: 2,
        loserSeat: 1,
        loserPlayerIdx: 1,
        isTsumo: false,
        winningTile: 9,
        scoreResult: {
          isComplete: true,
          totalScore: 12,
          yakus: [{ yaku: Yaku.LesserHonorsAndKnittedTiles, count: 1, score: 12 }],
        },
        flowerCount: 0,
        totalPointsWithFlowers: 12,
        scoreDeltas: [-8, -20, 36, -8],
        scoresAfter: [70, -46, 10, -34],
        revealedHands: [[], [], [], []],
        revealedMelds: [[], [{ type: 'chi', tiles: [5, 6, 7], firstTile: 5, fromSeat: 0, calledTile: 5 }], [], []],
        revealedFlowers: [[], [], [], []],
      },
    },
    // Round 2: Exhaustive Draw (유국 — zero score transfer, no tenpai stat)
    {
      roundIndex: 2,
      roundWind: 0,
      roundNumber: 3,
      seatToPlayer: [0, 1, 2, 3],
      events: [
        { seq: 1, type: 'pon', seat: 0, tile: 10 },
        { seq: 2, type: 'play', seat: 0, tile: 11 },
        { seq: 3, type: 'huang', seat: 0 },
      ],
      settlement: {
        kind: 'draw',
        scoreDeltas: [0, 0, 0, 0],
        scoresAfter: [70, -46, 10, -34],
        revealedHands: [[], [], [], []],
        revealedMelds: [[{ type: 'pon', tiles: [10, 10, 10], firstTile: 10, fromSeat: 1, calledTile: 10 }], [], [], []],
        revealedFlowers: [[], [36], [], []],
      },
    },
  ];
}

describe('MCR Online Stats Aggregation (Mode × Length × 81-Yaku)', () => {
  it('extracts exact MCR round metrics without non-MCR draw-tenpai concepts', () => {
    const per = extractPerPlayerMatchStats(makeSampleRounds());
    const p0 = per[0];
    expect(p0.rounds).toBe(3);
    expect(p0.huCount).toBe(1);
    expect(p0.tsumoCount).toBe(1);
    expect(p0.menzenHuCount).toBe(1);
    expect(p0.dealInCount).toBe(0);
    expect(p0.drawCount).toBe(1);
    expect(p0.callRounds).toBe(1); // pon on round 2
    expect(p0.drawAfterCall).toBe(1);
    expect(p0.huFanSum).toBe(16);
    expect(p0.huTotalPtsSum).toBe(18);
    expect(p0.huTurnSum).toBe(3); // 2 plays + 1
    expect(p0.flowerSum).toBe(2);
    expect(p0.highFan16).toBe(1);
    expect(p0.yakuCounts[String(Yaku.PureStraight)]).toBe(1);
    expect(p0.yakuCounts[String(Yaku.FlowerTiles)]).toBe(1);

    const p1 = per[1];
    expect(p1.dealInCount).toBe(1);
    expect(p1.dealInAfterCall).toBe(1);
    expect(p1.dealInFanSum).toBe(12);
    expect(p1.dealInLossSum).toBe(20);
  });

  it('persists separate buckets for ranked vs friend and east vs south vs full in SQLite', () => {
    const db = new OnlineDatabase(':memory:');
    const now = Date.now();
    db.db
      .prepare(
        `INSERT INTO users (id, friend_code, nickname, nickname_norm, nickname_tag, created_at, last_seen_at)
         VALUES ('u1', 'MP-1111', '치즈', '치즈', '1001', ?, ?)`,
      )
      .run(now, now);

    const rounds = makeSampleRounds();
    db.recordMatchPlayerStats({
      mode: 'ranked',
      matchLength: 'full',
      rounds,
      players: [
        { playerIdx: 0, userId: 'u1', isAi: false, finalScore: 70, placement: 1, tablePoints: 4 },
        { playerIdx: 1, isAi: true, finalScore: -46, placement: 4, tablePoints: 0 },
        { playerIdx: 2, isAi: true, finalScore: 10, placement: 2, tablePoints: 2 },
        { playerIdx: 3, isAi: true, finalScore: -34, placement: 3, tablePoints: 1 },
      ],
    });
    db.recordMatchPlayerStats({
      mode: 'friend',
      matchLength: 'east',
      rounds,
      players: [
        { playerIdx: 0, isAi: true, finalScore: 70, placement: 1, tablePoints: 4 },
        { playerIdx: 1, userId: 'u1', isAi: false, finalScore: -46, placement: 4, tablePoints: 0 },
        { playerIdx: 2, isAi: true, finalScore: 10, placement: 2, tablePoints: 2 },
        { playerIdx: 3, isAi: true, finalScore: -34, placement: 3, tablePoints: 1 },
      ],
    });

    const stats = db.getUserStatsResponse('u1');
    expect(stats).not.toBeNull();
    expect(stats!.buckets.ranked.full.games).toBe(1);
    expect(stats!.buckets.ranked.full.rank1).toBe(1);
    expect(stats!.buckets.ranked.east.games).toBe(0);
    expect(stats!.buckets.friend.east.games).toBe(1);
    expect(stats!.buckets.friend.east.dealInCount).toBe(1);

    const derivedRankedFull = computeDerivedMcrStats(stats!.buckets.ranked.full);
    expect(derivedRankedFull.rank1Rate).toBeCloseTo(100, 1);
    expect(derivedRankedFull.huRate).toBeCloseTo(33.33, 1);
    expect(derivedRankedFull.tsumoRate).toBeCloseTo(100, 1);
    expect(derivedRankedFull.drawRate).toBeCloseTo(33.33, 1);

    const mergedFriend = mergeStatsBuckets([
      stats!.buckets.friend.full,
      stats!.buckets.friend.half,
      stats!.buckets.friend.east,
    ]);
    const derivedFriend = computeDerivedMcrStats(mergedFriend);
    expect(derivedFriend.callRateWhenDealIn).toBeCloseTo(100, 1);

    db.close();
  });
});
