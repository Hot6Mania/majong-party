import { describe, expect, it } from 'vitest';
import { runHeuristicBot } from '../src/ai/engines/heuristicBot.ts';
import { ARTHALS_OFFSETS, CAIEST_OFFSETS, legalActionTo235 } from '../src/ai/features/action235.ts';
import { encodeArthals60 } from '../src/ai/features/arthals60.ts';
import { encodeCaiest38 } from '../src/ai/features/caiest38.ts';
import { encodeHzl96 } from '../src/ai/features/hzl96.ts';
import { evaluateKdensFoldPolicy } from '../src/ai/features/kdensFold.ts';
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

    // Check HZL96 (96x4x9 + 196-vec + 235 mask) encoder
    const h96 = encodeHzl96(ctx);
    expect(h96.obs.length).toBe(96 * 4 * 9);
    expect(h96.vec.length).toBe(196);
    expect(h96.mask.length).toBe(235);
    expect(h96.obs[0 * 36 + 27]).toBe(1); // Seat East
    expect(h96.obs[1 * 36 + 27]).toBe(1); // Round East
    expect(h96.obs[59 * 36 + 27]).toBe(1); // Rich Seat East
    expect(h96.idxToAction.size).toBeGreaterThan(0);

    // Check KDens3 Coherent-Fold latch triggers at >=10 discards + melded threat + high shanten
    const foldCtx: AiDecisionContext = {
      ...ctx,
      phase: 'turn',
      hand: [
        TileId.M1, TileId.M4, TileId.M8, TileId.P2, TileId.P6, TileId.P9,
        TileId.S1, TileId.S5, TileId.S9, TileId.E, TileId.S, TileId.W, TileId.P, TileId.C,
      ],
      melds: [
        [],
        [
          { type: 'pon', tiles: [TileId.M2, TileId.M2, TileId.M2], firstTile: TileId.M2, calledTile: TileId.M2, fromSeat: 0 },
          { type: 'pon', tiles: [TileId.P3, TileId.P3, TileId.P3], firstTile: TileId.P3, calledTile: TileId.P3, fromSeat: 2 },
        ],
        [],
        [],
      ],
      rivers: [
        Array.from({ length: 10 }, () => ({ tile: TileId.M3, tsumogiri: false })),
        [{ tile: TileId.C, tsumogiri: false }],
        [],
        [],
      ],
      legalActions: [
        { type: 'discard', tile: TileId.M4 },
        { type: 'discard', tile: TileId.C },
      ],
    };
    const foldRes = evaluateKdensFoldPolicy(foldCtx, false);
    expect(foldRes.folded).toBe(true);
    // TileId.C is genbutsu against threat seat 1, so it must be chosen over M4
    expect(foldRes.action?.tile).toBe(TileId.C);
  });

  it('matches MCR-Masters-Agents feature.py exact parity for melds, LAST, STEP/REST, and tenpai vecs', () => {
    // Tenpai-ready 14-tile hand: 1m2m3m 4s5s6s 7p8p9p E E E P P (discarding E -> 0-shanten waiting on E/P)
    const tenpaiHand = [
      TileId.M1, TileId.M2, TileId.M3,
      TileId.S4, TileId.S5, TileId.S6,
      TileId.P7, TileId.P8, TileId.P9,
      TileId.E, TileId.E, TileId.E,
      TileId.P, TileId.P,
    ];
    const ctx: AiDecisionContext = {
      seat: 0,
      roundWind: 0,
      hand: tenpaiHand,
      drawnTile: TileId.E,
      melds: [
        [{ type: 'ankan', tiles: [TileId.C, TileId.C, TileId.C, TileId.C], firstTile: TileId.C, fromSeat: 0, calledTile: TileId.C }],
        [{ type: 'pon', tiles: [TileId.M9, TileId.M9, TileId.M9], firstTile: TileId.M9, fromSeat: 0, calledTile: TileId.M9 }],
        [{ type: 'chi', tiles: [TileId.M4, TileId.M5, TileId.M6], firstTile: TileId.M4, fromSeat: 1, calledTile: TileId.M4 }],
        [
          { type: 'daiminkan', tiles: [TileId.N, TileId.N, TileId.N, TileId.N], firstTile: TileId.N, fromSeat: 2, calledTile: TileId.N },
          { type: 'ankan', tiles: [-1, -1, -1, -1], firstTile: -1, fromSeat: 3, calledTile: -1 },
        ],
      ],
      flowers: [[], [], [], []],
      rivers: [
        [{ tile: TileId.S1, tsumogiri: false, claimed: false }],
        [{ tile: TileId.S2, tsumogiri: false, claimed: false }],
        [{ tile: TileId.S3, tsumogiri: false, claimed: false }],
        [{ tile: TileId.S9, tsumogiri: false, claimed: false }], // kamicha (rel=3) last discard
      ],
      wallRemaining: 76,
      visibleCounts: new Array<number>(34).fill(0),
      lastDiscarder: 2,
      lastDiscardedTile: TileId.S3, // non-kamicha discard must NOT overwrite LAST
      phase: 'turn',
      legalActions: [{ type: 'discard', tile: TileId.E }],
      roundEvents: [
        { seq: 0, type: 'draw', seat: 0, tile: TileId.E },
        { seq: 1, type: 'play', seat: 0, tile: TileId.S1 },
        { seq: 2, type: 'draw', seat: 1, tile: TileId.S2 },
        { seq: 3, type: 'play', seat: 1, tile: TileId.S2 },
        { seq: 4, type: 'draw', seat: 2, tile: TileId.S3 },
        { seq: 5, type: 'play', seat: 2, tile: TileId.S3 },
        { seq: 6, type: 'draw', seat: 3, tile: TileId.S9 },
        { seq: 7, type: 'play', seat: 3, tile: TileId.S9 },
        { seq: 8, type: 'draw', seat: 0, tile: TileId.E },
      ],
    };

    const enc = encodeArthals60(ctx);

    // 1. KE (Pon, rel=1, M9=bz 8): exact value = 3
    expect(enc.obs[(0 + 1) * 36 + 8]).toBe(3);
    // 2. SHUN (Chi, rel=2, M4..M6=bz 3..5): exact value = 2 on all 3 tiles
    expect(enc.obs[(4 + 2) * 36 + 3]).toBe(2);
    expect(enc.obs[(4 + 2) * 36 + 4]).toBe(2);
    expect(enc.obs[(4 + 2) * 36 + 5]).toBe(2);
    // 3. GANG (Daiminkan, rel=3, N=bz 30): exact value = 4
    expect(enc.obs[(8 + 3) * 36 + 30]).toBe(4);
    // 4. ANGANG: self (rel=0) stays 0; opponent (rel=3) adds +4 at CONCEALED col 34
    expect(enc.obs[(12 + 0) * 36 + 33]).toBe(0);
    expect(enc.obs[(12 + 3) * 36 + 34]).toBe(4);
    // 5. LAST (ch 20): kamicha (rel=3) S9 (bz 17) = 1, non-kamicha S3 (bz 11) = 0
    expect(enc.obs[20 * 36 + 17]).toBe(1);
    expect(enc.obs[20 * 36 + 11]).toBe(0);
    // 6. STEP = own draw count (2), REST = [19, 20, 20, 20]
    expect(enc.vec[11]).toBe(2);
    expect(enc.vec[7]).toBe(19);
    expect(enc.vec[8]).toBe(20);
    expect(enc.vec[9]).toBe(20);
    expect(enc.vec[10]).toBe(20);
    // 7. Tenpai parity on discarding E (bz 27): SHAN_DIS = 0, SHAN_EXP = 10, HU_PROB = 0
    const noMeldTenpai = encodeArthals60({ ...ctx, melds: [[], [], [], []] });
    expect(noMeldTenpai.vec[83 + 27]).toBe(0);
    expect(noMeldTenpai.vec[48 + 27]).toBe(10);
    expect(noMeldTenpai.vec[13 + 27]).toBe(0);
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
