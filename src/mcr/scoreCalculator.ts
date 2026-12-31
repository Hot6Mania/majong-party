/**
 * Full 81-Fan MCR (Chinese Official Mahjong) Score Calculator.
 * Faithfully ported from MCR-Masters-Game/app/services/score_calculator/*
 * with exact exclusion rules, TileHog/PungOfTerminalsOrHonors exceptions,
 * ChickenHand (무번화 8pt), and 8-fan minimum validation (excluding flower points).
 */

import {
  BlockType,
  type ScoreBlock,
  type ScoreHand,
  blockHasFive,
  blockHasOutside,
  blockIsPung,
  blockSuitGroup,
  canDivideHonorsAndKnittedShape,
  canDivideThirteenOrphansShape,
  cloneScoreHand,
  divideGeneralShape,
  divideGeneralShapeKnittedSub,
  divideSevenPairsShape,
} from './handDivider.ts';
import {
  TileId,
  isDragonTile,
  isHonorTile,
  isNumberTile,
  isOutsideTile,
  isTerminalTile,
  isWindTile,
  tileNumber,
  tileSuitGroup,
} from './tiles.ts';
import {
  EXCLUDED_YAKUS,
  YAKU_POINT,
  YAKUS_INCLUDING_PUNG_OF_TOH,
  Yaku,
} from './yakuCatalog.ts';

export interface WinningConditions {
  /** Winning tile id (0..33) */
  winningTile: number;
  /** true = discard (Ron), false = self-drawn (Tsumo) */
  isDiscarded: boolean;
  isLastTileInGame: boolean;
  isLastTileOfItsKind: boolean;
  isReplacementTile: boolean;
  isRobbingTheKong: boolean;
  /** Number of waiting tiles (auto-computed if omitted) */
  countTenpaiTiles?: number;
  /** Seat wind as TileId: E=27, S=28, W=29, N=30 */
  seatWind: number;
  /** Prevalent (round) wind as TileId: E=27, S=28, W=29, N=30 */
  roundWind: number;
}

export interface YakuScoreEntry {
  yaku: Yaku;
  score: number;
  count: number;
}

export interface ScoreResult {
  /** Pure yaku fan score (excluding flower points). Must be >= 8 to legally win in MCR. */
  totalScore: number;
  yakus: YakuScoreEntry[];
  /** Whether the hand is a valid winning hand shape */
  isComplete: boolean;
}

const GREEN_TILES = new Set<number>([
  TileId.S2, TileId.S3, TileId.S4, TileId.S6, TileId.S8, TileId.F,
]);

const REVERSIBLE_TILES = new Set<number>([
  TileId.P1, TileId.P2, TileId.P3, TileId.P4, TileId.P5, TileId.P8, TileId.P9,
  TileId.S2, TileId.S4, TileId.S5, TileId.S6, TileId.S8, TileId.S9, TileId.P,
]);

function combinations(n: number, k: number): number[][] {
  const res: number[][] = [];
  const cur: number[] = [];
  function bt(start: number): void {
    if (cur.length === k) {
      res.push([...cur]);
      return;
    }
    for (let i = start; i < n; i++) {
      cur.push(i);
      bt(i + 1);
      cur.pop();
    }
  }
  bt(0);
  return res;
}

function hasConstantGap(sortedNums: number[], gap: number): boolean {
  for (let i = 1; i < sortedNums.length; i++) {
    if (Math.abs(sortedNums[i] - sortedNums[i - 1]) !== gap) return false;
  }
  return true;
}

