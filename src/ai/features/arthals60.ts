/**
 * TypeScript port of `MCR-Masters-Agents/agents/models/feature.py` (Arthals SelfVecModel).
 *
 * Observation tensor: 60 x 4 x 9 (2160 floats)
 *   0..3   : KE (Pon melds per relative seat)
 *   4..7   : SHUN (Chi melds per relative seat, placed at middle tile)
 *   8..11  : GANG (Open kongs per relative seat)
 *   12..15 : ANGANG (Concealed kongs per relative seat; tile=34 for opponent)
 *   16..19 : PLAY (Discards per relative seat, counts)
 *   20     : LAST (Last discarded tile)
 *   21     : UNKNOWN (Remaining unknown tiles 0..4)
 *   22     : HAND (Own concealed hand counts)
 *   23     : PREVALENT_WIND
 *   24     : SEAT_WIND
 *   25     : SHANTEN_PASS (Effective draw mask for 13-tile hand)
 *   26..59 : SHANTEN_PLAY (Effective draw mask after discarding each of 34 tiles)
 *
 * Vector tensor: 117 floats
 *   0..3   : Players concealed hand counts (relative)
 *   4      : Unknown tile count
 *   5      : Prevalent wind (0..3)
 *   6      : Seat wind (0..3)
 *   7..10  : Tile wall remaining per seat (approx wallRemaining / 4)
 *   11     : Step count
 *   12     : HU_PROB_PASS
 *   13..46 : HU_PROB_PLAY (34)
 *   47     : SHAN_EXP_PASS
 *   48..81 : SHAN_EXP_PLAY (34)
 *   82     : SHAN_DIS_PASS
 *   83..116: SHAN_DIS_PLAY (34)
 */

import { getEffectiveDraws, mcrShanten } from '../../mcr/shanten.ts';
import { botzoneIdxToTileId, isFlowerTile, tileIdToBotzoneIdx } from '../../mcr/tiles.ts';
import type { AiDecisionContext } from '../../session/types.ts';
import { ARTHALS_OFFSETS, buildActionMask235 } from './action235.ts';

export const ARTHALS_OBS_LEN = 60 * 4 * 9;
export const ARTHALS_VEC_LEN = 117;

export interface Arthals60Encoded {
  obs: Float32Array;  // [1, 60, 4, 9]
  vec: Float32Array;  // [1, 117]
  mask: Float32Array; // [1, 235]
  idxToAction: Map<number, AiDecisionContext['legalActions'][number]>;
}

