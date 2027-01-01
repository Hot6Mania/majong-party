import { describe, expect, it } from 'vitest';
import { runHeuristicBot } from '../src/ai/engines/heuristicBot.ts';
import { ARTHALS_OFFSETS, CAIEST_OFFSETS, legalActionTo235 } from '../src/ai/features/action235.ts';
import { encodeArthals60 } from '../src/ai/features/arthals60.ts';
import { encodeCaiest38 } from '../src/ai/features/caiest38.ts';
import { encodeMarsTokenV2 } from '../src/ai/features/marsTokenV2.ts';
import { McrGameEngine } from '../src/mcr/mcrGame.ts';
import { TileId } from '../src/mcr/tiles.ts';
import type { AiDecisionContext } from '../src/session/types.ts';

function sampleContext(): AiDecisionContext {
  const engine = new McrGameEngine({ matchLength: 'one_round', seed: 777 });
  const seat = 0;
  return {
    seat,
    roundWind: engine.roundWind,
    hand: [...engine.seats[seat].hand],
    drawnTile: engine.seats[seat].drawnTile,
    melds: [[], [], [], []],
    flowers: [
      [...engine.seats[0].flowers],
      [...engine.seats[1].flowers],
      [...engine.seats[2].flowers],
      [...engine.seats[3].flowers],
    ],
    rivers: [[], [], [], []],
    wallRemaining: engine.wallRemaining,
    visibleCounts: [...engine.visibleCounts],
    lastDiscarder: null,
    lastDiscardedTile: null,
    phase: engine.phase,
    legalActions: [...(engine.pendingActions.get(seat) ?? [])],
    roundEvents: [...engine.roundEvents],
  };
}

