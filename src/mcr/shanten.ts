/**
 * Fast MCR Shanten (向听数) calculator covering all 5 MCR winning shapes:
 *  1. Regular (4 melds + 1 pair, respecting existing meld count)
 *  2. Seven Pairs (칠대, concealed only)
 *  3. Thirteen Orphans (십삼요, concealed only)
 *  4. Honors & Knitted Tiles (전불고/칠성불고, concealed only)
 *  5. Knitted Straight (조합룡, <= 1 meld)
 *
 * Used by both built-in heuristic bots and Arthals 60x4x9+117 feature encoder.
 */

import { KNITTED_CASES } from './handDivider.ts';
import { NUM_NORMAL_TILES, TileId } from './tiles.ts';

const THIRTEEN_ORPHANS_LIST = [
  TileId.M1, TileId.M9, TileId.P1, TileId.P9, TileId.S1, TileId.S9,
  TileId.E, TileId.S, TileId.W, TileId.N, TileId.P, TileId.F, TileId.C,
];

/** Compute Regular Shanten for concealed counts (34) given `meldsCount` existing melds (0..4). */
export function regularShanten(counts: readonly number[], meldsCount: number): number {
  const c = new Int8Array(34);
  for (let i = 0; i < 34; i++) c[i] = counts[i] ?? 0;

  let best = 8 - meldsCount * 2;
  const targetMelds = 4 - meldsCount;

  // Pre-evaluate honors (indices 27..33): only triplets and pairs possible
  let honorMelds = 0;
  let honorTaatsu = 0;
  let honorPairs = 0;
  for (let i = 27; i < 34; i++) {
    if (c[i] >= 3) {
      honorMelds++;
    } else if (c[i] === 2) {
      honorTaatsu++;
      honorPairs++;
    }
  }

  // Suit-by-suit exact decomposition: returns list of (melds, taatsu) Pareto pairs
  function evalSuit(offset: number): Array<[number, number]> {
    const a = new Int8Array(9);
    for (let i = 0; i < 9; i++) a[i] = c[offset + i];
    const bestTaatsuForMelds = new Int8Array(5).fill(-1);

    function dfs(idx: number, melds: number, taatsu: number): void {
      while (idx < 9 && a[idx] === 0) idx++;
      if (idx >= 9) {
        if (taatsu > bestTaatsuForMelds[melds]) {
          bestTaatsuForMelds[melds] = taatsu;
        }
        return;
      }
      // Try triplet
      if (a[idx] >= 3) {
        a[idx] -= 3;
        dfs(idx, melds + 1, taatsu);
        a[idx] += 3;
      }
      // Try sequence
      if (idx <= 6 && a[idx + 1] >= 1 && a[idx + 2] >= 1) {
        a[idx]--; a[idx + 1]--; a[idx + 2]--;
        dfs(idx, melds + 1, taatsu);
        a[idx]++; a[idx + 1]++; a[idx + 2]++;
      }
      // Try pair (taatsu)
      if (a[idx] >= 2) {
        a[idx] -= 2;
        dfs(idx, melds, taatsu + 1);
        a[idx] += 2;
      }
      // Try ryanmen/penchan (idx, idx+1)
      if (idx <= 7 && a[idx + 1] >= 1) {
        a[idx]--; a[idx + 1]--;
        dfs(idx, melds, taatsu + 1);
        a[idx]++; a[idx + 1]++;
      }
      // Try kanchan (idx, idx+2)
      if (idx <= 6 && a[idx + 2] >= 1) {
        a[idx]--; a[idx + 2]--;
        dfs(idx, melds, taatsu + 1);
        a[idx]++; a[idx + 2]++;
      }
      // Skip one tile
      const saved = a[idx];
      a[idx] = 0;
      dfs(idx + 1, melds, taatsu);
      a[idx] = saved;
    }

    dfs(0, 0, 0);
    const out: Array<[number, number]> = [];
    for (let m = 0; m <= 4; m++) {
      if (bestTaatsuForMelds[m] >= 0) out.push([m, bestTaatsuForMelds[m]]);
    }
    return out;
  }

  function evalNoPair(hasHead: boolean): void {
    const sM = evalSuit(0);
    const sP = evalSuit(9);
    const sS = evalSuit(18);
    for (const [m1, t1] of sM) {
      for (const [m2, t2] of sP) {
        for (const [m3, t3] of sS) {
          const totalM = Math.min(targetMelds, m1 + m2 + m3 + honorMelds);
          const totalT = Math.min(targetMelds - totalM, t1 + t2 + t3 + honorTaatsu);
          const sh = (targetMelds - totalM) * 2 - totalT - (hasHead ? 1 : 0);
          if (sh < best) best = sh;
        }
      }
    }
  }

  // Case 1: no pair extracted
  evalNoPair(false);

  // Case 2: try each possible pair as head
  for (let i = 0; i < 34; i++) {
    if (c[i] >= 2) {
      c[i] -= 2;
      if (i >= 27) {
        // Recompute honor counts cleanly
        honorMelds = 0; honorTaatsu = 0;
        for (let h = 27; h < 34; h++) {
          if (c[h] >= 3) honorMelds++;
          else if (c[h] === 2) honorTaatsu++;
        }
      }
      evalNoPair(true);
      c[i] += 2;
      if (i >= 27) {
        honorMelds = 0; honorTaatsu = 0;
        for (let h = 27; h < 34; h++) {
          if (c[h] >= 3) honorMelds++;
          else if (c[h] === 2) honorTaatsu++;
        }
      }
    }
  }

  // Keep honorPairs referenced to avoid lint warning
  void honorPairs;
  return best;
}

