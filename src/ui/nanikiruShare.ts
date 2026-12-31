/**
 * High-DPI MCR Nanikiru (何切る) & Multi-Model AI Review PNG Image Generator
 * for 작연 (雀宴 · Mahjong Party).
 *
 * Supports 3 layouts selectable in 1 click:
 *  - `flat`    : Sleek dark flat card (평면 나니키루 — pure hand focus)
 *  - `table2d` : paipu-review style warm 4-seat pinwheel tabletop (입체 2D 탁자)
 *  - `table3d` : Live 3D perspective tabletop using McrTable3DRenderer (입체 3D 탁자)
 *
 * Plus 3 content modes: Quiz (정답 숨김), Answer (AI 추천 포함), Multi-model Compare (모델 비교),
 * nickname masking, clipboard PNG copy, and PNG file download.
 */

import { type McrMeld, type RiverTile } from '../mcr/mcrGame.ts';
import { TileId, WIND_CHARS, WIND_NAMES_KO, tileIdToCode, tileNameKo, tileSvgUrl } from '../mcr/tiles.ts';
import { McrTable3DRenderer } from '../render/mcrTable3dCanvas.ts';
import type { McrTableSnapshot, SeatSnapshot } from '../session/types.ts';
import { getActiveCustomMatItem, loadTableAppearance } from '../storage/tableAppearance.ts';

export type McrNanikiruMode = 'quiz' | 'answer' | 'compare';
export type McrNanikiruLayout = 'flat' | 'table2d' | 'table3d';

export interface McrNanikiruModelRec {
  id: string;
  name: string;
  shortName: string;
  color: string;
  bestLabel: string;
  bestTile?: number;
  bestProb: number;
  actualLabel?: string;
  actualProb?: number;
  candidates: Array<{
    label: string;
    tile?: number;
    prob: number;
    ev?: number;
    dealInProb?: number;
    eightFanProb?: number;
  }>;
}

export interface McrNanikiruSnapshot {
  roundWind: number;
  roundNumber: number;
  turnNumber: number;
  wallRemaining: number;
  viewerSeat: number;
  seatNames: [string, string, string, string];
  scores: [number, number, number, number];
  flowers: [number, number, number, number];
  rivers: [RiverTile[], RiverTile[], RiverTile[], RiverTile[]];
  melds: [McrMeld[], McrMeld[], McrMeld[], McrMeld[]];
  hand: number[];
  hasDrawn: boolean;
  actualLabel?: string;
  models: McrNanikiruModelRec[];
}

const FONT_STACK = 'Pretendard, "Noto Sans KR", -apple-system, BlinkMacSystemFont, sans-serif';
const svgImgCache = new Map<string, Promise<HTMLImageElement | null>>();

