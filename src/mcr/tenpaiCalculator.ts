/**
 * MCR Tenpai Assistant (ported from MCR-Masters-Game/helpers/tenpai_assistant.py).
 * Evaluates waiting tiles and their exact Tsumo/Ron fan scores + 8-fan eligibility
 * both for 13-tile tenpai hands and for every possible discard in a 14-tile hand.
 */

import { type ScoreBlock, type ScoreHand, cloneScoreHand } from './handDivider.ts';
import { type ScoreResult, type WinningConditions, calculateMcrScore, getTenpaiTiles } from './scoreCalculator.ts';

export const MINIMUM_HU_SCORE = 8;

export interface WaitTileScoreInfo {
  tile: number;
  remaining: number;
  tsumoScore: ScoreResult;
  ronScore: ScoreResult;
  canTsumoHu: boolean;
  canRonHu: boolean;
}

export interface DiscardTenpaiOption {
  discardTile: number;
  waits: WaitTileScoreInfo[];
  totalRemaining: number;
  hasEligible8FanWait: boolean;
  maxFan: number;
}

export function evaluateTenpaiWaits(
  tenpaiHand: ScoreHand,
  visibleCounts: readonly number[],
  seatWind: number,
  roundWind: number,
): WaitTileScoreInfo[] {
  const waits = getTenpaiTiles(tenpaiHand);
  if (waits.length === 0) return [];

  const result: WaitTileScoreInfo[] = [];
  const workHand = cloneScoreHand(tenpaiHand);

  for (const wt of waits) {
    if (workHand.tiles[wt] >= 4) continue;
    workHand.tiles[wt] += 1;

    const vis = visibleCounts[wt] ?? 0;
    const isLastOfKind = vis >= 3;
    const baseWc: WinningConditions = {
      winningTile: wt,
      isDiscarded: false,
      isLastTileInGame: false,
      isLastTileOfItsKind: isLastOfKind,
      isReplacementTile: false,
      isRobbingTheKong: false,
      countTenpaiTiles: waits.length,
      seatWind,
      roundWind,
    };

    const tsumoScore = calculateMcrScore(workHand, { ...baseWc, isDiscarded: false });
    const ronScore = calculateMcrScore(workHand, { ...baseWc, isDiscarded: true });
    workHand.tiles[wt] -= 1;

    // Remaining unknown tiles = 4 - visible(all discards & public open melds) - own concealed/unrevealed copies.
    // Subtract own open melds from `tenpaiHand.tiles[wt]` so they aren't double-counted against `visibleCounts`.
    let ownOpenMeldCount = 0;
    for (const b of tenpaiHand.callBlocks) {
      if (!b.isOpened) continue;
      if (b.type === 0) {
        if (wt === b.tile || wt === b.tile + 1 || wt === b.tile + 2) ownOpenMeldCount += 1;
      } else if (b.type === 1) {
        if (wt === b.tile) ownOpenMeldCount += 3;
      } else if (b.type === 2) {
        if (wt === b.tile) ownOpenMeldCount += 4;
      }
    }
    const ownHiddenCount = Math.max(0, tenpaiHand.tiles[wt] - ownOpenMeldCount);
    const remaining = Math.max(0, Math.min(4, 4 - vis - ownHiddenCount));

    result.push({
      tile: wt,
      remaining,
      tsumoScore,
      ronScore,
      canTsumoHu: tsumoScore.isComplete && tsumoScore.totalScore >= MINIMUM_HU_SCORE,
      canRonHu: ronScore.isComplete && ronScore.totalScore >= MINIMUM_HU_SCORE,
    });
  }

  return result;
}

/**
 * Given a 14-tile hand (concealed + callBlocks), computes tenpai wait info
 * for each distinct discardable tile in concealed hand.
 */
export function evaluateDiscardTenpaiOptions(
  concealedTiles: readonly number[],
  callBlocks: readonly ScoreBlock[],
  visibleCounts: readonly number[],
  seatWind: number,
  roundWind: number,
): Map<number, DiscardTenpaiOption> {
  const out = new Map<number, DiscardTenpaiOption>();
  const baseTiles = new Array<number>(35).fill(0);
  for (const t of concealedTiles) {
    if (t >= 34) return out; // cannot be tenpai while holding a flower
    baseTiles[t] += 1;
  }
  for (const b of callBlocks) {
    if (b.type === 0) {
      baseTiles[b.tile] += 1; baseTiles[b.tile + 1] += 1; baseTiles[b.tile + 2] += 1;
    } else if (b.type === 1) {
      baseTiles[b.tile] += 3;
    } else if (b.type === 2) {
      baseTiles[b.tile] += 4;
    }
  }

  const tried = new Set<number>();
  for (const d of concealedTiles) {
    if (tried.has(d)) continue;
    tried.add(d);

    const nextTiles = [...baseTiles];
    nextTiles[d] -= 1;
    const nextVis = [...visibleCounts];
    nextVis[d] = (nextVis[d] ?? 0) + 1;

    const waits = evaluateTenpaiWaits(
      { tiles: nextTiles, callBlocks: callBlocks.map((b) => ({ ...b })) },
      nextVis,
      seatWind,
      roundWind,
    );
    if (waits.length > 0) {
      const totalRemaining = waits.reduce((acc, w) => acc + w.remaining, 0);
      const hasEligible8FanWait = waits.some((w) => w.canTsumoHu || w.canRonHu);
      const maxFan = Math.max(...waits.map((w) => Math.max(w.tsumoScore.totalScore, w.ronScore.totalScore)));
      out.set(d, {
        discardTile: d,
        waits,
        totalRemaining,
        hasEligible8FanWait,
        maxFan,
      });
    }
  }

  return out;
}
