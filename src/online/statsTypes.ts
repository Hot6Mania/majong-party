/**
 * Shared MCR Online Statistics Types, Pure Round-Record Extractor & Derived Metrics Calculator.
 * Designed specifically for MCR (국표 마작):
 *  - Mode buckets: 단위전 (`ranked`), 우인전 (`friend`), 대회전 (`tournament`)
 *  - Length buckets: 동풍전 (`east`), 반장전 (`south`), 일장전 (`full`)
 *  - Strictly MCR-authentic: NO riichi, NO ura-dora, NO tobi, NO exhaustive-draw tenpai
 *    (MCR exhaustive draw ends with zero score transfer).
 */

import type { MatchLength, McrRoundHistoryRecord } from '../mcr/mcrGame.ts';
import { Yaku } from '../mcr/yakuCatalog.ts';
import type { OnlineMatchMode } from '../session/types.ts';

export type StatsMatchLength = 'full' | 'half' | 'east';

export const STATS_MODES: readonly OnlineMatchMode[] = ['ranked', 'friend', 'tournament'] as const;
export const STATS_LENGTHS: readonly StatsMatchLength[] = ['full', 'half', 'east'] as const;

export function toStatsMatchLength(len: MatchLength | string | undefined | null): StatsMatchLength {
  if (len === 'east' || len === 'one_round') return 'east';
  if (len === 'half') return 'half';
  return 'full';
}

export interface UserModeStatsBucket {
  games: number;
  rank1: number;
  rank2: number;
  rank3: number;
  rank4: number;
  totalTablePoints: number;
  totalFinalScore: number;
  maxMatchScore: number;
  rounds: number;
  huCount: number;
  tsumoCount: number;
  ronCount: number;
  menzenHuCount: number;
  dealInCount: number;
  drawCount: number;
  callRounds: number;
  huAfterCall: number;
  dealInAfterCall: number;
  drawAfterCall: number;
  huFanSum: number;
  huTotalPtsSum: number;
  huGainSum: number;
  dealInFanSum: number;
  dealInLossSum: number;
  roundDeltaSum: number;
  huTurnSum: number;
  flowerSum: number;
  highFan16: number;
  highFan24: number;
  highFan32: number;
  highFan64: number;
  highFan88: number;
  maxHuFan: number;
  maxHuTotalPts: number;
  maxHuStreak: number;
  curHuStreak: number;
  yakuCounts: Record<string, number>;
}

export interface OnlinePlayerStatsProfileSummary {
  userId: string;
  nickname: string;
  nicknameTag: string;
  tierCode: string;
  rating: number;
  peakRating: number;
  friendCode: string;
  seasonLabel: string;
  avatarIconId?: string;
  avatarVoiceId?: string;
}

export interface OnlineRatingHistoryPoint {
  matchId: string;
  matchLength: StatsMatchLength;
  ratingBefore: number;
  ratingAfter: number;
  delta: number;
  placement: number; // 1..4
  finishedAt: number;
}

export interface OnlinePlayerStatsResponse {
  profile: OnlinePlayerStatsProfileSummary;
  buckets: Record<OnlineMatchMode, Record<StatsMatchLength, UserModeStatsBucket>>;
  ratingHistory?: OnlineRatingHistoryPoint[];
}

export function createEmptyStatsBucket(): UserModeStatsBucket {
  return {
    games: 0,
    rank1: 0,
    rank2: 0,
    rank3: 0,
    rank4: 0,
    totalTablePoints: 0,
    totalFinalScore: 0,
    maxMatchScore: 0,
    rounds: 0,
    huCount: 0,
    tsumoCount: 0,
    ronCount: 0,
    menzenHuCount: 0,
    dealInCount: 0,
    drawCount: 0,
    callRounds: 0,
    huAfterCall: 0,
    dealInAfterCall: 0,
    drawAfterCall: 0,
    huFanSum: 0,
    huTotalPtsSum: 0,
    huGainSum: 0,
    dealInFanSum: 0,
    dealInLossSum: 0,
    roundDeltaSum: 0,
    huTurnSum: 0,
    flowerSum: 0,
    highFan16: 0,
    highFan24: 0,
    highFan32: 0,
    highFan64: 0,
    highFan88: 0,
    maxHuFan: 0,
    maxHuTotalPts: 0,
    maxHuStreak: 0,
    curHuStreak: 0,
    yakuCounts: {},
  };
}

