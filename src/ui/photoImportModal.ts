/**
 * Offline Mahjong Photo Import & Recognition Modal (`사진으로 국면 만들기`).
 *
 * Ported faithfully from paipu-review's `photoImportModal.ts` and adapted natively
 * to 작연(雀宴 · Mahjong Party) MCR rules & Modern UI design system (sharp 0px geometry,
 * deep-navy striped header, skewed yellow primary CTA, inline SVG icons).
 */

import { WIND_NAMES_KO, tileIdToCode, tileIdToShorthand, tileNameKo, tileSvgUrl } from '../mcr/tiles.ts';
import {
  downloadVisionModel,
  getVisionModelMeta,
  importVisionModelFile,
  VISION_YOLO_MODEL,
  type StoredVisionModelMeta,
  type VisionDownloadProgress,
} from '../storage/mcrVisionVault.ts';
import {
  bitmapToPreviewDataUrl,
  decodeImageFile,
  detectFlatHandPhoto,
  detectTablePhoto,
  type VisionProgress,
} from '../vision/mahjongYoloClient.ts';
import type {
  McrPhotoScenarioBuildResult,
  NormalizedRect,
  PhotoRecognitionMode,
  PhotoRefContext,
  TileDetection,
} from '../vision/mahjongYoloTypes.ts';
import {
  buildFlatMcrScenarioFromDetections,
  buildTableMcrScenarioFromDetections,
  LOW_CONF_THRESHOLD,
} from '../vision/photoToMcrScenario.ts';

export interface PhotoImportApplyPayload {
  result: McrPhotoScenarioBuildResult;
  refContext: PhotoRefContext;
}

export interface PhotoImportModalOptions {
  initialMode?: PhotoRecognitionMode;
  initialRoundWind?: number;
  initialRoundNumber?: number;
  initialViewerSeat?: number;
  initialPhotoFile?: File;
  onApply: (payload: PhotoImportApplyPayload) => void;
  onClose?: () => void;
}

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function relSeatRoleKo(seat: number, viewerSeat: number): string {
  const rel = (seat - viewerSeat + 4) % 4;
  return rel === 0 ? '내' : rel === 1 ? '하가' : rel === 2 ? '대면' : '상가';
}

const ALL_NORMAL_TILES: readonly number[] = Array.from({ length: 34 }, (_, i) => i);

