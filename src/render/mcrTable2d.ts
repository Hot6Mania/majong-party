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

import { MATCH_LENGTH_LABELS, type McrMeld } from '../mcr/mcrGame.ts';
import { WIND_CHARS, WIND_NAMES_KO, tileIdToCode, tileNameKo, tileSvgUrl } from '../mcr/tiles.ts';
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

export interface Board2DEditorOptions {
  activeSeat: number;
  activeZone: 'hand' | 'river' | 'chi' | 'pon' | 'daiminkan' | 'shominkan' | 'ankan' | 'flower';
  totalFlowersCount: number;
  activePopoverKind?: 'round' | 'seat' | null;
  activePopoverSeat?: number | null;
}

export interface Board2DRenderOptions {
  showTsumogiri?: boolean;
  highlightTileId?: number | null;
  revealAllHands?: boolean;
  showNicknames?: boolean;
  hideSeatPlates?: boolean;
  clickableSeatPlates?: boolean;
  outerStyleAttr?: string;
  initialScale?: string;
  showScoreDiff?: boolean;
  editor?: Board2DEditorOptions;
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

/**
 * Places the single winning tile cleanly at the very end of the concealed hand.
 */
export function orderWinningHandForDisplay(
  hand: readonly number[],
  winningTile: number | undefined,
): { base: number[]; winTile: number | null } {
  if (winningTile === undefined || hand.length === 0) {
    return { base: [...hand], winTile: null };
  }
  const base = [...hand];
  const idx = base.lastIndexOf(winningTile);
  if (idx >= 0) {
    base.splice(idx, 1);
    return { base, winTile: winningTile };
  }
  return { base, winTile: winningTile };
}

/**
 * paipu-review style Meld Block HTML renderer (used across 2D board, self dock, replay, & settlement):
 *  - Chi: called tile leftmost, rotated 90° sideways
 *  - Pon / Daiminkan: sideways called tile by relative seat (상가=left, 대면=middle, 하가=right)
 *  - Shominkan (가깡): 4th added tile stacked neatly sideways atop the sideways called tile (`.rv-kakan-stack`)
 *  - Ankan (암공): ALL 4 tiles face-down during active play; flip face-up on Hu / Ryukyoku with `.is-ankan-reveal`
 */
export function renderMeldBlockHtml(
  m: McrMeld,
  seat: number,
  size: 'opp' | 'ml' = 'opp',
  opts: {
    revealed?: boolean;
    animateAnkanReveal?: boolean;
    highlightTileId?: number | null;
    isOwner?: boolean;
    groupClass?: string;
  } = {},
): string {
  const revealed = Boolean(opts.revealed);
  const hiTile = opts.highlightTileId ?? null;
  const grpCls = opts.groupClass ?? (size === 'opp' ? 'rv-meld-group' : 'mcr-meld-group');

  // Arrange Chi so calledTile sits at index 0 (leftmost, sideways)
  const orderedTiles = [...m.tiles];
  if (m.type === 'chi' && m.calledTile >= 0) {
    const ci = orderedTiles.indexOf(m.calledTile);
    if (ci > 0) {
      orderedTiles.splice(ci, 1);
      orderedTiles.unshift(m.calledTile);
    }
  }

  const relFrom = ((m.fromSeat - seat) % 4 + 4) % 4;

  // Ankan (암공): hidden (4 backs) during play, revealed (4 faces + flip animation) on Hu / Ryukyoku
  if (m.type === 'ankan') {
    const showFace = revealed && orderedTiles.every((t) => t >= 0);
    const ownerTitle =
      !showFace && opts.isOwner && m.firstTile >= 0
        ? `title="암공 (${esc(tileNameKo(m.firstTile))}) · 화료 또는 유국 시 공개"`
        : !showFace
          ? 'title="암공 · 화료 또는 유국 시 공개"'
          : 'title="암공 공개 검증"';
    const tilesHtml = orderedTiles
      .map((t, idx) => {
        if (!showFace) {
          return renderTileSvg(-1, size, 'is-ankan-back');
        }
        const isSame = hiTile !== null && t === hiTile;
        const cls = [
          opts.animateAnkanReveal ? 'is-ankan-reveal' : '',
          isSame ? 'is-play-same-hi' : '',
        ]
          .filter(Boolean)
          .join(' ');
        return renderTileSvg(t, size, cls, opts.animateAnkanReveal ? `style="--ak-i:${idx}"` : '');
      })
      .join('');
    return `<span class="${grpCls} is-meld-ankan${showFace ? ' is-revealed' : ''}" ${ownerTitle}>${tilesHtml}</span>`;
  }

  // Shominkan (가깡): 3 base tiles + stacked sideways 4th tile directly above the sideways called tile
  if (m.type === 'shominkan' && orderedTiles.length === 4) {
    const sideIdx = relFrom === 1 ? 2 : relFrom === 2 ? 1 : 0;
    const parts: string[] = [];
    for (let idx = 0; idx < 3; idx++) {
      const t = orderedTiles[idx];
      const isSame = hiTile !== null && t === hiTile;
      if (idx === sideIdx) {
        const t4 = orderedTiles[3];
        const isSame4 = hiTile !== null && t4 === hiTile;
        const topTile = renderTileSvg(t4, size, ['is-side', 'is-kakan-top', isSame4 ? 'is-play-same-hi' : ''].filter(Boolean).join(' '));
        const botTile = renderTileSvg(t, size, ['is-side', isSame ? 'is-play-same-hi' : ''].filter(Boolean).join(' '));
        parts.push(`<span class="rv-kakan-stack">${topTile}${botTile}</span>`);
      } else {
        parts.push(renderTileSvg(t, size, isSame ? 'is-play-same-hi' : ''));
      }
    }
    return `<span class="${grpCls} is-meld-shominkan">${parts.join('')}</span>`;
  }

  // Chi / Pon / Daiminkan
  const n = orderedTiles.length;
  const sideIdx =
    m.type === 'chi'
      ? 0
      : relFrom === 1
        ? n - 1
        : relFrom === 2
          ? 1
          : 0;
  const tilesHtml = orderedTiles
    .map((t, idx) => {
      const isSide = idx === sideIdx;
      const isSame = hiTile !== null && t === hiTile;
      const cls = [isSide ? 'is-side' : '', isSame ? 'is-play-same-hi' : ''].filter(Boolean).join(' ');
      return renderTileSvg(t, size, cls);
    })
    .join('');
  return `<span class="${grpCls} is-meld-${m.type}">${tilesHtml}</span>`;
}

function renderRiver2D(
  snap: McrTableSnapshot,
  st: SeatSnapshot,
  opts: Board2DRenderOptions,
): { html: string; visibleCount: number } {
  const showTsumo = opts.showTsumogiri ?? true;
  const hiTile = opts.highlightTileId ?? null;
  const ed = opts.editor;
  const visEntries = st.river
    .map((rv, origIdx) => ({ rv, origIdx }))
    .filter(({ rv }) => !rv.claimed);
  const lastVisIdx = visEntries.length - 1;
  const isLastSeat = snap.lastDiscarder === st.seat;
  const isRonLoser =
    snap.settlement?.kind === 'hu' &&
    !snap.settlement.isTsumo &&
    !snap.settlement.isRobbingKong &&
    snap.settlement.loserSeat === st.seat;
  const showAddSlot = Boolean(ed && visEntries.length < 24);
  const totalDisplayCount = visEntries.length + (showAddSlot ? 1 : 0);
  const compact4 = totalDisplayCount > 18;

  const isActiveRiverSlot = Boolean(ed && ed.activeSeat === st.seat && ed.activeZone === 'river');
  const addSlotHtml = showAddSlot
    ? `<button type="button" class="ed-slot-tile ed-slot-river${isActiveRiverSlot ? ' is-active-slot' : ''}" data-ed-slot="river" data-ed-seat="${st.seat}" title="${WIND_NAMES_KO[st.seat]}가 버림패 추가">+</button>`
    : '';

  const rowsHtmlParts: string[] = [];
  for (let r = 0; r < 4; r++) {
    const start = r * 6;
    if (start >= visEntries.length) break;
    const end = r === 3 ? visEntries.length : Math.min(visEntries.length, start + 6);
    const rowSlice = visEntries.slice(start, end);
    const isLastRow = end === visEntries.length;
    const appendPlusHere = showAddSlot && isLastRow && (rowSlice.length < 6 || r === 3);

    const cells = rowSlice
      .map(({ rv, origIdx }, cIdx) => {
        const flatIdx = r * 6 + cIdx;
        const isLast = !ed && isLastSeat && flatIdx === lastVisIdx;
        const isRonTile = !ed && isRonLoser && flatIdx === lastVisIdx;
        const isSame = hiTile !== null && rv.tile === hiTile;
        const cls = [
          showTsumo && rv.tsumogiri && !isRonTile ? 'is-tsumogiri' : '',
          isRonTile ? 'is-ron-claimed-ghost' : isLast ? 'is-last-discard' : '',
          isSame ? 'is-play-same-hi' : '',
          ed ? 'is-ed-tile' : '',
        ]
          .filter(Boolean)
          .join(' ');
        const extraAttrs = [
          isRonTile ? 'data-ron-win-tile="1"' : '',
          ed ? `data-ed-rm-river="${st.seat}:${origIdx}"` : '',
        ]
          .filter(Boolean)
          .join(' ');
        return renderTileSvg(rv.tile, 'rv', cls, extraAttrs);
      })
      .join('');
    rowsHtmlParts.push(`<div class="rv-river-row">${cells}${appendPlusHere ? addSlotHtml : ''}</div>`);
  }

  // If river is empty OR last row is full (6/12/18 tiles), place `+` on the next new row!
  if (showAddSlot && (visEntries.length === 0 || (visEntries.length % 6 === 0 && visEntries.length <= 18))) {
    rowsHtmlParts.push(`<div class="rv-river-row">${addSlotHtml}</div>`);
  }

  return {
    html: `<div class="rv-river-box${compact4 ? ' is-4row' : ''}${ed ? ' is-ed-river' : ''}">${rowsHtmlParts.join('')}</div>`,
    visibleCount: totalDisplayCount,
  };
}

function renderMelds2D(
  st: SeatSnapshot,
  isRoundOver: boolean,
  hiTile: number | null,
  ed?: Board2DEditorOptions,
): string {
  if (!st.melds.length && !ed) return '';
  const groups = st.melds
    .map((m, mi) => {
      const blk = renderMeldBlockHtml(m, st.seat, 'opp', {
        revealed: isRoundOver || Boolean(ed),
        animateAnkanReveal: isRoundOver && !ed,
        highlightTileId: hiTile,
        groupClass: 'rv-meld-group',
      });
      if (!ed) return blk;
      return `<button type="button" class="ed-meld-del-btn" data-ed-rm-meld="${st.seat}:${mi}" title="클릭하면 후로 제거">${blk}</button>`;
    })
    .join('');

  const isMeldZoneActive = Boolean(
    ed &&
      ed.activeSeat === st.seat &&
      (ed.activeZone === 'chi' ||
        ed.activeZone === 'pon' ||
        ed.activeZone === 'daiminkan' ||
        ed.activeZone === 'shominkan' ||
        ed.activeZone === 'ankan'),
  );
  const addMeldHtml =
    ed && st.melds.length < 4
      ? `<button type="button" class="ed-slot-meld${isMeldZoneActive ? ' is-active-slot' : ''}" data-ed-slot="meld" data-ed-seat="${st.seat}" title="${WIND_NAMES_KO[st.seat]}가 후로 추가">+ 후로</button>`
      : '';

  return `<div class="rv-opp-melds${ed ? ' is-ed-melds' : ''}">${groups}${addMeldHtml}</div>`;
}

function renderFlowerPocket2D(
  snap: McrTableSnapshot,
  st: SeatSnapshot,
  isSelf: boolean,
  visRiverLen: number,
  ed?: Board2DEditorOptions,
): string {
  if (!st.flowers.length && !ed) return '';
  const overflowCls = visRiverLen > 18 ? ' is-row3-overflow' : '';
  const isFreshFlower =
    !ed && snap.lastActionLabel?.kind === 'flower' && snap.lastActionLabel.seat === st.seat;
  const startIdx = Math.max(0, st.flowers.length - 4);
  const recentSlice = st.flowers.slice(startIdx);
  const shown = recentSlice
    .map((f, idx) => {
      const realIdx = startIdx + idx;
      const cls = [
        'is-flower',
        idx === recentSlice.length - 1 && isFreshFlower ? 'is-last-flower' : '',
        ed ? 'is-ed-tile' : '',
      ]
        .filter(Boolean)
        .join(' ');
      const attr = ed ? `data-ed-rm-flower="${st.seat}:${realIdx}"` : '';
      return renderTileSvg(f, 'fl', cls, attr);
    })
    .join('');
  const extra = st.flowers.length > 4 ? `<span class="rv-fl-extra">+${st.flowers.length - 4}</span>` : '';
  const isActiveFl = Boolean(ed && ed.activeSeat === st.seat && ed.activeZone === 'flower');
  const addFlowerHtml =
    ed && ed.totalFlowersCount < 8
      ? `<button type="button" class="ed-slot-flower${isActiveFl ? ' is-active-slot' : ''}" data-ed-slot="flower" data-ed-seat="${st.seat}" title="${WIND_NAMES_KO[st.seat]}가 화패 추가">+화</button>`
      : '';
  return `<div class="mcr-2d-flower-pocket${isSelf ? ' is-self-pocket' : ''}${overflowCls}${ed ? ' is-ed-pocket' : ''}" title="화패 ${st.flowers.length}장 (+${st.flowers.length}점)">${shown}${extra}${addFlowerHtml}</div>`;
}

function fmtDiff(diff: number): string {
  if (diff === 0) return '±0';
  return diff > 0 ? `+${diff}` : `${diff}`;
}

export function renderMcrBoard2DHtml(snap: McrTableSnapshot, opts: Board2DRenderOptions = {}): string {
  const viewer = snap.viewerSeat;
  const hiTile = opts.highlightTileId ?? null;
  const isRoundOver = snap.phase === 'round_end' || snap.phase === 'match_end';
  const revealedGlobal = Boolean(opts.revealAllHands || isRoundOver);

  const seatSlots: Array<{ rel: number; abs: number; deg: number; dir: 'bottom' | 'right' | 'top' | 'left'; isSelf: boolean }> = [
    { rel: 0, abs: viewer, deg: 0, dir: 'bottom', isSelf: true },
    { rel: 1, abs: (viewer + 1) % 4, deg: -90, dir: 'right', isSelf: false },
    { rel: 2, abs: (viewer + 2) % 4, deg: 180, dir: 'top', isSelf: false },
    { rel: 3, abs: (viewer + 3) % 4, deg: 90, dir: 'left', isSelf: false },
  ];

  const ed = opts.editor;
  const seatGroupsHtml = seatSlots
    .map(({ abs, deg, dir, isSelf }) => {
      const st = snap.seats[abs];
      const { html: riverHtml, visibleCount } = renderRiver2D(snap, st, opts);
      const flowerPocketHtml = renderFlowerPocket2D(snap, st, isSelf, visibleCount, ed);

      let oppLineHtml = '';
      if (!isSelf) {
        const revealed = revealedGlobal && st.hand !== null;
        const isWinner = isRoundOver && snap.settlement?.kind === 'hu' && snap.settlement.winnerSeat === abs;
        let concHtml = '';
        if (revealed) {
          if (isWinner && snap.settlement?.winningTile !== undefined) {
            const winFullHand =
              snap.settlement.revealedHands?.[abs]?.length
                ? snap.settlement.revealedHands[abs]
                : st.hand!;
            const ord = orderWinningHandForDisplay(winFullHand, snap.settlement.winningTile);
            concHtml = ord.base
              .map((t) => renderTileSvg(t, 'opp', hiTile !== null && t === hiTile ? 'is-play-same-hi' : ''))
              .join('');
            if (ord.winTile !== null) {
              concHtml += renderTileSvg(
                ord.winTile,
                'opp',
                ['is-opp-drawn', 'is-win-tile', hiTile !== null && ord.winTile === hiTile ? 'is-play-same-hi' : ''].filter(Boolean).join(' '),
                'data-tsumo-win-tile="1"',
              );
            }
          } else {
            concHtml = st.hand!
              .map((t, ti) => {
                const isDr = st.hasDrawn && ti === st.hand!.length - 1;
                const isSame = hiTile !== null && t === hiTile;
                return renderTileSvg(
                  t,
                  'opp',
                  [isDr ? 'is-opp-drawn' : '', isSame ? 'is-play-same-hi' : ''].filter(Boolean).join(' '),
                );
              })
              .join('');
          }
        } else {
          concHtml = Array.from({ length: st.concealedCount }, (_, ti) => {
            const isDr = st.hasDrawn && ti === st.concealedCount - 1;
            return renderTileSvg(-1, 'opp', isDr ? 'is-opp-drawn' : '');
          }).join('');
        }
        const meldsHtml = renderMelds2D(st, isRoundOver || Boolean(opts.revealAllHands), hiTile, ed);
        oppLineHtml = `
          <div class="rv-opp-hand-row${st.melds.length || ed ? '' : ' is-no-melds'}">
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
      const isPopActive = Boolean(ed && ed.activePopoverKind === 'seat' && ed.activePopoverSeat === abs);
      const edBarAttrs = ed
        ? ` data-ed-pop="seat" data-ed-seat="${abs}" role="button" tabindex="0" title="클릭하면 ${WIND_NAMES_KO[abs]}가 점수·화패·닉네임을 변경해요"`
        : '';
      return `
        <div class="rv-edge" style="transform: rotate(${deg}deg);">
          ${isTurn ? '<div class="rv-edge-turn"></div>' : ''}
          <div class="rv-edge-bar${ed ? ' is-ed-clickable' : ''}${isPopActive ? ' is-ed-pop-open' : ''}"${edBarAttrs}>
            <span class="rv-wind${isDealer ? ' dealer' : ''}">${WIND_NAMES_KO[abs]}</span>
            ${scoreHtml}
            ${renderFlowerIconInline(st.flowers.length)}
          </div>
        </div>
      `;
    })
    .join('');

  const showNicknames = opts.showNicknames !== false;
  const clickablePlates = Boolean(opts.clickableSeatPlates);
  const seatPlatesHtml = opts.hideSeatPlates
    ? ''
    : seatSlots
    .map(({ abs, dir, isSelf }) => {
      const st = snap.seats[abs];
      const isThinking = snap.aiThinkingSeat === abs;
      const isTurn = snap.currentSeat === abs && snap.phase === 'turn';
      const windLabel = `${WIND_NAMES_KO[abs]}가`;
      const rolePrefix = isSelf ? '' : dir === 'top' ? '대면' : dir === 'left' ? '상가' : '하가';
      const aiBadge = showNicknames && !st.isHuman ? `<span class="mcr-ai-badge" title="AI 플레이어">AI</span>` : '';
      const isPopActive = Boolean(ed && ed.activePopoverKind === 'seat' && ed.activePopoverSeat === abs);
      const clickAttr = ed
        ? `data-ed-pop="seat" data-ed-seat="${abs}" role="button" tabindex="0" title="클릭하면 ${esc(st.name)} 점수·화패·자풍을 편집해요"`
        : clickablePlates
          ? `data-switch-player-idx="${st.playerIdx}" role="button" tabindex="0" title="클릭하면 ${esc(showNicknames ? st.name : windLabel)} 시점으로 전환해요"`
          : '';
      return `
        <div class="pr-play-plate is-${dir}${isThinking ? ' is-thinking' : ''}${isTurn ? ' is-turn' : ''}${clickablePlates || ed ? ' is-clickable-plate' : ''}${isSelf && clickablePlates && !ed ? ' is-cur-pov' : ''}${isPopActive ? ' is-ed-pop-open' : ''}" ${clickAttr}>
          <span class="mcr-wind-chip">${windLabel}</span>
          ${rolePrefix ? `<span class="pl-role">${rolePrefix}</span>` : ''}
          ${aiBadge}
          ${showNicknames ? `<b class="${isSelf ? 'is-self-tag' : 'is-ai-tag'}">${esc(st.name)}${isThinking ? '…' : ''}</b>` : ''}
          ${renderFlowerIconInline(st.flowers.length)}
        </div>
      `;
    })
    .join('');

  const matchTag = MATCH_LENGTH_LABELS[snap.matchLength] || '국표마작';
  const scaleAttr = opts.initialScale ? ` style="--rv-scale:${opts.initialScale}"` : '';
  const isRoundPopActive = Boolean(ed && ed.activePopoverKind === 'round');
  const coreEdAttrs = ed
    ? ` data-ed-pop="round" role="button" tabindex="0" title="클릭하면 장풍·국·자풍·순목·남은 패를 변경해요"`
    : '';

  return `
    <div class="rv-board-outer" id="mcr-board-outer"${opts.outerStyleAttr || ''}>
      <svg class="rv-mat-guides-svg" viewBox="0 0 820 640" preserveAspectRatio="none" aria-hidden="true">
        <!-- Diagonal wooden miter seams (대각선 이음선) -->
        <line x1="0" y1="0" x2="820" y2="640" class="rv-mg-shadow" />
        <line x1="820" y1="0" x2="0" y2="640" class="rv-mg-shadow" />
        <line x1="0" y1="0" x2="820" y2="640" class="rv-mg-line is-soft" />
        <line x1="820" y1="0" x2="0" y2="640" class="rv-mg-line is-soft" />
        <!-- Horizontal & Vertical center cross wooden hairlines (가로선 · 세로선) -->
        <line x1="0" y1="320" x2="820" y2="320" class="rv-mg-shadow" />
        <line x1="410" y1="0" x2="410" y2="640" class="rv-mg-shadow" />
        <line x1="0" y1="320" x2="820" y2="320" class="rv-mg-line" />
        <line x1="410" y1="0" x2="410" y2="640" class="rv-mg-line" />
        <!-- Outer wooden inlay trim -->
        <rect x="26" y="20" width="768" height="600" rx="10" class="rv-mg-shadow" fill="none" />
        <rect x="26" y="20" width="768" height="600" rx="10" class="rv-mg-line" fill="none" />
        <!-- Automatic table 4-way lift-door paired wooden slits (승강구 얇은 가로·세로 나무 홈선) -->
        <rect x="172" y="128" width="476" height="384" rx="8" class="rv-mg-shadow" fill="none" />
        <rect x="172" y="128" width="476" height="384" rx="8" class="rv-mg-line" fill="none" />
        <rect x="182" y="138" width="456" height="364" rx="6" class="rv-mg-line is-soft" fill="none" />
        <!-- Fine rail-extension horizontal & vertical wood alignment hairlines -->
        <line x1="0" y1="128" x2="172" y2="128" class="rv-mg-shadow" />
        <line x1="648" y1="128" x2="820" y2="128" class="rv-mg-shadow" />
        <line x1="0" y1="512" x2="172" y2="512" class="rv-mg-shadow" />
        <line x1="648" y1="512" x2="820" y2="512" class="rv-mg-shadow" />
        <line x1="172" y1="0" x2="172" y2="128" class="rv-mg-shadow" />
        <line x1="648" y1="0" x2="648" y2="128" class="rv-mg-shadow" />
        <line x1="172" y1="512" x2="172" y2="640" class="rv-mg-shadow" />
        <line x1="648" y1="512" x2="648" y2="640" class="rv-mg-shadow" />
        <line x1="0" y1="128" x2="172" y2="128" class="rv-mg-line is-soft" />
        <line x1="648" y1="128" x2="820" y2="128" class="rv-mg-line is-soft" />
        <line x1="0" y1="512" x2="172" y2="512" class="rv-mg-line is-soft" />
        <line x1="648" y1="512" x2="820" y2="512" class="rv-mg-line is-soft" />
        <line x1="172" y1="0" x2="172" y2="128" class="rv-mg-line is-soft" />
        <line x1="648" y1="0" x2="648" y2="128" class="rv-mg-line is-soft" />
        <line x1="172" y1="512" x2="172" y2="640" class="rv-mg-line is-soft" />
        <line x1="648" y1="512" x2="648" y2="640" class="rv-mg-line is-soft" />
        <!-- Inner center lift-plate wooden rim -->
        <rect x="312" y="222" width="196" height="196" rx="14" class="rv-mg-shadow" fill="none" />
        <rect x="312" y="222" width="196" height="196" rx="14" class="rv-mg-line is-soft" fill="none" />
      </svg>
      <div class="rv-board" id="mcr-board-2d"${scaleAttr}>
        ${seatGroupsHtml}
        <div class="rv-center-box${opts.showScoreDiff ? ' is-diff-pinned' : ''}${ed ? ' is-ed-center' : ''}" id="mcr-center-box" title="${ed ? '중앙 국면·각 좌석 점수를 클릭해 바로 변경하세요' : '호버: 내 점수와 차이 미리보기'}">
          <div class="rv-center-core${ed ? ' is-ed-clickable' : ''}${isRoundPopActive ? ' is-ed-pop-open' : ''}"${coreEdAttrs}>
            <span class="rv-core-rt-tag">${ed ? '국면 편집 ✎' : esc(matchTag)}</span>
            <div class="rv-round-name">${WIND_CHARS[snap.roundWind]}${snap.roundNumber}局</div>
            <div class="rv-center-meta"><span>남은 패 <b>${snap.wallRemaining}</b>장</span></div>
            <div class="rv-mcr-sub">${ed ? `자풍 ${WIND_NAMES_KO[viewer]}가 · 탭해서 변경` : `${snap.roundIndex + 1}/${snap.totalRounds}국 · 최소 8점`}</div>
          </div>
          ${compassEdgesHtml}
        </div>
        ${seatPlatesHtml}
      </div>
    </div>
  `;
}

/**
 * Observes the 2D stage & `.rv-board-outer` so the tabletop ALWAYS stays clearly landscape
 * (wider than tall, >= 1.28:1) and `.rv-board` (820×640, 4-row-safe) fits crisply with zero clipping.
 */
export function attachBoard2DScaler(root: ParentNode): () => void {
  const outer = root.querySelector<HTMLElement>('.rv-board-outer');
  const board = root.querySelector<HTMLElement>('.rv-board');
  if (!outer || !board) return () => {};
  const stage = outer.parentElement;

  const update = () => {
    const isMobilePortrait = window.innerWidth <= 760 && window.innerHeight >= window.innerWidth;
    if (stage) {
      if (isMobilePortrait) {
        // Mobile portrait: edge-to-edge full width & tight paipu-review crop (612×580) for maximum tile legibility!
        const sw = Math.max(240, stage.clientWidth);
        const sh = Math.max(180, stage.clientHeight);
        outer.style.width = `${sw}px`;
        outer.style.height = `${sh}px`;
      } else {
        const sw = Math.max(240, stage.clientWidth - 20);
        const sh = Math.max(180, stage.clientHeight - 16);
        // Desktop / tablet landscape: enforce genuine wide landscape proportion (never 1x1 / portrait!)
        const minRatio = 1.28; // 820 / 640
        const maxRatio = 1.54;
        let targetW = sw;
        let targetH = sh;
        if (targetW / targetH < minRatio) {
          targetH = Math.max(180, Math.floor(targetW / minRatio));
        } else if (targetW / targetH > maxRatio) {
          targetW = Math.min(sw, Math.floor(targetH * maxRatio));
        }
        outer.style.width = `${targetW}px`;
        outer.style.height = `${targetH}px`;
      }
    }
    const w = outer.clientWidth;
    const h = outer.clientHeight;
    if (w > 0 && h > 0) {
      const bw = board.offsetWidth || (isMobilePortrait ? 612 : 820);
      const bh = board.offsetHeight || (isMobilePortrait ? 580 : 640);
      const pad = isMobilePortrait ? 2 : 6;
      const scale = Math.min((w - pad) / bw, (h - pad) / bh, 1.42);
      board.style.setProperty('--rv-scale', Math.max(0.24, scale).toFixed(4));
    }
  };

  update();
  const ro = new ResizeObserver(update);
  if (stage) ro.observe(stage);
  ro.observe(outer);
  window.addEventListener('resize', update);
  return () => {
    ro.disconnect();
    window.removeEventListener('resize', update);
  };
}