function loadTileImg(tileId: number): Promise<HTMLImageElement | null> {
  const code = tileId >= 0 ? tileIdToCode(tileId) : 'back';
  const cached = svgImgCache.get(code);
  if (cached) return cached;

  const p = new Promise<HTMLImageElement | null>((resolve) => {
    if (tileId < 0) {
      resolve(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = tileSvgUrl(code);
  });
  svgImgCache.set(code, p);
  return p;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function drawTileBox(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | null,
  x: number,
  y: number,
  w: number,
  h: number,
  opts?: { highlight?: 'best' | 'actual' | 'none'; dimmed?: boolean; back?: boolean; rotate?: number },
): void {
  ctx.save();
  if (opts?.dimmed) ctx.globalAlpha = 0.64;

  if (opts?.rotate) {
    ctx.translate(x + w / 2, y + h / 2);
    ctx.rotate(opts.rotate);
    x = -w / 2;
    y = -h / 2;
  }

  ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 1.5;
  roundRect(ctx, x, y, w, h, Math.max(3.5, w * 0.12));

  if (opts?.back) {
    const bg = ctx.createLinearGradient(x, y, x, y + h);
    bg.addColorStop(0, '#ecc77c');
    bg.addColorStop(0.55, '#dda94e');
    bg.addColorStop(1, '#b37d26');
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#8a5d17';
    ctx.stroke();
    ctx.restore();
    return;
  }

  ctx.fillStyle = '#fffef9';
  ctx.fill();
  ctx.shadowColor = 'transparent';

  ctx.lineWidth = opts?.highlight === 'best' ? 2.6 : opts?.highlight === 'actual' ? 2.2 : 1.1;
  ctx.strokeStyle =
    opts?.highlight === 'best'
      ? '#10b981'
      : opts?.highlight === 'actual'
        ? '#f59e0b'
        : 'rgba(100, 90, 72, 0.55)';
  ctx.stroke();

  if (img) {
    const pad = Math.max(1.5, w * 0.06);
    ctx.drawImage(img, x + pad, y + pad, w - pad * 2, h - pad * 2);
  }
  ctx.restore();
}

async function preloadSnapTileImages(
  snap: McrNanikiruSnapshot,
): Promise<Map<number, HTMLImageElement | null>> {
  const tileIds = new Set<number>();
  for (const t of snap.hand) tileIds.add(t);
  for (const mList of snap.melds) {
    for (const m of mList) for (const t of m.tiles) tileIds.add(t);
  }
  for (const rList of snap.rivers) {
    for (const rv of rList) if (!rv.claimed) tileIds.add(rv.tile);
  }
  const imgMap = new Map<number, HTMLImageElement | null>();
  await Promise.all(
    Array.from(tileIds).map(async (tid) => {
      imgMap.set(tid, await loadTileImg(tid));
    }),
  );
  return imgMap;
}

/** Shared dark-theme Answer / Compare footer card used by `flat` and `table3d` layouts. */
function drawDarkResultCard(
  ctx: CanvasRenderingContext2D,
  snap: McrNanikiruSnapshot,
  mode: McrNanikiruMode,
  W: number,
  boxY: number,
): void {
  const primaryModel = snap.models[0] ?? null;
  if (mode === 'answer' && primaryModel) {
    roundRect(ctx, 30, boxY, W - 60, 130, 14);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(52, 211, 153, 0.35)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.fillStyle = primaryModel.color || '#6ee7b7';
    ctx.font = `800 15px ${FONT_STACK}`;
    ctx.textAlign = 'left';
    ctx.fillText(`AI 추천 · ${primaryModel.name}`, 48, boxY + 30);

    if (snap.actualLabel) {
      ctx.fillStyle = '#fde68a';
      ctx.font = `700 13px ${FONT_STACK}`;
      ctx.textAlign = 'right';
      ctx.fillText(`실제 선택: ${snap.actualLabel}`, W - 48, boxY + 30);
      ctx.textAlign = 'left';
    }

    const cands = primaryModel.candidates.slice(0, 4);
    const cardW = (W - 96 - (cands.length - 1) * 12) / Math.max(1, cands.length);
    cands.forEach((c, i) => {
      const cx = 48 + i * (cardW + 12);
      const cy = boxY + 46;
      roundRect(ctx, cx, cy, cardW, 68, 10);
      ctx.fillStyle = i === 0 ? 'rgba(16, 185, 129, 0.16)' : 'rgba(255, 255, 255, 0.05)';
      ctx.fill();
      ctx.strokeStyle = i === 0 ? 'rgba(52, 211, 153, 0.6)' : 'rgba(148, 163, 184, 0.2)';
      ctx.stroke();

      ctx.fillStyle = '#f8fafc';
      ctx.font = `800 16px ${FONT_STACK}`;
      ctx.fillText(`${i + 1}위 ${c.label}`, cx + 12, cy + 28);
      ctx.fillStyle = i === 0 ? '#6ee7b7' : '#93c5fd';
      ctx.font = `800 15px ${FONT_STACK}`;
      ctx.textAlign = 'right';
      ctx.fillText(`${Math.round(c.prob * 100)}%`, cx + cardW - 12, cy + 28);
      ctx.textAlign = 'left';

      const subParts: string[] = [];
      if (c.eightFanProb !== undefined) subParts.push(`8점 ${Math.round(c.eightFanProb * 100)}%`);
      if (c.dealInProb !== undefined) subParts.push(`방총 ${(c.dealInProb * 100).toFixed(1)}%`);
      ctx.fillStyle = '#94a3b8';
      ctx.font = `600 12px ${FONT_STACK}`;
      ctx.fillText(subParts.join(' · ') || '정책 확률 기준', cx + 12, cy + 52);
    });
  } else if (mode === 'compare' && snap.models.length > 0) {
    const rows = snap.models.slice(0, 6);
    roundRect(ctx, 30, boxY, W - 60, 48 + rows.length * 54, 14);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(99, 102, 241, 0.35)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.fillStyle = '#c7d2fe';
    ctx.font = `800 15px ${FONT_STACK}`;
    ctx.textAlign = 'left';
    ctx.fillText(`다중 AI 모델별 추천 비교 (${rows.length}종)`, 48, boxY + 30);

    rows.forEach((m, idx) => {
      const ry = boxY + 46 + idx * 54;
      roundRect(ctx, 44, ry, W - 88, 44, 9);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.04)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(62, ry + 22, 5, 0, Math.PI * 2);
      ctx.fillStyle = m.color || '#818cf8';
      ctx.fill();

      ctx.fillStyle = '#f8fafc';
      ctx.font = `800 13.5px ${FONT_STACK}`;
      ctx.fillText(m.shortName, 76, ry + 27);

      let bx = 210;
      m.candidates.slice(0, 3).forEach((c, ci) => {
        const txt = `${c.label} ${Math.round(c.prob * 100)}%`;
        ctx.font = ci === 0 ? `800 13px ${FONT_STACK}` : `600 12.5px ${FONT_STACK}`;
        const bw = ctx.measureText(txt).width + 20;
        roundRect(ctx, bx, ry + 9, bw, 26, 7);
        ctx.fillStyle = ci === 0 ? 'rgba(16, 185, 129, 0.22)' : 'rgba(148, 163, 184, 0.12)';
        ctx.fill();
        ctx.fillStyle = ci === 0 ? '#6ee7b7' : '#cbd5e1';
        ctx.fillText(txt, bx + 10, ry + 27);
        bx += bw + 8;
      });
    });
  }
}

/** Shared viewer hand strip renderer with optional AI probability bars above tiles. */
function drawViewerHandStrip(
  ctx: CanvasRenderingContext2D,
  snap: McrNanikiruSnapshot,
  imgMap: Map<number, HTMLImageElement | null>,
  mode: McrNanikiruMode,
  W: number,
  handBoxY: number,
  theme: 'dark' | 'warm',
): void {
  const primaryModel = snap.models[0] ?? null;
  const tileProbMap = new Map<number, number>();
  if (mode !== 'quiz' && primaryModel) {
    for (const c of primaryModel.candidates) {
      if (c.tile !== undefined) {
        tileProbMap.set(c.tile, Math.max(tileProbMap.get(c.tile) ?? 0, c.prob));
      }
    }
  }

  const boxH = mode === 'quiz' ? 108 : 164;
  roundRect(ctx, 30, handBoxY, W - 60, boxH, 15);
  ctx.fillStyle = theme === 'warm' ? '#faf7f0' : 'rgba(20, 34, 52, 0.84)';
  ctx.fill();
  ctx.strokeStyle = theme === 'warm' ? '#d4c9b4' : 'rgba(96, 165, 250, 0.28)';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  const tileW = 52;
  const tileH = 72;
  const gap = 4;
  const handCount = snap.hand.length;
  const selfMelds = snap.melds[snap.viewerSeat] ?? [];
  const meldTileCount = selfMelds.reduce((s, m) => s + m.tiles.length, 0);
  const totalHandW =
    handCount * (tileW + gap) +
    (snap.hasDrawn ? 14 : 0) +
    (meldTileCount > 0 ? 18 + meldTileCount * 38 + selfMelds.length * 8 : 0);
  let tx = Math.max(46, (W - totalHandW) / 2);
  const tileY = mode === 'quiz' ? handBoxY + 18 : handBoxY + 72;

  const bestTileId = mode !== 'quiz' ? primaryModel?.bestTile : undefined;
  snap.hand.forEach((tid, i) => {
    const isDrawn = snap.hasDrawn && i === handCount - 1;
    if (isDrawn) tx += 14;

    const prob = tileProbMap.get(tid) ?? 0;
    const isBest = bestTileId !== undefined && tid === bestTileId;

    if (mode !== 'quiz' && prob >= 0.01) {
      const barH = Math.max(4, Math.round(prob * 44));
      const barX = tx + (tileW - 22) / 2;
      const barY = tileY - 8 - barH;
      roundRect(ctx, barX, barY, 22, barH, 4);
      ctx.fillStyle = isBest ? '#10b981' : '#3b82f6';
      ctx.fill();
      ctx.fillStyle =
        theme === 'warm'
          ? isBest
            ? '#047857'
            : '#334155'
          : isBest
            ? '#6ee7b7'
            : '#cbd5e1';
      ctx.font = `800 11px ${FONT_STACK}`;
      ctx.textAlign = 'center';
      ctx.fillText(`${Math.round(prob * 100)}%`, tx + tileW / 2, barY - 4);
      ctx.textAlign = 'left';
    }

    drawTileBox(ctx, imgMap.get(tid) ?? null, tx, tileY, tileW, tileH, {
      highlight: isBest ? 'best' : 'none',
    });
    tx += tileW + gap;
  });

  if (selfMelds.length > 0) {
    tx += 14;
    for (const m of selfMelds) {
      for (const t of m.tiles) {
        drawTileBox(ctx, imgMap.get(t) ?? null, tx, tileY + 20, 36, 52, {
          back: m.type === 'ankan',
        });
        tx += 38;
      }
      tx += 8;
    }
  }
}

/**
 * 1) Flat Card Layout (`flat`) — sleek dark studio card (평면 나니키루)
 */
async function renderFlatNanikiruCanvas(
  snap: McrNanikiruSnapshot,
  mode: McrNanikiruMode,
  hideNicknames: boolean,
): Promise<HTMLCanvasElement> {
  const dpr = 2;
  const W = 980;
  const hasModels = snap.models.length > 0 && mode !== 'quiz';
  const compareRows = mode === 'compare' ? Math.min(6, snap.models.length) : hasModels ? 1 : 0;
  const handBoxH = mode === 'quiz' ? 108 : 164;
  const H =
    mode === 'quiz'
      ? 264 + handBoxH + 42
      : mode === 'answer'
        ? 264 + handBoxH + 16 + 130 + 38
        : 264 + handBoxH + 16 + 48 + compareRows * 54 + 38;

  const canvas = document.createElement('canvas');
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(dpr, dpr);

  const imgMap = await preloadSnapTileImages(snap);

  const bgGrad = ctx.createLinearGradient(0, 0, W, H);
  bgGrad.addColorStop(0, '#0b1220');
  bgGrad.addColorStop(0.55, '#111b2e');
  bgGrad.addColorStop(1, '#0d1526');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, W, H);

  const accentGrad = ctx.createLinearGradient(0, 0, W, 0);
  accentGrad.addColorStop(0, '#3b82f6');
  accentGrad.addColorStop(0.5, '#8b5cf6');
  accentGrad.addColorStop(1, '#10b981');
  ctx.fillStyle = accentGrad;
  ctx.fillRect(0, 0, W, 4);

  const roundKo = `${WIND_CHARS[snap.roundWind]}${snap.roundNumber}국`;
  const selfWindKo = `${WIND_NAMES_KO[snap.viewerSeat]}가`;
  const modeTag =
    mode === 'quiz'
      ? '무엇을 버릴까요? · 평면 나니키루'
      : mode === 'compare'
        ? 'AI 모델별 비교'
        : 'AI 복기 정답';

  ctx.fillStyle = '#f8fafc';
  ctx.font = `800 24px ${FONT_STACK}`;
  ctx.fillText(`작연 · ${roundKo} ${snap.turnNumber}순`, 30, 44);

  const pills = [
    `자풍 ${selfWindKo}`,
    `남은 패 ${snap.wallRemaining}장`,
    `화패 ${snap.flowers[snap.viewerSeat]}장`,
    '국표마작 (최소 8점)',
  ];
  let px = 30;
  ctx.font = `700 13px ${FONT_STACK}`;
  for (const text of pills) {
    const tw = ctx.measureText(text).width + 20;
    roundRect(ctx, px, 58, tw, 26, 13);
    ctx.fillStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#cbd5e1';
    ctx.fillText(text, px + 10, 76);
    px += tw + 8;
  }

  ctx.font = `800 13px ${FONT_STACK}`;
  const mtW = ctx.measureText(modeTag).width + 24;
  roundRect(ctx, W - 30 - mtW, 24, mtW, 30, 15);
  ctx.fillStyle = mode === 'quiz' ? 'rgba(245, 158, 11, 0.2)' : 'rgba(16, 185, 129, 0.2)';
  ctx.fill();
  ctx.strokeStyle = mode === 'quiz' ? 'rgba(251, 191, 36, 0.55)' : 'rgba(52, 211, 153, 0.55)';
  ctx.stroke();
  ctx.fillStyle = mode === 'quiz' ? '#fde68a' : '#6ee7b7';
  ctx.fillText(modeTag, W - 30 - mtW + 12, 44);

  roundRect(ctx, 30, 100, W - 60, 148, 14);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.18)';
  ctx.lineWidth = 1;
  ctx.stroke();

  const relOrder = [
    { rel: 0, label: '나' },
    { rel: 1, label: '하가' },
    { rel: 2, label: '대면' },
    { rel: 3, label: '상가' },
  ];
  const colW = (W - 92) / 2;
  relOrder.forEach(({ rel, label }, idx) => {
    const abs = (snap.viewerSeat + rel) % 4;
    const cx = 46 + (idx % 2) * (colW + 16);
    const cy = 114 + Math.floor(idx / 2) * 66;
    const displayName = hideNicknames ? `${WIND_NAMES_KO[abs]}가` : snap.seatNames[abs];
    const scoreStr = snap.scores[abs] > 0 ? `+${snap.scores[abs]}` : `${snap.scores[abs]}`;

    ctx.fillStyle = rel === 0 ? '#60a5fa' : '#94a3b8';
    ctx.font = `800 12px ${FONT_STACK}`;
    ctx.fillText(`${WIND_NAMES_KO[abs]}가(${label})`, cx, cy + 12);
    ctx.fillStyle = '#e2e8f0';
    ctx.font = `700 12px ${FONT_STACK}`;
    ctx.fillText(`${displayName} · ${scoreStr}점 · 화×${snap.flowers[abs]}`, cx + 76, cy + 12);

    const visRiver = snap.rivers[abs].filter((r) => !r.claimed).slice(-14);
    visRiver.forEach((rv, ri) => {
      drawTileBox(ctx, imgMap.get(rv.tile) ?? null, cx + ri * 28, cy + 20, 25, 34, {
        dimmed: rv.tsumogiri,
      });
    });
    if (visRiver.length === 0) {
      ctx.fillStyle = '#475569';
      ctx.font = `500 11px ${FONT_STACK}`;
      ctx.fillText('버림패 없음', cx, cy + 40);
    }
  });

  drawViewerHandStrip(ctx, snap, imgMap, mode, W, 264, 'dark');

  if (mode !== 'quiz') {
    drawDarkResultCard(ctx, snap, mode, W, 264 + handBoxH + 16);
  }

  ctx.fillStyle = '#64748b';
  ctx.font = `600 12px ${FONT_STACK}`;
  ctx.textAlign = 'left';
  ctx.fillText('작연 (雀宴 · Mahjong Party) · mahjong-party.cnabe.stream', 30, H - 14);

  return canvas;
}

