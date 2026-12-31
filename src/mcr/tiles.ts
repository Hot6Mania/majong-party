/**
 * Canonical 42-tile MCR (Chinese Official Mahjong) tile taxonomy & conversions.
 *
 * Internal numeric TileId (0..41):
 *   0..8   : Manzu (1m..9m)  / Botzone W1..W9  / MCR-Masters M1..M9
 *   9..17  : Pinzu (1p..9p)  / Botzone B1..B9  / MCR-Masters P1..P9
 *   18..26 : Souzu (1s..9s)  / Botzone T1..T9  / MCR-Masters S1..S9
 *   27..30 : Winds (E,S,W,N) / Botzone F1..F4  / MCR-Masters Z1..Z4
 *   31..33 : Dragons (P,F,C) / Botzone J1..J3  / MCR-Masters Z5..Z7
 *   34..41 : Flowers (F0..F7)/ Botzone H1..H8  / MCR-Masters F0..F7
 *
 * IMPORTANT: Notice Botzone's classic suit order is W(Man), T(Sou/Bamboo), B(Pin/Dot)!
 * Never confuse Botzone's 34-tile index (W, T, B, F, J) with MCR-Masters's (M, P, S, Z).
 * Always use the explicit helpers in this module.
 */

export const NUM_NORMAL_TILES = 34;
export const NUM_FLOWERS = 8;
export const NUM_ALL_TILES = 42;

export const TileId = {
  M1: 0, M2: 1, M3: 2, M4: 3, M5: 4, M6: 5, M7: 6, M8: 7, M9: 8,
  P1: 9, P2: 10, P3: 11, P4: 12, P5: 13, P6: 14, P7: 15, P8: 16, P9: 17,
  S1: 18, S2: 19, S3: 20, S4: 21, S5: 22, S6: 23, S7: 24, S8: 25, S9: 26,
  E: 27, S: 28, W: 29, N: 30,
  P: 31, F: 32, C: 33,
  F0: 34, F1: 35, F2: 36, F3: 37, F4: 38, F5: 39, F6: 40, F7: 41,
} as const;

export type TileCode =
  | '1m' | '2m' | '3m' | '4m' | '5m' | '6m' | '7m' | '8m' | '9m'
  | '1p' | '2p' | '3p' | '4p' | '5p' | '6p' | '7p' | '8p' | '9p'
  | '1s' | '2s' | '3s' | '4s' | '5s' | '6s' | '7s' | '8s' | '9s'
  | 'E' | 'S' | 'W' | 'N' | 'P' | 'F' | 'C'
  | 'F0' | 'F1' | 'F2' | 'F3' | 'F4' | 'F5' | 'F6' | 'F7';

export const ID_TO_CODE: readonly TileCode[] = [
  '1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m',
  '1p', '2p', '3p', '4p', '5p', '6p', '7p', '8p', '9p',
  '1s', '2s', '3s', '4s', '5s', '6s', '7s', '8s', '9s',
  'E', 'S', 'W', 'N', 'P', 'F', 'C',
  'F0', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7',
];

export const CODE_TO_ID: Readonly<Record<string, number>> = Object.fromEntries(
  ID_TO_CODE.map((c, i) => [c, i]),
);

/** Botzone standard 34-tile string list: W(1-9 만), T(1-9 삭/조), B(1-9 통/병), F(1-4 풍), J(1-3 삼원) */
export const BOTZONE_TILE_LIST: readonly string[] = [
  'W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8', 'W9',
  'T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9',
  'B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8', 'B9',
  'F1', 'F2', 'F3', 'F4',
  'J1', 'J2', 'J3',
];

export const BOTZONE_STR_TO_IDX: Readonly<Record<string, number>> = Object.fromEntries(
  BOTZONE_TILE_LIST.map((t, i) => [t, i]),
);

/** Internal TileId (0..33) -> Botzone string ('W1'..'J3') */
export function tileIdToBotzone(id: number): string {
  if (id >= 0 && id <= 8) return `W${id + 1}`;
  if (id >= 9 && id <= 17) return `B${id - 8}`;
  if (id >= 18 && id <= 26) return `T${id - 17}`;
  if (id >= 27 && id <= 30) return `F${id - 26}`;
  if (id >= 31 && id <= 33) return `J${id - 30}`;
  if (id >= 34 && id <= 41) return `H${id - 33}`;
  throw new Error(`Invalid TileId: ${id}`);
}

/** Botzone string ('W1'..'J3', 'H1'..'H8') -> Internal TileId (0..41) */
export function botzoneToTileId(s: string): number {
  const c = s[0];
  const n = Number(s.slice(1));
  if (c === 'W' && n >= 1 && n <= 9) return n - 1;
  if (c === 'B' && n >= 1 && n <= 9) return 9 + (n - 1);
  if (c === 'T' && n >= 1 && n <= 9) return 18 + (n - 1);
  if (c === 'F' && n >= 1 && n <= 4) return 27 + (n - 1);
  if (c === 'J' && n >= 1 && n <= 3) return 31 + (n - 1);
  if (c === 'H' && n >= 1 && n <= 8) return 34 + (n - 1);
  throw new Error(`Invalid Botzone tile: ${s}`);
}

