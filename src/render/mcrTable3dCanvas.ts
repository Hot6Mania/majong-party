/**
 * Lightweight 0-Dependency HTML5 2D Canvas 3D Perspective MCR Mahjong Tabletop Renderer.
 * Ported directly from paipu-review's proven `table3dCanvas.ts` geometry and cel-shading:
 *  - Right-handed screen perspective camera (+X right, +Y near, +Z up) with ZERO mirroring
 *  - Full-bleed warm wood rim + raised 3D beveled wooden rail + 6 felt mat themes + 5 tile backs
 *  - Supersampled 1024x1024 perspective-mapped Center Compass Console (champagne rim + obsidian screen)
 *  - Crisp borderless 42-tile SVG texture atlas (34 standard + 8 brush-painted F0..F7 flowers)
 *  - Visible-face culling, cel/cartoon outer ink silhouette, strict back-to-front painter's order
 *  - Dedicated zero-collision 3D Flower Pocket per seat + board-hugging nameplate anchors
 */

import { MATCH_LENGTH_LABELS } from '../mcr/mcrGame.ts';
import { WIND_CHARS, WIND_NAMES_KO, tileIdToCode, tileSvgUrl } from '../mcr/tiles.ts';
import type { McrTableSnapshot, SeatSnapshot } from '../session/types.ts';
import { isOnlineForcedLandscapeActive } from '../ui/mobileViewport.ts';

export type TableMatThemeId = 'beige' | 'emerald' | 'navy' | 'sky' | 'charcoal' | 'sakura';
export type TileBackThemeId = 'amber' | 'jade' | 'cobalt' | 'crimson' | 'slate';

export interface TableMatPalette {
  id: TableMatThemeId;
  label: string;
  swatch: string;
  isDarkMat: boolean;
  woodTop: string;
  woodMid: string;
  woodBot: string;
  matCenter: string;
  matMid: string;
  matEdge: string;
  matBorder: string;
  diagLine: string;
}

export interface TileBackPalette {
  id: TileBackThemeId;
  label: string;
  swatch: string;
  light: string;
  mid: string;
  dark: string;
  deep: string;
  ridge: string;
  stroke: string;
}

export const TABLE_MAT_THEMES: Record<TableMatThemeId, TableMatPalette> = {
  beige: {
    id: 'beige',
    label: '베이지',
    swatch: '#e8dcc4',
    isDarkMat: false,
    woodTop: '#9c794e',
    woodMid: '#b69162',
    woodBot: '#8c6b42',
    matCenter: '#faf6ec',
    matMid: '#f0e6d3',
    matEdge: '#e1d3b9',
    matBorder: 'rgba(74, 52, 26, 0.52)',
    diagLine: 'rgba(156, 134, 100, 0.14)',
  },
  emerald: {
    id: 'emerald',
    label: '그린',
    swatch: '#1f7a56',
    isDarkMat: true,
    woodTop: '#5c3c22',
    woodMid: '#734d2d',
    woodBot: '#4a2f19',
    matCenter: '#25875f',
    matMid: '#1d6f4e',
    matEdge: '#15543a',
    matBorder: 'rgba(12, 42, 28, 0.65)',
    diagLine: 'rgba(255, 255, 255, 0.07)',
  },
  sky: {
    id: 'sky',
    label: '스카이',
    swatch: '#4296e8',
    isDarkMat: true,
    woodTop: '#dcd6cc',
    woodMid: '#ebe6de',
    woodBot: '#cbc4b8',
    matCenter: '#55a8f2',
    matMid: '#3d90e3',
    matEdge: '#2976cc',
    matBorder: 'rgba(20, 62, 122, 0.52)',
    diagLine: 'rgba(255, 255, 255, 0.13)',
  },
  navy: {
    id: 'navy',
    label: '네이비',
    swatch: '#234678',
    isDarkMat: true,
    woodTop: '#3e332c',
    woodMid: '#52443a',
    woodBot: '#2f2620',
    matCenter: '#295088',
    matMid: '#1e3e6d',
    matEdge: '#152d52',
    matBorder: 'rgba(10, 22, 44, 0.68)',
    diagLine: 'rgba(255, 255, 255, 0.07)',
  },
  charcoal: {
    id: 'charcoal',
    label: '차콜',
    swatch: '#3a414c',
    isDarkMat: true,
    woodTop: '#323134',
    woodMid: '#434247',
    woodBot: '#252427',
    matCenter: '#464f5c',
    matMid: '#373f4a',
    matEdge: '#292f38',
    matBorder: 'rgba(15, 18, 24, 0.72)',
    diagLine: 'rgba(255, 255, 255, 0.06)',
  },
  sakura: {
    id: 'sakura',
    label: '로즈',
    swatch: '#e8d5d0',
    isDarkMat: false,
    woodTop: '#87574c',
    woodMid: '#9e6a5e',
    woodBot: '#70443b',
    matCenter: '#fbf3f1',
    matMid: '#f0dfda',
    matEdge: '#e0c8c1',
    matBorder: 'rgba(92, 54, 48, 0.48)',
    diagLine: 'rgba(148, 96, 88, 0.12)',
  },
};

export const TILE_BACK_THEMES: Record<TileBackThemeId, TileBackPalette> = {
  amber: {
    id: 'amber',
    label: '황금',
    swatch: '#dda94e',
    light: '#ecc77c',
    mid: '#dda94e',
    dark: '#b37d26',
    deep: '#98671c',
    ridge: '#f1d392',
    stroke: '#8a5d17',
  },
  jade: {
    id: 'jade',
    label: '비취',
    swatch: '#2d8a64',
    light: '#45a87e',
    mid: '#2d8a64',
    dark: '#1d6648',
    deep: '#144d35',
    ridge: '#5cc296',
    stroke: '#144a34',
  },
  cobalt: {
    id: 'cobalt',
    label: '코발트',
    swatch: '#2e64b8',
    light: '#4d84d6',
    mid: '#2e64b8',
    dark: '#1e4688',
    deep: '#153469',
    ridge: '#699ee8',
    stroke: '#16356b',
  },
  crimson: {
    id: 'crimson',
    label: '진홍',
    swatch: '#b5343c',
    light: '#d15058',
    mid: '#b5343c',
    dark: '#882027',
    deep: '#69161b',
    ridge: '#e27077',
    stroke: '#6b171d',
  },
  slate: {
    id: 'slate',
    label: '슬레이트',
    swatch: '#4c5666',
    light: '#687487',
    mid: '#4c5666',
    dark: '#333b47',
    deep: '#232933',
    ridge: '#8390a3',
    stroke: '#222831',
  },
};

type SeatDir = 'bottom' | 'right' | 'top' | 'left';

interface Camera {
  eyeX: number;
  eyeY: number;
  eyeZ: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  fovDeg: number;
  width: number;
  height: number;
}

interface CameraBasis {
  eyeX: number;
  eyeY: number;
  eyeZ: number;
  rx: number;
  ry: number;
  rz: number;
  ux: number;
  uy: number;
  uz: number;
  fx: number;
  fy: number;
  fz: number;
  focal: number;
  cx: number;
  cy: number;
}

interface ProjectedPoint {
  sx: number;
  sy: number;
  cz: number;
  scale: number;
}

export interface SeatPlateAnchor {
  x: number;
  y: number;
  tx: string;
  ty: string;
}

export interface SeatPlateAnchors {
  top: SeatPlateAnchor;
  left: SeatPlateAnchor;
  right: SeatPlateAnchor;
  self: SeatPlateAnchor;
  compact: boolean;
}

function createCamera(width: number, height: number): Camera {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const aspect = w / h;
  // Tight paipu-review style 3D tabletop framing:
  //  - Landscape / Desktop: close, commanding view where the far wood rail hugs the top edge
  //    and the near felt stretches seamlessly behind the floating self hand!
  //  - Narrow / Portrait mobile: smoothly adapt vertical FOV so full table width fits edge-to-edge
  //    with maximum river & compass legibility (never tiny!)
  const baseFov = 42.5;
  let eyeY = 482;
  let eyeZ = 748;
  let targetY = 8;
  let fovDeg = baseFov;

  if (aspect < 1.15) {
    // Keep clean ~44° vertical FOV without wide-angle fisheye shrink so portrait 3D tabletop fills width edge-to-edge!
    fovDeg = 44;
    targetY = 16;
    eyeY = 448;
    eyeZ = 735;
  }

  return {
    eyeX: 0,
    eyeY,
    eyeZ,
    targetX: 0,
    targetY,
    targetZ: 0,
    fovDeg,
    width: w,
    height: h,
  };
}

function computeCameraBasis(cam: Camera): CameraBasis {
  const dx = cam.targetX - cam.eyeX;
  const dy = cam.targetY - cam.eyeY;
  const dz = cam.targetZ - cam.eyeZ;
  const fl = Math.hypot(dx, dy, dz) || 1;
  const fx = dx / fl;
  const fy = dy / fl;
  const fz = dz / fl;

  // World convention: +X right (하가), +Y near (나), -Y far (대면), +Z up.
  // Forward points toward -Y (fy < 0), so right = normalize(worldUp(0,0,1) x forward) = (-fy, fx, 0) -> (+1, 0, 0)!
  let rx = -fy;
  let ry = fx;
  const rz = 0;
  const rl = Math.hypot(rx, ry) || 1;
  rx /= rl;
  ry /= rl;

  // camUp = forward x right -> projects both +Z and -Y UPWARD on screen!
  const ux = fy * rz - fz * ry;
  const uy = fz * rx - fx * rz;
  const uz = fx * ry - fy * rx;

  const aspect = cam.width / Math.max(1, cam.height);
  const baseScale =
    aspect < 1.08
      ? Math.min(cam.width * 1.12, cam.height * 1.26)
      : Math.min(cam.height * 1.18, cam.width * 0.86);
  const focal = (baseScale * 0.5) / Math.tan((cam.fovDeg * Math.PI) / 360);

  return {
    eyeX: cam.eyeX,
    eyeY: cam.eyeY,
    eyeZ: cam.eyeZ,
    rx,
    ry,
    rz,
    ux,
    uy,
    uz,
    fx,
    fy,
    fz,
    focal,
    cx: cam.width * 0.5,
    cy: cam.height * (aspect < 0.85 ? 0.5 : aspect < 1.08 ? 0.51 : 0.43),
  };
}

function projectWithBasis(b: CameraBasis, x: number, y: number, z: number): ProjectedPoint {
  const vx = x - b.eyeX;
  const vy = y - b.eyeY;
  const vz = z - b.eyeZ;
  const cx = vx * b.rx + vy * b.ry + vz * b.rz;
  const cy = vx * b.ux + vy * b.uy + vz * b.uz;
  const cz = Math.max(10, vx * b.fx + vy * b.fy + vz * b.fz);
  const scale = b.focal / cz;
  return {
    sx: b.cx + cx * scale,
    sy: b.cy - cy * scale,
    cz,
    scale,
  };
}

function getVisibleVerticalFaces(cam: Camera, centerX: number, centerY: number) {
  const dx = cam.eyeX - centerX;
  const dy = cam.eyeY - centerY;
  return {
    showRightFace: dx > 4,
    showLeftFace: dx < -4,
    showFrontFace: dy > 4,
    showBackFace: dy < -4,
  };
}

function seatToWorld(dir: SeatDir, lx: number, ly: number): { x: number; y: number } {
  if (dir === 'bottom') return { x: lx, y: ly };
  if (dir === 'top') return { x: -lx, y: -ly };
  if (dir === 'right') return { x: ly, y: -lx };
  return { x: -ly, y: lx };
}

// ============================================================================
// Borderless 42-Tile SVG Texture Atlas (34 Standard + 8 Flower SVGs F0..F7)
// ============================================================================

const ALL_MCR_CODES = [
  '1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m',
  '1p', '2p', '3p', '4p', '5p', '6p', '7p', '8p', '9p',
  '1s', '2s', '3s', '4s', '5s', '6s', '7s', '8s', '9s',
  'E', 'S', 'W', 'N', 'P', 'F', 'C',
  'F0', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7',
];

const tileTexCache = new Map<string, HTMLCanvasElement>();
const tileTexMipCache = new Map<string, HTMLCanvasElement[]>();
const tileTexPending = new Set<string>();
const texListeners = new Set<() => void>();
let preloadStarted = false;
let activeRenderDpr = 2;

let flowerIconRedImg: HTMLImageElement | null = null;
let flowerIconGoldImg: HTMLImageElement | null = null;

function ensureFlowerIconsLoaded(): void {
  if (typeof Image === 'undefined') return;
  if (!flowerIconRedImg) {
    flowerIconRedImg = new Image();
    flowerIconRedImg.decoding = 'async';
    flowerIconRedImg.onload = () => notifyTexListeners();
    flowerIconRedImg.src = '/brand/flower-icon-red.png';
  }
  if (!flowerIconGoldImg) {
    flowerIconGoldImg = new Image();
    flowerIconGoldImg.decoding = 'async';
    flowerIconGoldImg.onload = () => notifyTexListeners();
    flowerIconGoldImg.src = '/brand/flower-icon-gold.png';
  }
}

function stripSvgCardFrame(svgText: string, isFlower: boolean): string {
  if (!svgText) return svgText;
  let out = svgText;
  if (!isFlower) {
    // Strip paipu-review 2D tile card border clip_0 so 3D tiles have zero double borders
    out = out.replace(/<g\s+clip-path="url\(#clip_0\)"[^>]*>[\s\S]*?<\/g>/gi, '');
  } else {
    // Strip solid ivory background rect in F0..F7 so brush ink draws cleanly on our 3D ivory ceramic
    out = out.replace(/<rect[^>]*fill="#f5f0eb"[^>]*\/?>/gi, '');
  }
  if (!out.includes('xmlns=')) {
    out = out.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  return out;
}

function downsampleCanvasHalf(src: HTMLCanvasElement): HTMLCanvasElement {
  const nw = Math.max(16, Math.round(src.width * 0.5));
  const nh = Math.max(22, Math.round(src.height * 0.5));
  const dst = document.createElement('canvas');
  dst.width = nw;
  dst.height = nh;
  const g = dst.getContext('2d');
  if (g) {
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(src, 0, 0, nw, nh);
  }
  return dst;
}

function rasterizeTileImage(code: string, img: HTMLImageElement, cropInnerBorder = false): HTMLCanvasElement {
  // High-res base mip (224x296) + progressive 2x mipmap pyramid (224 -> 112 -> 56 -> 28)
  // eliminates >2x bilinear downscale aliasing ("자글자글") on mobile river tiles!
  const W = 224;
  const H = 296;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d');
  if (g) {
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    const bg = g.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#ffffff');
    bg.addColorStop(0.68, '#fcf9f1');
    bg.addColorStop(1, '#f0e8d8');
    g.fillStyle = bg;
    g.fillRect(0, 0, W, H);
    if (cropInnerBorder && img.naturalWidth > 0 && img.naturalHeight > 0) {
      const sx = img.naturalWidth * 0.08;
      const sy = img.naturalHeight * 0.08;
      const sw = img.naturalWidth * 0.84;
      const sh = img.naturalHeight * 0.84;
      g.drawImage(img, sx, sy, sw, sh, 16, 16, W - 32, H - 32);
    } else {
      g.drawImage(img, 10, 10, W - 20, H - 20);
    }
  }
  const mip1 = downsampleCanvasHalf(cv);   // 112x148
  const mip2 = downsampleCanvasHalf(mip1); // 56x74
  const mip3 = downsampleCanvasHalf(mip2); // 28x37
  tileTexCache.set(code, cv);
  tileTexMipCache.set(code, [cv, mip1, mip2, mip3]);
  return cv;
}

function selectTileMip(code: string, fallback: HTMLCanvasElement, dstDevicePx: number): HTMLCanvasElement {
  const mips = tileTexMipCache.get(code);
  if (!mips || mips.length === 0) return fallback;
  // Pick the smallest mip level whose width is still >= 1.25x dstDevicePx (sweet spot for crisp anti-aliasing!)
  const want = Math.max(24, dstDevicePx * 1.25);
  for (let i = mips.length - 1; i >= 0; i--) {
    if (mips[i].width >= want) return mips[i];
  }
  return mips[0];
}

function notifyTexListeners(): void {
  for (const fn of texListeners) fn();
}

function getTileTexture(code: string): HTMLCanvasElement | null {
  if (!code || code === 'back') return null;
  const hit = tileTexCache.get(code);
  if (hit) return hit;
  if (tileTexPending.has(code) || typeof document === 'undefined') return null;
  tileTexPending.add(code);

  const isFlower = code.startsWith('F') && code.length === 2;
  const url = tileSvgUrl(code);
  const finish = () => {
    tileTexPending.delete(code);
    notifyTexListeners();
  };

  fetch(url)
    .then((res) => (res.ok ? res.text() : Promise.reject(new Error('load fail'))))
    .then((svgText) => {
      const clean = stripSvgCardFrame(svgText, isFlower);
      const blob = new Blob([clean], { type: 'image/svg+xml;charset=utf-8' });
      const blobUrl = URL.createObjectURL(blob);
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        rasterizeTileImage(code, img, false);
        URL.revokeObjectURL(blobUrl);
        finish();
      };
      img.onerror = () => {
        URL.revokeObjectURL(blobUrl);
        finish();
      };
      img.src = blobUrl;
    })
    .catch(() => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        rasterizeTileImage(code, img, !isFlower);
        finish();
      };
      img.onerror = () => finish();
      img.src = url;
    });

  return null;
}

function preloadAllTextures(): void {
  if (preloadStarted || typeof document === 'undefined') return;
  preloadStarted = true;
  ensureFlowerIconsLoaded();
  for (const c of ALL_MCR_CODES) getTileTexture(c);
}

// ============================================================================
// Geometry Primitives (paipu-review Cel-Shaded 3D Tiles & Perspective Quads)
// ============================================================================

function drawPolyPath(ctx: CanvasRenderingContext2D, pts: ProjectedPoint[]): void {
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    if (i === 0) ctx.moveTo(pts[i].sx, pts[i].sy);
    else ctx.lineTo(pts[i].sx, pts[i].sy);
  }
  ctx.closePath();
}

function drawRoundedQuadPath(
  ctx: CanvasRenderingContext2D,
  p0: ProjectedPoint,
  p1: ProjectedPoint,
  p2: ProjectedPoint,
  p3: ProjectedPoint,
  roundFrac = 0.13,
): void {
  const pts = [p0, p1, p2, p3];
  ctx.beginPath();
  for (let i = 0; i < 4; i++) {
    const prev = pts[(i + 3) % 4];
    const curr = pts[i];
    const next = pts[(i + 1) % 4];
    const aX = curr.sx + (prev.sx - curr.sx) * roundFrac;
    const aY = curr.sy + (prev.sy - curr.sy) * roundFrac;
    const bX = curr.sx + (next.sx - curr.sx) * roundFrac;
    const bY = curr.sy + (next.sy - curr.sy) * roundFrac;
    if (i === 0) ctx.moveTo(aX, aY);
    else ctx.lineTo(aX, aY);
    ctx.quadraticCurveTo(curr.sx, curr.sy, bX, bY);
  }
  ctx.closePath();
}

function drawAffineTileFace(
  ctx: CanvasRenderingContext2D,
  img: HTMLCanvasElement,
  p0: ProjectedPoint,
  p1: ProjectedPoint,
  p2: ProjectedPoint,
  p3: ProjectedPoint,
  rotQuarter = 0,
  code?: string,
): void {
  const q = [p0, p1, p2, p3];
  const r = ((rotQuarter % 4) + 4) % 4;
  const tl = q[r];
  const tr = q[(r + 1) % 4];
  const br = q[(r + 2) % 4];
  const bl = q[(r + 3) % 4];

  const cx = (tl.sx + tr.sx + br.sx + bl.sx) * 0.25;
  const cy = (tl.sy + tr.sy + br.sy + bl.sy) * 0.25;
  const ux = (tr.sx - tl.sx + (br.sx - bl.sx)) * 0.505;
  const uy = (tr.sy - tl.sy + (br.sy - bl.sy)) * 0.505;
  const vx = (bl.sx - tl.sx + (br.sx - tr.sx)) * 0.505;
  const vy = (bl.sy - tl.sy + (br.sy - tr.sy)) * 0.505;

  const dstDeviceW = Math.hypot(ux, uy) * activeRenderDpr;
  const srcImg = code ? selectTileMip(code, img, dstDeviceW) : img;
  const sw = srcImg.width || 1;
  const sh = srcImg.height || 1;

  ctx.transform(ux / sw, uy / sw, vx / sh, vy / sh, cx - 0.5 * (ux + vx), cy - 0.5 * (uy + vy));
  ctx.drawImage(srcImg, 0, 0);
}

/**
 * Perspective-correct seamless horizontal scanline trapezoid mapper (ZERO grid/triangle seams!)
 * Used for custom tabletop mat images where top/bottom edges are horizontal in screen space.
 */