export function createEmptyStatsMatrix(): Record<OnlineMatchMode, Record<StatsMatchLength, UserModeStatsBucket>> {
  return {
    ranked: {
      full: createEmptyStatsBucket(),
      half: createEmptyStatsBucket(),
      east: createEmptyStatsBucket(),
    },
    friend: {
      full: createEmptyStatsBucket(),
      half: createEmptyStatsBucket(),
      east: createEmptyStatsBucket(),
    },
    tournament: {
      full: createEmptyStatsBucket(),
      half: createEmptyStatsBucket(),
      east: createEmptyStatsBucket(),
    },
  };
}

export function mergeStatsBuckets(buckets: readonly UserModeStatsBucket[]): UserModeStatsBucket {
  const out = createEmptyStatsBucket();
  let hasMaxScore = false;
  for (const b of buckets) {
    if (!b) continue;
    out.games += b.games;
    out.rank1 += b.rank1;
    out.rank2 += b.rank2;
    out.rank3 += b.rank3;
    out.rank4 += b.rank4;
    out.totalTablePoints += b.totalTablePoints;
    out.totalFinalScore += b.totalFinalScore;
    if (b.games > 0) {
      out.maxMatchScore = hasMaxScore ? Math.max(out.maxMatchScore, b.maxMatchScore) : b.maxMatchScore;
      hasMaxScore = true;
    }
    out.rounds += b.rounds;
    out.huCount += b.huCount;
    out.tsumoCount += b.tsumoCount;
    out.ronCount += b.ronCount;
    out.menzenHuCount += b.menzenHuCount;
    out.dealInCount += b.dealInCount;
    out.drawCount += b.drawCount;
    out.callRounds += b.callRounds;
    out.huAfterCall += b.huAfterCall;
    out.dealInAfterCall += b.dealInAfterCall;
    out.drawAfterCall += b.drawAfterCall;
    out.huFanSum += b.huFanSum;
    out.huTotalPtsSum += b.huTotalPtsSum;
    out.huGainSum += b.huGainSum;
    out.dealInFanSum += b.dealInFanSum;
    out.dealInLossSum += b.dealInLossSum;
    out.roundDeltaSum += b.roundDeltaSum;
    out.huTurnSum += b.huTurnSum;
    out.flowerSum += b.flowerSum;
    out.highFan16 += b.highFan16;
    out.highFan24 += b.highFan24;
    out.highFan32 += b.highFan32;
    out.highFan64 += b.highFan64;
    out.highFan88 += b.highFan88;
    out.maxHuFan = Math.max(out.maxHuFan, b.maxHuFan);
    out.maxHuTotalPts = Math.max(out.maxHuTotalPts, b.maxHuTotalPts);
    out.maxHuStreak = Math.max(out.maxHuStreak, b.maxHuStreak);
    for (const [k, cnt] of Object.entries(b.yakuCounts ?? {})) {
      if (cnt > 0) out.yakuCounts[k] = (out.yakuCounts[k] ?? 0) + cnt;
    }
  }
  return out;
}

export interface PerPlayerMatchRoundDelta {
  rounds: number;
  huCount: number;
  tsumoCount: number;
  ronCount: number;
  menzenHuCount: number;
  dealInCount: number;
  drawCount: number;
  callRounds: number;
  huAfterCall: number;
  dealInAfterCall: number;
  drawAfterCall: number;
  huFanSum: number;
  huTotalPtsSum: number;
  huGainSum: number;
  dealInFanSum: number;
  dealInLossSum: number;
  roundDeltaSum: number;
  huTurnSum: number;
  flowerSum: number;
  highFan16: number;
  highFan24: number;
  highFan32: number;
  highFan64: number;
  highFan88: number;
  maxHuFan: number;
  maxHuTotalPts: number;
  /** Per-round boolean sequence of whether this player won each round (for accurate cross-match maxHuStreak!) */
  roundHuSequence: boolean[];
  yakuCounts: Record<string, number>;
}

/**
 * Extract exact per-player (`playerIdx` 0..3) MCR statistics from completed match rounds.
 * Open calls = chi / pon / daiminkan / shominkan (concealed `ankan` does NOT count as open call).
 * Exhaustive draw (`draw`) records draw rate only (no tenpai transfer in MCR).
 */
