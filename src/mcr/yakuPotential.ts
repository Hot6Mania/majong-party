/**
 * Deterministic MCR (Chinese Official Mahjong) 8-Fan Yaku Potential & Roadmap Analyzer.
 * Zero-download, sub-millisecond rule-based guide that complements neural EV/deal-in heads:
 *  - Evaluates closest 8+ point target yaku routes for the current hand & melds
 *  - Detects special-form proximity (칠대 24 / 조합룡 12 / 전불고 12 · 칠성불고 24 / 십삼요 88)
 *  - Advises on Furo (치/퐁/깡) 8-fan safety (menzen loss vs guaranteed 8+ fan route)
 */

import type { McrMeld } from './mcrGame.ts';
import { mcrShanten } from './shanten.ts';
import { isFlowerTile, isHonorTile, isNumberTile, isOutsideTile, tileNumber } from './tiles.ts';

function isSimpleTile(t: number): boolean {
  if (!isNumberTile(t)) return false;
  const n = tileNumber(t);
  return n >= 2 && n <= 8;
}

function isTerminalOrHonor(t: number): boolean {
  return isOutsideTile(t);
}

function tileSuitIndex(t: number): number {
  if (!isNumberTile(t)) return -1;
  return Math.floor(t / 9);
}

function computeAllShantenFromHand(hand: readonly number[], meldsCount: number) {
  const c = new Array<number>(34).fill(0);
  for (const t of hand) {
    if (t >= 0 && t < 34 && !isFlowerTile(t)) c[t]++;
  }
  const r = mcrShanten(c, meldsCount);
  return {
    min: r.shanten,
    standard: r.regular,
    sevenPairs: r.sevenPairs,
    thirteenOrphans: r.thirteenOrphans,
    honorsKnitted: r.honorsKnitted,
    knittedStraight: r.knittedStraight,
  };
}

export interface YakuRouteHint {
  id: string;
  nameKo: string;
  points: number;
  shantenEst: number;
  summary: string;
  tone: 'high' | 'mid' | 'special';
}

export interface FuroSafetyHint {
  status: 'safe' | 'caution';
  label: string;
}

export interface HandYakuPotential {
  routes: YakuRouteHint[];
  specialAlert: string | null;
  bestShanten: number;
  ukeireCount: number;
  currentMinGuaranteedPts: number;
}

function countTiles34(hand: readonly number[]): number[] {
  const c = new Array<number>(34).fill(0);
  for (const t of hand) {
    if (t >= 0 && t < 34 && !isFlowerTile(t)) c[t]++;
  }
  return c;
}

function countAllTiles34(hand: readonly number[], melds: readonly McrMeld[]): number[] {
  const c = countTiles34(hand);
  for (const m of melds) {
    // Count 3 tiles per meld (even kong = 1 group of 3 for flush/suit/simple ratio)
    const len = Math.min(3, m.tiles.length);
    for (let i = 0; i < len; i++) {
      const t = m.tiles[i];
      if (t >= 0 && t < 34) c[t]++;
    }
  }
  return c;
}

/** Estimate already-secured or nearly-secured sub-yaku points (dragons, winds, kongs, etc.) */
function estimateGuaranteedSubPoints(
  hand: readonly number[],
  melds: readonly McrMeld[],
  roundWind: number,
  seatWind: number,
): { pts: number; labels: string[] } {
  let pts = 0;
  const labels: string[] = [];
  const counts = countTiles34(hand);

  let dragonPungs = 0;
  let windPungs = 0;
  let ankanCnt = 0;
  let mingkanCnt = 0;

  for (const m of melds) {
    const t = m.firstTile;
    if (m.type === 'ankan') ankanCnt++;
    else if (m.type === 'daiminkan' || m.type === 'shominkan') mingkanCnt++;
    if (m.type !== 'chi' && t >= 0 && t < 34) {
      if (t >= 31) dragonPungs++;
      if (t >= 27 && t <= 30) {
        windPungs++;
        if (t - 27 === roundWind) { pts += 2; labels.push('권풍각'); }
        if (t - 27 === seatWind) { pts += 2; labels.push('문풍각'); }
      }
    }
  }

  for (let t = 27; t < 34; t++) {
    if (counts[t] >= 3) {
      if (t >= 31) dragonPungs++;
      else {
        windPungs++;
        if (t - 27 === roundWind) { pts += 2; labels.push('권풍각'); }
        if (t - 27 === seatWind) { pts += 2; labels.push('문풍각'); }
      }
    }
  }

  if (dragonPungs >= 3) { pts += 88; labels.push('대삼원'); }
  else if (dragonPungs === 2) { pts += 6; labels.push('쌍전각'); }
  else if (dragonPungs === 1) { pts += 2; labels.push('전각'); }

  if (windPungs >= 3) { pts += 12; labels.push('삼풍각'); }

  if (ankanCnt >= 2) { pts += 8; labels.push('쌍암공'); }
  else if (ankanCnt === 1) { pts += 2; labels.push('암공'); }
  if (mingkanCnt >= 2) { pts += 4; labels.push('쌍명공'); }
  else if (mingkanCnt === 1) { pts += 1; labels.push('명공'); }

  return { pts, labels };
}

