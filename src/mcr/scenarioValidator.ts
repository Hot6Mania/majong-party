/**
 * Real-time MCR (144-tile Chinese Official Mahjong) Scenario Legality Validator
 * & One-Click Auto-Fix Helpers — modeled faithfully on paipu-review's `scenarioValidator.ts`.
 *
 * Used across `/studio` (손패 편집 · 국면 편집) and Full-Table Editor so users get
 * instant, exact diagnostics whenever a manually edited or photo-imported scenario
 * does not satisfy MCR rules, plus click-to-jump navigation and one-click auto-fix.
 */

import type { McrMeld, RiverTile } from './mcrGame.ts';
import { TileId, WIND_NAMES_KO, isFlowerTile, tileNameKo } from './tiles.ts';

export type McrValidationSeverity = 'error' | 'warning';

export type McrValidationFocusZone = 'hand' | 'river' | 'meld' | 'flower' | 'round';

export type McrValidationIssueCode =
  | 'tile_overflow'
  | 'flower_duplicate'
  | 'meld_invalid'
  | 'hero_hand_count'
  | 'drawn_tile_missing'
  | 'river_turn_mismatch'
  | 'wall_negative'
  | 'unknown_river_tiles';

export interface McrValidationIssue {
  id: string;
  severity: McrValidationSeverity;
  code: McrValidationIssueCode;
  message: string;
  focusZone: McrValidationFocusZone;
  focusSeat?: number;
  autoFixable?: boolean;
}

export interface McrValidatableScenario {
  roundWind: number;
  roundNumber: number;
  viewerSeat: number;
  turnNumber: number;
  wallRemaining: number;
  hand: number[];
  drawnTile: number | null;
  melds: [McrMeld[], McrMeld[], McrMeld[], McrMeld[]];
  flowers: [number[], number[], number[], number[]];
  rivers: [RiverTile[], RiverTile[], RiverTile[], RiverTile[]];
}

export interface McrTimelineSimResult {
  valid: boolean;
  shortSeat?: number;
  extraSeats?: number[];
  reason?: string;
  expectedRiverLens?: [number, number, number, number];
}

export interface McrScenarioValidationResult {
  ok: boolean;
  issues: McrValidationIssue[];
  usedCounts: number[];
  remainingWall: number;
  totalKongs: number;
  totalFlowers: number;
  expectedHandCount: number;
  timelineValid: boolean;
  shortSeat?: number;
  unknownRiverCount: number;
}

export function expectedMcrHandSize(selfMeldsCount: number): number {
  return Math.max(2, 14 - selfMeldsCount * 3);
}

export function computeMcrTileUsage(st: McrValidatableScenario): number[] {
  const used = new Array<number>(34).fill(0);
  for (const t of st.hand) {
    if (t >= 0 && t < 34) used[t]++;
  }
  for (let s = 0; s < 4; s++) {
    for (const m of st.melds[s]) {
      for (const t of m.tiles) {
        if (t >= 0 && t < 34) used[t]++;
      }
    }
    for (const rv of st.rivers[s]) {
      if (!rv.claimed && rv.tile >= 0 && rv.tile < 34) used[rv.tile]++;
    }
  }
  return used;
}