function drawPerspectiveTrapezoidMat(
  ctx: CanvasRenderingContext2D,
  img: HTMLCanvasElement,
  pTL: ProjectedPoint,
  pTR: ProjectedPoint,
  pBR: ProjectedPoint,
  pBL: ProjectedPoint,
): void {
  const sw = img.width;
  const sh = img.height;
  const yTop = pTL.sy;
  const yBot = pBL.sy;
  const totalH = yBot - yTop;
  if (totalH <= 2 || sw <= 0 || sh <= 0) return;

  const invZTop = 1 / Math.max(1, pTL.cz);
  const invZBot = 1 / Math.max(1, pBL.cz);
  const step = 1.5;

  for (let dy = 0; dy < totalH; dy += step) {
    const f0 = dy / totalH;
    const f1 = Math.min(1, (dy + step) / totalH);

    // Perspective-correct texture V coordinate via 1/z interpolation
    const invZ0 = invZTop + (invZBot - invZTop) * f0;
    const invZ1 = invZTop + (invZBot - invZTop) * f1;
    const v0 = Math.max(0, Math.min(1, (f0 * invZBot) / invZ0));
    const v1 = Math.max(v0 + 1 / Math.max(1, sh), Math.min(1, (f1 * invZBot) / invZ1));

    const xL = pTL.sx + (pBL.sx - pTL.sx) * f0;
    const xR = pTR.sx + (pBR.sx - pTR.sx) * f0;
    const dstW = xR - xL;
    if (dstW <= 1) continue;

    const srcY = v0 * sh;
    const srcH = Math.max(1, (v1 - v0) * sh);
    // +0.85px vertical bleed overlap eliminates any sub-pixel scanline gaps
    ctx.drawImage(img, 0, srcY, sw, Math.min(sh - srcY, srcH), xL - 0.5, yTop + dy, dstW + 1, step + 0.85);
  }
}

function drawTexturedQuad(
  ctx: CanvasRenderingContext2D,
  img: HTMLCanvasElement,
  p0: ProjectedPoint,
  p1: ProjectedPoint,
  p2: ProjectedPoint,
  p3: ProjectedPoint,
  subdivs = 6,
): void {
  const sw = img.width;
  const sh = img.height;
  const bilerp = (u: number, v: number) => ({
    x: (1 - u) * (1 - v) * p0.sx + u * (1 - v) * p1.sx + u * v * p2.sx + (1 - u) * v * p3.sx,
    y: (1 - u) * (1 - v) * p0.sy + u * (1 - v) * p1.sy + u * v * p2.sy + (1 - u) * v * p3.sy,
  });

  const drawTri = (u0: number, v0: number, u1: number, v1: number, u2: number, v2: number) => {
    const a = bilerp(u0, v0);
    const b = bilerp(u1, v1);
    const c = bilerp(u2, v2);
    const sx0 = u0 * sw, sy0 = v0 * sh;
    const sx1 = u1 * sw, sy1 = v1 * sh;
    const sx2 = u2 * sw, sy2 = v2 * sh;
    const denom = (sx1 - sx0) * (sy2 - sy0) - (sx2 - sx0) * (sy1 - sy0);
    if (Math.abs(denom) < 0.001) return;

    const m11 = ((b.x - a.x) * (sy2 - sy0) - (c.x - a.x) * (sy1 - sy0)) / denom;
    const m12 = ((b.y - a.y) * (sy2 - sy0) - (c.y - a.y) * (sy1 - sy0)) / denom;
    const m21 = ((c.x - a.x) * (sx1 - sx0) - (b.x - a.x) * (sx2 - sx0)) / denom;
    const m22 = ((c.y - a.y) * (sx1 - sx0) - (b.y - a.y) * (sx2 - sx0)) / denom;
    const dx = a.x - m11 * sx0 - m21 * sy0;
    const dy = a.y - m12 * sx0 - m22 * sy0;

    // Expand triangle clip outward from centroid by 0.85px so anti-aliased seams never appear
    const gx = (a.x + b.x + c.x) / 3;
    const gy = (a.y + b.y + c.y) / 3;
    const expand = (pt: { x: number; y: number }) => {
      const vx = pt.x - gx;
      const vy = pt.y - gy;
      const l = Math.hypot(vx, vy) || 1;
      return { x: pt.x + (vx / l) * 0.85, y: pt.y + (vy / l) * 0.85 };
    };
    const ea = expand(a);
    const eb = expand(b);
    const ec = expand(c);

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(ea.x, ea.y);
    ctx.lineTo(eb.x, eb.y);
    ctx.lineTo(ec.x, ec.y);
    ctx.closePath();
    ctx.clip();
    ctx.transform(m11, m12, m21, m22, dx, dy);
    ctx.drawImage(img, 0, 0);
    ctx.restore();
  };

  for (let iv = 0; iv < subdivs; iv++) {
    const v0 = iv / subdivs;
    const v1 = (iv + 1) / subdivs;
    for (let iu = 0; iu < subdivs; iu++) {
      const u0 = iu / subdivs;
      const u1 = (iu + 1) / subdivs;
      drawTri(u0, v0, u1, v0, u1, v1);
      drawTri(u0, v0, u1, v1, u0, v1);
    }
  }
}

function drawLaidTile3D(
  ctx: CanvasRenderingContext2D,
  cam: Camera,
  b: CameraBasis,
  backPal: TileBackPalette,
  opts: {
    cx: number;
    cy: number;
    zBase: number;
    wx: number;
    wy: number;
    tz: number;
    code: string;
    rotQuarter: number;
    isBack?: boolean;
    dim?: boolean;
    highlight?: 'none' | 'last' | 'flower' | 'win' | 'same';
    jitterDeg?: number;
    noShadow?: boolean;
  },
): void {
  const { cx, cy, zBase, wx, wy, tz, code, rotQuarter, isBack, dim, highlight, noShadow } = opts;
  const hx = wx * 0.5;
  const hy = wy * 0.5;
  const zMid = zBase + tz * 0.42;
  const zTop = zBase + tz;

  const ang = ((opts.jitterDeg || 0) * Math.PI) / 180;
  const ca = Math.cos(ang);
  const sa = Math.sin(ang);
  const pt = (lx: number, ly: number, z: number) =>
    projectWithBasis(b, cx + lx * ca - ly * sa, cy + lx * sa + ly * ca, z);

  // 1. Grounded contact shadow (skipped for offscreen ghost composites so zero dark bleed!)
  if (!noShadow) {
    const shOff = zBase > 2 ? zBase * 0.16 : 3.2;
    drawRoundedQuadPath(
      ctx,
      pt(-hx - 1.2, -hy - 0.8, 0),
      pt(hx + 2.2, -hy - 0.8, 0),
      pt(hx + 2.2, hy + shOff, 0),
      pt(-hx - 1.2, hy + shOff, 0),
      0.16,
    );
    ctx.fillStyle = zBase > 2 ? 'rgba(28, 20, 10, 0.22)' : 'rgba(34, 24, 12, 0.26)';
    ctx.fill();
  }

  const vis = getVisibleVerticalFaces(cam, cx, cy);
  const bTL = pt(-hx, -hy, zBase), bTR = pt(hx, -hy, zBase), bBR = pt(hx, hy, zBase), bBL = pt(-hx, hy, zBase);
  const mTL = pt(-hx, -hy, zMid), mTR = pt(hx, -hy, zMid), mBR = pt(hx, hy, zMid), mBL = pt(-hx, hy, zMid);
  const tTL = pt(-hx, -hy, zTop), tTR = pt(hx, -hy, zTop), tBR = pt(hx, hy, zTop), tBL = pt(-hx, hy, zTop);

  const fillSideWall = (
    bb0: ProjectedPoint,
    bb1: ProjectedPoint,
    mm1: ProjectedPoint,
    mm0: ProjectedPoint,
    tt1: ProjectedPoint,
    tt0: ProjectedPoint,
    shade: number,
  ) => {
    const lowerCol = isBack
      ? (shade < 0.95 ? '#cfc2a8' : '#e1d6c0')
      : (shade < 0.95 ? backPal.dark : backPal.mid);
    const upperCol = isBack
      ? (shade < 0.95 ? backPal.dark : backPal.mid)
      : (dim
        ? (shade < 0.95 ? '#bec6d1' : '#cfd6e0')
        : (shade < 0.95 ? '#dcd0ba' : '#efe6d4'));

    drawPolyPath(ctx, [bb0, bb1, mm1, mm0]);
    ctx.fillStyle = lowerCol;
    ctx.fill();
    drawPolyPath(ctx, [mm0, mm1, tt1, tt0]);
    ctx.fillStyle = upperCol;
    ctx.fill();
  };

  if (vis.showRightFace) fillSideWall(bTR, bBR, mBR, mTR, tBR, tTR, 0.88);
  else if (vis.showLeftFace) fillSideWall(bBL, bTL, mTL, mBL, tTL, tBL, 0.88);
  if (vis.showFrontFace) fillSideWall(bBL, bBR, mBR, mBL, tBR, tBL, 1.0);

  // Top face
  ctx.save();
  drawRoundedQuadPath(ctx, tTL, tTR, tBR, tBL, 0.13);
  if (isBack) {
    ctx.fillStyle = backPal.mid;
    ctx.fill();
    ctx.strokeStyle = backPal.ridge;
    ctx.lineWidth = 1.05;
    ctx.stroke();
  } else {
    const tex = getTileTexture(code);
    if (tex) {
      ctx.clip();
      ctx.save();
      drawAffineTileFace(ctx, tex, tTL, tTR, tBR, tBL, rotQuarter, code);
      ctx.restore();
      if (dim) {
        ctx.fillStyle = 'rgba(72, 86, 108, 0.28)';
        ctx.fill();
      }
    } else {
      ctx.fillStyle = dim ? '#d3dae4' : '#faf6ec';
      ctx.fill();
    }
  }
  ctx.restore();

  // Inner ceramic rim & adaptive silhouette stroke weight (crisp on small mobile river tiles!)
  const tileScreenW = Math.hypot(tTR.sx - tTL.sx, tTR.sy - tTL.sy);
  drawRoundedQuadPath(ctx, tTL, tTR, tBR, tBL, 0.13);
  ctx.strokeStyle = 'rgba(128, 108, 78, 0.22)';
  ctx.lineWidth = Math.max(0.45, Math.min(0.65, tileScreenW * 0.02));
  ctx.stroke();

  // Cel/cartoon outer dark ink silhouette
  const silhouette = vis.showRightFace
    ? [tTL, tTR, bTR, bBR, bBL, tBL]
    : vis.showLeftFace
      ? [tTL, tTR, tBR, bBR, bBL, bTL]
      : [tTL, tTR, tBR, bBR, bBL, tBL];
  ctx.save();
  drawPolyPath(ctx, silhouette);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(26, 20, 14, 0.72)';
  ctx.lineWidth = Math.max(0.85, Math.min(1.45, tileScreenW * 0.044));
  ctx.stroke();
  ctx.restore();

  // Optional highlight
  if (highlight && highlight !== 'none') {
    if (highlight === 'same') {
      ctx.save();
      drawPolyPath(ctx, silhouette);
      ctx.fillStyle = 'rgba(46, 148, 255, 0.30)';
      ctx.fill();
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2.3;
      ctx.stroke();
      ctx.restore();
    } else {
      drawRoundedQuadPath(ctx, tTL, tTR, tBR, tBL, 0.13);
      if (highlight === 'last') {
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.92)';
        ctx.lineWidth = 2.2;
        ctx.stroke();
      } else if (highlight === 'flower') {
        ctx.strokeStyle = 'rgba(236, 72, 153, 0.72)';
        ctx.lineWidth = 1.7;
        ctx.stroke();
      } else if (highlight === 'win') {
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 2.6;
        ctx.stroke();
      }
    }
  }
}

function drawStandingOpponentTile3D(
  ctx: CanvasRenderingContext2D,
  cam: Camera,
  b: CameraBasis,
  backPal: TileBackPalette,
  dir: 'top' | 'left' | 'right',
  cx: number,
  cy: number,
): void {
  const tileW = 28.2;
  const tileD = 20;
  const tileH = 42;

  const wx = dir === 'top' ? tileW : tileD;
  const wy = dir === 'top' ? tileD : tileW;
  const hx = wx * 0.5;
  const hy = wy * 0.5;
  const pt = (lx: number, ly: number, z: number) => projectWithBasis(b, cx + lx, cy + ly, z);

  // Ground shadow
  drawRoundedQuadPath(
    ctx,
    pt(-hx - 1.5, -hy - 1, 0),
    pt(hx + 1.5, -hy - 1, 0),
    pt(hx + 1.5, hy + 4.5, 0),
    pt(-hx - 1.5, hy + 4.5, 0),
    0.16,
  );
  ctx.fillStyle = 'rgba(30, 20, 10, 0.26)';
  ctx.fill();

  const bTL = pt(-hx, -hy, 0), bTR = pt(hx, -hy, 0), bBR = pt(hx, hy, 0), bBL = pt(-hx, hy, 0);
  const tTL = pt(-hx, -hy, tileH), tTR = pt(hx, -hy, tileH), tBR = pt(hx, hy, tileH), tBL = pt(-hx, hy, tileH);
  const vis = getVisibleVerticalFaces(cam, cx, cy);

  if (dir === 'top') {
    const bML = pt(-hx, 0, 0), bMR = pt(hx, 0, 0), tML = pt(-hx, 0, tileH), tMR = pt(hx, 0, tileH);
    if (vis.showRightFace) {
      drawPolyPath(ctx, [bTR, bMR, tMR, tTR]); ctx.fillStyle = '#e0d5bf'; ctx.fill();
      drawPolyPath(ctx, [bMR, bBR, tBR, tMR]); ctx.fillStyle = backPal.dark; ctx.fill();
    } else if (vis.showLeftFace) {
      drawPolyPath(ctx, [bML, bTL, tTL, tML]); ctx.fillStyle = '#e0d5bf'; ctx.fill();
      drawPolyPath(ctx, [bBL, bML, tML, tBL]); ctx.fillStyle = backPal.dark; ctx.fill();
    }
    drawPolyPath(ctx, [bBL, bBR, tBR, tBL]);
    const fg = ctx.createLinearGradient(tBL.sx, tBL.sy, bBL.sx, bBL.sy);
    fg.addColorStop(0, backPal.light);
    fg.addColorStop(0.28, backPal.mid);
    fg.addColorStop(1, backPal.dark);
    ctx.fillStyle = fg;
    ctx.fill();

    drawPolyPath(ctx, [tTL, tTR, tMR, tML]); ctx.fillStyle = '#fbf7ec'; ctx.fill();
    drawPolyPath(ctx, [tML, tMR, tBR, tBL]); ctx.fillStyle = backPal.ridge; ctx.fill();

    const sil = vis.showRightFace
      ? [tTL, tTR, bTR, bBR, bBL, tBL]
      : vis.showLeftFace
        ? [tTL, tTR, tBR, bBR, bBL, bTL]
        : [tTL, tTR, tBR, bBR, bBL, tBL];
    ctx.save();
    drawPolyPath(ctx, sil);
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(26, 20, 14, 0.78)';
    ctx.lineWidth = 1.45;
    ctx.stroke();
    ctx.restore();
    return;
  }

  const isLeftSeat = dir === 'left';
  const bMT = pt(0, -hy, 0), bMB = pt(0, hy, 0), tMT = pt(0, -hy, tileH), tMB = pt(0, hy, tileH);

  if (isLeftSeat) {
    drawPolyPath(ctx, [bTR, bBR, tBR, tTR]);
    const g = ctx.createLinearGradient(tTR.sx, tTR.sy, bTR.sx, bTR.sy);
    g.addColorStop(0, backPal.light); g.addColorStop(0.32, backPal.mid); g.addColorStop(1, backPal.dark);
    ctx.fillStyle = g; ctx.fill();
    drawPolyPath(ctx, [bBL, bMB, tMB, tBL]); ctx.fillStyle = '#ebe2cd'; ctx.fill();
    drawPolyPath(ctx, [bMB, bBR, tBR, tMB]); ctx.fillStyle = backPal.dark; ctx.fill();
    drawPolyPath(ctx, [tTL, tMT, tMB, tBL]); ctx.fillStyle = '#fbf7ec'; ctx.fill();
    drawPolyPath(ctx, [tMT, tTR, tBR, tMB]); ctx.fillStyle = backPal.ridge; ctx.fill();
  } else {
    drawPolyPath(ctx, [bBL, bTL, tTL, tBL]);
    const g = ctx.createLinearGradient(tTL.sx, tTL.sy, bTL.sx, bTL.sy);
    g.addColorStop(0, backPal.light); g.addColorStop(0.32, backPal.mid); g.addColorStop(1, backPal.dark);
    ctx.fillStyle = g; ctx.fill();
    drawPolyPath(ctx, [bBL, bMB, tMB, tBL]); ctx.fillStyle = backPal.dark; ctx.fill();
    drawPolyPath(ctx, [bMB, bBR, tBR, tMB]); ctx.fillStyle = '#ebe2cd'; ctx.fill();
    drawPolyPath(ctx, [tTL, tMT, tMB, tBL]); ctx.fillStyle = backPal.ridge; ctx.fill();
    drawPolyPath(ctx, [tMT, tTR, tBR, tMB]); ctx.fillStyle = '#fbf7ec'; ctx.fill();
  }

  const sil = isLeftSeat
    ? [tTL, tTR, bTR, bBR, bBL, tBL]
    : [tTL, tTR, tBR, bBR, bBL, bTL];
  ctx.save();
  drawPolyPath(ctx, sil);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(26, 20, 14, 0.78)';
  ctx.lineWidth = 1.45;
  ctx.stroke();
  ctx.restore();
}

// ============================================================================
// Supersampled 1024x1024 MCR Center Compass Console (paipu-review Design!)
// ============================================================================

