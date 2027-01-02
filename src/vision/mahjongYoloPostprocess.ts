/**
 * Pure TypeScript YOLO26n letterbox geometry, `[1, 42, 8400]` tensor decoding,
 * class-agnostic IoU NMS, and multi-pass crop merging for MCR tiles (0..33).
 */

import { TileId } from '../mcr/tiles.ts';
import {
  MAHJONG_YOLO_CLASSES,
  yoloClassToTileId,
  type CropRotationDeg,
  type DetectionSource,
  type LetterboxMeta,
  type NormalizedRect,
  type TileCandidate,
  type TileDetection,
} from './mahjongYoloTypes.ts';

export const YOLO_INPUT_SIZE = 640;
export const YOLO_NUM_CLASSES = MAHJONG_YOLO_CLASSES.length; // 38
export const YOLO_PAD_RGB = 114;

/**
 * Transform a normalized bounding box `(u, v, uw, vh)` detected inside a crop that was
 * rotated clockwise by `rotationDeg` back into unrotated crop normalized coordinates.
 */
export function unrotateNormalizedBox(
  u: number,
  v: number,
  uw: number,
  vh: number,
  rotationDeg: CropRotationDeg,
): { cx: number; cy: number; w: number; h: number } {
  if (rotationDeg === 90) {
    return { cx: v, cy: 1 - u, w: vh, h: uw };
  }
  if (rotationDeg === 180) {
    return { cx: 1 - u, cy: 1 - v, w: uw, h: vh };
  }
  if (rotationDeg === 270) {
    return { cx: 1 - v, cy: u, w: vh, h: uw };
  }
  return { cx: u, cy: v, w: uw, h: vh };
}

export function computeLetterbox(
  srcW: number,
  srcH: number,
  targetSize = YOLO_INPUT_SIZE,
): LetterboxMeta {
  const safeW = Math.max(1, srcW);
  const safeH = Math.max(1, srcH);
  const scale = Math.min(targetSize / safeW, targetSize / safeH);
  const newW = Math.round(safeW * scale);
  const newH = Math.round(safeH * scale);
  const padX = Math.floor((targetSize - newW) / 2);
  const padY = Math.floor((targetSize - newH) / 2);
  return { srcW: safeW, srcH: safeH, targetSize, scale, padX, padY };
}