function validateMcrMeld(m: McrMeld): string | null {
  for (const t of m.tiles) {
    if (!Number.isInteger(t) || t < 0 || t >= 34) {
      return `후로에 허용되지 않는 패(${tileNameKo(t)})가 있습니다.`;
    }
  }
  if (m.type === 'chi') {
    if (m.tiles.length !== 3) return '치는 3장이어야 합니다.';
    const sorted = [...m.tiles].sort((a, b) => a - b);
    const s0 = Math.floor(sorted[0] / 9);
    if (
      sorted[2] >= 27 ||
      Math.floor(sorted[1] / 9) !== s0 ||
      Math.floor(sorted[2] / 9) !== s0 ||
      sorted[1] !== sorted[0] + 1 ||
      sorted[2] !== sorted[1] + 1
    ) {
      return '치는 같은 무늬 연속 3장이어야 합니다.';
    }
    return null;
  }
  if (m.type === 'pon') {
    if (m.tiles.length !== 3) return '퐁은 3장이어야 합니다.';
    if (m.tiles[0] !== m.tiles[1] || m.tiles[1] !== m.tiles[2]) {
      return '퐁은 같은 종류 3장이어야 합니다.';
    }
    return null;
  }
  // daiminkan / shominkan / ankan
  if (m.tiles.length !== 4) return '공(깡)은 4장이어야 합니다.';
  if (!m.tiles.every((t) => t === m.tiles[0])) {
    return '공(깡)은 같은 종류 4장이어야 합니다.';
  }
  return null;
}

/**
 * Verify 4-seat river turn balance in MCR (East seat 0 acts first -> 1 -> 2 -> 3 -> 0 ...).
 * Accounts for open calls (Chi/Pon/Daiminkan) that jump turn order from `fromSeat` to caller.
 */
export function simulateMcrRiverTimeline(
  st: McrValidatableScenario,
  opts: { allowEmptyRivers?: boolean } = {},
): McrTimelineSimResult {
  const lens = [
    st.rivers[0].length,
    st.rivers[1].length,
    st.rivers[2].length,
    st.rivers[3].length,
  ] as [number, number, number, number];
  const totalDiscards = lens[0] + lens[1] + lens[2] + lens[3];

  if (totalDiscards === 0) {
    if (opts.allowEmptyRivers || st.viewerSeat === 0) {
      return { valid: true };
    }
    return {
      valid: false,
      shortSeat: 0,
      reason: `동가의 버림패 1장이 더 필요합니다 (현재 차례가 ${WIND_NAMES_KO[st.viewerSeat]}가에 도달하지 않음).`,
    };
  }

  // Count open-call turn skips (when seat C calls a discard from seat F, seats between F and C are skipped)
  const openCalls: Array<{ from: number; to: number }> = [];
  for (let s = 0; s < 4; s++) {
    for (const m of st.melds[s]) {
      if (m.type === 'ankan' || m.type === 'shominkan') continue;
      if (m.fromSeat >= 0 && m.fromSeat < 4 && m.fromSeat !== s) {
        openCalls.push({ from: m.fromSeat, to: s });
      }
    }
  }

  // Each seat's net turns before viewerSeat's current turn:
  // Without calls: seats < viewerSeat have T discards, seats >= viewerSeat have T - 1 discards.
  // With calls (from -> to): each call removes 1 discard opportunity from seats strictly between `from` and `to`.
  const skippedByCalls = [0, 0, 0, 0];
  for (const c of openCalls) {
    let cur = (c.from + 1) % 4;
    while (cur !== c.to) {
      skippedByCalls[cur]++;
      cur = (cur + 1) % 4;
    }
  }

  // Check if there exists an integer turn count T >= 1 where actual river lengths match
  // (or within open-call tolerance for each seat)
  const maxTurnCandidate = Math.max(1, ...lens.map((l, s) => l + skippedByCalls[s] + (s >= st.viewerSeat ? 1 : 0)));
  for (let T = 1; T <= maxTurnCandidate + 1; T++) {
    const expected = [0, 1, 2, 3].map((s) => {
      const base = s < st.viewerSeat ? T : T - 1;
      return Math.max(0, base - skippedByCalls[s]);
    }) as [number, number, number, number];
    if (
      lens[0] === expected[0] &&
      lens[1] === expected[1] &&
      lens[2] === expected[2] &&
      lens[3] === expected[3]
    ) {
      return { valid: true, expectedRiverLens: expected };
    }
  }

  // Find the smallest T that covers every seat's current discards so we can pinpoint the exact shortSeat
  let minCoveringT = 1;
  for (let s = 0; s < 4; s++) {
    const neededT = lens[s] + skippedByCalls[s] + (s >= st.viewerSeat ? 1 : 0);
    if (neededT > minCoveringT) minCoveringT = neededT;
  }
  const targetLens = [0, 1, 2, 3].map((s) => {
    const base = s < st.viewerSeat ? minCoveringT : minCoveringT - 1;
    return Math.max(0, base - skippedByCalls[s]);
  }) as [number, number, number, number];

  // Pick the earliest seat in East-first turn order that is short of targetLens
  let shortSeat: number | undefined;
  const extraSeats: number[] = [];
  for (let s = 0; s < 4; s++) {
    if (lens[s] < targetLens[s] && shortSeat === undefined) {
      shortSeat = s;
    } else if (lens[s] > targetLens[s]) {
      extraSeats.push(s);
    }
  }

  const shortWind = shortSeat !== undefined ? WIND_NAMES_KO[shortSeat] : WIND_NAMES_KO[0];
  const diff = shortSeat !== undefined ? targetLens[shortSeat] - lens[shortSeat] : 1;
  const reason =
    shortSeat !== undefined
      ? `${shortWind}가의 버림패 ${diff}장이 더 필요합니다 (현재 차례가 ${WIND_NAMES_KO[st.viewerSeat]}가에 도달하지 않음).`
      : `각 자리의 버림패 순차(턴)가 ${WIND_NAMES_KO[st.viewerSeat]}가 차례와 맞지 않습니다.`;

  return {
    valid: false,
    shortSeat,
    extraSeats,
    reason,
    expectedRiverLens: targetLens,
  };
}

