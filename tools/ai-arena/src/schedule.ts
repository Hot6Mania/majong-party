/**
 * Deterministic Duplicate Mahjong Tournament Scheduler (`schedule.ts`).
 *
 * Generates balanced schedules for:
 *  - Stage 1 (`ffa`): All C(N, 4) 4-player combinations × K duplicate boards × 4 cyclic seat rotations
 *  - Stage 2 (`1v3`): All N*(N-1) directed pairs (1×A vs 3×B) × M duplicate boards × 4 seat rotations
 *  - Stage 2 (`2v2`): All C(N, 2) undirected pairs ([A,B,A,B] vs [B,A,B,A]) × M duplicate boards × 2 rotations
 */

import {
  ARENA_PRESETS,
  type ArenaPreset,
  type DuplicateBoardTask,
  type H2HMode,
} from './types.ts';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function nextUint32(rng: () => number): number {
  return Math.floor(rng() * 0x7fffffff) + 1;
}

export function combinations4(items: readonly string[]): Array<[string, string, string, string]> {
  const out: Array<[string, string, string, string]> = [];
  const n = items.length;
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      for (let c = b + 1; c < n; c++) {
        for (let d = c + 1; d < n; d++) {
          out.push([items[a], items[b], items[c], items[d]]);
        }
      }
    }
  }
  return out;
}

export function cyclicRotations4(
  lineup: [string, string, string, string],
): Array<[string, string, string, string]> {
  const [a, b, c, d] = lineup;
  return [
    [a, b, c, d],
    [b, c, d, a],
    [c, d, a, b],
    [d, a, b, c],
  ];
}

export interface ScheduleOptions {
  modelIds: readonly string[];
  preset: ArenaPreset;
  h2hMode: H2HMode;
  masterSeed: number;
  /** Optional explicit overrides (e.g. for smoke tests or custom runs) */
  ffaBoardsPerCombo?: number;
  h2hBoardsPerUnit?: number;
  skipFfa?: boolean;
}

export function buildArenaSchedule(opts: ScheduleOptions): DuplicateBoardTask[] {
  const presetCfg = ARENA_PRESETS[opts.preset];
  const ffaK = opts.skipFfa ? 0 : (opts.ffaBoardsPerCombo ?? presetCfg.ffaBoardsPerCombo);
  const rng = mulberry32(opts.masterSeed);
  const tasks: DuplicateBoardTask[] = [];

  // Stage 1: FFA C(N, 4) 4-player duplicate league
  // Interleave boards by board-index (k = 0..K-1) so even partial/mid-run leaderboards
  // have perfectly balanced representation across all 35 combinations and all 4 winds!
  if (ffaK > 0 && opts.modelIds.length >= 4) {
    const combos = combinations4(opts.modelIds);
    for (let k = 0; k < ffaK; k++) {
      for (let ci = 0; ci < combos.length; ci++) {
        const base = combos[ci];
        // Rotate seat adjacency order slightly by k so every pair also experiences opposite/adjacent seats
        const perm: [string, string, string, string] =
          k % 3 === 0
            ? [base[0], base[1], base[2], base[3]]
            : k % 3 === 1
              ? [base[0], base[2], base[3], base[1]]
              : [base[0], base[3], base[1], base[2]];
        const roundWind = (k + ci) % 4;
        tasks.push({
          boardId: `ffa-c${String(ci).padStart(2, '0')}-b${String(k).padStart(3, '0')}`,
          stage: 'ffa',
          deckSeed: nextUint32(rng),
          roundWind,
          baseLineup: perm,
          rotations: cyclicRotations4(perm),
        });
      }
    }
  }

  // Stage 2A: 1v3 Directed Duplicate Matchups (N*(N-1) directions, e.g. 42 for 7 models)
  if (opts.h2hMode === '1v3' && opts.modelIds.length >= 2) {
    const mCount = opts.h2hBoardsPerUnit ?? presetCfg.h2h1v3BoardsPerDir;
    const dirs: Array<[string, string]> = [];
    for (let i = 0; i < opts.modelIds.length; i++) {
      for (let j = 0; j < opts.modelIds.length; j++) {
        if (i !== j) dirs.push([opts.modelIds[i], opts.modelIds[j]]);
      }
    }
    for (let m = 0; m < mCount; m++) {
      for (let di = 0; di < dirs.length; di++) {
        const [focal, opp] = dirs[di];
        const base: [string, string, string, string] = [focal, opp, opp, opp];
        const roundWind = (m + di) % 4;
        tasks.push({
          boardId: `1v3-d${String(di).padStart(2, '0')}-b${String(m).padStart(3, '0')}`,
          stage: '1v3',
          deckSeed: nextUint32(rng),
          roundWind,
          baseLineup: base,
          rotations: [
            [focal, opp, opp, opp],
            [opp, focal, opp, opp],
            [opp, opp, focal, opp],
            [opp, opp, opp, focal],
          ],
          focalModelId: focal,
          opponentModelId: opp,
        });
      }
    }
  }

  // Stage 2B: 2v2 Cross-Table Duplicate Matchups (C(N, 2) pairs, e.g. 21 for 7 models)
  if (opts.h2hMode === '2v2' && opts.modelIds.length >= 2) {
    const mCount = opts.h2hBoardsPerUnit ?? presetCfg.h2h2v2BoardsPerPair;
    const pairs: Array<[string, string]> = [];
    for (let i = 0; i < opts.modelIds.length; i++) {
      for (let j = i + 1; j < opts.modelIds.length; j++) {
        pairs.push([opts.modelIds[i], opts.modelIds[j]]);
      }
    }
    for (let m = 0; m < mCount; m++) {
      for (let pi = 0; pi < pairs.length; pi++) {
        const [a, b] = pairs[pi];
        const base: [string, string, string, string] = [a, b, a, b];
        const roundWind = (m + pi) % 4;
        tasks.push({
          boardId: `2v2-p${String(pi).padStart(2, '0')}-b${String(m).padStart(3, '0')}`,
          stage: '2v2',
          deckSeed: nextUint32(rng),
          roundWind,
          baseLineup: base,
          rotations: [
            [a, b, a, b],
            [b, a, b, a],
          ],
          focalModelId: a,
          opponentModelId: b,
        });
      }
    }
  }

  return tasks;
}
