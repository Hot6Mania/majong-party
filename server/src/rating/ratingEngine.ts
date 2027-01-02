/**
 * Rating & Tier Calculation Engine for 작연(雀宴 · Mahjong Party) Online Ranked MCR.
 *
 * Key design principles (user-approved):
 *  - Official 16-round Full Match (`full`) is the primary track (1.00x, K=36).
 *  - Half Match (`half`, 8 rounds) & East Match (`east`, 4 rounds) are allowed with
 *    proportionally smaller rating swings (`0.55x K=20` and `0.28x K=10`; Diamond+ east `0.15x`).
 *  - 4-player Pairwise Elo + zero-sum MCR raw-score differential bonus.
 *  - Placement boost (`1.4x`) for first 10 ranked games.
 *  - 2-minute consent AI-fill attenuation (`1.0 / 0.70 / 0.45 / 0.25`) + `2000 R` cap
 *    so bot-assisted matches can never be farmed to top tiers.
 *  - Abandonment / chronic disconnect penalty (`-15 R` to offender only).
 *  - 50R (60R Master / 80R GM) demotion shield hysteresis via `resolveNextTier`.
 */

import type { MatchLength } from '../../../src/mcr/mcrGame.ts';
import {
  AI_FILL_RATING_CAP,
  INITIAL_RATING,
  type TierCode,
  getCalibratedAiMeta,
  getTierByCode,
  resolveNextTier,
} from '../../../src/online/tierMeta.ts';
import type { OnlineSeatRatingChange } from '../../../src/session/types.ts';

export interface RatingParticipantInput {
  playerIdx: number;
  userId?: string;
  name: string;
  isAi: boolean;
  /** Optional model ID for AI seats so Elo reflects calibrated benchmark strength */
  aiModelId?: string;
  rating: number;
  tierCode: TierCode;
  rankedGames: number;
  finalScore: number;
  abandoned: boolean;
}

export interface RatingComputationInput {
  matchLength: MatchLength;
  participants: [
    RatingParticipantInput,
    RatingParticipantInput,
    RatingParticipantInput,
    RatingParticipantInput,
  ];
}

export const LENGTH_K_FACTOR: Record<MatchLength, number> = {
  one_round: 3, // Not used in ranked, kept for completeness
  east: 6.5,    // 4 rounds (18% of full)
  half: 15,     // 8 rounds (42% of full — strictly < 50% so 16-round Full stays premier!)
  full: 36,     // 16 rounds — official MCR Default standard (100%)
};

/** Official MCR Rule 3.9.2 Table Points (표준 점수): 4, 2, 1, 0 (average = 1.75, sum = 7.0) */
export const MCR_TABLE_POINTS_LADDER: readonly [number, number, number, number] = [4, 2, 1, 0];
export const MCR_TABLE_POINTS_BASELINE = 1.75;

/**
 * Compute official MCR 3.9.2 Table Points (4 / 2 / 1 / 0) with equal split on ties.
 * Sum across all 4 seats is ALWAYS strictly 7.0.
 */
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
    mp[i] = Math.round((sum / Math.max(1, equal)) * 100) / 100;
  }
  return mp;
}

/**
 * Exact 4-player Plackett-Luce expected MCR Table Points (summing strictly to 7.0).
 * Enumerates all 4! = 24 finish orderings using Elo strength gamma_i = 10^(r_i / 400).
 * When all 4 ratings are equal, returns [1.75, 1.75, 1.75, 1.75].
 */
export function computeExpectedMcrTablePoints(
  ratings: readonly [number, number, number, number],
): [number, number, number, number] {
  const meanR = (ratings[0] + ratings[1] + ratings[2] + ratings[3]) / 4;
  const g = ratings.map((r) => Math.pow(10, clamp((r - meanR) / 400, -4, 4)));
  const exp: [number, number, number, number] = [0, 0, 0, 0];

  for (let a = 0; a < 4; a++) {
    const sumAll = g[0] + g[1] + g[2] + g[3];
    const pA = g[a] / sumAll;
    for (let b = 0; b < 4; b++) {
      if (b === a) continue;
      const sum3 = sumAll - g[a];
      const pB = g[b] / sum3;
      for (let c = 0; c < 4; c++) {
        if (c === a || c === b) continue;
        const d = 6 - a - b - c;
        const sum2 = g[c] + g[d];
        const pPerm = pA * pB * (g[c] / sum2);
        exp[a] += pPerm * 4;
        exp[b] += pPerm * 2;
        exp[c] += pPerm * 1;
      }
    }
  }
  return exp;
}

export const LENGTH_BONUS_SCALE: Record<MatchLength, number> = {
  one_round: 0.08,
  east: 0.18,
  half: 0.42,
  full: 1.0,
};

export const AI_FILL_MULTIPLIER: Record<number, number> = {
  4: 1.0,  // 4 humans
  3: 0.7,  // 3 humans + 1 AI
  2: 0.45, // 2 humans + 2 AI
  1: 0.25, // 1 human + 3 AI
  0: 0,
};

export const ABANDON_PENALTY_RATING = 15;
export const MIN_RATING_FLOOR = 800;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Compute 1..4 placements from final scores (ties share the higher placement).
 */
export function computePlacements(scores: readonly [number, number, number, number]): [number, number, number, number] {
  const out: [number, number, number, number] = [1, 1, 1, 1];
  for (let i = 0; i < 4; i++) {
    let better = 0;
    for (let j = 0; j < 4; j++) {
      if (scores[j] > scores[i]) better++;
    }
    out[i] = better + 1;
  }
  return out;
}

