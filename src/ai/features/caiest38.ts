/**
 * Exact 1:1 TypeScript port of `Dannibal/ijcai-mahjong-ckpts-2026/champion/feature.py`
 * (`caiest` 38x4x9 feature space + 235-action legal mask).
 *
 * Channels (38 x 36 -> reshaped to 38 x 4 x 9):
 *   0       : SEAT_WIND      (1 at F1..F4 = idx 27..30)
 *   1       : PREVALENT_WIND (1 at F1..F4 = idx 27..30)
 *   2..5    : HAND           (4-level thermometer for own concealed hand counts)
 *   6..21   : DISCARD        (4 relative seats x 4-level thermometer for discards)
 *   22..37  : MELDS          (4 relative seats x 4-level thermometer for public meld tiles)
 *
 * Tile index order along the 36 columns (4 rows x 9 cols):
 *   0..8   : W1..W9 (Manzu)
 *   9..17  : T1..T9 (Souzu)
 *   18..26 : B1..B9 (Pinzu)
 *   27..30 : F1..F4 (Winds E,S,W,N)
 *   31..33 : J1..J3 (Dragons P,F,C)
 *   34..35 : zero padding
 */

import { isFlowerTile, tileIdToBotzoneIdx } from '../../mcr/tiles.ts';
import type { AiDecisionContext } from '../../session/types.ts';
import { CAIEST_OFFSETS, buildActionMask235 } from './action235.ts';

export const CAIEST_OBS_CHANNELS = 38;
export const CAIEST_OBS_LEN = 38 * 4 * 9; // 1368

export interface Caiest38Encoded {
  obs: Float32Array; // shape [1, 38, 4, 9]
  mask: Float32Array; // shape [1, 235]
  idxToAction: Map<number, AiDecisionContext['legalActions'][number]>;
}

export function encodeCaiest38(ctx: AiDecisionContext): Caiest38Encoded {
  const obs = new Float32Array(CAIEST_OBS_LEN);
  const setCell = (ch: number, col: number, val = 1) => {
    obs[ch * 36 + col] = val;
  };

  // Channel 0: Seat Wind (27 + seat)
  setCell(0, 27 + ctx.seat, 1);
  // Channel 1: Prevalent Wind (27 + roundWind)
  setCell(1, 27 + ctx.roundWind, 1);

  // Channels 2..5: Own concealed hand (thermometer encoding 1..count)
  const handCnt = new Int8Array(34);
  for (const t of ctx.hand) {
    if (isFlowerTile(t)) continue;
    handCnt[tileIdToBotzoneIdx(t)]++;
  }
  for (let i = 0; i < 34; i++) {
    const cnt = Math.min(4, handCnt[i]);
    for (let k = 0; k < cnt; k++) setCell(2 + k, i, 1);
  }

  // Channels 6..21: Discards per relative seat (0=self, 1=shimo, 2=toi, 3=kami)
  for (let rel = 0; rel < 4; rel++) {
    const absSeat = (ctx.seat + rel) % 4;
    const discCnt = new Int8Array(34);
    for (const r of ctx.rivers[absSeat]) {
      if (isFlowerTile(r.tile)) continue;
      discCnt[tileIdToBotzoneIdx(r.tile)]++;
    }
    const baseCh = 6 + rel * 4;
    for (let i = 0; i < 34; i++) {
      const cnt = Math.min(4, discCnt[i]);
      for (let k = 0; k < cnt; k++) setCell(baseCh + k, i, 1);
    }
  }

  // Channels 22..37: Public meld tiles per relative seat (matches champion/feature.py HALF_FLUSH)
  for (let rel = 0; rel < 4; rel++) {
    const absSeat = (ctx.seat + rel) % 4;
    const meldCnt = new Int8Array(34);
    for (const m of ctx.melds[absSeat]) {
      // Opponent's concealed kong is masked (-1) and skipped just like 'CONCEALED' in champion/feature.py
      if (m.type === 'ankan' && rel !== 0) continue;
      for (const t of m.tiles) {
        if (t < 0 || isFlowerTile(t)) continue;
        meldCnt[tileIdToBotzoneIdx(t)]++;
      }
    }
    const baseCh = 22 + rel * 4;
    for (let i = 0; i < 34; i++) {
      const cnt = Math.min(4, meldCnt[i]);
      for (let k = 0; k < cnt; k++) setCell(baseCh + k, i, 1);
    }
  }

  const { mask, idxToAction } = buildActionMask235(ctx.legalActions, CAIEST_OFFSETS);
  return { obs, mask, idxToAction };
}
