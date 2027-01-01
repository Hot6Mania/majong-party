/**
 * Exact 1:1 TypeScript port of `hzl-banana/Chinese-Standard-Mahjong`
 * (`RL_common_feature.py` + `SLV3_RLV1_feature.py` RichFeatureAgent)
 * for `RLV6_AUX_ORIG_SCOREFIX_m250` (PKU 2026 #1 / Botzone #1).
 *
 * Inputs:
 *   obs  : Float32Array [1, 96, 4, 9]
 *   vec  : Float32Array [1, 196]
 *   mask : Float32Array [1, 235] (CAIEST_OFFSETS layout)
 */

import { getEffectiveDraws } from '../../mcr/shanten.ts';
import { isFlowerTile, tileIdToBotzoneIdx } from '../../mcr/tiles.ts';
import type { AiDecisionContext } from '../../session/types.ts';
import { CAIEST_OFFSETS, buildActionMask235 } from './action235.ts';

export const HZL96_OBS_LEN = 96 * 4 * 9;
export const HZL96_VEC_LEN = 196;

export interface Hzl96Encoded {
  obs: Float32Array;  // [1, 96, 4, 9]
  vec: Float32Array;  // [1, 196]
  mask: Float32Array; // [1, 235]
  idxToAction: Map<number, AiDecisionContext['legalActions'][number]>;
}