function checkBlocksYaku(blocks: ScoreBlock[]): Yaku[] {
  const len = blocks.length;
  const suitGroups = new Set(blocks.map((b) => blockSuitGroup(b)));
  const tileTypeCount = suitGroups.size;
  const firstNums = blocks.map((b) => tileNumber(b.tile)).sort((a, b) => a - b);

  const allSeqNum = blocks.every((b) => isNumberTile(b.tile) && b.type === BlockType.SEQUENCE);
  const allPungNum = blocks.every((b) => isNumberTile(b.tile) && blockIsPung(b));
  const isMixedSameNum =
    tileTypeCount === len &&
    blocks.every((b) => tileNumber(b.tile) === tileNumber(blocks[0].tile));
  const isPureChow =
    allSeqNum && tileTypeCount === 1 && blocks.every((b) => b.tile === blocks[0].tile);
  const isPureShiftedPungs = allPungNum && tileTypeCount === 1 && hasConstantGap(firstNums, 1);
  const isPureShiftedChows =
    allSeqNum && tileTypeCount === 1 && (hasConstantGap(firstNums, 1) || hasConstantGap(firstNums, 2));

  if (len === 2) {
    if (blocks.every((b) => isDragonTile(b.tile) && blockIsPung(b))) return [Yaku.TwoDragonsPungs];
    if (allPungNum && isMixedSameNum) return [Yaku.DoublePung];
    if (isPureChow) return [Yaku.PureDoubleChow];
    if (allSeqNum && isMixedSameNum) return [Yaku.MixedDoubleChow];
    if (allSeqNum && tileTypeCount === 1 && hasConstantGap(firstNums, 3)) return [Yaku.ShortStraight];
    if (allSeqNum && tileTypeCount === 1 && hasConstantGap(firstNums, 6)) return [Yaku.TwoTerminalChows];
    return [];
  }

  if (len === 3) {
    if (blocks.every((b) => isDragonTile(b.tile) && blockIsPung(b))) return [Yaku.BigThreeDragons];
    if (isPureChow) return [Yaku.PureTripleChow];
    if (isPureShiftedPungs) return [Yaku.PureShiftedPungs];
    if (isPureShiftedChows) return [Yaku.PureShiftedChows];
    if (allSeqNum && tileTypeCount === 1 && hasConstantGap(firstNums, 3)) return [Yaku.PureStraight];
    if (allPungNum && tileTypeCount === 3 && blocks.every((b) => tileNumber(b.tile) === tileNumber(blocks[0].tile))) {
      return [Yaku.TriplePung];
    }
    if (blocks.every((b) => isWindTile(b.tile) && blockIsPung(b))) return [Yaku.BigThreeWinds];
    if (
      blocks.every((b) => isNumberTile(b.tile) && b.type === BlockType.KNITTED) &&
      tileTypeCount === 3 &&
      hasConstantGap(firstNums, 1)
    ) {
      return [Yaku.KnittedStraight];
    }
    if (allSeqNum && isMixedSameNum) return [Yaku.MixedTripleChow];
    if (allSeqNum && tileTypeCount === 3 && hasConstantGap(firstNums, 3)) return [Yaku.MixedStraight];
    if (allPungNum && tileTypeCount === 3 && hasConstantGap(firstNums, 1)) return [Yaku.MixedShiftedPungs];
    if (allSeqNum && tileTypeCount === 3 && hasConstantGap(firstNums, 1)) return [Yaku.MixedShiftedChows];
    return [];
  }

  if (len === 4) {
    if (blocks.every((b) => isWindTile(b.tile) && blockIsPung(b))) return [Yaku.BigFourWinds];
    if (isPureChow) return [Yaku.QuadrupleChow];
    if (isPureShiftedChows) return [Yaku.FourPureShiftedChows];
    if (isPureShiftedPungs) return [Yaku.FourPureShiftedPungs];
    return [];
  }

  if (len === 5) {
    const out: Yaku[] = [];
    if (blocks.every((b) => blockHasFive(b))) out.push(Yaku.AllFives);
    if (blocks.every((b) => blockHasOutside(b))) out.push(Yaku.OutsideHand);
    if (
      blocks.filter((b) => isWindTile(b.tile) && b.type === BlockType.PAIR).length === 1 &&
      blocks.filter((b) => isWindTile(b.tile) && blockIsPung(b)).length === 3
    ) {
      out.push(Yaku.LittleFourWinds);
    }
    if (
      blocks.filter((b) => isDragonTile(b.tile) && b.type === BlockType.PAIR).length === 1 &&
      blocks.filter((b) => isDragonTile(b.tile) && blockIsPung(b)).length === 2
    ) {
      out.push(Yaku.LittleThreeDragons);
    }
    if (tileTypeCount === 5) out.push(Yaku.AllTypes);
    return out;
  }

  return [];
}

