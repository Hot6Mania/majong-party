/**
 * Zero-download built-in MCR Heuristic Bots (3 distinct personalities):
 *  - `builtin-beginner`   : Simple shanten-first play with gentle noise
 *  - `builtin-tactical`   : 8-fan awareness (flush, simples, dragons/winds, 7-pairs, tenpai fan check) + safe discard bias
 *  - `builtin-aggressive` : High-fan hunter (FullFlush, HalfFlush, AllPungs, Dragons, SevenPairs, Knitted)
 */

import type { McrLegalAction } from '../../mcr/mcrGame.ts';
import { getEffectiveDraws, mcrShanten } from '../../mcr/shanten.ts';
import { evaluateDiscardTenpaiOptions } from '../../mcr/tenpaiCalculator.ts';
import {
  TileId,
  isDragonTile,
  isFlowerTile,
  isHonorTile,
  isNumberTile,
  isTerminalTile,
  isWindTile,
  tileNumber,
  tileSuitGroup,
} from '../../mcr/tiles.ts';
import type { AiCandidateHint, AiDecisionContext, AiDecisionOutput } from '../../session/types.ts';
import { formatActionLabelKo } from '../features/action235.ts';

function handToCounts(hand: readonly number[]): number[] {
  const c = new Array<number>(34).fill(0);
  for (const t of hand) {
    if (!isFlowerTile(t)) c[t]++;
  }
  return c;
}

/** Estimate potential MCR 8-fan synergy of a 13-tile hand + melds */
function estimateMcrFanPotential(
  counts: readonly number[],
  ctx: AiDecisionContext,
  aggressive: boolean,
): number {
  let score = 0;
  const selfMelds = ctx.melds[ctx.seat];
  const suitCounts = { M: 0, P: 0, S: 0, H: 0 };

  for (let t = 0; t < 34; t++) {
    const n = counts[t];
    if (n === 0) continue;
    const g = tileSuitGroup(t);
    if (g === 'M' || g === 'P' || g === 'S') suitCounts[g] += n;
    else suitCounts.H += n;
  }
  for (const m of selfMelds) {
    const g = tileSuitGroup(m.firstTile);
    if (g === 'M' || g === 'P' || g === 'S') suitCounts[g] += 3;
    else suitCounts.H += 3;
  }

  const maxSuit = Math.max(suitCounts.M, suitCounts.P, suitCounts.S);
  const total = suitCounts.M + suitCounts.P + suitCounts.S + suitCounts.H;

  // Flush (HalfFlush 6 / FullFlush 24)
  if (maxSuit + suitCounts.H >= total - 1) score += aggressive ? 4.5 : 2.8;
  if (maxSuit >= total - 1 && suitCounts.H === 0) score += aggressive ? 6.0 : 3.5;

  // Dragon & valuable wind pairs/triplets (2~6 fan)
  for (let t = TileId.P; t <= TileId.C; t++) {
    if (counts[t] >= 3) score += 2.6;
    else if (counts[t] === 2) score += 1.2;
  }
  const seatW = TileId.E + ctx.seat;
  const roundW = TileId.E + ctx.roundWind;
  for (const w of [seatW, roundW]) {
    if (counts[w] >= 3) score += 2.2;
    else if (counts[w] === 2) score += 1.0;
  }

  // AllSimples (단요 2)
  let nonSimple = 0;
  for (let t = 0; t < 34; t++) {
    if (counts[t] > 0 && (isHonorTile(t) || isTerminalTile(t))) nonSimple += counts[t];
  }
  if (nonSimple === 0 && selfMelds.every((m) => isNumberTile(m.firstTile) && tileNumber(m.firstTile) >= 2 && tileNumber(m.firstTile) <= 6)) {
    score += 1.8;
  }

  // AllPungs (팽팽화 6) & SevenPairs (칠대 24)
  let pairs = 0;
  let triplets = selfMelds.filter((m) => m.type !== 'chi').length;
  for (let t = 0; t < 34; t++) {
    if (counts[t] >= 3) triplets++;
    else if (counts[t] === 2) pairs++;
  }
  if (triplets + pairs >= 4) score += aggressive ? 3.2 : 1.6;
  if (selfMelds.length === 0 && pairs >= 5) score += aggressive ? 5.0 : 3.0;

  return score;
}

/** Simple safety score of discarding tile `t` (higher = safer) */
function discardSafetyScore(t: number, ctx: AiDecisionContext): number {
  let safe = 0;
  // Already visible in rivers/melds -> safer
  const vis = ctx.visibleCounts[t] ?? 0;
  safe += vis * 0.45;
  // Honors and terminals generally safer late game
  if (isHonorTile(t)) safe += 0.5;
  else if (isTerminalTile(t)) safe += 0.25;
  // Avoid discarding tiles adjacent to opponent's recent discards? Slight bonus if tile was just discarded
  for (let s = 0; s < 4; s++) {
    if (s === ctx.seat) continue;
    const rv = ctx.rivers[s];
    if (rv.some((r) => r.tile === t)) safe += 0.35;
  }
  return safe;
}

