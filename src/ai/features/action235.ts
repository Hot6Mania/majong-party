/**
 * Shared Botzone 235-Action Space Encoder / Decoder.
 *
 * CRITICAL DETAIL: Two major MCR Botzone codebases use slightly different
 * 235-action index layouts!
 *  - `caiest38` (Dannibal kdens3 / aug / fieldclone):
 *      Pass=0, Hu=1, Play=2 (+34), Chi=36 (+63), Peng=99 (+34), Gang=133 (+34), AnGang=167 (+34), BuGang=201 (+34)
 *  - `arthals60` (MCR-Masters-Agents checkpoint.pkl):
 *      Pass=0, Hu=1, Play=2 (+34), Gang=36 (+34), AnGang=70 (+34), BuGang=104 (+34), Peng=138 (+34), Chi=172 (+63)
 *
 * Both use Botzone's 34-tile index order: W(0..8), T(9..17), B(18..26), F(27..30), J(31..33).
 * Chi 63 = suitIdx(W=0, T=1, B=2)*21 + (midNum - 2)*3 + (calledNum - midNum + 1).
 */

import type { McrLegalAction } from '../../mcr/mcrGame.ts';
import { tileIdToBotzoneIdx, tileNameKo, tileNumber } from '../../mcr/tiles.ts';

export const ACT_SIZE_235 = 235;

export interface Action235Offsets {
  Pass: number;
  Hu: number;
  Play: number;
  Chi: number;
  Peng: number;
  Gang: number;
  AnGang: number;
  BuGang: number;
}

export const CAIEST_OFFSETS: Action235Offsets = {
  Pass: 0,
  Hu: 1,
  Play: 2,
  Chi: 36,
  Peng: 99,
  Gang: 133,
  AnGang: 167,
  BuGang: 201,
};

export const ARTHALS_OFFSETS: Action235Offsets = {
  Pass: 0,
  Hu: 1,
  Play: 2,
  Gang: 36,
  AnGang: 70,
  BuGang: 104,
  Peng: 138,
  Chi: 172,
};

/** Botzone suit index for Chi: W(Man)=0, T(Sou)=1, B(Pin)=2 */
function botzoneChiSuitIdx(tileId: number): number {
  if (tileId < 9) return 0;      // Man -> W
  if (tileId >= 18 && tileId < 27) return 1; // Sou -> T
  if (tileId >= 9 && tileId < 18) return 2;  // Pin -> B
  return -1;
}

/** Map a McrLegalAction to its 0..234 index under the given offset table (or -1 if unmappable, e.g. flower). */
export function legalActionTo235(action: McrLegalAction, offsets: Action235Offsets): number {
  switch (action.type) {
    case 'skip':
      return offsets.Pass;
    case 'hu':
      return offsets.Hu;
    case 'discard':
      return action.tile !== undefined ? offsets.Play + tileIdToBotzoneIdx(action.tile) : -1;
    case 'pon':
      return action.tile !== undefined ? offsets.Peng + tileIdToBotzoneIdx(action.tile) : -1;
    case 'daiminkan':
      return action.tile !== undefined ? offsets.Gang + tileIdToBotzoneIdx(action.tile) : -1;
    case 'ankan':
      return action.tile !== undefined ? offsets.AnGang + tileIdToBotzoneIdx(action.tile) : -1;
    case 'shominkan':
      return action.tile !== undefined ? offsets.BuGang + tileIdToBotzoneIdx(action.tile) : -1;
    case 'chi': {
      if (action.tile === undefined || action.chiMidTile === undefined) return -1;
      const sIdx = botzoneChiSuitIdx(action.tile);
      if (sIdx < 0) return -1;
      const midNum = tileNumber(action.chiMidTile); // 2..8
      const calledNum = tileNumber(action.tile);
      const pos = calledNum - midNum + 1; // 0 (left), 1 (mid), 2 (right)
      return offsets.Chi + sIdx * 21 + (midNum - 2) * 3 + pos;
    }
    default:
      return -1;
  }
}

export function buildActionMask235(
  legalActions: readonly McrLegalAction[],
  offsets: Action235Offsets,
): { mask: Float32Array; idxToAction: Map<number, McrLegalAction> } {
  const mask = new Float32Array(ACT_SIZE_235);
  const idxToAction = new Map<number, McrLegalAction>();
  for (const act of legalActions) {
    const idx = legalActionTo235(act, offsets);
    if (idx >= 0 && idx < ACT_SIZE_235) {
      mask[idx] = 1;
      idxToAction.set(idx, act);
    }
  }
  return { mask, idxToAction };
}

export function formatActionLabelKo(action: McrLegalAction): string {
  switch (action.type) {
    case 'hu':
      return '화료';
    case 'skip':
      return '패스';
    case 'flower':
      return `보화 ${action.tile !== undefined ? tileNameKo(action.tile) : ''}`;
    case 'discard':
      return `타패 ${action.tile !== undefined ? tileNameKo(action.tile) : ''}`;
    case 'pon':
      return `퐁 ${action.tile !== undefined ? tileNameKo(action.tile) : ''}`;
    case 'daiminkan':
      return `대명깡 ${action.tile !== undefined ? tileNameKo(action.tile) : ''}`;
    case 'shominkan':
      return `가깡 ${action.tile !== undefined ? tileNameKo(action.tile) : ''}`;
    case 'ankan':
      return `안깡 ${action.tile !== undefined ? tileNameKo(action.tile) : ''}`;
    case 'chi': {
      if (action.consume) {
        return `치 ${tileNameKo(action.consume[0])}·${tileNameKo(action.consume[1])}`;
      }
      return '치';
    }
  }
}

/** Softmax over legal indices only, returning sorted (action, prob) candidates */
export function logitsToRankedCandidates(
  logits: Float32Array | number[],
  idxToAction: Map<number, McrLegalAction>,
): Array<{ action: McrLegalAction; label: string; prob: number }> {
  const entries = Array.from(idxToAction.entries());
  if (entries.length === 0) return [];

  let maxVal = -Infinity;
  for (const [idx] of entries) {
    const v = logits[idx];
    if (v > maxVal) maxVal = v;
  }

  let sumExp = 0;
  const exps = entries.map(([idx, action]) => {
    const e = Math.exp(Math.max(-60, logits[idx] - maxVal));
    sumExp += e;
    return { action, e };
  });

  return exps
    .map(({ action, e }) => ({
      action,
      label: formatActionLabelKo(action),
      prob: sumExp > 0 ? e / sumExp : 1 / entries.length,
    }))
    .sort((a, b) => b.prob - a.prob);
}