function getBlockRelationYakus(meldBlocks: ScoreBlock[]): Yaku[] {
  if (meldBlocks.length !== 4) return [];
  const used: Array<Set<Yaku>> = Array.from({ length: 4 }, () => new Set<Yaku>());
  const result: Yaku[] = [];

  for (const len of [4, 3]) {
    for (const comb of combinations(4, len)) {
      if (comb.every((i) => used[i].size > 0)) continue;
      const yakus = checkBlocksYaku(comb.map((i) => meldBlocks[i]));
      if (yakus.length > 0 && !comb.some((i) => used[i].has(yakus[0]))) {
        result.push(...yakus);
        for (const i of comb) used[i].add(yakus[0]);
        break;
      }
    }
  }

  const stack = combinations(4, 2);
  while (stack.length > 0) {
    const comb = stack.pop()!;
    if (comb.every((i) => used[i].size > 0)) continue;
    const yakus = checkBlocksYaku(comb.map((i) => meldBlocks[i]));
    if (yakus.length > 0 && !comb.some((i) => used[i].has(yakus[0]))) {
      result.push(...yakus);
      for (const i of comb) used[i].add(yakus[0]);
      for (const nc of combinations(4, 2)) {
        if (
          (nc[0] !== comb[0] || nc[1] !== comb[1]) &&
          (nc.includes(comb[0]) || nc.includes(comb[1]))
        ) {
          stack.push(nc);
        }
      }
    }
  }

  return result;
}