export function extractPerPlayerMatchStats(
  rounds: readonly McrRoundHistoryRecord[],
): [PerPlayerMatchRoundDelta, PerPlayerMatchRoundDelta, PerPlayerMatchRoundDelta, PerPlayerMatchRoundDelta] {
  const mk = (): PerPlayerMatchRoundDelta => ({
    rounds: 0,
    huCount: 0,
    tsumoCount: 0,
    ronCount: 0,
    menzenHuCount: 0,
    dealInCount: 0,
    drawCount: 0,
    callRounds: 0,
    huAfterCall: 0,
    dealInAfterCall: 0,
    drawAfterCall: 0,
    huFanSum: 0,
    huTotalPtsSum: 0,
    huGainSum: 0,
    dealInFanSum: 0,
    dealInLossSum: 0,
    roundDeltaSum: 0,
    huTurnSum: 0,
    flowerSum: 0,
    highFan16: 0,
    highFan24: 0,
    highFan32: 0,
    highFan64: 0,
    highFan88: 0,
    maxHuFan: 0,
    maxHuTotalPts: 0,
    roundHuSequence: [],
    yakuCounts: {},
  });
  const out: [PerPlayerMatchRoundDelta, PerPlayerMatchRoundDelta, PerPlayerMatchRoundDelta, PerPlayerMatchRoundDelta] = [
    mk(),
    mk(),
    mk(),
    mk(),
  ];

  for (const r of rounds) {
    const settle = r.settlement;
    if (!settle) continue;

    // Track per-seat discards (for Hu turn count) and open calls from events + revealedMelds
    const discardsBySeat = [0, 0, 0, 0];
    const openCalledSeats = new Set<number>();
    for (const ev of r.events ?? []) {
      if (ev.seat < 0 || ev.seat > 3) continue;
      if (ev.type === 'play') {
        discardsBySeat[ev.seat]++;
      } else if (ev.type === 'chi' || ev.type === 'pon' || ev.type === 'daiminkan' || ev.type === 'shominkan') {
        openCalledSeats.add(ev.seat);
      }
    }
    for (let s = 0; s < 4; s++) {
      const melds = settle.revealedMelds?.[s] ?? [];
      if (melds.some((m) => m.type !== 'ankan')) {
        openCalledSeats.add(s);
      }
    }

    for (let s = 0; s < 4; s++) {
      const pIdx = r.seatToPlayer?.[s] ?? s;
      if (pIdx < 0 || pIdx > 3) continue;
      const d = out[pIdx];
      const called = openCalledSeats.has(s);
      const delta = settle.scoreDeltas?.[pIdx] ?? 0;

      d.rounds += 1;
      d.flowerSum += settle.revealedFlowers?.[s]?.length ?? 0;
      d.roundDeltaSum += delta;
      if (called) d.callRounds += 1;

      if (settle.kind === 'draw') {
        d.drawCount += 1;
        if (called) d.drawAfterCall += 1;
        d.roundHuSequence.push(false);
        continue;
      }

      if (settle.winnerSeat === s) {
        d.huCount += 1;
        d.roundHuSequence.push(true);
        if (settle.isTsumo) d.tsumoCount += 1;
        else d.ronCount += 1;
        if (called) d.huAfterCall += 1;
        else d.menzenHuCount += 1;

        const pureFan = settle.scoreResult?.totalScore ?? 8;
        const totalPts = settle.totalPointsWithFlowers ?? pureFan + (settle.flowerCount ?? 0);
        const turnNum = Math.max(1, discardsBySeat[s] + 1);

        d.huFanSum += pureFan;
        d.huTotalPtsSum += totalPts;
        d.huGainSum += Math.max(0, delta);
        d.huTurnSum += turnNum;
        if (pureFan > d.maxHuFan) d.maxHuFan = pureFan;
        if (totalPts > d.maxHuTotalPts) d.maxHuTotalPts = totalPts;

        if (pureFan >= 16) d.highFan16 += 1;
        if (pureFan >= 24) d.highFan24 += 1;
        if (pureFan >= 32) d.highFan32 += 1;
        if (pureFan >= 64) d.highFan64 += 1;
        if (pureFan >= 88) d.highFan88 += 1;

        for (const y of settle.scoreResult?.yakus ?? []) {
          const yKey = String(y.yaku);
          d.yakuCounts[yKey] = (d.yakuCounts[yKey] ?? 0) + (y.count > 0 ? y.count : 1);
        }
        if ((settle.flowerCount ?? 0) > 0) {
          const fk = String(Yaku.FlowerTiles);
          d.yakuCounts[fk] = (d.yakuCounts[fk] ?? 0) + 1;
        }
      } else {
        d.roundHuSequence.push(false);
        if (!settle.isTsumo && settle.loserSeat === s) {
          d.dealInCount += 1;
          if (called) d.dealInAfterCall += 1;
          d.dealInFanSum += settle.scoreResult?.totalScore ?? 8;
          d.dealInLossSum += Math.abs(Math.min(0, delta));
        }
      }
    }
  }

  return out;
}

