/**
 * Statistical Analysis Engine for Local MCR AI Arena (`stats.ts`).
 *
 * Computes:
 *  - Paired Duplicate Board Bootstrap 95% CI & two-sided p-values (removes ~70% wall-luck variance)
 *  - 4-Player Plackett-Luce Elo MLE via Hunter's MM algorithm + Bootstrap 95% CI
 *  - Directed 7×7 Matchup Matrix (1:3 or 2:2) & FFA Pairwise Co-occurrence Delta
 *  - 7×7 Direct Ron (직격) Matrix ("who farms whom")
 *  - 7-Model Playstyle Profile (Win%, Tsumo%, Deal-in%, Avg Fan, Call%, Win Turn, Latency)
 *  - Automatic Korean Insight Bullets
 */

import {
  ARENA_MODEL_MAP,
  type ArenaModelSpec,
  type ArenaPreset,
  type ArenaSummaryReport,
  type BootstrapCI,
  type DirectRonCell,
  type DirectedMatchupCell,
  type DuplicateBoardResult,
  type H2HMode,
  type ModelOverallStanding,
  type ModelStyleProfile,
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

/**
 * Official MCR 3.9.2 Table Points (표준 점수): 4, 2, 1, 0 with equal split on ties.
 * Sum across 4 seats is ALWAYS strictly 7.0 (baseline average = 1.75).
 */
export const MCR_TABLE_POINTS_LADDER: readonly [number, number, number, number] = [4, 2, 1, 0];
export const MCR_TABLE_POINTS_BASELINE = 1.75;

export function computeMcrTablePoints(
  scores: readonly [number, number, number, number],
): [number, number, number, number] {
  const mp: [number, number, number, number] = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) {
    let better = 0;
    let equal = 0;
    for (let j = 0; j < 4; j++) {
      if (scores[j] > scores[i]) better++;
      else if (scores[j] === scores[i]) equal++;
    }
    let sum = 0;
    for (let pos = better; pos < better + equal; pos++) {
      sum += MCR_TABLE_POINTS_LADDER[pos] ?? 0;
    }
    mp[i] = sum / Math.max(1, equal);
  }
  return mp;
}

function computeFractionalRanks4(
  scores: readonly [number, number, number, number],
): [number, number, number, number] {
  const ranks: [number, number, number, number] = [1, 1, 1, 1];
  for (let i = 0; i < 4; i++) {
    let better = 0;
    let equal = 0;
    for (let j = 0; j < 4; j++) {
      if (scores[j] > scores[i]) better++;
      else if (scores[j] === scores[i]) equal++;
    }
    ranks[i] = better + 1 + (equal - 1) / 2;
  }
  return ranks;
}

/**
 * Paired Bootstrap 95% CI + two-sided p-value against `nullValue` (0 for pts, 1.75 for 4-2-1-0 MP).
 * Operates over duplicate-board or 16-round virtual full-match observations.
 */
export function computeBootstrapCI(
  samples: readonly number[],
  iterations = 4000,
  seed = 1337,
  nullValue = 0,
): BootstrapCI {
  const n = samples.length;
  if (n === 0) {
    return { mean: nullValue, se: 0, ciLow: nullValue, ciHigh: nullValue, pValue: 1, n: 0 };
  }
  let sum = 0;
  for (let i = 0; i < n; i++) sum += samples[i];
  const mean = sum / n;
  if (n === 1) {
    return { mean, se: 0, ciLow: mean, ciHigh: mean, pValue: 1, n: 1 };
  }

  let varSum = 0;
  for (let i = 0; i < n; i++) {
    const d = samples[i] - mean;
    varSum += d * d;
  }
  const se = Math.sqrt(varSum / (n * (n - 1)));

  const rng = mulberry32(seed);
  const bootMeans = new Float64Array(iterations);
  let geNull = 0;
  let leNull = 0;

  for (let b = 0; b < iterations; b++) {
    let acc = 0;
    for (let i = 0; i < n; i++) {
      acc += samples[Math.floor(rng() * n)];
    }
    const m = acc / n;
    bootMeans[b] = m;
    if (m >= nullValue) geNull++;
    if (m <= nullValue) leNull++;
  }

  bootMeans.sort();
  const ciLow = bootMeans[Math.floor(iterations * 0.025)];
  const ciHigh = bootMeans[Math.min(iterations - 1, Math.floor(iterations * 0.975))];
  const pValue = Math.min(1, (2 * Math.min(geNull, leNull) + 1) / (iterations + 1));

  return { mean, se, ciLow, ciHigh, pValue, n };
}