/**
 * Analyze current hand + melds and return Top-3 closest 8+ point MCR yaku routes,
 * special-hand proximity alert, and overall shanten.
 */
export function analyzeHandYakuPotential(
  hand: readonly number[],
  melds: readonly McrMeld[],
  roundWind: number,
  seatWind: number,
  visibleCounts?: readonly number[],
): HandYakuPotential {
  const cleanHand = hand.filter((t) => t >= 0 && t < 34);
  const sh = computeAllShantenFromHand(cleanHand, melds.length);
  const allCounts = countAllTiles34(cleanHand, melds);
  const handCounts = countTiles34(cleanHand);
  const totalSlots = cleanHand.length + melds.length * 3;
  const isMenzen = melds.every((m) => m.type === 'ankan');

  const sub = estimateGuaranteedSubPoints(cleanHand, melds, roundWind, seatWind);
  const routes: YakuRouteHint[] = [];

  // 1. Special forms (only when concealed / 0 melds)
  if (melds.length === 0) {
    if (sh.sevenPairs <= 2) {
      routes.push({
        id: 'seven_pairs',
        nameKo: '칠대',
        points: 24,
        shantenEst: sh.sevenPairs,
        summary: `24점 · ${sh.sevenPairs === 0 ? '텐파이' : `${sh.sevenPairs}샹텐`}`,
        tone: 'high',
      });
    }
    if (sh.knittedStraight <= 2) {
      routes.push({
        id: 'knitted_straight',
        nameKo: '조합룡',
        points: 12,
        shantenEst: sh.knittedStraight,
        summary: `12점 · ${sh.knittedStraight === 0 ? '텐파이' : `${sh.knittedStraight}샹텐`}`,
        tone: 'special',
      });
    }
    if (sh.honorsKnitted <= 2) {
      const honorTypes = allCounts.slice(27, 34).filter((c) => c > 0).length;
      const isGreater = honorTypes >= 6;
      routes.push({
        id: 'honors_knitted',
        nameKo: isGreater ? '칠성불고' : '전불고',
        points: isGreater ? 24 : 12,
        shantenEst: sh.honorsKnitted,
        summary: `${isGreater ? 24 : 12}점 · ${sh.honorsKnitted === 0 ? '텐파이' : `${sh.honorsKnitted}샹텐`}`,
        tone: 'special',
      });
    }
    if (sh.thirteenOrphans <= 3) {
      routes.push({
        id: 'thirteen_orphans',
        nameKo: '십삼요',
        points: 88,
        shantenEst: sh.thirteenOrphans,
        summary: `88점 · ${sh.thirteenOrphans === 0 ? '텐파이' : `${sh.thirteenOrphans}샹텐`}`,
        tone: 'high',
      });
    }
  }

  // 2. Flush family (청일색 24 / 혼일색 6 + sub)
  const suitCnt = [0, 0, 0];
  let honorCnt = 0;
  for (let t = 0; t < 34; t++) {
    if (allCounts[t] === 0) continue;
    if (t < 9) suitCnt[0] += allCounts[t];
    else if (t < 18) suitCnt[1] += allCounts[t];
    else if (t < 27) suitCnt[2] += allCounts[t];
    else honorCnt += allCounts[t];
  }
  const bestSuit = suitCnt[0] >= suitCnt[1] && suitCnt[0] >= suitCnt[2] ? 0 : suitCnt[1] >= suitCnt[2] ? 1 : 2;
  const suitNames = ['만수', '통수', '삭수'];
  const bestSuitTotal = suitCnt[bestSuit];
  const offFlushFull = totalSlots - bestSuitTotal;
  const offFlushHalf = totalSlots - (bestSuitTotal + honorCnt);

  if (offFlushFull <= 3 && bestSuitTotal >= 9) {
    routes.push({
      id: 'full_flush',
      nameKo: `청일색 (${suitNames[bestSuit]})`,
      points: 24,
      shantenEst: Math.max(sh.standard, Math.ceil(offFlushFull * 0.7)),
      summary: `24점 · ${suitNames[bestSuit]} ${bestSuitTotal}장`,
      tone: 'high',
    });
  } else if (offFlushHalf <= 3 && bestSuitTotal + honorCnt >= 10) {
    const targetPts = 6 + Math.max(2, sub.pts || (isMenzen ? 2 : 2));
    routes.push({
      id: 'half_flush',
      nameKo: sub.labels.length > 0 ? `혼일색+${sub.labels[0]}` : `혼일색 (${suitNames[bestSuit]})`,
      points: targetPts,
      shantenEst: Math.max(sh.standard, Math.ceil(offFlushHalf * 0.75)),
      summary: `${targetPts}점 목표 · ${suitNames[bestSuit]}+자패 ${bestSuitTotal + honorCnt}장`,
      tone: 'mid',
    });
  }

  // 3. All Pungs (팽팽화 6 + sub)
  let pairOrMoreGroups = melds.filter((m) => m.type !== 'chi').length;
  let pairCnt = 0;
  for (let t = 0; t < 34; t++) {
    if (handCounts[t] >= 3) pairOrMoreGroups++;
    else if (handCounts[t] === 2) pairCnt++;
  }
  const hasChi = melds.some((m) => m.type === 'chi');
  if (!hasChi && pairOrMoreGroups * 2 + pairCnt >= 6) {
    const toitoiEst = Math.max(0, 4 - pairOrMoreGroups - Math.floor(pairCnt / 2));
    const pts = 6 + Math.max(2, sub.pts || 2);
    routes.push({
      id: 'all_pungs',
      nameKo: sub.labels.length > 0 ? `팽팽화+${sub.labels[0]}` : '팽팽화',
      points: pts,
      shantenEst: Math.max(sh.standard, toitoiEst),
      summary: `${pts}점 목표 · 커쯔 ${pairOrMoreGroups}·또이 ${pairCnt}`,
      tone: 'mid',
    });
  }

  // 4. Pure Straight (청룡 16)
  for (let s = 0; s < 3; s++) {
    let distinct1to9 = 0;
    for (let n = 0; n < 9; n++) {
      if (allCounts[s * 9 + n] > 0) distinct1to9++;
    }
    if (distinct1to9 >= 7) {
      routes.push({
        id: `pure_straight_${s}`,
        nameKo: `청룡 (${suitNames[s]})`,
        points: 16,
        shantenEst: Math.max(sh.standard, 9 - distinct1to9),
        summary: `16점 · ${suitNames[s]} 1~9 중 ${distinct1to9}종 보유`,
        tone: 'high',
      });
    }
  }

  // 5. Mixed Triple Chow (삼색삼동순 8) & Mixed Straight (화룡 8)
  let bestSanShoku = 0;
  let bestSanStart = 1;
  for (let start = 0; start <= 6; start++) {
    let hits = 0;
    for (let s = 0; s < 3; s++) {
      for (let d = 0; d < 3; d++) {
        if (allCounts[s * 9 + start + d] > 0) hits++;
      }
    }
    if (hits > bestSanShoku) {
      bestSanShoku = hits;
      bestSanStart = start + 1;
    }
  }
  if (bestSanShoku >= 7) {
    routes.push({
      id: 'mixed_triple_chow',
      nameKo: `삼색삼동순 ${bestSanStart}${bestSanStart + 1}${bestSanStart + 2}`,
      points: 8,
      shantenEst: Math.max(sh.standard, 9 - bestSanShoku),
      summary: `8점 단독 · 9장 중 ${bestSanShoku}장 보유`,
      tone: 'mid',
    });
  }

  // Mixed Straight (화룡 8) across 6 permutations of 3 suits for [123, 456, 789]
  const perms = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  let bestFlowerDragon = 0;
  for (const [sA, sB, sC] of perms) {
    let hits = 0;
    for (let d = 0; d < 3; d++) {
      if (allCounts[sA * 9 + d] > 0) hits++;
      if (allCounts[sB * 9 + 3 + d] > 0) hits++;
      if (allCounts[sC * 9 + 6 + d] > 0) hits++;
    }
    if (hits > bestFlowerDragon) bestFlowerDragon = hits;
  }
  if (bestFlowerDragon >= 7) {
    routes.push({
      id: 'mixed_straight',
      nameKo: '화룡',
      points: 8,
      shantenEst: Math.max(sh.standard, 9 - bestFlowerDragon),
      summary: `8점 단독 · 3무늬 1~9 중 ${bestFlowerDragon}장 보유`,
      tone: 'mid',
    });
  }

  // 6. All Types (오문제 6 + sub)
  const hasM = suitCnt[0] > 0;
  const hasP = suitCnt[1] > 0;
  const hasS = suitCnt[2] > 0;
  const hasWind = allCounts.slice(27, 31).some((c) => c > 0);
  const hasDrag = allCounts.slice(31, 34).some((c) => c > 0);
  const typeHit = [hasM, hasP, hasS, hasWind, hasDrag].filter(Boolean).length;
  if (typeHit === 5) {
    const pts = 6 + Math.max(2, sub.pts || 2);
    routes.push({
      id: 'all_types',
      nameKo: sub.labels.length > 0 ? `오문제+${sub.labels[0]}` : '오문제',
      points: pts,
      shantenEst: sh.standard,
      summary: `${pts}점 목표 · 5종류 모두 확보`,
      tone: 'mid',
    });
  }

  // 7. All Simples (단요 2 + 평화/멘젠/서브역)
  const simpleCnt = allCounts.reduce((acc, c, t) => acc + (isSimpleTile(t) ? c : 0), 0);
  if (totalSlots - simpleCnt <= 2 && simpleCnt >= 10) {
    const pts = 2 + (isMenzen ? 4 : 2) + sub.pts + 2;
    routes.push({
      id: 'all_simples',
      nameKo: isMenzen ? '단요+평화+불구인' : '단요+서브역 조합',
      points: Math.max(8, pts),
      shantenEst: Math.max(sh.standard, totalSlots - simpleCnt),
      summary: `8점+ 속도형 · 중장패 ${simpleCnt}장`,
      tone: 'mid',
    });
  }

  // 8. All Honors / Terminals / Outside Hand (전대요 4 + sub)
  const tohCnt = allCounts.reduce((acc, c, t) => acc + (isTerminalOrHonor(t) ? c : 0), 0);
  if (tohCnt >= 10) {
    routes.push({
      id: 'mixed_terminals',
      nameKo: tohCnt >= 12 ? '혼요구' : '전대요 조합',
      points: tohCnt >= 12 ? 32 : 8,
      shantenEst: Math.max(sh.standard, Math.max(0, totalSlots - tohCnt)),
      summary: `${tohCnt >= 12 ? 32 : 8}점 목표 · 요구패 ${tohCnt}장`,
      tone: tohCnt >= 12 ? 'high' : 'mid',
    });
  }

  // 9. Menzen 8-fan fallback when guaranteed sub points already >= 4
  if (routes.length === 0 && (sub.pts >= 4 || isMenzen)) {
    const comboPts = sub.pts + (isMenzen ? 4 : 0) + (honorCnt === 0 ? 3 : 2);
    routes.push({
      id: 'sub_combo',
      nameKo: sub.labels.length > 0 ? `${sub.labels[0]}+서브역` : isMenzen ? '멘젠 불구인+서브역' : '서브역 합산',
      points: Math.max(8, comboPts),
      shantenEst: sh.standard,
      summary: `${Math.max(8, comboPts)}점 목표 · ${sh.standard === 0 ? '텐파이' : `${sh.standard}샹텐`}`,
      tone: 'mid',
    });
  }

  // Sort by lowest shanten first, then highest points
  routes.sort((a, b) => a.shantenEst - b.shantenEst || b.points - a.points);
  const topRoutes = routes.slice(0, 3);

  // Estimate ukeire (remaining useful tiles for standard/min shanten when 13 tiles)
  let ukeireCount = 0;
  if (cleanHand.length % 3 === 1 && sh.min <= 2) {
    for (let t = 0; t < 34; t++) {
      const rem = 4 - handCounts[t] - (visibleCounts?.[t] ?? 0);
      if (rem <= 0) continue;
      const next = computeAllShantenFromHand([...cleanHand, t], melds.length);
      if (next.min < sh.min) ukeireCount += rem;
    }
  }

  // Special form alert when a non-standard hand is <= 2 shanten and competitive
  let specialAlert: string | null = null;
  if (melds.length === 0) {
    if (sh.thirteenOrphans <= 2) specialAlert = `십삼요(88점) ${sh.thirteenOrphans}샹텐`;
    else if (sh.sevenPairs <= 1 && sh.sevenPairs <= sh.standard) specialAlert = `칠대(24점) ${sh.sevenPairs === 0 ? '텐파이' : '1샹텐'}`;
    else if (sh.knittedStraight <= 1 && sh.knittedStraight <= sh.standard) specialAlert = `조합룡(12점) ${sh.knittedStraight === 0 ? '텐파이' : '1샹텐'}`;
    else if (sh.honorsKnitted <= 1 && sh.honorsKnitted <= sh.standard) specialAlert = `전불고/칠성불고 ${sh.honorsKnitted === 0 ? '텐파이' : '1샹텐'}`;
  }

  return {
    routes: topRoutes,
    specialAlert,
    bestShanten: sh.min,
    ukeireCount,
    currentMinGuaranteedPts: sub.pts,
  };
}