function checkHandYakus(blocks: ScoreBlock[], wc: WinningConditions): Yaku[] {
  const yakus: Yaku[] = [];
  const tileMap = new Map<number, number>();
  const concealedMap = new Map<number, number>();

  for (const b of blocks) {
    const add = (t: number, n: number) => {
      tileMap.set(t, (tileMap.get(t) ?? 0) + n);
      if (!b.isOpened) concealedMap.set(t, (concealedMap.get(t) ?? 0) + n);
    };
    if (b.type === BlockType.PAIR) add(b.tile, 2);
    else if (b.type === BlockType.TRIPLET) add(b.tile, 3);
    else if (b.type === BlockType.QUAD) add(b.tile, 4);
    else if (b.type === BlockType.SEQUENCE) {
      add(b.tile, 1); add(b.tile + 1, 1); add(b.tile + 2, 1);
    } else if (b.type === BlockType.KNITTED) {
      add(b.tile, 1); add(b.tile + 3, 1); add(b.tile + 6, 1);
    }
  }

  const allTiles = Array.from(tileMap.keys());
  const validateTiles = (fn: (t: number) => boolean) => allTiles.every(fn);
  const numSuitTypes = new Set(blocks.filter((b) => isNumberTile(b.tile)).map((b) => blockSuitGroup(b))).size;
  const firstNums = blocks.map((b) => tileNumber(b.tile)).sort((a, b) => a - b);

  // 1. NUM_COMPARE
  if (validateTiles((t) => isNumberTile(t) && tileNumber(t) >= 7)) yakus.push(Yaku.UpperTiles);
  else if (validateTiles((t) => isNumberTile(t) && tileNumber(t) >= 4 && tileNumber(t) <= 6)) yakus.push(Yaku.MiddleTiles);
  else if (validateTiles((t) => isNumberTile(t) && tileNumber(t) <= 3)) yakus.push(Yaku.LowerTiles);
  else if (validateTiles((t) => isNumberTile(t) && tileNumber(t) >= 6)) yakus.push(Yaku.UpperFour);
  else if (validateTiles((t) => isNumberTile(t) && tileNumber(t) <= 4)) yakus.push(Yaku.LowerFour);

  // 2. NUM_CONDITION
  if (validateTiles(isHonorTile)) yakus.push(Yaku.AllHonors);
  else if (validateTiles(isTerminalTile)) yakus.push(Yaku.AllTerminals);
  else if (validateTiles((t) => isTerminalTile(t) || isHonorTile(t))) yakus.push(Yaku.AllTerminalsAndHonors);
  else if (validateTiles((t) => isNumberTile(t) && tileNumber(t) >= 2 && tileNumber(t) <= 8)) yakus.push(Yaku.AllSimples);
  else if (validateTiles((t) => !isHonorTile(t))) yakus.push(Yaku.NoHonorTiles);

  // 3. NUM_FLUSH
  if (blocks.every((b) => isNumberTile(b.tile)) && numSuitTypes === 1) yakus.push(Yaku.FullFlush);
  else if (numSuitTypes === 1) yakus.push(Yaku.HalfFlush);
  else if (numSuitTypes === 2) yakus.push(Yaku.OneVoidedSuit);

  // 4. KONG_COUNT
  const quadCount = blocks.filter((b) => b.type === BlockType.QUAD).length;
  const concealedQuadCount = blocks.filter((b) => b.type === BlockType.QUAD && !b.isOpened).length;
  const openedQuadCount = blocks.filter((b) => b.type === BlockType.QUAD && b.isOpened).length;
  if (quadCount === 4) yakus.push(Yaku.FourKongs);
  else if (quadCount === 3) yakus.push(Yaku.ThreeKongs);
  else if (concealedQuadCount === 2) yakus.push(Yaku.TwoConcealedKongs);
  else if (quadCount === 2) yakus.push(Yaku.TwoMeldedKongs);
  else if (openedQuadCount === 1) yakus.push(Yaku.MeldedKong);

  // 5. CONCEALED_KONG
  if (concealedQuadCount === 1) yakus.push(Yaku.ConcealedKong);

  // 6. CONCEALED_PUNG_COUNT
  const concealedPungsCount = blocks.filter(
    (b) =>
      blockIsPung(b) &&
      !b.isOpened &&
      (!wc.isDiscarded || b.tile !== wc.winningTile || (concealedMap.get(b.tile) ?? 0) - 3 > 0),
  ).length;
  if (concealedPungsCount === 4) yakus.push(Yaku.FourConcealedPungs);
  else if (concealedPungsCount === 3) yakus.push(Yaku.ThreeConcealedPungs);
  else if (concealedPungsCount === 2) yakus.push(Yaku.TwoConcealedPungs);

  // 7. HAND_SHAPE
  const isNineGates = (): boolean => {
    if (!validateTiles(isNumberTile) || numSuitTypes !== 1) return false;
    if ((wc.countTenpaiTiles ?? 0) !== 9) return false;
    if (!blocks.every((b) => !b.isOpened)) return false;
    const base = Math.floor(allTiles[0] / 9) * 9;
    for (let n = 0; n < 9; n++) {
      const need = n === 0 || n === 8 ? 3 : 1;
      if ((tileMap.get(base + n) ?? 0) < need) return false;
    }
    return true;
  };

  const tilesBySuitNums = (): number[][] => {
    const groups = new Map<string, number[]>();
    for (const [t, cnt] of tileMap.entries()) {
      const sg = tileSuitGroup(t);
      const arr = groups.get(sg) ?? [];
      for (let i = 0; i < cnt; i++) arr.push(tileNumber(t));
      groups.set(sg, arr);
    }
    return Array.from(groups.values()).map((a) => a.sort((x, y) => x - y));
  };

  const arrEq = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);

  if (
    validateTiles(isNumberTile) &&
    numSuitTypes === 1 &&
    blocks.filter((b) => b.type === BlockType.PAIR).length === 7 &&
    hasConstantGap(firstNums, 1)
  ) {
    yakus.push(Yaku.SevenShiftedPairs);
  } else if (isNineGates()) {
    yakus.push(Yaku.NineGates);
  } else if (
    blocks.length === 5 &&
    numSuitTypes === 1 &&
    validateTiles((t) => {
      if (!isNumberTile(t)) return false;
      const n = tileNumber(t);
      const c = tileMap.get(t) ?? 0;
      return [1, 2, 3, 5, 7, 8, 9].includes(n) ? c === 2 : c === 0;
    })
  ) {
    yakus.push(Yaku.PureTerminalChows);
  } else if (blocks.length === 5 && validateTiles((t) => isNumberTile(t) && tileNumber(t) % 2 === 0)) {
    yakus.push(Yaku.AllEvenPungs);
  } else if (blocks.length === 7) {
    yakus.push(Yaku.SevenPairs);
  } else if (
    blocks.length === 5 &&
    validateTiles(isNumberTile) &&
    (() => {
      const bySuit = tilesBySuitNums();
      const termCount = bySuit.filter((a) => arrEq(a, [1, 2, 3, 7, 8, 9])).length;
      const fiveCount = bySuit.filter((a) => arrEq(a, [5, 5])).length;
      return termCount === 2 && fiveCount === 1;
    })()
  ) {
    yakus.push(Yaku.ThreeSuitedTerminalChows);
  } else if (blocks.filter((b) => blockIsPung(b)).length === 4) {
    yakus.push(Yaku.AllPungs);
  } else if (
    validateTiles(isNumberTile) &&
    blocks.filter((b) => b.type === BlockType.SEQUENCE || b.type === BlockType.KNITTED).length === 4
  ) {
    yakus.push(Yaku.AllChows);
  }

  // 8. ALL_GREEN
  if (validateTiles((t) => GREEN_TILES.has(t))) yakus.push(Yaku.AllGreen);

  // 9. REVERSIBLE_TILES
  if (validateTiles((t) => REVERSIBLE_TILES.has(t))) yakus.push(Yaku.ReversibleTiles);

  // 10. WAIT (only if single tenpai tile)
  const isWaitInKnitted = blocks.some(
    (b) =>
      b.type === BlockType.KNITTED &&
      (wc.winningTile === b.tile || wc.winningTile === b.tile + 3 || wc.winningTile === b.tile + 6),
  );
  if ((wc.countTenpaiTiles ?? 0) === 1) {
    const wt = wc.winningTile;
    const wtNum = tileNumber(wt);
    const wtGroup = tileSuitGroup(wt);
    if (
      blocks.some(
        (b) =>
          b.type === BlockType.SEQUENCE &&
          !b.isOpened &&
          blockSuitGroup(b) === wtGroup &&
          ((tileNumber(b.tile) === 1 && wtNum === 3) || (tileNumber(b.tile) === 7 && wtNum === 7)),
      )
    ) {
      yakus.push(Yaku.EdgeWait);
    } else if (
      blocks.some(
        (b) =>
          b.type === BlockType.SEQUENCE &&
          !b.isOpened &&
          blockSuitGroup(b) === wtGroup &&
          tileNumber(b.tile) + 1 === wtNum,
      )
    ) {
      yakus.push(Yaku.ClosedWait);
    } else if (!isWaitInKnitted && blocks.some((b) => b.type === BlockType.PAIR && b.tile === wt)) {
      yakus.push(Yaku.SingleWait);
    }
  }

  // 11. DRAGON_PUNG
  if (blocks.filter((b) => isDragonTile(b.tile) && blockIsPung(b)).length === 1) {
    yakus.push(Yaku.DragonPung);
  }

  // 12. PREVALENT_WIND
  if (blocks.filter((b) => blockIsPung(b) && b.tile === wc.roundWind).length === 1) {
    yakus.push(Yaku.PrevalentWind);
  }

  // 13. SEAT_WIND
  if (blocks.filter((b) => blockIsPung(b) && b.tile === wc.seatWind).length === 1) {
    yakus.push(Yaku.SeatWind);
  }

  return yakus;
}

