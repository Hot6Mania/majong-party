/**
 * 2D Pinwheel Tabletop HTML Renderer — faithfully ported from paipu-review's
 * 700×610 `.rv-board-outer` + `.rv-board` pinwheel architecture for MCR Mahjong.
 *
 * Key design guarantees:
 *  - Fixed 700×610 logical coordinate board smoothly scaled via `--rv-scale` (ResizeObserver)
 *  - Zero overlap across desktop, tablet, and narrow windows
 *  - 4 rotated pinwheel `.rv-seat-group` layers (bottom 0°, right -90°, top 180°, left 90°)
 *  - 4-row-safe rivers (6 tiles/row; smoothly compacts on row 4 so never collides with opponent hand)
 *  - Dedicated MCR Flower Pocket beside each seat showing authentic brush F0..F7 SVGs
 *  - Center `.rv-center-box` (172×172) harmonizing with all 6 mat themes, custom colors, & custom images
 *  - 4 upright `.pr-play-plate` nameplates + same-tile blue hover highlight + tile-back color sync
 */

import { MATCH_LENGTH_LABELS } from '../mcr/mcrGame.ts';
import { WIND_CHARS, tileIdToCode, tileNameKo, tileSvgUrl } from '../mcr/tiles.ts';
import type { McrTableSnapshot, SeatSnapshot } from '../session/types.ts';
import {
  type TableAppearancePrefs,
  getActiveCustomMatItem,
} from '../storage/tableAppearance.ts';
import {
  resolve2DTableSurround,
  resolveMatTheme,
  resolveTileBackTheme,
} from './mcrTable3dCanvas.ts';

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderTileSvg(
  tileId: number,
  size: 'rv' | 'hd' | 'ml' | 'fl' | 'opp' | 'sm' = 'rv',
  extraCls = '',
  attrs = '',
): string {
  if (tileId < 0) {
    return `<span class="mj-tile ${size} is-back ${extraCls}" ${attrs}><span class="mj-back-face"></span></span>`;
  }
  const code = tileIdToCode(tileId);
  const title = tileNameKo(tileId);
  return `<span class="mj-tile ${size} ${extraCls}" data-board-tid="${tileId}" ${attrs} title="${esc(title)}"><img src="${tileSvgUrl(code)}" alt="${esc(code)}" draggable="false" /></span>`;
}

export interface Board2DRenderOptions {
  showTsumogiri?: boolean;
  highlightTileId?: number | null;
  revealAllHands?: boolean;
  outerStyleAttr?: string;
  initialScale?: string;
  showScoreDiff?: boolean;
}

export interface Stage2DStyling {
  dataAttrs: string;
  stageStyle: string;
  outerStyleAttr: string;
  isDarkSurround: boolean;
}

/**
 * Computes exact paipu-review 2D/3D stage attributes & CSS custom properties
 * so `탁자 색상 · 이미지`, `탁자 바깥` (`자동`/커스텀), and `패 배면 색상`
 * stay 100% consistent in both live play and paipu replay.
 */
export function computeStageAppearanceStyling(
  prefs: TableAppearancePrefs,
  is3d: boolean,
  darkTheme: boolean,
): Stage2DStyling {
  const activeImg = getActiveCustomMatItem(prefs);
  const matPal = resolveMatTheme(prefs.matTheme, activeImg ? '' : prefs.customMatColor);
  const backPal = resolveTileBackTheme(prefs.backTheme, prefs.customBackColor);
  const surround = resolve2DTableSurround({
    matTheme: prefs.matTheme,
    customMatColor: activeImg ? '' : prefs.customMatColor,
    imageDominantColor: activeImg?.avgColor || '',
    darkTheme,
    customSurroundColor: prefs.customSurroundColor,
  });

  const isDarkMatTone = Boolean(activeImg || matPal.isDarkMat);
  const stageStyleParts: string[] = [
    `--pr-tile-back-light:${backPal.light}`,
    `--pr-tile-back-mid:${backPal.mid}`,
    `--pr-tile-back-dark:${backPal.dark}`,
    `--pr-2d-board-border:${surround.borderColor}`,
  ];
  if (!is3d) {
    stageStyleParts.push(`background:${surround.background}`);
  }
  if (!activeImg && prefs.customMatColor) {
    stageStyleParts.push(
      `--pr-cbox-bg:${matPal.isDarkMat ? matPal.matEdge : matPal.matMid}`,
      `--pr-cbox-border:${matPal.matBorder}`,
    );
  }

  let outerStyleAttr = '';
  if (!is3d) {
    if (activeImg) {
      outerStyleAttr = ` style="background:url('${esc(activeImg.dataUrl)}') center/cover no-repeat;"`;
    } else if (prefs.customMatColor) {
      outerStyleAttr = ` style="background:radial-gradient(circle at 50% 45%, ${matPal.matCenter} 0%, ${matPal.matMid} 68%, ${matPal.matEdge} 100%);"`;
    }
  }

  const dataAttrs = [
    `data-mat-theme="${esc(prefs.matTheme)}"`,
    `data-mat-tone="${isDarkMatTone ? 'dark' : 'light'}"`,
    `data-mat-custom-color="${!activeImg && prefs.customMatColor ? '1' : '0'}"`,
    `data-mat-custom-img="${activeImg ? '1' : '0'}"`,
    `data-surround-tone="${surround.isDarkSurround ? 'dark' : 'light'}"`,
    `data-tile-back="${esc(prefs.backTheme)}"`,
  ].join(' ');

  return {
    dataAttrs,
    stageStyle: stageStyleParts.join(';'),
    outerStyleAttr,
    isDarkSurround: surround.isDarkSurround,
  };
}

