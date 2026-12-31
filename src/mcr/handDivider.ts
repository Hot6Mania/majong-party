/**
 * MCR Hand Shape Dividers (ported 1:1 from MCR-Masters-Game/score_calculator/divide/*).
 * Supports:
 *  - General shape (4 melds + 1 pair)
 *  - General shape with Knitted Straight (조합룡, 147/258/369 across 3 suits + 1 meld + 1 pair)
 *  - Seven Pairs (칠대 / 연칠대)
 *  - Thirteen Orphans (십삼요)
 *  - Honors and Knitted Tiles (전불고 / 칠성불고)
 */

import {
  NUM_NORMAL_TILES,
  TileId,
  isHonorTile,
  isNumberTile,
  isOutsideTile,
  tileNumber,
  tileSuitGroup,
} from './tiles.ts';

export enum BlockType {
  SEQUENCE = 0,
  TRIPLET = 1,
  QUAD = 2,
  PAIR = 3,
  KNITTED = 4,
}

export interface ScoreBlock {
  type: BlockType;
  /** First tile of the block (0..33). E.g. 789m -> M7, 147s -> S1. */
  tile: number;
  isOpened: boolean;
}

export interface ScoreHand {
  /** Counts of tiles 0..34 (34 = any flower tile count). Includes tiles in callBlocks! */
  tiles: number[];
  /** Existing call blocks (chii/pung/ankan/daiminkan/shominkan). */
  callBlocks: ScoreBlock[];
}

export const KNITTED_CASES: readonly (readonly number[])[] = [
  [TileId.M1, TileId.M4, TileId.M7, TileId.S2, TileId.S5, TileId.S8, TileId.P3, TileId.P6, TileId.P9],
  [TileId.M1, TileId.M4, TileId.M7, TileId.P2, TileId.P5, TileId.P8, TileId.S3, TileId.S6, TileId.S9],
  [TileId.S1, TileId.S4, TileId.S7, TileId.M2, TileId.M5, TileId.M8, TileId.P3, TileId.P6, TileId.P9],
  [TileId.S1, TileId.S4, TileId.S7, TileId.P2, TileId.P5, TileId.P8, TileId.M3, TileId.M6, TileId.M9],
  [TileId.P1, TileId.P4, TileId.P7, TileId.M2, TileId.M5, TileId.M8, TileId.S3, TileId.S6, TileId.S9],
  [TileId.P1, TileId.P4, TileId.P7, TileId.S2, TileId.S5, TileId.S8, TileId.M3, TileId.M6, TileId.M9],
];

const THIRTEEN_ORPHANS_TILES: readonly number[] = [
  TileId.M1, TileId.M9,
  TileId.P1, TileId.P9,
  TileId.S1, TileId.S9,
  TileId.E, TileId.S, TileId.W, TileId.N,
  TileId.P, TileId.F, TileId.C,
];

export function cloneScoreHand(hand: ScoreHand): ScoreHand {
  return {
    tiles: [...hand.tiles],
    callBlocks: hand.callBlocks.map((b) => ({ ...b })),
  };
}

export function createScoreHandFromTiles(tileIds: readonly number[], callBlocks: readonly ScoreBlock[] = []): ScoreHand {
  const tiles = new Array<number>(35).fill(0);
  for (const t of tileIds) {
    if (t >= 34) tiles[34] += 1;
    else if (t >= 0 && t < 34) tiles[t] += 1;
  }
  return {
    tiles,
    callBlocks: callBlocks.map((b) => ({ ...b })),
  };
}

export function blockHasOutside(b: ScoreBlock): boolean {
  if (b.type === BlockType.SEQUENCE) {
    const num = tileNumber(b.tile);
    return num === 1 || num === 7;
  }
  if (b.type === BlockType.KNITTED) {
    const num = tileNumber(b.tile);
    return num === 1 || num === 3;
  }
  return isOutsideTile(b.tile);
}