function checkWinningConditionYakus(blocks: ScoreBlock[], wc: WinningConditions): Yaku[] {
  const yakus: Yaku[] = [];
  const isConcealed = blocks.every((b) => !b.isOpened);

  // Last tile in game
  if (!wc.isDiscarded && wc.isLastTileInGame) yakus.push(Yaku.LastTileDraw);
  else if (wc.isDiscarded && wc.isLastTileInGame) yakus.push(Yaku.LastTileClaim);

  // Concealed state
  if (!wc.isDiscarded && !wc.isRobbingTheKong && isConcealed) {
    yakus.push(Yaku.FullyConcealedHand);
  } else if (wc.isDiscarded && isConcealed) {
    yakus.push(Yaku.ConcealedHand);
  } else if (!wc.isDiscarded && !wc.isRobbingTheKong && !wc.isReplacementTile && !isConcealed) {
    yakus.push(Yaku.SelfDrawn);
  } else if (
    wc.isDiscarded &&
    blocks.length === 5 &&
    blocks.every((b) => b.type === BlockType.PAIR || b.isOpened)
  ) {
    yakus.push(Yaku.MeldedHand);
  }

  // Fourth tile / Robbing kong
  if (wc.isRobbingTheKong) yakus.push(Yaku.RobbingTheKong);
  else if (wc.isLastTileOfItsKind) yakus.push(Yaku.LastTile);

  // Replacement tile
  if (wc.isReplacementTile) yakus.push(Yaku.OutWithReplacementTile);

  return yakus;
}