function renderFlowerIconInline(count: number): string {
  if (count <= 0) return '';
  const src = count >= 4 ? '/brand/flower-icon-red.png' : '/brand/flower-icon-gold.png';
  return `<span class="rv-mcr-fl-mini" title="화패 ${count}장 (+${count}점)"><img src="${src}" alt="화패" /><b>×${count}</b></span>`;
}

function renderRiver2D(
  snap: McrTableSnapshot,
  st: SeatSnapshot,
  opts: Board2DRenderOptions,
): { html: string; visibleCount: number } {
  const showTsumo = opts.showTsumogiri ?? true;
  const hiTile = opts.highlightTileId ?? null;
  const vis = st.river.filter((rv) => !rv.claimed);
  const lastVisIdx = vis.length - 1;
  const isLastSeat = snap.lastDiscarder === st.seat;
  const compact4 = vis.length > 18;

  const rows: typeof vis[] = [];
  for (let r = 0; r < 4; r++) {
    const start = r * 6;
    if (start >= vis.length) break;
    const end = r === 3 ? vis.length : Math.min(vis.length, start + 6);
    rows.push(vis.slice(start, end));
  }

  const rowsHtml = rows
    .map((rowTiles, rIdx) => {
      const cells = rowTiles
        .map((rv, cIdx) => {
          const flatIdx = rIdx * 6 + cIdx;
          const isLast = isLastSeat && flatIdx === lastVisIdx;
          const isSame = hiTile !== null && rv.tile === hiTile;
          const cls = [
            showTsumo && rv.tsumogiri ? 'is-tsumogiri' : '',
            isLast ? 'is-last-discard' : '',
            isSame ? 'is-play-same-hi' : '',
          ]
            .filter(Boolean)
            .join(' ');
          return renderTileSvg(rv.tile, 'rv', cls);
        })
        .join('');
      return `<div class="rv-river-row">${cells}</div>`;
    })
    .join('');

  return {
    html: `<div class="rv-river-box${compact4 ? ' is-4row' : ''}">${rowsHtml}</div>`,
    visibleCount: vis.length,
  };
}

function renderMelds2D(
  st: SeatSnapshot,
  isRevealed: boolean,
  hiTile: number | null,
): string {
  if (!st.melds.length) return '';
  const groups = st.melds
    .map((m) => {
      const tilesHtml = m.tiles
        .map((t, idx) => {
          const isBack = m.type === 'ankan' && (idx === 0 || idx === 3 || (!isRevealed && t < 0));
          const isSame = !isBack && hiTile !== null && t === hiTile;
          const isSide =
            (m.type === 'chi' && idx === 0) ||
            ((m.type === 'pon' || m.type === 'daiminkan' || m.type === 'shominkan') && idx === 1);
          const cls = [isSide ? 'is-side' : '', isSame ? 'is-play-same-hi' : ''].filter(Boolean).join(' ');
          return renderTileSvg(isBack ? -1 : t, 'opp', cls);
        })
        .join('');
      return `<span class="rv-meld-group">${tilesHtml}</span>`;
    })
    .join('');
  return `<div class="rv-opp-melds">${groups}</div>`;
}

function renderFlowerPocket2D(
  snap: McrTableSnapshot,
  st: SeatSnapshot,
  isSelf: boolean,
  visRiverLen: number,
): string {
  if (!st.flowers.length) return '';
  const overflowCls = visRiverLen > 18 ? ' is-row3-overflow' : '';
  const isFreshFlower =
    snap.lastActionLabel?.kind === 'flower' && snap.lastActionLabel.seat === st.seat;
  const recentSlice = st.flowers.slice(-4);
  const shown = recentSlice
    .map((f, idx) =>
      renderTileSvg(
        f,
        'fl',
        idx === recentSlice.length - 1 && isFreshFlower ? 'is-flower is-last-flower' : 'is-flower',
      ),
    )
    .join('');
  const extra = st.flowers.length > 4 ? `<span class="rv-fl-extra">+${st.flowers.length - 4}</span>` : '';
  return `<div class="mcr-2d-flower-pocket${isSelf ? ' is-self-pocket' : ''}${overflowCls}" title="화패 ${st.flowers.length}장 (+${st.flowers.length}점)">${shown}${extra}</div>`;
}