/**
 * 2) Warm 4-Seat Pinwheel Tabletop Layout (`table2d`) — ported from paipu-review's `nanikiruShare.ts`
 */
async function renderTable2DNanikiruCanvas(
  snap: McrNanikiruSnapshot,
  mode: McrNanikiruMode,
  hideNicknames: boolean,
): Promise<HTMLCanvasElement> {
  const dpr = 2;
  const W = 940;
  const pad = 16;
  const innerW = W - pad * 2;
  const headH = 44;
  const boardH = 600;
  const handH = mode === 'quiz' ? 108 : 164;
  const hasModels = snap.models.length > 0 && mode !== 'quiz';
  const compareRows = mode === 'compare' ? Math.min(6, snap.models.length) : hasModels ? 1 : 0;
  const resultH =
    mode === 'quiz'
      ? 0
      : mode === 'answer'
        ? 144
        : 62 + compareRows * 54;
  const H = pad + headH + 10 + boardH + 12 + handH + (resultH ? resultH + 12 : 0) + 28;

  const canvas = document.createElement('canvas');
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(dpr, dpr);

  const imgMap = await preloadSnapTileImages(snap);

  // Warm paipu-review studio parchment backdrop
  ctx.fillStyle = '#efe8d8';
  ctx.fillRect(0, 0, W, H);

  // Header strip
  roundRect(ctx, pad, pad, innerW, headH, 10);
  ctx.fillStyle = '#faf7f0';
  ctx.fill();
  ctx.strokeStyle = '#d4c9b4';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  const roundKo = `${WIND_CHARS[snap.roundWind]}${snap.roundNumber}국`;
  const hy = pad + headH / 2;

  roundRect(ctx, pad + 12, hy - 11, 68, 22, 11);
  ctx.fillStyle = '#e0f2fe';
  ctx.fill();
  ctx.strokeStyle = '#0284c7';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = '#0369a1';
  ctx.font = `800 11px ${FONT_STACK}`;
  ctx.textAlign = 'center';
  ctx.fillText('국표마작', pad + 46, hy + 4);

  ctx.textAlign = 'left';
  ctx.fillStyle = '#1c1610';
  ctx.font = `800 14.5px ${FONT_STACK}`;
  ctx.fillText(
    `${roundKo} · ${snap.turnNumber}순 · 남은 패 ${snap.wallRemaining}장 · 자풍 ${WIND_NAMES_KO[snap.viewerSeat]}가`,
    pad + 90,
    hy + 5,
  );

  const tagTxt =
    mode === 'quiz' ? '입체 나니키루' : mode === 'compare' ? '입체 · 모델 비교' : '입체 · AI 정답';
  ctx.font = `800 12px ${FONT_STACK}`;
  const tagW = ctx.measureText(tagTxt).width + 22;
  roundRect(ctx, pad + innerW - tagW - 12, hy - 12, tagW, 24, 12);
  ctx.fillStyle = mode === 'quiz' ? '#1e293b' : '#15803d';
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.fillText(tagTxt, pad + innerW - tagW / 2 - 12, hy + 4.5);

  // Pinwheel tabletop card
  const boardY = pad + headH + 10;
  roundRect(ctx, pad, boardY, innerW, boardH, 14);
  ctx.fillStyle = '#f5f0e4';
  ctx.fill();
  ctx.strokeStyle = '#cbbca3';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  const cx = pad + innerW / 2;
  const cy = boardY + boardH / 2 + 12;
  const cbW = 196;
  const cbH = 196;

  // Subtle diagonal felt guide lines
  ctx.save();
  ctx.beginPath();
  roundRect(ctx, pad + 2, boardY + 2, innerW - 4, boardH - 4, 12);
  ctx.clip();
  ctx.strokeStyle = 'rgba(156, 134, 100, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pad, boardY);
  ctx.lineTo(pad + innerW, boardY + boardH);
  ctx.moveTo(pad + innerW, boardY);
  ctx.lineTo(pad, boardY + boardH);
  ctx.stroke();
  ctx.restore();

  // Center compass box
  roundRect(ctx, cx - cbW / 2, cy - cbH / 2, cbW, cbH, 14);
  ctx.fillStyle = '#e2dac9';
  ctx.fill();
  ctx.strokeStyle = '#bfb198';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#1c1610';
  ctx.font = `900 22px ${FONT_STACK}`;
  ctx.fillText(`${WIND_CHARS[snap.roundWind]}${snap.roundNumber}局`, cx, cy - 6);
  ctx.fillStyle = '#4a3f32';
  ctx.font = `700 13px ${FONT_STACK}`;
  ctx.fillText(`남은 패 ${snap.wallRemaining}장`, cx, cy + 16);
  ctx.fillStyle = '#6b5c47';
  ctx.font = `700 11.5px ${FONT_STACK}`;
  ctx.fillText('국표 8점 최소 화료', cx, cy + 34);

  // 4 rotated seat rivers, melds, concealed backs, compass scores & nameplates
  for (let rel = 0; rel < 4; rel++) {
    const abs = (snap.viewerSeat + rel) % 4;
    const angle = rel === 0 ? 0 : rel === 1 ? -Math.PI / 2 : rel === 2 ? Math.PI : Math.PI / 2;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);

    // Inner compass wind + score + flower badge
    const sc = snap.scores[abs];
    const scStr = sc > 0 ? `+${sc}` : `${sc}`;
    const flCnt = snap.flowers[abs];
    ctx.textAlign = 'center';
    ctx.font = `800 13px ${FONT_STACK}`;
    ctx.fillStyle = abs === 0 ? '#b91c1c' : '#26201a';
    ctx.fillText(
      `${WIND_NAMES_KO[abs]} ${scStr}${flCnt > 0 ? ` · 화×${flCnt}` : ''}`,
      0,
      cbH / 2 - 10,
    );

    // River tiles (up to 4 rows of 6)
    const visRiver = snap.rivers[abs].filter((r) => !r.claimed).slice(0, 24);
    const is4Row = visRiver.length > 18;
    const tw = is4Row ? 29 : 32;
    const th = is4Row ? 38 : 43;
    const rg = 2;
    const startX = -((6 * tw + 5 * rg) / 2);
    const startY = cbH / 2 + 10;
    visRiver.forEach((rv, i) => {
      const row = Math.floor(i / 6);
      const col = i % 6;
      drawTileBox(
        ctx,
        imgMap.get(rv.tile) ?? null,
        startX + col * (tw + rg),
        startY + row * (th + 2),
        tw,
        th,
        { dimmed: rv.tsumogiri },
      );
    });

    // Opponent concealed backs + open melds
    const melds = snap.melds[abs] ?? [];
    if (rel !== 0) {
      const closedCount = Math.max(1, 13 - melds.length * 3);
      const bw = 25;
      const bh = 35;
      const bg = 1.5;
      const backY = rel === 2 ? 248 : 272;
      const meldCountTiles = melds.reduce((s, m) => s + m.tiles.length, 0);
      const totalOppW = closedCount * (bw + bg) + (meldCountTiles > 0 ? 10 + meldCountTiles * 24 : 0);
      let bx = -totalOppW / 2;
      for (let i = 0; i < closedCount; i++) {
        drawTileBox(ctx, null, bx, backY, bw, bh, { back: true });
        bx += bw + bg;
      }
      if (melds.length > 0) {
        bx += 8;
        for (const m of melds) {
          for (const t of m.tiles) {
            drawTileBox(ctx, imgMap.get(t) ?? null, bx, backY + 4, 22, 31, {
              back: m.type === 'ankan',
            });
            bx += 23;
          }
          bx += 4;
        }
      }

      if (!hideNicknames) {
        const pillY = rel === 2 ? 296 : 320;
        ctx.save();
        ctx.translate(0, pillY);
        if (rel === 2) ctx.rotate(Math.PI);
        const lbl = `${WIND_NAMES_KO[abs]}가 · ${snap.seatNames[abs]}`;
        ctx.font = `700 11px ${FONT_STACK}`;
        const nw = Math.min(180, ctx.measureText(lbl).width + 18);
        roundRect(ctx, -nw / 2, -10, nw, 20, 10);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.strokeStyle = '#c9bda6';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = '#26201a';
        ctx.textAlign = 'center';
        ctx.fillText(lbl, 0, 4);
        ctx.restore();
      }
    }

    ctx.restore();
  }

  // Hand strip below tabletop
  const handY = boardY + boardH + 12;
  drawViewerHandStrip(ctx, snap, imgMap, mode, W, handY, 'warm');

  if (mode !== 'quiz') {
    drawDarkResultCard(ctx, snap, mode, W, handY + handH + 12);
  }

  ctx.fillStyle = 'rgba(74, 62, 46, 0.78)';
  ctx.font = `600 11.5px ${FONT_STACK}`;
  ctx.textAlign = 'right';
  ctx.fillText('작연 (雀宴 · Mahjong Party) · mahjong-party.cnabe.stream', W - pad, H - 10);

  return canvas;
}