function processExclusions(yakuList: Yaku[]): Map<Yaku, number> {
  const counter = new Map<Yaku, number>();
  for (const y of yakuList) counter.set(y, (counter.get(y) ?? 0) + 1);

  const sorted = Array.from(counter.keys()).sort((a, b) => YAKU_POINT[b] - YAKU_POINT[a]);
  for (const y of sorted) {
    if (!counter.has(y)) continue;
    const excl = EXCLUDED_YAKUS[y];
    if (excl) {
      for (const e of excl) counter.delete(e);
    }
  }
  return counter;
}

/** Returns all normal tile IDs (0..33) that complete the given 13-tile hand. */
export function getTenpaiTiles(tenpaiHand: ScoreHand): number[] {
  let total = 0;
  for (let i = 0; i < 34; i++) {
    if (tenpaiHand.tiles[i] < 0 || tenpaiHand.tiles[i] > 4) return [];
    total += tenpaiHand.tiles[i];
  }
  if (tenpaiHand.tiles[34] > 0) return [];
  for (const b of tenpaiHand.callBlocks) {
    if (b.type === BlockType.QUAD) total -= 1;
  }
  if (total !== 13) return [];

  const waits: number[] = [];
  const tmp = cloneScoreHand(tenpaiHand);
  for (let t = 0; t < 34; t++) {
    if (tmp.tiles[t] >= 4) continue;
    tmp.tiles[t] += 1;
    const ok =
      divideGeneralShape(tmp).length > 0 ||
      divideGeneralShapeKnittedSub(tmp).length > 0 ||
      divideSevenPairsShape(tmp).length > 0 ||
      canDivideThirteenOrphansShape(tmp) ||
      canDivideHonorsAndKnittedShape(tmp);
    tmp.tiles[t] -= 1;
    if (ok) waits.push(t);
  }
  return waits;
}

/**
 * Calculate the highest MCR fan score for a completed 14-tile hand.
 * Does NOT add flower points (per official MCR: flowers do not count toward 8-fan minimum).
 */