export function encodeArthals60(ctx: AiDecisionContext): Arthals60Encoded {
  const obs = new Float32Array(ARTHALS_OBS_LEN);
  const vec = new Float32Array(ARTHALS_VEC_LEN);

  // Initialize unknown counts = 4 for 0..33
  const unknownBz = new Int8Array(34).fill(4);
  const knownInternal = new Int8Array(34);

  const addCell = (ch: number, col: number, delta: number) => {
    obs[ch * 36 + col] += delta;
  };
  const setCell = (ch: number, col: number, val: number) => {
    obs[ch * 36 + col] = val;
  };

  // Winds
  setCell(23, 27 + ctx.roundWind, 1);
  setCell(24, 27 + ctx.seat, 1);

  // Hand
  const handInternal = new Array<number>(34).fill(0);
  for (const t of ctx.hand) {
    if (isFlowerTile(t)) continue;
    handInternal[t]++;
    const bz = tileIdToBotzoneIdx(t);
    addCell(22, bz, 1);
    unknownBz[bz] = Math.max(0, unknownBz[bz] - 1);
    knownInternal[t]++;
  }

  // Discards & Melds per relative seat
  let totalDiscards = 0;
  for (let rel = 0; rel < 4; rel++) {
    const absSeat = (ctx.seat + rel) % 4;
    for (const r of ctx.rivers[absSeat]) {
      totalDiscards++;
      if (isFlowerTile(r.tile)) continue;
      const bz = tileIdToBotzoneIdx(r.tile);
      addCell(16 + rel, bz, 1);
      if (!r.claimed) {
        unknownBz[bz] = Math.max(0, unknownBz[bz] - 1);
        knownInternal[r.tile]++;
      }
    }
    for (const m of ctx.melds[absSeat]) {
      if (m.type === 'pon') {
        const bz = tileIdToBotzoneIdx(m.firstTile);
        addCell(0 + rel, bz, 1);
        unknownBz[bz] = Math.max(0, unknownBz[bz] - 3);
        knownInternal[m.firstTile] += 3;
      } else if (m.type === 'chi') {
        const midBz = tileIdToBotzoneIdx(m.firstTile + 1);
        addCell(4 + rel, midBz, 1);
        for (const t of m.tiles) {
          const bz = tileIdToBotzoneIdx(t);
          unknownBz[bz] = Math.max(0, unknownBz[bz] - 1);
          knownInternal[t]++;
        }
      } else if (m.type === 'daiminkan' || m.type === 'shominkan') {
        const bz = tileIdToBotzoneIdx(m.firstTile);
        addCell(8 + rel, bz, 1);
        unknownBz[bz] = Math.max(0, unknownBz[bz] - 4);
        knownInternal[m.firstTile] += 4;
      } else if (m.type === 'ankan') {
        if (rel === 0 && m.firstTile >= 0) {
          const bz = tileIdToBotzoneIdx(m.firstTile);
          addCell(12 + rel, bz, 1);
          unknownBz[bz] = Math.max(0, unknownBz[bz] - 4);
          knownInternal[m.firstTile] += 4;
        } else {
          addCell(12 + rel, 34, 1); // CONCEALED slot
        }
      }
    }

    // Player hand count estimate
    const meldsCount = ctx.melds[absSeat].length;
    const estHand = absSeat === ctx.seat ? ctx.hand.length : Math.max(1, 13 - meldsCount * 3);
    vec[0 + rel] = estHand;
    vec[7 + rel] = Math.floor(ctx.wallRemaining / 4);
  }

  // Last discarded tile
  if (ctx.lastDiscardedTile !== null && !isFlowerTile(ctx.lastDiscardedTile)) {
    setCell(20, tileIdToBotzoneIdx(ctx.lastDiscardedTile), 1);
  }

  // Unknown channel & sum
  let totalUnknown = 0;
  for (let i = 0; i < 34; i++) {
    setCell(21, i, unknownBz[i]);
    totalUnknown += unknownBz[i];
  }
  vec[4] = totalUnknown;
  vec[5] = ctx.roundWind;
  vec[6] = ctx.seat;
  vec[11] = totalDiscards;

  // Initialize shanten vec defaults to 10 (illegal)
  for (let i = 47; i < 117; i++) vec[i] = 10;

  const selfMeldsCount = ctx.melds[ctx.seat].length;
  const knownArr = Array.from(knownInternal);
  const denomUnknown = Math.max(1, totalUnknown);

  if (ctx.phase === 'claim' || ctx.phase === 'robbing_kong') {
    // 13-tile hand state -> SHANTEN_PASS
    const eff = getEffectiveDraws(handInternal, selfMeldsCount, knownArr);
    vec[82] = eff.baseShanten;
    const probImprove = Math.min(1, eff.effectiveCount / denomUnknown);
    vec[47] = eff.baseShanten - probImprove;
    if (eff.baseShanten === 0) vec[12] = probImprove;
    for (const t of eff.effectiveTiles) {
      setCell(25, tileIdToBotzoneIdx(t), 1);
    }
  } else if (ctx.phase === 'turn') {
    // 14-tile hand state -> SHANTEN_PLAY per discardable tile
    for (let bz = 0; bz < 34; bz++) {
      const tid = botzoneIdxToTileId(bz);
      if (handInternal[tid] <= 0) continue;
      handInternal[tid]--;
      const eff = getEffectiveDraws(handInternal, selfMeldsCount, knownArr);
      handInternal[tid]++;
      vec[83 + bz] = eff.baseShanten;
      const probImprove = Math.min(1, eff.effectiveCount / denomUnknown);
      vec[48 + bz] = eff.baseShanten - probImprove;
      if (eff.baseShanten === 0) vec[13 + bz] = probImprove;
      for (const t of eff.effectiveTiles) {
        setCell(26 + bz, tileIdToBotzoneIdx(t), 1);
      }
    }
    // Keep mcrShanten referenced for future extensions
    void mcrShanten;
  }

  const { mask, idxToAction } = buildActionMask235(ctx.legalActions, ARTHALS_OFFSETS);
  return { obs, vec, mask, idxToAction };
}