/**
 * 3) Live 3D Perspective Tabletop Layout (`table3d`) — uses McrTable3DRenderer!
 */
async function renderTable3DNanikiruCanvas(
  snap: McrNanikiruSnapshot,
  mode: McrNanikiruMode,
  hideNicknames: boolean,
): Promise<HTMLCanvasElement> {
  const dpr = 2;
  const W = 980;
  const headerH = 56;
  const stageW = W - 60;
  const stageH = 490;
  const handH = mode === 'quiz' ? 108 : 164;
  const hasModels = snap.models.length > 0 && mode !== 'quiz';
  const compareRows = mode === 'compare' ? Math.min(6, snap.models.length) : hasModels ? 1 : 0;
  const resultH =
    mode === 'quiz'
      ? 0
      : mode === 'answer'
        ? 144
        : 62 + compareRows * 54;
  const H = headerH + 10 + stageH + 14 + handH + (resultH ? resultH + 12 : 0) + 34;

  const canvas = document.createElement('canvas');
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(dpr, dpr);

  const imgMap = await preloadSnapTileImages(snap);

  // Build McrTableSnapshot for the offscreen 3D renderer
  const seats = [0, 1, 2, 3].map((s): SeatSnapshot => {
    const isSelf = s === snap.viewerSeat;
    const melds = snap.melds[s] ?? [];
    const flowerIds = Array.from({ length: Math.min(8, Math.max(0, snap.flowers[s])) }, (_, i) => TileId.F0 + i);
    return {
      seat: s,
      playerIdx: s,
      name: hideNicknames ? `${WIND_NAMES_KO[s]}가` : snap.seatNames[s],
      voiceId: '',
      isHuman: isSelf,
      score: snap.scores[s],
      concealedCount: isSelf ? snap.hand.length : Math.max(1, 13 - melds.length * 3),
      hand: isSelf ? [...snap.hand] : null,
      hasDrawn: isSelf && snap.hasDrawn,
      drawnTile: isSelf && snap.hasDrawn ? (snap.hand[snap.hand.length - 1] ?? null) : null,
      melds,
      flowers: flowerIds,
      river: snap.rivers[s] ?? [],
    };
  }) as [SeatSnapshot, SeatSnapshot, SeatSnapshot, SeatSnapshot];

  const tableSnap: McrTableSnapshot = {
    sessionKind: 'local',
    matchLength: 'one_round',
    roundIndex: 0,
    totalRounds: 1,
    roundWind: snap.roundWind,
    roundNumber: snap.roundNumber,
    phase: 'turn',
    currentSeat: snap.viewerSeat,
    viewerSeat: snap.viewerSeat,
    viewerPlayerIdx: snap.viewerSeat,
    wallRemaining: snap.wallRemaining,
    lastDiscarder: null,
    lastDiscardedTile: null,
    lastActionLabel: null,
    seats,
    viewerLegalActions: [],
    discardTenpaiMap: new Map(),
    currentTenpaiWaits: [],
    initFlowerSteps: [],
    recentFlowerStep: null,
    settlement: null,
    completedRounds: [],
    aiThinkingSeat: null,
    coachHints: null,
    coachEval: null,
    version: 1,
  };

  // Offscreen high-DPI 3D canvas render
  const off = document.createElement('canvas');
  off.width = stageW * dpr;
  off.height = stageH * dpr;
  off.style.width = `${stageW}px`;
  off.style.height = `${stageH}px`;
  const r3d = new McrTable3DRenderer(off);
  const prefs = loadTableAppearance();
  const activeImg = getActiveCustomMatItem(prefs);
  const darkTheme = document.documentElement.dataset.theme !== 'light';
  r3d.setThemes(
    prefs.matTheme,
    prefs.backTheme,
    activeImg ? '' : prefs.customMatColor,
    prefs.customBackColor,
    activeImg?.dataUrl || '',
    prefs.customSurroundColor,
    activeImg?.avgColor || '',
    darkTheme,
  );
  // Render twice after a tiny frame so SVG textures settle cleanly
  r3d.render(tableSnap);
  await new Promise((res) => setTimeout(res, 90));
  r3d.render(tableSnap);
  const anchors = r3d.getSeatPlateAnchors();

  // Studio background
  const bgGrad = ctx.createLinearGradient(0, 0, W, H);
  bgGrad.addColorStop(0, '#0b1220');
  bgGrad.addColorStop(0.55, '#111b2e');
  bgGrad.addColorStop(1, '#0d1526');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, W, H);

  const accentGrad = ctx.createLinearGradient(0, 0, W, 0);
  accentGrad.addColorStop(0, '#3b82f6');
  accentGrad.addColorStop(0.5, '#8b5cf6');
  accentGrad.addColorStop(1, '#10b981');
  ctx.fillStyle = accentGrad;
  ctx.fillRect(0, 0, W, 4);

  // Header
  const roundKo = `${WIND_CHARS[snap.roundWind]}${snap.roundNumber}국`;
  ctx.fillStyle = '#f8fafc';
  ctx.font = `800 22px ${FONT_STACK}`;
  ctx.textAlign = 'left';
  ctx.fillText(
    `작연 · ${roundKo} ${snap.turnNumber}순 · 자풍 ${WIND_NAMES_KO[snap.viewerSeat]}가 · 남은 패 ${snap.wallRemaining}장`,
    30,
    38,
  );

  const tagTxt =
    mode === 'quiz' ? '3D 입체 나니키루' : mode === 'compare' ? '3D 입체 · 모델 비교' : '3D 입체 · AI 정답';
  ctx.font = `800 13px ${FONT_STACK}`;
  const tagW = ctx.measureText(tagTxt).width + 24;
  roundRect(ctx, W - 30 - tagW, 16, tagW, 28, 14);
  ctx.fillStyle = mode === 'quiz' ? 'rgba(245, 158, 11, 0.22)' : 'rgba(16, 185, 129, 0.22)';
  ctx.fill();
  ctx.strokeStyle = mode === 'quiz' ? 'rgba(251, 191, 36, 0.55)' : 'rgba(52, 211, 153, 0.55)';
  ctx.stroke();
  ctx.fillStyle = mode === 'quiz' ? '#fde68a' : '#6ee7b7';
  ctx.textAlign = 'center';
  ctx.fillText(tagTxt, W - 30 - tagW / 2, 35);
  ctx.textAlign = 'left';

  // Composite 3D board cleanly inside rounded clip frame
  const stageX = 30;
  const stageY = headerH + 8;
  ctx.save();
  roundRect(ctx, stageX, stageY, stageW, stageH, 16);
  ctx.clip();
  ctx.drawImage(off, stageX, stageY, stageW, stageH);

  // Subtle floating opponent nameplates on the 3D stage
  const drawPlate = (ax: number, ay: number, abs: number, align: 'center' | 'left' | 'right') => {
    const sc = snap.scores[abs];
    const scStr = sc > 0 ? `+${sc}` : `${sc}`;
    const fl = snap.flowers[abs];
    const nm = hideNicknames ? `${WIND_NAMES_KO[abs]}가` : `${WIND_NAMES_KO[abs]}가 · ${snap.seatNames[abs]}`;
    const txt = `${nm}  ${scStr}${fl > 0 ? `  화×${fl}` : ''}`;
    ctx.font = `700 12px ${FONT_STACK}`;
    const pw = ctx.measureText(txt).width + 20;
    const ph = 24;
    const px =
      align === 'center'
        ? stageX + ax - pw / 2
        : align === 'left'
          ? Math.max(stageX + 8, stageX + ax - pw)
          : Math.min(stageX + stageW - pw - 8, stageX + ax);
    const py = Math.max(stageY + 8, Math.min(stageY + stageH - ph - 8, stageY + ay - ph / 2));
    roundRect(ctx, px, py, pw, ph, 8);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.fillText(txt, px + pw / 2, py + 16);
  };
  drawPlate(anchors.top.x, anchors.top.y, (snap.viewerSeat + 2) % 4, 'center');
  drawPlate(anchors.left.x, anchors.left.y, (snap.viewerSeat + 3) % 4, 'left');
  drawPlate(anchors.right.x, anchors.right.y, (snap.viewerSeat + 1) % 4, 'right');
  ctx.restore();

  // Outer border on 3D frame
  roundRect(ctx, stageX, stageY, stageW, stageH, 16);
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  r3d.dispose();

  // Hand strip below 3D board
  const handY = stageY + stageH + 14;
  drawViewerHandStrip(ctx, snap, imgMap, mode, W, handY, 'dark');

  if (mode !== 'quiz') {
    drawDarkResultCard(ctx, snap, mode, W, handY + handH + 12);
  }

  ctx.fillStyle = '#64748b';
  ctx.font = `600 12px ${FONT_STACK}`;
  ctx.textAlign = 'left';
  ctx.fillText('작연 (雀宴 · Mahjong Party) · mahjong-party.cnabe.stream', 30, H - 14);

  return canvas;
}