/** Internal TileId (0..33) -> Botzone 0..33 index (W, T, B, F, J order) */
export function tileIdToBotzoneIdx(id: number): number {
  if (id >= 0 && id <= 8) return id;            // W1..W9 -> 0..8
  if (id >= 18 && id <= 26) return 9 + (id - 18); // T1..T9 -> 9..17
  if (id >= 9 && id <= 17) return 18 + (id - 9);  // B1..B9 -> 18..26
  if (id >= 27 && id <= 33) return id;           // F1..J3 -> 27..33
  throw new Error(`Cannot map tileId ${id} to Botzone 34-index`);
}

/** Botzone 0..33 index -> Internal TileId (0..33) */
export function botzoneIdxToTileId(idx: number): number {
  if (idx >= 0 && idx <= 8) return idx;
  if (idx >= 9 && idx <= 17) return 18 + (idx - 9);
  if (idx >= 18 && idx <= 26) return 9 + (idx - 18);
  if (idx >= 27 && idx <= 33) return idx;
  throw new Error(`Invalid Botzone index: ${idx}`);
}

export function tileCodeToId(code: string): number {
  const id = CODE_TO_ID[code];
  if (id === undefined) throw new Error(`Unknown tile code: ${code}`);
  return id;
}

export function tileIdToCode(id: number): TileCode {
  const c = ID_TO_CODE[id];
  if (!c) throw new Error(`Invalid tile id: ${id}`);
  return c;
}

export function isFlowerTile(id: number): boolean {
  return id >= 34 && id <= 41;
}

export function isNumberTile(id: number): boolean {
  return id >= 0 && id <= 26;
}

export function isHonorTile(id: number): boolean {
  return id >= 27 && id <= 33;
}

export function isWindTile(id: number): boolean {
  return id >= 27 && id <= 30;
}

export function isDragonTile(id: number): boolean {
  return id >= 31 && id <= 33;
}

export function isTerminalTile(id: number): boolean {
  return id === 0 || id === 8 || id === 9 || id === 17 || id === 18 || id === 26;
}

export function isOutsideTile(id: number): boolean {
  return isTerminalTile(id) || isHonorTile(id);
}

/** 1..9 for number tiles, 0 otherwise */
export function tileNumber(id: number): number {
  return isNumberTile(id) ? (id % 9) + 1 : 0;
}

/** 'M' | 'P' | 'S' | 'W' (wind) | 'D' (dragon) | 'F' (flower) */
export function tileSuitGroup(id: number): 'M' | 'P' | 'S' | 'W' | 'D' | 'F' {
  if (id < 9) return 'M';
  if (id < 18) return 'P';
  if (id < 27) return 'S';
  if (id < 31) return 'W';
  if (id < 34) return 'D';
  return 'F';
}

export const FLOWER_NAMES_KO: readonly string[] = [
  '春', '夏', '秋', '冬',
  '梅', '蘭', '菊', '竹',
];

export const WIND_CHARS = ['東', '南', '西', '北'] as const;
export const WIND_NAMES_KO = ['동', '남', '서', '북'] as const;

/** Standard 1~7z shorthand notation: 1m..9m, 1p..9p, 1s..9s, 1z..7z, 0f..7f */
export function tileIdToShorthand(id: number): string {
  if (id >= 0 && id <= 8) return `${id + 1}m`;
  if (id >= 9 && id <= 17) return `${id - 8}p`;
  if (id >= 18 && id <= 26) return `${id - 17}s`;
  if (id >= 27 && id <= 33) return `${id - 26}z`;
  if (id >= 34 && id <= 41) return `${id - 34}f`;
  return String(id);
}

export function shorthandToTileId(code: string): number {
  const s = code.trim();
  if (/^[1-7]z$/i.test(s)) return 27 + (Number(s[0]) - 1);
  if (/^[0-7]f$/i.test(s)) return 34 + Number(s[0]);
  return tileCodeToId(s);
}

export function tileNameKo(idOrCode: number | string): string {
  const id = typeof idOrCode === 'number' ? idOrCode : CODE_TO_ID[idOrCode];
  if (id === undefined) return String(idOrCode);
  if (id < 9) return `${id + 1}만`;
  if (id < 18) return `${id - 8}통`;
  if (id < 27) return `${id - 17}삭`;
  const honors = ['동', '남', '서', '북', '백', '발', '중'];
  if (id < 34) return honors[id - 27];
  if (id < 42) return FLOWER_NAMES_KO[id - 34];
  return String(idOrCode);
}

export function sortTileIds(tiles: readonly number[]): number[] {
  return [...tiles].sort((a, b) => a - b);
}

export function tileSvgUrl(code: string): string {
  return `/tiles/${encodeURIComponent(code)}.svg`;
}