function renderMcrCenterConsoleTexture(snap: McrTableSnapshot): HTMLCanvasElement {
  const S = 512;
  const SCALE = 2;
  const cv = document.createElement('canvas');
  cv.width = S * SCALE;
  cv.height = S * SCALE;
  const g = cv.getContext('2d');
  if (!g) return cv;
  g.scale(SCALE, SCALE);
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';

  // 1) Warm brushed champagne/beige outer bezel
  const rimGrad = g.createLinearGradient(0, 0, 0, S);
  rimGrad.addColorStop(0, '#f3ebdc');
  rimGrad.addColorStop(0.5, '#e2d6c0');
  rimGrad.addColorStop(1, '#cbbca2');
  g.fillStyle = rimGrad;
  g.beginPath();
  g.roundRect(2, 2, S - 4, S - 4, 28);
  g.fill();

  // 2) Sleek high-contrast dark obsidian inner display screen
  const pad = 16;
  const scrGrad = g.createLinearGradient(0, pad, 0, S - pad);
  scrGrad.addColorStop(0, '#262422');
  scrGrad.addColorStop(0.55, '#191817');
  scrGrad.addColorStop(1, '#121110');
  g.fillStyle = scrGrad;
  g.beginPath();
  g.roundRect(pad, pad, S - pad * 2, S - pad * 2, 20);
  g.fill();
  g.strokeStyle = 'rgba(255, 245, 224, 0.22)';
  g.lineWidth = 2.5;
  g.stroke();

  // 3) Match length & round progress pill
  const matchLabel = `${MATCH_LENGTH_LABELS[snap.matchLength]} · ${snap.roundIndex + 1}/${snap.totalRounds}국`;
  g.save();
  g.font = '800 22px Pretendard, "Noto Sans KR", sans-serif';
  const tagW = Math.min(270, g.measureText(matchLabel).width + 28);
  const tagH = 34;
  g.fillStyle = 'rgba(255, 250, 238, 0.12)';
  g.strokeStyle = 'rgba(253, 224, 71, 0.45)';
  g.lineWidth = 2;
  g.beginPath();
  g.roundRect(S / 2 - tagW / 2, 134, tagW, tagH, 10);
  g.fill();
  g.stroke();
  g.fillStyle = '#fef3c7';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(matchLabel, S / 2, 134 + tagH / 2 + 1);
  g.restore();

  // 4) Big Bold Round Label (e.g. 東 1 局)
  const roundLabel = `${WIND_CHARS[snap.roundWind]}${snap.roundNumber}局`;
  g.save();
  g.fillStyle = '#ffffff';
  g.font = '900 66px Pretendard, "Noto Sans KR", sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(roundLabel, S / 2, 230);

  // 5) Remaining Wall Count
  g.fillStyle = '#fde68a';
  g.font = '800 32px Pretendard, "Noto Sans KR", sans-serif';
  g.fillText(`남은 패 ${snap.wallRemaining}장`, S / 2, 294);

  // 6) Clean MCR 8-Point Rule Pill (individual flower counts are shown on each seat's edge)
  g.fillStyle = 'rgba(148, 163, 184, 0.16)';
  g.beginPath();
  g.roundRect(S / 2 - 118, 326, 236, 34, 9);
  g.fill();
  g.fillStyle = '#cbd5e1';
  g.font = '700 20px Pretendard, "Noto Sans KR", sans-serif';
  g.textAlign = 'center';
  g.fillText(`${snap.roundIndex + 1}/${snap.totalRounds}국 · 최소 8점`, S / 2, 344);
  g.restore();

  // 7) 4 Seat Wind Badges + Scores + Golden Active-Turn LED Bar
  const dirs: SeatDir[] = ['bottom', 'right', 'top', 'left'];
  for (let rel = 0; rel < 4; rel++) {
    const absSeat = (snap.viewerSeat + rel) % 4;
    const st = snap.seats[absSeat];
    const dir = dirs[rel];
    const rot = dir === 'bottom' ? 0 : dir === 'right' ? -Math.PI / 2 : dir === 'top' ? Math.PI : Math.PI / 2;
    const isTurn = snap.currentSeat === absSeat && snap.phase === 'turn';
    const isEast = absSeat === 0;

    g.save();
    g.translate(S / 2, S / 2);
    g.rotate(rot);

    // Active turn golden LED indicator bar along edge
    if (isTurn) {
      g.fillStyle = '#fbbf24';
      g.beginPath();
      g.roundRect(-142, S / 2 - 18, 284, 8, 4);
      g.fill();
    }

    const wy = S / 2 - 46;
    // Wind badge pill
    g.fillStyle = isEast ? 'rgba(239, 68, 68, 0.34)' : 'rgba(255, 255, 255, 0.12)';
    g.strokeStyle = isEast ? '#f87171' : 'rgba(255, 255, 255, 0.34)';
    g.lineWidth = 2.2;
    g.beginPath();
    g.roundRect(-124, wy - 19, 44, 38, 9);
    g.fill();
    g.stroke();

    g.fillStyle = isEast ? '#fecaca' : '#f1f5f9';
    g.font = '900 26px Pretendard, "Noto Sans KR", sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(WIND_NAMES_KO[absSeat], -102, wy + 1);

    // Score text
    const scoreTxt = st.score > 0 ? `+${st.score}` : `${st.score}`;
    g.fillStyle = st.score > 0 ? '#86efac' : st.score < 0 ? '#fca5a5' : '#ffffff';
    g.font = '900 36px Pretendard, "Noto Sans KR", sans-serif';
    g.textAlign = 'left';
    g.fillText(scoreTxt, -68, wy + 1);

    // Flower badge with authentic blossom icon on right side of edge if seat has flowers
    if (st.flowers.length > 0) {
      g.fillStyle = 'rgba(244, 114, 182, 0.2)';
      g.beginPath();
      g.roundRect(54, wy - 16, 76, 32, 9);
      g.fill();
      const flIcon = st.flowers.length >= 4 ? flowerIconRedImg : flowerIconGoldImg;
      if (flIcon?.complete && flIcon.naturalWidth > 0) {
        g.drawImage(flIcon, 62, wy - 11, 22, 22);
        g.fillStyle = '#fef3c7';
        g.font = '800 21px Pretendard, "Noto Sans KR", sans-serif';
        g.textAlign = 'left';
        g.fillText(`×${st.flowers.length}`, 88, wy + 1);
      } else {
        g.fillStyle = '#fbcfe8';
        g.font = '800 21px Pretendard, "Noto Sans KR", sans-serif';
        g.textAlign = 'center';
        g.fillText(`×${st.flowers.length}`, 92, wy + 1);
      }
    }

    g.restore();
  }

  return cv;
}

function drawCenterConsole3D(
  ctx: CanvasRenderingContext2D,
  b: CameraBasis,
  consoleTex: HTMLCanvasElement,
): void {
  const half = 100;
  const zTop = 7;
  const pt = (x: number, y: number, z: number) => projectWithBasis(b, x, y, z);

  // Ground shadow
  drawRoundedQuadPath(
    ctx,
    pt(-half - 5, -half - 4, 0),
    pt(half + 5, -half - 4, 0),
    pt(half + 5, half + 8, 0),
    pt(-half - 5, half + 8, 0),
    0.1,
  );
  ctx.fillStyle = 'rgba(38, 28, 14, 0.25)';
  ctx.fill();

  const bBL = pt(-half, half, 0);
  const bBR = pt(half, half, 0);
  const tTL = pt(-half, -half, zTop);
  const tTR = pt(half, -half, zTop);
  const tBR = pt(half, half, zTop);
  const tBL = pt(-half, half, zTop);

  // Raised front bevel rim
  drawPolyPath(ctx, [bBL, bBR, tBR, tBL]);
  ctx.fillStyle = '#9c8668';
  ctx.fill();

  // Perspective-mapped console face
  ctx.save();
  drawRoundedQuadPath(ctx, tTL, tTR, tBR, tBL, 0.08);
  ctx.clip();
  drawTexturedQuad(ctx, consoleTex, tTL, tTR, tBR, tBL, 6);
  ctx.restore();

  // Crisp 3D vector inner frame
  const inH = 61.5;
  drawRoundedQuadPath(
    ctx,
    pt(-inH, -inH, zTop),
    pt(inH, -inH, zTop),
    pt(inH, inH, zTop),
    pt(-inH, inH, zTop),
    0.06,
  );
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.15)';
  ctx.lineWidth = 1.1;
  ctx.stroke();

  // Cel outer outline
  drawPolyPath(ctx, [tTL, tTR, tBR, bBR, bBL, tBL]);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(36, 28, 18, 0.72)';
  ctx.lineWidth = 1.6;
  ctx.stroke();
}

// ============================================================================
// Seat Sub-Renderers (Strict Back-to-Front Painter Order)
// ============================================================================

function getRiverTileWorldPos(dir: SeatDir, riverIdx: number): { x: number; y: number } {
  const safeIdx = Math.max(0, riverIdx);
  const row = Math.min(3, Math.floor(safeIdx / 6));
  const col = safeIdx < 24 ? safeIdx % 6 : 6 + (safeIdx - 24);
  const lx = -102 + col * 35.6 + 17.0;
  const baseY = dir === 'top' ? 106 : 103;
  const ly = baseY + row * 42.5 + 21.0;
  return seatToWorld(dir, lx, ly);
}

/** Order concealed hand so the single winning tile sits cleanly at the very end. */
function orderRevealedHandWithWinTile(
  hand: readonly number[],
  winTile: number | undefined,
): { tiles: number[]; winIdx: number } {
  if (winTile === undefined || hand.length === 0) {
    return { tiles: [...hand], winIdx: -1 };
  }
  const out = [...hand];
  const idx = out.lastIndexOf(winTile);
  if (idx >= 0) {
    out.splice(idx, 1);
    out.push(winTile);
    return { tiles: out, winIdx: out.length - 1 };
  }
  out.push(winTile);
  return { tiles: out, winIdx: out.length - 1 };
}

function getWinningHandTileWorldPos(dir: SeatDir, handLen: number): { x: number; y: number } {
  const count = Math.max(1, handLen);
  if (dir === 'bottom') {
    // Centered on the south 3D felt so the slammed winning tile aligns 1:1 with the 3D floor revealed hand!
    const step = 31.2;
    const totalW = (count - 1) * step + 14;
    const leftAnchor = -totalW * 0.5;
    const lx = leftAnchor + (count - 1) * step + 14;
    return seatToWorld('bottom', lx, 278);
  }
  const step = 29.2;
  const leftAnchor = -242 + step * 0.5;
  const lx = leftAnchor + (count - 1) * step + 12;
  return seatToWorld(dir, lx, 312);
}

interface PondWallBounds3D {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function computeVisiblePondBounds3D(
  b: CameraBasis,
  cssW: number,
  cssH: number,
  matEdge = 382,
): PondWallBounds3D {
  const solveY = (targetSy: number, loInit: number, hiInit: number) => {
    let lo = loInit;
    let hi = hiInit;
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) * 0.5;
      if (projectWithBasis(b, 0, mid, 2).sy < targetSy) lo = mid;
      else hi = mid;
    }
    return (lo + hi) * 0.5;
  };
  const minY = Math.max(-matEdge, solveY(4, -matEdge, 0));
  const maxY = Math.min(matEdge, solveY(cssH - 4, 0, matEdge));
  let loX = 0;
  let hiX = matEdge;
  for (let i = 0; i < 14; i++) {
    const mid = (loX + hiX) * 0.5;
    if (projectWithBasis(b, mid, 0, 2).sx < cssW - 4) loX = mid;
    else hiX = mid;
  }
  const halfX = Math.min(matEdge, (loX + hiX) * 0.5);
  return { minX: -halfX, maxX: halfX, minY, maxY };
}

function computePondWallReflections3D(
  ox: number,
  oy: number,
  rad: number,
  bnd: PondWallBounds3D,
): Array<{
  side: 'left' | 'right' | 'top' | 'bottom';
  mx: number;
  my: number;
  wallStart: { x: number; y: number };
  wallEnd: { x: number; y: number };
  penetration: number;
}> {
  const out: Array<{
    side: 'left' | 'right' | 'top' | 'bottom';
    mx: number;
    my: number;
    wallStart: { x: number; y: number };
    wallEnd: { x: number; y: number };
    penetration: number;
  }> = [];
  const walls: Array<{ side: 'left' | 'right' | 'top' | 'bottom'; dist: number }> = [
    { side: 'left', dist: ox - bnd.minX },
    { side: 'right', dist: bnd.maxX - ox },
    { side: 'top', dist: oy - bnd.minY },
    { side: 'bottom', dist: bnd.maxY - oy },
  ];
  for (const w of walls) {
    if (w.dist >= 0 && rad > w.dist) {
      const chordHalf = Math.sqrt(Math.max(0, rad * rad - w.dist * w.dist));
      const pen = rad - w.dist;
      if (w.side === 'left') {
        out.push({
          side: 'left',
          mx: 2 * bnd.minX - ox,
          my: oy,
          wallStart: { x: bnd.minX, y: Math.max(bnd.minY, oy - chordHalf) },
          wallEnd: { x: bnd.minX, y: Math.min(bnd.maxY, oy + chordHalf) },
          penetration: pen,
        });
      } else if (w.side === 'right') {
        out.push({
          side: 'right',
          mx: 2 * bnd.maxX - ox,
          my: oy,
          wallStart: { x: bnd.maxX, y: Math.max(bnd.minY, oy - chordHalf) },
          wallEnd: { x: bnd.maxX, y: Math.min(bnd.maxY, oy + chordHalf) },
          penetration: pen,
        });
      } else if (w.side === 'top') {
        out.push({
          side: 'top',
          mx: ox,
          my: 2 * bnd.minY - oy,
          wallStart: { x: Math.max(bnd.minX, ox - chordHalf), y: bnd.minY },
          wallEnd: { x: Math.min(bnd.maxX, ox + chordHalf), y: bnd.minY },
          penetration: pen,
        });
      } else {
        out.push({
          side: 'bottom',
          mx: ox,
          my: 2 * bnd.maxY - oy,
          wallStart: { x: Math.max(bnd.minX, ox - chordHalf), y: bnd.maxY },
          wallEnd: { x: Math.min(bnd.maxX, ox + chordHalf), y: bnd.maxY },
          penetration: pen,
        });
      }
    }
  }
  return out;
}

function draw3DFloorBloom(
  ctx: CanvasRenderingContext2D,
  b: CameraBasis,
  cx: number,
  cy: number,
  radiusWorld: number,
  innerCol: string,
  midCol: string,
  outerCol: string,
): void {
  const pC = projectWithBasis(b, cx, cy, 3);
  const pR = projectWithBasis(b, cx + radiusWorld, cy, 3);
  const pF = projectWithBasis(b, cx, cy + radiusWorld, 3);
  const rx = Math.max(8, Math.abs(pR.sx - pC.sx));
  const ry = Math.max(5, Math.abs(pF.sy - pC.sy));
  ctx.save();
  ctx.translate(pC.sx, pC.sy);
  ctx.scale(1, ry / rx);
  const grad = ctx.createRadialGradient(0, 0, rx * 0.04, 0, 0, rx);
  grad.addColorStop(0, innerCol);
  grad.addColorStop(0.42, midCol);
  grad.addColorStop(1, outerCol);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, rx, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawVolumetric3DColumn(
  ctx: CanvasRenderingContext2D,
  b: CameraBasis,
  cx: number,
  cy: number,
  progress: number,
  isRon: boolean,
  radiusW = 38,
  maxH = 215,
  tiltX = 0,
  tiltY = 0,
): void {
  if (progress <= 0 || progress >= 1) return;
  const alpha = progress < 0.16 ? progress / 0.16 : Math.pow(1 - (progress - 0.16) / 0.84, 1.55);
  const h = maxH * (0.28 + 0.72 * Math.sin(Math.min(1, progress * 1.4) * Math.PI * 0.5));
  const pBase = projectWithBasis(b, cx, cy, 4);
  const pTop = projectWithBasis(b, cx + tiltX * h, cy + tiltY * h, 4 + h);
  const halfW = radiusW * pBase.scale * (0.58 + progress * 0.65);

  const drawLayer = (wMul: number, aMul: number, c0: string, c1: string, c2: string) => {
    const grad = ctx.createLinearGradient(pBase.sx, pBase.sy, pTop.sx, pTop.sy);
    grad.addColorStop(0, c0);
    grad.addColorStop(0.4, c1);
    grad.addColorStop(1, c2);
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha * aMul));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(pBase.sx - halfW * wMul, pBase.sy);
    ctx.lineTo(pTop.sx - halfW * wMul * 1.38, pTop.sy);
    ctx.lineTo(pTop.sx + halfW * wMul * 1.38, pTop.sy);
    ctx.lineTo(pBase.sx + halfW * wMul, pBase.sy);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };

  if (isRon) {
    drawLayer(1.32, 0.72, 'rgba(249,115,22,0.85)', 'rgba(220,38,38,0.45)', 'rgba(220,38,38,0)');
    drawLayer(0.54, 0.96, 'rgba(255,253,235,0.98)', 'rgba(253,224,71,0.68)', 'rgba(251,146,60,0)');
  } else {
    drawLayer(1.38, 0.68, 'rgba(56,189,248,0.75)', 'rgba(14,165,233,0.36)', 'rgba(56,189,248,0)');
    drawLayer(0.52, 0.94, 'rgba(255,254,240,0.98)', 'rgba(253,224,71,0.64)', 'rgba(125,211,252,0)');
  }
}

function draw3DHelixRibbons(
  ctx: CanvasRenderingContext2D,
  b: CameraBasis,
  ox: number,
  oy: number,
  progress: number,
): void {
  if (progress <= 0 || progress >= 1) return;
  const alpha = progress < 0.15 ? progress / 0.15 : Math.pow(1 - (progress - 0.15) / 0.85, 1.3);
  const ribbons = 3;
  const steps = 26;
  const maxZ = 228 * Math.min(1, progress * 1.45);
  for (let r = 0; r < ribbons; r++) {
    const baseAng = (r * Math.PI * 2) / ribbons + progress * 4.4;
    ctx.save();
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const f = i / steps;
      const z = 5 + f * maxZ;
      const rad = 22 + f * 58 + progress * 24;
      const ang = baseAng + f * Math.PI * 2.15;
      const p = projectWithBasis(b, ox + Math.cos(ang) * rad, oy + Math.sin(ang) * rad, z);
      if (i === 0) ctx.moveTo(p.sx, p.sy);
      else ctx.lineTo(p.sx, p.sy);
    }
    ctx.strokeStyle =
      r % 2 === 0
        ? `rgba(125, 211, 252, ${(alpha * 0.52).toFixed(3)})`
        : `rgba(251, 191, 36, ${(alpha * 0.56).toFixed(3)})`;
    ctx.lineWidth = 6.2 * (1 - progress * 0.45);
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.strokeStyle = `rgba(255, 252, 232, ${(alpha * 0.88).toFixed(3)})`;
    ctx.lineWidth = 2.0 * (1 - progress * 0.35);
    ctx.stroke();
    ctx.restore();
  }
}