/**
 * Full real-time legality validation for an MCR scenario.
 * `strictTimeline` should be `true` in 4-seat table editing mode (국면 편집),
 * and `false` in pure hand-only mode when rivers are completely empty.
 */
export function validateMcrScenario(
  st: McrValidatableScenario,
  opts: { strictTimeline?: boolean } = {},
): McrScenarioValidationResult {
  const issues: McrValidationIssue[] = [];
  let seq = 1;
  const push = (issue: Omit<McrValidationIssue, 'id'>) => {
    issues.push({ id: `mv_${seq++}`, ...issue });
  };

  // 1. 4-copy physical tile count check
  const usedCounts = computeMcrTileUsage(st);
  for (let tid = 0; tid < 34; tid++) {
    if (usedCounts[tid] > 4) {
      push({
        severity: 'error',
        code: 'tile_overflow',
        message: `${tileNameKo(tid)} 패가 총 ${usedCounts[tid]}장 사용되었습니다 (최대 4장).`,
        focusZone: 'hand',
      });
    }
  }

  // 2. Flower uniqueness check (8 distinct flowers F0..F7)
  const seenFlowers = new Map<number, number>();
  let totalFlowers = 0;
  for (let s = 0; s < 4; s++) {
    for (const fl of st.flowers[s]) {
      totalFlowers++;
      if (!isFlowerTile(fl) || seenFlowers.has(fl)) {
        push({
          severity: 'error',
          code: 'flower_duplicate',
          message: `화패 ${tileNameKo(fl)}가 중복 배치되었습니다 (각 화패는 1장만 가능).`,
          focusZone: 'flower',
          focusSeat: s,
          autoFixable: true,
        });
      } else {
        seenFlowers.set(fl, s);
      }
    }
  }

  // 3. Melds legality & count
  let totalKongs = 0;
  for (let s = 0; s < 4; s++) {
    if (st.melds[s].length > 4) {
      push({
        severity: 'error',
        code: 'meld_invalid',
        message: `${WIND_NAMES_KO[s]}가 후로가 ${st.melds[s].length}개입니다 (최대 4개).`,
        focusZone: 'meld',
        focusSeat: s,
      });
    }
    for (const m of st.melds[s]) {
      if (m.type === 'ankan' || m.type === 'daiminkan' || m.type === 'shominkan') {
        totalKongs++;
      }
      const err = validateMcrMeld(m);
      if (err) {
        push({
          severity: 'error',
          code: 'meld_invalid',
          message: `${WIND_NAMES_KO[s]}가: ${err}`,
          focusZone: 'meld',
          focusSeat: s,
        });
      }
    }
  }

  // 4. Hero hand count (must be 14 - 3 * selfMelds.length for discard AI analysis)
  const selfMelds = st.melds[st.viewerSeat] ?? [];
  const expectedHandCount = expectedMcrHandSize(selfMelds.length);
  if (st.hand.length !== expectedHandCount) {
    const diff = expectedHandCount - st.hand.length;
    push({
      severity: 'error',
      code: 'hero_hand_count',
      message:
        diff > 0
          ? `내 손패가 ${st.hand.length}장입니다 (${expectedHandCount}장 필요 · ${diff}장 더 추가하세요).`
          : `내 손패가 ${st.hand.length}장입니다 (${expectedHandCount}장 필요 · ${-diff}장 제거하세요).`,
      focusZone: 'hand',
      focusSeat: st.viewerSeat,
    });
  } else if (st.drawnTile === null && st.hand.length > 0) {
    push({
      severity: 'error',
      code: 'drawn_tile_missing',
      message: '쯔모패 지정이 비어 있습니다. 자동 보정으로 마지막 패를 쯔모패로 지정할 수 있습니다.',
      focusZone: 'hand',
      focusSeat: st.viewerSeat,
      autoFixable: true,
    });
  }

  // 5. River timeline balance (when rivers exist or strictTimeline is active)
  const totalDiscards =
    st.rivers[0].length + st.rivers[1].length + st.rivers[2].length + st.rivers[3].length;
  const sim = simulateMcrRiverTimeline(st, {
    allowEmptyRivers: !opts.strictTimeline || totalDiscards === 0,
  });
  if (!sim.valid) {
    push({
      severity: 'error',
      code: 'river_turn_mismatch',
      message: sim.reason || '각 자리의 버림패 순차(턴)가 국표마작 규칙과 맞지 않습니다.',
      focusZone: 'river',
      focusSeat: sim.shortSeat,
      autoFixable: true,
    });
  }

  // 6. Remaining wall legality (144 - 53 dealt = 91 initial wall)
  let unclaimedDiscards = 0;
  let unknownRiverCount = 0;
  for (let s = 0; s < 4; s++) {
    for (const rv of st.rivers[s]) {
      if (!rv.claimed) unclaimedDiscards++;
      if (rv.unknown) unknownRiverCount++;
    }
  }
  const remainingWall = 91 - unclaimedDiscards - totalFlowers - totalKongs;
  if (remainingWall < 0) {
    push({
      severity: 'error',
      code: 'wall_negative',
      message: `남은 패산이 ${remainingWall}장입니다. 버림패·화패 또는 공 수를 줄여주세요.`,
      focusZone: 'river',
    });
  }

  // 7. Informational warning for photo-imported uncertain opponent river tiles
  if (unknownRiverCount > 0) {
    push({
      severity: 'warning',
      code: 'unknown_river_tiles',
      message: `타가 버림패에 미확인(?) 패가 ${unknownRiverCount}장 있습니다. 그대로 AI 분석을 실행해도 자동 보완됩니다.`,
      focusZone: 'river',
    });
  }

  const ok = issues.every((x) => x.severity !== 'error');
  return {
    ok,
    issues,
    usedCounts,
    remainingWall,
    totalKongs,
    totalFlowers,
    expectedHandCount,
    timelineValid: sim.valid,
    shortSeat: sim.shortSeat,
    unknownRiverCount,
  };
}

