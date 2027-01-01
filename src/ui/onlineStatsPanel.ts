/**
 * Reusable MCR Online Statistics Panel & Live In-Game Stats Modal.
 *
 * Inspired by Mahjong Soul (`対戦詳細` · `役達成回数`) & Amae-Koromo (`기본` · `그 외`),
 * faithfully adapted to MCR (국표 마작):
 *  - Mode separation: 단위전 (`ranked`), 우인전 (`friend`), 대회전 (`tournament`)
 *  - Length separation: 일장전 (`full`), 반장전 (`south`), 동풍전 (`east`), 전체 (`all`)
 *  - Zero non-MCR concepts (no riichi, no ura-dora, no tobi, no exhaustive-draw tenpai).
 */

import type { MatchLength } from '../mcr/mcrGame.ts';
import { YAKU_CATALOG, Yaku } from '../mcr/yakuCatalog.ts';
import { onlineClient } from '../online/onlineClient.ts';
import { resolveProfileIconUrl } from '../online/protocol.ts';
import {
  computeDerivedMcrStats,
  mergeStatsBuckets,
  toStatsMatchLength,
  type OnlinePlayerStatsResponse,
  type OnlineRatingHistoryPoint,
  type StatsMatchLength,
  type UserModeStatsBucket,
} from '../online/statsTypes.ts';
import { TIER_LADDER, getTierByCode, renderTierEmblemSvg, type TierCode } from '../online/tierMeta.ts';
import type { OnlineMatchMode } from '../session/types.ts';
import { installTierEmblemClickDelegate } from './onlineSocialModals.ts';

export type StatsLengthFilter = 'all' | StatsMatchLength;
export type StatsSubTab = 'basic' | 'extra' | 'yaku';
export type StatsYakuSort = 'points' | 'count';

export function normalizeStatsLength(len?: MatchLength | 'all' | null): StatsLengthFilter {
  if (!len || len === 'all') return 'all';
  return toStatsMatchLength(len);
}

export interface OnlineStatsPanelState {
  mode: OnlineMatchMode;
  length: StatsLengthFilter;
  subTab: StatsSubTab;
  yakuSort: StatsYakuSort;
  hideZeroYaku: boolean;
}

export function createDefaultStatsPanelState(
  mode: OnlineMatchMode = 'ranked',
  length: StatsLengthFilter = 'all',
): OnlineStatsPanelState {
  return {
    mode,
    length,
    subTab: 'basic',
    yakuSort: 'points',
    hideZeroYaku: false,
  };
}

const MODE_LABELS: Record<OnlineMatchMode, string> = {
  ranked: '단위전',
  friend: '우인전',
  tournament: '대회전',
};

const LENGTH_LABELS: Record<StatsLengthFilter, string> = {
  all: '전체',
  full: '일장전',
  half: '반장전',
  east: '동풍전',
};

const LENGTH_SUB: Record<StatsLengthFilter, string> = {
  all: '동·반·일장 합산',
  full: '16국',
  half: '8국',
  east: '4국',
};

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtPct(v: number | null, digits = 2): string {
  return v === null ? '-' : `${v.toFixed(digits)}%`;
}

function fmtNum(v: number | null, digits = 2, signed = false): string {
  if (v === null) return '-';
  const fixed = v.toFixed(digits);
  return signed && v > 0 ? `+${fixed}` : fixed;
}

function fmtInt(v: number | null, suffix = '', signed = false): string {
  if (v === null) return '-';
  const r = Math.round(v);
  return `${signed && r > 0 ? `+${r}` : r}${suffix}`;
}

export function resolveStatsBucket(
  stats: OnlinePlayerStatsResponse,
  mode: OnlineMatchMode,
  length: StatsLengthFilter,
): UserModeStatsBucket {
  const byLen = stats.buckets[mode];
  if (length === 'all') {
    return mergeStatsBuckets([byLen.full, byLen.half, byLen.east]);
  }
  return byLen[length];
}

function modeTotalGames(stats: OnlinePlayerStatsResponse, mode: OnlineMatchMode): number {
  const b = stats.buckets[mode];
  return (b.full?.games ?? 0) + (b.half?.games ?? 0) + (b.east?.games ?? 0);
}

