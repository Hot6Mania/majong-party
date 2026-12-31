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
 *  - 25R (40R for GM) demotion shield hysteresis via `resolveNextTier`.
 */

import type { MatchLength } from '../../../src/mcr/mcrGame.ts';
import {
  AI_FILL_RATING_CAP,
  INITIAL_RATING,
  type TierCode,
  getTierByCode,
  resolveNextTier,
} from '../../../src/online/tierMeta.ts';
import type { OnlineSeatRatingChange } from '../../../src/session/types.ts';

export interface RatingParticipantInput {
  playerIdx: number;
  userId?: string;
  name: string;
  isAi: boolean;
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
  one_round: 4, // Not used in ranked, kept for completeness
  east: 10,     // 4 rounds (0.28x)
  half: 20,     // 8 rounds (0.55x)
  full: 36,     // 16 rounds — official MCR standard (1.00x)
};

export const LENGTH_BONUS_SCALE: Record<MatchLength, number> = {
  one_round: 0.1,
  east: 0.28,
  half: 0.55,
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

  // Effective rating used for AI seats = average rating of human seats in this match
  const humanRatings = ps.filter((p) => !p.isAi).map((p) => p.rating);
  const avgHumanRating =
    humanRatings.length > 0
      ? Math.round(humanRatings.reduce((a, b) => a + b, 0) / humanRatings.length)
      : INITIAL_RATING;

  const effRatings = ps.map((p) => (p.isAi ? avgHumanRating : p.rating));

  // Raw MCR score differential bonus (zero-sum across the 4 seats)
  const rawBonuses = ps.map((p) => clamp(p.finalScore / 45, -6, 6));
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

    // 1. Pairwise expected & actual score against the other 3 seats
    let expectedSum = 0;
    let actualSum = 0;
    for (let j = 0; j < 4; j++) {
      if (i === j) continue;
      expectedSum += 1 / (1 + Math.pow(10, (effRatings[j] - effRatings[i]) / 400));
      if (p.finalScore > ps[j].finalScore) actualSum += 1;
      else if (p.finalScore === ps[j].finalScore) actualSum += 0.5;
    }
    const E = expectedSum / 3;
    const S = actualSum / 3;

    // 2. High-tier east-match anti-farming throttle (Diamond+ east = 0.15x instead of 0.28x)
    let kEff = baseK;
    let bScaleEff = bonusScale;
    const curTier = getTierByCode(p.tierCode);
    if (input.matchLength === 'east' && curTier.index >= 12) {
      kEff = 5.5;
      bScaleEff = 0.15;
    }

    // 3. Placement boost for first 10 ranked games
    const placementMult = p.rankedGames < 10 ? 1.4 : 1.0;

    // 4. Combine Elo + MCR score differential + AI attenuation
    let delta = Math.round((kEff * (S - E) + zeroSumBonuses[i] * bScaleEff) * placementMult * aiMult);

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
