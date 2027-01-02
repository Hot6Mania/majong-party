import { describe, expect, it } from 'vitest';

import { renderHtmlDashboard, renderMarkdownReport } from '../tools/ai-arena/src/reportGen.ts';
import { buildArenaSchedule } from '../tools/ai-arena/src/schedule.ts';
import { buildArenaSummary, computeBootstrapCI, fitPlackettLuceElo } from '../tools/ai-arena/src/stats.ts';
import { ARENA_NEURAL_MODELS, type DuplicateBoardResult, type RoundSeatMetrics } from '../tools/ai-arena/src/types.ts';

describe('Local MCR AI Arena Scheduler & Statistical Engine', () => {
  const allModels = ARENA_NEURAL_MODELS.map((m) => m.id);

  it('builds balanced Deep 1:3 schedule for active neural models with exact seat parity', () => {
    const tasks = buildArenaSchedule({
      modelIds: allModels,
      preset: 'deep',
      h2hMode: '1v3',
      masterSeed: 20260101,
    });

    const ffa = tasks.filter((t) => t.stage === 'ffa');
    const h2h = tasks.filter((t) => t.stage === '1v3');

    // C(9,4)=126 combos × 12 = 1,512 FFA boards; 9×8=72 directed pairs × 16 = 1,152 1v3 boards
    expect(ffa.length).toBe(126 * 12);
    expect(h2h.length).toBe(72 * 16);

    const totalRounds = tasks.reduce((s, t) => s + t.rotations.length, 0);
    expect(totalRounds).toBe((126 * 12 + 72 * 16) * 4);

    // Every model must appear identically across all 4 seats (E/S/W/N) in Stage 1 FFA
    const seatCounts = new Map<string, [number, number, number, number]>();
    for (const id of allModels) seatCounts.set(id, [0, 0, 0, 0]);
    for (const t of ffa) {
      expect(t.rotations.length).toBe(4);
      for (const rot of t.rotations) {
        for (let s = 0; s < 4; s++) {
          seatCounts.get(rot[s])![s]++;
        }
      }
    }
    for (const id of allModels) {
      const c = seatCounts.get(id)!;
      // Each model appears in C(8,3)=56 combos × 12 boards = 672 times per seat = 2,688 rounds (168 full matches)
      expect(c).toEqual([672, 672, 672, 672]);
    }

    // In Stage 2 1v3, every focal model sits at each of the 4 seats exactly 16 times per opponent
    const dirSeatCounts = new Map<string, [number, number, number, number]>();
    for (const t of h2h) {
      const key = `${t.focalModelId}::${t.opponentModelId}`;
      if (!dirSeatCounts.has(key)) dirSeatCounts.set(key, [0, 0, 0, 0]);
      for (const rot of t.rotations) {
        const focalSeats = rot.map((m, idx) => (m === t.focalModelId ? idx : -1)).filter((x) => x >= 0);
        expect(focalSeats.length).toBe(1);
        dirSeatCounts.get(key)![focalSeats[0]]++;
      }
    }
    expect(dirSeatCounts.size).toBe(72);
    for (const counts of dirSeatCounts.values()) {
      expect(counts).toEqual([16, 16, 16, 16]);
    }
  });

  it('recovers true strength order via Plackett-Luce Elo, Paired Bootstrap CI, 1:3 matrix & Direct Ron', () => {
    const models = allModels.slice(0, 4); // [kdens3, kdens-s0, aug-bc, fieldclone]
    const makeSeat = (seat: number, modelId: string, delta: number, rank: number, won: boolean, dealtIn: boolean): RoundSeatMetrics => ({
      seat,
      modelId,
      delta,
      rank,
      won,
      wonTsumo: false,
      wonRon: won,
      dealtIn,
      pureFan: won ? 16 : 0,
      totalFanWithFlowers: won ? 18 : 0,
      meldsCount: 1,
      openMeldsCount: 1,
      decisions: 12,
      inferMsSum: 96,
    });

    // Synthetic FFA boards where models[0] > models[1] > models[2] > models[3]
    const boards: DuplicateBoardResult[] = [];
    for (let k = 0; k < 20; k++) {
      const rot = [models[0], models[1], models[2], models[3]] as [string, string, string, string];
      boards.push({
        boardId: `syn-ffa-${k}`,
        stage: 'ffa',
        deckSeed: 100 + k,
        roundWind: k % 4,
        baseLineup: rot,
        rounds: [0, 1, 2, 3].map((ri) => ({
          rotationIdx: ri,
          seatModels: rot,
          kind: 'hu' as const,
          isTsumo: false,
          winnerSeat: 0,
          winnerModelId: models[0],
          loserSeat: 3,
          loserModelId: models[3],
          pureFan: 16,
          totalPointsWithFlowers: 18,
          discardCount: 40,
          winTurn: 10,
          seats: [
            makeSeat(0, models[0], +42, 1, true, false),
            makeSeat(1, models[1], -8, 2.5, false, false),
            makeSeat(2, models[2], -8, 2.5, false, false),
            makeSeat(3, models[3], -26, 4, false, true),
          ] as [RoundSeatMetrics, RoundSeatMetrics, RoundSeatMetrics, RoundSeatMetrics],
        })),
        elapsedMs: 100,
      });
    }

    // Add 10 synthetic 1:3 boards: models[0] vs 3×models[3]
    for (let k = 0; k < 10; k++) {
      const rot = [models[0], models[3], models[3], models[3]] as [string, string, string, string];
      boards.push({
        boardId: `syn-1v3-${k}`,
        stage: '1v3',
        deckSeed: 500 + k,
        roundWind: k % 4,
        baseLineup: rot,
        focalModelId: models[0],
        opponentModelId: models[3],
        rounds: [0, 1, 2, 3].map((ri) => ({
          rotationIdx: ri,
          seatModels: rot,
          kind: 'hu' as const,
          isTsumo: false,
          winnerSeat: 0,
          winnerModelId: models[0],
          loserSeat: 1,
          loserModelId: models[3],
          pureFan: 16,
          totalPointsWithFlowers: 18,
          discardCount: 36,
          winTurn: 9,
          seats: [
            makeSeat(0, models[0], +42, 1, true, false),
            makeSeat(1, models[3], -26, 4, false, true),
            makeSeat(2, models[3], -8, 2.5, false, false),
            makeSeat(3, models[3], -8, 2.5, false, false),
          ] as [RoundSeatMetrics, RoundSeatMetrics, RoundSeatMetrics, RoundSeatMetrics],
        })),
        elapsedMs: 100,
      });
    }

    const ciPos = computeBootstrapCI(Array(20).fill(10), 500);
    expect(ciPos.mean).toBeCloseTo(10, 5);
    expect(ciPos.pValue).toBeLessThan(0.01);

    const elo = fitPlackettLuceElo(models, Array(20).fill(models));
    expect(elo.get(models[0])!).toBeGreaterThan(elo.get(models[1])!);
    expect(elo.get(models[1])!).toBeGreaterThan(elo.get(models[3])!);

    const summary = buildArenaSummary({
      runId: 'unit-test',
      preset: 'quick',
      h2hMode: '1v3',
      modelIds: models,
      boards,
      bootstrapIters: 400,
    });

    expect(summary.standings[0].modelId).toBe(models[0]);
    expect(summary.standings[3].modelId).toBe(models[3]);
    // 20 FFA boards / 4 boards per 16-round full match = 5 virtual full matches
    expect(summary.ffaFullMatches).toBe(5);
    expect(summary.standings[0].fullMatchCount).toBe(5);
    expect(summary.standings[0].fullMatchAvgMp.mean).toBeCloseTo(4, 3);
    expect(summary.standings[3].fullMatchAvgMp.mean).toBeCloseTo(0, 3);
    expect(summary.h2hMatrix[`${models[0]}::${models[3]}`].netPtsPerRound.mean).toBeCloseTo(42, 3);
    expect(summary.h2hMatrix[`${models[0]}::${models[3]}`].fullMatchCount).toBe(2);
    expect(summary.h2hMatrix[`${models[0]}::${models[3]}`].fullMatchAvgMp.mean).toBeCloseTo(4, 3);
    expect(summary.directRonMatrix[`${models[0]}::${models[3]}`].ronCount).toBe(120);

    const md = renderMarkdownReport(summary);
    expect(md).toContain('16국 가상 일장전');
    expect(md).toContain('4×4 상성 매트릭스');
    expect(md).toContain('HZL-RLV6');

    const html = renderHtmlDashboard(summary);
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('HZL-RLV6');
  });
});