/**
 * Clean lacquer-and-gold SVG rating trajectory polyline chart (`레이팅 추이 꺾은선 그래프`).
 * Shown both in the full stats panel / in-game stats modal AND as a compact sparkline in the seat popover.
 */
function renderRatingLineChartHtml(
  stats: OnlinePlayerStatsResponse,
  opts?: { compact?: boolean; lengthFilter?: StatsLengthFilter },
): string {
  const rawHist: OnlineRatingHistoryPoint[] = stats.ratingHistory ?? [];
  const filteredHist =
    opts?.lengthFilter && opts.lengthFilter !== 'all'
      ? rawHist.filter((p) => p.matchLength === opts.lengthFilter)
      : rawHist;
  const hist = filteredHist.length > 0 ? filteredHist : rawHist;
  const isCompact = Boolean(opts?.compact);

  const W = isCompact ? 260 : 640;
  const H = isCompact ? 76 : 168;
  const padL = isCompact ? 34 : 48;
  const padR = isCompact ? 10 : 18;
  const padT = isCompact ? 10 : 16;
  const padB = isCompact ? 14 : 24;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  // Build plotted rating sequence: include initial ratingBefore of first match as starting anchor
  const points: Array<{
    rating: number;
    delta?: number;
    placement?: number;
    length?: StatsMatchLength;
    label: string;
  }> = [];

  if (hist.length > 0) {
    points.push({
      rating: hist[0].ratingBefore,
      label: `시작 ${hist[0].ratingBefore} R`,
    });
    hist.forEach((h, idx) => {
      const sign = h.delta > 0 ? `+${h.delta}` : String(h.delta);
      const lenKo = LENGTH_LABELS[h.matchLength];
      points.push({
        rating: h.ratingAfter,
        delta: h.delta,
        placement: h.placement,
        length: h.matchLength,
        label: `${idx + 1}전 · ${lenKo} · ${h.placement}위 · ${h.ratingAfter} R (${sign})`,
      });
    });
  } else {
    points.push({ rating: stats.profile.rating, label: `현재 ${stats.profile.rating} R` });
  }

  const ratings = points.map((p) => p.rating);
  let minR = Math.min(...ratings);
  let maxR = Math.max(...ratings);
  const spread = Math.max(40, maxR - minR);
  const padY = Math.max(18, Math.round(spread * 0.22));
  minR = Math.floor((minR - padY) / 10) * 10;
  maxR = Math.ceil((maxR + padY) / 10) * 10;
  if (maxR - minR < 60) {
    minR -= 20;
    maxR += 20;
  }

  const xAt = (i: number) =>
    points.length <= 1 ? padL + plotW * 0.5 : padL + (i / (points.length - 1)) * plotW;
  const yAt = (r: number) => padT + (1 - (r - minR) / Math.max(1, maxR - minR)) * plotH;

  const coords = points.map((p, i) => ({ x: xAt(i), y: yAt(p.rating), ...p }));
  const polyPoints = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const areaPath =
    coords.length >= 2
      ? `M ${coords[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} ` +
        coords.map((c) => `L ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ') +
        ` L ${coords[coords.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
      : '';

  // Y-axis guide ticks (3 ticks for compact, 4 for full)
  const tickCount = isCompact ? 3 : 4;
  const gridHtml = Array.from({ length: tickCount }, (_, i) => {
    const frac = i / (tickCount - 1);
    const val = Math.round((minR + (maxR - minR) * (1 - frac)) / 5) * 5;
    const y = yAt(val);
    return `
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" class="oms-rc-grid" />
      <text x="${padL - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" class="oms-rc-axis">${val}</text>
    `;
  }).join('');

  // Optional tier promotion threshold dashed guide inside visible Y-range
  const tierGuidesHtml = !isCompact
    ? TIER_LADDER.filter((t) => t.minRating > minR + 8 && t.minRating < maxR - 8)
        .slice(0, 2)
        .map((t) => {
          const y = yAt(t.minRating);
          return `
            <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" class="oms-rc-tier-line" stroke="${t.color}" />
            <text x="${W - padR - 4}" y="${(y - 4).toFixed(1)}" text-anchor="end" class="oms-rc-tier-lbl" fill="${t.color}">${esc(t.labelKo)} ${t.minRating}R</text>
          `;
        })
        .join('')
    : '';

  const nodeColor = (placement?: number): string => {
    if (placement === 1) return '#f5c768';
    if (placement === 2) return '#6ee7b7';
    if (placement === 3) return '#cbd5e1';
    if (placement === 4) return '#f87171';
    return '#e6c88a';
  };

  const maxPoint = coords.reduce(
    (best, c) => (c.rating > best.rating ? c : best),
    coords[0] ?? { x: 0, y: 0, rating: stats.profile.rating, label: '' },
  );

  const dotsHtml = coords
    .map((c, idx) => {
      const isLast = idx === coords.length - 1;
      const isPeak = !isLast && coords.length >= 2 && c === maxPoint;
      const r = isCompact ? (isLast ? 3.1 : 2) : isLast ? 4.5 : isPeak ? 4.1 : coords.length > 22 ? 2.4 : 3.0;
      const fill = isLast ? '#128afa' : isPeak ? '#ffe249' : nodeColor(c.placement);
      const stroke = isLast ? '#ffffff' : isPeak ? '#182742' : '#ffffff';
      return `
        ${isLast ? `<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="${(r + 4.2).toFixed(1)}" class="oms-rc-halo" />` : ''}
        <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${isLast || isPeak ? '1.8' : '1.1'}" class="oms-rc-dot ${isLast ? 'is-last' : ''}">
          <title>${esc(c.label)}</title>
        </circle>
      `;
    })
    .join('');

  const netDelta =
    hist.length > 0 ? hist[hist.length - 1].ratingAfter - hist[0].ratingBefore : 0;
  const netTxt =
    hist.length > 0
      ? `${netDelta > 0 ? `+${netDelta}` : netDelta} R`
      : '기록 대기';
  const netCls = netDelta > 0 ? 'is-pos' : netDelta < 0 ? 'is-neg' : '';
  const gradId = `oms-rc-fill-${isCompact ? 's' : 'f'}`;

  if (isCompact) {
    return `
      <div class="spop-rc-card">
        <div class="spop-rc-head">
          <span>레이팅 추이${hist.length > 0 ? ` (${hist.length}전)` : ''}</span>
          <b class="spop-rc-delta ${netCls}">${stats.profile.rating}R · ${netTxt}</b>
        </div>
        ${
          hist.length === 0
            ? `<div class="spop-rc-empty">단위전 완료 후 꺾은선 그래프가 표시돼요</div>`
            : `<svg class="oms-rc-svg is-compact" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="최근 단위전 레이팅 추이 꺾은선 그래프">
                <defs>
                  <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stop-color="#128afa" stop-opacity="0.32" />
                    <stop offset="100%" stop-color="#128afa" stop-opacity="0.01" />
                  </linearGradient>
                </defs>
                ${gridHtml}
                ${areaPath ? `<path d="${areaPath}" fill="url(#${gradId})" />` : ''}
                ${coords.length >= 2 ? `<polyline points="${polyPoints}" class="oms-rc-line" />` : ''}
                ${dotsHtml}
              </svg>`
        }
      </div>
    `;
  }

  return `
    <div class="mui-chart-area">
      <div class="mui-chart-head">
        <strong>최근 ${hist.length > 0 ? `${hist.length}전` : '20국'} 레이팅 추이</strong>
        <span class="mui-chart-meta">최고 <b>${stats.profile.peakRating} R</b> · 현재 <b>${stats.profile.rating} R</b>${hist.length > 0 ? ` (<em class="${netCls}">${netTxt}</em>)` : ''}</span>
      </div>
      ${
        hist.length === 0
          ? `<div class="mui-chart-empty">첫 단위전을 마치면 최근 대국 레이팅 추이가 꺾은선 그래프로 기록돼요.</div>`
          : `<div class="mui-chart-plot">
              <svg class="oms-rc-svg is-modern" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="단위전 레이팅 추이 꺾은선 그래프">
                <defs>
                  <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stop-color="#128afa" stop-opacity="0.28" />
                    <stop offset="100%" stop-color="#128afa" stop-opacity="0.0" />
                  </linearGradient>
                </defs>
                ${gridHtml}
                ${tierGuidesHtml}
                ${areaPath ? `<path d="${areaPath}" fill="url(#${gradId})" />` : ''}
                ${coords.length >= 2 ? `<polyline points="${polyPoints}" class="oms-rc-line is-modern" />` : ''}
                ${dotsHtml}
                <text x="${padL}" y="${H - 5}" text-anchor="start" class="oms-rc-axis">이전</text>
                <text x="${W - padR}" y="${H - 5}" text-anchor="end" class="oms-rc-axis">최근 (${hist.length}전)</text>
              </svg>
            </div>`
      }
    </div>
  `;
}

/**
 * Clean Modern UI 3-Column MCR Stats Panel HTML (shared by My Profile & Stats Modal).
 */
export function renderOnlineStatsPanelHtml(
  stats: OnlinePlayerStatsResponse,
  state: OnlineStatsPanelState,
  opts?: { compact?: boolean; hideProfileHeader?: boolean },
): string {
  const bucket = resolveStatsBucket(stats, state.mode, state.length);
  const d = computeDerivedMcrStats(bucket);
  const tier = getTierByCode(stats.profile.tierCode as TierCode);
  const byLen = stats.buckets[state.mode];
  const embedded = Boolean(opts?.hideProfileHeader);

  const modeTabsHtml = (['ranked', 'friend', 'tournament'] as OnlineMatchMode[])
    .map((m) => {
      const cnt = modeTotalGames(stats, m);
      return `<button type="button" class="mui-mode-tab ${state.mode === m ? 'is-active' : ''}" data-oms-mode="${m}" title="${MODE_LABELS[m]} ${cnt}전">
        <span>${MODE_LABELS[m]}</span>${cnt > 0 ? `<small>${cnt}</small>` : ''}
      </button>`;
    })
    .join('');

  const lengthTabsHtml = (['all', 'full', 'half', 'east'] as StatsLengthFilter[])
    .map((l) => {
      const cnt = l === 'all' ? modeTotalGames(stats, state.mode) : (byLen[l]?.games ?? 0);
      return `<button type="button" class="mui-len-chip ${state.length === l ? 'is-active' : ''}" data-oms-len="${l}" title="${LENGTH_LABELS[l]} ${cnt}전">
        <span>${LENGTH_LABELS[l]}</span>
      </button>`;
    })
    .join('');

  const subToggleHtml = embedded
    ? state.subTab !== 'yaku'
      ? `<div class="mui-sub-toggle">
          <button type="button" class="mui-sub-chip ${state.subTab === 'basic' ? 'is-active' : ''}" data-oms-sub="basic"><span>기본</span></button>
          <button type="button" class="mui-sub-chip ${state.subTab === 'extra' ? 'is-active' : ''}" data-oms-sub="extra"><span>상세</span></button>
        </div>`
      : ''
    : `<div class="mui-sub-toggle">
        <button type="button" class="mui-sub-chip ${state.subTab === 'basic' ? 'is-active' : ''}" data-oms-sub="basic"><span>기본</span></button>
        <button type="button" class="mui-sub-chip ${state.subTab === 'extra' ? 'is-active' : ''}" data-oms-sub="extra"><span>상세</span></button>
        <button type="button" class="mui-sub-chip ${state.subTab === 'yaku' ? 'is-active' : ''}" data-oms-sub="yaku"><span>역 달성</span></button>
      </div>`;

  let bodyHtml = '';
  if (state.subTab === 'basic') {
    const hasSamples = bucket.games > 0 || bucket.rounds > 0;
    const ratingChartHtml =
      state.mode === 'ranked'
        ? renderRatingLineChartHtml(stats, { lengthFilter: state.length })
        : '';
    const avgScoreTxt = d.avgMatchScore !== null ? fmtNum(d.avgMatchScore, 1, true) : '-';
    const maxHuTxt =
      bucket.maxHuFan > 0
        ? `${bucket.maxHuFan}점`
        : d.avgHuFan !== null
          ? `${d.avgHuFan.toFixed(1)}점`
          : '-';

    bodyHtml = `
      ${
        !hasSamples
          ? `<div class="mui-stat-empty">아직 <b>${MODE_LABELS[state.mode]} · ${LENGTH_LABELS[state.length]}</b> 완료 대국 기록이 없어요. 대국을 마치면 자동으로 집계돼요.</div>`
          : `<div class="mui-stat-grid">
              <div class="mui-stat-row is-blue"><span>1위율</span><b class="is-blue">${fmtPct(d.rank1Rate)}</b></div>
              <div class="mui-stat-row"><span>대국수</span><b>${bucket.games}</b></div>
              <div class="mui-stat-row is-teal"><span>화료율</span><b class="is-teal">${fmtPct(d.huRate)}</b></div>
              <div class="mui-stat-row"><span>2위율</span><b>${fmtPct(d.rank2Rate)}</b></div>
              <div class="mui-stat-row is-blue"><span>평균 순위</span><b class="is-blue">${fmtNum(d.avgRank, 2)}</b></div>
              <div class="mui-stat-row is-coral"><span>방총률</span><b class="is-coral">${fmtPct(d.dealInRate)}</b></div>
              <div class="mui-stat-row"><span>3위율</span><b>${fmtPct(d.rank3Rate)}</b></div>
              <div class="mui-stat-row is-teal"><span>평균 점수</span><b class="${(d.avgMatchScore ?? 0) >= 0 ? 'is-teal' : 'is-coral'}">${avgScoreTxt}</b></div>
              <div class="mui-stat-row"><span>쯔모율</span><b>${fmtPct(d.tsumoRate)}</b></div>
              <div class="mui-stat-row"><span>4위율</span><b class="is-muted">${fmtPct(d.rank4Rate)}</b></div>
              <div class="mui-stat-row"><span>최고 화료</span><b>${maxHuTxt}</b></div>
              <div class="mui-stat-row"><span>후로율</span><b>${fmtPct(d.callRate)}</b></div>
            </div>`
      }
      ${ratingChartHtml}
    `;
  } else if (state.subTab === 'extra') {
    const hasSamples = bucket.games > 0 || bucket.rounds > 0;
    bodyHtml = `
      ${
        !hasSamples
          ? `<div class="mui-stat-empty">집계된 상세 대국 데이터가 아직 없어요.</div>`
          : `<div class="mui-stat-grid">
              <div class="mui-stat-row is-blue" title="국표 공식 표준점수 4·2·1·0 평균 (기준 1.75 MP)"><span>평균 MP</span><b class="is-blue">${d.avgMp !== null ? `${d.avgMp.toFixed(2)}` : '-'}</b></div>
              <div class="mui-stat-row"><span>총합 국수</span><b>${bucket.rounds}</b></div>
              <div class="mui-stat-row is-teal"><span>문전 화료율</span><b class="is-teal">${fmtPct(d.menzenHuRate)}</b></div>
              <div class="mui-stat-row is-teal"><span>평균 화료</span><b class="is-teal">${d.avgHuFan !== null ? `${d.avgHuFan.toFixed(1)}점` : '-'}</b></div>
              <div class="mui-stat-row is-coral"><span>평균 방총</span><b class="is-coral">${d.avgDealInFan !== null ? `${d.avgDealInFan.toFixed(1)}점` : '-'}</b></div>
              <div class="mui-stat-row"><span>평균 화료순</span><b>${fmtNum(d.avgHuTurn, 2)}</b></div>
              <div class="mui-stat-row is-teal" title="국당 평균 화료 획득 점수"><span>화료 효율</span><b class="is-teal">${fmtNum(d.huEfficiency, 2)}</b></div>
              <div class="mui-stat-row is-coral" title="국당 평균 방총 손실 점수"><span>방총 손실</span><b class="is-coral">${fmtNum(d.dealInCost, 2)}</b></div>
              <div class="mui-stat-row is-blue" title="화료 효율 − 방총 손실"><span>알짜 효율</span><b class="${(d.netHuEfficiency ?? 0) >= 0 ? 'is-blue' : 'is-coral'}">${fmtNum(d.netHuEfficiency, 2, true)}</b></div>
              <div class="mui-stat-row"><span>후로 후 화료</span><b>${fmtPct(d.huAfterCallRate)}</b></div>
              <div class="mui-stat-row is-coral"><span>후로 후 방총</span><b class="is-coral">${fmtPct(d.dealInAfterCallRate)}</b></div>
              <div class="mui-stat-row"><span>유국률</span><b class="is-muted">${fmtPct(d.drawRate)}</b></div>
              <div class="mui-stat-row"><span>평균 화패</span><b>${d.avgFlowerPerRound !== null ? `${d.avgFlowerPerRound.toFixed(2)}장` : '-'}</b></div>
              <div class="mui-stat-row"><span>최대 연승</span><b>${bucket.maxHuStreak}연승</b></div>
              <div class="mui-stat-row is-blue"><span>16/24/32+</span><b class="is-blue">${bucket.highFan16}/${bucket.highFan24}/${bucket.highFan32 + bucket.highFan64 + bucket.highFan88}</b></div>
            </div>`
      }
    `;
  } else {
    // Mahjong Soul `役達成回数` style leader-line list across all 81 MCR yakus!
    const allItems = YAKU_CATALOG.map((info) => ({
      info,
      count: bucket.yakuCounts[String(info.id)] ?? 0,
    }));
    const achievedTypes = allItems.filter((x) => x.count > 0 && x.info.id !== Yaku.FlowerTiles).length;
    const filtered = state.hideZeroYaku ? allItems.filter((x) => x.count > 0) : allItems;
    filtered.sort((a, b) => {
      if (state.yakuSort === 'count') {
        if (b.count !== a.count) return b.count - a.count;
        if (a.info.points !== b.info.points) return a.info.points - b.info.points;
        return a.info.id - b.info.id;
      }
      // Smallest yakus (1~8 pts) at the top; scroll down for bigger yakus (12~88 pts)
      if (a.info.points !== b.info.points) return a.info.points - b.info.points;
      if (b.count !== a.count) return b.count - a.count;
      return a.info.id - b.info.id;
    });

    bodyHtml = `
      <div class="oms-banner-head is-yaku">
        <div>
          <span class="oms-banner-title">역 달성 횟수</span>
          <span class="oms-banner-sub">달성 종류 <b>${achievedTypes}</b> / 81역</span>
        </div>
        <div class="oms-yaku-tools">
          <button type="button" class="oms-mini-btn ${state.yakuSort === 'points' ? 'is-active' : ''}" data-oms-ysort="points"><span>점수 순</span></button>
          <button type="button" class="oms-mini-btn ${state.yakuSort === 'count' ? 'is-active' : ''}" data-oms-ysort="count"><span>달성 순</span></button>
          <button type="button" class="oms-mini-btn ${state.hideZeroYaku ? 'is-active' : ''}" data-oms-yhide="1"><span>달성 역만</span></button>
        </div>
      </div>
      <div class="oms-yaku-list">
        ${
          filtered.length === 0
            ? `<div class="oms-empty">아직 달성한 역 기록이 없어요.</div>`
            : filtered
                .map(({ info, count }) => {
                  const ptLabel = info.id === Yaku.FlowerTiles ? '+1' : `${info.points}점`;
                  const tierCls =
                    info.points >= 64
                      ? 't-88'
                      : info.points >= 24
                        ? 't-24'
                        : info.points >= 12
                          ? 't-12'
                          : 't-low';
                  return `<div class="oms-yaku-row ${count > 0 ? 'is-hit' : 'is-zero'}">
                    <span class="oms-yr-left">
                      <span class="oms-yr-pts ${tierCls}">${ptLabel}</span>
                      <span class="oms-yr-name">${esc(info.nameKo)}</span>
                      <small class="oms-yr-zh">${esc(info.nameZh)}</small>
                    </span>
                    <span class="oms-yr-line" aria-hidden="true"></span>
                    <b class="oms-yr-cnt">${count}</b>
                  </div>`;
                })
                .join('')
        }
      </div>
    `;
  }

  const profileHeaderHtml = opts?.hideProfileHeader
    ? ''
    : `<div class="mui-pm-rank-strip is-modal-rank">
        <div class="mui-pm-rank-left">
          ${
            stats.profile.avatarIconId !== undefined || stats.profile.avatarVoiceId
              ? `<div class="oms-prof-avatar"><img src="${esc(resolveProfileIconUrl(stats.profile.avatarIconId, stats.profile.avatarVoiceId))}" alt="" draggable="false" /></div>`
              : ''
          }
          ${renderTierEmblemSvg(stats.profile.tierCode as TierCode, 44)}
          <div>
            <div class="mui-pm-rank-line">
              <span class="mui-pm-rank-title">${esc(stats.profile.nickname)}</span>
              <small class="oms-prof-tag">#${esc(stats.profile.nicknameTag)}</small>
              <span class="mui-pm-rank-r">${stats.profile.rating} R</span>
            </div>
            <div class="mui-pm-rank-sub">${esc(tier.labelKo)} · 최고 ${stats.profile.peakRating} R · ${esc(stats.profile.seasonLabel)}</div>
          </div>
        </div>
        <button type="button" class="ol-mui-info-btn" data-open-tier-ladder="1" data-tier-code="${esc(tier.code)}" title="등급 기준표 보기">!</button>
      </div>`;

  return `
    <div class="oms-panel is-modern-ui ${opts?.compact ? 'is-compact' : ''}">
      ${profileHeaderHtml}
      <div class="mui-pm-mode-row">
        <div class="mui-mode-tabs">${modeTabsHtml}</div>
        <div class="mui-pm-filters-right">
          <div class="mui-len-pills">${lengthTabsHtml}</div>
          ${subToggleHtml}
        </div>
      </div>
      <div class="oms-body">${bodyHtml}</div>
    </div>
  `;
}

export function bindOnlineStatsPanelEvents(
  root: HTMLElement,
  state: OnlineStatsPanelState,
  onChange: () => void,
): void {
  root.querySelectorAll<HTMLButtonElement>('[data-oms-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mode = btn.dataset.omsMode as OnlineMatchMode;
      onChange();
    });
  });
  root.querySelectorAll<HTMLButtonElement>('[data-oms-len]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.length = btn.dataset.omsLen as StatsLengthFilter;
      onChange();
    });
  });
  root.querySelectorAll<HTMLButtonElement>('[data-oms-sub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.subTab = btn.dataset.omsSub as StatsSubTab;
      onChange();
    });
  });
  root.querySelectorAll<HTMLButtonElement>('[data-oms-ysort]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.yakuSort = btn.dataset.omsYsort as StatsYakuSort;
      onChange();
    });
  });
  root.querySelector<HTMLButtonElement>('[data-oms-yhide]')?.addEventListener('click', () => {
    state.hideZeroYaku = !state.hideZeroYaku;
    onChange();
  });
}

