/**
 * Exact 1:1 TypeScript port of `MCR-Masters-Agents/agents/models/feature.py` (Arthals SelfVecModel).
 *
 * Observation tensor: 60 x 4 x 9 (2160 floats)
 *   0..3   : KE (Pon melds per relative seat; value = 3)
 *   4..7   : SHUN (Chi melds per relative seat; +2 on all 3 tiles of each sequence)
 *   8..11  : GANG (Open/added kongs per relative seat; value = 4)
 *   12..15 : ANGANG (Concealed kongs per relative seat; 0 for self, += 4 at col 34 for opponents)
 *   16..19 : PLAY (Discards per relative seat, counts)
 *   20     : LAST (Kamicha / rel=3 most recent discarded tile)
 *   21     : UNKNOWN (Remaining unknown tiles 0..4)
 *   22     : HAND (Own concealed hand counts)
 *   23     : PREVALENT_WIND
 *   24     : SEAT_WIND
 *   25     : SHANTEN_PASS (All theoretical effective draw mask for 13-tile hand)
 *   26..59 : SHANTEN_PLAY (All theoretical effective draw mask after discarding each of 34 tiles)
 *
 * Vector tensor: 117 floats
 *   0..3   : Players concealed hand counts (relative, tracked from roundEvents)
 *   4      : Unknown tile count
 *   5      : Prevalent wind (0..3)
 *   6      : Seat wind (0..3)
 *   7..10  : Tile wall remaining per relative seat (21 minus seat draws)
 *   11     : Step count (own draw count)
 *   12     : HU_PROB_PASS (always 0 in checkpoint.pkl training distribution)
 *   13..46 : HU_PROB_PLAY (always 0 in checkpoint.pkl training distribution)
 *   47     : SHAN_EXP_PASS (shanten - couldUseProb when shanten > 0; 10 at tenpai/illegal)
 *   48..81 : SHAN_EXP_PLAY (shanten - couldUseProb when shanten > 0; 10 at tenpai/illegal)
 *   82     : SHAN_DIS_PASS
 *   83..116: SHAN_DIS_PLAY (34)
 */

