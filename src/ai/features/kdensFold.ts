/**
 * Exact TypeScript port of Dannibal's `bot_KDENS_fold32.zip` (`fold_policy.py`)
 * Coherent Defensive Fold Policy layered on top of `KDens3` ensemble.
 *
 * Latch rule:
 *   Once `ownDiscards >= 10` AND (`anyOpponentMelds >= 2 && bestShanten >= 2` OR `bestShanten >= 3`),
 *   the seat latches into coherent fold for the rest of the round:
 *     - Always takes legal Hu (handled upstream before fold).
 *     - PASSes all Chi / Pon / Kong claims.
 *     - On own turn, discards the safest tile ranked lexicographically by:
 *         1. Genbutsu against ALL melded threats (0) > ANY threat (1) > non-genbutsu (2)
 *         2. Honor tile with >= 3 visible copies (0) > others (1)
 *         3. Higher visible copy count (-seen)
 *         4. Honor (0) > Terminal (1) > Middle suited (2)
 */

import type { McrLegalAction } from '../../mcr/mcrGame.ts';
import { getEffectiveDraws } from '../../mcr/shanten.ts';
import { isFlowerTile, isHonorTile, isTerminalTile } from '../../mcr/tiles.ts';
import type { AiDecisionContext } from '../../session/types.ts';

const FOLD_MIN_TURN = 10;
const FOLD_MIN_MELDS = 2;
const FOLD_SHANTEN_THREAT = 2;
const FOLD_SHANTEN_DEAD = 3;

export interface KdensFoldDecision {
  folded: boolean;
  action: McrLegalAction | null;
}

export function evaluateKdensFoldPolicy(
  ctx: AiDecisionContext,
  alreadyFolded: boolean,
): KdensFoldDecision {
  let folded = alreadyFolded;

  const threats: number[] = [];
  for (let s = 0; s < 4; s++) {
    if (s !== ctx.seat && ctx.melds[s].length >= FOLD_MIN_MELDS) {
      threats.push(s);
    }
  }

  if (!folded && ctx.phase === 'turn' && ctx.rivers[ctx.seat].length >= FOLD_MIN_TURN) {
    const handCounts = new Array<number>(34).fill(0);
    for (const t of ctx.hand) {
      if (!isFlowerTile(t)) handCounts[t]++;
    }
    const meldsCount = ctx.melds[ctx.seat].length;
    let bestShanten = 99;
    for (let t = 0; t < 34; t++) {
      if (handCounts[t] <= 0) continue;
      handCounts[t]--;
      const eff = getEffectiveDraws(handCounts, meldsCount, ctx.visibleCounts);
      handCounts[t]++;
      if (eff.baseShanten < bestShanten) bestShanten = eff.baseShanten;
    }
    if ((threats.length > 0 && bestShanten >= FOLD_SHANTEN_THREAT) || bestShanten >= FOLD_SHANTEN_DEAD) {
      folded = true;
    }
  }

  if (!folded) {
    return { folded: false, action: null };
  }

  if (ctx.phase !== 'turn') {
    const skip = ctx.legalActions.find((a) => a.type === 'skip');
    return { folded: true, action: skip ?? ctx.legalActions[0] ?? null };
  }

  const discards = ctx.legalActions.filter(
    (a) => a.type === 'discard' && a.tile !== undefined && !isFlowerTile(a.tile),
  );
  if (discards.length === 0) {
    return { folded: true, action: ctx.legalActions[0] ?? null };
  }

  const threatRivers = threats.map((s) => new Set(ctx.rivers[s].map((r) => r.tile)));
  const safetyKey = (tile: number): [number, number, number, number] => {
    const genAll = threatRivers.length > 0 && threatRivers.every((set) => set.has(tile));
    const genAny = threatRivers.some((set) => set.has(tile));
    const honor = isHonorTile(tile);
    const term = isTerminalTile(tile);
    const seen = ctx.visibleCounts[tile] ?? 0;
    return [
      genAll ? 0 : genAny ? 1 : 2,
      honor && seen >= 3 ? 0 : 1,
      -seen,
      honor ? 0 : term ? 1 : 2,
    ];
  };

  let best = discards[0];
  let bestKey = safetyKey(best.tile!);
  for (let i = 1; i < discards.length; i++) {
    const cand = discards[i];
    const k = safetyKey(cand.tile!);
    for (let d = 0; d < 4; d++) {
      if (k[d] < bestKey[d]) {
        best = cand;
        bestKey = k;
        break;
      }
      if (k[d] > bestKey[d]) break;
    }
  }

  return { folded: true, action: best };
}