const ICO_CAMERA = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><path d="M23 19H1V8h5l2-3h8l2 3h5z"/><circle cx="12" cy="13" r="4"/></svg>`;
const ICO_IMAGE = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><rect x="3" y="3" width="18" height="18"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`;
const ICO_WARN = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><path d="M12 3L2 20h20L12 3z"/><line x1="12" y1="10" x2="12" y2="14"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`;
const ICO_CHECK = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;

let activeModalCleanup: (() => void) | null = null;

export function openPhotoImportModal(opts: PhotoImportModalOptions): { close: () => void } {
  if (activeModalCleanup) {
    activeModalCleanup();
    activeModalCleanup = null;
  }
  document.getElementById('mui-photo-import-backdrop')?.remove();

  const backdrop = document.createElement('div');
  backdrop.id = 'mui-photo-import-backdrop';
  backdrop.className = 'mui-photo-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', '사진으로 국면 만들기');
  document.body.appendChild(backdrop);

  let recogMode: PhotoRecognitionMode = opts.initialMode ?? 'table';
  let roundWind = Math.max(0, Math.min(3, opts.initialRoundWind ?? 0));
  let roundNumber = Math.max(1, Math.min(4, opts.initialRoundNumber ?? 1));
  let viewerSeat = Math.max(0, Math.min(3, opts.initialViewerSeat ?? 0));
  let flowerCount = 0;
  let flatTurn = 6;

  let visionMeta: StoredVisionModelMeta | null = null;
  let modelLoading = true;
  let modelDownloading = false;
  let dlProgress: VisionDownloadProgress | null = null;
  let modelError = '';
  let justReadyNotice = false;
  let readyTimer: number | null = null;

  const flashReadyNotice = () => {
    justReadyNotice = true;
    if (readyTimer !== null) window.clearTimeout(readyTimer);
    readyTimer = window.setTimeout(() => {
      justReadyNotice = false;
      readyTimer = null;
      render();
    }, 2200);
  };

  let imageUrl = '';
  let imageBitmap: ImageBitmap | null = null;
  let imageW = 0;
  let imageH = 0;
  let imageFileName = '';

  let handRect: NormalizedRect = { x: 0.04, y: 0.56, w: 0.92, h: 0.36 };

  let running = false;
  let runProgress: VisionProgress | null = null;
  let runError = '';
  let lastElapsedMs = 0;
  let lastBuild: McrPhotoScenarioBuildResult | null = null;
  let lastDetections: TileDetection[] = [];
  let activeFixIdx: number | null = null;

  function cropTilePreviewDataUrl(bbox: NormalizedRect | undefined): string {
    if (!imageBitmap || !bbox) return '';
    const bw = imageBitmap.width;
    const bh = imageBitmap.height;
    const cx = (bbox.x + bbox.w / 2) * bw;
    const cy = (bbox.y + bbox.h / 2) * bh;
    const side = Math.max(bbox.w * bw, bbox.h * bh) * 2.5;
    const clampedSide = Math.max(48, Math.min(Math.min(bw, bh), side));
    const sx = Math.max(0, Math.min(bw - clampedSide, cx - clampedSide / 2));
    const sy = Math.max(0, Math.min(bh - clampedSide, cy - clampedSide / 2));
    const out = 168;
    const canvas = document.createElement('canvas');
    canvas.width = out;
    canvas.height = out;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(imageBitmap, sx, sy, clampedSide, clampedSide, 0, 0, out, out);
    const scale = out / clampedSide;
    const rx = (bbox.x * bw - sx) * scale;
    const ry = (bbox.y * bh - sy) * scale;
    const rw = bbox.w * bw * scale;
    const rh = bbox.h * bh * scale;
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(rx, ry, rw, rh);
    return canvas.toDataURL('image/jpeg', 0.92);
  }

  function applyQuickFixTile(slotIdx: number, newTileId: number): void {
    if (!lastBuild) return;
    const slot = lastBuild.lowConfSlots[slotIdx];
    if (!slot) return;
    const seed = lastBuild.seed;
    if (slot.area === 'hand') {
      if (slot.index >= 0 && slot.index < seed.hand.length) {
        seed.hand[slot.index] = newTileId;
      }
    } else if (slot.area === 'drawn') {
      if (slot.index >= 0 && slot.index < seed.hand.length) {
        seed.hand[slot.index] = newTileId;
      }
      seed.drawnTile = newTileId;
    } else if (slot.area === 'river') {
      const rv = seed.rivers[slot.seat]?.[slot.index];
      if (rv) {
        rv.tile = newTileId;
        rv.unknown = false;
      }
    }
    lastBuild.lowConfSlots.splice(slotIdx, 1);
    if (lastBuild.lowConfSlots.length === 0) {
      activeFixIdx = null;
    } else {
      activeFixIdx = Math.min(slotIdx, lastBuild.lowConfSlots.length - 1);
    }
    render();
  }

  function describeSlot(slot: McrPhotoScenarioBuildResult['lowConfSlots'][number]): string {
    if (slot.area === 'hand') return `내 손패 ${slot.index + 1}번째`;
    if (slot.area === 'drawn') return '쯔모패';
    return `${relSeatRoleKo(slot.seat, viewerSeat)}(${WIND_NAMES_KO[slot.seat]}가) 버림패 ${slot.index + 1}번째`;
  }

  let stageZoom = 1;
  let stageTx = 0;
  let stageTy = 0;
  let panMode = false;

  const resetStageZoom = () => {
    stageZoom = 1;
    stageTx = 0;
    stageTy = 0;
    panMode = false;
  };

  const applyStageZoomTransform = (animate = false) => {
    const box = backdrop.querySelector<HTMLElement>('.mui-pim-canvas-box');
    const inner = backdrop.querySelector<HTMLElement>('#mui-pim-zoom-stage');
    if (!box || !inner) return;
    if (stageZoom <= 1.01) {
      stageZoom = 1;
      stageTx = 0;
      stageTy = 0;
    } else {
      const r = box.getBoundingClientRect();
      const maxX = (r.width * (stageZoom - 1)) / 2 + 48;
      const maxY = (r.height * (stageZoom - 1)) / 2 + 48;
      stageTx = Math.max(-maxX, Math.min(maxX, stageTx));
      stageTy = Math.max(-maxY, Math.min(maxY, stageTy));
    }
    inner.style.transition = animate ? 'transform 160ms cubic-bezier(0.2, 0.8, 0.2, 1)' : 'none';
    inner.style.transform = `translate3d(${stageTx.toFixed(1)}px, ${stageTy.toFixed(1)}px, 0) scale(${stageZoom.toFixed(3)})`;
    const lbl = backdrop.querySelector<HTMLElement>('#mui-pim-zoom-reset');
    if (lbl) lbl.textContent = `${Math.round(stageZoom * 100)}%`;
    const panBtn = backdrop.querySelector<HTMLButtonElement>('#mui-pim-pan-tog');
    if (panBtn) {
      panBtn.classList.toggle('is-on', panMode);
      panBtn.disabled = stageZoom <= 1.01;
    }
    const cvs = backdrop.querySelector<HTMLElement>('#mui-pim-canvas');
    if (cvs) {
      cvs.classList.toggle('is-panning', panMode || (recogMode === 'table' && stageZoom > 1.01));
    }
  };

  let closed = false;
  let appliedToEditor = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (activeModalCleanup === cleanup) activeModalCleanup = null;
    if (readyTimer !== null) {
      window.clearTimeout(readyTimer);
      readyTimer = null;
    }
    window.removeEventListener('paste', onPaste);
    window.removeEventListener('keydown', onKeyDown);
    if (imageBitmap) {
      try {
        imageBitmap.close();
      } catch {
        // ignore
      }
      imageBitmap = null;
    }
    if (imageUrl && !appliedToEditor && imageUrl.startsWith('blob:')) {
      try {
        URL.revokeObjectURL(imageUrl);
      } catch {
        // ignore
      }
    }
    backdrop.remove();
    opts.onClose?.();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && !running) cleanup();
  };

  const onPaste = (e: ClipboardEvent) => {
    if (closed) return;
    const items = Array.from(e.clipboardData?.items ?? []);
    const imgItem = items.find((it) => it.type.startsWith('image/'));
    if (!imgItem) return;
    const file = imgItem.getAsFile();
    if (file) {
      e.preventDefault();
      e.stopPropagation();
      void handleImageFile(file);
    }
  };

  activeModalCleanup = cleanup;
  window.addEventListener('paste', onPaste);
  window.addEventListener('keydown', onKeyDown);

  async function handleImageFile(file: File): Promise<void> {
    if (!file.type.startsWith('image/') && !/\.(jpe?g|png|webp|heic|bmp)$/i.test(file.name)) {
      runError = '이미지 파일(JPG · PNG · WebP)만 불러올 수 있습니다.';
      render();
      return;
    }
    runError = '';
    lastBuild = null;
    lastDetections = [];
    activeFixIdx = null;
    try {
      const decoded = await decodeImageFile(file);
      if (imageBitmap) {
        try {
          imageBitmap.close();
        } catch {
          // ignore
        }
      }
      if (imageUrl && imageUrl.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(imageUrl);
        } catch {
          // ignore
        }
      }
      imageBitmap = decoded.bitmap;
      imageW = decoded.width;
      imageH = decoded.height;
      imageUrl = bitmapToPreviewDataUrl(decoded.bitmap, 1920);
      imageFileName = file.name || 'offline-photo.jpg';
      resetStageZoom();
      if (imageH > imageW) {
        handRect = { x: 0.03, y: 0.62, w: 0.94, h: 0.24 };
      } else {
        handRect = { x: 0.04, y: 0.56, w: 0.92, h: 0.34 };
      }
      render();
      if (recogMode === 'table' && visionMeta && !running) {
        void runRecognition();
      }
    } catch (err) {
      runError = err instanceof Error ? err.message : '이미지를 열지 못했습니다.';
      render();
    }
  }

  function updateProgressText(): void {
    const el = backdrop.querySelector<HTMLElement>('#mui-pim-progress-txt');
    if (el && runProgress) el.textContent = runProgress.detail;
  }

  async function runRecognition(): Promise<void> {
    if (!imageBitmap || running) return;
    if (!visionMeta) {
      runError = '먼저 사진 인식 모델(Mahjong-YOLO26n · 9.4 MB)을 내려받아 주세요.';
      render();
      return;
    }
    running = true;
    runError = '';
    activeFixIdx = null;
    runProgress = { stage: 'loading_model', detail: '인식 준비 중…' };
    render();

    try {
      if (recogMode === 'flat') {
        const res = await detectFlatHandPhoto(imageBitmap, {
          handRect,
          onProgress: (p) => {
            runProgress = p;
            updateProgressText();
          },
        });
        lastElapsedMs = res.elapsedMs;
        runProgress = { stage: 'building', detail: '손패 및 국면 정합성 정리 중…' };
        updateProgressText();
        const built = buildFlatMcrScenarioFromDetections(res.handDetections, {
          roundWind,
          roundNumber,
          viewerSeat,
          turnCount: flatTurn,
          flowerCount,
        });
        lastBuild = built;
        lastDetections = built.detections;
      } else {
        const res = await detectTablePhoto(imageBitmap, {
          onProgress: (p) => {
            runProgress = p;
            updateProgressText();
          },
        });
        lastElapsedMs = res.elapsedMs;
        handRect = res.handRect;
        runProgress = { stage: 'building', detail: '손패 · 4가 버림패 배치 및 정합성 정리 중…' };
        updateProgressText();
        const built = buildTableMcrScenarioFromDetections(res.detections, {
          roundWind,
          roundNumber,
          viewerSeat,
          flowerCount,
        });
        lastBuild = built;
        lastDetections = built.detections;
      }
    } catch (err) {
      runError = err instanceof Error ? err.message : String(err);
    } finally {
      running = false;
      runProgress = null;
      render();
    }
  }

  function rebuildWithCurrentMeta(): void {
    if (!lastBuild || !lastDetections.length) return;
    if (recogMode === 'flat') {
      lastBuild = buildFlatMcrScenarioFromDetections(lastDetections, {
        roundWind,
        roundNumber,
        viewerSeat,
        turnCount: flatTurn,
        flowerCount,
      });
    } else {
      lastBuild = buildTableMcrScenarioFromDetections(lastDetections, {
        roundWind,
        roundNumber,
        viewerSeat,
        flowerCount,
      });
    }
  }

  function drawOverlayCanvas(): void {
    const canvas = backdrop.querySelector<HTMLCanvasElement>('#mui-pim-canvas');
    const img = backdrop.querySelector<HTMLImageElement>('#mui-pim-img');
    if (!canvas || !img || !imageBitmap) return;
    const baseW = img.clientWidth;
    const baseH = img.clientHeight;
    if (baseW < 4 || baseH < 4) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.max(10, Math.round(baseW * dpr));
    const ch = Math.max(10, Math.round(baseH * dpr));
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, cw, ch);

    for (const det of lastDetections) {
      if (det.tileId === null) continue;
      const x = det.x * cw;
      const y = det.y * ch;
      const w = det.w * cw;
      const h = det.h * ch;
      const isLow = det.score < LOW_CONF_THRESHOLD;
      const isMeld = det.role === 'meld';
      const color = isLow
        ? '#f59e0b'
        : isMeld
          ? '#06b6d4'
          : det.role === 'drawn'
            ? '#ec4899'
            : '#22c55e';
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1.5, 2 * dpr);
      ctx.strokeRect(x, y, w, h);

      const label = `${tileIdToShorthand(det.tileId)} ${Math.round(det.score * 100)}%`;
      const fontSize = Math.max(9, Math.round(10 * dpr));
      ctx.font = `700 ${fontSize}px system-ui, sans-serif`;
      const tw = ctx.measureText(label).width + 6 * dpr;
      const th = fontSize + 4 * dpr;
      const ly = y - th >= 0 ? y - th : y;
      ctx.fillStyle = color;
      ctx.fillRect(x, ly, tw, th);
      ctx.fillStyle = '#0b1120';
      ctx.fillText(label, x + 3 * dpr, ly + fontSize + 1 * dpr);
    }

    if (recogMode === 'flat') {
      const r = handRect;
      const x = r.x * cw;
      const y = r.y * ch;
      const w = r.w * cw;
      const h = r.h * ch;
      ctx.fillStyle = 'rgba(18, 138, 250, 0.12)';
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = '#128afa';
      ctx.lineWidth = 2.6 * dpr;
      ctx.strokeRect(x, y, w, h);

      const fs = Math.max(10, Math.round(11 * dpr));
      ctx.font = `800 ${fs}px system-ui, sans-serif`;
      const pad = 6 * dpr;
      const tag = '손패 영역';
      const tw = ctx.measureText(tag).width + pad * 2;
      const th = fs + 6 * dpr;
      ctx.fillStyle = '#128afa';
      ctx.fillRect(x, Math.max(0, y - th), tw, th);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(tag, x + pad, Math.max(fs, y - 4 * dpr));

      // Crisp square corner handles (Modern UI sharp geometry)
      const hs = 6.5 * dpr;
      ctx.fillStyle = '#ffe249';
      ctx.strokeStyle = '#182742';
      ctx.lineWidth = 1.8 * dpr;
      for (const [cx, cy] of [
        [x, y],
        [x + w, y],
        [x, y + h],
        [x + w, y + h],
      ]) {
        ctx.fillRect(cx - hs, cy - hs, hs * 2, hs * 2);
        ctx.strokeRect(cx - hs, cy - hs, hs * 2, hs * 2);
      }
    }
  }

  function bindStageZoomAndRoi(): void {
    const box = backdrop.querySelector<HTMLElement>('.mui-pim-canvas-box');
    const canvas = backdrop.querySelector<HTMLCanvasElement>('#mui-pim-canvas');
    if (!box || !canvas || !imageBitmap) return;

    box.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const r = box.getBoundingClientRect();
        const px = e.clientX - r.left - r.width / 2;
        const py = e.clientY - r.top - r.height / 2;
        const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
        const next = Math.max(1, Math.min(5, stageZoom * factor));
        const ratio = next / stageZoom;
        stageTx = px - (px - stageTx) * ratio;
        stageTy = py - (py - stageTy) * ratio;
        stageZoom = next;
        if (stageZoom <= 1.01) panMode = false;
        applyStageZoomTransform(false);
      },
      { passive: false },
    );

    if (recogMode === 'table') {
      box.addEventListener('dblclick', (e) => {
        e.preventDefault();
        if (stageZoom > 1.2) {
          resetStageZoom();
        } else {
          const r = box.getBoundingClientRect();
          const px = e.clientX - r.left - r.width / 2;
          const py = e.clientY - r.top - r.height / 2;
          stageZoom = 2.4;
          stageTx = -px * (stageZoom - 1);
          stageTy = -py * (stageZoom - 1);
        }
        applyStageZoomTransform(true);
      });
    }

    type DragKind =
      | { kind: 'pan'; startX: number; startY: number; origTx: number; origTy: number }
      | { kind: 'move'; startX: number; startY: number; orig: NormalizedRect }
      | { kind: 'resize'; corner: 'tl' | 'tr' | 'bl' | 'br'; orig: NormalizedRect }
      | { kind: 'draw'; anchorX: number; anchorY: number };

    let drag: DragKind | null = null;
    const pointers = new Map<number, { x: number; y: number }>();
    let pinchDist0 = 0;
    let pinchScale0 = 1;
    let pinchTx0 = 0;
    let pinchTy0 = 0;
    let pinchMidX0 = 0;
    let pinchMidY0 = 0;

    const getNorm = (e: PointerEvent): { nx: number; ny: number } => {
      const r = canvas.getBoundingClientRect();
      return {
        nx: clamp01((e.clientX - r.left) / Math.max(1, r.width)),
        ny: clamp01((e.clientY - r.top) / Math.max(1, r.height)),
      };
    };

    const hitTestBox = (
      boxR: NormalizedRect,
      nx: number,
      ny: number,
      cornerTolX: number,
      cornerTolY: number,
    ): 'tl' | 'tr' | 'bl' | 'br' | 'inside' | null => {
      if (Math.abs(nx - boxR.x) <= cornerTolX && Math.abs(ny - boxR.y) <= cornerTolY) return 'tl';
      if (Math.abs(nx - (boxR.x + boxR.w)) <= cornerTolX && Math.abs(ny - boxR.y) <= cornerTolY) return 'tr';
      if (Math.abs(nx - boxR.x) <= cornerTolX && Math.abs(ny - (boxR.y + boxR.h)) <= cornerTolY) return 'bl';
      if (Math.abs(nx - (boxR.x + boxR.w)) <= cornerTolX && Math.abs(ny - (boxR.y + boxR.h)) <= cornerTolY) return 'br';
      if (nx >= boxR.x && nx <= boxR.x + boxR.w && ny >= boxR.y && ny <= boxR.y + boxR.h) return 'inside';
      return null;
    };

    box.addEventListener('pointerdown', (e) => {
      if (e.button === 2 && e.pointerType === 'mouse') return;
      e.preventDefault();
      box.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pointers.size === 2) {
        drag = null;
        const pts = Array.from(pointers.values());
        pinchDist0 = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
        pinchScale0 = stageZoom;
        pinchTx0 = stageTx;
        pinchTy0 = stageTy;
        const r = box.getBoundingClientRect();
        pinchMidX0 = (pts[0].x + pts[1].x) / 2 - r.left - r.width / 2;
        pinchMidY0 = (pts[0].y + pts[1].y) / 2 - r.top - r.height / 2;
        return;
      }

      const wantPan = e.button === 1 || panMode || recogMode === 'table';
      if (wantPan) {
        if (stageZoom > 1.01) {
          drag = { kind: 'pan', startX: e.clientX, startY: e.clientY, origTx: stageTx, origTy: stageTy };
        }
        return;
      }

      const { nx, ny } = getNorm(e);
      const r = canvas.getBoundingClientRect();
      const tolX = 18 / Math.max(1, r.width);
      const tolY = 18 / Math.max(1, r.height);
      const hit = hitTestBox(handRect, nx, ny, tolX, tolY);
      if (hit && hit !== 'inside') {
        drag = { kind: 'resize', corner: hit, orig: { ...handRect } };
        drawOverlayCanvas();
        return;
      }
      if (hit === 'inside') {
        drag = { kind: 'move', startX: nx, startY: ny, orig: { ...handRect } };
        drawOverlayCanvas();
        return;
      }
      drag = { kind: 'draw', anchorX: nx, anchorY: ny };
    });

    box.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pointers.size === 2) {
        e.preventDefault();
        const pts = Array.from(pointers.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
        const next = Math.max(1, Math.min(5, pinchScale0 * (dist / pinchDist0)));
        const r = box.getBoundingClientRect();
        const curMidX = (pts[0].x + pts[1].x) / 2 - r.left - r.width / 2;
        const curMidY = (pts[0].y + pts[1].y) / 2 - r.top - r.height / 2;
        const ratio = next / pinchScale0;
        stageZoom = next;
        stageTx = curMidX - (pinchMidX0 - pinchTx0) * ratio;
        stageTy = curMidY - (pinchMidY0 - pinchTy0) * ratio;
        applyStageZoomTransform(false);
        return;
      }

      if (!drag) return;
      e.preventDefault();

      if (drag.kind === 'pan') {
        stageTx = drag.origTx + (e.clientX - drag.startX);
        stageTy = drag.origTy + (e.clientY - drag.startY);
        applyStageZoomTransform(false);
        return;
      }

      const { nx, ny } = getNorm(e);
      const minSize = 0.06;

      if (drag.kind === 'move') {
        const dx = nx - drag.startX;
        const dy = ny - drag.startY;
        const x = Math.max(0, Math.min(1 - drag.orig.w, drag.orig.x + dx));
        const y = Math.max(0, Math.min(1 - drag.orig.h, drag.orig.y + dy));
        handRect = { x, y, w: drag.orig.w, h: drag.orig.h };
      } else if (drag.kind === 'resize') {
        const o = drag.orig;
        let x1 = o.x;
        let y1 = o.y;
        let x2 = o.x + o.w;
        let y2 = o.y + o.h;
        if (drag.corner === 'tl' || drag.corner === 'bl') x1 = Math.min(x2 - minSize, nx);
        if (drag.corner === 'tr' || drag.corner === 'br') x2 = Math.max(x1 + minSize, nx);
        if (drag.corner === 'tl' || drag.corner === 'tr') y1 = Math.min(y2 - minSize, ny);
        if (drag.corner === 'bl' || drag.corner === 'br') y2 = Math.max(y1 + minSize, ny);
        handRect = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
      } else if (drag.kind === 'draw') {
        const x1 = Math.min(drag.anchorX, nx);
        const y1 = Math.min(drag.anchorY, ny);
        const w = Math.max(minSize, Math.abs(nx - drag.anchorX));
        const h = Math.max(minSize, Math.abs(ny - drag.anchorY));
        handRect = {
          x: Math.min(1 - minSize, x1),
          y: Math.min(1 - minSize, y1),
          w: Math.min(1 - Math.min(1 - minSize, x1), w),
          h: Math.min(1 - Math.min(1 - minSize, y1), h),
        };
      }
      drawOverlayCanvas();
    });

    const endDrag = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      drag = null;
    };
    box.addEventListener('pointerup', endDrag);
    box.addEventListener('pointercancel', endDrag);
  }

  function render(): void {
    if (closed) return;

    const modelBannerHtml = (() => {
      if (modelLoading) return '';
      if (visionMeta) {
        if (!justReadyNotice) return '';
        return `<div class="mui-pim-model-bar is-ready">
          <span>${ICO_CHECK} <strong>${esc(visionMeta.name)}</strong> 준비 완료</span>
        </div>`;
      }
      const pct =
        dlProgress && dlProgress.total > 0
          ? Math.min(100, Math.round((dlProgress.loaded / dlProgress.total) * 100))
          : 0;
      return `<div class="mui-pim-model-bar is-missing">
        <div class="mui-pim-model-miss-row">
          <div>
            <strong>사진 인식 모델 필요 (Mahjong-YOLO26n · ${VISION_YOLO_MODEL.sizeLabel})</strong>
            <div class="mui-pim-sub">최초 1회만 내려받으면 기기 로컬에서 오프라인으로 동작합니다.</div>
          </div>
          <div class="mui-pim-model-acts">
            <button type="button" class="mui-pim-btn is-cta" id="mui-pim-dl-model" ${modelDownloading ? 'disabled' : ''}>
              <span>${modelDownloading ? `받는 중 ${pct}%` : '모델 바로 받기'}</span>
            </button>
            <button type="button" class="mui-pim-btn" id="mui-pim-upload-onnx" ${modelDownloading ? 'disabled' : ''} title="직접 .onnx 파일 불러오기">
              .onnx 올리기
            </button>
            <input type="file" id="mui-pim-onnx-file" accept=".onnx" hidden />
          </div>
        </div>
        ${
          modelDownloading && dlProgress
            ? `<div class="mui-pim-dl-prog">
                <div class="mui-pim-dl-bar"><div class="mui-pim-dl-fill" style="width:${pct}%"></div></div>
                <div class="mui-pim-dl-meta">
                  <span>${dlProgress.phase === 'saving' ? '저장 중…' : `${fmtBytes(dlProgress.loaded)} / ${fmtBytes(dlProgress.total)}`}</span>
                  <span>${pct}%</span>
                </div>
              </div>`
            : ''
        }
        ${modelError ? `<div class="mui-pim-err">${esc(modelError)}</div>` : ''}
      </div>`;
    })();

    const previewTilesHtml = (() => {
      if (!lastBuild) return '';
      const seed = lastBuild.seed;
      const lowHandMap = new Map<number, number>();
      let lowDrawnIdx = -1;
      lastBuild.lowConfSlots.forEach((s, i) => {
        if (s.area === 'hand') lowHandMap.set(s.index, i);
        else if (s.area === 'drawn') lowDrawnIdx = i;
      });
      const tileHtml = (tid: number, fixIdx: number, cls = '') => {
        const isLow = fixIdx >= 0;
        const code = tileIdToCode(tid);
        return `<button type="button" class="mui-pim-tile${isLow ? ' is-low is-clickable' : ''}${cls ? ' ' + cls : ''}" ${isLow ? `data-pim-open-fix="${fixIdx}"` : 'disabled'} title="${esc(`${tileNameKo(tid)}${isLow ? ' · 눌러서 원본 사진과 비교해 고치기' : ''}`)}">
          <img src="${tileSvgUrl(code)}" alt="${esc(tileNameKo(tid))}" draggable="false" />
          ${isLow ? `<i class="mui-pim-q">?</i>` : ''}
        </button>`;
      };

      const criticalLowCount = lastBuild.lowConfSlots.filter(
        (s) => s.area === 'hand' || s.area === 'drawn',
      ).length;
      const oppUnknownRiverCount = lastBuild.lowConfSlots.filter(
        (s) => s.area === 'river' && s.isUnknown,
      ).length;

      const quickFixPanelHtml = (() => {
        if (activeFixIdx === null || !lastBuild.lowConfSlots[activeFixIdx]) return '';
        const slot = lastBuild.lowConfSlots[activeFixIdx];
        const cropUrl = cropTilePreviewDataUrl(slot.bbox);
        const topCands = slot.topCandidates ?? [];
        return `
          <div class="mui-pim-qfix" id="mui-pim-qfix">
            <div class="mui-pim-qfix-head">
              <div class="mui-pim-qfix-title">
                <strong>${esc(describeSlot(slot))}</strong>
                <span class="mui-pim-muted">${activeFixIdx + 1} / ${lastBuild.lowConfSlots.length} · 신뢰도 ${Math.round(slot.score * 100)}%</span>
              </div>
              <div class="mui-pim-qfix-nav">
                <button type="button" class="mui-pim-btn is-xs" id="mui-pim-qfix-prev" ${lastBuild.lowConfSlots.length <= 1 ? 'disabled' : ''}>이전</button>
                <button type="button" class="mui-pim-btn is-xs" id="mui-pim-qfix-next" ${lastBuild.lowConfSlots.length <= 1 ? 'disabled' : ''}>다음</button>
                <button type="button" class="mui-pim-btn is-xs" id="mui-pim-qfix-close">닫기</button>
              </div>
            </div>
            <div class="mui-pim-qfix-body">
              ${cropUrl ? `<div class="mui-pim-qfix-crop"><img src="${cropUrl}" alt="원본 확대 사진" /></div>` : ''}
              <div class="mui-pim-qfix-right">
                <div class="mui-pim-qfix-sub">AI 추천 후보를 탭하거나 아래 전체 패에서 직접 고르세요</div>
                <div class="mui-pim-qfix-cands">
                  ${
                    topCands.length > 0
                      ? topCands
                          .map(
                            (c) => `
                              <button type="button" class="mui-pim-qfix-cand" data-pim-qfix-pick="${c.tileId}">
                                <img src="${tileSvgUrl(tileIdToCode(c.tileId))}" alt="${esc(tileNameKo(c.tileId))}" />
                                <span>${esc(tileNameKo(c.tileId))}</span>
                                <small>${Math.round(c.score * 100)}%</small>
                              </button>
                            `,
                          )
                          .join('')
                      : `<span class="mui-pim-muted">아래 전체 패 목록에서 선택해 주세요</span>`
                  }
                  ${
                    slot.area === 'river' && slot.isUnknown
                      ? `<button type="button" class="mui-pim-btn is-xs" id="mui-pim-qfix-keep-q">? 유지하고 넘어가기</button>`
                      : ''
                  }
                </div>
                <div class="mui-pim-qfix-pal">
                  ${ALL_NORMAL_TILES.map(
                    (tid) =>
                      `<button type="button" class="mui-pim-pal-btn" data-pim-qfix-pick="${tid}" title="${esc(tileNameKo(tid))}"><img src="${tileSvgUrl(tileIdToCode(tid))}" alt="${esc(tileNameKo(tid))}" /></button>`,
                  ).join('')}
                </div>
              </div>
            </div>
          </div>
        `;
      })();

      const meldLabel: Record<string, string> = {
        chi: '치',
        pon: '퐁',
        daiminkan: '대명공',
        shominkan: '가깡',
        ankan: '암공',
      };
      const heroMelds = seed.melds[seed.viewerSeat];
      const heroMeldsHtml = heroMelds.length
        ? `<div class="mui-pim-res-group">
            <span class="mui-pim-res-lbl">내 후로</span>
            <div class="mui-pim-tile-strip">
              ${heroMelds
                .map(
                  (m) =>
                    `<span class="mui-pim-meld-grp">
                      <em class="mui-pim-meld-tag">${esc(meldLabel[m.type] || m.type)}</em>
                      ${m.tiles.map((t) => tileHtml(t, -1)).join('')}
                    </span>`,
                )
                .join('')}
            </div>
          </div>`
        : '';

      const baseHand = seed.drawnTile !== null ? seed.hand.slice(0, -1) : seed.hand;
      return `
        <div class="mui-pim-result">
          <div class="mui-pim-res-head">
            <strong>인식 결과</strong>
            <span class="mui-pim-res-meta">
              손패 ${lastBuild.handCount}장${lastBuild.hasDrawn ? ' + 쯔모 1장' : ''}${lastBuild.meldCount ? ` · 후로 ${lastBuild.meldCount}개` : ''}${
                recogMode === 'table' ? ` · 버림패 ${lastBuild.riverTileCount}장` : ` · ${flatTurn}순`
              }${lastElapsedMs ? ` · ${(lastElapsedMs / 1000).toFixed(2)}초` : ''}
            </span>
          </div>
          <div class="mui-pim-res-rows">
            <div class="mui-pim-res-group">
              <span class="mui-pim-res-lbl">내 손패</span>
              <div class="mui-pim-tile-strip">
                ${baseHand.map((t, i) => tileHtml(t, lowHandMap.get(i) ?? -1)).join('')}
                ${seed.drawnTile !== null ? tileHtml(seed.drawnTile, lowDrawnIdx, 'is-drawn') : ''}
              </div>
            </div>
            ${heroMeldsHtml}
          </div>
          ${
            lastBuild.lowConfSlots.length > 0
              ? `<div class="mui-pim-hint-row">
                  <span>${
                    criticalLowCount > 0
                      ? `확인 필요한 패가 ${lastBuild.lowConfSlots.length}장 있어요. 확대 사진과 AI 후보를 보며 1탭으로 고쳐 보세요.`
                      : `타가 버림패에 ?가 ${oppUnknownRiverCount}장 있어요. 그대로 두고 AI 분석을 돌려도 남은 패에서 자동으로 보완해요.`
                  }</span>
                  <button type="button" class="mui-pim-btn is-xs is-accent" id="mui-pim-open-qfix-btn">? 바로 고치기 · ${lastBuild.lowConfSlots.length}</button>
                </div>`
              : ''
          }
          ${quickFixPanelHtml}
          ${
            lastBuild.warnings.length > 0
              ? `<div class="mui-pim-warns">${lastBuild.warnings.map((w) => `<span>${ICO_WARN} ${esc(w)}</span>`).join('')}</div>`
              : ''
          }
        </div>
      `;
    })();

    backdrop.innerHTML = `
      <div class="mui-photo-modal">
        <div class="mui-pim-head">
          <div class="mui-pim-title-wrap">
            ${ICO_CAMERA}
            <strong>사진으로 국면 만들기</strong>
            ${visionMeta ? `<span class="mui-pim-ready-dot" title="${esc(visionMeta.name)} 로컬 준비 완료"></span>` : ''}
          </div>
          <button type="button" class="mui-pim-close-btn" id="mui-pim-close" aria-label="닫기" ${running ? 'disabled' : ''}>✕</button>
        </div>

        <div class="mui-pim-body">
          ${modelBannerHtml}

          <div class="mui-pim-mode-seg" role="tablist" aria-label="인식 방식 선택">
            <button type="button" class="mui-pim-mode-btn${recogMode === 'table' ? ' is-on' : ''}" data-pim-mode="table" role="tab" aria-selected="${recogMode === 'table'}">
              <strong>국면 편집 · 전체 탁자 인식</strong>
              <small>오프라인 대국 사진 전체에서 손패·후로·4가 버림패를 자동으로 찾습니다</small>
            </button>
            <button type="button" class="mui-pim-mode-btn${recogMode === 'flat' ? ' is-on' : ''}" data-pim-mode="flat" role="tab" aria-selected="${recogMode === 'flat'}">
              <strong>손패 편집 · 영역 직접 지정</strong>
              <small>손패 영역만 박스로 지정하고 버림패는 선택한 순목에 맞춰 자동으로 채웁니다</small>
            </button>
          </div>

          ${
            !imageUrl
              ? `
                <div class="mui-pim-dropzone" id="mui-pim-drop" tabindex="0">
                  <div class="mui-pim-drop-ico">${ICO_IMAGE}</div>
                  <div class="mui-pim-drop-title">오프라인 마작 사진을 올리거나 붙여넣기 (Ctrl+V)</div>
                  <div class="mui-pim-drop-sub">촬영한 사진은 외부 서버로 전송되지 않고 기기 내에서만 인식됩니다.</div>
                  <div class="mui-pim-pick-row">
                    <button type="button" class="mui-pim-btn is-cta" id="mui-pim-pick-camera">
                      <span>${ICO_CAMERA} 카메라 촬영</span>
                    </button>
                    <button type="button" class="mui-pim-btn" id="mui-pim-pick-gallery">
                      <span>${ICO_IMAGE} 갤러리 / 파일</span>
                    </button>
                  </div>
                  <input type="file" id="mui-pim-in-camera" accept="image/*" capture="environment" hidden />
                  <input type="file" id="mui-pim-in-gallery" accept="image/*" hidden />
                </div>
              `
              : `
                <div class="mui-pim-stage-wrap">
                  <div class="mui-pim-stage-bar">
                    <span class="mui-pim-stage-note">
                      ${
                        recogMode === 'flat'
                          ? '파란 박스를 손패에 맞춰 드래그/크기 조절 후 패 인식 실행을 누르세요.'
                          : `탁자 사진 전체 자동 인식 (${esc(imageFileName)})`
                      }
                    </span>
                    <div class="mui-pim-stage-acts">
                      <div class="mui-pim-zoom-bar" role="group" aria-label="사진 확대 축소">
                        <button type="button" class="mui-pim-zbtn" id="mui-pim-zoom-out" title="축소">−</button>
                        <button type="button" class="mui-pim-zbtn is-pct" id="mui-pim-zoom-reset" title="100% 초기화">${Math.round(stageZoom * 100)}%</button>
                        <button type="button" class="mui-pim-zbtn" id="mui-pim-zoom-in" title="확대">+</button>
                      </div>
                      ${
                        recogMode === 'flat'
                          ? `<button type="button" class="mui-pim-btn is-xs${panMode ? ' is-on' : ''}" id="mui-pim-pan-tog" ${stageZoom <= 1.01 ? 'disabled' : ''}>이동</button>`
                          : ''
                      }
                      <button type="button" class="mui-pim-btn is-xs" id="mui-pim-change-img">사진 변경</button>
                      <input type="file" id="mui-pim-in-gallery" accept="image/*" hidden />
                    </div>
                  </div>
                  <div class="mui-pim-canvas-box">
                    <div class="mui-pim-zoom-stage" id="mui-pim-zoom-stage">
                      <img src="${imageUrl}" alt="업로드된 마작 사진" class="mui-pim-img" id="mui-pim-img" draggable="false" />
                      <canvas class="mui-pim-canvas${recogMode === 'flat' ? ' is-interactive' : ''}${panMode || (recogMode === 'table' && stageZoom > 1.01) ? ' is-panning' : ''}" id="mui-pim-canvas"></canvas>
                    </div>
                    ${
                      running
                        ? `<div class="mui-pim-loading-veil">
                            <span class="mui-pim-spinner"></span>
                            <span id="mui-pim-progress-txt">${esc(runProgress?.detail || '인식 중…')}</span>
                          </div>`
                        : ''
                    }
                  </div>
                  <div class="mui-pim-roi-tip">
                    ${
                      recogMode === 'flat'
                        ? '휠·두 손가락 핀치로 확대하고, 파란 박스(손패 영역)를 맞춘 뒤 <strong>패 인식 실행</strong>을 누르세요.'
                        : '휠·두 손가락 핀치·더블클릭으로 사진을 확대해 인식 결과를 확인할 수 있습니다.'
                    }
                  </div>
                </div>
              `
          }

          <div class="mui-pim-opts">
            <div class="mui-pim-opt-row">
              <span class="mui-pim-opt-lbl">국·자풍</span>
              <div class="mui-pim-opt-body">
                <div class="mui-pim-seg">
                  ${WIND_NAMES_KO.map(
                    (w, i) => `<button type="button" class="${roundWind === i ? 'is-on' : ''}" data-pim-rwind="${i}">${w}장</button>`,
                  ).join('')}
                </div>
                <div class="mui-pim-seg">
                  ${[1, 2, 3, 4]
                    .map(
                      (k) => `<button type="button" class="${roundNumber === k ? 'is-on' : ''}" data-pim-rnum="${k}">${k}국</button>`,
                    )
                    .join('')}
                </div>
                <span class="mui-pim-opt-sublbl">자풍</span>
                <div class="mui-pim-seg">
                  ${WIND_NAMES_KO.map(
                    (w, i) => `<button type="button" class="${viewerSeat === i ? 'is-on' : ''}" data-pim-vseat="${i}">${w}가</button>`,
                  ).join('')}
                </div>
              </div>
            </div>
            <div class="mui-pim-opt-row">
              <span class="mui-pim-opt-lbl">${recogMode === 'flat' ? '순·화패' : '화패'}</span>
              <div class="mui-pim-opt-body">
                ${
                  recogMode === 'flat'
                    ? `<div class="mui-pim-seg">
                        ${[1, 3, 6, 9, 12]
                          .map((t) => `<button type="button" class="${flatTurn === t ? 'is-on' : ''}" data-pim-turn="${t}">${t}순</button>`)
                          .join('')}
                      </div>
                      <div class="mui-pim-stepper">
                        <button type="button" id="mui-pim-turn-dec" ${flatTurn <= 1 ? 'disabled' : ''}>−</button>
                        <input type="number" id="mui-pim-turn-inp" min="1" max="18" value="${flatTurn}" />
                        <span>순</span>
                        <button type="button" id="mui-pim-turn-inc" ${flatTurn >= 18 ? 'disabled' : ''}>+</button>
                      </div>`
                    : ''
                }
                <span class="mui-pim-opt-sublbl">내 화패</span>
                <div class="mui-pim-stepper">
                  <button type="button" id="mui-pim-fl-dec" ${flowerCount <= 0 ? 'disabled' : ''}>−</button>
                  <b>${flowerCount}</b>
                  <span>장</span>
                  <button type="button" id="mui-pim-fl-inc" ${flowerCount >= 8 ? 'disabled' : ''}>+</button>
                </div>
              </div>
            </div>
          </div>

          ${runError ? `<div class="mui-pim-err">${esc(runError)}</div>` : ''}
          ${previewTilesHtml}
        </div>

        <div class="mui-pim-foot">
          <button type="button" class="mui-pim-btn" id="mui-pim-cancel" ${running ? 'disabled' : ''}>취소</button>
          <div class="mui-pim-foot-right">
            ${
              imageUrl
                ? `<button type="button" class="mui-pim-btn${lastBuild ? '' : ' is-accent'}" id="mui-pim-run" ${running || !visionMeta ? 'disabled' : ''}>
                    ${running ? '인식 중…' : lastBuild ? '다시 인식' : '패 인식 실행'}
                  </button>`
                : ''
            }
            ${
              lastBuild
                ? `<button type="button" class="mui-pim-btn is-cta" id="mui-pim-apply" ${running ? 'disabled' : ''}>
                    <span>국면 편집기에 채워넣기 →</span>
                  </button>`
                : ''
            }
          </div>
        </div>
      </div>
    `;

    backdrop.onclick = (e) => {
      if (e.target === backdrop && !running) cleanup();
    };
    backdrop.querySelector('#mui-pim-close')?.addEventListener('click', () => !running && cleanup());
    backdrop.querySelector('#mui-pim-cancel')?.addEventListener('click', () => !running && cleanup());

    backdrop.querySelectorAll<HTMLButtonElement>('[data-pim-mode]').forEach((b) => {
      b.addEventListener('click', () => {
        const next = b.dataset.pimMode as PhotoRecognitionMode;
        if (next === recogMode || running) return;
        recogMode = next;
        resetStageZoom();
        lastBuild = null;
        lastDetections = [];
        activeFixIdx = null;
        render();
      });
    });

    backdrop.querySelector('#mui-pim-dl-model')?.addEventListener('click', () => {
      if (modelDownloading) return;
      modelDownloading = true;
      modelError = '';
      dlProgress = { loaded: 0, total: VISION_YOLO_MODEL.sizeBytes, phase: 'connecting' };
      render();
      void downloadVisionModel((p) => {
        dlProgress = p;
        render();
      })
        .then((meta) => {
          visionMeta = meta;
          flashReadyNotice();
          if (imageBitmap && recogMode === 'table' && !running) {
            setTimeout(() => void runRecognition(), 0);
          }
        })
        .catch((e) => {
          modelError = e instanceof Error ? e.message : String(e);
        })
        .finally(() => {
          modelDownloading = false;
          dlProgress = null;
          render();
        });
    });

    const onnxIn = backdrop.querySelector<HTMLInputElement>('#mui-pim-onnx-file');
    backdrop.querySelector('#mui-pim-upload-onnx')?.addEventListener('click', () => onnxIn?.click());
    onnxIn?.addEventListener('change', () => {
      const f = onnxIn.files?.[0];
      onnxIn.value = '';
      if (!f || modelDownloading) return;
      modelDownloading = true;
      modelError = '';
      render();
      void importVisionModelFile(f)
        .then((meta) => {
          visionMeta = meta;
          flashReadyNotice();
          if (imageBitmap && recogMode === 'table' && !running) {
            setTimeout(() => void runRecognition(), 0);
          }
        })
        .catch((e) => {
          modelError = e instanceof Error ? e.message : String(e);
        })
        .finally(() => {
          modelDownloading = false;
          render();
        });
    });

    const camIn = backdrop.querySelector<HTMLInputElement>('#mui-pim-in-camera');
    const galIn = backdrop.querySelector<HTMLInputElement>('#mui-pim-in-gallery');
    backdrop.querySelector('#mui-pim-pick-camera')?.addEventListener('click', (e) => {
      e.stopPropagation();
      camIn?.click();
    });
    backdrop.querySelector('#mui-pim-pick-gallery')?.addEventListener('click', (e) => {
      e.stopPropagation();
      galIn?.click();
    });
    backdrop.querySelector('#mui-pim-change-img')?.addEventListener('click', () => galIn?.click());
    backdrop.querySelector('#mui-pim-zoom-in')?.addEventListener('click', () => {
      stageZoom = Math.min(5, Number((stageZoom * 1.35).toFixed(2)));
      applyStageZoomTransform(true);
    });
    backdrop.querySelector('#mui-pim-zoom-out')?.addEventListener('click', () => {
      stageZoom = Math.max(1, Number((stageZoom / 1.35).toFixed(2)));
      if (stageZoom <= 1.05) resetStageZoom();
      applyStageZoomTransform(true);
    });
    backdrop.querySelector('#mui-pim-zoom-reset')?.addEventListener('click', () => {
      resetStageZoom();
      applyStageZoomTransform(true);
    });
    backdrop.querySelector('#mui-pim-pan-tog')?.addEventListener('click', () => {
      if (stageZoom <= 1.01) return;
      panMode = !panMode;
      applyStageZoomTransform(false);
    });
    camIn?.addEventListener('change', () => {
      const f = camIn.files?.[0];
      camIn.value = '';
      if (f) void handleImageFile(f);
    });
    galIn?.addEventListener('change', () => {
      const f = galIn.files?.[0];
      galIn.value = '';
      if (f) void handleImageFile(f);
    });

    const drop = backdrop.querySelector<HTMLElement>('#mui-pim-drop');
    drop?.addEventListener('dragover', (e) => {
      e.preventDefault();
      drop.classList.add('is-dragover');
    });
    drop?.addEventListener('dragleave', () => drop.classList.remove('is-dragover'));
    drop?.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('is-dragover');
      const f = e.dataTransfer?.files?.[0];
      if (f) void handleImageFile(f);
    });

    backdrop.querySelectorAll<HTMLButtonElement>('[data-pim-rwind]').forEach((b) => {
      b.addEventListener('click', () => {
        roundWind = Number(b.dataset.pimRwind) || 0;
        rebuildWithCurrentMeta();
        render();
      });
    });
    backdrop.querySelectorAll<HTMLButtonElement>('[data-pim-rnum]').forEach((b) => {
      b.addEventListener('click', () => {
        roundNumber = Number(b.dataset.pimRnum) || 1;
        rebuildWithCurrentMeta();
        render();
      });
    });
    backdrop.querySelectorAll<HTMLButtonElement>('[data-pim-vseat]').forEach((b) => {
      b.addEventListener('click', () => {
        viewerSeat = Number(b.dataset.pimVseat) || 0;
        rebuildWithCurrentMeta();
        render();
      });
    });
    backdrop.querySelectorAll<HTMLButtonElement>('[data-pim-turn]').forEach((b) => {
      b.addEventListener('click', () => {
        flatTurn = Number(b.dataset.pimTurn) || 6;
        rebuildWithCurrentMeta();
        render();
      });
    });
    backdrop.querySelector('#mui-pim-turn-dec')?.addEventListener('click', () => {
      flatTurn = Math.max(1, flatTurn - 1);
      rebuildWithCurrentMeta();
      render();
    });
    backdrop.querySelector('#mui-pim-turn-inc')?.addEventListener('click', () => {
      flatTurn = Math.min(18, flatTurn + 1);
      rebuildWithCurrentMeta();
      render();
    });
    const turnInp = backdrop.querySelector<HTMLInputElement>('#mui-pim-turn-inp');
    turnInp?.addEventListener('change', () => {
      const v = Math.trunc(Number(turnInp.value));
      flatTurn = Number.isFinite(v) ? Math.max(1, Math.min(18, v)) : 6;
      rebuildWithCurrentMeta();
      render();
    });
    backdrop.querySelector('#mui-pim-fl-dec')?.addEventListener('click', () => {
      flowerCount = Math.max(0, flowerCount - 1);
      rebuildWithCurrentMeta();
      render();
    });
    backdrop.querySelector('#mui-pim-fl-inc')?.addEventListener('click', () => {
      flowerCount = Math.min(8, flowerCount + 1);
      rebuildWithCurrentMeta();
      render();
    });

    backdrop.querySelector('#mui-pim-run')?.addEventListener('click', () => {
      activeFixIdx = null;
      void runRecognition();
    });

    backdrop.querySelector('#mui-pim-open-qfix-btn')?.addEventListener('click', () => {
      if (!lastBuild || lastBuild.lowConfSlots.length === 0) return;
      activeFixIdx = activeFixIdx === null ? 0 : null;
      render();
    });
    backdrop.querySelectorAll<HTMLButtonElement>('[data-pim-open-fix]').forEach((b) => {
      b.addEventListener('click', () => {
        const idx = Number(b.dataset.pimOpenFix);
        if (Number.isFinite(idx) && lastBuild?.lowConfSlots[idx]) {
          activeFixIdx = idx;
          render();
        }
      });
    });
    backdrop.querySelector('#mui-pim-qfix-close')?.addEventListener('click', () => {
      activeFixIdx = null;
      render();
    });
    backdrop.querySelector('#mui-pim-qfix-prev')?.addEventListener('click', () => {
      if (!lastBuild || activeFixIdx === null) return;
      const n = lastBuild.lowConfSlots.length;
      activeFixIdx = (activeFixIdx - 1 + n) % n;
      render();
    });
    backdrop.querySelector('#mui-pim-qfix-next')?.addEventListener('click', () => {
      if (!lastBuild || activeFixIdx === null) return;
      const n = lastBuild.lowConfSlots.length;
      activeFixIdx = (activeFixIdx + 1) % n;
      render();
    });
    backdrop.querySelector('#mui-pim-qfix-keep-q')?.addEventListener('click', () => {
      if (!lastBuild || activeFixIdx === null) return;
      const n = lastBuild.lowConfSlots.length;
      if (n <= 1) activeFixIdx = null;
      else activeFixIdx = (activeFixIdx + 1) % n;
      render();
    });
    backdrop.querySelectorAll<HTMLButtonElement>('[data-pim-qfix-pick]').forEach((b) => {
      b.addEventListener('click', () => {
        const tid = Number(b.dataset.pimQfixPick);
        if (Number.isFinite(tid) && activeFixIdx !== null) {
          applyQuickFixTile(activeFixIdx, tid);
        }
      });
    });

    backdrop.querySelector('#mui-pim-apply')?.addEventListener('click', () => {
      if (!lastBuild || !imageUrl) return;
      appliedToEditor = true;
      const refContext: PhotoRefContext = {
        imageUrl,
        imageWidth: imageW,
        imageHeight: imageH,
        mode: recogMode,
        detections: lastDetections,
        handRect: { ...handRect },
        lowConfSlots: lastBuild.lowConfSlots,
      };
      cleanup();
      opts.onApply({ result: lastBuild, refContext });
    });

    const imgEl = backdrop.querySelector<HTMLImageElement>('#mui-pim-img');
    if (imgEl) {
      const initStage = () => {
        drawOverlayCanvas();
        applyStageZoomTransform(false);
        bindStageZoomAndRoi();
      };
      if (imgEl.complete && imgEl.naturalWidth > 0) {
        requestAnimationFrame(initStage);
      } else {
        imgEl.onload = initStage;
      }
    }
  }

  render();
  void getVisionModelMeta().then((meta) => {
    visionMeta = meta;
    modelLoading = false;
    render();
    if (opts.initialPhotoFile) {
      void handleImageFile(opts.initialPhotoFile);
    }
  });

  return { close: cleanup };
}