export interface DerivedMcrStats {
  games: number;
  rounds: number;
  rank1Rate: number | null;
  rank2Rate: number | null;
  rank3Rate: number | null;
  rank4Rate: number | null;
  avgRank: number | null;
  avgMp: number | null;
  avgMatchScore: number | null;
  huRate: number | null;
  tsumoRate: number | null;
  ronRate: number | null;
  dealInRate: number | null;
  callRate: number | null;
  drawRate: number | null;
  menzenHuRate: number | null;
  huAfterCallRate: number | null;
  dealInAfterCallRate: number | null;
  drawAfterCallRate: number | null;
  callRateWhenDealIn: number | null;
  avgHuFan: number | null;
  avgHuTotalPts: number | null;
  avgHuGain: number | null;
  avgDealInFan: number | null;
  avgDealInLoss: number | null;
  avgHuTurn: number | null;
  avgFlowerPerRound: number | null;
  huEfficiency: number | null;
  dealInCost: number | null;
  netHuEfficiency: number | null;
  avgRoundDelta: number | null;
}

export function computeDerivedMcrStats(b: UserModeStatsBucket): DerivedMcrStats {
  const g = b.games;
  const r = b.rounds;
  const ratio = (num: number, den: number) => (den > 0 ? num / den : null);
  const pct = (num: number, den: number) => (den > 0 ? (num / den) * 100 : null);
  const rankTotal = b.rank1 + b.rank2 + b.rank3 + b.rank4;

  const huEfficiency = ratio(b.huGainSum, r);
  const dealInCost = ratio(b.dealInLossSum, r);

  return {
    games: g,
    rounds: r,
    rank1Rate: pct(b.rank1, rankTotal),
    rank2Rate: pct(b.rank2, rankTotal),
    rank3Rate: pct(b.rank3, rankTotal),
    rank4Rate: pct(b.rank4, rankTotal),
    avgRank: ratio(b.rank1 + b.rank2 * 2 + b.rank3 * 3 + b.rank4 * 4, rankTotal),
    avgMp: ratio(b.totalTablePoints, g),
    avgMatchScore: ratio(b.totalFinalScore, g),
    huRate: pct(b.huCount, r),
    tsumoRate: pct(b.tsumoCount, b.huCount),
    ronRate: pct(b.ronCount, b.huCount),
    dealInRate: pct(b.dealInCount, r),
    callRate: pct(b.callRounds, r),
    drawRate: pct(b.drawCount, r),
    menzenHuRate: pct(b.menzenHuCount, b.huCount),
    huAfterCallRate: pct(b.huAfterCall, b.callRounds),
    dealInAfterCallRate: pct(b.dealInAfterCall, b.callRounds),
    drawAfterCallRate: pct(b.drawAfterCall, b.callRounds),
    callRateWhenDealIn: pct(b.dealInAfterCall, b.dealInCount),
    avgHuFan: ratio(b.huFanSum, b.huCount),
    avgHuTotalPts: ratio(b.huTotalPtsSum, b.huCount),
    avgHuGain: ratio(b.huGainSum, b.huCount),
    avgDealInFan: ratio(b.dealInFanSum, b.dealInCount),
    avgDealInLoss: ratio(b.dealInLossSum, b.dealInCount),
    avgHuTurn: ratio(b.huTurnSum, b.huCount),
    avgFlowerPerRound: ratio(b.flowerSum, r),
    huEfficiency,
    dealInCost,
    netHuEfficiency: huEfficiency !== null && dealInCost !== null ? huEfficiency - dealInCost : null,
    avgRoundDelta: ratio(b.roundDeltaSum, r),
  };
}
