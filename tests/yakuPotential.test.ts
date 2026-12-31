import { describe, expect, it } from 'vitest';
import { buildScoreHand } from '../src/mcr/mcrGame.ts';
import { evaluateDiscardTenpaiOptions, evaluateTenpaiWaits } from '../src/mcr/tenpaiCalculator.ts';
import { TileId } from '../src/mcr/tiles.ts';
import { analyzeHandYakuPotential, evaluateFuroSafety } from '../src/mcr/yakuPotential.ts';

describe('MCR 8-Fan Yaku Potential & Furo Safety Guide', () => {
  it('identifies Seven Pairs (칠대 24점) and alerts when 1-shanten', () => {
    // 6 pairs + 1 lone tile -> 1-shanten for Seven Pairs (24 fan)
    const hand = [
      TileId.M1, TileId.M1, TileId.M4, TileId.M4,
      TileId.P2, TileId.P2, TileId.P8, TileId.P8,
      TileId.S3, TileId.S3, TileId.S7, TileId.S7,
      TileId.E,
    ];
    const pot = analyzeHandYakuPotential(hand, [], 0, 0);
    expect(pot.routes.some((r) => r.id === 'seven_pairs')).toBe(true);
    expect(pot.specialAlert).toContain('칠대');
  });

  it('identifies Full Flush (청일색 24점) and Pure Straight (청룡 16점) routes', () => {
    const hand = [
      TileId.M1, TileId.M2, TileId.M3,
      TileId.M4, TileId.M5, TileId.M6,
      TileId.M7, TileId.M8, TileId.M9,
      TileId.M2, TileId.M3, TileId.M5, TileId.M5,
    ];
    const pot = analyzeHandYakuPotential(hand, [], 0, 0);
    expect(pot.routes.some((r) => r.id === 'full_flush')).toBe(true);
    expect(pot.routes.some((r) => r.id === 'pure_straight_0')).toBe(true);
  });

  it('warns when breaking Menzen without a clear 8-fan route, and marks Dragon Pon safe', () => {
    const hand = [
      TileId.M2, TileId.M3, TileId.P4, TileId.P5,
      TileId.S6, TileId.S7, TileId.S8, TileId.M7, TileId.M8,
      TileId.P2, TileId.P2, TileId.C, TileId.C,
    ];
    const chiWarn = evaluateFuroSafety(hand, [], TileId.M1, 'chi', 0, 0);
    expect(chiWarn.status).toBe('caution');

    const dragonSafe = evaluateFuroSafety(hand, [], TileId.C, 'pon', 0, 0);
    expect(dragonSafe.status).toBe('safe');
    expect(dragonSafe.label).toContain('역패');
  });

  it('subtracts own concealed tiles from remaining wait count (Tanki 1 held + 2 visible = 1 remaining)', () => {
    // Tanki wait on M5: 4 complete sets + single M5 in hand, 2 copies of M5 already discarded
    const concealed = [
      TileId.M1, TileId.M2, TileId.M3,
      TileId.P1, TileId.P2, TileId.P3,
      TileId.S4, TileId.S5, TileId.S6,
      TileId.E, TileId.E, TileId.E,
      TileId.M5,
    ];
    const vis = new Array<number>(34).fill(0);
    vis[TileId.M5] = 2; // 2 in rivers + 1 in own concealed hand = 3 accounted -> only 1 remaining!
    const sh = buildScoreHand(concealed, []);
    const waits = evaluateTenpaiWaits(sh, vis, TileId.E, TileId.E);
    const m5Wait = waits.find((w) => w.tile === TileId.M5);
    expect(m5Wait).toBeDefined();
    expect(m5Wait!.remaining).toBe(1);

    // Open Chi (456m) already included in visibleCounts + 1 M5 in hand + 1 M5 in river -> 1 remaining (no double-count!)
    const openChiConcealed = [
      TileId.P1, TileId.P2, TileId.P3,
      TileId.S4, TileId.S5, TileId.S6,
      TileId.E, TileId.E, TileId.E,
      TileId.M5,
    ];
    const visOpen = new Array<number>(34).fill(0);
    visOpen[TileId.M4] = 1;
    visOpen[TileId.M5] = 2; // 1 from own open chi 456m + 1 in river
    visOpen[TileId.M6] = 1;
    const opts = evaluateDiscardTenpaiOptions(
      [...openChiConcealed, TileId.N],
      [{ type: 0, tile: TileId.M4, isOpened: true }],
      visOpen,
      TileId.E,
      TileId.E,
    );
    const discN = opts.get(TileId.N);
    expect(discN).toBeDefined();
    expect(discN!.waits.find((w) => w.tile === TileId.M5)?.remaining).toBe(1);
  });
});