import { getEffectiveDraws } from '../../mcr/shanten.ts';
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

  const addCell = (ch: number, col: number, delta: number) => {
    obs[ch * 36 + col] += delta;
  };
  const setCell = (ch: number, col: number, val: number) => {
    obs[ch * 36 + col] = val;
  };

  // Winds
  setCell(23, 27 + ctx.roundWind, 1);
  setCell(24, 27 + ctx.seat, 1);

  // Own concealed hand
  const handInternal = new Array<number>(34).fill(0);
  for (const t of ctx.hand) {
    if (isFlowerTile(t)) continue;
    handInternal[t]++;
    const bz = tileIdToBotzoneIdx(t);
    addCell(22, bz, 1);
    unknownBz[bz] = Math.max(0, unknownBz[bz] - 1);
  }

  // Discards & Melds per relative seat
  for (let rel = 0; rel < 4; rel++) {
    const absSeat = (ctx.seat + rel) % 4;
    for (const r of ctx.rivers[absSeat]) {
      if (isFlowerTile(r.tile)) continue;
      const bz = tileIdToBotzoneIdx(r.tile);
      addCell(16 + rel, bz, 1);
      if (!r.claimed) {
        unknownBz[bz] = Math.max(0, unknownBz[bz] - 1);
      }
    }
    for (const m of ctx.melds[absSeat]) {
      if (m.type === 'pon') {
        const bz = tileIdToBotzoneIdx(m.firstTile);
        setCell(0 + rel, bz, 3);
        unknownBz[bz] = Math.max(0, unknownBz[bz] - 3);
      } else if (m.type === 'chi') {
        // feature.py increments SHUN twice (+2) on all 3 tiles of each sequence
        for (const t of m.tiles) {
          const bz = tileIdToBotzoneIdx(t);
          addCell(4 + rel, bz, 2);
          unknownBz[bz] = Math.max(0, unknownBz[bz] - 1);
        }
      } else if (m.type === 'daiminkan' || m.type === 'shominkan') {
        const bz = tileIdToBotzoneIdx(m.firstTile);
        setCell(8 + rel, bz, 4);
        unknownBz[bz] = Math.max(0, unknownBz[bz] - 4);
      } else if (m.type === 'ankan') {
        if (rel === 0 && m.firstTile >= 0) {
          // feature.py does not populate ANGANG channel for self, only marks tiles known
          const bz = tileIdToBotzoneIdx(m.firstTile);
          unknownBz[bz] = Math.max(0, unknownBz[bz] - 4);
        } else {
          // feature.py adds +4 at CONCEALED slot (col 34) for opponent concealed kong
          addCell(12 + rel, 34, 4);
        }
      }
    }
  }

  // LAST channel (ch 20): kamicha (rel = 3) most recent non-flower discard only
  const kamichaRiver = ctx.rivers[(ctx.seat + 3) % 4];
  for (let i = kamichaRiver.length - 1; i >= 0; i--) {
    const t = kamichaRiver[i].tile;
    if (!isFlowerTile(t)) {
      setCell(20, tileIdToBotzoneIdx(t), 1);
      break;
    }
  }

  // Replay roundEvents for exact PLAYERS_HAND[0..3], REST[0..3], STEP parity
  const playersHand = [13, 13, 13, 13];
  const tileWall = [21, 21, 21, 21];
  let selfStep = 0;

  if (ctx.roundEvents.length > 0) {
    for (const ev of ctx.roundEvents) {
      const rel = (ev.seat + 4 - ctx.seat) % 4;
      if (ev.type === 'draw') {
        tileWall[rel] = Math.max(0, tileWall[rel] - 1);
        if (rel === 0) {
          selfStep++;
        } else {
          playersHand[rel]++;
        }
      } else if (ev.type === 'play') {
        if (rel !== 0) playersHand[rel] = Math.max(1, playersHand[rel] - 1);
      } else if (ev.type === 'chi' || ev.type === 'pon') {
        if (rel !== 0) playersHand[rel] = Math.max(1, playersHand[rel] - 2);
      } else if (ev.type === 'daiminkan') {
        if (rel !== 0) playersHand[rel] = Math.max(1, playersHand[rel] - 3);
      } else if (ev.type === 'ankan') {
        if (rel !== 0) playersHand[rel] = Math.max(1, playersHand[rel] - 4);
      } else if (ev.type === 'shominkan') {
        if (rel !== 0) playersHand[rel] = Math.max(1, playersHand[rel] - 1);
      }
    }
  } else {
    // Fallback when synthetic contexts omit roundEvents
    for (let rel = 0; rel < 4; rel++) {
      const absSeat = (ctx.seat + rel) % 4;
      playersHand[rel] = Math.max(1, 13 - ctx.melds[absSeat].length * 3);
      tileWall[rel] = Math.min(21, Math.max(0, Math.floor(ctx.wallRemaining / 4)));
    }
    selfStep = ctx.rivers[ctx.seat].length + (ctx.phase === 'turn' ? 1 : 0);
  }
  playersHand[0] = ctx.hand.length;

  for (let rel = 0; rel < 4; rel++) {
    vec[0 + rel] = playersHand[rel];
    vec[7 + rel] = tileWall[rel];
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
  vec[11] = selfStep;

  // Initialize shanten vec defaults to 10 (illegal/tenpai default)
  for (let i = 47; i < 117; i++) vec[i] = 10;

  const selfMeldsCount = ctx.melds[ctx.seat].length;
  const denomUnknown = Math.max(1, totalUnknown);

  if (ctx.phase === 'claim' || ctx.phase === 'robbing_kong') {
    // 13-tile hand state -> SHANTEN_PASS (unfiltered theoretical effective draws, live prob via unknownBz)
    const eff = getEffectiveDraws(handInternal, selfMeldsCount);
    vec[82] = eff.baseShanten;
    let liveEff = 0;
    for (const t of eff.effectiveTiles) {
      const bz = tileIdToBotzoneIdx(t);
      setCell(25, bz, 1);
      liveEff += unknownBz[bz];
    }
    // Exact feature.py parity: at shanten == 0, HU_PROB stays 0 and SHAN_EXP stays 10
    if (eff.baseShanten > 0) {
      vec[47] = eff.baseShanten - liveEff / denomUnknown;
    }
  } else if (ctx.phase === 'turn') {
    // 14-tile hand state -> SHANTEN_PLAY per discardable tile
    for (let bz = 0; bz < 34; bz++) {
      const tid = botzoneIdxToTileId(bz);
      if (handInternal[tid] <= 0) continue;
      handInternal[tid]--;
      const eff = getEffectiveDraws(handInternal, selfMeldsCount);
      handInternal[tid]++;
      vec[83 + bz] = eff.baseShanten;
      let liveEff = 0;
      for (const t of eff.effectiveTiles) {
        const wbz = tileIdToBotzoneIdx(t);
        setCell(26 + bz, wbz, 1);
        liveEff += unknownBz[wbz];
      }
      // Exact feature.py parity: at shanten == 0, HU_PROB stays 0 and SHAN_EXP stays 10
      if (eff.baseShanten > 0) {
        vec[48 + bz] = eff.baseShanten - liveEff / denomUnknown;
      }
    }
  }

  const { mask, idxToAction } = buildActionMask235(ctx.legalActions, ARTHALS_OFFSETS);
  return { obs, vec, mask, idxToAction };
}