/**
 * Compute authoritative rating changes for a completed Ranked MCR match.
 */
export function computeRankedRatingChanges(input: RatingComputationInput): OnlineSeatRatingChange[] {
  const ps = input.participants;
  const humanCount = ps.filter((p) => !p.isAi).length;
  const aiMult = AI_FILL_MULTIPLIER[humanCount] ?? 0;

  // Effective rating used for AI seats:
  //  - When `aiModelId` matches a calibrated AI model, use its 100,160-round benchmark rating
  //    bounded within ±300R of `avgHumanRating` so beating 최상급 AI rewards more and losing to
  //    lower-tier AI costs more without causing extreme outlier swings.
  //  - Falls back to `avgHumanRating` when `aiModelId` is omitted/unknown.
  const humanRatings = ps.filter((p) => !p.isAi).map((p) => p.rating);
  const avgHumanRating =
    humanRatings.length > 0
      ? Math.round(humanRatings.reduce((a, b) => a + b, 0) / humanRatings.length)
      : INITIAL_RATING;

  const effRatings = ps.map((p) => {
    if (!p.isAi) return p.rating;
    const meta = getCalibratedAiMeta(p.aiModelId);
    if (!meta) return avgHumanRating;
    return Math.round(clamp(meta.calibratedRating, avgHumanRating - 300, avgHumanRating + 300));
  }) as [
    number,
    number,
    number,
    number,
  ];

  // Official MCR 3.9.2 Table Points (4 / 2 / 1 / 0, sum = 7.0) & exact Plackett-Luce expected MP
  const finalScoresTuple: [number, number, number, number] = [
    ps[0].finalScore,
    ps[1].finalScore,
    ps[2].finalScore,
    ps[3].finalScore,
  ];
  const tablePoints = computeMcrTablePoints(finalScoresTuple);
  const expectedTablePoints = computeExpectedMcrTablePoints(effRatings);

  // Raw MCR score differential tiebreaker bonus (small zero-sum ±3R cap so 4·2·1·0 always dominates)
  const rawBonuses = ps.map((p) => clamp(p.finalScore / 80, -3, 3));
  const avgRawBonus = rawBonuses.reduce((a, b) => a + b, 0) / 4;
  const zeroSumBonuses = rawBonuses.map((b) => b - avgRawBonus);

  const baseK = LENGTH_K_FACTOR[input.matchLength] ?? LENGTH_K_FACTOR.full;
  const bonusScale = LENGTH_BONUS_SCALE[input.matchLength] ?? 1.0;

  return ps.map((p, i) => {
    if (p.isAi) {
      return {
        playerIdx: p.playerIdx,
        userId: undefined,
        name: p.name,
        isAi: true,
        tablePoints: tablePoints[i],
        before: effRatings[i],
        after: effRatings[i],
        delta: 0,
        tierBefore: p.tierCode,
        tierAfter: p.tierCode,
        promoted: false,
        demoted: false,
        abandoned: false,
      };
    }

    // 1. Official MCR 4·2·1·0 Table Point surprise normalized by max equal-rating swing (4 - 1.75 = 2.25)
    //    Equal-rating full match (K=36): 1st +36R, 2nd +4R, 3rd -12R, 4th -28R (exact zero-sum!)
    const mpDiffNorm = (tablePoints[i] - expectedTablePoints[i]) / 2.25;

    // 2. High-tier east-match anti-farming throttle (Diamond+ east = 10% instead of 18%)
    let kEff = baseK;
    let bScaleEff = bonusScale;
    const curTier = getTierByCode(p.tierCode);
    if (input.matchLength === 'east' && curTier.index >= 12) {
      kEff = 3.6;
      bScaleEff = 0.1;
    }

    // 3. Placement boost for first 10 ranked games
    const placementMult = p.rankedGames < 10 ? 1.4 : 1.0;

    // 4. Combine MCR 4·2·1·0 Table Points Elo + small raw-score tiebreaker + AI attenuation
    let delta = Math.round((kEff * mpDiffNorm + zeroSumBonuses[i] * bScaleEff) * placementMult * aiMult);

    // 5. AI-fill ceiling: matches with AI cannot push a player's rating above 2000 R
    if (humanCount < 4 && delta > 0) {
      if (p.rating >= AI_FILL_RATING_CAP) {
        delta = 0;
      } else if (p.rating + delta > AI_FILL_RATING_CAP) {
        delta = AI_FILL_RATING_CAP - p.rating;
      }
    }

    // 6. Abandonment penalty (offender only)
    if (p.abandoned) {
      delta -= ABANDON_PENALTY_RATING;
    }

    const after = Math.max(MIN_RATING_FLOOR, p.rating + delta);
    const actualDelta = after - p.rating;
    const nextTier = resolveNextTier(p.tierCode, after);

    return {
      playerIdx: p.playerIdx,
      userId: p.userId,
      name: p.name,
      isAi: false,
      tablePoints: tablePoints[i],
      before: p.rating,
      after,
      delta: actualDelta,
      tierBefore: p.tierCode,
      tierAfter: nextTier.code,
      promoted: nextTier.index > curTier.index,
      demoted: nextTier.index < curTier.index,
      abandoned: p.abandoned,
    };
  });
}

/** Progressive matchmaking cooldown duration (ms) for repeated abandonments */
export function computeAbandonCooldownMs(newAbandonCount: number): number {
  if (newAbandonCount <= 1) return 0; // First offense: warning only
  if (newAbandonCount === 2) return 5 * 60_000; // 5 minutes
  if (newAbandonCount === 3) return 15 * 60_000; // 15 minutes
  return 60 * 60_000; // 1 hour
}