describe('MCR AI Feature Encoders & Action235 Mappings', () => {
  it('distinguishes caiest38 and arthals60 235-action index layouts accurately', () => {
    // Pass & Hu match across both
    expect(legalActionTo235({ type: 'skip' }, CAIEST_OFFSETS)).toBe(0);
    expect(legalActionTo235({ type: 'skip' }, ARTHALS_OFFSETS)).toBe(0);
    expect(legalActionTo235({ type: 'hu' }, CAIEST_OFFSETS)).toBe(1);
    expect(legalActionTo235({ type: 'hu' }, ARTHALS_OFFSETS)).toBe(1);

    // Play 1m (bz=0) -> 2 in both; Play 1s (bz=9) -> 11; Play 1p (bz=18) -> 20
    expect(legalActionTo235({ type: 'discard', tile: TileId.M1 }, CAIEST_OFFSETS)).toBe(2);
    expect(legalActionTo235({ type: 'discard', tile: TileId.S1 }, CAIEST_OFFSETS)).toBe(11);
    expect(legalActionTo235({ type: 'discard', tile: TileId.P1 }, CAIEST_OFFSETS)).toBe(20);

    // Peng 1m: caiest = 99, arthals = 138
    expect(legalActionTo235({ type: 'pon', tile: TileId.M1 }, CAIEST_OFFSETS)).toBe(99);
    expect(legalActionTo235({ type: 'pon', tile: TileId.M1 }, ARTHALS_OFFSETS)).toBe(138);

    // Gang 1m: caiest = 133, arthals = 36
    expect(legalActionTo235({ type: 'daiminkan', tile: TileId.M1 }, CAIEST_OFFSETS)).toBe(133);
    expect(legalActionTo235({ type: 'daiminkan', tile: TileId.M1 }, ARTHALS_OFFSETS)).toBe(36);

    // Chi 1m-2m-3m calling 1m (mid=2m, pos=0): caiest = 36, arthals = 172
    const chiAct = { type: 'chi' as const, tile: TileId.M1, consume: [TileId.M2, TileId.M3] as [number, number], chiMidTile: TileId.M2 };
    expect(legalActionTo235(chiAct, CAIEST_OFFSETS)).toBe(36);
    expect(legalActionTo235(chiAct, ARTHALS_OFFSETS)).toBe(172);
  });

  it('encodes caiest38 (38x4x9), arthals60 (60x4x9 + 117), and marsTokenV2 tensors cleanly', () => {
    const ctx = sampleContext();

    const c38 = encodeCaiest38(ctx);
    expect(c38.obs.length).toBe(38 * 4 * 9);
    expect(c38.mask.length).toBe(235);
    expect(c38.obs[0 * 36 + 27]).toBe(1); // Seat East
    expect(c38.obs[1 * 36 + 27]).toBe(1); // Round East
    expect(c38.idxToAction.size).toBeGreaterThan(0);

    const a60 = encodeArthals60(ctx);
    expect(a60.obs.length).toBe(60 * 4 * 9);
    expect(a60.vec.length).toBe(117);
    expect(a60.mask.length).toBe(235);
    expect(a60.idxToAction.size).toBeGreaterThan(0);

    const m2 = encodeMarsTokenV2(ctx);
    expect(m2.features.length).toBe(256 * 12);
    expect(m2.featureMask.length).toBe(256);
    expect(m2.actionMask.length).toBe(m2.legalActions.length);
    expect(m2.legalActions.length).toBeGreaterThan(0);
    // Verify exact Mars-Dingdang +1 categorical offset & ActionType IntEnum (PLAY=1 -> 2, HU=6 -> 7)
    // Token 1 is first hand tile: kind=2 (HAND), player=0+1=1, action=-1+1=0
    expect(m2.features[1 * 12 + 0]).toBe(2);
    expect(m2.features[1 * 12 + 2]).toBe(1);
    expect(m2.features[1 * 12 + 3]).toBe(0);
    // First legal action is discard (PLAY=1 -> encoded as 2) with 2 action tokens (header + tile)
    expect(m2.actions[0 * 4 * 12 + 0]).toBe(7);
    expect(m2.actions[0 * 4 * 12 + 3]).toBe(2);
    expect(m2.actionTokenMask[0]).toBe(1);
    expect(m2.actionTokenMask[1]).toBe(1);

    // Check HU action encoding: kind=7, tile=-1+1=0, player=-1+1=0, action=6+1=7, flags=1
    const huEnc = encodeMarsTokenV2({
      ...ctx,
      phase: 'claim',
      legalActions: [{ type: 'skip' }, { type: 'hu', tile: TileId.M1 }],
    });
    // Action 0 = skip (PASS=0 -> 1, flags=0); Action 1 = hu (HU=6 -> 7, flags=1)
    expect(huEnc.actions[0 * 4 * 12 + 3]).toBe(1);
    expect(huEnc.actions[0 * 4 * 12 + 5]).toBe(0);
    expect(huEnc.actions[1 * 4 * 12 + 3]).toBe(7);
    expect(huEnc.actions[1 * 4 * 12 + 5]).toBe(1);

    // Check joint CHI/PON expansion encodes follow-up discard into extra=(discardBz+1)/34
    const claimEnc = encodeMarsTokenV2({
      ...ctx,
      phase: 'claim',
      hand: [TileId.M1, TileId.M1, TileId.M5, TileId.E, TileId.P9],
      lastDiscarder: 3,
      lastDiscardedTile: TileId.M1,
      legalActions: [{ type: 'skip' }, { type: 'pon', tile: TileId.M1 }],
    });
    // 1 skip + 3 unique remaining tiles after removing 2x M1 (M5, E, P9)
    expect(claimEnc.expandedActions.length).toBe(4);
    expect(claimEnc.expandedActions[0].legalAction.type).toBe('skip');
    expect(claimEnc.expandedActions[1].legalAction.type).toBe('pon');
    expect(claimEnc.expandedActions[1].followUpDiscardTile).toBe(TileId.M5);
    // extra field (index 7) for discard M5 (bz=4) must be (4+1)/34
    expect(claimEnc.actions[1 * 4 * 12 + 7]).toBeCloseTo(5 / 34, 5);
  });

  it('runs all 3 built-in heuristic personalities and selects legal actions with valid probabilities', () => {
    const ctx = sampleContext();
    for (const id of ['builtin-beginner', 'builtin-tactical', 'builtin-aggressive']) {
      const res = runHeuristicBot(id, ctx);
      expect(ctx.legalActions).toContainEqual(res.chosen);
      const probSum = res.candidates.reduce((s, c) => s + c.prob, 0);
      expect(probSum).toBeCloseTo(1, 3);
    }
  });
});