export async function renderMcrNanikiruCanvas(
  snap: McrNanikiruSnapshot,
  mode: McrNanikiruMode,
  hideNicknames: boolean,
  layout: McrNanikiruLayout = 'flat',
): Promise<HTMLCanvasElement> {
  if (layout === 'table2d') {
    return renderTable2DNanikiruCanvas(snap, mode, hideNicknames);
  }
  if (layout === 'table3d') {
    return renderTable3DNanikiruCanvas(snap, mode, hideNicknames);
  }
  return renderFlatNanikiruCanvas(snap, mode, hideNicknames);
}

export function openMcrNanikiruModal(
  snap: McrNanikiruSnapshot,
  initialMode: McrNanikiruMode = snap.models.length > 1 ? 'compare' : snap.models.length > 0 ? 'answer' : 'quiz',
  initialLayout?: McrNanikiruLayout,
): void {
  document.getElementById('mp-nanikiru-modal')?.remove();

  const hasOppBoardInfo = snap.rivers.some((r, idx) => idx !== snap.viewerSeat && r.length > 0);
  let mode: McrNanikiruMode = initialMode;
  let layout: McrNanikiruLayout = initialLayout ?? (hasOppBoardInfo ? 'table2d' : 'flat');
  let hideNicknames = true;
  let lastCanvas: HTMLCanvasElement | null = null;

  const overlay = document.createElement('div');
  overlay.id = 'mp-nanikiru-modal';
  overlay.className = 'mp-modal-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', '나니키루 이미지 만들기');

  const close = () => overlay.remove();

  const renderModal = async () => {
    const canShowAnswer = snap.models.length > 0;
    const canShowCompare = snap.models.length > 1;
    if (mode === 'answer' && !canShowAnswer) mode = 'quiz';
    if (mode === 'compare' && !canShowCompare) mode = canShowAnswer ? 'answer' : 'quiz';

    overlay.innerHTML = `
      <div class="mp-modal mp-nanikiru-dialog">
        <div class="mp-modal-head">
          <div>
            <h3>나니키루 (何切る) 이미지 만들기</h3>
            <p class="mp-sub" style="margin:3px 0 0">평면 카드 · 입체 2D 탁자 · 입체 3D 탁자 중 원하는 형식으로 고해상도 PNG를 저장·공유하세요.</p>
          </div>
          <button type="button" class="mp-btn mp-btn-sm" id="nk-close">닫기</button>
        </div>

        <div class="nk-toolbar">
          <div class="mp-seg-group" role="group" aria-label="이미지 형식">
            <button type="button" class="mp-seg-btn ${layout === 'flat' ? 'is-active' : ''}" data-nk-layout="flat">평면 카드</button>
            <button type="button" class="mp-seg-btn ${layout === 'table2d' ? 'is-active' : ''}" data-nk-layout="table2d">입체 (2D 탁자)</button>
            <button type="button" class="mp-seg-btn ${layout === 'table3d' ? 'is-active' : ''}" data-nk-layout="table3d">입체 (3D 탁자)</button>
          </div>
          <div class="mp-seg-group" role="group" aria-label="표시 내용">
            <button type="button" class="mp-seg-btn ${mode === 'quiz' ? 'is-active' : ''}" data-nk-mode="quiz">퀴즈용 (정답 숨김)</button>
            <button type="button" class="mp-seg-btn ${mode === 'answer' ? 'is-active' : ''}" data-nk-mode="answer" ${canShowAnswer ? '' : 'disabled'}>AI 정답 포함</button>
            <button type="button" class="mp-seg-btn ${mode === 'compare' ? 'is-active' : ''}" data-nk-mode="compare" ${canShowCompare ? '' : 'disabled'}>모델 비교 (${snap.models.length})</button>
          </div>
          <label class="mp-toggle" style="margin:0">
            <input type="checkbox" id="nk-hide-nicks" ${hideNicknames ? 'checked' : ''} />
            <span>닉네임 가리기</span>
          </label>
        </div>

        <div class="nk-preview-box" id="nk-preview-box">
          <span class="mp-sub">고해상도 PNG 미리보기 생성 중…</span>
        </div>

        <div class="nk-actions">
          <span class="mp-sub" id="nk-status"></span>
          <div style="display:flex;gap:8px">
            <button type="button" class="mp-btn" id="nk-copy-btn">클립보드 복사</button>
            <button type="button" class="mp-btn mp-btn-primary" id="nk-download-btn">PNG 이미지 저장</button>
          </div>
        </div>
      </div>
    `;

    overlay.querySelector('#nk-close')?.addEventListener('click', close);
    overlay.querySelectorAll<HTMLButtonElement>('[data-nk-layout]').forEach((b) => {
      b.addEventListener('click', () => {
        layout = b.dataset.nkLayout as McrNanikiruLayout;
        void renderModal();
      });
    });
    overlay.querySelectorAll<HTMLButtonElement>('[data-nk-mode]').forEach((b) => {
      b.addEventListener('click', () => {
        mode = b.dataset.nkMode as McrNanikiruMode;
        void renderModal();
      });
    });
    overlay.querySelector<HTMLInputElement>('#nk-hide-nicks')?.addEventListener('change', (e) => {
      hideNicknames = (e.target as HTMLInputElement).checked;
      void renderModal();
    });

    const previewBox = overlay.querySelector<HTMLElement>('#nk-preview-box');
    const statusEl = overlay.querySelector<HTMLElement>('#nk-status');

    try {
      lastCanvas = await renderMcrNanikiruCanvas(snap, mode, hideNicknames, layout);
      if (previewBox) {
        previewBox.innerHTML = '';
        lastCanvas.className = 'nk-preview-canvas';
        previewBox.appendChild(lastCanvas);
      }
    } catch (err) {
      if (previewBox) {
        previewBox.innerHTML = `<span class="mp-sub">이미지 생성 실패: ${err instanceof Error ? err.message : String(err)}</span>`;
      }
    }

    overlay.querySelector('#nk-copy-btn')?.addEventListener('click', async () => {
      if (!lastCanvas) return;
      try {
        const blob = await new Promise<Blob | null>((res) => lastCanvas!.toBlob(res, 'image/png'));
        if (!blob) throw new Error('PNG 생성 실패');
        const ClipboardItemCtor = (window as unknown as { ClipboardItem?: new (items: Record<string, Blob>) => ClipboardItem }).ClipboardItem;
        if (!ClipboardItemCtor || !navigator.clipboard?.write) {
          throw new Error('이 환경에서는 클립보드 이미지 복사를 지원하지 않아요. PNG 저장을 이용해 주세요.');
        }
        await navigator.clipboard.write([new ClipboardItemCtor({ 'image/png': blob })]);
        if (statusEl) statusEl.textContent = '✓ 클립보드에 이미지를 복사했어요!';
      } catch (err) {
        if (statusEl) statusEl.textContent = err instanceof Error ? err.message : '복사 실패';
      }
    });

    overlay.querySelector('#nk-download-btn')?.addEventListener('click', () => {
      if (!lastCanvas) return;
      const url = lastCanvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = url;
      a.download = `jakyeon-nanikiru-${layout}-${WIND_CHARS[snap.roundWind]}${snap.roundNumber}-${snap.turnNumber}t-${mode}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      if (statusEl) statusEl.textContent = '✓ PNG 이미지를 저장했어요!';
    });
  };

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
  document.body.appendChild(overlay);
  void renderModal();
}

export function formatTileNameForNanikiru(tileId: number): string {
  return tileNameKo(tileId);
}