export function blockHasFive(b: ScoreBlock): boolean {
  if (b.type === BlockType.SEQUENCE) {
    const num = tileNumber(b.tile);
    return num >= 3 && num <= 5;
  }
  if (b.type === BlockType.KNITTED) {
    return tileNumber(b.tile) === 2;
  }
  return isNumberTile(b.tile) && tileNumber(b.tile) === 5;
}

export function blockIsPung(b: ScoreBlock): boolean {
  return b.type === BlockType.TRIPLET || b.type === BlockType.QUAD;
}

export function blockSuitGroup(b: ScoreBlock): 'M' | 'P' | 'S' | 'W' | 'D' | 'F' {
  return tileSuitGroup(b.tile);
}

interface DivisionState {
  remaining: number[];
  parsed: ScoreBlock[];
  currentTile: number;
  previousTile: number;
  hasPair: boolean;
  previousWasSequence: boolean;
}

function makeInitialState(hand: ScoreHand): DivisionState {
  const remaining = [...hand.tiles];
  for (const block of hand.callBlocks) {
    if (block.type === BlockType.PAIR) {
      remaining[block.tile] -= 2;
    } else if (block.type === BlockType.TRIPLET) {
      remaining[block.tile] -= 3;
    } else if (block.type === BlockType.QUAD) {
      remaining[block.tile] -= 4;
    } else if (block.type === BlockType.SEQUENCE) {
      remaining[block.tile] -= 1;
      remaining[block.tile + 1] -= 1;
      remaining[block.tile + 2] -= 1;
    } else if (block.type === BlockType.KNITTED) {
      remaining[block.tile] -= 1;
      remaining[block.tile + 3] -= 1;
      remaining[block.tile + 6] -= 1;
    }
  }
  return {
    remaining,
    parsed: hand.callBlocks.map((b) => ({ ...b })),
    currentTile: 0,
    previousTile: 34,
    hasPair: false,
    previousWasSequence: false,
  };
}

export function divideGeneralShape(hand: ScoreHand): ScoreBlock[][] {
  let totalTiles = 0;
  for (let i = 0; i < 35; i++) totalTiles += hand.tiles[i];
  for (const block of hand.callBlocks) {
    if (block.type === BlockType.QUAD) totalTiles -= 1;
  }
  if (totalTiles !== 14) return [];

  const initState = makeInitialState(hand);
  for (let i = 0; i < 34; i++) {
    if (initState.remaining[i] < 0) return [];
  }

  const parsedHands: ScoreBlock[][] = [];
  const stack: DivisionState[] = [initState];

  while (stack.length > 0) {
    const state = stack.pop()!;
    let nextTile = state.currentTile;
    while (nextTile < NUM_NORMAL_TILES && state.remaining[nextTile] === 0) {
      nextTile++;
    }
    if (nextTile >= NUM_NORMAL_TILES) {
      if (state.parsed.length === 5 && state.hasPair) {
        parsedHands.push(state.parsed);
      }
      continue;
    }

    // Triplet
    if (
      state.remaining[nextTile] >= 3 &&
      (state.previousTile !== nextTile || !state.previousWasSequence)
    ) {
      const rem = [...state.remaining];
      rem[nextTile] -= 3;
      stack.push({
        remaining: rem,
        parsed: [...state.parsed, { type: BlockType.TRIPLET, tile: nextTile, isOpened: false }],
        currentTile: nextTile,
        previousTile: nextTile,
        hasPair: state.hasPair,
        previousWasSequence: false,
      });
    }

    // Pair
    if (
      state.remaining[nextTile] >= 2 &&
      !state.hasPair &&
      (state.previousTile !== nextTile || !state.previousWasSequence)
    ) {
      const rem = [...state.remaining];
      rem[nextTile] -= 2;
      stack.push({
        remaining: rem,
        parsed: [...state.parsed, { type: BlockType.PAIR, tile: nextTile, isOpened: false }],
        currentTile: nextTile,
        previousTile: nextTile,
        hasPair: true,
        previousWasSequence: false,
      });
    }

    // Sequence
    if (
      isNumberTile(nextTile) &&
      tileNumber(nextTile) <= 7 &&
      state.remaining[nextTile + 1] >= 1 &&
      state.remaining[nextTile + 2] >= 1
    ) {
      const rem = [...state.remaining];
      rem[nextTile] -= 1;
      rem[nextTile + 1] -= 1;
      rem[nextTile + 2] -= 1;
      stack.push({
        remaining: rem,
        parsed: [...state.parsed, { type: BlockType.SEQUENCE, tile: nextTile, isOpened: false }],
        currentTile: nextTile,
        previousTile: nextTile,
        hasPair: state.hasPair,
        previousWasSequence: true,
      });
    }
  }

  return parsedHands;
}