export function encodeHzl96(ctx: AiDecisionContext): Hzl96Encoded {
  const obs = new Float32Array(HZL96_OBS_LEN);
  const vec = new Float32Array(HZL96_VEC_LEN);
  const { mask, idxToAction } = buildActionMask235(ctx.legalActions, CAIEST_OFFSETS);

  const fillPlane = (ch: number, val: number) => {
    if (val === 0) return;
    const base = ch * 36;
    for (let i = 0; i < 36; i++) obs[base + i] = val;
  };
  const setCell = (ch: number, col: number, val: number) => {
    obs[ch * 36 + col] = val;
  };
  const addCell = (ch: number, col: number, delta: number) => {
    obs[ch * 36 + col] += delta;
  };

  // Base planes 0..1: Seat wind & Prevalent wind
  setCell(0, 27 + ctx.seat, 1);
  setCell(1, 27 + ctx.roundWind, 1);
  // Rich plane 59: Seat wind
  setCell(59, 27 + ctx.seat, 1);

  // Hand counts (Botzone 0..33 & internal 0..33)
  const handBz = new Int8Array(34);
  const handInternal = new Array<number>(34).fill(0);
  let handCount = 0;
  for (const t of ctx.hand) {
    if (isFlowerTile(t)) continue;
    handCount++;
    handInternal[t]++;
    handBz[tileIdToBotzoneIdx(t)]++;
  }
  for (let bz = 0; bz < 34; bz++) {
    const c = Math.min(4, handBz[bz]);
    for (let k = 0; k < c; k++) setCell(2 + k, bz, 1);
    setCell(47, bz, handBz[bz] / 4.0);
    vec[12 + bz] = handBz[bz] / 4.0;
  }

  // Public discards, melds, and shownTiles (Botzone 0..33)
  const shownBz = new Int8Array(34);
  const knownInternal = new Int8Array(34);
  for (let i = 0; i < 34; i++) knownInternal[i] = handInternal[i];

  const wallPerPlayer = Math.max(0, ctx.wallRemaining) / 4.0;
  const wallNorm = Math.min(21, wallPerPlayer) / 21.0;

  for (let rel = 0; rel < 4; rel++) {
    const abs = (ctx.seat + rel) % 4;
    for (const r of ctx.rivers[abs]) {
      if (isFlowerTile(r.tile)) continue;
      const bz = tileIdToBotzoneIdx(r.tile);
      addCell(6 + rel, bz, 1);
      addCell(42 + rel, bz, 1);
      if (!r.claimed) {
        shownBz[bz]++;
        knownInternal[r.tile]++;
      }
    }

    let visibleMeldTiles = 0;
    for (const m of ctx.melds[abs]) {
      if (m.type === 'ankan') {
        visibleMeldTiles += 4;
        if (rel === 0 && m.firstTile >= 0 && !isFlowerTile(m.firstTile)) {
          const bz = tileIdToBotzoneIdx(m.firstTile);
          addCell(10 + rel, bz, 4);
          addCell(34 + rel, bz, 4);
          shownBz[bz] += 4;
          knownInternal[m.firstTile] += 4;
        }
        continue;
      }
      if (m.type === 'chi') {
        visibleMeldTiles += 3;
        for (const t of m.tiles) {
          if (t < 0 || isFlowerTile(t)) continue;
          const bz = tileIdToBotzoneIdx(t);
          addCell(10 + rel, bz, 1);
          addCell(26 + rel, bz, 1);
          shownBz[bz]++;
          knownInternal[t]++;
        }
      } else if (m.type === 'pon') {
        visibleMeldTiles += 3;
        if (m.firstTile >= 0 && !isFlowerTile(m.firstTile)) {
          const bz = tileIdToBotzoneIdx(m.firstTile);
          addCell(10 + rel, bz, 3);
          addCell(30 + rel, bz, 3);
          shownBz[bz] += 3;
          knownInternal[m.firstTile] += 3;
        }
      } else if (m.type === 'daiminkan' || m.type === 'shominkan') {
        visibleMeldTiles += 4;
        if (m.firstTile >= 0 && !isFlowerTile(m.firstTile)) {
          const bz = tileIdToBotzoneIdx(m.firstTile);
          addCell(10 + rel, bz, 4);
          addCell(34 + rel, bz, 4);
          shownBz[bz] += 4;
          knownInternal[m.firstTile] += 4;
        }
      }
    }

    // Tile walls (base 19..22, rich 51..54, vec 7..10)
    fillPlane(19 + rel, wallNorm);
    fillPlane(51 + rel, wallNorm);
    vec[7 + rel] = wallNorm;

    // Hand counts (rich 55..58 matches SLV3_RLV1_feature.py exact formula; vec 0..3)
    const richHandCnt = rel === 0 ? handCount : 13;
    fillPlane(55 + rel, richHandCnt / 14.0);
    if (rel === 0) {
      vec[0] = handCount / 14.0;
    } else {
      vec[rel] = Math.max(1, 13 - visibleMeldTiles) / 14.0;
    }
  }

  // Shown thermometer (base 14..17) + Unknown (rich 46) + vec[4, 46..113]
  let unknownSum = 0;
  for (let bz = 0; bz < 34; bz++) {
    const shCapped = Math.min(4, shownBz[bz]);
    for (let k = 0; k < shCapped; k++) setCell(14 + k, bz, 1);
    const knownCapped = Math.min(4, handBz[bz] + shownBz[bz]);
    const unk = Math.max(0, 4 - knownCapped);
    unknownSum += unk;
    setCell(46, bz, unk / 4.0);
    vec[46 + bz] = shCapped / 4.0;
    vec[80 + bz] = unk / 4.0;
  }
  vec[4] = unknownSum / 136.0;
  vec[5] = ctx.roundWind / 3.0;
  vec[6] = ctx.seat / 3.0;

  // Step counter: number of draws in roundEvents
  let drawSteps = 0;
  for (const ev of ctx.roundEvents) {
    if (ev.type === 'draw') drawSteps++;
  }
  vec[11] = Math.min(drawSteps, 128) / 128.0;

  // Last discarded tile & tileFrom
  if (ctx.lastDiscardedTile !== null && !isFlowerTile(ctx.lastDiscardedTile)) {
    const lastBz = tileIdToBotzoneIdx(ctx.lastDiscardedTile);
    setCell(18, lastBz, 1);
    setCell(48, lastBz, 1);
    vec[114 + lastBz] = 1.0;
  }
  if (ctx.lastDiscarder !== null) {
    const relFrom = (ctx.lastDiscarder - ctx.seat + 4) % 4;
    setCell(25, 27 + relFrom, 1);
    vec[193] = relFrom / 3.0;
  }

  // Flags: wallLast & aboutKong
  const wallLastVal = ctx.wallRemaining === 0 ? 1.0 : 0.0;
  const aboutKongVal = ctx.phase === 'robbing_kong' ? 1.0 : 0.0;
  fillPlane(23, wallLastVal);
  fillPlane(49, wallLastVal);
  fillPlane(24, aboutKongVal);
  fillPlane(50, aboutKongVal);
  vec[191] = wallLastVal;
  vec[192] = aboutKongVal;
  vec[194] = ctx.melds[ctx.seat].length / 4.0;
  vec[195] = ctx.rivers[ctx.seat].length / 32.0;

  // Action group counts (vec 183..190)
  const ranges: ReadonlyArray<[number, number]> = [
    [0, 1],
    [1, 2],
    [2, 36],
    [36, 99],
    [99, 133],
    [133, 167],
    [167, 201],
    [201, 235],
  ];
  for (let gi = 0; gi < ranges.length; gi++) {
    const [lo, hi] = ranges[gi];
    let s = 0;
    for (let i = lo; i < hi; i++) s += mask[i];
    vec[183 + gi] = s / 34.0;
  }

  // Shanten & useful-tile features (obs 60..94, vec 148..182)
  vec[148] = 1.0; // default pass_dist = 10/10
  for (let i = 0; i < 34; i++) vec[149 + i] = 1.0;

  const selfMelds = ctx.melds[ctx.seat].length;
  const knownArr = Array.from(knownInternal);
  if (selfMelds * 3 + handCount >= 14) {
    for (let t = 0; t < 34; t++) {
      if (handInternal[t] <= 0) continue;
      handInternal[t]--;
      const eff = getEffectiveDraws(handInternal, selfMelds, knownArr);
      handInternal[t]++;
      const bz = tileIdToBotzoneIdx(t);
      vec[149 + bz] = Math.min(10, eff.baseShanten) / 10.0;
      for (const u of eff.effectiveTiles) {
        setCell(61 + bz, tileIdToBotzoneIdx(u), 1.0);
      }
    }
  } else {
    const eff = getEffectiveDraws(handInternal, selfMelds, knownArr);
    vec[148] = Math.min(10, eff.baseShanten) / 10.0;
    for (const u of eff.effectiveTiles) {
      setCell(60, tileIdToBotzoneIdx(u), 1.0);
    }
  }

  return { obs, vec, mask, idxToAction };
}