function fmtDiff(diff: number): string {
  if (diff === 0) return '±0';
  return diff > 0 ? `+${diff}` : `${diff}`;
}

export function renderMcrBoard2DHtml(snap: McrTableSnapshot, opts: Board2DRenderOptions = {}): string {
  const viewer = snap.viewerSeat;
  const hiTile = opts.highlightTileId ?? null;
  const revealedGlobal = Boolean(
    opts.revealAllHands || snap.phase === 'round_end' || snap.phase === 'match_end',
  );

  const seatSlots: Array<{ rel: number; abs: number; deg: number; dir: 'bottom' | 'right' | 'top' | 'left'; isSelf: boolean }> = [
    { rel: 0, abs: viewer, deg: 0, dir: 'bottom', isSelf: true },
    { rel: 1, abs: (viewer + 1) % 4, deg: -90, dir: 'right', isSelf: false },
    { rel: 2, abs: (viewer + 2) % 4, deg: 180, dir: 'top', isSelf: false },
    { rel: 3, abs: (viewer + 3) % 4, deg: 90, dir: 'left', isSelf: false },
  ];

  const seatGroupsHtml = seatSlots
    .map(({ abs, deg, dir, isSelf }) => {
      const st = snap.seats[abs];
      const { html: riverHtml, visibleCount } = renderRiver2D(snap, st, opts);
      const flowerPocketHtml = renderFlowerPocket2D(snap, st, isSelf, visibleCount);

      let oppLineHtml = '';
      if (!isSelf) {
        const revealed = revealedGlobal && st.hand !== null;
        const concHtml = revealed
          ? st.hand!
              .map((t, ti) => {
                const isDr = st.hasDrawn && ti === st.hand!.length - 1;
                const isSame = hiTile !== null && t === hiTile;
                return renderTileSvg(
                  t,
                  'opp',
                  [isDr ? 'is-opp-drawn' : '', isSame ? 'is-play-same-hi' : ''].filter(Boolean).join(' '),
                );
              })
              .join('')
          : Array.from({ length: st.concealedCount }, (_, ti) => {
              const isDr = st.hasDrawn && ti === st.concealedCount - 1;
              return renderTileSvg(-1, 'opp', isDr ? 'is-opp-drawn' : '');
            }).join('');
        const meldsHtml = renderMelds2D(st, revealed, hiTile);
        oppLineHtml = `
          <div class="rv-opp-hand-row${st.melds.length ? '' : ' is-no-melds'}">
            <div class="rv-opp-conc">${concHtml}</div>
            ${meldsHtml}
          </div>
        `;
      }

      return `
        <div class="rv-seat-group" data-seat-dir="${dir}" style="transform: rotate(${deg}deg);">
          ${riverHtml}
          ${flowerPocketHtml}
          ${oppLineHtml}
        </div>
      `;
    })
    .join('');

  const selfScore = snap.seats[viewer].score;
  const compassEdgesHtml = seatSlots
    .map(({ abs, deg, isSelf }) => {
      const st = snap.seats[abs];
      const isDealer = abs === 0;
      const isTurn = snap.currentSeat === abs && snap.phase === 'turn';
      const scoreText = st.score > 0 ? `+${st.score}` : `${st.score}`;
      const diff = st.score - selfScore;
      const diffCls = diff > 0 ? ' is-diff-pos' : diff < 0 ? ' is-diff-neg' : ' is-diff-zero';
      const scoreHtml = isSelf
        ? `<span class="rv-sc">${scoreText}</span>`
        : `<span class="rv-sc has-diff"><span class="rv-sc-abs">${scoreText}</span><span class="rv-sc-diff${diffCls}">${fmtDiff(diff)}</span></span>`;
      return `
        <div class="rv-edge" style="transform: rotate(${deg}deg);">
          ${isTurn ? '<div class="rv-edge-turn"></div>' : ''}
          <div class="rv-edge-bar">
            <span class="rv-wind${isDealer ? ' dealer' : ''}">${WIND_CHARS[abs]}</span>
            ${scoreHtml}
            ${renderFlowerIconInline(st.flowers.length)}
          </div>
        </div>
      `;
    })
    .join('');

  const seatPlatesHtml = seatSlots
    .map(({ abs, dir, isSelf }) => {
      const st = snap.seats[abs];
      const isThinking = snap.aiThinkingSeat === abs;
      const isTurn = snap.currentSeat === abs && snap.phase === 'turn';
      const windChar = WIND_CHARS[abs];
      const rolePrefix = isSelf ? '' : dir === 'top' ? '대면' : dir === 'left' ? '상가' : '하가';
      const aiBadge = st.isHuman ? '' : `<span class="mcr-ai-badge" title="AI 플레이어">AI</span>`;
      return `
        <div class="pr-play-plate is-${dir}${isThinking ? ' is-thinking' : ''}${isTurn ? ' is-turn' : ''}">
          <span class="mcr-wind-chip">${windChar}</span>
          ${rolePrefix ? `<span class="pl-role">${rolePrefix}</span>` : ''}
          ${aiBadge}
          <b class="${isSelf ? 'is-self-tag' : 'is-ai-tag'}">${esc(st.name)}${isThinking ? '…' : ''}</b>
          ${renderFlowerIconInline(st.flowers.length)}
        </div>
      `;
    })
    .join('');

  const matchTag = MATCH_LENGTH_LABELS[snap.matchLength] || '국표마작';
  const scaleAttr = opts.initialScale ? ` style="--rv-scale:${opts.initialScale}"` : '';

  return `
    <div class="rv-board-outer" id="mcr-board-outer"${opts.outerStyleAttr || ''}>
      <svg class="rv-mat-guides-svg" viewBox="0 0 700 610" preserveAspectRatio="none" aria-hidden="true">
        <!-- Diagonal lines (대각선) -->
        <line x1="0" y1="0" x2="700" y2="610" class="rv-mg-shadow" />
        <line x1="700" y1="0" x2="0" y2="610" class="rv-mg-shadow" />
        <line x1="0" y1="0" x2="700" y2="610" class="rv-mg-line" />
        <line x1="700" y1="0" x2="0" y2="610" class="rv-mg-line" />
        <!-- Horizontal & Vertical cross lines (가로선 · 세로선) -->
        <line x1="0" y1="305" x2="700" y2="305" class="rv-mg-shadow" />
        <line x1="350" y1="0" x2="350" y2="610" class="rv-mg-shadow" />
        <line x1="0" y1="305" x2="700" y2="305" class="rv-mg-line" />
        <line x1="350" y1="0" x2="350" y2="610" class="rv-mg-line" />
        <!-- Outer & inner zone horizontal/vertical frame lines -->
        <rect x="22" y="20" width="656" height="570" rx="10" class="rv-mg-shadow" fill="none" />
        <rect x="22" y="20" width="656" height="570" rx="10" class="rv-mg-line" fill="none" />
        <rect x="148" y="130" width="404" height="350" rx="8" class="rv-mg-shadow" fill="none" />
        <rect x="148" y="130" width="404" height="350" rx="8" class="rv-mg-line is-soft" fill="none" />
      </svg>
      <div class="rv-board" id="mcr-board-2d"${scaleAttr}>
        ${seatGroupsHtml}
        <div class="rv-center-box${opts.showScoreDiff ? ' is-diff-pinned' : ''}" id="mcr-center-box" title="호버: 내 점수와 차이 미리보기">
          <div class="rv-center-core">
            <span class="rv-core-rt-tag">${esc(matchTag)}</span>
            <div class="rv-round-name">${WIND_CHARS[snap.roundWind]}${snap.roundNumber}局</div>
            <div class="rv-center-meta"><span>남은 패 <b>${snap.wallRemaining}</b>장</span></div>
            <div class="rv-mcr-sub">${snap.roundIndex + 1}/${snap.totalRounds}국 · 최소 8점</div>
          </div>
          ${compassEdgesHtml}
        </div>
        ${seatPlatesHtml}
      </div>
    </div>
  `;
}

/**
 * Observes `.rv-board-outer` size and keeps `.rv-board` (700×610) crisply fitted with zero clipping.
 */
export function attachBoard2DScaler(root: ParentNode): () => void {
  const outer = root.querySelector<HTMLElement>('.rv-board-outer');
  const board = root.querySelector<HTMLElement>('.rv-board');
  if (!outer || !board) return () => {};

  const update = () => {
    const w = outer.clientWidth;
    const h = outer.clientHeight;
    if (w > 0 && h > 0) {
      const scale = Math.min((w - 8) / 700, (h - 8) / 610, 1.38);
      board.style.setProperty('--rv-scale', Math.max(0.28, scale).toFixed(4));
    }
  };

  update();
  const ro = new ResizeObserver(update);
  ro.observe(outer);
  window.addEventListener('resize', update);
  return () => {
    ro.disconnect();
    window.removeEventListener('resize', update);
  };
}