/**
 * Compact live stats card embedded inside the in-game seat inspect popover (`#mcr-seat-popover`).
 */
export function renderSeatMiniStatsHtml(
  stats: OnlinePlayerStatsResponse | null,
  loading: boolean,
  mode: OnlineMatchMode,
  length: StatsLengthFilter,
): string {
  if (loading && !stats) {
    return `<div class="spop-stats-loading">스탯 불러오는 중…</div>`;
  }
  if (!stats) {
    return `<div class="spop-stats-loading">스탯 기록을 불러오지 못했어요.</div>`;
  }
  const bucket = resolveStatsBucket(stats, mode, length);
  const d = computeDerivedMcrStats(bucket);
  const byLen = stats.buckets[mode];

  return `
    <div class="spop-stats-box">
      <div class="spop-st-filters">
        <div class="spop-st-pills">
          ${(['ranked', 'friend', 'tournament'] as OnlineMatchMode[])
            .map(
              (m) =>
                `<button type="button" class="spop-st-pill ${mode === m ? 'is-active' : ''}" data-spop-st-mode="${m}">${MODE_LABELS[m]}</button>`,
            )
            .join('')}
        </div>
        <div class="spop-st-pills">
          ${(['all', 'full', 'half', 'east'] as StatsLengthFilter[])
            .map((l) => {
              const g = l === 'all' ? modeTotalGames(stats, mode) : (byLen[l]?.games ?? 0);
              return `<button type="button" class="spop-st-pill ${length === l ? 'is-active' : ''}" data-spop-st-len="${l}" title="${g}전">${l === 'all' ? '전체' : l === 'full' ? '일장' : l === 'half' ? '반장' : '동풍'}</button>`;
            })
            .join('')}
        </div>
      </div>
      ${
        bucket.games === 0 && bucket.rounds === 0
          ? `<div class="spop-stats-empty">${MODE_LABELS[mode]} · ${LENGTH_LABELS[length]} 대국 기록 없음</div>`
          : `<div class="spop-st-grid">
              <div><span>대국 / 순위</span><b>${bucket.games}전 · ${fmtNum(d.avgRank, 2)}위</b></div>
              <div><span>화료율</span><b class="is-gold">${fmtPct(d.huRate, 1)}</b></div>
              <div><span>방총률</span><b class="is-danger">${fmtPct(d.dealInRate, 1)}</b></div>
              <div><span>쯔모율</span><b>${fmtPct(d.tsumoRate, 1)}</b></div>
              <div><span>후로율</span><b>${fmtPct(d.callRate, 1)}</b></div>
              <div><span>평균 화료</span><b class="is-gold">${d.avgHuFan !== null ? `${d.avgHuFan.toFixed(1)}점` : '-'}</b></div>
            </div>`
      }
      ${mode === 'ranked' ? renderRatingLineChartHtml(stats, { compact: true, lengthFilter: length }) : ''}
      <button type="button" class="mp-btn mp-btn-xs spop-open-full-stats" id="spop-open-full-stats">상세 스탯 · 레이팅 그래프 · 역 달성</button>
    </div>
  `;
}