function pickSafeMcrFillerTile(st: McrValidatableScenario, used: number[], seat: number): number {
  const heroSet = new Set<number>(st.hand);
  const roundWindTile = TileId.E + st.roundWind;
  const seatWindTile = TileId.E + seat;
  let best = 0;
  let bestScore = Infinity;

  for (let tid = 0; tid < 34; tid++) {
    if ((used[tid] ?? 0) >= 4) continue;
    let pri = 50;
    if (tid >= TileId.E && tid <= TileId.N) {
      pri = tid !== roundWindTile && tid !== seatWindTile ? 2 : 16;
    } else if (tid >= TileId.P && tid <= TileId.C) {
      pri = 12;
    } else {
      const n = (tid % 9) + 1;
      if (n === 1 || n === 9) pri = 24;
      else if (n === 2 || n === 8) pri = 36;
    }
    if (heroSet.has(tid)) pri += 30;
    if (pri < bestScore) {
      bestScore = pri;
      best = tid;
    }
  }
  used[best] = (used[best] ?? 0) + 1;
  return best;
}

/**
 * One-click auto-fix for MCR scenarios:
 *  - Deduplicates flower tiles across seats
 *  - Synchronizes `drawnTile` when hero hand has full `14 - 3k` count
 *  - Pads short seat rivers with safe neutral filler tiles until turn order reaches `viewerSeat`
 *  - Recomputes `wallRemaining` and `turnNumber`
 */
