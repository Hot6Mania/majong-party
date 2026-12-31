/**
 * High-DPI MCR Nanikiru (何切る) & Multi-Model AI Review PNG Image Generator
 * (faithfully ported from paipu-review's `nanikiruShare.ts` for 작연 · Mahjong Party).
 *
 * Features:
 *  - Quiz mode (정답 숨김), Answer mode (AI 추천 포함), Multi-model Compare mode (모델 비교)
 *  - Live Retina Canvas preview using crisp `/tiles/*.svg` vector tiles
 *  - Nickname masking toggle for clean community sharing
 *  - 1-click Clipboard PNG copy + Cross-platform PNG file download
 */

import type { McrMeld, RiverTile } from '../mcr/mcrGame.ts';
import { WIND_CHARS, WIND_NAMES_KO, tileIdToCode, tileNameKo, tileSvgUrl } from '../mcr/tiles.ts';

export type McrNanikiruMode = 'quiz' | 'answer' | 'compare';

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
  const key = code;
  const cached = svgImgCache.get(key);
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
  svgImgCache.set(key, p);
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
  opts?: { highlight?: 'best' | 'actual' | 'none'; dimmed?: boolean },
): void {
  ctx.save();
  if (opts?.dimmed) ctx.globalAlpha = 0.64;

  // Drop shadow & crisp ivory card face
  ctx.shadowColor = 'rgba(0, 0, 0, 0.38)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 2;
  roundRect(ctx, x, y, w, h, Math.max(4, w * 0.12));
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
    const pad = Math.max(2, w * 0.06);
    ctx.drawImage(img, x + pad, y + pad, w - pad * 2, h - pad * 2);
  }
  ctx.restore();
}

