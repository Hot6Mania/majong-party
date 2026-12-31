import { describe, expect, it } from 'vitest';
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
});