export function calculateMcrScore(hand: ScoreHand, rawWc: WinningConditions): ScoreResult {
  if (hand.tiles[34] > 0) {
    return { totalScore: 0, yakus: [], isComplete: false };
  }

  const wc: WinningConditions = { ...rawWc };
  if (wc.countTenpaiTiles === undefined) {
    const tHand = cloneScoreHand(hand);
    if (tHand.tiles[wc.winningTile] > 0) {
      tHand.tiles[wc.winningTile] -= 1;
      wc.countTenpaiTiles = getTenpaiTiles(tHand).length;
    } else {
      wc.countTenpaiTiles = 0;
    }
  }

  let best: ScoreResult = { totalScore: 0, yakus: [], isComplete: false };

  const evalCandidate = (blocks: ScoreBlock[], initialYakus: Yaku[]): ScoreResult => {
    const yakuList: Yaku[] = [...initialYakus];
    const meldBlocks = blocks.filter((b) => b.type !== BlockType.PAIR);

    if (blocks.length > 0) {
      yakuList.push(...checkHandYakus(blocks, wc));
    }
    if (blocks.length === 5) {
      yakuList.push(...checkBlocksYaku(blocks));
      yakuList.push(...getBlockRelationYakus(meldBlocks));
    }
    if (blocks.length === 7) {
      const suits = new Set(blocks.map((b) => blockSuitGroup(b)));
      if (suits.size === 5) yakuList.push(Yaku.AllTypes);
    }
    yakuList.push(...checkWinningConditionYakus(blocks, wc));

    const yakuMap = processExclusions(yakuList);

    // TileHog (사귀일) exception
    const skipTileHog =
      yakuMap.has(Yaku.QuadrupleChow) ||
      (yakuMap.has(Yaku.SevenPairs) &&
        (yakuMap.has(Yaku.AllTerminals) || yakuMap.has(Yaku.AllGreen)));
    if (!skipTileHog) {
      let fourCount = 0;
      for (let i = 0; i < 34; i++) {
        if (hand.tiles[i] === 4) fourCount++;
      }
      const quadCount = hand.callBlocks.filter((b) => b.type === BlockType.QUAD).length;
      const tileHogCount = fourCount - quadCount;
      if (tileHogCount > 0) {
        yakuMap.set(Yaku.TileHog, (yakuMap.get(Yaku.TileHog) ?? 0) + tileHogCount);
      }
    }

    // PungOfTerminalsOrHonors (요구각) exception
    const skipPungToh = Array.from(YAKUS_INCLUDING_PUNG_OF_TOH).some((y) => yakuMap.has(y));
    if (!skipPungToh) {
      let pungTohCount = 0;
      for (const b of meldBlocks) {
        if (!blockIsPung(b) || !isOutsideTile(b.tile)) continue;
        if (isDragonTile(b.tile)) continue;
        if (
          isWindTile(b.tile) &&
          (yakuMap.has(Yaku.LittleFourWinds) ||
            yakuMap.has(Yaku.BigThreeWinds) ||
            b.tile === wc.roundWind ||
            b.tile === wc.seatWind)
        ) {
          continue;
        }
        pungTohCount++;
      }
      if (pungTohCount > 0) {
        yakuMap.set(
          Yaku.PungOfTerminalsOrHonors,
          (yakuMap.get(Yaku.PungOfTerminalsOrHonors) ?? 0) + pungTohCount,
        );
      }
    }

    const yakus: YakuScoreEntry[] = [];
    let totalScore = 0;
    for (const [yaku, count] of yakuMap.entries()) {
      const score = YAKU_POINT[yaku] * count;
      yakus.push({ yaku, score, count });
      totalScore += score;
    }
    yakus.sort((a, b) => b.score - a.score || a.yaku - b.yaku);
    return { totalScore, yakus, isComplete: true };
  };

  let divided = false;

  // 1. Honors & Knitted Tiles
  if (canDivideHonorsAndKnittedShape(hand)) {
    divided = true;
    let honorCount = 0;
    for (let t = 27; t < 34; t++) {
      if (hand.tiles[t] > 0) honorCount++;
    }
    const initYakus: Yaku[] =
      honorCount === 7
        ? [Yaku.GreaterHonorsAndKnittedTiles]
        : honorCount === 5
          ? [Yaku.LesserHonorsAndKnittedTiles, Yaku.KnittedStraight]
          : [Yaku.LesserHonorsAndKnittedTiles];
    const r = evalCandidate([], initYakus);
    if (!best.isComplete || r.totalScore > best.totalScore) best = r;
  }

  // 2. Thirteen Orphans
  if (!divided && canDivideThirteenOrphansShape(hand)) {
    divided = true;
    const r = evalCandidate([], [Yaku.ThirteenOrphans]);
    if (!best.isComplete || r.totalScore > best.totalScore) best = r;
  }

  // 3. General + Knitted Sub + Seven Pairs
  if (!divided) {
    const allDivisions = [
      ...divideGeneralShape(hand),
      ...divideGeneralShapeKnittedSub(hand),
      ...divideSevenPairsShape(hand),
    ];
    if (allDivisions.length > 0) {
      divided = true;
      for (const blocks of allDivisions) {
        const r = evalCandidate(blocks, []);
        if (!best.isComplete || r.totalScore > best.totalScore) best = r;
      }
    }
  }

  // 4. Chicken Hand (무번화 8pt) if valid complete shape with 0 fans
  if (divided && best.totalScore === 0) {
    best = {
      totalScore: 8,
      yakus: [{ yaku: Yaku.ChickenHand, score: 8, count: 1 }],
      isComplete: true,
    };
  }

  return best;
}