export function boxIoU(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const interW = Math.max(0, x2 - x1);
  const interH = Math.max(0, y2 - y1);
  const inter = interW * interH;
  if (inter <= 0) return 0;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Decode YOLO26n output tensor `[1, 4 + 38, numAnchors]` into full-image
 * normalized `[0..1]` detections mapped to MCR TileIds (0..33).
 */
export function decodeYolo26Output(
  data: Float32Array | number[],
  numAnchors: number,
  letterbox: LetterboxMeta,
  cropRect: NormalizedRect,
  opts: {
    source: DetectionSource;
    confThreshold?: number;
    rotationDeg?: CropRotationDeg;
  },
): TileDetection[] {
  const confThresh = opts.confThreshold ?? 0.28;
  const rotationDeg: CropRotationDeg = opts.rotationDeg ?? 0;
  const out: TileDetection[] = [];

  for (let i = 0; i < numAnchors; i++) {
    let bestC = -1;
    let bestS = 0;
    let secondC = -1;
    let secondS = 0;
    let thirdC = -1;
    let thirdS = 0;

    for (let c = 0; c < YOLO_NUM_CLASSES; c++) {
      const s = data[(4 + c) * numAnchors + i];
      if (s > bestS) {
        thirdS = secondS;
        thirdC = secondC;
        secondS = bestS;
        secondC = bestC;
        bestS = s;
        bestC = c;
      } else if (s > secondS) {
        thirdS = secondS;
        thirdC = secondC;
        secondS = s;
        secondC = c;
      } else if (s > thirdS) {
        thirdS = s;
        thirdC = c;
      }
    }

    if (bestC < 0 || bestS < confThresh) continue;

    const rawCx = data[i];
    const rawCy = data[numAnchors + i];
    const rawW = data[2 * numAnchors + i];
    const rawH = data[3 * numAnchors + i];
    if (rawW <= 2 || rawH <= 2) continue;

    const rotCxNorm = (rawCx - letterbox.padX) / (letterbox.scale * letterbox.srcW);
    const rotCyNorm = (rawCy - letterbox.padY) / (letterbox.scale * letterbox.srcH);
    const rotWNorm = rawW / (letterbox.scale * letterbox.srcW);
    const rotHNorm = rawH / (letterbox.scale * letterbox.srcH);

    if (rotCxNorm < -0.02 || rotCxNorm > 1.02 || rotCyNorm < -0.02 || rotCyNorm > 1.02) {
      continue;
    }

    const unrot = unrotateNormalizedBox(rotCxNorm, rotCyNorm, rotWNorm, rotHNorm, rotationDeg);
    const fullCx = cropRect.x + unrot.cx * cropRect.w;
    const fullCy = cropRect.y + unrot.cy * cropRect.h;
    const fullW = Math.min(1, unrot.w * cropRect.w);
    const fullH = Math.min(1, unrot.h * cropRect.h);
    const fullX = Math.max(0, fullCx - fullW / 2);
    const fullY = Math.max(0, fullCy - fullH / 2);

    const rawClass = MAHJONG_YOLO_CLASSES[bestC] ?? 'UNKNOWN';
    let tileId = yoloClassToTileId(rawClass);
    let score = bestS;
    let altTileId = secondC >= 0 ? yoloClassToTileId(MAHJONG_YOLO_CLASSES[secondC] ?? '') : null;
    let altScore = secondC >= 0 ? secondS : 0;
    const thirdTileId = thirdC >= 0 ? yoloClassToTileId(MAHJONG_YOLO_CLASSES[thirdC] ?? '') : null;
    const thirdScore = thirdC >= 0 ? thirdS : 0;

    // Deduplicated Top-3 valid tile candidates
    const topCandidates: TileCandidate[] = [];
    const pushCand = (t: number | null, sc: number) => {
      if (t === null || sc < 0.03) return;
      if (topCandidates.some((x) => x.tileId === t)) return;
      topCandidates.push({ tileId: t, score: sc });
    };
    pushCand(tileId, score);
    pushCand(altTileId, altScore);
    pushCand(thirdTileId, thirdScore);

    // Promote second-best valid tile when top class is UNKNOWN
    let isUnknown = tileId === null;
    if (tileId === null && altTileId !== null && altScore >= confThresh * 0.85) {
      tileId = altTileId;
      score = altScore;
      altTileId = thirdTileId !== null && thirdTileId !== tileId ? thirdTileId : null;
      altScore = altTileId !== null ? thirdScore : 0;
      isUnknown = score < 0.45;
    }

    // Blank White Dragon (5z / TileId.P === 31) frequently false-triggers on white tile rims
    // on oblique photos; require higher confidence unless backed by a solid alternative.
    if (tileId === TileId.P && score < Math.max(confThresh, 0.56)) {
      if (altTileId !== null && altScore >= confThresh) {
        tileId = altTileId;
        score = altScore;
        altTileId = thirdTileId !== null && thirdTileId !== tileId ? thirdTileId : null;
        altScore = altTileId !== null ? thirdScore : 0;
      } else {
        continue;
      }
    }

    out.push({
      x: fullX,
      y: fullY,
      w: Math.min(1 - fullX, fullW),
      h: Math.min(1 - fullY, fullH),
      cx: Math.max(0, Math.min(1, fullCx)),
      cy: Math.max(0, Math.min(1, fullCy)),
      rawClass,
      tileId,
      score,
      altTileId: altTileId !== null && altTileId !== tileId ? altTileId : null,
      altScore: altTileId !== null && altTileId !== tileId ? altScore : undefined,
      topCandidates: topCandidates.slice(0, 3),
      detectedRotDeg: rotationDeg,
      isUnknown,
      source: opts.source,
    });
  }

  return out;
}

/**
 * Class-agnostic IoU NMS with high-res crop priority bonus and concentric duplicate suppression.
 */
export function nmsDetections(
  detections: TileDetection[],
  iouThreshold = 0.44,
): TileDetection[] {
  const priorityScore = (d: TileDetection): number => {
    let p = d.score;
    if (d.tileId === null) p -= 0.28;
    if (d.source === 'hand_crop') p += 0.07;
    else if (
      d.source === 'river_hero_crop' ||
      d.source === 'river_shimo_crop' ||
      d.source === 'river_toimen_crop' ||
      d.source === 'river_kami_crop'
    ) {
      p += 0.06;
    } else if (d.source === 'center_crop') {
      p += 0.04;
    }
    return p;
  };

  const sorted = [...detections].sort((a, b) => priorityScore(b) - priorityScore(a));
  const kept: TileDetection[] = [];

  for (const det of sorted) {
    let suppressed = false;
    for (const k of kept) {
      const iou = boxIoU(det, k);
      if (iou >= iouThreshold) {
        suppressed = true;
        break;
      }
      const dx = Math.abs(det.cx - k.cx);
      const dy = Math.abs(det.cy - k.cy);
      const minW = Math.min(det.w, k.w);
      const minH = Math.min(det.h, k.h);
      if (dx < minW * 0.42 && dy < minH * 0.42) {
        suppressed = true;
        break;
      }
    }
    if (!suppressed) kept.push(det);
  }

  return kept;
}

/**
 * Filter boxes truncated at the seam of an internal split crop when another crop covers that region.
 */
export function filterCropEdgeTruncated(
  dets: TileDetection[],
  cropRect: NormalizedRect,
  opts: { filterLeft?: boolean; filterRight?: boolean; marginRatio?: number },
): TileDetection[] {
  const m = (opts.marginRatio ?? 0.015) * cropRect.w;
  const leftEdge = cropRect.x + m;
  const rightEdge = cropRect.x + cropRect.w - m;
  return dets.filter((d) => {
    if (opts.filterLeft && d.x <= leftEdge) return false;
    if (opts.filterRight && d.x + d.w >= rightEdge) return false;
    return true;
  });
}
