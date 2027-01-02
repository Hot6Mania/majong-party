/**
 * Verified class schema & types for `nikmomo/Mahjong-YOLO` (`mahjong-yolo26n.onnx`)
 * mapped natively to 작연(雀宴 · Mahjong Party) MCR TileId (0..33).
 *
 * Exact 38-class order extracted from ONNX binary metadata (note `34: 'UNKNOWN'`):
 *   0..33: 1m..9s interleaved with 1z..7z
 *   34: UNKNOWN
 *   35..37: 0m, 0p, 0s (red fives -> mapped to normal 5m, 5p, 5s in MCR)
 */

import { TileId } from '../mcr/tiles.ts';
import type { BotzoneStepEvent, McrMeld, RiverTile } from '../mcr/mcrGame.ts';

export const MAHJONG_YOLO_CLASSES: readonly string[] = [
  '1m', '1p', '1s', '1z',
  '2m', '2p', '2s', '2z',
  '3m', '3p', '3s', '3z',
  '4m', '4p', '4s', '4z',
  '5m', '5p', '5s', '5z',
  '6m', '6p', '6s', '6z',
  '7m', '7p', '7s', '7z',
  '8m', '8p', '8s',
  '9m', '9p', '9s',
  'UNKNOWN',
  '0m', '0p', '0s',
] as const;

const HONOR_TO_TILE_ID: Record<string, number> = {
  '1z': TileId.E,
  '2z': TileId.S,
  '3z': TileId.W,
  '4z': TileId.N,
  '5z': TileId.P,
  '6z': TileId.F,
  '7z': TileId.C,
};

const AKA_TO_TILE_ID: Record<string, number> = {
  '0m': TileId.M5,
  '0p': TileId.P5,
  '0s': TileId.S5,
};

/** Map raw YOLO class string (`1m`..`9s`, `1z`..`7z`, `0m`/`0p`/`0s`, `UNKNOWN`) -> MCR TileId (0..33) or null. */
export function yoloClassToTileId(rawClass: string): number | null {
  if (!rawClass || rawClass === 'UNKNOWN') return null;
  if (rawClass in HONOR_TO_TILE_ID) return HONOR_TO_TILE_ID[rawClass];
  if (rawClass in AKA_TO_TILE_ID) return AKA_TO_TILE_ID[rawClass];
  if (/^[1-9][mps]$/.test(rawClass)) {
    const n = Number(rawClass[0]) - 1;
    const suit = rawClass[1];
    if (suit === 'm') return n;
    if (suit === 'p') return 9 + n;
    if (suit === 's') return 18 + n;
  }
  return null;
}

export interface NormalizedRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LetterboxMeta {
  srcW: number;
  srcH: number;
  targetSize: number;
  scale: number;
  padX: number;
  padY: number;
}

export type DetectionSource =
  | 'full'
  | 'hand_crop'
  | 'center_crop'
  | 'river_hero_crop'
  | 'river_shimo_crop'
  | 'river_toimen_crop'
  | 'river_kami_crop';

export type CropRotationDeg = 0 | 90 | 180 | 270;

export interface TileCandidate {
  tileId: number;
  score: number;
}

export interface TileDetection {
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
  rawClass: string;
  /** MCR TileId (0..33), or null for UNKNOWN */
  tileId: number | null;
  score: number;
  /** Second-best valid MCR TileId candidate */
  altTileId?: number | null;
  altScore?: number;
  /** Top-3 valid MCR TileId candidates for 1-tap quick-fix */
  topCandidates?: TileCandidate[];
  /** Clockwise rotation applied to the crop that yielded this detection */
  detectedRotDeg?: CropRotationDeg;
  /** True when explicitly UNKNOWN or below safe certainty threshold */
  isUnknown?: boolean;
  source: DetectionSource;
  /** Assigned semantic role after spatial clustering */
  role?: 'hand' | 'drawn' | 'meld' | 'river_hero' | 'river_shimo' | 'river_toimen' | 'river_kami' | 'ignored';
}

export type PhotoRecognitionMode = 'flat' | 'table';

export interface McrPhotoBuildOptions {
  roundWind: number; // 0..3
  roundNumber: number; // 1..4
  viewerSeat: number; // 0..3 (0=동, 1=남, 2=서, 3=북)
  turnCount?: number; // 1..18 (used in flat mode)
  flowerCount?: number; // 0..8 (optional viewer flowers)
  sourceLabel?: string;
}

export interface LowConfidenceSlot {
  area: 'hand' | 'drawn' | 'river';
  seat: number;
  index: number;
  tileId: number;
  score: number;
  altTileId?: number | null;
  topCandidates?: TileCandidate[];
  bbox?: NormalizedRect;
  /** True when placed as an uncertain/unknown opponent river tile */
  isUnknown?: boolean;
}

export interface McrPhotoSeed {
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
  scores: [number, number, number, number];
  seatNames: [string, string, string, string];
  roundEvents: BotzoneStepEvent[];
}

export interface McrPhotoScenarioBuildResult {
  seed: McrPhotoSeed;
  detections: TileDetection[];
  lowConfSlots: LowConfidenceSlot[];
  handCount: number;
  hasDrawn: boolean;
  meldCount: number;
  riverTileCount: number;
  isLikelyNonMahjong?: boolean;
  warnings: string[];
}

export interface PhotoRefContext {
  imageUrl: string;
  imageWidth: number;
  imageHeight: number;
  mode: PhotoRecognitionMode;
  detections: TileDetection[];
  handRect?: NormalizedRect;
  lowConfSlots: LowConfidenceSlot[];
}