function draw3DFloorCracks(
  ctx: CanvasRenderingContext2D,
  b: CameraBasis,
  ox: number,
  oy: number,
  progress: number,
): void {
  if (progress <= 0 || progress >= 1) return;
  const grow = Math.min(1, progress * 4.2);
  const alpha = progress < 0.18 ? 1 : Math.pow(1 - (progress - 0.18) / 0.82, 1.4);
  const rays = 10;
  for (let i = 0; i < rays; i++) {
    const baseAngle = (i / rays) * Math.PI * 2 + 0.19;
    const rayLen = (115 + ((i * 53) % 75)) * grow;
    const segs = 5;
    ctx.save();
    ctx.beginPath();
    for (let s = 0; s <= segs; s++) {
      const f = s / segs;
      const jag = s === 0 || s === segs ? 0 : (((i * 19 + s * 37) % 13) - 6) * 2.4;
      const ang = baseAngle + jag * 0.014;
      const wx = ox + Math.cos(ang) * (rayLen * f);
      const wy = oy + Math.sin(ang) * (rayLen * f);
      const p = projectWithBasis(b, wx, wy, 3.2);
      if (s === 0) ctx.moveTo(p.sx, p.sy);
      else ctx.lineTo(p.sx, p.sy);
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = `rgba(239, 68, 68, ${(alpha * 0.65).toFixed(3)})`;
    ctx.lineWidth = 5.4;
    ctx.stroke();
    ctx.strokeStyle = `rgba(254, 240, 138, ${(alpha * 0.94).toFixed(3)})`;
    ctx.lineWidth = 2.0;
    ctx.stroke();
    ctx.restore();
  }
}

function draw3DBallisticSparks(
  ctx: CanvasRenderingContext2D,
  b: CameraBasis,
  ox: number,
  oy: number,
  elapsedSec: number,
  isRon: boolean,
): void {
  const count = isRon ? 36 : 24;
  const gravity = isRon ? 540 : 110;
  for (let i = 0; i < count; i++) {
    const h1 = ((i * 73 + 17) % 100) / 100;
    const h2 = ((i * 41 + 31) % 100) / 100;
    const h3 = ((i * 89 + 7) % 100) / 100;
    const delay = isRon ? (i % 4) * 0.065 + h3 * 0.05 : h3 * 0.14;
    const lt = elapsedSec - delay;
    const life = isRon ? 0.62 + h2 * 0.34 : 0.78 + h2 * 0.36;
    if (lt <= 0 || lt >= life) continue;

    const ang = (i / count) * Math.PI * 2 + h1 * 0.55;
    const spdXY = isRon ? 130 + h2 * 220 : 38 + h2 * 95;
    const spdZ = isRon ? 185 + h1 * 210 : 175 + h1 * 155;

    const sample = (tVal: number) => {
      const tt = Math.max(0, tVal);
      const swirl = isRon ? 0 : tt * 2.4;
      const x = ox + Math.cos(ang + swirl) * spdXY * tt;
      const y = oy + Math.sin(ang + swirl) * spdXY * tt;
      let z = 8 + spdZ * tt - 0.5 * gravity * tt * tt;
      if (z < 2.5) z = 2.5 + Math.abs(z - 2.5) * 0.42;
      return projectWithBasis(b, x, y, z);
    };

    const pHead = sample(lt);
    const pTail = sample(lt - (isRon ? 0.042 : 0.055));
    const fade = Math.pow(1 - lt / life, 1.35);

    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = isRon
      ? i % 3 === 0
        ? `rgba(255, 250, 224, ${(fade * 0.96).toFixed(3)})`
        : `rgba(251, 146, 60, ${(fade * 0.88).toFixed(3)})`
      : i % 2 === 0
        ? `rgba(254, 240, 138, ${(fade * 0.92).toFixed(3)})`
        : `rgba(125, 211, 252, ${(fade * 0.88).toFixed(3)})`;
    ctx.lineWidth = (isRon ? 2.8 : 2.3) * (0.45 + 0.55 * fade);
    ctx.beginPath();
    ctx.moveTo(pTail.sx, pTail.sy);
    ctx.lineTo(pHead.sx, pHead.sy);
    ctx.stroke();

    ctx.fillStyle = `rgba(255, 255, 245, ${(fade * 0.95).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(pHead.sx, pHead.sy, (isRon ? 2.1 : 1.8) * fade, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

function drawRiverForSeat(
  ctx: CanvasRenderingContext2D,
  cam: Camera,
  b: CameraBasis,
  backPal: TileBackPalette,
  snap: McrTableSnapshot,
  st: SeatSnapshot,
  dir: SeatDir,
  showTsumogiri: boolean,
  highlightTileId: number | null,
  ronGhostInfo: {
    loserSeat: number;
    showAsGhost: boolean;
    drawGhost: (tileOpts: Parameters<typeof drawLaidTile3D>[4]) => void;
  } | null,
): void {
  if (!st.river.length) return;
  const vis = st.river.filter((rv) => !rv.claimed);
  if (!vis.length) return;
  const rotQ = dir === 'bottom' ? 0 : dir === 'right' ? 3 : dir === 'top' ? 2 : 1;
  const isVertWorld = dir === 'bottom' || dir === 'top';

  const items: Array<{
    idx: number;
    x: number;
    y: number;
    tile: number;
    tsumogiri: boolean;
    isLast: boolean;
    isRonTile: boolean;
  }> = [];
  for (let i = 0; i < vis.length; i++) {
    const rv = vis[i];
    const wPos = getRiverTileWorldPos(dir, i);
    const isRonTile = Boolean(
      ronGhostInfo && ronGhostInfo.loserSeat === st.seat && i === vis.length - 1,
    );
    const isLast = snap.lastDiscarder === st.seat && i === vis.length - 1;
    items.push({
      idx: i,
      x: wPos.x,
      y: wPos.y,
      tile: rv.tile,
      tsumogiri: Boolean(rv.tsumogiri),
      isLast,
      isRonTile,
    });
  }

  items.sort((a, c) => {
    if (Math.abs(a.y - c.y) > 14) return a.y - c.y;
    return Math.abs(c.x) - Math.abs(a.x);
  });

  for (const it of items) {
    const isSame = highlightTileId !== null && it.tile === highlightTileId;
    if (it.isRonTile && ronGhostInfo?.showAsGhost) {
      // Offscreen-composited uniform translucent ghost tile (ZERO internal 3D polygon/skeleton bleed!)
      ronGhostInfo.drawGhost({
        cx: it.x,
        cy: it.y,
        zBase: 0,
        wx: isVertWorld ? 34 : 42.5,
        wy: isVertWorld ? 42.5 : 34,
        tz: 18,
        code: tileIdToCode(it.tile),
        rotQuarter: rotQ,
        dim: false,
        highlight: 'win',
        jitterDeg: 0,
        noShadow: true,
      });
      continue;
    }
    drawLaidTile3D(ctx, cam, b, backPal, {
      cx: it.x,
      cy: it.y,
      zBase: it.isRonTile ? 3 : 0,
      wx: isVertWorld ? 34 : 42.5,
      wy: isVertWorld ? 42.5 : 34,
      tz: 18,
      code: tileIdToCode(it.tile),
      rotQuarter: rotQ,
      dim: !it.isRonTile && showTsumogiri && it.tsumogiri,
      highlight: it.isRonTile ? 'win' : isSame ? 'same' : it.isLast ? 'last' : 'none',
      jitterDeg: it.isRonTile ? 0 : (((it.idx * 7) % 5) - 2) * 0.28,
    });
  }
}

function drawFlowersForSeat(
  ctx: CanvasRenderingContext2D,
  cam: Camera,
  b: CameraBasis,
  backPal: TileBackPalette,
  st: SeatSnapshot,
  dir: SeatDir,
): void {
  if (!st.flowers.length) return;
  const rotQ = dir === 'bottom' ? 0 : dir === 'right' ? 3 : dir === 'top' ? 2 : 1;
  const isVertWorld = dir === 'bottom' || dir === 'top';

  // Zero-collision paipu-review Kita pocket zone right beside each seat's river (supports up to 8 flowers in 2 rows of 4!)
  const items: Array<{ x: number; y: number; tile: number }> = [];
  for (let i = 0; i < st.flowers.length; i++) {
    const col = i % 4;
    const row = Math.floor(i / 4);
    const lx = 152 + col * 33.5;
    const ly = 156 + row * 45.0;
    const wPos = seatToWorld(dir, lx, ly);
    items.push({ x: wPos.x, y: wPos.y, tile: st.flowers[i] });
  }

  items.sort((a, c) => {
    if (Math.abs(a.y - c.y) > 4) return a.y - c.y;
    return Math.abs(c.x) - Math.abs(a.x);
  });

  for (const it of items) {
    drawLaidTile3D(ctx, cam, b, backPal, {
      cx: it.x,
      cy: it.y,
      zBase: 0,
      wx: isVertWorld ? 32 : 43,
      wy: isVertWorld ? 43 : 32,
      tz: 19,
      code: tileIdToCode(it.tile),
      rotQuarter: rotQ,
      highlight: 'flower',
    });
  }
}

interface ComputedMeldTileSlot {
  meldIdx: number;
  isStackedFourth: boolean;
  isCalledSlot: boolean;
  x: number;
  y: number;
  zBase: number;
  wx: number;
  wy: number;
  rotQ: number;
  tileId: number;
  code: string;
  isBack: boolean;
  highlight: 'none' | 'same' | 'win';
}

function computeMeldTileSlots(
  st: SeatSnapshot,
  dir: SeatDir,
  isRoundOver: boolean,
  highlightTileId: number | null,
  ankanRevealElapsedMs: number | null,
): ComputedMeldTileSlot[] {
  if (!st.melds.length) return [];
  const rotQ = dir === 'bottom' ? 0 : dir === 'right' ? 3 : dir === 'top' ? 2 : 1;
  const isVertWorld = dir === 'bottom' || dir === 'top';

  const list: ComputedMeldTileSlot[] = [];
  const isBottom = dir === 'bottom';
  let cursorRight = isBottom ? 348 : 272;
  const lyBase = 308;
  const baseTileW = isBottom ? 31 : 29;
  const baseTileL = isBottom ? 41 : 39;

  for (let meldIdx = 0; meldIdx < st.melds.length; meldIdx++) {
    const m = st.melds[meldIdx];
    // Arrange Chi so calledTile is ALWAYS at index 0 (leftmost sideways, MCR 3.6.5 & paipu-review!)
    let orderedTiles = [...m.tiles];
    if (m.type === 'chi' && m.calledTile >= 0) {
      const ci = orderedTiles.indexOf(m.calledTile);
      if (ci > 0) {
        orderedTiles.splice(ci, 1);
        orderedTiles.unshift(m.calledTile);
      }
    }

    const relFrom = ((m.fromSeat - st.seat) % 4 + 4) % 4;

    if (m.type === 'shominkan' && orderedTiles.length === 4) {
      // paipu-review Added Kong (가깡): 3 base tiles + 4th sideways tile stacked directly behind/above the sideways tile!
      const sideIdx = relFrom === 1 ? 2 : relFrom === 2 ? 1 : 0;
      for (let i = 2; i >= 0; i--) {
        const isSide = i === sideIdx;
        const localW = isSide ? baseTileL : baseTileW;
        const localL = isSide ? baseTileW : baseTileL;
        const lx = cursorRight - localW * 0.5;
        const ly = lyBase + (isSide ? (baseTileL - baseTileW) * 0.5 : 0);
        cursorRight -= localW + 1.2;

        const wPos = seatToWorld(dir, lx, ly);
        const tid = orderedTiles[i];
        const isSame = highlightTileId !== null && tid === highlightTileId;
        list.push({
          meldIdx,
          isStackedFourth: false,
          isCalledSlot: isSide,
          x: wPos.x,
          y: wPos.y,
          zBase: 0,
          wx: isVertWorld ? localW : localL,
          wy: isVertWorld ? localL : localW,
          rotQ: (rotQ + (isSide ? 3 : 0)) % 4,
          tileId: tid,
          code: tid >= 0 ? tileIdToCode(tid) : 'back',
          isBack: false,
          highlight: isSame ? 'same' : 'none',
        });

        if (isSide) {
          // Stacked 4th sideways tile right above/behind the sideways called tile
          const lyStack = ly - baseTileW - 1.2;
          const wStack = seatToWorld(dir, lx, lyStack);
          const tid4 = orderedTiles[3];
          const isSame4 = highlightTileId !== null && tid4 === highlightTileId;
          list.push({
            meldIdx,
            isStackedFourth: true,
            isCalledSlot: false,
            x: wStack.x,
            y: wStack.y,
            zBase: 0,
            wx: isVertWorld ? localW : localL,
            wy: isVertWorld ? localL : localW,
            rotQ: (rotQ + 3) % 4,
            tileId: tid4,
            code: tid4 >= 0 ? tileIdToCode(tid4) : 'back',
            isBack: false,
            highlight: isSame4 ? 'same' : 'none',
          });
        }
      }
      cursorRight -= 8;
      continue;
    }

    const n = orderedTiles.length;
    const sideIdx =
      m.type === 'ankan'
        ? -1
        : m.type === 'chi'
          ? 0
          : relFrom === 1
            ? n - 1
            : relFrom === 2
              ? 1
              : 0;

    for (let i = n - 1; i >= 0; i--) {
      // MCR 3.6.8(2) Ankan (암공): ALL 4 tiles stay face-down during play; flip face-up sequentially on Hu / Ryukyoku!
      let isBack = false;
      let zLift = 0;
      let hi: 'none' | 'same' | 'win' = 'none';
      if (m.type === 'ankan') {
        if (!isRoundOver || orderedTiles[i] < 0) {
          isBack = true;
        } else if (ankanRevealElapsedMs !== null) {
          const tileDelay = i * 75;
          const tp = (ankanRevealElapsedMs - tileDelay) / 360;
          if (tp < 0.42) {
            isBack = true;
            zLift = tp > 0 ? Math.sin((tp / 0.42) * Math.PI * 0.5) * 24 : 0;
          } else if (tp < 1) {
            isBack = false;
            const drop = (tp - 0.42) / 0.58;
            zLift = (1 - drop) * (1 - drop) * 24;
            hi = 'win';
          } else {
            isBack = false;
          }
        }
      }

      const isSide = !isBack && i === sideIdx && m.type !== 'ankan';
      const localW = isSide ? baseTileL : baseTileW;
      const localL = isSide ? baseTileW : baseTileL;
      const lx = cursorRight - localW * 0.5;
      const ly = lyBase + (isSide ? (baseTileL - baseTileW) * 0.5 : 0);
      cursorRight -= localW + 1.2;
      const wPos = seatToWorld(dir, lx, ly);
      const tid = orderedTiles[i];
      const isSame = !isBack && highlightTileId !== null && tid === highlightTileId;
      list.push({
        meldIdx,
        isStackedFourth: false,
        isCalledSlot: m.type !== 'ankan' && i === sideIdx,
        x: wPos.x,
        y: wPos.y,
        zBase: zLift,
        wx: isVertWorld ? localW : localL,
        wy: isVertWorld ? localL : localW,
        rotQ: (rotQ + (isSide ? 3 : 0)) % 4,
        tileId: tid,
        code: tid >= 0 ? tileIdToCode(tid) : 'back',
        isBack,
        highlight: isSame ? 'same' : hi,
      });
    }
    cursorRight -= 8;
  }

  return list;
}

function drawMeldsForSeat(
  ctx: CanvasRenderingContext2D,
  cam: Camera,
  b: CameraBasis,
  backPal: TileBackPalette,
  snap: McrTableSnapshot,
  st: SeatSnapshot,
  dir: SeatDir,
  highlightTileId: number | null,
  ankanRevealElapsedMs: number | null,
  skipMeldFilter?: { meldIdx: number; onlyStackedFourth?: boolean } | null,
): void {
  if (!st.melds.length) return;
  const isRoundOver = snap.phase === 'round_end' || snap.phase === 'match_end';
  let list = computeMeldTileSlots(st, dir, isRoundOver, highlightTileId, ankanRevealElapsedMs);
  if (skipMeldFilter) {
    list = list.filter((it) => {
      if (it.meldIdx !== skipMeldFilter.meldIdx) return true;
      if (skipMeldFilter.onlyStackedFourth) return !it.isStackedFourth;
      return false;
    });
  }

  list.sort((a, c) => {
    if (Math.abs(a.y - c.y) > 14) return a.y - c.y;
    return Math.abs(c.x) - Math.abs(a.x);
  });

  for (const it of list) {
    drawLaidTile3D(ctx, cam, b, backPal, {
      cx: it.x,
      cy: it.y,
      zBase: it.zBase,
      wx: it.wx,
      wy: it.wy,
      tz: 19,
      code: it.code,
      rotQuarter: it.rotQ,
      isBack: it.isBack,
      highlight: it.highlight,
    });
  }
}

function drawHandForSeat(
  ctx: CanvasRenderingContext2D,
  cam: Camera,
  b: CameraBasis,
  backPal: TileBackPalette,
  snap: McrTableSnapshot,
  st: SeatSnapshot,
  dir: SeatDir,
  hideWinnerTile = false,
  handReveal?: { dir: SeatDir; elapsedMs: number; delayMs: number; tileStaggerMs: number; flipDurMs: number } | null,
): void {
  const isWinner = snap.settlement?.kind === 'hu' && snap.settlement.winnerSeat === st.seat;
  // Self hand stays as interactive 2D foreground tiles during normal play,
  // EXCEPT when self wins (`Hu`): lay the winning hand face-up onto the 3D tabletop floor (`도패`)!
  if (dir === 'bottom' && !isWinner) return;

  const isBottomWin = dir === 'bottom' && isWinner;
  const step = isBottomWin ? 31.2 : 29.2;
  // Opponent hands are populated ONLY when revealed (round_end / match_end / paipu '손패 표시' ON)
  const revealed = isBottomWin || st.hand !== null;
  const ly = isBottomWin ? 278 : revealed ? 312 : 310;

  if (revealed && (st.hand || isBottomWin)) {
    const rotQ = dir === 'bottom' ? 0 : dir === 'right' ? 3 : dir === 'top' ? 2 : 1;
    const isVert = dir === 'top' || dir === 'bottom';
    const winnerFullHand =
      isWinner && snap.settlement?.revealedHands?.[st.seat]?.length
        ? snap.settlement.revealedHands[st.seat]
        : (st.hand ?? []);
    const ordered = isWinner
      ? orderRevealedHandWithWinTile(winnerFullHand, snap.settlement?.winningTile)
      : { tiles: st.hand ?? [], winIdx: -1 };
    const totalW = (Math.max(1, ordered.tiles.length) - 1) * step + (ordered.winIdx >= 0 ? 14 : 0);
    const leftAnchor = isBottomWin ? -totalW * 0.5 : -242 + step * 0.5;
    const isAnimatingReveal = Boolean(handReveal && handReveal.dir === dir);

    const items = ordered.tiles
      .map((t, i) => {
        const isWin = i === ordered.winIdx;
        const lx = leftAnchor + i * step + (isWin ? (isBottomWin ? 14 : 12) : 0);
        const w = seatToWorld(dir, lx, ly);
        return { x: w.x, y: w.y, tile: t, isWin, idx: i };
      })
      .filter((it) => !(hideWinnerTile && it.isWin));
    items.sort((a, c) => (Math.abs(a.y - c.y) > 4 ? a.y - c.y : Math.abs(c.x) - Math.abs(a.x)));

    for (const it of items) {
      let zLift = it.isWin ? 2 : 0;
      let jitterDeg = 0;

      if (isAnimatingReveal && handReveal && !it.isWin) {
        const tileStart = handReveal.delayMs + it.idx * handReveal.tileStaggerMs;
        const localE = handReveal.elapsedMs - tileStart;
        if (localE < 0) {
          if (dir !== 'bottom') {
            drawStandingOpponentTile3D(ctx, cam, b, backPal, dir, it.x, it.y);
          }
          continue;
        }
        const p = Math.min(1, localE / Math.max(1, handReveal.flipDurMs));
        const ease = 1 - Math.pow(1 - p, 2.8);
        zLift = (1 - ease) * 18;
        jitterDeg = (1 - ease) * (it.idx % 2 === 0 ? -6 : 6);
      }

      drawLaidTile3D(ctx, cam, b, backPal, {
        cx: it.x,
        cy: it.y,
        zBase: zLift,
        wx: isVert ? (isBottomWin ? 30.2 : 28.2) : 39.5,
        wy: isVert ? (isBottomWin ? 41.5 : 39.5) : 28.2,
        tz: 18,
        code: tileIdToCode(it.tile),
        rotQuarter: rotQ,
        highlight: it.isWin ? 'win' : 'none',
        jitterDeg,
      });
    }
    return;
  }

  if (dir === 'bottom') return;
  const leftAnchor = -242 + step * 0.5;
  const slots: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < st.concealedCount; i++) {
    const isDr = st.hasDrawn && i === st.concealedCount - 1;
    const lx = leftAnchor + i * step + (isDr ? 11 : 0);
    slots.push(seatToWorld(dir, lx, ly));
  }
  slots.sort((a, c) => (Math.abs(a.y - c.y) > 4 ? a.y - c.y : Math.abs(c.x) - Math.abs(a.x)));
  for (const sPos of slots) {
    drawStandingOpponentTile3D(ctx, cam, b, backPal, dir, sPos.x, sPos.y);
  }
}

// ============================================================================
// Main McrTable3DRenderer
// ============================================================================

function parseHexRgb(hex: string): [number, number, number] | null {
  const m = String(hex || '').trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${[clamp(r), clamp(g), clamp(b)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

export function buildCustomMatPalette(hexColor: string): TableMatPalette {
  const rgb = parseHexRgb(hexColor);
  if (!rgb) return TABLE_MAT_THEMES.beige;
  const [r, g, b] = rgb;
  const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  const isDarkMat = luma < 0.62;
  const mix = (t: number, tr: number, tg: number, tb: number) =>
    rgbToHex(r + (tr - r) * t, g + (tg - g) * t, b + (tb - b) * t);
  return {
    id: 'beige',
    label: '커스텀',
    swatch: rgbToHex(r, g, b),
    isDarkMat,
    woodTop: isDarkMat ? mix(0.45, 212, 206, 198) : mix(0.42, 118, 92, 62),
    woodMid: isDarkMat ? mix(0.55, 232, 226, 218) : mix(0.35, 146, 114, 78),
    woodBot: isDarkMat ? mix(0.4, 186, 178, 168) : mix(0.5, 96, 72, 48),
    matCenter: mix(0.16, 255, 255, 255),
    matMid: rgbToHex(r, g, b),
    matEdge: mix(0.24, 0, 0, 0),
    matBorder: isDarkMat ? 'rgba(12, 18, 30, 0.58)' : 'rgba(72, 54, 30, 0.48)',
    diagLine: isDarkMat ? 'rgba(255, 255, 255, 0.1)' : 'rgba(90, 74, 52, 0.12)',
  };
}

export function resolveMatTheme(id?: string, customHex?: string): TableMatPalette {
  if (customHex && parseHexRgb(customHex)) return buildCustomMatPalette(customHex);
  if (id && id in TABLE_MAT_THEMES) return TABLE_MAT_THEMES[id as TableMatThemeId];
  return TABLE_MAT_THEMES.beige;
}

export function buildCustomTileBackPalette(hexColor: string): TileBackPalette {
  const rgb = parseHexRgb(hexColor);
  if (!rgb) return TILE_BACK_THEMES.amber;
  const [r, g, b] = rgb;
  const mix = (t: number, tr: number, tg: number, tb: number) =>
    rgbToHex(r + (tr - r) * t, g + (tg - g) * t, b + (tb - b) * t);
  const mid = rgbToHex(r, g, b);
  return {
    id: 'amber',
    label: '커스텀',
    swatch: mid,
    light: mix(0.24, 255, 255, 255),
    mid,
    dark: mix(0.28, 0, 0, 0),
    deep: mix(0.44, 0, 0, 0),
    ridge: mix(0.34, 255, 255, 255),
    stroke: mix(0.5, 0, 0, 0),
  };
}

export function resolveTileBackTheme(id?: string, customHex?: string): TileBackPalette {
  if (customHex && parseHexRgb(customHex)) return buildCustomTileBackPalette(customHex);
  if (id && id in TILE_BACK_THEMES) return TILE_BACK_THEMES[id as TileBackThemeId];
  return TILE_BACK_THEMES.amber;
}

export interface Table2DSurroundStyle {
  background: string;
  inner: string;
  swatch: string;
  outer: string;
  borderColor: string;
  isDarkSurround: boolean;
}

/**
 * Harmonious outer table surround backdrop (2D stage frame & 3D outer frame),
 * ported directly from paipu-review's `resolve2DTableSurround`:
 * - Auto mode (`customSurroundColor` empty): derives a calm surround from active mat/image
 *   harmonized with Dark Mode vs Light Mode.
 * - Manual mode (`customSurroundColor` `#rrggbb`): uses chosen color with soft vignette.
 */
export function resolve2DTableSurround(opts: {
  matTheme?: string;
  customMatColor?: string;
  imageDominantColor?: string;
  darkTheme: boolean;
  customSurroundColor?: string;
}): Table2DSurroundStyle {
  const mixRgb = (
    a: [number, number, number],
    b: [number, number, number],
    t: number,
  ): string => rgbToHex(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t);

  const manualRgb = opts.customSurroundColor ? parseHexRgb(opts.customSurroundColor) : null;
  if (manualRgb) {
    const luma = (0.299 * manualRgb[0] + 0.587 * manualRgb[1] + 0.114 * manualRgb[2]) / 255;
    const isDark = luma < 0.52;
    const inner = mixRgb(manualRgb, [255, 255, 255], isDark ? 0.08 : 0.1);
    const mid = rgbToHex(manualRgb[0], manualRgb[1], manualRgb[2]);
    const outer = mixRgb(manualRgb, isDark ? [6, 9, 15] : [36, 30, 22], isDark ? 0.22 : 0.14);
    return {
      background: `radial-gradient(ellipse at 50% 44%, ${inner} 0%, ${mid} 60%, ${outer} 100%)`,
      inner,
      swatch: mid,
      outer,
      borderColor: isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(54, 42, 26, 0.18)',
      isDarkSurround: isDark,
    };
  }

  const pal = resolveMatTheme(opts.matTheme, opts.customMatColor);
  const srcRgb =
    (opts.imageDominantColor ? parseHexRgb(opts.imageDominantColor) : null) ||
    parseHexRgb(pal.matMid) ||
    [240, 230, 211];
  const srcLuma = (0.299 * srcRgb[0] + 0.587 * srcRgb[1] + 0.114 * srcRgb[2]) / 255;

  if (opts.darkTheme) {
    const scale = srcLuma > 0.36 ? 0.36 / srcLuma : 1;
    const tinted: [number, number, number] = [srcRgb[0] * scale, srcRgb[1] * scale, srcRgb[2] * scale];
    const inner = mixRgb([22, 26, 35], tinted, 0.44);
    const mid = mixRgb([15, 19, 27], tinted, 0.36);
    const outer = mixRgb([10, 13, 19], tinted, 0.26);
    return {
      background: `radial-gradient(ellipse at 50% 44%, ${inner} 0%, ${mid} 60%, ${outer} 100%)`,
      inner,
      swatch: mid,
      outer,
      borderColor: 'rgba(255, 255, 255, 0.13)',
      isDarkSurround: true,
    };
  }

  const isSourceLight = srcLuma >= 0.62;
  const inner = isSourceLight
    ? mixRgb([238, 235, 228], srcRgb, 0.36)
    : mixRgb([238, 241, 246], srcRgb, 0.16);
  const mid = isSourceLight
    ? mixRgb([226, 220, 208], srcRgb, 0.42)
    : mixRgb([226, 232, 240], srcRgb, 0.21);
  const outer = isSourceLight
    ? mixRgb([212, 203, 187], srcRgb, 0.46)
    : mixRgb([213, 221, 232], srcRgb, 0.25);
  return {
    background: `radial-gradient(ellipse at 50% 44%, ${inner} 0%, ${mid} 60%, ${outer} 100%)`,
    inner,
    swatch: mid,
    outer,
    borderColor: 'rgba(58, 46, 30, 0.16)',
    isDarkSurround: false,
  };
}

const customMatImgCache = new Map<string, HTMLCanvasElement>();
const customMatImgPending = new Set<string>();

function getCustomMatImageCanvas(src: string | undefined): HTMLCanvasElement | null {
  if (!src || typeof document === 'undefined') return null;
  const hit = customMatImgCache.get(src);
  if (hit) return hit;
  if (customMatImgPending.has(src)) return null;
  customMatImgPending.add(src);
  const img = new Image();
  img.onload = () => {
    const cv = document.createElement('canvas');
    cv.width = 768;
    cv.height = 768;
    const g = cv.getContext('2d');
    if (g && img.naturalWidth > 0 && img.naturalHeight > 0) {
      const scale = Math.max(768 / img.naturalWidth, 768 / img.naturalHeight);
      const dw = img.naturalWidth * scale;
      const dh = img.naturalHeight * scale;
      g.drawImage(img, (768 - dw) / 2, (768 - dh) / 2, dw, dh);
    }
    customMatImgCache.set(src, cv);
    customMatImgPending.delete(src);
    notifyTexListeners();
  };
  img.onerror = () => customMatImgPending.delete(src);
  img.src = src;
  return null;
}

let feltGrainPatternCanvas: HTMLCanvasElement | null = null;

/** Subtle procedural woven baize/felt micro-texture cached once (paipu-review tactile tabletop feel). */
function getFeltGrainPatternCanvas(): HTMLCanvasElement | null {
  if (feltGrainPatternCanvas) return feltGrainPatternCanvas;
  if (typeof document === 'undefined') return null;
  const cv = document.createElement('canvas');
  cv.width = 64;
  cv.height = 64;
  const g = cv.getContext('2d');
  if (!g) return null;
  const img = g.createImageData(64, 64);
  const d = img.data;
  // Deterministic fine woven cross-hatch + subtle wool grain
  let seed = 0x51a7c3d9;
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const noise = ((seed >>> 24) / 255 - 0.5) * 26;
      const weave = ((x + y) % 2 === 0 ? 5 : -5) + (y % 4 === 0 ? 3 : 0);
      const val = Math.max(0, Math.min(255, Math.round(128 + noise + weave)));
      const off = (y * 64 + x) * 4;
      d[off] = val;
      d[off + 1] = val;
      d[off + 2] = val;
      d[off + 3] = 22;
    }
  }
  g.putImageData(img, 0, 0);
  feltGrainPatternCanvas = cv;
  return cv;
}

export interface HoraFxOriginOptions {
  loserSeatRel?: number;
  loserRiverIdx?: number;
  isRobbingKong?: boolean;
  winnerHandLen?: number;
  winningTile?: number;
  /** Optional viewport-relative clientX of the viewer's winning hand tile for exact 3D self-Tsumo alignment */
  selfWinTileClientX?: number;
}

export class McrTable3DRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private matTheme: TableMatPalette = TABLE_MAT_THEMES.beige;
  private backTheme: TileBackPalette = TILE_BACK_THEMES.amber;
  private customMatImageUrl = '';
  private customSurroundColor = '';
  private customMatImageAvgColor = '';
  private darkTheme = true;
  private showTsumogiri = true;
  private highlightTileId: number | null = null;
  private lastSnap: McrTableSnapshot | null = null;
  private rafId: number | null = null;
  private horaFx: {
    kind: 'tsumo' | 'ron';
    ox: number;
    oy: number;
    startedAt: number;
    durationMs: number;
    ronWinTarget?: { dir: SeatDir; riverIdx: number };
  } | null = null;
  private impactShakeAt = 0;
  private ronClaimFlight: {
    fromDir: SeatDir;
    toDir: SeatDir;
    fromX: number;
    fromY: number;
    toX: number;
    toY: number;
    tile: number;
    startedAt: number;
    takeoffDelayMs: number;
    flightDurationMs: number;
    landRingFired: boolean;
  } | null = null;
  private tsumoSlamAnim: {
    dir: SeatDir;
    x: number;
    y: number;
    tile: number;
    startedAt: number;
    durationMs: number;
    impactFired: boolean;
  } | null = null;
  private handRevealAnim: {
    dir: SeatDir;
    startedAt: number;
    delayMs: number;
    tileStaggerMs: number;
    flipDurMs: number;
  } | null = null;
  private ghostScratchCanvas: HTMLCanvasElement | null = null;
  private ankanRevealAnim: { startedAt: number; durationMs: number } | null = null;
  private flightAnim: {
    dir: SeatDir;
    tile: number;
    riverIdx: number;
    fromX: number;
    fromY: number;
    toX: number;
    toY: number;
    startedAt: number;
    durationMs: number;
  } | null = null;
  private flowerFlightAnim: {
    dir: SeatDir;
    tile: number;
    flowerIdx: number;
    fromX: number;
    fromY: number;
    toX: number;
    toY: number;
    startedAt: number;
    durationMs: number;
    impactRingFired: boolean;
  } | null = null;
  private meldFlightAnim: {
    dir: SeatDir;
    meldIdx: number;
    onlyStackedFourth: boolean;
    kind: 'chi' | 'pon' | 'kan';
    pieces: Array<{
      fromX: number;
      fromY: number;
      toX: number;
      toY: number;
      wx: number;
      wy: number;
      fromRotQ: number;
      toRotQ: number;
      code: string;
      isBack: boolean;
      isCalled: boolean;
      peakZ: number;
      delayMs: number;
    }>;
    impactX: number;
    impactY: number;
    startedAt: number;
    durationMs: number;
    impactRingFired: boolean;
  } | null = null;
  private slamRing: {
    x: number;
    y: number;
    color: string;
    startedAt: number;
    durationMs: number;
  } | null = null;
  private cachedBackdropKey = '';
  private cachedBackdropCanvas: HTMLCanvasElement | null = null;
  private cachedConsoleKey = '';
  private cachedConsoleTex: HTMLCanvasElement | null = null;
  private onTexLoaded: () => void;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false }) || canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas context unavailable');
    this.ctx = ctx;
    preloadAllTextures();
    this.onTexLoaded = () => {
      this.cachedBackdropKey = '';
      this.cachedConsoleKey = '';
      this.scheduleFrame();
    };
    texListeners.add(this.onTexLoaded);
  }

  private lastThemeSignature = '';

  setThemes(
    mat: TableMatThemeId,
    back: TileBackThemeId,
    customMatHex?: string,
    customBackHex?: string,
    customMatImageUrl?: string,
    customSurroundColor?: string,
    customMatImageAvgColor?: string,
    darkTheme?: boolean,
  ): void {
    const sig = [
      mat,
      back,
      customMatHex || '',
      customBackHex || '',
      customMatImageUrl ? `${customMatImageUrl.length}:${customMatImageUrl.slice(-18)}` : '',
      customSurroundColor || '',
      customMatImageAvgColor || '',
      darkTheme ? '1' : '0',
    ].join('|');
    if (sig === this.lastThemeSignature) return;
    this.lastThemeSignature = sig;
    this.matTheme = customMatHex ? buildCustomMatPalette(customMatHex) : (TABLE_MAT_THEMES[mat] ?? TABLE_MAT_THEMES.beige);
    this.backTheme = customBackHex ? buildCustomTileBackPalette(customBackHex) : (TILE_BACK_THEMES[back] ?? TILE_BACK_THEMES.amber);
    this.customMatImageUrl = customMatImageUrl || '';
    this.customSurroundColor = customSurroundColor || '';
    this.customMatImageAvgColor = customMatImageAvgColor || '';
    if (darkTheme !== undefined) this.darkTheme = darkTheme;
    this.cachedBackdropKey = '';
    if (this.lastSnap) this.render(this.lastSnap);
  }

  setVisualOptions(opts: { showTsumogiri?: boolean; highlightTileId?: number | null }): void {
    let changed = false;
    if (opts.showTsumogiri !== undefined && opts.showTsumogiri !== this.showTsumogiri) {
      this.showTsumogiri = opts.showTsumogiri;
      changed = true;
    }
    if (opts.highlightTileId !== undefined && opts.highlightTileId !== this.highlightTileId) {
      this.highlightTileId = opts.highlightTileId;
      changed = true;
    }
    if (changed && this.lastSnap) this.render(this.lastSnap);
  }

  triggerHoraFx(kind: 'tsumo' | 'ron' = 'tsumo', seatRel = 0, opts?: HoraFxOriginOptions): void {
    const dirs: SeatDir[] = ['bottom', 'right', 'top', 'left'];
    const winDir = dirs[((seatRel % 4) + 4) % 4];
    const winTargetPos = getWinningHandTileWorldPos(winDir, opts?.winnerHandLen ?? 14);
    let origin = winTargetPos;
    let ronWinTarget: { dir: SeatDir; riverIdx: number } | undefined;
    this.ronClaimFlight = null;
    this.tsumoSlamAnim = null;
    const nowMs = performance.now();

    if (kind === 'ron' && opts?.loserSeatRel !== undefined) {
      const loserDir = dirs[((opts.loserSeatRel % 4) + 4) % 4];
      if (opts.isRobbingKong) {
        origin = seatToWorld(loserDir, 224, 308);
      } else if (opts.loserRiverIdx !== undefined && opts.loserRiverIdx >= 0) {
        origin = getRiverTileWorldPos(loserDir, opts.loserRiverIdx);
        ronWinTarget = { dir: loserDir, riverIdx: opts.loserRiverIdx };
      } else {
        origin = seatToWorld(loserDir, 0, 155);
      }

      if (opts.winningTile !== undefined && opts.winningTile >= 0) {
        this.ronClaimFlight = {
          fromDir: loserDir,
          toDir: winDir,
          fromX: origin.x,
          fromY: origin.y,
          toX: winTargetPos.x,
          toY: winTargetPos.y,
          tile: opts.winningTile,
          startedAt: nowMs,
          takeoffDelayMs: 240,
          flightDurationMs: 380,
          landRingFired: false,
        };
      }
      this.handRevealAnim = {
        dir: winDir,
        startedAt: nowMs,
        delayMs: 630,
        tileStaggerMs: 26,
        flipDurMs: 165,
      };
    } else {
      // Physical 3D Tsumo winning-tile high-drop SLAM ("쾅!!") right onto the 3D tabletop floor!
      if (opts?.winningTile !== undefined && opts.winningTile >= 0) {
        this.tsumoSlamAnim = {
          dir: winDir,
          x: winTargetPos.x,
          y: winTargetPos.y,
          tile: opts.winningTile,
          startedAt: nowMs,
          durationMs: 350,
          impactFired: false,
        };
      }
      this.handRevealAnim = {
        dir: winDir,
        startedAt: nowMs,
        delayMs: 340,
        tileStaggerMs: 26,
        flipDurMs: 165,
      };
    }

    this.impactShakeAt = kind === 'ron' ? nowMs : 0;
    this.horaFx = {
      kind,
      ox: origin.x,
      oy: origin.y,
      startedAt: nowMs,
      durationMs: 2100,
      ronWinTarget,
    };
    this.scheduleFrame();
  }

  /** Trigger sequential 3D Z-axis flip-open animation for MCR Ankan (암공) verification on Hu / Ryukyoku */
  triggerAnkanRevealFx(): void {
    this.ankanRevealAnim = { startedAt: performance.now(), durationMs: 760 };
    this.scheduleFrame();
  }

  triggerDiscardFlight(seatRel: number, riverIdx: number, tile: number): void {
    const dirs: SeatDir[] = ['bottom', 'right', 'top', 'left'];
    const dir = dirs[((seatRel % 4) + 4) % 4];
    const row = Math.min(3, Math.floor(riverIdx / 6));
    const col = riverIdx < 24 ? riverIdx % 6 : 6 + (riverIdx - 24);
    const baseY = dir === 'top' ? 106 : 103;
    const toW = seatToWorld(dir, -102 + col * 35.6 + 17.0, baseY + row * 42.5 + 21.0);
    const fromW = seatToWorld(dir, 0, 295);
    this.flightAnim = {
      dir,
      tile,
      riverIdx,
      fromX: fromW.x,
      fromY: fromW.y,
      toX: toW.x,
      toY: toW.y,
      startedAt: performance.now(),
      durationMs: 220,
    };
    this.scheduleFrame();
  }

  /** Juicy high-arc -> steep slam ("팍!") flight for Flower Replacement directly into the exact Kita/Flower slot */
  triggerFlowerFlight(seatRel: number, flowerIdx: number, tile: number): void {
    const dirs: SeatDir[] = ['bottom', 'right', 'top', 'left'];
    const dir = dirs[((seatRel % 4) + 4) % 4];
    const safeIdx = Math.max(0, flowerIdx);
    const col = safeIdx % 4;
    const row = Math.floor(safeIdx / 4);
    const lx = 152 + col * 33.5;
    const ly = 156 + row * 45.0;
    const toW = seatToWorld(dir, lx, ly);
    const fromW = seatToWorld(dir, 56, 298);
    this.flowerFlightAnim = {
      dir,
      tile,
      flowerIdx: safeIdx,
      fromX: fromW.x,
      fromY: fromW.y,
      toX: toW.x,
      toY: toW.y,
      startedAt: performance.now(),
      durationMs: 215,
      impactRingFired: false,
    };
    this.scheduleFrame();
  }

  /**
   * Authentic paipu-review style 3D meld gathering flight:
   *  - Called tile lifts off from the discarder's exact river position in a high parabolic arc
   *    and lands sideways in the claimer's meld corner.
   *  - Consumed hand tiles (or added shominkan / ankan tiles) sweep out simultaneously from the
   *    claimer's hand rail and slam cleanly into their exact meld slots, triggering a pond-ripple ring!
   */
  triggerMeldFlight(opts: {
    seatRel: number;
    seatSnapshot: SeatSnapshot;
    meldIdx: number;
    kind: 'chi' | 'pon' | 'kan';
    fromSeatRel?: number;
    fromRiverIdx?: number;
    onlyStackedFourth?: boolean;
  }): void {
    const dirs: SeatDir[] = ['bottom', 'right', 'top', 'left'];
    const dir = dirs[((opts.seatRel % 4) + 4) % 4];
    const allSlots = computeMeldTileSlots(opts.seatSnapshot, dir, false, null, null);
    const targetSlots = allSlots.filter(
      (s) => s.meldIdx === opts.meldIdx && (!opts.onlyStackedFourth || s.isStackedFourth),
    );
    if (targetSlots.length === 0) {
      this.triggerSlamRing(opts.seatRel, opts.kind);
      return;
    }

    const fromDir =
      opts.fromSeatRel !== undefined ? dirs[((opts.fromSeatRel % 4) + 4) % 4] : null;
    const fromRiverPos =
      fromDir !== null
        ? getRiverTileWorldPos(fromDir, Math.max(0, opts.fromRiverIdx ?? 0))
        : null;
    const fromDirRotQ =
      fromDir === 'bottom' ? 0 : fromDir === 'right' ? 3 : fromDir === 'top' ? 2 : 1;
    const selfRotQ = dir === 'bottom' ? 0 : dir === 'right' ? 3 : dir === 'top' ? 2 : 1;

    let handPieceIdx = 0;
    let sumX = 0;
    let sumY = 0;
    const pieces = targetSlots.map((slot) => {
      sumX += slot.x;
      sumY += slot.y;
      const isCalled = slot.isCalledSlot && !opts.onlyStackedFourth && fromRiverPos !== null;
      if (isCalled && fromRiverPos) {
        return {
          fromX: fromRiverPos.x,
          fromY: fromRiverPos.y,
          toX: slot.x,
          toY: slot.y,
          wx: slot.wx,
          wy: slot.wy,
          fromRotQ: fromDirRotQ,
          toRotQ: slot.rotQ,
          code: slot.code,
          isBack: slot.isBack,
          isCalled: true,
          peakZ: 56,
          delayMs: 0,
        };
      }
      const handLx = 28 + handPieceIdx * 32;
      const handStart = seatToWorld(dir, handLx, 326);
      const delayMs = opts.onlyStackedFourth ? 0 : 12 + handPieceIdx * 16;
      handPieceIdx++;
      return {
        fromX: handStart.x,
        fromY: handStart.y,
        toX: slot.x,
        toY: slot.y,
        wx: slot.wx,
        wy: slot.wy,
        fromRotQ: selfRotQ,
        toRotQ: slot.rotQ,
        code: slot.code,
        isBack: slot.isBack,
        isCalled: false,
        peakZ: opts.onlyStackedFourth ? 44 : 28,
        delayMs,
      };
    });

    this.meldFlightAnim = {
      dir,
      meldIdx: opts.meldIdx,
      onlyStackedFourth: Boolean(opts.onlyStackedFourth),
      kind: opts.kind,
      pieces,
      impactX: sumX / targetSlots.length,
      impactY: sumY / targetSlots.length,
      startedAt: performance.now(),
      durationMs: opts.onlyStackedFourth ? 215 : 245,
      impactRingFired: false,
    };
    this.scheduleFrame();
  }

  triggerSlamRing(seatRel: number, kind: 'meld' | 'flower' | 'chi' | 'pon' | 'kan', worldPos?: { x: number; y: number }): void {
    const dirs: SeatDir[] = ['bottom', 'right', 'top', 'left'];
    const dir = dirs[((seatRel % 4) + 4) % 4];
    const w = worldPos ?? (kind === 'flower' ? seatToWorld(dir, 186, 168) : seatToWorld(dir, 240, 275));
    const colorMap: Record<typeof kind, string> = {
      flower: '244, 114, 182',
      chi: '52, 211, 153',
      pon: '96, 165, 250',
      kan: '192, 132, 252',
      meld: '251, 191, 36',
    };
    this.slamRing = {
      x: w.x,
      y: w.y,
      color: colorMap[kind],
      startedAt: performance.now(),
      durationMs: 680,
    };
    this.scheduleFrame();
  }

  /**
   * Read true untransformed CSS layout width/height of the canvas.
   * Under CSS 90° forced-landscape (`html.is-online-forced-landscape`), `getBoundingClientRect()`
   * returns swapped portrait-axis dimensions (`width < height`), whereas `clientWidth/clientHeight`
   * always reflect the true landscape layout box.
   */
  private getCanvasLayoutSize(minW: number, minH: number): { cssW: number; cssH: number } {
    let w = this.canvas.clientWidth;
    let h = this.canvas.clientHeight;
    if (!(w > 0 && h > 0)) {
      const rect = this.canvas.getBoundingClientRect();
      if (isOnlineForcedLandscapeActive()) {
        w = rect.height;
        h = rect.width;
      } else {
        w = rect.width;
        h = rect.height;
      }
    }
    return {
      cssW: Math.max(minW, w || 900),
      cssH: Math.max(minH, h || 560),
    };
  }

  /**
   * Project board-aligned nameplate anchors:
   *  - top (대면/서가): empty space to the RIGHT of Toimen's river (zero collision with melds/hand!)
   *  - left (상가) & right (하가): snugly beside left/right board rails
   *  - self (나/동가): empty space above-left of the self hand
   */
  getSeatPlateAnchors(): SeatPlateAnchors {
    const { cssW, cssH } = this.getCanvasLayoutSize(300, 220);
    const cam = createCamera(cssW, cssH);
    const b = computeCameraBasis(cam);
    const compact = cssW < 760 || cssH < 480;
    const isPortraitSlim = cssW <= 560 && cssW / cssH < 1.08;
    if (isPortraitSlim) {
      // Portrait 3D: place all 3 opponent profiles cleanly in a 22px slim top strip ABOVE the 3D far rail
      // and self profile at bottom-left — ZERO overlap with any hand, meld, or river tile!
      return {
        left: { x: 4, y: 3, tx: '0%', ty: '0%' },
        top: { x: Math.round(cssW * 0.5), y: 3, tx: '-50%', ty: '0%' },
        right: { x: cssW - 4, y: 3, tx: '-100%', ty: '0%' },
        self: { x: 4, y: cssH - 4, tx: '0%', ty: '-100%' },
        compact: true,
      };
    }
    const badgeHalfW = compact ? 34 : 54;
    const selfReserveH = compact ? 84 : 114;

    // Project exact outer rail edges of the 3D trapezoid so square badges NEVER overlap
    // any opponent hand, river, open meld, flower pocket, left auto-dock, or top-right exit button!
    const pTopOuterRight = projectWithBasis(b, 392, -395, 16);
    const pLeftRailMid = projectWithBasis(b, -406, -95, 14);
    const pRightRailMid = projectWithBasis(b, 406, -95, 14);
    const pLeftTopCorner = projectWithBasis(b, -392, -355, 14);
    const pRightTopCorner = projectWithBasis(b, 392, -355, 14);
    const pSelfCorner = projectWithBasis(b, -345, 298, 8);

    // 1) Top seat (대면): strictly in the outer TOP-RIGHT wood corner (clear of top hand AND right melds!)
    const topMaxX = cssW - (compact ? 72 : 108);
    const topX = Math.max(cssW * 0.66, Math.min(topMaxX, Math.round(pTopOuterRight.sx + (compact ? 14 : 20))));
    const topY = Math.max(4, Math.min(compact ? 8 : 14, Math.round(pTopOuterRight.sy - (compact ? 6 : 10))));

    // 2) Left seat (상가): outer LEFT gutter if wide enough, else upper-left empty trapezoid corner
    const leftGutterW = pLeftRailMid.sx;
    const leftAnchor: SeatPlateAnchor =
      leftGutterW >= badgeHalfW * 2 + 8
        ? {
            x: Math.max(badgeHalfW + 4, Math.min(Math.round(leftGutterW - badgeHalfW - 4), Math.round(leftGutterW * 0.5))),
            y: Math.max(44, Math.min(Math.round(cssH * 0.3), Math.round(pLeftRailMid.sy))),
            tx: '-50%',
            ty: '-50%',
          }
        : {
            x: 6,
            y: Math.max(6, Math.min(Math.round(cssH * 0.2), Math.round(pLeftTopCorner.sy))),
            tx: '0%',
            ty: '0%',
          };

    // 3) Right seat (하가): outer RIGHT gutter if wide enough, else upper-right empty trapezoid corner
    const rightGutterW = cssW - pRightRailMid.sx;
    const rightAnchor: SeatPlateAnchor =
      rightGutterW >= badgeHalfW * 2 + 8
        ? {
            x: Math.min(
              cssW - badgeHalfW - 4,
              Math.max(Math.round(pRightRailMid.sx + badgeHalfW + 4), Math.round((pRightRailMid.sx + cssW) * 0.5)),
            ),
            y: Math.max(58, Math.min(Math.round(cssH * 0.42), Math.round(pRightRailMid.sy))),
            tx: '-50%',
            ty: '-50%',
          }
        : {
            x: cssW - 6,
            y: Math.max(44, Math.min(Math.round(cssH * 0.26), Math.round(pRightTopCorner.sy + 14))),
            tx: '-100%',
            ty: '0%',
          };

    // 4) Self seat (나): bottom-left just above left end of self hand & clear of compact left dock (32px)
    const selfMinLeftEdge = compact ? 38 : 54;
    const selfX = Math.max(
      selfMinLeftEdge + badgeHalfW,
      Math.min(Math.round(cssW * 0.22), Math.round(pSelfCorner.sx)),
    );
    const selfY = Math.max(
      Math.round(cssH * 0.56),
      Math.min(Math.round(cssH - selfReserveH), Math.round(pSelfCorner.sy)),
    );

    return {
      top: { x: Math.round(topX), y: Math.round(topY), tx: '-50%', ty: '0%' },
      left: leftAnchor,
      right: rightAnchor,
      self: { x: Math.round(selfX), y: Math.round(selfY), tx: '-50%', ty: '-100%' },
      compact,
    };
  }

  private scheduleFrame(): void {
    if (this.rafId !== null) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      if (this.lastSnap) this.render(this.lastSnap);
    });
  }

  private getBackdropCanvas(cssW: number, cssH: number, dpr: number): HTMLCanvasElement {
    const wantW = Math.round(cssW * dpr);
    const wantH = Math.round(cssH * dpr);
    const customImgCv = getCustomMatImageCanvas(this.customMatImageUrl || undefined);
    const imgKey = customImgCv ? `${this.customMatImageUrl.length}:${this.customMatImageUrl.slice(-20)}` : 'none';
    const key = `${wantW}|${wantH}|${dpr.toFixed(2)}|${this.matTheme.id}|${this.matTheme.swatch}|${imgKey}|${this.customSurroundColor}|${this.darkTheme ? 1 : 0}`;
    if (this.cachedBackdropCanvas && this.cachedBackdropKey === key) {
      return this.cachedBackdropCanvas;
    }

    const off = this.cachedBackdropCanvas ?? document.createElement('canvas');
    off.width = wantW;
    off.height = wantH;
    const ctx = off.getContext('2d');
    if (!ctx) return off;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const pal = this.matTheme;

    // Outer table surround (honors `탁자 바깥`: custom hex OR harmonious auto surround / warm wood!)
    if (this.customSurroundColor) {
      const sur = resolve2DTableSurround({
        matTheme: pal.id,
        customMatColor: pal.swatch,
        imageDominantColor: this.customMatImageAvgColor,
        darkTheme: this.darkTheme,
        customSurroundColor: this.customSurroundColor,
      });
      const surG = ctx.createRadialGradient(cssW * 0.5, cssH * 0.44, 30, cssW * 0.5, cssH * 0.44, Math.max(cssW, cssH) * 0.72);
      surG.addColorStop(0, sur.inner);
      surG.addColorStop(0.6, sur.swatch);
      surG.addColorStop(1, sur.outer);
      ctx.fillStyle = surG;
      ctx.fillRect(0, 0, cssW, cssH);
    } else {
      const woodBg = ctx.createLinearGradient(0, 0, 0, cssH);
      woodBg.addColorStop(0, pal.woodTop);
      woodBg.addColorStop(0.5, pal.woodMid);
      woodBg.addColorStop(1, pal.woodBot);
      ctx.fillStyle = woodBg;
      ctx.fillRect(0, 0, cssW, cssH);

      // Subtle horizontal wood grain streaks
      ctx.strokeStyle = 'rgba(42, 26, 12, 0.08)';
      ctx.lineWidth = 2;
      for (let gy = 16; gy < cssH; gy += 28) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(cssW, gy);
        ctx.stroke();
      }
    }

    const cam = createCamera(cssW, cssH);
    const b = computeCameraBasis(cam);
    const pt = (x: number, y: number, z: number) => projectWithBasis(b, x, y, z);

    const matEdge = 382;
    const mTL = pt(-matEdge, -matEdge, 0);
    const mTR = pt(matEdge, -matEdge, 0);
    const mBR = pt(matEdge, matEdge, 0);
    const mBL = pt(-matEdge, matEdge, 0);

    // Inner felt mat (radial gradient + fine woven felt micro-grain OR perspective-mapped custom image!)
    drawRoundedQuadPath(ctx, mTL, mTR, mBR, mBL, 0.02);
    const matG = ctx.createRadialGradient(
      cssW * 0.5,
      cssH * 0.42,
      25,
      cssW * 0.5,
      cssH * 0.46,
      Math.max(cssW, cssH) * 0.62,
    );
    matG.addColorStop(0, pal.matCenter);
    matG.addColorStop(0.55, pal.matMid);
    matG.addColorStop(1, pal.matEdge);
    ctx.fillStyle = matG;
    ctx.fill();

    // Subtle tactile woven baize/felt texture + soft inner recessed vignette
    ctx.save();
    drawRoundedQuadPath(ctx, mTL, mTR, mBR, mBL, 0.02);
    ctx.clip();
    if (customImgCv) {
      // Seamless perspective-correct horizontal scanline mapping (zero grid/triangle lines!)
      drawPerspectiveTrapezoidMat(ctx, customImgCv, mTL, mTR, mBR, mBL);
    }
    const grainCv = getFeltGrainPatternCanvas();
    if (grainCv) {
      const pat = ctx.createPattern(grainCv, 'repeat');
      if (pat) {
        ctx.globalCompositeOperation = 'overlay';
        ctx.globalAlpha = customImgCv ? 0.18 : pal.isDarkMat ? 0.68 : 0.55;
        ctx.fillStyle = pat;
        ctx.fillRect(0, 0, cssW, cssH);
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
      }
    }
    const imgVig = ctx.createRadialGradient(
      cssW * 0.5,
      cssH * 0.44,
      Math.min(cssW, cssH) * 0.22,
      cssW * 0.5,
      cssH * 0.46,
      Math.max(cssW, cssH) * 0.68,
    );
    imgVig.addColorStop(0, 'rgba(255, 252, 240, 0.04)');
    imgVig.addColorStop(0.76, 'rgba(8, 12, 20, 0.04)');
    imgVig.addColorStop(1, customImgCv ? 'rgba(6, 10, 18, 0.24)' : 'rgba(6, 10, 18, 0.16)');
    ctx.fillStyle = imgVig;
    ctx.fillRect(0, 0, cssW, cssH);

    // Authentic paipu-review Automatic Mahjong Table Wooden Hairline Seams & Recessed Grooves
    // Rendered with realistic wood-bevel pairing (warm dark walnut groove + light champagne-wood rim)
    // so even custom uploaded mat images sit realistically inside a wooden automatic tabletop!
    const drawWoodGrooveStroke = (drawPath: () => void, strength: number, lw = 1.15) => {
      if (customImgCv) {
        // Dark walnut recessed groove shadow
        ctx.strokeStyle = `rgba(34, 21, 10, ${(strength * 0.85).toFixed(3)})`;
        ctx.lineWidth = lw + 1.5;
        ctx.beginPath();
        drawPath();
        ctx.stroke();

        // Warm maple/champagne wood-grain inlay highlight
        ctx.strokeStyle = `rgba(232, 198, 146, ${(strength * 0.78).toFixed(3)})`;
        ctx.lineWidth = lw;
        ctx.beginPath();
        drawPath();
        ctx.stroke();
      } else if (pal.isDarkMat) {
        ctx.strokeStyle = `rgba(12, 8, 4, ${(strength * 0.72).toFixed(3)})`;
        ctx.lineWidth = lw + 1.2;
        ctx.beginPath();
        drawPath();
        ctx.stroke();

        ctx.strokeStyle = `rgba(228, 206, 168, ${(strength * 0.56).toFixed(3)})`;
        ctx.lineWidth = lw;
        ctx.beginPath();
        drawPath();
        ctx.stroke();
      } else {
        ctx.strokeStyle = `rgba(104, 74, 38, ${(strength * 0.58).toFixed(3)})`;
        ctx.lineWidth = lw;
        ctx.beginPath();
        drawPath();
        ctx.stroke();

        ctx.strokeStyle = `rgba(255, 248, 232, ${(strength * 0.42).toFixed(3)})`;
        ctx.lineWidth = Math.max(0.7, lw * 0.65);
        ctx.beginPath();
        drawPath();
        ctx.stroke();
      }
    };

    const woodStrength = customImgCv ? 0.58 : pal.isDarkMat ? 0.34 : 0.38;

    // 1) Subtle miter corner-to-corner diagonal wooden seams (대각선 이음선)
    drawWoodGrooveStroke(() => {
      ctx.moveTo(mTL.sx, mTL.sy);
      ctx.lineTo(mBR.sx, mBR.sy);
      ctx.moveTo(mTR.sx, mTR.sy);
      ctx.lineTo(mBL.sx, mBL.sy);
    }, woodStrength * 0.72, 1.05);

    // 2) Thin Horizontal & Vertical Wooden Crosshair & Lift-Plate Track Lines (얇은 가로·세로 나무 홈선)
    const hL = pt(-matEdge, 0, 0);
    const hR = pt(matEdge, 0, 0);
    const vT = pt(0, -matEdge, 0);
    const vB = pt(0, matEdge, 0);
    drawWoodGrooveStroke(() => {
      ctx.moveTo(hL.sx, hL.sy);
      ctx.lineTo(hR.sx, hR.sy);
      ctx.moveTo(vT.sx, vT.sy);
      ctx.lineTo(vB.sx, vB.sy);
    }, woodStrength * 0.78, 1.0);

    // 3) Automatic Table 4-Way Wall Elevator Slit Grooves (승강판 4면 얇은 가로·세로 나무 경계선)
    const drawWorldRect = (edge: number) => {
      const a = pt(-edge, -edge, 0);
      const bb = pt(edge, -edge, 0);
      const c = pt(edge, edge, 0);
      const d = pt(-edge, edge, 0);
      ctx.moveTo(a.sx, a.sy);
      ctx.lineTo(bb.sx, bb.sy);
      ctx.lineTo(c.sx, c.sy);
      ctx.lineTo(d.sx, d.sy);
      ctx.closePath();
    };

    // Outer wooden inlay trim (±356)
    drawWoodGrooveStroke(() => drawWorldRect(356), woodStrength * 0.92, 1.15);
    // Mid play-zone wooden seam (±228) + narrow paired elevator slit (±218)
    drawWoodGrooveStroke(() => drawWorldRect(228), woodStrength * 0.86, 1.1);
    drawWoodGrooveStroke(() => drawWorldRect(218), woodStrength * 0.56, 0.85);
    // Inner center-console recessed lift-plate wood frame (±112)
    drawWoodGrooveStroke(() => drawWorldRect(112), woodStrength * 0.78, 1.0);

    // 4) Fine vertical/horizontal tile-wall alignment hairlines extending from elevator corners to rails
    const drawWorldSeg = (x1: number, y1: number, x2: number, y2: number) => {
      const p1 = pt(x1, y1, 0);
      const p2 = pt(x2, y2, 0);
      ctx.moveTo(p1.sx, p1.sy);
      ctx.lineTo(p2.sx, p2.sy);
    };
    drawWoodGrooveStroke(() => {
      // Horizontal alignment wood hairlines at y = ±112 and y = ±228 to rails
      drawWorldSeg(-matEdge, -228, -228, -228);
      drawWorldSeg(228, -228, matEdge, -228);
      drawWorldSeg(-matEdge, 228, -228, 228);
      drawWorldSeg(228, 228, matEdge, 228);
      // Vertical alignment wood hairlines at x = ±228 to rails
      drawWorldSeg(-228, -matEdge, -228, -228);
      drawWorldSeg(228, -matEdge, 228, -228);
      drawWorldSeg(-228, 228, -228, matEdge);
      drawWorldSeg(228, 228, 228, matEdge);
    }, woodStrength * 0.68, 0.9);

    ctx.restore();

    // Raised 3D Wooden Rail Bevel Frame (z=0 -> z=+16)
    const rimEdge = 404;
    const rimZ = 16;
    const rTL = pt(-rimEdge, -rimEdge, rimZ);
    const rTR = pt(rimEdge, -rimEdge, rimZ);
    const rBR = pt(rimEdge, rimEdge, rimZ);
    const rBL = pt(-rimEdge, rimEdge, rimZ);

    // Deep ambient occlusion trough where felt meets the inner rail
    drawRoundedQuadPath(ctx, mTL, mTR, mBR, mBL, 0.02);
    ctx.strokeStyle = 'rgba(10, 7, 4, 0.48)';
    ctx.lineWidth = 6.5;
    ctx.stroke();

    const topWallG = ctx.createLinearGradient(rTL.sx, rTL.sy, mTL.sx, mTL.sy);
    topWallG.addColorStop(0, pal.woodMid);
    topWallG.addColorStop(0.55, pal.woodBot);
    topWallG.addColorStop(1, 'rgba(26, 17, 9, 0.92)');
    drawPolyPath(ctx, [rTL, rTR, mTR, mTL]);
    ctx.fillStyle = topWallG;
    ctx.fill();

    const leftWallG = ctx.createLinearGradient(rTL.sx, rTL.sy, mTL.sx, mTL.sy);
    leftWallG.addColorStop(0, pal.woodTop);
    leftWallG.addColorStop(0.62, pal.woodBot);
    leftWallG.addColorStop(1, 'rgba(24, 15, 8, 0.9)');
    drawPolyPath(ctx, [rTL, mTL, mBL, rBL]);
    ctx.fillStyle = leftWallG;
    ctx.fill();

    const rightWallG = ctx.createLinearGradient(rTR.sx, rTR.sy, mTR.sx, mTR.sy);
    rightWallG.addColorStop(0, pal.woodTop);
    rightWallG.addColorStop(0.62, pal.woodBot);
    rightWallG.addColorStop(1, 'rgba(24, 15, 8, 0.9)');
    drawPolyPath(ctx, [rTR, rBR, mBR, mTR]);
    ctx.fillStyle = rightWallG;
    ctx.fill();

    const botWallG = ctx.createLinearGradient(mBL.sx, mBL.sy, rBL.sx, rBL.sy);
    botWallG.addColorStop(0, 'rgba(24, 16, 9, 0.85)');
    botWallG.addColorStop(0.55, pal.woodBot);
    botWallG.addColorStop(1, pal.woodMid);
    drawPolyPath(ctx, [mBL, mBR, rBR, rBL]);
    ctx.fillStyle = botWallG;
    ctx.fill();

    // Crisp inner shadow crease + outer champagne/brass rim highlight
    drawRoundedQuadPath(ctx, mTL, mTR, mBR, mBL, 0.02);
    ctx.strokeStyle = 'rgba(20, 14, 8, 0.78)';
    ctx.lineWidth = 2.0;
    ctx.stroke();

    drawRoundedQuadPath(ctx, rTL, rTR, rBR, rBL, 0.025);
    ctx.strokeStyle = 'rgba(255, 241, 214, 0.42)';
    ctx.lineWidth = 1.7;
    ctx.stroke();

    // Subtle brass hairline inlay along the wooden rim
    const brEdge = 394;
    const bTL = pt(-brEdge, -brEdge, rimZ * 0.56);
    const bTR = pt(brEdge, -brEdge, rimZ * 0.56);
    const bBR = pt(brEdge, brEdge, rimZ * 0.56);
    const bBL = pt(-brEdge, brEdge, rimZ * 0.56);
    drawRoundedQuadPath(ctx, bTL, bTR, bBR, bBL, 0.022);
    ctx.strokeStyle = 'rgba(242, 210, 146, 0.22)';
    ctx.lineWidth = 1.0;
    ctx.stroke();

    ctx.restore();
    this.cachedBackdropCanvas = off;
    this.cachedBackdropKey = key;
    return off;
  }

  private getConsoleTexture(snap: McrTableSnapshot): HTMLCanvasElement {
    const key = [
      snap.matchLength,
      snap.roundWind,
      snap.roundNumber,
      snap.roundIndex,
      snap.totalRounds,
      snap.wallRemaining,
      snap.viewerSeat,
      snap.currentSeat,
      snap.phase,
      snap.seats.map((s) => `${s.score}:${s.flowers.length}`).join(','),
    ].join('|');
    if (this.cachedConsoleTex && this.cachedConsoleKey === key) {
      return this.cachedConsoleTex;
    }
    this.cachedConsoleKey = key;
    this.cachedConsoleTex = renderMcrCenterConsoleTexture(snap);
    return this.cachedConsoleTex;
  }

  render(snap: McrTableSnapshot): void {
    this.lastSnap = snap;
    const { cssW, cssH } = this.getCanvasLayoutSize(320, 240);
    // Supersample up to 3x DPR on mobile/high-DPI screens so river tiles (`강`) look razor-sharp!
    const rawDpr = window.devicePixelRatio || 1;
    const dpr = Math.min(3, Math.max(cssW <= 960 ? 2.5 : 1.5, rawDpr));
    activeRenderDpr = dpr;
    const w = Math.round(cssW * dpr);
    const h = Math.round(cssH * dpr);

    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    const now = performance.now();
    let shakeX = 0;
    let shakeY = 0;
    let punchZ = 0;
    let keepAnimating = false;
    if (this.impactShakeAt > 0) {
      const isRonShake = this.horaFx?.kind === 'ron';
      const delayMs = this.horaFx && !isRonShake ? 120 : 0;
      const se = now - this.impactShakeAt - delayMs;
      if (se < 0 && delayMs > 0) {
        keepAnimating = true;
      } else if (se >= 0 && se < 380) {
        const decay = Math.pow(1 - se / 380, 1.35);
        const amp = isRonShake ? 8.2 : 6.4;
        shakeX = Math.sin(se * 0.072) * amp * decay;
        shakeY = Math.cos(se * 0.088) * (amp * 0.78) * decay;
        punchZ = -Math.sin(Math.min(1, se / 240) * Math.PI) * (isRonShake ? 26 : 22);
        keepAnimating = true;
      } else if (se >= 380) {
        this.impactShakeAt = 0;
      }
    }

    const cam = createCamera(cssW, cssH);
    cam.eyeX += shakeX * 2.4;
    cam.eyeY += shakeY * 2.4;
    cam.eyeZ += punchZ;
    const b = computeCameraBasis(cam);

    // 1. Cached full-bleed wood + raised rail + felt backdrop
    const backdropCv = this.getBackdropCanvas(cssW, cssH, dpr);
    if (shakeX !== 0 || shakeY !== 0) {
      ctx.fillStyle = this.matTheme.woodBot;
      ctx.fillRect(0, 0, cssW, cssH);
      ctx.drawImage(backdropCv, -shakeX * 0.65, -shakeY * 0.65, cssW, cssH);
    } else {
      ctx.drawImage(backdropCv, 0, 0, cssW, cssH);
    }

    // 2. Center Compass Console
    const consoleTex = this.getConsoleTexture(snap);
    drawCenterConsole3D(ctx, b, consoleTex);

    const seatOf = (rel: number) => snap.seats[(snap.viewerSeat + rel) % 4];
    const bottom = seatOf(0);
    const right = seatOf(1);
    const top = seatOf(2);
    const left = seatOf(3);

    // 3. Strict back-to-front Painter's Order (identical to paipu-review!)
    const activeFlight =
      this.flightAnim && now - this.flightAnim.startedAt < this.flightAnim.durationMs
        ? this.flightAnim
        : null;
    if (!activeFlight) this.flightAnim = null;

    const activeFlowerFlight =
      this.flowerFlightAnim && now - this.flowerFlightAnim.startedAt < this.flowerFlightAnim.durationMs + 70
        ? this.flowerFlightAnim
        : null;
    if (!activeFlowerFlight) this.flowerFlightAnim = null;

    const activeMeldFlight =
      this.meldFlightAnim && now - this.meldFlightAnim.startedAt < this.meldFlightAnim.durationMs + 60
        ? this.meldFlightAnim
        : null;
    if (!activeMeldFlight) this.meldFlightAnim = null;

    const hi = this.highlightTileId;
    const tsumoDim = this.showTsumogiri;

    const ankanRevealElapsed =
      this.ankanRevealAnim && now - this.ankanRevealAnim.startedAt < this.ankanRevealAnim.durationMs
        ? now - this.ankanRevealAnim.startedAt
        : null;
    if (ankanRevealElapsed !== null) keepAnimating = true;
    else this.ankanRevealAnim = null;

    // Track active Ron Claim Flight (winning tile physically taken from loser's river -> winner's hand!)
    const ronFlight = this.ronClaimFlight;
    const ronElapsed = ronFlight ? now - ronFlight.startedAt : 99999;
    const ronTotalMs = ronFlight ? ronFlight.takeoffDelayMs + ronFlight.flightDurationMs : 0;
    const ronStillPending = Boolean(ronFlight && ronElapsed < ronTotalMs);
    const ronInAir = Boolean(ronFlight && ronElapsed >= ronFlight.takeoffDelayMs && ronElapsed < ronTotalMs);
    if (ronFlight && ronElapsed >= ronTotalMs) {
      if (!ronFlight.landRingFired) {
        ronFlight.landRingFired = true;
        this.impactShakeAt = now;
        this.slamRing = {
          x: ronFlight.toX,
          y: ronFlight.toY,
          color: '251, 191, 36',
          startedAt: now,
          durationMs: 740,
        };
      }
      if (ronElapsed > ronTotalMs + 140) {
        this.ronClaimFlight = null;
      }
    }
    if (ronStillPending) keepAnimating = true;

    const tsumoSlam = this.tsumoSlamAnim;
    const tsumoElapsed = tsumoSlam ? now - tsumoSlam.startedAt : 0;
    const tsumoInAir = Boolean(tsumoSlam && tsumoElapsed < tsumoSlam.durationMs);
    if (tsumoSlam) {
      if (tsumoElapsed >= tsumoSlam.durationMs * 0.9 && !tsumoSlam.impactFired) {
        tsumoSlam.impactFired = true;
        this.impactShakeAt = now;
        this.slamRing = {
          x: tsumoSlam.x,
          y: tsumoSlam.y,
          color: '56, 189, 248',
          startedAt: now,
          durationMs: 760,
        };
      }
      if (tsumoElapsed > tsumoSlam.durationMs + 160) {
        this.tsumoSlamAnim = null;
      } else {
        keepAnimating = true;
      }
    }

    let activeHandReveal: {
      dir: SeatDir;
      elapsedMs: number;
      delayMs: number;
      tileStaggerMs: number;
      flipDurMs: number;
    } | null = null;
    if (this.handRevealAnim) {
      const revElapsed = now - this.handRevealAnim.startedAt;
      const revTotal = this.handRevealAnim.delayMs + 14 * this.handRevealAnim.tileStaggerMs + this.handRevealAnim.flipDurMs + 80;
      if (revElapsed < revTotal) {
        keepAnimating = true;
        activeHandReveal = {
          dir: this.handRevealAnim.dir,
          elapsedMs: revElapsed,
          delayMs: this.handRevealAnim.delayMs,
          tileStaggerMs: this.handRevealAnim.tileStaggerMs,
          flipDurMs: this.handRevealAnim.flipDurMs,
        };
      } else {
        this.handRevealAnim = null;
      }
    }

    // Determine whether the loser's discarded winning tile should render as a clean offscreen-composited ghost
    const isRonSettlement = Boolean(
      (snap.phase === 'round_end' || snap.phase === 'match_end') &&
        snap.settlement?.kind === 'hu' &&
        !snap.settlement.isTsumo &&
        !snap.settlement.isRobbingKong &&
        snap.settlement.loserSeat !== undefined,
    );
    const showRonAsGhost = isRonSettlement && (!ronFlight || ronElapsed >= ronFlight.takeoffDelayMs);

    const drawOffscreenGhostTile = (tileOpts: Parameters<typeof drawLaidTile3D>[4]) => {
      // Render 3D tile at 100% OPAQUE onto a scratch canvas first so internal 3D polygon edges ("골자")
      // completely occlude each other, then composite once onto the tabletop at 0.36 alpha!
      if (!this.ghostScratchCanvas) {
        this.ghostScratchCanvas = document.createElement('canvas');
      }
      const sc = this.ghostScratchCanvas;
      if (sc.width !== w || sc.height !== h) {
        sc.width = w;
        sc.height = h;
      }
      const sCtx = sc.getContext('2d');
      if (!sCtx) return;

      const centerP = projectWithBasis(b, tileOpts.cx, tileOpts.cy, 9);
      const pad = 92;
      const sx0 = Math.max(0, Math.floor(centerP.sx - pad));
      const sy0 = Math.max(0, Math.floor(centerP.sy - pad));
      const sw = Math.min(cssW - sx0, pad * 2);
      const sh = Math.min(cssH - sy0, pad * 2);
      if (sw <= 2 || sh <= 2) return;

      // Subtle dashed amber-crimson footprint outline on the felt where the tile was taken from
      const hx = tileOpts.wx * 0.5;
      const hy = tileOpts.wy * 0.5;
      ctx.save();
      drawRoundedQuadPath(
        ctx,
        projectWithBasis(b, tileOpts.cx - hx, tileOpts.cy - hy, 1.5),
        projectWithBasis(b, tileOpts.cx + hx, tileOpts.cy - hy, 1.5),
        projectWithBasis(b, tileOpts.cx + hx, tileOpts.cy + hy, 1.5),
        projectWithBasis(b, tileOpts.cx - hx, tileOpts.cy + hy, 1.5),
        0.14,
      );
      ctx.fillStyle = 'rgba(251, 146, 60, 0.12)';
      ctx.fill();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.72)';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.restore();

      sCtx.save();
      sCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      sCtx.clearRect(sx0, sy0, sw, sh);
      drawLaidTile3D(sCtx, cam, b, this.backTheme, tileOpts);
      sCtx.restore();

      ctx.save();
      ctx.globalAlpha = 0.36;
      ctx.drawImage(
        sc,
        sx0 * dpr,
        sy0 * dpr,
        sw * dpr,
        sh * dpr,
        sx0,
        sy0,
        sw,
        sh,
      );
      ctx.restore();
    };

    const ronGhostInfo = isRonSettlement
      ? {
          loserSeat: snap.settlement!.loserSeat!,
          showAsGhost: showRonAsGhost,
          drawGhost: drawOffscreenGhostTile,
        }
      : null;

    const drawRiverMaybeSkip = (st: SeatSnapshot, dir: SeatDir) => {
      const visibleRiver = st.river.filter((rv) => !rv.claimed);
      if (activeFlight && activeFlight.dir === dir && visibleRiver.length - 1 === activeFlight.riverIdx) {
        const trimmed: SeatSnapshot = { ...st, river: visibleRiver.slice(0, -1) };
        drawRiverForSeat(ctx, cam, b, this.backTheme, snap, trimmed, dir, tsumoDim, hi, ronGhostInfo);
      } else {
        drawRiverForSeat(ctx, cam, b, this.backTheme, snap, st, dir, tsumoDim, hi, ronGhostInfo);
      }
    };

    const drawFlowersMaybeSkip = (st: SeatSnapshot, dir: SeatDir) => {
      if (
        activeFlowerFlight &&
        activeFlowerFlight.dir === dir &&
        now - activeFlowerFlight.startedAt < activeFlowerFlight.durationMs &&
        st.flowers.length - 1 === activeFlowerFlight.flowerIdx
      ) {
        const trimmed: SeatSnapshot = { ...st, flowers: st.flowers.slice(0, -1) };
        drawFlowersForSeat(ctx, cam, b, this.backTheme, trimmed, dir);
      } else {
        drawFlowersForSeat(ctx, cam, b, this.backTheme, st, dir);
      }
    };

    const hideWinDir =
      ronStillPending && ronFlight
        ? ronFlight.toDir
        : tsumoInAir && tsumoSlam
          ? tsumoSlam.dir
          : null;
    const meldSkipForDir = (dir: SeatDir) =>
      activeMeldFlight &&
      activeMeldFlight.dir === dir &&
      now - activeMeldFlight.startedAt < activeMeldFlight.durationMs
        ? { meldIdx: activeMeldFlight.meldIdx, onlyStackedFourth: activeMeldFlight.onlyStackedFourth }
        : null;

    drawHandForSeat(ctx, cam, b, this.backTheme, snap, top, 'top', hideWinDir === 'top', activeHandReveal);
    drawMeldsForSeat(ctx, cam, b, this.backTheme, snap, top, 'top', hi, ankanRevealElapsed, meldSkipForDir('top'));
    drawMeldsForSeat(ctx, cam, b, this.backTheme, snap, right, 'right', hi, ankanRevealElapsed, meldSkipForDir('right'));
    drawHandForSeat(ctx, cam, b, this.backTheme, snap, left, 'left', hideWinDir === 'left', activeHandReveal);
    drawHandForSeat(ctx, cam, b, this.backTheme, snap, right, 'right', hideWinDir === 'right', activeHandReveal);

    drawRiverMaybeSkip(top, 'top');
    drawFlowersMaybeSkip(top, 'top');

    drawFlowersMaybeSkip(right, 'right');
    drawRiverMaybeSkip(right, 'right');

    drawRiverMaybeSkip(left, 'left');
    drawFlowersMaybeSkip(left, 'left');
    drawMeldsForSeat(ctx, cam, b, this.backTheme, snap, left, 'left', hi, ankanRevealElapsed, meldSkipForDir('left'));

    drawFlowersMaybeSkip(bottom, 'bottom');
    drawRiverMaybeSkip(bottom, 'bottom');
    drawMeldsForSeat(ctx, cam, b, this.backTheme, snap, bottom, 'bottom', hi, ankanRevealElapsed, meldSkipForDir('bottom'));
    // Lay down viewer's own winning hand face-up on the 3D south tabletop floor when self wins!
    drawHandForSeat(ctx, cam, b, this.backTheme, snap, bottom, 'bottom', hideWinDir === 'bottom', activeHandReveal);

    // 4. 3D Curved Parabolic Discard Flight (paipu-review rigid tile arc!)
    if (activeFlight) {
      keepAnimating = true;
      const t = Math.max(0, Math.min(1, (now - activeFlight.startedAt) / activeFlight.durationMs));
      const ease = 1 - Math.pow(1 - t, 2.75);
      const cx = activeFlight.fromX + (activeFlight.toX - activeFlight.fromX) * ease;
      const cy = activeFlight.fromY + (activeFlight.toY - activeFlight.fromY) * ease;
      const arcZ = Math.sin(t * Math.PI) * 32;
      const rotQ = activeFlight.dir === 'bottom' ? 0 : activeFlight.dir === 'right' ? 3 : activeFlight.dir === 'top' ? 2 : 1;
      const isVert = activeFlight.dir === 'bottom' || activeFlight.dir === 'top';
      drawLaidTile3D(ctx, cam, b, this.backTheme, {
        cx,
        cy,
        zBase: arcZ,
        wx: isVert ? 34 : 42.5,
        wy: isVert ? 42.5 : 34,
        tz: 18,
        code: tileIdToCode(activeFlight.tile),
        rotQuarter: rotQ,
        highlight: 'last',
        jitterDeg: (1 - ease) * 5,
      });
    }

    // 4b. 3D High-Snap Flower Slam Flight ("팍!" impact into flower pocket!)
    if (activeFlowerFlight) {
      keepAnimating = true;
      const elapsedF = now - activeFlowerFlight.startedAt;
      const t = Math.max(0, Math.min(1, elapsedF / activeFlowerFlight.durationMs));
      const rotQ =
        activeFlowerFlight.dir === 'bottom'
          ? 0
          : activeFlowerFlight.dir === 'right'
            ? 3
            : activeFlowerFlight.dir === 'top'
              ? 2
              : 1;
      const isVert = activeFlowerFlight.dir === 'bottom' || activeFlowerFlight.dir === 'top';

      if (t < 1) {
        // Fast easeOutQuart horizontal snap + lifted apex -> steep slam down in final 35%!
        const easeXY = 1 - Math.pow(1 - t, 3.4);
        const cx = activeFlowerFlight.fromX + (activeFlowerFlight.toX - activeFlowerFlight.fromX) * easeXY;
        const cy = activeFlowerFlight.fromY + (activeFlowerFlight.toY - activeFlowerFlight.fromY) * easeXY;
        const slamZ =
          t < 0.62
            ? 24 + Math.sin((t / 0.62) * Math.PI * 0.5) * 44
            : 68 * Math.pow(1 - (t - 0.62) / 0.38, 2.3);
        drawLaidTile3D(ctx, cam, b, this.backTheme, {
          cx,
          cy,
          zBase: slamZ,
          wx: isVert ? 32 : 43,
          wy: isVert ? 43 : 32,
          tz: 19,
          code: tileIdToCode(activeFlowerFlight.tile),
          rotQuarter: rotQ,
          highlight: 'flower',
          jitterDeg: (1 - easeXY) * 10,
        });
      } else {
        // Brief crisp impact settle flash right on landing
        if (!activeFlowerFlight.impactRingFired) {
          activeFlowerFlight.impactRingFired = true;
          this.slamRing = {
            x: activeFlowerFlight.toX,
            y: activeFlowerFlight.toY,
            color: '244, 114, 182',
            startedAt: now,
            durationMs: 640,
          };
        }
        const postP = Math.min(1, (elapsedF - activeFlowerFlight.durationMs) / 70);
        const pt = projectWithBasis(b, activeFlowerFlight.toX, activeFlowerFlight.toY, 4);
        const flashR = 26 * pt.scale * (0.7 + postP * 0.9);
        const alpha = (1 - postP) * 0.65;
        ctx.save();
        const fg = ctx.createRadialGradient(pt.sx, pt.sy, 2, pt.sx, pt.sy, flashR);
        fg.addColorStop(0, `rgba(254, 240, 138, ${alpha.toFixed(3)})`);
        fg.addColorStop(0.55, `rgba(244, 114, 182, ${(alpha * 0.72).toFixed(3)})`);
        fg.addColorStop(1, 'rgba(244, 114, 182, 0)');
        ctx.fillStyle = fg;
        ctx.beginPath();
        ctx.arc(pt.sx, pt.sy, flashR, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Fire impact pond-ripple right as tile snaps into the mat
      if (t >= 0.88 && !activeFlowerFlight.impactRingFired) {
        activeFlowerFlight.impactRingFired = true;
        this.slamRing = {
          x: activeFlowerFlight.toX,
          y: activeFlowerFlight.toY,
          color: '244, 114, 182',
          startedAt: now,
          durationMs: 640,
        };
      }
    }

    // 4c. 3D Meld Claiming & Gathering Flight (called tile sweeps from discarder's river + hand tiles meet & slam!)
    if (activeMeldFlight) {
      keepAnimating = true;
      const elapsedM = now - activeMeldFlight.startedAt;
      const rawT = Math.max(0, Math.min(1, elapsedM / activeMeldFlight.durationMs));
      if (elapsedM < activeMeldFlight.durationMs) {
        const orderedPieces = activeMeldFlight.pieces
          .map((pc) => {
            const availDur = Math.max(60, activeMeldFlight.durationMs - pc.delayMs);
            const pt = Math.max(0, Math.min(1, (elapsedM - pc.delayMs) / availDur));
            // Smooth fast launch + crisp snappy drop onto felt
            const easeXY = 1 - Math.pow(1 - pt, 2.7);
            const cx = pc.fromX + (pc.toX - pc.fromX) * easeXY;
            const cy = pc.fromY + (pc.toY - pc.fromY) * easeXY;
            const arcZ = Math.sin(pt * Math.PI) * pc.peakZ;
            return { pc, pt, easeXY, cx, cy, arcZ };
          })
          .sort((a, c) => (Math.abs(a.cy - c.cy) > 12 ? a.cy - c.cy : a.arcZ - c.arcZ));

        for (const { pc, pt, easeXY, cx, cy, arcZ } of orderedPieces) {
          const rotQ = pt >= 0.52 ? pc.toRotQ : pc.fromRotQ;
          drawLaidTile3D(ctx, cam, b, this.backTheme, {
            cx,
            cy,
            zBase: arcZ,
            wx: pc.wx,
            wy: pc.wy,
            tz: 19,
            code: pc.code,
            rotQuarter: rotQ,
            isBack: pc.isBack,
            highlight: pc.isCalled ? 'last' : 'none',
            jitterDeg: (1 - easeXY) * (pc.isCalled ? 8 : 4),
          });
        }
      }

      if (rawT >= 0.88 && !activeMeldFlight.impactRingFired) {
        activeMeldFlight.impactRingFired = true;
        const meldColors: Record<'chi' | 'pon' | 'kan', string> = {
          chi: '52, 211, 153',
          pon: '96, 165, 250',
          kan: '192, 132, 252',
        };
        this.slamRing = {
          x: activeMeldFlight.impactX,
          y: activeMeldFlight.impactY,
          color: meldColors[activeMeldFlight.kind],
          startedAt: now,
          durationMs: 680,
        };
      }
    }

    // 5. 3D Meld / Flower Concentric Pond-Ripple Rings (paipu-review water-drop style!)
    if (this.slamRing) {
      const elapsed = now - this.slamRing.startedAt;
      if (elapsed < this.slamRing.durationMs) {
        keepAnimating = true;
        const ringDefs = [
          { del: 0, dur: 560, maxR: 122, w: 3.0, alphaMul: 0.92 },
          { del: 85, dur: 520, maxR: 96, w: 2.2, alphaMul: 0.68 },
          { del: 170, dur: 470, maxR: 72, w: 1.5, alphaMul: 0.48 },
        ];
        for (const r of ringDefs) {
          const rp = (elapsed - r.del) / r.dur;
          if (rp <= 0 || rp >= 1) continue;
          const ease = 1 - Math.pow(1 - rp, 2.3);
          const rad = 14 + ease * r.maxR;
          const alpha = Math.pow(1 - rp, 1.35) * r.alphaMul;
          ctx.save();
          ctx.strokeStyle = `rgba(${this.slamRing.color}, ${alpha.toFixed(3)})`;
          ctx.lineWidth = r.w * (1 - rp * 0.42);
          ctx.beginPath();
          for (let i = 0; i <= 44; i++) {
            const a = (i / 44) * Math.PI * 2;
            const pt = projectWithBasis(b, this.slamRing.x + Math.cos(a) * rad, this.slamRing.y + Math.sin(a) * rad, 3.2);
            if (i === 0) ctx.moveTo(pt.sx, pt.sy);
            else ctx.lineTo(pt.sx, pt.sy);
          }
          ctx.closePath();
          ctx.stroke();
          ctx.restore();
        }
      } else {
        this.slamRing = null;
      }
    }

    // 6. paipu-review 3D Hora Choreography: Winning-Tile Origin + 4-Wall Method-of-Images Pond Ripples
    //    + Luminous Wall Contact Splash + Floor Cracks/Bloom + Volumetric Pillars + 3D Helix + Ballistic Sparks!
    if (this.horaFx) {
      const rawElapsed = now - this.horaFx.startedAt;
      if (rawElapsed < this.horaFx.durationMs) {
        keepAnimating = true;
        const isRon = this.horaFx.kind === 'ron';
        const elapsed = isRon ? rawElapsed : rawElapsed - 120;
        if (elapsed >= 0) {
          const { ox, oy } = this.horaFx;
          const totalProg = elapsed / Math.max(1, this.horaFx.durationMs - (isRon ? 0 : 120));
          const isDarkMat = this.darkTheme;
          const pond = computeVisiblePondBounds3D(b, cssW, cssH, 382);
          const mTL = projectWithBasis(b, pond.minX, pond.minY, 2);
          const mTR = projectWithBasis(b, pond.maxX, pond.minY, 2);
          const mBR = projectWithBasis(b, pond.maxX, pond.maxY, 2);
          const mBL = projectWithBasis(b, pond.minX, pond.maxY, 2);

          const drawWorldRingAtZ = (
            cx: number,
            cy: number,
            z: number,
            rad: number,
            strokeStyle: string,
            width: number,
          ) => {
            if (rad <= 2) return;
            ctx.save();
            ctx.strokeStyle = strokeStyle;
            ctx.lineWidth = width;
            ctx.lineCap = 'round';
            ctx.beginPath();
            for (let i = 0; i <= 60; i++) {
              const a = (i / 60) * Math.PI * 2;
              const pt = projectWithBasis(b, cx + Math.cos(a) * rad, cy + Math.sin(a) * rad, z);
              if (i === 0) ctx.moveTo(pt.sx, pt.sy);
              else ctx.lineTo(pt.sx, pt.sy);
            }
            ctx.closePath();
            ctx.stroke();
            ctx.restore();
          };

          const drawBouncingPondWave = (
            cx: number,
            cy: number,
            rad: number,
            alpha: number,
            width: number,
            primaryRgb: string,
            reflectRgb: string,
            splashRgb: string,
          ) => {
            if (alpha <= 0.02 || rad <= 2) return;
            ctx.globalCompositeOperation = 'source-over';
            drawWorldRingAtZ(cx, cy, 2.5, rad, `rgba(${primaryRgb}, ${(alpha * (isDarkMat ? 0.34 : 0.42)).toFixed(3)})`, width * 2.6);
            drawWorldRingAtZ(cx, cy, 2.5, rad, `rgba(${primaryRgb}, ${(alpha * 0.96).toFixed(3)})`, width);
            ctx.globalCompositeOperation = 'lighter';
            drawWorldRingAtZ(cx, cy, 2.5, rad, `rgba(255, 252, 235, ${(alpha * 0.65).toFixed(3)})`, Math.max(1.2, width * 0.48));

            const hits = computePondWallReflections3D(cx, cy, rad, pond);
            for (const h of hits) {
              const refFade = Math.max(0.18, 1 - h.penetration / 290);
              const refA = Math.min(1, alpha * (0.62 + 0.48 * refFade));
              ctx.globalCompositeOperation = 'source-over';
              drawWorldRingAtZ(h.mx, h.my, 2.5, rad, `rgba(${reflectRgb}, ${(refA * (isDarkMat ? 0.38 : 0.46)).toFixed(3)})`, width * 2.8);
              drawWorldRingAtZ(h.mx, h.my, 2.5, rad, `rgba(${reflectRgb}, ${(refA * 0.98).toFixed(3)})`, width * 1.05);
              ctx.globalCompositeOperation = 'lighter';
              drawWorldRingAtZ(h.mx, h.my, 2.5, rad, `rgba(255, 255, 255, ${(refA * 0.78).toFixed(3)})`, Math.max(1.2, width * 0.52));

              // Luminous wall-impact splash gradient along exact wall contact segment
              const pS = projectWithBasis(b, h.wallStart.x, h.wallStart.y, 4);
              const pE = projectWithBasis(b, h.wallEnd.x, h.wallEnd.y, 4);
              const wg = ctx.createLinearGradient(pS.sx, pS.sy, pE.sx, pE.sy);
              wg.addColorStop(0, `rgba(${splashRgb}, 0)`);
              wg.addColorStop(0.5, `rgba(${splashRgb}, ${(refA * 0.95).toFixed(3)})`);
              wg.addColorStop(1, `rgba(${splashRgb}, 0)`);
              ctx.save();
              ctx.globalCompositeOperation = 'source-over';
              ctx.strokeStyle = wg;
              ctx.lineWidth = 5.5;
              ctx.lineCap = 'round';
              ctx.beginPath();
              ctx.moveTo(pS.sx, pS.sy);
              ctx.lineTo(pE.sx, pE.sy);
              ctx.stroke();
              ctx.restore();
            }
          };

          // 1) Subtle Cinematic Focus Vignette
          if (totalProg < 0.72) {
            const vigA =
              (totalProg < 0.12 ? totalProg / 0.12 : 1 - (totalProg - 0.12) / 0.6) * (isRon ? 0.34 : 0.22);
            ctx.save();
            const vig = ctx.createRadialGradient(
              cssW * 0.5,
              cssH * 0.48,
              Math.min(cssW, cssH) * 0.22,
              cssW * 0.5,
              cssH * 0.5,
              Math.max(cssW, cssH) * 0.74,
            );
            vig.addColorStop(0, 'rgba(0,0,0,0)');
            vig.addColorStop(
              1,
              isRon ? `rgba(42, 8, 6, ${vigA.toFixed(3)})` : `rgba(8, 22, 42, ${vigA.toFixed(3)})`,
            );
            ctx.fillStyle = vig;
            ctx.fillRect(0, 0, cssW, cssH);
            ctx.restore();
          }

          // 2) Surface Pond Ripple Pass — strictly clipped inside visible 4 walls!
          ctx.save();
          drawPolyPath(ctx, [mTL, mTR, mBR, mBL]);
          ctx.clip();

          if (!isRon) {
            const bloomA = Math.max(0, 1 - elapsed / 680);
            if (bloomA > 0) {
              ctx.globalCompositeOperation = 'lighter';
              draw3DFloorBloom(
                ctx,
                b,
                ox,
                oy,
                145 + (1 - bloomA) * 90,
                `rgba(255, 250, 220, ${(bloomA * 0.68).toFixed(3)})`,
                `rgba(56, 189, 248, ${(bloomA * 0.36).toFixed(3)})`,
                'rgba(56, 189, 248, 0)',
              );
            }

            // Rapid-fire "파바박!" 6-ring burst radiating from winning tile & bouncing off all 4 walls
            const rings = [
              { del: 0, dur: 1000, reach: 1.0, pRgb: isDarkMat ? '251, 191, 36' : '217, 119, 6', rRgb: isDarkMat ? '56, 189, 248' : '2, 132, 199', sRgb: '253, 224, 71', w: 3.4, aMul: 0.96 },
              { del: 36, dur: 960, reach: 0.94, pRgb: isDarkMat ? '56, 189, 248' : '2, 132, 199', rRgb: isDarkMat ? '253, 224, 71' : '217, 119, 6', sRgb: '125, 211, 252', w: 3.0, aMul: 0.92 },
              { del: 80, dur: 920, reach: 0.88, pRgb: isDarkMat ? '253, 224, 71' : '234, 88, 12', rRgb: isDarkMat ? '125, 211, 252' : '3, 105, 161', sRgb: '254, 240, 138', w: 2.6, aMul: 0.85 },
              { del: 140, dur: 860, reach: 0.8, pRgb: isDarkMat ? '125, 211, 252' : '14, 165, 233', rRgb: isDarkMat ? '251, 191, 36' : '217, 119, 6', sRgb: '186, 230, 253', w: 2.25, aMul: 0.74 },
              { del: 230, dur: 800, reach: 0.72, pRgb: isDarkMat ? '254, 240, 138' : '217, 119, 6', rRgb: isDarkMat ? '56, 189, 248' : '2, 132, 199', sRgb: '254, 240, 138', w: 1.9, aMul: 0.58 },
              { del: 370, dur: 720, reach: 0.62, pRgb: isDarkMat ? '56, 189, 248' : '3, 105, 161', rRgb: isDarkMat ? '254, 240, 138' : '234, 88, 12', sRgb: '125, 211, 252', w: 1.55, aMul: 0.42 },
            ];
            for (const r of rings) {
              const p = (elapsed - r.del) / r.dur;
              if (p <= 0 || p >= 1) continue;
              const ease = 1 - Math.pow(1 - p, 2.15);
              const rad = 18 + ease * 460 * r.reach;
              const alpha = Math.pow(1 - p, 1.25) * r.aMul;
              drawBouncingPondWave(ox, oy, rad, alpha, r.w, r.pRgb, r.rRgb, r.sRgb);
            }
          } else {
            // RON: 3D Floor Fracture Cracks + 4-Origin Staggered Bursts around the exact winning tile!
            ctx.globalCompositeOperation = 'lighter';
            draw3DFloorCracks(ctx, b, ox, oy, elapsed / 780);

            const nodes = [
              { dx: 0, dy: 0, del: 0, maxR: 340, pRgb: isDarkMat ? '253, 224, 71' : '220, 38, 38', rRgb: isDarkMat ? '251, 146, 60' : '234, 88, 12', sRgb: '253, 224, 71' },
              { dx: -44, dy: -28, del: 85, maxR: 280, pRgb: isDarkMat ? '251, 146, 60' : '234, 88, 12', rRgb: isDarkMat ? '248, 113, 113' : '185, 28, 28', sRgb: '251, 146, 60' },
              { dx: 48, dy: 28, del: 165, maxR: 295, pRgb: isDarkMat ? '254, 240, 138' : '220, 38, 38', rRgb: isDarkMat ? '251, 191, 36' : '217, 119, 6', sRgb: '254, 240, 138' },
              { dx: -26, dy: 38, del: 245, maxR: 255, pRgb: isDarkMat ? '248, 113, 113' : '194, 65, 12', rRgb: isDarkMat ? '253, 224, 71' : '220, 38, 38', sRgb: '252, 165, 165' },
            ];
            for (const n of nodes) {
              const localEl = elapsed - n.del;
              if (localEl <= 0) continue;
              const nx = Math.max(pond.minX + 6, Math.min(pond.maxX - 6, ox + n.dx));
              const ny = Math.max(pond.minY + 6, Math.min(pond.maxY - 6, oy + n.dy));

              const flashA = Math.max(0, 1 - localEl / 360);
              if (flashA > 0) {
                ctx.globalCompositeOperation = 'lighter';
                draw3DFloorBloom(
                  ctx,
                  b,
                  nx,
                  ny,
                  85 + (1 - flashA) * 75,
                  `rgba(255, 252, 232, ${(flashA * 0.78).toFixed(3)})`,
                  `rgba(249, 115, 22, ${(flashA * 0.44).toFixed(3)})`,
                  'rgba(220, 38, 38, 0)',
                );
              }

              const p1 = localEl / 780;
              if (p1 < 1) {
                const ease = 1 - Math.pow(1 - p1, 2.2);
                drawBouncingPondWave(nx, ny, 14 + ease * n.maxR, (1 - p1) * 0.96, 3.3, n.pRgb, n.rRgb, n.sRgb);
              }
              const p2 = (localEl - 80) / 840;
              if (p2 > 0 && p2 < 1) {
                const ease = 1 - Math.pow(1 - p2, 2.15);
                drawBouncingPondWave(nx, ny, 12 + ease * (n.maxR * 0.92), (1 - p2) * 0.86, 2.5, n.rRgb, n.pRgb, n.sRgb);
              }
            }
          }
          ctx.restore(); // End strict 4-wall tabletop pond clip!

          // 3) Elevated 3D Volumetric Beams, Helix Ribbons, Halos & Ballistic Sparks (Additive Pass)
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          if (!isRon) {
            const airP = elapsed / 680;
            if (airP > 0 && airP < 1) {
              const easeA = 1 - Math.pow(1 - airP, 2.1);
              drawWorldRingAtZ(
                ox,
                oy,
                14 + easeA * 118,
                24 + easeA * 115,
                `rgba(254, 240, 138, ${((1 - airP) * 0.78).toFixed(3)})`,
                2.6,
              );
            }
            drawVolumetric3DColumn(ctx, b, ox, oy, elapsed / 760, false, 40, 225);
            draw3DHelixRibbons(ctx, b, ox, oy, elapsed / 920);
            draw3DBallisticSparks(ctx, b, ox, oy, elapsed / 1000, false);
          } else {
            const beamNodes = [
              { dx: 0, dy: 0, del: 0, h: 225, tx: 0, ty: 0 },
              { dx: -44, dy: -28, del: 85, h: 158, tx: -0.14, ty: -0.08 },
              { dx: 48, dy: 28, del: 165, h: 168, tx: 0.14, ty: 0.08 },
              { dx: -26, dy: 38, del: 245, h: 138, tx: -0.09, ty: 0.11 },
            ];
            for (const n of beamNodes) {
              const localEl = elapsed - n.del;
              if (localEl <= 0) continue;
              drawVolumetric3DColumn(ctx, b, ox + n.dx, oy + n.dy, localEl / 640, true, 32, n.h, n.tx, n.ty);
            }
            for (const halo of [
              { del: 30, dur: 580, z: 48, rMax: 140, col: '254, 240, 138' },
              { del: 110, dur: 620, z: 96, rMax: 165, col: '251, 146, 60' },
            ]) {
              const hp = (elapsed - halo.del) / halo.dur;
              if (hp > 0 && hp < 1) {
                const easeH = 1 - Math.pow(1 - hp, 2.2);
                drawWorldRingAtZ(
                  ox,
                  oy,
                  halo.z,
                  18 + easeH * halo.rMax,
                  `rgba(${halo.col}, ${((1 - hp) * 0.82).toFixed(3)})`,
                  2.6,
                );
              }
            }
            draw3DBallisticSparks(ctx, b, ox, oy, elapsed / 1000, true);
          }
          ctx.restore();
        }
      } else {
        this.horaFx = null;
      }
    }

    // 7. 3D Ron Claim Flight: Winning tile physically lifts off loser's river -> high arc -> steep SLAM ("쾅!") into winner's hand!
    if (ronInAir && ronFlight) {
      keepAnimating = true;
      const ft = Math.max(0, Math.min(1, (ronElapsed - ronFlight.takeoffDelayMs) / ronFlight.flightDurationMs));
      const ease = 1 - Math.pow(1 - ft, 2.3);
      const cx = ronFlight.fromX + (ronFlight.toX - ronFlight.fromX) * ease;
      const cy = ronFlight.fromY + (ronFlight.toY - ronFlight.fromY) * ease;
      const arcZ =
        ft < 0.7
          ? 6 + Math.sin((ft / 0.7) * Math.PI * 0.5) * 88
          : 94 * Math.pow(1 - (ft - 0.7) / 0.3, 2.4);

      // Luminous golden-crimson arc trail behind the claimed Ron tile
      ctx.save();
      const trailSteps = 10;
      const trailPts: ProjectedPoint[] = [];
      for (let ti = 0; ti <= trailSteps; ti++) {
        const subT = Math.max(0, ft - (ti / trailSteps) * 0.34);
        const subEase = 1 - Math.pow(1 - subT, 2.4);
        const tx = ronFlight.fromX + (ronFlight.toX - ronFlight.fromX) * subEase;
        const ty = ronFlight.fromY + (ronFlight.toY - ronFlight.fromY) * subEase;
        const tz = 14 + Math.sin(subT * Math.PI) * 76;
        trailPts.push(projectWithBasis(b, tx, ty, tz));
      }
      if (trailPts.length >= 2) {
        const headP = trailPts[0];
        const tailP = trailPts[trailPts.length - 1];
        const tg = ctx.createLinearGradient(headP.sx, headP.sy, tailP.sx, tailP.sy);
        tg.addColorStop(0, 'rgba(254, 240, 138, 0.92)');
        tg.addColorStop(0.45, 'rgba(251, 146, 60, 0.62)');
        tg.addColorStop(1, 'rgba(239, 68, 68, 0)');
        ctx.strokeStyle = tg;
        ctx.lineWidth = 6.5;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        trailPts.forEach((p, idx) => {
          if (idx === 0) ctx.moveTo(p.sx, p.sy);
          else ctx.lineTo(p.sx, p.sy);
        });
        ctx.stroke();
      }
      ctx.restore();

      const useToDir = ft > 0.45 ? ronFlight.toDir : ronFlight.fromDir;
      const rotQ = useToDir === 'bottom' ? 0 : useToDir === 'right' ? 3 : useToDir === 'top' ? 2 : 1;
      const isVert = useToDir === 'bottom' || useToDir === 'top';
      drawLaidTile3D(ctx, cam, b, this.backTheme, {
        cx,
        cy,
        zBase: arcZ,
        wx: isVert ? 33 : 42,
        wy: isVert ? 42 : 33,
        tz: 18,
        code: tileIdToCode(ronFlight.tile),
        rotQuarter: rotQ,
        highlight: 'win',
        jitterDeg: Math.sin(ft * Math.PI) * 9,
      });
    }

    // 7b. 3D Tsumo High-Drop SLAM ("쾅!!"): Drawn winning tile hovers high then slams straight onto the 3D tabletop!
    if (tsumoSlam) {
      const st = Math.max(0, Math.min(1, tsumoElapsed / tsumoSlam.durationMs));
      const rotQ = tsumoSlam.dir === 'bottom' ? 0 : tsumoSlam.dir === 'right' ? 3 : tsumoSlam.dir === 'top' ? 2 : 1;
      const isVert = tsumoSlam.dir === 'bottom' || tsumoSlam.dir === 'top';
      if (st < 1) {
        const dropZ =
          st < 0.26
            ? 96 + Math.sin((st / 0.26) * Math.PI * 0.5) * 16
            : 112 * Math.pow(1 - (st - 0.26) / 0.74, 2.75);
        const tilt = (1 - st) * -10;
        drawLaidTile3D(ctx, cam, b, this.backTheme, {
          cx: tsumoSlam.x,
          cy: tsumoSlam.y,
          zBase: dropZ,
          wx: isVert ? 32 : 42,
          wy: isVert ? 42 : 32,
          tz: 19,
          code: tileIdToCode(tsumoSlam.tile),
          rotQuarter: rotQ,
          highlight: 'win',
          jitterDeg: tilt,
        });
      } else {
        const postP = Math.min(1, (tsumoElapsed - tsumoSlam.durationMs) / 140);
        const pt = projectWithBasis(b, tsumoSlam.x, tsumoSlam.y, 4);
        const flashR = 44 * pt.scale * (0.65 + postP * 1.15);
        const alpha = (1 - postP) * 0.85;
        ctx.save();
        const fg = ctx.createRadialGradient(pt.sx, pt.sy, 2, pt.sx, pt.sy, flashR);
        fg.addColorStop(0, `rgba(255, 255, 255, ${alpha.toFixed(3)})`);
        fg.addColorStop(0.4, `rgba(125, 211, 252, ${(alpha * 0.8).toFixed(3)})`);
        fg.addColorStop(1, 'rgba(56, 189, 248, 0)');
        ctx.fillStyle = fg;
        ctx.beginPath();
        ctx.arc(pt.sx, pt.sy, flashR, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    if (keepAnimating) this.scheduleFrame();

    ctx.restore();
  }

  dispose(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    texListeners.delete(this.onTexLoaded);
    this.cachedBackdropCanvas = null;
    this.cachedConsoleTex = null;
    this.ghostScratchCanvas = null;
  }
}