/**
 * Full-screen overlay modal for inspecting any player's detailed MCR stats & 81-yaku counts
 * (usable both during live matches AND from the Online Lobby / Leaderboard!).
 */
export function openOnlineStatsModal(opts: {
  userId: string;
  fallbackName?: string;
  initialMode?: OnlineMatchMode;
  initialLength?: MatchLength | 'all';
  initialStats?: OnlinePlayerStatsResponse | null;
}): void {
  installTierEmblemClickDelegate();
  document.getElementById('mp-online-stats-modal')?.remove();

  const overlay = document.createElement('div');
  overlay.id = 'mp-online-stats-modal';
  overlay.className = 'mp-modal-overlay oms-modal-overlay';

  const state = createDefaultStatsPanelState(opts.initialMode ?? 'ranked', normalizeStatsLength(opts.initialLength));
  let stats: OnlinePlayerStatsResponse | null = opts.initialStats ?? null;
  let loading = !stats;
  let errorMsg = '';

  const close = () => {
    window.removeEventListener('keydown', onKey);
    overlay.remove();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };
  window.addEventListener('keydown', onKey);

  const renderModal = () => {
    overlay.innerHTML = `
      <div class="mp-modal mui-modal oms-modal is-modern-ui" role="dialog" aria-modal="true" aria-label="대전 상세 스탯">
        <div class="mui-modal-head oms-modal-head">
          <h2>대전 상세 스탯${stats ? ` · ${esc(stats.profile.nickname)}` : opts.fallbackName ? ` · ${esc(opts.fallbackName)}` : ''}</h2>
          <button type="button" class="mui-close-btn" id="oms-modal-close" aria-label="닫기"><span>✕</span></button>
        </div>
        <div class="mp-modal-body oms-modal-body">
          ${
            loading
              ? `<div class="oms-loading">대전 상세 스탯을 불러오고 있어요…</div>`
              : errorMsg || !stats
                ? `<div class="oms-empty">${esc(errorMsg || '스탯 정보를 찾을 수 없어요.')}</div>`
                : renderOnlineStatsPanelHtml(stats, state)
          }
        </div>
      </div>
    `;
    overlay.querySelector('#oms-modal-close')?.addEventListener('click', close);
    if (stats) {
      const body = overlay.querySelector<HTMLElement>('.oms-modal-body');
      if (body) bindOnlineStatsPanelEvents(body, state, renderModal);
    }
  };

  overlay.addEventListener('click', (ev) => {
    if (ev.target === overlay) close();
  });

  document.body.appendChild(overlay);
  renderModal();

  void onlineClient.getPlayerStats(opts.userId, !stats).then((res) => {
    loading = false;
    if (res) stats = res;
    else if (!stats) errorMsg = '플레이어 스탯을 불러오지 못했어요.';
    if (overlay.isConnected) renderModal();
  });
}