export function divideGeneralShapeKnittedSub(hand: ScoreHand): ScoreBlock[][] {
  // Cannot have more than 1 existing meld if we want 3 knitted + 1 meld + 1 pair
  if (hand.callBlocks.length > 1) return [];
  const parsedHands: ScoreBlock[][] = [];
  for (const kcase of KNITTED_CASES) {
    let ok = true;
    for (const t of kcase) {
      if (hand.tiles[t] <= 0) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    const newHand = cloneScoreHand(hand);
    for (let i = 0; i < 9; i += 3) {
      newHand.callBlocks.push({
        type: BlockType.KNITTED,
        tile: kcase[i],
        isOpened: false,
      });
    }
    const sub = divideGeneralShape(newHand);
    if (sub.length > 0) parsedHands.push(...sub);
  }
  return parsedHands;
}

export function divideSevenPairsShape(hand: ScoreHand): ScoreBlock[][] {
  if (hand.callBlocks.length > 0) return [];
  let sum = 0;
  for (let i = 0; i < 34; i++) {
    const c = hand.tiles[i];
    if (c !== 0 && c !== 2 && c !== 4) return [];
    sum += c;
  }
  if (sum !== 14 || hand.tiles[34] > 0) return [];
  const blocks: ScoreBlock[] = [];
  for (let i = 0; i < 34; i++) {
    if (hand.tiles[i] === 2) {
      blocks.push({ type: BlockType.PAIR, tile: i, isOpened: false });
    } else if (hand.tiles[i] === 4) {
      blocks.push({ type: BlockType.PAIR, tile: i, isOpened: false });
      blocks.push({ type: BlockType.PAIR, tile: i, isOpened: false });
    }
  }
  return blocks.length === 7 ? [blocks] : [];
}

export function canDivideThirteenOrphansShape(hand: ScoreHand): boolean {
  if (hand.callBlocks.length > 0 || hand.tiles[34] > 0) return false;
  let sum = 0;
  for (let i = 0; i < 34; i++) sum += hand.tiles[i];
  if (sum !== 14) return false;
  let hasPair = false;
  for (const t of THIRTEEN_ORPHANS_TILES) {
    const c = hand.tiles[t];
    if (c === 0) return false;
    if (c === 2) hasPair = true;
    else if (c > 2) return false;
  }
  return hasPair;
}

export function canDivideHonorsAndKnittedShape(hand: ScoreHand): boolean {
  if (hand.callBlocks.length > 0 || hand.tiles[34] > 0) return false;
  let sum = 0;
  for (let i = 0; i < 34; i++) sum += hand.tiles[i];
  if (sum !== 14) return false;

  for (const kcase of KNITTED_CASES) {
    const kset = new Set(kcase);
    let ok = true;
    for (let t = 0; t < 27; t++) {
      const c = hand.tiles[t];
      if (kset.has(t)) {
        if (c !== 0 && c !== 1) {
          ok = false;
          break;
        }
      } else if (c !== 0) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    for (let t = 27; t < 34; t++) {
      if (hand.tiles[t] !== 0 && hand.tiles[t] !== 1) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}