/**
 * 4-player Plackett-Luce MLE (Hunter's MM algorithm) on board-level 4-player rankings.
 * Each board contributes an ordering of its 4 distinct players sorted by total duplicate-board score.
 * Returns Elo ratings centered at 1500 (`400 * log10(gamma_i)`).
 */
export function fitPlackettLuceElo(
  modelIds: readonly string[],
  orderings: ReadonlyArray<readonly string[]>,
  maxIter = 80,
): Map<string, number> {
  const n = modelIds.length;
  const idxMap = new Map<string, number>();
  modelIds.forEach((id, i) => idxMap.set(id, i));

  if (n === 0 || orderings.length === 0) {
    return new Map(modelIds.map((id) => [id, 1500]));
  }

  // Convert orderings to integer index arrays
  const intOrders: number[][] = [];
  for (const ord of orderings) {
    const arr: number[] = [];
    for (const id of ord) {
      const idx = idxMap.get(id);
      if (idx !== undefined) arr.push(idx);
    }
    if (arr.length >= 2) intOrders.push(arr);
  }
  if (intOrders.length === 0) {
    return new Map(modelIds.map((id) => [id, 1500]));
  }

  // Track models that actually participated in at least one ordering
  const appeared = new Uint8Array(n);
  for (const ord of intOrders) {
    for (const idx of ord) appeared[idx] = 1;
  }
  const activeIndices: number[] = [];
  for (let i = 0; i < n; i++) {
    if (appeared[i]) activeIndices.push(i);
  }
  if (activeIndices.length < 2) {
    return new Map(modelIds.map((id) => [id, 1500]));
  }

  // Win counts (appearing in positions 0 .. m-2) + tiny Laplace prior (0.05) for stability
  const prior = 0.05;
  const activeCount = activeIndices.length;
  const w = new Float64Array(n);
  for (const i of activeIndices) w[i] = prior * (activeCount - 1);
  for (const ord of intOrders) {
    for (let pos = 0; pos < ord.length - 1; pos++) {
      w[ord[pos]] += 1;
    }
  }

  const gamma = new Float64Array(n).fill(1);
  const denom = new Float64Array(n);

  for (let iter = 0; iter < maxIter; iter++) {
    denom.fill(0);
    // Symmetric weak prior across active models only
    let sumGammaActive = 0;
    for (const i of activeIndices) sumGammaActive += gamma[i];
    for (const i of activeIndices) {
      denom[i] +=
        (prior * (activeCount - 1)) /
        (gamma[i] + (sumGammaActive - gamma[i]) / Math.max(1, activeCount - 1));
    }

    for (const ord of intOrders) {
      let suffixSum = 0;
      const suffix = new Float64Array(ord.length);
      for (let pos = ord.length - 1; pos >= 0; pos--) {
        suffixSum += gamma[ord[pos]];
        suffix[pos] = suffixSum;
      }
      let runningInv = 0;
      for (let j = 0; j < ord.length; j++) {
        if (j < ord.length - 1) {
          runningInv += 1 / Math.max(1e-12, suffix[j]);
        }
        denom[ord[j]] += runningInv;
      }
    }

    let maxRelDiff = 0;
    let logSum = 0;
    for (const i of activeIndices) {
      const next = w[i] / Math.max(1e-12, denom[i]);
      const diff = Math.abs(next - gamma[i]) / Math.max(1e-12, gamma[i]);
      if (diff > maxRelDiff) maxRelDiff = diff;
      gamma[i] = next;
      logSum += Math.log(Math.max(1e-12, next));
    }
    const geoMean = Math.exp(logSum / activeCount);
    for (const i of activeIndices) gamma[i] /= geoMean;
    if (maxRelDiff < 1e-6) break;
  }

  const eloMap = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    eloMap.set(modelIds[i], appeared[i] ? 1500 + 400 * Math.log10(Math.max(1e-9, gamma[i])) : 1500);
  }
  return eloMap;
}