export function runHeuristicBot(modelId: string, ctx: AiDecisionContext): AiDecisionOutput {
  const start = performance.now();
  const legal = ctx.legalActions;

  // Always auto-take Flower or Hu immediately!
  const flowerAct = legal.find((a) => a.type === 'flower');
  if (flowerAct) {
    return {
      chosen: flowerAct,
      candidates: [{ action: flowerAct, label: formatActionLabelKo(flowerAct), prob: 1 }],
      latencyMs: performance.now() - start,
      engineLabel: modelId,
    };
  }
  const huAct = legal.find((a) => a.type === 'hu');
  if (huAct) {
    return {
      chosen: huAct,
      candidates: [{ action: huAct, label: formatActionLabelKo(huAct), prob: 1 }],
      latencyMs: performance.now() - start,
      engineLabel: modelId,
    };
  }

  const isBeginner = modelId === 'builtin-beginner';
  const isAggressive = modelId === 'builtin-aggressive';
  const selfMelds = ctx.melds[ctx.seat];
  const meldsCount = selfMelds.length;
  const counts = handToCounts(ctx.hand);

  // Known tiles = visible + own hand
  const known = [...ctx.visibleCounts];
  for (let t = 0; t < 34; t++) known[t] = Math.min(4, (known[t] ?? 0) + counts[t]);

  const scored: Array<{ action: McrLegalAction; value: number }> = [];

  if (ctx.phase === 'claim' || ctx.phase === 'robbing_kong') {
    const baseSh = mcrShanten(counts, meldsCount).shanten;
    const baseFan = isBeginner ? 0 : estimateMcrFanPotential(counts, ctx, isAggressive);

    for (const act of legal) {
      if (act.type === 'skip') {
        scored.push({ action: act, value: 0 });
        continue;
      }
      if (act.type === 'pon' && act.tile !== undefined) {
        const next = [...counts];
        next[act.tile] -= 2;
        const nextSh = mcrShanten(next, meldsCount + 1).shanten;
        const isValuableHonor =
          isDragonTile(act.tile) ||
          act.tile === TileId.E + ctx.seat ||
          act.tile === TileId.E + ctx.roundWind;
        let val = (baseSh - nextSh) * 4.0 + (isValuableHonor ? 3.2 : -0.6);
        if (isAggressive && isValuableHonor) val += 1.5;
        if (isBeginner) val -= 1.2;
        scored.push({ action: act, value: val });
      } else if (act.type === 'daiminkan' && act.tile !== undefined) {
        const isVal = isDragonTile(act.tile) || isWindTile(act.tile);
        scored.push({ action: act, value: isVal ? 3.5 : 0.8 });
      } else if (act.type === 'chi' && act.consume) {
        const next = [...counts];
        next[act.consume[0]]--;
        next[act.consume[1]]--;
        const nextSh = mcrShanten(next, meldsCount + 1).shanten;
        const nextFan = isBeginner ? 0 : estimateMcrFanPotential(next, ctx, isAggressive);
        // Be conservative about chi in MCR unless it preserves/builds 8-fan or drops to tenpai!
        let val = (baseSh - nextSh) * 3.0 + (nextFan - baseFan) * 0.9 - (meldsCount === 0 ? 2.4 : 1.0);
        if (nextSh === 0 && !isBeginner) val += 1.5;
        scored.push({ action: act, value: val });
      } else {
        scored.push({ action: act, value: -1 });
      }
    }
  } else {
    // Turn phase: evaluate discards, ankan, shominkan
    const scoreBlocks = selfMelds.map((m) => ({
      type: m.type === 'chi' ? 0 : m.type === 'pon' ? 1 : 2,
      tile: m.firstTile,
      isOpened: m.type !== 'ankan',
    }));
    const tenpaiMap = isBeginner
      ? new Map()
      : evaluateDiscardTenpaiOptions(
          ctx.hand,
          scoreBlocks,
          ctx.visibleCounts,
          TileId.E + ctx.seat,
          TileId.E + ctx.roundWind,
        );

    const lateFactor = ctx.wallRemaining < 30 ? 1.5 : 0.3;

    for (const act of legal) {
      if (act.type === 'ankan') {
        scored.push({ action: act, value: isAggressive ? 12 : 8 });
        continue;
      }
      if (act.type === 'shominkan') {
        scored.push({ action: act, value: ctx.wallRemaining > 20 ? 5 : -2 });
        continue;
      }
      if (act.type === 'discard' && act.tile !== undefined) {
        const t = act.tile;
        counts[t]--;
        const eff = getEffectiveDraws(counts, meldsCount, known);
        const fanPot = isBeginner ? 0 : estimateMcrFanPotential(counts, ctx, isAggressive);
        counts[t]++;

        let val = -eff.baseShanten * 10.0 + Math.min(eff.effectiveCount, 28) * 0.38 + fanPot;

        // Huge bonus if discarding `t` puts us in 8-fan eligible Tenpai!
        const tp = tenpaiMap.get(t);
        if (tp) {
          if (tp.hasEligible8FanWait) {
            val += 18.0 + tp.totalRemaining * 1.1 + Math.min(tp.maxFan, 32) * 0.25;
          } else {
            // Tenpai but < 8 fan (chicken wait unless no-fan? scoreCalculator already checks chicken hand!)
            val += 2.0;
          }
        }

        // Defense safety bias in tactical mode
        if (!isBeginner) {
          val += discardSafetyScore(t, ctx) * (isAggressive ? 0.25 : 0.9) * lateFactor;
        } else {
          // Slight randomness for beginner
          val += (Math.random() - 0.5) * 3.0;
        }

        scored.push({ action: act, value: val });
      }
    }
  }

  scored.sort((a, b) => b.value - a.value);
  const maxV = scored[0]?.value ?? 0;
  let sumE = 0;
  const exps = scored.map((s) => {
    const e = Math.exp(Math.max(-30, (s.value - maxV) * 0.8));
    sumE += e;
    return { action: s.action, e };
  });

  const candidates: AiCandidateHint[] = exps.map(({ action, e }) => ({
    action,
    label: formatActionLabelKo(action),
    prob: sumE > 0 ? e / sumE : 1 / exps.length,
  }));

  return {
    chosen: candidates[0]?.action ?? legal[0],
    candidates,
    latencyMs: performance.now() - start,
    engineLabel: modelId,
  };
}