export function sevenPairsShanten(counts: readonly number[], meldsCount: number): number {
  if (meldsCount > 0) return 10;
  let pairs = 0;
  for (let i = 0; i < 34; i++) {
    const n = counts[i] ?? 0;
    if (n >= 4) pairs += 2;
    else if (n >= 2) pairs += 1;
  }
  return 6 - pairs;
}

export function thirteenOrphansShanten(counts: readonly number[], meldsCount: number): number {
  if (meldsCount > 0) return 10;
  let unique = 0;
  let hasPair = false;
  for (const t of THIRTEEN_ORPHANS_LIST) {
    const n = counts[t] ?? 0;
    if (n >= 1) unique++;
    if (n >= 2) hasPair = true;
  }
  return 13 - unique - (hasPair ? 1 : 0);
}

export function honorsAndKnittedShanten(counts: readonly number[], meldsCount: number): number {
  if (meldsCount > 0) return 10;
  let honorUnique = 0;
  for (let t = 27; t < 34; t++) {
    if ((counts[t] ?? 0) >= 1) honorUnique++;
  }
  let best = 13;
  for (const kcase of KNITTED_CASES) {
    let suitUnique = 0;
    for (const t of kcase) {
      if ((counts[t] ?? 0) >= 1) suitUnique++;
    }
    const sh = 13 - (honorUnique + suitUnique);
    if (sh < best) best = sh;
  }
  return best;
}

export function knittedStraightShanten(counts: readonly number[], meldsCount: number): number {
  if (meldsCount > 1) return 10;
  let best = 10;
  const rem = new Int8Array(34);
  for (const kcase of KNITTED_CASES) {
    for (let i = 0; i < 34; i++) rem[i] = counts[i] ?? 0;
    let missing = 0;
    for (const t of kcase) {
      if (rem[t] > 0) rem[t]--;
      else missing++;
    }
    // Remaining hand needs (1 - meldsCount) meld + 1 pair
    const sub = regularShanten(Array.from(rem), meldsCount + 3);
    const total = missing + sub;
    if (total < best) best = total;
  }
  return best;
}

/** Minimum shanten across all 5 MCR winning patterns. */
export function mcrShanten(counts: readonly number[], meldsCount: number): {
  shanten: number;
  regular: number;
  sevenPairs: number;
  thirteenOrphans: number;
  honorsKnitted: number;
  knittedStraight: number;
} {
  const regular = regularShanten(counts, meldsCount);
  const sevenPairs = sevenPairsShanten(counts, meldsCount);
  const thirteenOrphans = thirteenOrphansShanten(counts, meldsCount);
  const honorsKnitted = honorsAndKnittedShanten(counts, meldsCount);
  const knittedStraight = knittedStraightShanten(counts, meldsCount);
  const shanten = Math.min(regular, sevenPairs, thirteenOrphans, honorsKnitted, knittedStraight);
  return { shanten, regular, sevenPairs, thirteenOrphans, honorsKnitted, knittedStraight };
}

/**
 * Given a 13-tile (or 13-3*melds) hand, returns all tiles (0..33) that decrease shanten
 * (i.e. effective draws / 유효패).
 */
export function getEffectiveDraws(
  counts: readonly number[],
  meldsCount: number,
  knownCounts?: readonly number[],
): { baseShanten: number; effectiveTiles: number[]; effectiveCount: number } {
  const base = mcrShanten(counts, meldsCount).shanten;
  const effectiveTiles: number[] = [];
  let effectiveCount = 0;
  const tmp = [...counts];
  for (let t = 0; t < NUM_NORMAL_TILES; t++) {
    const avail = knownCounts ? Math.max(0, 4 - (knownCounts[t] ?? 0)) : Math.max(0, 4 - (tmp[t] ?? 0));
    if (avail <= 0 || tmp[t] >= 4) continue;
    tmp[t]++;
    const next = mcrShanten(tmp, meldsCount).shanten;
    tmp[t]--;
    if (next < base) {
      effectiveTiles.push(t);
      effectiveCount += avail;
    }
  }
  return { baseShanten: base, effectiveTiles, effectiveCount };
}