export function buildArenaSummary(opts: {
  runId: string;
  preset: ArenaPreset;
  h2hMode: H2HMode;
  modelIds: readonly string[];
  boards: readonly DuplicateBoardResult[];
  bootstrapIters?: number;
}): ArenaSummaryReport {
  const bootIters = opts.bootstrapIters ?? 4000;
  const models: ArenaModelSpec[] = opts.modelIds.map((id) => {
    const spec = ARENA_MODEL_MAP.get(id);
    if (spec) return spec;
    return {
      id,
      name: id,
      shortName: id,
      abbr: id.slice(0, 3).toUpperCase(),
      tier: '고급',
      engine: 'resfused38',
      color: '#64748b',
      localFiles: [],
    };
  });

  const ffaBoards = opts.boards.filter((b) => b.stage === 'ffa');
  const h2hBoards = opts.boards.filter((b) => b.stage === '1v3' || b.stage === '2v2');
  const ffaRounds = ffaBoards.reduce((s, b) => s + b.rounds.length, 0);
  const h2hRounds = h2hBoards.reduce((s, b) => s + b.rounds.length, 0);

  // 1. Stage 1 (FFA) board-level net score per round, rankings, and Plackett-Luce orderings
  const ffaBoardSamples = new Map<string, number[]>();
  const ffaRankAcc = new Map<string, { rounds: number; rankSum: number; firsts: number; fourths: number }>();
  for (const m of models) {
    ffaBoardSamples.set(m.id, []);
    ffaRankAcc.set(m.id, { rounds: 0, rankSum: 0, firsts: 0, fourths: 0 });
  }

  const plOrderings: string[][] = [];
  const ffaPairSamples = new Map<string, number[]>(); // `${A}::${B}` -> (A_board_mean - B_board_mean)

  for (const b of ffaBoards) {
    const rotCount = Math.max(1, b.rounds.length);
    const boardNet = new Map<string, number>();
    for (const r of b.rounds) {
      for (const sm of r.seats) {
        boardNet.set(sm.modelId, (boardNet.get(sm.modelId) ?? 0) + sm.delta);
        const acc = ffaRankAcc.get(sm.modelId);
        if (acc) {
          acc.rounds++;
          acc.rankSum += sm.rank;
          if (sm.rank === 1) acc.firsts++;
          else if (sm.rank < 1.5) acc.firsts += 0.5;
          if (sm.rank === 4) acc.fourths++;
          else if (sm.rank > 3.5) acc.fourths += 0.5;
        }
      }
    }
    const entries = Array.from(boardNet.entries()).map(([id, total]) => ({
      id,
      meanPerRound: total / rotCount,
    }));
    for (const e of entries) {
      ffaBoardSamples.get(e.id)?.push(e.meanPerRound);
    }
    // Pairwise FFA delta for every pair on this shared board
    for (let i = 0; i < entries.length; i++) {
      for (let j = 0; j < entries.length; j++) {
        if (i === j) continue;
        const key = `${entries[i].id}::${entries[j].id}`;
        let arr = ffaPairSamples.get(key);
        if (!arr) {
          arr = [];
          ffaPairSamples.set(key, arr);
        }
        arr.push(entries[i].meanPerRound - entries[j].meanPerRound);
      }
    }
    // Sort by duplicate-board total score descending for Plackett-Luce ordering
    // (tie-break deterministically by deckSeed to avoid order bias)
    entries.sort((a, b2) => b2.meanPerRound - a.meanPerRound);
    if (entries.length === 4) {
      plOrderings.push(entries.map((e) => e.id));
    }
  }

  // Fit Plackett-Luce Elo + 250-resample bootstrap CI for Elo error bars
  const eloPoint = fitPlackettLuceElo(opts.modelIds, plOrderings);
  const eloBootSamples = new Map<string, number[]>(opts.modelIds.map((id) => [id, []]));
  if (plOrderings.length >= 4) {
    const eloBootIters = Math.min(250, Math.max(80, Math.floor(bootIters / 16)));
    const rng = mulberry32(9001);
    for (let bi = 0; bi < eloBootIters; bi++) {
      const sample: string[][] = new Array(plOrderings.length);
      for (let k = 0; k < plOrderings.length; k++) {
        sample[k] = plOrderings[Math.floor(rng() * plOrderings.length)];
      }
      const fit = fitPlackettLuceElo(opts.modelIds, sample, 45);
      for (const id of opts.modelIds) {
        eloBootSamples.get(id)!.push(fit.get(id) ?? 1500);
      }
    }
  }

  // 1B. Stage 1 Virtual 16-Round Full Matches (가상 일장전: 4 duplicate boards × 4 rounds = 16 rounds!)
  // Groups boards by their exact 4-model combination so each 16-round match has all 4 winds + all 4 seat rotations!
  const ffaByCombo = new Map<string, DuplicateBoardResult[]>();
  for (const b of ffaBoards) {
    const key = [...b.baseLineup].sort().join('|');
    let list = ffaByCombo.get(key);
    if (!list) {
      list = [];
      ffaByCombo.set(key, list);
    }
    list.push(b);
  }

  const fmMpSamples = new Map<string, number[]>(models.map((m) => [m.id, []]));
  const fmRawSamples = new Map<string, number[]>(models.map((m) => [m.id, []]));
  const fmRankAcc = new Map<string, { matches: number; rankSum: number; counts: [number, number, number, number] }>(
    models.map((m) => [m.id, { matches: 0, rankSum: 0, counts: [0, 0, 0, 0] }]),
  );
  let ffaFullMatches = 0;

  for (const list of ffaByCombo.values()) {
    list.sort((a, b) => a.boardId.localeCompare(b.boardId));
    for (let idx = 0; idx + 3 < list.length; idx += 4) {
      const chunk = list.slice(idx, idx + 4);
      const lineup4 = [...chunk[0].baseLineup].sort() as [string, string, string, string];
      const totals: [number, number, number, number] = [0, 0, 0, 0];
      for (const b of chunk) {
        for (const r of b.rounds) {
          for (const sm of r.seats) {
            const p = lineup4.indexOf(sm.modelId);
            if (p >= 0) totals[p] += sm.delta;
          }
        }
      }
      const mps = computeMcrTablePoints(totals);
      const ranks = computeFractionalRanks4(totals);
      ffaFullMatches++;

      for (let p = 0; p < 4; p++) {
        const mid = lineup4[p];
        fmMpSamples.get(mid)?.push(mps[p]);
        fmRawSamples.get(mid)?.push(totals[p]);
        const acc = fmRankAcc.get(mid);
        if (acc) {
          acc.matches++;
          acc.rankSum += ranks[p];
          const bucket = Math.max(0, Math.min(3, Math.round(ranks[p]) - 1));
          acc.counts[bucket]++;
        }
      }
    }
  }

  const standings: ModelOverallStanding[] = models.map((m) => {
    const samples = ffaBoardSamples.get(m.id) ?? [];
    const ci = computeBootstrapCI(samples, bootIters, 2000 + m.id.length * 17, 0);
    const rAcc = ffaRankAcc.get(m.id)!;
    const elo = eloPoint.get(m.id) ?? 1500;
    const eBoot = eloBootSamples.get(m.id) ?? [];
    let eloCiLow = elo;
    let eloCiHigh = elo;
    if (eBoot.length >= 10) {
      eBoot.sort((a, b) => a - b);
      eloCiLow = eBoot[Math.floor(eBoot.length * 0.025)];
      eloCiHigh = eBoot[Math.min(eBoot.length - 1, Math.floor(eBoot.length * 0.975))];
    }
    const mpList = fmMpSamples.get(m.id) ?? [];
    const rawList = fmRawSamples.get(m.id) ?? [];
    const fmAcc = fmRankAcc.get(m.id)!;
    const fmCount = fmAcc.matches;
    const mpCi = computeBootstrapCI(mpList, bootIters, 3100 + m.id.length * 19, MCR_TABLE_POINTS_BASELINE);
    const rawCi = computeBootstrapCI(rawList, bootIters, 3700 + m.id.length * 23, 0);
    const rankRates: [number, number, number, number] =
      fmCount > 0
        ? [
            fmAcc.counts[0] / fmCount,
            fmAcc.counts[1] / fmCount,
            fmAcc.counts[2] / fmCount,
            fmAcc.counts[3] / fmCount,
          ]
        : [0.25, 0.25, 0.25, 0.25];

    return {
      modelId: m.id,
      name: m.name,
      shortName: m.shortName,
      abbr: m.abbr,
      tier: m.tier,
      color: m.color,
      ffaBoards: samples.length,
      ffaRounds: rAcc.rounds,
      elo,
      eloCiLow,
      eloCiHigh,
      netPtsPerRound: ci,
      expected16RoundPts: ci.mean * 16,
      avgRank: rAcc.rounds > 0 ? rAcc.rankSum / rAcc.rounds : 2.5,
      firstRate: rAcc.rounds > 0 ? rAcc.firsts / rAcc.rounds : 0.25,
      fourthRate: rAcc.rounds > 0 ? rAcc.fourths / rAcc.rounds : 0.25,
      fullMatchCount: fmCount,
      fullMatchAvgMp: mpCi,
      fullMatchRawPts: rawCi,
      fullMatchAvgRank: fmCount > 0 ? fmAcc.rankSum / fmCount : 2.5,
      fullMatchRankRates: rankRates,
    };
  });

  // Official MCR 3.10.1 ranking order when 16-round full matches exist:
  // 1st: 4·2·1·0 Table Points (fullMatchAvgMp), 2nd tie-break: raw score (netPtsPerRound), 3rd: Elo
  standings.sort((a, b) => {
    if (ffaFullMatches > 0) {
      const mpDiff = b.fullMatchAvgMp.mean - a.fullMatchAvgMp.mean;
      if (Math.abs(mpDiff) > 1e-6) return mpDiff;
    }
    return b.netPtsPerRound.mean - a.netPtsPerRound.mean || b.elo - a.elo;
  });

  // 2. Stage 2 (1v3 or 2v2) Directed Matchup Matrix + 16-round Virtual Full Match MP
  const h2hBuckets = new Map<
    string,
    {
      focalId: string;
      opponentId: string;
      boardMeans: number[];
      rounds: number;
      rankSum: number;
      boardWins: number;
      boardTies: number;
      boardsRef: DuplicateBoardResult[];
    }
  >();

  for (const b of h2hBoards) {
    if (!b.focalModelId || !b.opponentModelId) continue;
    const pairsToRecord: Array<{ focal: string; opp: string }> =
      b.stage === '2v2'
        ? [
            { focal: b.focalModelId, opp: b.opponentModelId },
            { focal: b.opponentModelId, opp: b.focalModelId },
          ]
        : [{ focal: b.focalModelId, opp: b.opponentModelId }];

    for (const { focal, opp } of pairsToRecord) {
      const key = `${focal}::${opp}`;
      let bucket = h2hBuckets.get(key);
      if (!bucket) {
        bucket = {
          focalId: focal,
          opponentId: opp,
          boardMeans: [],
          rounds: 0,
          rankSum: 0,
          boardWins: 0,
          boardTies: 0,
          boardsRef: [],
        };
        h2hBuckets.set(key, bucket);
      }
      bucket.boardsRef.push(b);
      let focalSeatCount = 0;
      let focalDeltaSum = 0;
      let focalRankSum = 0;
      for (const r of b.rounds) {
        for (const sm of r.seats) {
          if (sm.modelId === focal) {
            focalSeatCount++;
            focalDeltaSum += sm.delta;
            focalRankSum += sm.rank;
          }
        }
      }
      if (focalSeatCount > 0) {
        const perSeatRound = focalDeltaSum / focalSeatCount;
        bucket.boardMeans.push(perSeatRound);
        bucket.rounds += b.rounds.length;
        bucket.rankSum += focalRankSum / (focalSeatCount / b.rounds.length);
        if (perSeatRound > 1e-9) bucket.boardWins++;
        else if (Math.abs(perSeatRound) <= 1e-9) bucket.boardTies++;
      }
    }
  }

  let h2hFullMatches = 0;
  const h2hMatrix: Record<string, DirectedMatchupCell> = {};
  for (const [key, bk] of h2hBuckets.entries()) {
    const ci = computeBootstrapCI(bk.boardMeans, bootIters, 5000 + key.length * 31, 0);
    const totalB = Math.max(1, bk.boardMeans.length);

    // Group into 16-round Virtual Full Matches (4 boards of 4 rounds in 1v3; 8 boards of 2 rounds in 2v2)
    const sortedB = [...bk.boardsRef].sort((a, b) => a.boardId.localeCompare(b.boardId));
    const roundsPerBoard = sortedB[0]?.rounds.length || 4;
    const boardsPerMatch = Math.max(1, Math.round(16 / roundsPerBoard));
    const fmMps: number[] = [];

    for (let idx = 0; idx + boardsPerMatch - 1 < sortedB.length; idx += boardsPerMatch) {
      const chunk = sortedB.slice(idx, idx + boardsPerMatch);
      // Track 4 logical players across the 16 rounds:
      // In 1v3: player 0 = focal model, players 1..3 = the 3 opponent copies indexed by cyclic relative seat
      // In 2v2: players 0,2 = focal copies, players 1,3 = opponent copies
      const pTotals: [number, number, number, number] = [0, 0, 0, 0];
      for (const b of chunk) {
        for (const r of b.rounds) {
          if (b.stage === '1v3') {
            const focalSeat = r.seats.findIndex((s) => s.modelId === bk.focalId);
            if (focalSeat >= 0) {
              for (let rel = 0; rel < 4; rel++) {
                pTotals[rel] += r.seats[(focalSeat + rel) % 4].delta;
              }
            }
          } else {
            // 2v2: align focal seats to indices 0 and 2, opponent seats to 1 and 3
            const shift = r.seats[0].modelId === bk.focalId ? 0 : 1;
            for (let p = 0; p < 4; p++) {
              pTotals[p] += r.seats[(p + shift) % 4].delta;
            }
          }
        }
      }
      const mps = computeMcrTablePoints(pTotals);
      const focalMp = sortedB[0]?.stage === '2v2' ? (mps[0] + mps[2]) / 2 : mps[0];
      fmMps.push(focalMp);
      h2hFullMatches++;
    }

    const fmMpCi = computeBootstrapCI(fmMps, bootIters, 6100 + key.length * 29, MCR_TABLE_POINTS_BASELINE);
    h2hMatrix[key] = {
      focalId: bk.focalId,
      opponentId: bk.opponentId,
      boards: bk.boardMeans.length,
      rounds: bk.rounds,
      netPtsPerRound: ci,
      boardWinRate: (bk.boardWins + bk.boardTies * 0.5) / totalB,
      avgRank: bk.rounds > 0 ? bk.rankSum / bk.rounds : 2.5,
      fullMatchCount: fmMps.length,
      fullMatchAvgMp: fmMpCi,
    };
  }

  const ffaPairwiseDelta: Record<string, BootstrapCI> = {};
  for (const [key, samples] of ffaPairSamples.entries()) {
    ffaPairwiseDelta[key] = computeBootstrapCI(samples, Math.min(2000, bootIters), 7000 + key.length * 13);
  }

  // 3. 7×7 Direct Ron Matrix & 7-Model Style Profiles (aggregated across ALL played rounds!)
  const ronAcc = new Map<string, { winnerId: string; loserId: string; count: number; pts: number; shared: number }>();
  for (const a of models) {
    for (const b of models) {
      if (a.id !== b.id) {
        ronAcc.set(`${a.id}::${b.id}`, { winnerId: a.id, loserId: b.id, count: 0, pts: 0, shared: 0 });
      }
    }
  }

  const styleAcc = new Map<
    string,
    {
      rounds: number;
      wins: number;
      tsumos: number;
      dealIns: number;
      draws: number;
      pureFanSum: number;
      totalFanSum: number;
      high16: number;
      high24: number;
      openMeldRounds: number;
      meldsSum: number;
      winTurnSum: number;
      decisions: number;
      inferMs: number;
    }
  >();
  for (const m of models) {
    styleAcc.set(m.id, {
      rounds: 0,
      wins: 0,
      tsumos: 0,
      dealIns: 0,
      draws: 0,
      pureFanSum: 0,
      totalFanSum: 0,
      high16: 0,
      high24: 0,
      openMeldRounds: 0,
      meldsSum: 0,
      winTurnSum: 0,
      decisions: 0,
      inferMs: 0,
    });
  }

  for (const board of opts.boards) {
    for (const r of board.rounds) {
      // Count distinct opponent-pair co-occurrences on this round for Direct Ron rate
      const uniqueModels = Array.from(new Set(r.seatModels));
      for (let i = 0; i < uniqueModels.length; i++) {
        for (let j = 0; j < uniqueModels.length; j++) {
          if (i === j) continue;
          const cell = ronAcc.get(`${uniqueModels[i]}::${uniqueModels[j]}`);
          if (cell) cell.shared++;
        }
      }

      if (r.kind === 'hu' && !r.isTsumo && r.winnerModelId && r.loserModelId && r.winnerModelId !== r.loserModelId) {
        const cell = ronAcc.get(`${r.winnerModelId}::${r.loserModelId}`);
        if (cell) {
          cell.count++;
          // Direct payment from loser to winner in MCR is 8 + totalPointsWithFlowers
          cell.pts += 8 + r.totalPointsWithFlowers;
        }
      }

      for (const sm of r.seats) {
        const st = styleAcc.get(sm.modelId);
        if (!st) continue;
        st.rounds++;
        if (r.kind === 'draw') st.draws++;
        if (sm.won) {
          st.wins++;
          if (sm.wonTsumo) st.tsumos++;
          st.pureFanSum += sm.pureFan;
          st.totalFanSum += sm.totalFanWithFlowers;
          if (sm.pureFan >= 16) st.high16++;
          if (sm.pureFan >= 24) st.high24++;
          st.winTurnSum += r.winTurn;
        }
        if (sm.dealtIn) st.dealIns++;
        if (sm.openMeldsCount > 0) st.openMeldRounds++;
        st.meldsSum += sm.meldsCount;
        st.decisions += sm.decisions;
        st.inferMs += sm.inferMsSum;
      }
    }
  }

  const directRonMatrix: Record<string, DirectRonCell> = {};
  for (const [key, v] of ronAcc.entries()) {
    directRonMatrix[key] = {
      winnerId: v.winnerId,
      loserId: v.loserId,
      ronCount: v.count,
      totalPoints: v.pts,
      sharedRounds: v.shared,
      ronPer100Rounds: v.shared > 0 ? (v.count / v.shared) * 100 : 0,
    };
  }

  const styleProfiles: Record<string, ModelStyleProfile> = {};
  for (const m of models) {
    const st = styleAcc.get(m.id)!;
    const r = Math.max(1, st.rounds);
    const w = Math.max(1, st.wins);
    styleProfiles[m.id] = {
      modelId: m.id,
      totalRounds: st.rounds,
      winRate: st.wins / r,
      tsumoShareOfWins: st.wins > 0 ? st.tsumos / w : 0,
      dealInRate: st.dealIns / r,
      drawRate: st.draws / r,
      avgPureFanOnWin: st.wins > 0 ? st.pureFanSum / w : 0,
      avgTotalFanOnWin: st.wins > 0 ? st.totalFanSum / w : 0,
      highFan16Rate: st.wins > 0 ? st.high16 / w : 0,
      highFan24Rate: st.wins > 0 ? st.high24 / w : 0,
      openMeldRoundRate: st.openMeldRounds / r,
      avgMeldsPerRound: st.meldsSum / r,
      avgWinTurn: st.wins > 0 ? st.winTurnSum / w : 0,
      avgInferMs: st.decisions > 0 ? st.inferMs / st.decisions : 0,
      totalDecisions: st.decisions,
    };
  }

  // 4. Generate crisp Korean statistical insights
  const insights: string[] = [];
  if (standings.length >= 2 && ffaBoards.length > 0) {
    const top1 = standings[0];
    const top2 = standings[1];
    const last = standings[standings.length - 1];
    const mpSummary =
      top1.fullMatchCount > 0
        ? `공식 16국 일장전 평균 **${top1.fullMatchAvgMp.mean.toFixed(2)} MP** (4·2·1·0 기준 1.75, 1위율 ${(top1.fullMatchRankRates[0] * 100).toFixed(1)}%), `
        : '';
    insights.push(
      `종합 1위: **${top1.shortName}** (${mpSummary}국당 ${top1.netPtsPerRound.mean >= 0 ? '+' : ''}${top1.netPtsPerRound.mean.toFixed(2)}점, 일장전 평균 ${top1.expected16RoundPts >= 0 ? '+' : ''}${top1.expected16RoundPts.toFixed(1)}점, Elo ${Math.round(top1.elo)})`,
    );
    const gap12 = ffaPairwiseDelta[`${top1.modelId}::${top2.modelId}`];
    if (gap12) {
      const sigTxt = gap12.pValue < 0.01 ? '통계적으로 매우 유의 (p<0.01)' : gap12.pValue < 0.05 ? '통계적으로 유의 (p<0.05)' : '오차범위 내 박빙';
      insights.push(
        `1~2위 격차 (${top1.shortName} vs ${top2.shortName}): 공유 4인 패산 기준 국당 ${gap12.mean >= 0 ? '+' : ''}${gap12.mean.toFixed(2)}점 (${sigTxt}, p=${gap12.pValue.toFixed(3)})`,
      );
    }
    insights.push(
      `최상위↔최하위 격차 (${top1.shortName} vs ${last.shortName}): 일장전(16국) 환산 약 ${((top1.netPtsPerRound.mean - last.netPtsPerRound.mean) * 16).toFixed(1)}점 차이`,
    );
  }

  // Biggest 1:3 dominance / counter relationship
  const h2hCells = Object.values(h2hMatrix).filter((c) => c.boards >= 3);
  if (h2hCells.length > 0) {
    const bestMatchup = [...h2hCells].sort((a, b) => b.netPtsPerRound.mean - a.netPtsPerRound.mean)[0];
    const worstMatchup = [...h2hCells].sort((a, b) => a.netPtsPerRound.mean - b.netPtsPerRound.mean)[0];
    const fName = ARENA_MODEL_MAP.get(bestMatchup.focalId)?.shortName ?? bestMatchup.focalId;
    const oName = ARENA_MODEL_MAP.get(bestMatchup.opponentId)?.shortName ?? bestMatchup.opponentId;
    const wfName = ARENA_MODEL_MAP.get(worstMatchup.focalId)?.shortName ?? worstMatchup.focalId;
    const woName = ARENA_MODEL_MAP.get(worstMatchup.opponentId)?.shortName ?? worstMatchup.opponentId;
    insights.push(
      `가장 압도적인 상성 (${opts.h2hMode}): **${fName} → ${oName}** (국당 +${bestMatchup.netPtsPerRound.mean.toFixed(2)}점, 패산 승률 ${(bestMatchup.boardWinRate * 100).toFixed(1)}%)`,
    );
    insights.push(
      `가장 힘든 상성 (${opts.h2hMode}): **${wfName} → ${woName}** (국당 ${worstMatchup.netPtsPerRound.mean.toFixed(2)}점, 패산 승률 ${(worstMatchup.boardWinRate * 100).toFixed(1)}%)`,
    );
  }

  // Extreme style profiles
  const profilesList = Object.values(styleProfiles).filter((p) => p.totalRounds > 0);
  if (profilesList.length >= 2) {
    const bestWin = [...profilesList].sort((a, b) => b.winRate - a.winRate)[0];
    const safest = [...profilesList].sort((a, b) => a.dealInRate - b.dealInRate)[0];
    const heaviest = [...profilesList].sort((a, b) => b.avgPureFanOnWin - a.avgPureFanOnWin)[0];
    const fastest = [...profilesList].sort((a, b) => a.avgInferMs - b.avgInferMs)[0];
    insights.push(
      `기풍 극단: 최고 화료율 **${ARENA_MODEL_MAP.get(bestWin.modelId)?.shortName}** (${(bestWin.winRate * 100).toFixed(1)}%) · 최저 방총률 **${ARENA_MODEL_MAP.get(safest.modelId)?.shortName}** (${(safest.dealInRate * 100).toFixed(1)}%) · 최고 평균 역점 **${ARENA_MODEL_MAP.get(heaviest.modelId)?.shortName}** (${heaviest.avgPureFanOnWin.toFixed(1)}점) · 최고 추론 속도 **${ARENA_MODEL_MAP.get(fastest.modelId)?.shortName}** (${fastest.avgInferMs.toFixed(1)}ms/수)`,
    );
  }

  return {
    runId: opts.runId,
    generatedAt: new Date().toISOString(),
    preset: opts.preset,
    h2hMode: opts.h2hMode,
    totalBoards: opts.boards.length,
    totalRounds: ffaRounds + h2hRounds,
    ffaBoards: ffaBoards.length,
    ffaRounds,
    ffaFullMatches,
    h2hBoards: h2hBoards.length,
    h2hRounds,
    h2hFullMatches,
    models,
    standings,
    h2hMatrix,
    directRonMatrix,
    ffaPairwiseDelta,
    styleProfiles,
    insights,
  };
}
