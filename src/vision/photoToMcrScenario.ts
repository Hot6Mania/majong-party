/**
 * Convert Mahjong-YOLO26n detections into an editable MCR `McrPhotoSeed`
 * (compatible with `ScenarioStudioSeed` in both 손패 편집 & 국면 편집).
 *
 * Ported faithfully from paipu-review's `photoToScenario.ts` and adapted natively
 * to MCR 144-tile rules (no red fives, no dora indicator, 4-seat rivers, melds, flowers).
 */

import type { McrMeld, MeldType as McrMeldType, RiverTile } from '../mcr/mcrGame.ts';
import { TileId, sortTileIds } from '../mcr/tiles.ts';
import type {
  LowConfidenceSlot,
  McrPhotoBuildOptions,
  McrPhotoScenarioBuildResult,
  McrPhotoSeed,
  TileDetection,
} from './mahjongYoloTypes.ts';

export const LOW_CONF_THRESHOLD = 0.65;
export const UNKNOWN_RIVER_THRESHOLD = 0.50;

function detBbox(d: TileDetection): { x: number; y: number; w: number; h: number } {
  return { x: d.x, y: d.y, w: d.w, h: d.h };
}

function median(nums: number[], fallback = 0): number {
  if (!nums.length) return fallback;
  const s = [...nums].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

export function expectedMcrConcealedCount(meldsCount: number): number {
  return Math.max(1, 13 - meldsCount * 3);
}

/**
 * Resolve a single detection under 4-copy physical limit, falling back to `altTileId`.
 */
function resolvePhysicalTile(det: TileDetection, used: number[]): number | null {
  const candidates: number[] = [];
  if (det.tileId !== null && det.tileId >= 0 && det.tileId < 34) candidates.push(det.tileId);
  if (det.altTileId != null && det.altTileId >= 0 && det.altTileId < 34) candidates.push(det.altTileId);
  for (const cand of candidates) {
    if ((used[cand] ?? 0) < 4) {
      used[cand] = (used[cand] ?? 0) + 1;
      return cand;
    }
  }
  return null;
}

function rollbackPhysicalTiles(tiles: number[], used: number[]): void {
  for (const t of tiles) {
    if (t >= 0 && t < 34) used[t] = Math.max(0, (used[t] ?? 0) - 1);
  }
}

interface ParsedMeldCandidate {
  type: McrMeldType;
  dets: TileDetection[];
  calledIdx: number; // -1 for ankan
  fromSeat: number;
}

function findSidewaysIndex(
  dets: TileDetection[],
  orientation: 'horizontal' | 'vertical',
  refAspect?: number,
): number {
  const ratios = dets.map((d) =>
    orientation === 'horizontal'
      ? d.w / Math.max(0.001, d.h)
      : d.h / Math.max(0.001, d.w),
  );
  const baseRatio = refAspect && refAspect > 0 ? refAspect : median(ratios, 1);
  let bestIdx = -1;
  let bestRel = 1.28;
  for (let i = 0; i < ratios.length; i++) {
    const rel = ratios[i] / Math.max(0.1, baseRatio);
    if (rel > bestRel) {
      bestRel = rel;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function fromSeatFromSidewaysIdx(callerSeat: number, len: number, sideIdx: number): number {
  const kami = (callerSeat + 3) % 4;
  const shimo = (callerSeat + 1) % 4;
  const toimen = (callerSeat + 2) % 4;
  if (sideIdx < 0 || sideIdx === 0) return kami;
  if (sideIdx === len - 1) return shimo;
  return toimen;
}

export function classifyMeldDetections(
  dets: TileDetection[],
  opts: {
    callerSeat: number;
    orientation: 'horizontal' | 'vertical';
    refAspect?: number;
  },
): ParsedMeldCandidate | null {
  const n = dets.length;
  if (n !== 3 && n !== 4) return null;
  const tids = dets.map((d) => d.tileId);
  if (tids.some((t) => t === null || t < 0 || t >= 34)) return null;
  const ids = tids as number[];

  // 4 identical tiles -> Daiminkan (sideways tile present) or Ankan
  if (n === 4 && ids.every((t) => t === ids[0])) {
    const sideIdx = findSidewaysIndex(dets, opts.orientation, opts.refAspect);
    if (sideIdx >= 0) {
      return {
        type: 'daiminkan',
        dets,
        calledIdx: sideIdx,
        fromSeat: fromSeatFromSidewaysIdx(opts.callerSeat, 4, sideIdx),
      };
    }
    return {
      type: 'ankan',
      dets,
      calledIdx: -1,
      fromSeat: opts.callerSeat,
    };
  }

  // 3 identical tiles -> Pon
  if (n === 3 && ids[0] === ids[1] && ids[1] === ids[2]) {
    const sideIdx = findSidewaysIndex(dets, opts.orientation, opts.refAspect);
    const calledIdx = sideIdx >= 0 ? sideIdx : 0;
    return {
      type: 'pon',
      dets,
      calledIdx,
      fromSeat: fromSeatFromSidewaysIdx(opts.callerSeat, 3, sideIdx),
    };
  }

  // 3 sequential same-suit tiles -> Chi (always from kamicha)
  if (n === 3 && ids.every((t) => t < 27)) {
    const suit = Math.floor(ids[0] / 9);
    if (ids.every((t) => Math.floor(t / 9) === suit)) {
      const sorted = [...ids].sort((a, b) => a - b);
      if (sorted[1] === sorted[0] + 1 && sorted[2] === sorted[1] + 1) {
        const sideIdx = findSidewaysIndex(dets, opts.orientation, opts.refAspect);
        const calledIdx = sideIdx >= 0 ? sideIdx : 0;
        return {
          type: 'chi',
          dets,
          calledIdx,
          fromSeat: (opts.callerSeat + 3) % 4,
        };
      }
    }
  }

  return null;
}

function parseMeldSequence(
  ordered: TileDetection[],
  opts: {
    callerSeat: number;
    orientation: 'horizontal' | 'vertical';
    refAspect?: number;
  },
): ParsedMeldCandidate[] {
  const found: ParsedMeldCandidate[] = [];
  let i = 0;
  while (i + 3 <= ordered.length) {
    if (i + 4 <= ordered.length) {
      const kan = classifyMeldDetections(ordered.slice(i, i + 4), opts);
      if (kan) {
        found.push(kan);
        i += 4;
        continue;
      }
    }
    const tri = classifyMeldDetections(ordered.slice(i, i + 3), opts);
    if (tri) {
      found.push(tri);
      i += 3;
      continue;
    }
    i += 1;
  }
  return found;
}

function commitParsedMeld(cand: ParsedMeldCandidate, used: number[]): McrMeld | null {
  const resolved: number[] = [];
  for (const d of cand.dets) {
    const tid = resolvePhysicalTile(d, used);
    if (tid === null) {
      rollbackPhysicalTiles(resolved, used);
      return null;
    }
    resolved.push(tid);
  }
  for (const d of cand.dets) d.role = 'meld';

  const sorted = sortTileIds(resolved);
  const calledIdx = Math.max(0, Math.min(resolved.length - 1, cand.calledIdx));
  return {
    type: cand.type,
    tiles: sorted,
    firstTile: sorted[0],
    calledTile: cand.type === 'ankan' ? sorted[0] : resolved[calledIdx],
    fromSeat: cand.fromSeat,
  };
}

export function separateHeroHandAndMelds(
  bandDets: TileDetection[],
  extraRightDets: TileDetection[],
  opts: { heroSeat: number },
): {
  concealedBand: TileDetection[];
  heroMeldCandidates: ParsedMeldCandidate[];
  consumedByMeld: Set<TileDetection>;
} {
  const ordered = [...bandDets].sort((a, b) => a.cx - b.cx);
  if (ordered.length < 4) {
    return { concealedBand: ordered, heroMeldCandidates: [], consumedByMeld: new Set() };
  }

  const widths = ordered.map((d) => d.w);
  const heights = ordered.map((d) => d.h);
  const medW = median(widths, 0.055);
  const medH = median(heights, 0.09);
  const rowAspect = median(
    ordered.map((d) => d.w / Math.max(0.001, d.h)),
    0.7,
  );

  const rawSteps: number[] = [];
  for (let i = 1; i < ordered.length; i++) {
    const dx = ordered[i].cx - ordered[i - 1].cx;
    if (dx > medW * 0.45 && dx < medW * 2.2) rawSteps.push(dx);
  }
  const medStep = median(rawSteps, medW * 1.05);
  const splitGap = Math.max(medStep * 1.85, medW * 1.75);

  const groups: TileDetection[][] = [];
  let cur: TileDetection[] = [ordered[0]];
  for (let i = 1; i < ordered.length; i++) {
    const dx = ordered[i].cx - ordered[i - 1].cx;
    if (dx > splitGap) {
      groups.push(cur);
      cur = [ordered[i]];
    } else {
      cur.push(ordered[i]);
    }
  }
  groups.push(cur);

  let mainIdx = 0;
  let bestMainScore = -1;
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    const avgX = g.reduce((s, d) => s + d.cx, 0) / g.length;
    const leftEdgePenalty = avgX < 0.12 && g.length <= 4 ? -20 : 0;
    const sc = g.length * 3 + (avgX >= 0.15 && avgX <= 0.8 ? 4 : 0) + leftEdgePenalty;
    if (sc > bestMainScore) {
      bestMainScore = sc;
      mainIdx = i;
    }
  }

  const mainGroup = [...groups[mainIdx]];
  const mainMaxX = Math.max(...mainGroup.map((d) => d.cx));
  const mainAvgY = mainGroup.reduce((s, d) => s + d.cy, 0) / mainGroup.length;
  const heroMeldCandidates: ParsedMeldCandidate[] = [];
  const consumedByMeld = new Set<TileDetection>();

  const rightPool: TileDetection[] = [];
  for (let i = mainIdx + 1; i < groups.length; i++) {
    const g = groups[i];
    if (
      i === mainIdx + 1 &&
      g.length === 1 &&
      g[0].cx - mainMaxX <= Math.max(medStep * 3.4, medW * 3.2) &&
      mainGroup.length <= 13
    ) {
      mainGroup.push(g[0]);
      continue;
    }
    rightPool.push(...g);
  }

  const existingSet = new Set([...mainGroup, ...rightPool]);
  const rightMinX = rightPool.length
    ? Math.min(...rightPool.map((d) => d.cx)) - medStep * 1.4
    : mainMaxX + medStep * 1.4;
  for (const d of extraRightDets) {
    if (existingSet.has(d)) continue;
    if (
      d.cx >= rightMinX &&
      d.cy >= mainAvgY - medH * 1.1 &&
      d.cy <= mainAvgY + medH * 1.7
    ) {
      rightPool.push(d);
      existingSet.add(d);
    }
  }

  if (rightPool.length >= 3) {
    const rightOrdered = [...rightPool].sort((a, b) => a.cx - b.cx);
    const subGroups: TileDetection[][] = [];
    let sg: TileDetection[] = [rightOrdered[0]];
    for (let i = 1; i < rightOrdered.length; i++) {
      const prev = rightOrdered[i - 1];
      const curr = rightOrdered[i];
      if (curr.cx - prev.cx > splitGap * 1.15 || Math.abs(curr.cy - prev.cy) > medH * 1.2) {
        subGroups.push(sg);
        sg = [curr];
      } else {
        sg.push(curr);
      }
    }
    subGroups.push(sg);

    for (const grp of subGroups) {
      if (heroMeldCandidates.length >= 4) break;
      const melds = parseMeldSequence(grp, {
        callerSeat: opts.heroSeat,
        orientation: 'horizontal',
        refAspect: rowAspect,
      });
      for (const m of melds) {
        if (heroMeldCandidates.length >= 4) break;
        heroMeldCandidates.push(m);
        for (const d of m.dets) consumedByMeld.add(d);
      }
    }
  }

  if (heroMeldCandidates.length === 0 && mainGroup.length >= 6) {
    const sideIdx = findSidewaysIndex(mainGroup, 'horizontal', rowAspect);
    if (sideIdx >= mainGroup.length - 4) {
      for (const sz of [4, 3]) {
        if (mainGroup.length - sz < 1) continue;
        const tail = mainGroup.slice(mainGroup.length - sz);
        const cand = classifyMeldDetections(tail, {
          callerSeat: opts.heroSeat,
          orientation: 'horizontal',
          refAspect: rowAspect,
        });
        if (cand && cand.type !== 'ankan') {
          heroMeldCandidates.push(cand);
          for (const d of cand.dets) consumedByMeld.add(d);
          mainGroup.splice(mainGroup.length - sz, sz);
          break;
        }
      }
    }
  }

  return {
    concealedBand: mainGroup.filter((d) => !consumedByMeld.has(d)),
    heroMeldCandidates,
    consumedByMeld,
  };
}

function extractOpponentPerimeterMelds(
  tableDets: TileDetection[],
  opts: { heroSeat: number },
): {
  bySeat: Map<number, ParsedMeldCandidate[]>;
  consumed: Set<TileDetection>;
} {
  const shimoSeat = (opts.heroSeat + 1) % 4;
  const toimenSeat = (opts.heroSeat + 2) % 4;
  const kamiSeat = (opts.heroSeat + 3) % 4;

  const bySeat = new Map<number, ParsedMeldCandidate[]>();
  const consumed = new Set<TileDetection>();
  if (tableDets.length < 3) return { bySeat, consumed };

  const medW = median(tableDets.map((d) => d.w), 0.04);
  const medH = median(tableDets.map((d) => d.h), 0.04);

  const scanVerticalEdge = (seat: number, edgeDets: TileDetection[], sortAsc: boolean) => {
    if (edgeDets.length < 3) return;
    const sorted = [...edgeDets].sort((a, b) => (sortAsc ? a.cy - b.cy : b.cy - a.cy));
    const runs: TileDetection[][] = [];
    let cur: TileDetection[] = [sorted[0]];
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const curr = sorted[i];
      if (
        Math.abs(curr.cy - prev.cy) > Math.max(medH * 2.1, 0.07) ||
        Math.abs(curr.cx - prev.cx) > Math.max(medW * 2.0, 0.07)
      ) {
        runs.push(cur);
        cur = [curr];
      } else {
        cur.push(curr);
      }
    }
    runs.push(cur);

    const seatMelds: ParsedMeldCandidate[] = [];
    for (const run of runs) {
      if (run.length < 3 || seatMelds.length >= 4) continue;
      const found = parseMeldSequence(run, {
        callerSeat: seat,
        orientation: 'vertical',
      });
      for (const m of found) {
        if (seatMelds.length >= 4) break;
        seatMelds.push(m);
        for (const d of m.dets) consumed.add(d);
      }
    }
    if (seatMelds.length) bySeat.set(seat, seatMelds);
  };

  scanVerticalEdge(kamiSeat, tableDets.filter((d) => d.cx <= 0.14), true);
  scanVerticalEdge(shimoSeat, tableDets.filter((d) => !consumed.has(d) && d.cx >= 0.86), false);

  const topEdge = tableDets
    .filter((d) => !consumed.has(d) && d.cy <= 0.14 && d.cx <= 0.45)
    .sort((a, b) => b.cx - a.cx);
  if (topEdge.length >= 3) {
    const found = parseMeldSequence(topEdge, {
      callerSeat: toimenSeat,
      orientation: 'horizontal',
    });
    if (found.length) {
      const capped = found.slice(0, 4);
      bySeat.set(toimenSeat, capped);
      for (const m of capped) for (const d of m.dets) consumed.add(d);
    }
  }

  return { bySeat, consumed };
}

export function splitHandAndDrawn(
  handDets: TileDetection[],
  expectedHand = 13,
): { handDets: TileDetection[]; drawnDet: TileDetection | null } {
  const ordered = [...handDets].sort((a, b) => a.cx - b.cx);
  if (ordered.length === 0) return { handDets: [], drawnDet: null };
  if (ordered.length === 1) return { handDets: ordered, drawnDet: null };

  const targetFull = expectedHand + 1;
  const gaps: number[] = [];
  for (let i = 1; i < ordered.length; i++) {
    gaps.push(ordered[i].cx - ordered[i - 1].cx);
  }
  const medGap = median(gaps, 0.05);
  const lastGap = gaps[gaps.length - 1];
  const hasVisibleTsumoGap = lastGap > medGap * 1.32;

  if (ordered.length >= targetFull) {
    const trimmed =
      ordered.length > targetFull
        ? [...ordered]
            .sort((a, b) => b.score - a.score)
            .slice(0, targetFull)
            .sort((a, b) => a.cx - b.cx)
        : ordered;
    return {
      handDets: trimmed.slice(0, expectedHand),
      drawnDet: trimmed[expectedHand],
    };
  }

  if (hasVisibleTsumoGap && ordered.length % 3 === 2) {
    return {
      handDets: ordered.slice(0, -1),
      drawnDet: ordered[ordered.length - 1],
    };
  }

  return { handDets: ordered, drawnDet: null };
}

function makeBaseSeed(opts: McrPhotoBuildOptions): McrPhotoSeed {
  const viewerSeat = Math.max(0, Math.min(3, Math.trunc(opts.viewerSeat)));
  const roundWind = Math.max(0, Math.min(3, Math.trunc(opts.roundWind)));
  const roundNumber = Math.max(1, Math.min(4, Math.trunc(opts.roundNumber)));
  const flowerCount = Math.max(0, Math.min(8, Math.trunc(opts.flowerCount ?? 0)));
  const flowers: [number[], number[], number[], number[]] = [[], [], [], []];
  for (let i = 0; i < flowerCount; i++) {
    flowers[viewerSeat].push(TileId.F0 + i);
  }
  const names: [string, string, string, string] = ['동가 AI', '남가 AI', '서가 AI', '북가 AI'];
  names[viewerSeat] = '나';
  return {
    roundWind,
    roundNumber,
    viewerSeat,
    turnNumber: Math.max(1, Math.min(18, Math.trunc(opts.turnCount ?? 1))),
    wallRemaining: Math.max(8, 91 - flowerCount),
    hand: [],
    drawnTile: null,
    melds: [[], [], [], []],
    flowers,
    rivers: [[], [], [], []],
    scores: [0, 0, 0, 0],
    seatNames: names,
    roundEvents: [],
  };
}

function pickNeutralFillerTile(
  used: number[],
  heroSet: Set<number>,
  roundWind: number,
  seat: number,
  stepIdx: number,
): number {
  const roundWindTile = TileId.E + roundWind;
  const seatWindTile = TileId.E + seat;
  let bestTile = 0;
  let bestScore = Infinity;

  for (let tid = 0; tid < 34; tid++) {
    if ((used[tid] ?? 0) >= 4) continue;
    let priority = 55;
    if (tid >= TileId.E && tid <= TileId.N) {
      priority = tid !== roundWindTile && tid !== seatWindTile ? 2 : 16;
    } else if (tid >= TileId.P && tid <= TileId.C) {
      priority = 12;
    } else {
      const n = (tid % 9) + 1;
      if (n === 1 || n === 9) priority = 24;
      else if (n === 2 || n === 8) priority = 36;
    }
    if (heroSet.has(tid)) priority += 32;
    priority += ((seat * 3 + stepIdx * 5 + tid) % 7) * 0.1;
    if (priority < bestScore) {
      bestScore = priority;
      bestTile = tid;
    }
  }
  used[bestTile] = (used[bestTile] ?? 0) + 1;
  return bestTile;
}

/**
 * Populate minimal-impact filler rivers for Flat Hand mode (`손패 편집`) so `viewerSeat`
 * is cleanly on its turn at `turnCount`순 (1..18).
 */
export function buildNeutralFlatMcrRivers(
  seed: McrPhotoSeed,
  used: number[],
  turnCount: number,
): void {
  const safeTurn = Math.max(1, Math.min(18, Math.round(turnCount)));
  seed.turnNumber = safeTurn;
  for (let s = 0; s < 4; s++) {
    seed.rivers[s] = [];
  }

  // East seat (seat 0) starts in MCR; seats before viewerSeat have `safeTurn` discards,
  // viewerSeat and seats after have `safeTurn - 1` discards.
  const targetLen = (seat: number): number =>
    seat < seed.viewerSeat ? safeTurn : Math.max(0, safeTurn - 1);

  const heroSet = new Set<number>(seed.hand);
  for (let turn = 0; turn < safeTurn; turn++) {
    for (let s = 0; s < 4; s++) {
      if (seed.rivers[s].length >= targetLen(s)) continue;
      const tile = pickNeutralFillerTile(used, heroSet, seed.roundWind, s, turn);
      seed.rivers[s].push({
        tile,
        tsumogiri: turn >= 2 && (turn + s) % 2 === 1,
      });
    }
  }
}

function recalcWallRemaining(seed: McrPhotoSeed): void {
  let discards = 0;
  let flowers = 0;
  let kongs = 0;
  for (let s = 0; s < 4; s++) {
    discards += seed.rivers[s].filter((r) => !r.claimed).length;
    flowers += seed.flowers[s].length;
    for (const m of seed.melds[s]) {
      if (m.type === 'ankan' || m.type === 'daiminkan' || m.type === 'shominkan') kongs++;
    }
  }
  seed.wallRemaining = Math.max(0, Math.min(91, 91 - discards - flowers - kongs));
}

/**
 * Build a Flat Hand (`손패 편집`) MCR scenario from hand ROI detections.
 */
export function buildFlatMcrScenarioFromDetections(
  handDetections: TileDetection[],
  opts: McrPhotoBuildOptions,
): McrPhotoScenarioBuildResult {
  const seed = makeBaseSeed(opts);
  const used = new Array<number>(34).fill(0);
  const lowConfSlots: LowConfidenceSlot[] = [];
  const warnings: string[] = [];

  const validHand = handDetections.filter((d) => d.tileId !== null);
  const { concealedBand, heroMeldCandidates } = separateHeroHandAndMelds(validHand, [], {
    heroSeat: seed.viewerSeat,
  });

  for (const cand of heroMeldCandidates) {
    const committed = commitParsedMeld(cand, used);
    if (committed) seed.melds[seed.viewerSeat].push(committed);
  }

  const expectedHand = expectedMcrConcealedCount(seed.melds[seed.viewerSeat].length);
  const { handDets, drawnDet } = splitHandAndDrawn(concealedBand, expectedHand);

  const handWithScore: Array<{ det: TileDetection; tileId: number; score: number }> = [];
  for (const det of handDets) {
    const resolved = resolvePhysicalTile(det, used);
    if (resolved === null) continue;
    det.role = 'hand';
    handWithScore.push({ det, tileId: resolved, score: det.score });
  }
  seed.hand = handWithScore.map((x) => x.tileId);
  for (let idx = 0; idx < handWithScore.length; idx++) {
    const item = handWithScore[idx];
    if (item.score < LOW_CONF_THRESHOLD) {
      lowConfSlots.push({
        area: 'hand',
        seat: seed.viewerSeat,
        index: idx,
        tileId: item.tileId,
        score: item.score,
        altTileId: item.det.altTileId,
        topCandidates: item.det.topCandidates,
        bbox: detBbox(item.det),
      });
    }
  }

  if (drawnDet) {
    const resolved = resolvePhysicalTile(drawnDet, used);
    if (resolved !== null) {
      drawnDet.role = 'drawn';
      seed.drawnTile = resolved;
      seed.hand.push(resolved);
      if (drawnDet.score < LOW_CONF_THRESHOLD) {
        lowConfSlots.push({
          area: 'drawn',
          seat: seed.viewerSeat,
          index: seed.hand.length - 1,
          tileId: resolved,
          score: drawnDet.score,
          altTileId: drawnDet.altTileId,
          topCandidates: drawnDet.topCandidates,
          bbox: detBbox(drawnDet),
        });
      }
    }
  }

  const expectedTotal = expectedHand + 1;
  if (seed.hand.length < expectedTotal) {
    warnings.push(
      `손패가 ${seed.hand.length}/${expectedTotal}장 인식되었습니다. 부족한 패를 사진과 비교해 채워주세요.`,
    );
  }

  buildNeutralFlatMcrRivers(seed, used, opts.turnCount ?? 6);
  recalcWallRemaining(seed);

  return {
    seed,
    detections: [...handDetections],
    lowConfSlots,
    handCount: seed.drawnTile !== null ? seed.hand.length - 1 : seed.hand.length,
    hasDrawn: seed.drawnTile !== null,
    meldCount: seed.melds.reduce((s, ms) => s + ms.length, 0),
    riverTileCount: seed.rivers.reduce((s, rv) => s + rv.length, 0),
    warnings,
  };
}

/**
 * Build a Full 4-Seat Table (`국면 편집`) MCR scenario from full-table + rotated river detections.
 */
export function buildTableMcrScenarioFromDetections(
  detections: TileDetection[],
  opts: McrPhotoBuildOptions,
): McrPhotoScenarioBuildResult {
  const seed = makeBaseSeed(opts);
  const used = new Array<number>(34).fill(0);
  const lowConfSlots: LowConfidenceSlot[] = [];
  const warnings: string[] = [];

  const valid = detections.filter((d) => d.tileId !== null);
  const highConfValid = valid.filter((d) => d.score >= LOW_CONF_THRESHOLD);
  if (valid.length < 4 || highConfValid.length < 2) {
    warnings.push(
      '마작 국면(손패) 사진이 아니거나 패가 너무 작아 인식되지 않았습니다. 손패 영역을 직접 지정하거나 다른 사진을 사용해 주세요.',
    );
    return {
      seed,
      detections,
      lowConfSlots,
      handCount: 0,
      hasDrawn: false,
      meldCount: 0,
      riverTileCount: 0,
      isLikelyNonMahjong: true,
      warnings,
    };
  }

  // 1. Foreground horizontal band (hero hand + optional hero melds)
  const heights = valid.map((d) => d.h).sort((a, b) => a - b);
  const p70H = heights[Math.floor(heights.length * 0.7)] || 0.08;
  let rawBand: TileDetection[] = [];
  let bestScore = -1;

  for (const anchor of valid) {
    const tol = Math.max(anchor.h * 0.54, p70H * 0.52, 0.032);
    const band = valid.filter((d) => Math.abs(d.cy - anchor.cy) <= tol);
    if (band.length < 3) continue;
    const xs = band.map((d) => d.cx);
    const spanX = Math.max(...xs) - Math.min(...xs);
    const avgY = band.reduce((s, d) => s + d.cy, 0) / band.length;
    const avgH = band.reduce((s, d) => s + d.h, 0) / band.length;
    const score =
      Math.min(15, band.length) * 2.2 +
      spanX * 10.0 +
      avgH * 36.0 +
      (avgY >= 0.45 ? avgY * 6.5 : avgY * 1.5);
    if (score > bestScore) {
      bestScore = score;
      rawBand = band;
    }
  }

  const rawBandSet = new Set(rawBand);
  const nonBandDets = valid.filter((d) => !rawBandSet.has(d));
  const { concealedBand, heroMeldCandidates, consumedByMeld } = separateHeroHandAndMelds(
    rawBand,
    nonBandDets,
    { heroSeat: seed.viewerSeat },
  );

  for (const cand of heroMeldCandidates) {
    const committed = commitParsedMeld(cand, used);
    if (committed) seed.melds[seed.viewerSeat].push(committed);
  }

  const expectedHand = expectedMcrConcealedCount(seed.melds[seed.viewerSeat].length);
  const { handDets, drawnDet } = splitHandAndDrawn(concealedBand, expectedHand);
  const handUsedSet = new Set<TileDetection>([
    ...handDets,
    ...(drawnDet ? [drawnDet] : []),
    ...consumedByMeld,
  ]);

  const handWithScore: Array<{ det: TileDetection; tileId: number; score: number }> = [];
  for (const det of handDets) {
    const resolved = resolvePhysicalTile(det, used);
    if (resolved === null) continue;
    det.role = 'hand';
    handWithScore.push({ det, tileId: resolved, score: det.score });
  }
  seed.hand = handWithScore.map((x) => x.tileId);
  for (let idx = 0; idx < handWithScore.length; idx++) {
    const item = handWithScore[idx];
    if (item.score < LOW_CONF_THRESHOLD) {
      lowConfSlots.push({
        area: 'hand',
        seat: seed.viewerSeat,
        index: idx,
        tileId: item.tileId,
        score: item.score,
        altTileId: item.det.altTileId,
        topCandidates: item.det.topCandidates,
        bbox: detBbox(item.det),
      });
    }
  }

  if (drawnDet) {
    const resolved = resolvePhysicalTile(drawnDet, used);
    if (resolved !== null) {
      drawnDet.role = 'drawn';
      seed.drawnTile = resolved;
      seed.hand.push(resolved);
      if (drawnDet.score < LOW_CONF_THRESHOLD) {
        lowConfSlots.push({
          area: 'drawn',
          seat: seed.viewerSeat,
          index: seed.hand.length - 1,
          tileId: resolved,
          score: drawnDet.score,
          altTileId: drawnDet.altTileId,
          topCandidates: drawnDet.topCandidates,
          bbox: detBbox(drawnDet),
        });
      }
    }
  }

  // 2. Remaining detections: opponent perimeter melds -> 4-seat central rivers
  const remainingAll = detections.filter(
    (d) => !handUsedSet.has(d) && (d.tileId !== null ? d.score >= 0.30 : d.score >= 0.34),
  );
  const remainingValid = remainingAll.filter((d) => d.tileId !== null && d.score >= 0.34);
  const oppMeldRes = extractOpponentPerimeterMelds(remainingValid, {
    heroSeat: seed.viewerSeat,
  });
  for (const [seatIdx, cands] of oppMeldRes.bySeat.entries()) {
    for (const cand of cands) {
      const committed = commitParsedMeld(cand, used);
      if (committed) seed.melds[seatIdx].push(committed);
    }
  }

  const handMinY = concealedBand.length ? Math.min(...concealedBand.map((d) => d.y)) : 0.65;
  const riverDets = remainingAll.filter(
    (d) => !oppMeldRes.consumed.has(d) && d.cy < handMinY - 0.015 && d.score >= 0.32,
  );

  if (riverDets.length > 0) {
    const minX = Math.min(...riverDets.map((d) => d.cx));
    const maxX = Math.max(...riverDets.map((d) => d.cx));
    const minY = Math.min(...riverDets.map((d) => d.cy));
    const maxY = Math.max(...riverDets.map((d) => d.cy));
    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    const spanX = Math.max(0.16, maxX - minX);
    const spanY = Math.max(0.11, maxY - minY);

    // Bucket by relative seat (0=hero bottom, 1=shimo right, 2=toimen top, 3=kami left)
    const buckets: Record<number, TileDetection[]> = { 0: [], 1: [], 2: [], 3: [] };
    for (const det of riverDets) {
      const nx = (det.cx - centerX) / (spanX * 0.5);
      const ny = (det.cy - centerY) / (spanY * 0.5);
      const rot = det.detectedRotDeg;
      const margin = Math.abs(Math.abs(ny) - Math.abs(nx));
      let relSeat: number;
      if (margin < 0.22 && rot !== undefined) {
        if (rot === 0 && ny > -0.15) relSeat = 0;
        else if (rot === 90 && nx > -0.15) relSeat = 1;
        else if (rot === 180 && ny < 0.15) relSeat = 2;
        else if (rot === 270 && nx < 0.15) relSeat = 3;
        else if (Math.abs(ny) >= Math.abs(nx)) relSeat = ny >= 0 ? 0 : 2;
        else relSeat = nx >= 0 ? 1 : 3;
      } else if (Math.abs(ny) >= Math.abs(nx)) {
        relSeat = ny >= 0 ? 0 : 2;
      } else {
        relSeat = nx >= 0 ? 1 : 3;
      }
      buckets[relSeat].push(det);
    }

    const sortRiver = (relSeat: number, list: TileDetection[]): TileDetection[] => {
      if (relSeat === 0) {
        return [...list].sort((a, b) => (Math.abs(a.cy - b.cy) > 0.035 ? a.cy - b.cy : a.cx - b.cx));
      }
      if (relSeat === 1) {
        return [...list].sort((a, b) => (Math.abs(a.cx - b.cx) > 0.04 ? a.cx - b.cx : b.cy - a.cy));
      }
      if (relSeat === 2) {
        return [...list].sort((a, b) => (Math.abs(a.cy - b.cy) > 0.035 ? b.cy - a.cy : b.cx - a.cx));
      }
      return [...list].sort((a, b) => (Math.abs(a.cx - b.cx) > 0.04 ? b.cx - a.cx : a.cy - b.cy));
    };

    const roleForRel = (rel: number): TileDetection['role'] =>
      rel === 0 ? 'river_hero' : rel === 1 ? 'river_shimo' : rel === 2 ? 'river_toimen' : 'river_kami';

    const heroSet = new Set<number>(seed.hand);
    for (let rel = 0; rel < 4; rel++) {
      const absSeat = (seed.viewerSeat + rel) % 4;
      const sorted = sortRiver(rel, buckets[rel] ?? []);
      for (const det of sorted) {
        const idx = seed.rivers[absSeat].length;
        const isOppUncertain =
          rel !== 0 && (det.tileId === null || det.isUnknown || det.score < UNKNOWN_RIVER_THRESHOLD);
        if (isOppUncertain) {
          det.role = roleForRel(rel);
          const fallbackTid =
            resolvePhysicalTile(det, used) ??
            pickNeutralFillerTile(used, heroSet, seed.roundWind, absSeat, idx);
          seed.rivers[absSeat].push({
            tile: fallbackTid,
            tsumogiri: false,
            unknown: true,
          } as RiverTile & { unknown?: boolean });
          lowConfSlots.push({
            area: 'river',
            seat: absSeat,
            index: idx,
            tileId: fallbackTid,
            score: det.score,
            altTileId: det.tileId ?? det.altTileId,
            topCandidates: det.topCandidates,
            bbox: detBbox(det),
            isUnknown: true,
          });
          continue;
        }

        const resolved = resolvePhysicalTile(det, used);
        if (resolved === null) continue;
        det.role = roleForRel(rel);
        seed.rivers[absSeat].push({
          tile: resolved,
          tsumogiri: false,
        });
        if (det.score < LOW_CONF_THRESHOLD) {
          lowConfSlots.push({
            area: 'river',
            seat: absSeat,
            index: idx,
            tileId: resolved,
            score: det.score,
            altTileId: det.altTileId,
            topCandidates: det.topCandidates,
            bbox: detBbox(det),
          });
        }
      }
    }
  }

  const maxRiv = Math.max(
    seed.rivers[0].length,
    seed.rivers[1].length,
    seed.rivers[2].length,
    seed.rivers[3].length,
  );
  seed.turnNumber = Math.max(1, maxRiv + (seed.rivers[seed.viewerSeat].length === maxRiv ? 1 : 0));
  recalcWallRemaining(seed);

  const expectedTotal = expectedHand + 1;
  if (seed.hand.length < expectedTotal) {
    warnings.push(
      `손패가 ${seed.hand.length}/${expectedTotal}장 인식되었습니다. 사진과 비교해 부족한 패를 보정해 주세요.`,
    );
  }

  return {
    seed,
    detections,
    lowConfSlots,
    handCount: seed.drawnTile !== null ? seed.hand.length - 1 : seed.hand.length,
    hasDrawn: seed.drawnTile !== null,
    meldCount: seed.melds.reduce((s, ms) => s + ms.length, 0),
    riverTileCount: seed.rivers.reduce((s, rv) => s + rv.length, 0),
    warnings,
  };
}