/**
 * Evaluate whether calling Chi/Pon/Daiminkan keeps a clean 8-fan path or risks breaking Menzen 8-fan.
 */
export function evaluateFuroSafety(
  hand: readonly number[],
  melds: readonly McrMeld[],
  calledTile: number,
  callType: 'chi' | 'pon' | 'daiminkan',
  roundWind: number,
  seatWind: number,
): FuroSafetyHint {
  const isCurrentlyMenzen = melds.every((m) => m.type === 'ankan');
  const sub = estimateGuaranteedSubPoints(hand, melds, roundWind, seatWind);

  // Calling a Dragon or Round/Seat Wind Pon/Kan immediately secures 2+ pts
  if (callType !== 'chi' && isHonorTile(calledTile)) {
    if (calledTile >= 31 || calledTile - 27 === roundWind || calledTile - 27 === seatWind) {
      return { status: 'safe', label: '역패 확보' };
    }
  }

  const pot = analyzeHandYakuPotential(hand, melds, roundWind, seatWind);
  const top = pot.routes[0];

  // If we already have a strong non-menzen route (flush, toitoi, sanshoku, flower dragon, pure straight, all types)
  if (
    top &&
    top.shantenEst <= 2 &&
    ['full_flush', 'half_flush', 'all_pungs', 'mixed_triple_chow', 'mixed_straight', 'all_types', 'mixed_terminals'].some((k) =>
      top.id.startsWith(k),
    )
  ) {
    return { status: 'safe', label: `${top.nameKo.split(' ')[0]} 유지` };
  }

  if (sub.pts >= 6) {
    return { status: 'safe', label: '8점 경로 안전' };
  }

  if (isCurrentlyMenzen) {
    // Check if tile is a middle simple for Tanyao vs breaking Menzen
    const suit = tileSuitIndex(calledTile);
    const num = tileNumber(calledTile);
    if (suit >= 0 && num >= 2 && num <= 8 && top?.id === 'all_simples') {
      return { status: 'caution', label: '멘젠 상실 · 8점 확인' };
    }
    return { status: 'caution', label: '멘젠 상실 주의' };
  }

  return { status: 'safe', label: '후로 가능' };
}