export function autoFixMcrScenario(st: McrValidatableScenario): { changed: boolean; summary: string[] } {
  const summary: string[] = [];
  let changed = false;

  // 1. Deduplicate flowers
  const seenFl = new Set<number>();
  for (let s = 0; s < 4; s++) {
    const before = st.flowers[s].length;
    st.flowers[s] = st.flowers[s].filter((fl) => {
      if (!isFlowerTile(fl) || seenFl.has(fl)) return false;
      seenFl.add(fl);
      return true;
    });
    if (st.flowers[s].length !== before) {
      changed = true;
      summary.push(`${WIND_NAMES_KO[s]}가 중복 화패 정리`);
    }
  }

  // 2. Sync drawnTile if hand is complete
  const expected14 = expectedMcrHandSize(st.melds[st.viewerSeat].length);
  if (st.hand.length === expected14 && st.drawnTile === null) {
    st.drawnTile = st.hand[st.hand.length - 1] ?? null;
    changed = true;
    summary.push('쯔모패 자동 지정');
  }

  // 3. Pad short rivers until timeline simulation succeeds (bounded to 16 pads)
  const used = computeMcrTileUsage(st);
  const paddedBySeat = [0, 0, 0, 0];
  for (let iter = 0; iter < 16; iter++) {
    const sim = simulateMcrRiverTimeline(st, { allowEmptyRivers: false });
    if (sim.valid) break;
    if (sim.shortSeat === undefined) break;
    const s = sim.shortSeat;
    const filler = pickSafeMcrFillerTile(st, used, s);
    st.rivers[s].push({ tile: filler, tsumogiri: false });
    paddedBySeat[s]++;
    changed = true;
  }
  for (let s = 0; s < 4; s++) {
    if (paddedBySeat[s] > 0) {
      summary.push(`${WIND_NAMES_KO[s]}가 버림패 +${paddedBySeat[s]}장 보정`);
    }
  }

  // 4. Recompute wallRemaining & turnNumber
  let discards = 0;
  let flowers = 0;
  let kongs = 0;
  let maxRiv = 0;
  for (let s = 0; s < 4; s++) {
    discards += st.rivers[s].filter((r) => !r.claimed).length;
    flowers += st.flowers[s].length;
    if (st.rivers[s].length > maxRiv) maxRiv = st.rivers[s].length;
    for (const m of st.melds[s]) {
      if (m.type === 'ankan' || m.type === 'daiminkan' || m.type === 'shominkan') kongs++;
    }
  }
  const nextWall = Math.max(0, Math.min(91, 91 - discards - flowers - kongs));
  if (st.wallRemaining !== nextWall) {
    st.wallRemaining = nextWall;
    changed = true;
  }
  st.turnNumber = Math.max(1, maxRiv + (st.rivers[st.viewerSeat].length === maxRiv ? 1 : 0));

  return { changed, summary };
}