export async function renderMcrNanikiruCanvas(
  snap: McrNanikiruSnapshot,
  mode: McrNanikiruMode,
  hideNicknames: boolean,
): Promise<HTMLCanvasElement> {
  const dpr = 2;
  const W = 980;
  const hasModels = snap.models.length > 0 && mode !== 'quiz';
  const compareRows = mode === 'compare' ? Math.min(6, snap.models.length) : hasModels ? 1 : 0;
  const H = mode === 'quiz' ? 470 : mode === 'answer' ? 620 : 540 + compareRows * 56;

  const canvas = document.createElement('canvas');
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(dpr, dpr);

  // Preload all needed tile SVGs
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

  // 1. Rich deep slate-navy studio backdrop
  const bgGrad = ctx.createLinearGradient(0, 0, W, H);
  bgGrad.addColorStop(0, '#0b1220');
  bgGrad.addColorStop(0.55, '#111b2e');
  bgGrad.addColorStop(1, '#0d1526');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, W, H);

  // Subtle top accent bar
  const accentGrad = ctx.createLinearGradient(0, 0, W, 0);
  accentGrad.addColorStop(0, '#3b82f6');
  accentGrad.addColorStop(0.5, '#8b5cf6');
  accentGrad.addColorStop(1, '#10b981');
  ctx.fillStyle = accentGrad;
  ctx.fillRect(0, 0, W, 4);

  // 2. Header bar: Round info + MCR badge + watermark
  const roundKo = `${WIND_CHARS[snap.roundWind]}${snap.roundNumber}국`;
  const selfWindKo = `${WIND_NAMES_KO[snap.viewerSeat]}가`;
  const modeTag =
    mode === 'quiz' ? '무엇을 버릴까요? · 나니키루' : mode === 'compare' ? 'AI 모델별 비교' : 'AI 복기 정답';

  ctx.fillStyle = '#f8fafc';
  ctx.font = `800 24px ${FONT_STACK}`;
  ctx.fillText(`작연 · ${roundKo} ${snap.turnNumber}순`, 30, 44);

  // Info pills
  const pills = [
    `자풍 ${selfWindKo}`,
    `남은 패 ${snap.wallRemaining}장`,
    `화패 ${snap.flowers[snap.viewerSeat]}장`,
    `국표마작 (최소 8점)`,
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

  // Right mode chip
  ctx.font = `800 13px ${FONT_STACK}`;
  const mtW = ctx.measureText(modeTag).width + 24;
  roundRect(ctx, W - 30 - mtW, 24, mtW, 30, 15);
  ctx.fillStyle =
    mode === 'quiz' ? 'rgba(245, 158, 11, 0.2)' : 'rgba(16, 185, 129, 0.2)';
  ctx.fill();
  ctx.strokeStyle =
    mode === 'quiz' ? 'rgba(251, 191, 36, 0.55)' : 'rgba(52, 211, 153, 0.55)';
  ctx.stroke();
  ctx.fillStyle = mode === 'quiz' ? '#fde68a' : '#6ee7b7';
  ctx.fillText(modeTag, W - 30 - mtW + 12, 44);

  // 3. Compact 4-seat rivers & scores card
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

  // 4. Viewer Hand + Probability Bars (when mode !== 'quiz')
  const primaryModel = snap.models[0] ?? null;
  const tileProbMap = new Map<number, number>();
  if (mode !== 'quiz' && primaryModel) {
    for (const c of primaryModel.candidates) {
      if (c.tile !== undefined) {
        tileProbMap.set(c.tile, Math.max(tileProbMap.get(c.tile) ?? 0, c.prob));
      }
    }
  }

  const handBoxY = 264;
  roundRect(ctx, 30, handBoxY, W - 60, 168, 16);
  ctx.fillStyle = 'rgba(20, 34, 52, 0.78)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(96, 165, 250, 0.25)';
  ctx.stroke();

  const tileW = 54;
  const tileH = 74;
  const gap = 4;
  const handCount = snap.hand.length;
  const selfMelds = snap.melds[snap.viewerSeat] ?? [];
  const meldTileCount = selfMelds.reduce((s, m) => s + m.tiles.length, 0);
  const totalHandW =
    handCount * (tileW + gap) +
    (snap.hasDrawn ? 14 : 0) +
    (meldTileCount > 0 ? 18 + meldTileCount * 38 + selfMelds.length * 8 : 0);
  let tx = Math.max(48, (W - totalHandW) / 2);
  const tileY = handBoxY + 74;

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
      ctx.fillStyle = isBest ? '#6ee7b7' : '#cbd5e1';
      ctx.font = `800 11px ${FONT_STACK}`;
      const pctTxt = `${Math.round(prob * 100)}%`;
      const ptW = ctx.measureText(pctTxt).width;
      ctx.fillText(pctTxt, tx + (tileW - ptW) / 2, barY - 4);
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
        drawTileBox(ctx, imgMap.get(t) ?? null, tx, tileY + 20, 36, 52);
        tx += 38;
      }
      tx += 8;
    }
  }

  // 5. Answer / Multi-Model Compare Section
  if (mode === 'answer' && primaryModel) {
    const boxY = 448;
    roundRect(ctx, 30, boxY, W - 60, 130, 14);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(52, 211, 153, 0.35)';
    ctx.stroke();

    ctx.fillStyle = primaryModel.color || '#6ee7b7';
    ctx.font = `800 15px ${FONT_STACK}`;
    ctx.fillText(`AI 추천 · ${primaryModel.name}`, 48, boxY + 30);

    if (snap.actualLabel) {
      ctx.fillStyle = '#fde68a';
      ctx.font = `700 13px ${FONT_STACK}`;
      ctx.fillText(`실제 선택: ${snap.actualLabel}`, W - 260, boxY + 30);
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
      ctx.fillText(`${Math.round(c.prob * 100)}%`, cx + cardW - 52, cy + 28);

      const subParts: string[] = [];
      if (c.eightFanProb !== undefined) subParts.push(`8점 ${Math.round(c.eightFanProb * 100)}%`);
      if (c.dealInProb !== undefined) subParts.push(`방총 ${(c.dealInProb * 100).toFixed(1)}%`);
      ctx.fillStyle = '#94a3b8';
      ctx.font = `600 12px ${FONT_STACK}`;
      ctx.fillText(subParts.join(' · ') || '정책 확률 기준', cx + 12, cy + 52);
    });
  } else if (mode === 'compare' && snap.models.length > 0) {
    const boxY = 448;
    const rows = snap.models.slice(0, 6);
    roundRect(ctx, 30, boxY, W - 60, 48 + rows.length * 54, 14);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(99, 102, 241, 0.35)';
    ctx.stroke();

    ctx.fillStyle = '#c7d2fe';
    ctx.font = `800 15px ${FONT_STACK}`;
    ctx.fillText(`다중 AI 모델별 추천 비교 (${rows.length}종)`, 48, boxY + 30);

    rows.forEach((m, idx) => {
      const ry = boxY + 46 + idx * 54;
      roundRect(ctx, 44, ry, W - 88, 44, 9);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.04)';
      ctx.fill();

      // Model color dot + name
      ctx.beginPath();
      ctx.arc(62, ry + 22, 5, 0, Math.PI * 2);
      ctx.fillStyle = m.color || '#818cf8';
      ctx.fill();

      ctx.fillStyle = '#f8fafc';
      ctx.font = `800 13.5px ${FONT_STACK}`;
      ctx.fillText(m.shortName, 76, ry + 27);

      // Top 3 candidates inline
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

  // Footer watermark
  ctx.fillStyle = '#64748b';
  ctx.font = `600 12px ${FONT_STACK}`;
  ctx.fillText('작연 (雀宴 · Mahjong Party) · mahjong-party.cnabe.stream', 30, H - 16);

  return canvas;
}

export function openMcrNanikiruModal(
  snap: McrNanikiruSnapshot,
  initialMode: McrNanikiruMode = snap.models.length > 1 ? 'compare' : snap.models.length > 0 ? 'answer' : 'quiz',
): void {
  document.getElementById('mp-nanikiru-modal')?.remove();

  let mode: McrNanikiruMode = initialMode;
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
            <p class="mp-sub" style="margin:3px 0 0">현재 국면을 고해상도 PNG 카드로 저장하거나 바로 복사해 공유할 수 있어요.</p>
          </div>
          <button type="button" class="mp-btn mp-btn-sm" id="nk-close">닫기</button>
        </div>

        <div class="nk-toolbar">
          <div class="mp-seg-group">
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
      lastCanvas = await renderMcrNanikiruCanvas(snap, mode, hideNicknames);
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
      a.download = `jakyeon-nanikiru-${WIND_CHARS[snap.roundWind]}${snap.roundNumber}-${snap.turnNumber}t-${mode}.png`;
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
