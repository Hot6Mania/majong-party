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
            <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" class="oms-rc-tier-line" stroke="${t.accentColor}" />
            <text x="${W - padR - 4}" y="${(y - 4).toFixed(1)}" text-anchor="end" class="oms-rc-tier-lbl" fill="${t.accentColor}">${esc(t.labelKo)} ${t.minRating}R</text>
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

  const dotsHtml = coords
    .map((c, idx) => {
      const isLast = idx === coords.length - 1;
      const r = isCompact ? (isLast ? 3.1 : 2) : isLast ? 4.4 : coords.length > 22 ? 2.6 : 3.3;
      const fill = nodeColor(c.placement);
      return `
        ${isLast ? `<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="${(r + 4.5).toFixed(1)}" class="oms-rc-halo" />` : ''}
        <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="${r}" fill="${fill}" class="oms-rc-dot ${isLast ? 'is-last' : ''}">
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
                    <stop offset="0%" stop-color="#e6c88a" stop-opacity="0.32" />
                    <stop offset="100%" stop-color="#e6c88a" stop-opacity="0.01" />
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
    <div class="oms-chart-card">
      <span class="osp-corner tl" aria-hidden="true"></span>
      <span class="osp-corner tr" aria-hidden="true"></span>
      <span class="osp-corner bl" aria-hidden="true"></span>
      <span class="osp-corner br" aria-hidden="true"></span>
      <div class="oms-rc-head">
        <div class="oms-rc-title-grp">
          <span class="oms-rc-title">레이팅 추이</span>
          <span class="oms-rc-sub">${hist.length > 0 ? `최근 단위전 ${hist.length}국` : '단위전 기록 대기'}</span>
        </div>
        <div class="oms-rc-kpis">
          <span class="oms-rc-cur">${stats.profile.rating} <small>R</small></span>
          <span class="oms-rc-delta ${netCls}">${netTxt}</span>
          <span class="oms-rc-peak">최고 <b>${stats.profile.peakRating}R</b></span>
        </div>
      </div>
      ${
        hist.length === 0
          ? `<div class="oms-rc-empty">첫 단위전을 마치면 최근 대국 레이팅 변화가 꺾은선 그래프로 기록돼요.</div>`
          : `<div class="oms-rc-plot">
              <svg class="oms-rc-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="단위전 레이팅 추이 꺾은선 그래프">
                <defs>
                  <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stop-color="#e6c88a" stop-opacity="0.28" />
                    <stop offset="100%" stop-color="#e6c88a" stop-opacity="0.01" />
                  </linearGradient>
                </defs>
                ${gridHtml}
                ${tierGuidesHtml}
                ${areaPath ? `<path d="${areaPath}" fill="url(#${gradId})" />` : ''}
                ${coords.length >= 2 ? `<polyline points="${polyPoints}" class="oms-rc-line" />` : ''}
                ${dotsHtml}
                <text x="${padL}" y="${H - 5}" text-anchor="start" class="oms-rc-axis">이전</text>
                <text x="${W - padR}" y="${H - 5}" text-anchor="end" class="oms-rc-axis">최근 (${hist.length}전)</text>
              </svg>
              <div class="oms-rc-legend">
                <span><i style="background:#f5c768"></i>1위</span>
                <span><i style="background:#6ee7b7"></i>2위</span>
                <span><i style="background:#cbd5e1"></i>3위</span>
                <span><i style="background:#f87171"></i>4위</span>
              </div>
            </div>`
      }
    </div>
  `;
}

/**
 * Full 3-column MCR Stats Panel HTML (Mahjong Soul + Amae-Koromo hybrid).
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

  const modeTabsHtml = (['ranked', 'friend', 'tournament'] as OnlineMatchMode[])
    .map((m) => {
      const cnt = modeTotalGames(stats, m);
      return `<button type="button" class="oms-mode-btn ${state.mode === m ? 'is-active' : ''}" data-oms-mode="${m}">
        <span>${MODE_LABELS[m]}</span>
        <small>${cnt}</small>
      </button>`;
    })
    .join('');

  const lengthTabsHtml = (['all', 'full', 'half', 'east'] as StatsLengthFilter[])
    .map((l) => {
      const cnt = l === 'all' ? modeTotalGames(stats, state.mode) : (byLen[l]?.games ?? 0);
      return `<button type="button" class="oms-len-btn ${state.length === l ? 'is-active' : ''}" data-oms-len="${l}">
        <b>${LENGTH_LABELS[l]}</b>
        <span>${cnt}전</span>
      </button>`;
    })
    .join('');

  const subTabsHtml = (
    [
      ['basic', '기본'],
      ['extra', '상세'],
      ['yaku', '역 달성 횟수'],
    ] as Array<[StatsSubTab, string]>
  )
    .map(
      ([id, lbl]) =>
        `<button type="button" class="oms-sub-btn ${state.subTab === id ? 'is-active' : ''}" data-oms-sub="${id}">${lbl}</button>`,
    )
    .join('');

  let bodyHtml = '';
  if (state.subTab === 'basic') {
    const hasSamples = bucket.games > 0 || bucket.rounds > 0;
    const ratingChartHtml =
      state.mode === 'ranked'
        ? renderRatingLineChartHtml(stats, { lengthFilter: state.length })
        : '';
    bodyHtml = `
      <div class="oms-strip-bar">
        <div class="oms-strip-item">
          <span>현재 단위</span>
          <b style="color:${tier.accentColor}" data-open-tier-ladder="1" data-tier-code="${esc(tier.code)}" title="클릭해 등급 기준표 보기">${esc(tier.labelKo)} · ${stats.profile.rating}R</b>
        </div>
        <div class="oms-strip-item">
          <span>최고 레이팅</span>
          <b>${stats.profile.peakRating}R</b>
        </div>
        <div class="oms-strip-item" title="국표 공식 표준점수 4·2·1·0 평균 (기준 1.75 MP)">
          <span>평균 표준점수</span>
          <b>${d.avgMp !== null ? `${d.avgMp.toFixed(2)} MP` : '-'}</b>
        </div>
        <div class="oms-strip-item" title="국당 평균 화패 수">
          <span>평균 화패</span>
          <b>${d.avgFlowerPerRound !== null ? `${d.avgFlowerPerRound.toFixed(2)}장` : '-'}</b>
        </div>
      </div>

      ${ratingChartHtml}

      <div class="oms-banner-head">
        <span class="oms-banner-title">${MODE_LABELS[state.mode]} · ${LENGTH_LABELS[state.length]}</span>
        <span class="oms-banner-sub">${LENGTH_SUB[state.length]} · 국표(MCR) 공식 기준 (유국 점수이동 없음)</span>
      </div>

      ${
        !hasSamples
          ? `<div class="oms-empty">아직 <b>${MODE_LABELS[state.mode]} · ${LENGTH_LABELS[state.length]}</b> 완료 대국 기록이 없어요. 대국을 마치면 자동으로 집계돼요.</div>`
          : `<div class="oms-grid-3">
              <div class="oms-col">
                <div class="oms-row"><span class="oms-k">1위율</span><b class="oms-v is-gold">${fmtPct(d.rank1Rate)}</b></div>
                <div class="oms-row"><span class="oms-k">2위율</span><b class="oms-v">${fmtPct(d.rank2Rate)}</b></div>
                <div class="oms-row"><span class="oms-k">3위율</span><b class="oms-v">${fmtPct(d.rank3Rate)}</b></div>
                <div class="oms-row"><span class="oms-k">4위율</span><b class="oms-v is-muted">${fmtPct(d.rank4Rate)}</b></div>
                <div class="oms-row"><span class="oms-k">평균 순위</span><b class="oms-v is-accent">${fmtNum(d.avgRank, 2)}</b></div>
              </div>
              <div class="oms-col">
                <div class="oms-row"><span class="oms-k">대국 수</span><b class="oms-v">${bucket.games}</b></div>
                <div class="oms-row"><span class="oms-k">총합 국 수</span><b class="oms-v">${bucket.rounds}</b></div>
                <div class="oms-row" title="순수 역 합계 평균 (화패 포함 평균은 괄호)"><span class="oms-k">평균 화료</span><b class="oms-v is-gold">${d.avgHuFan !== null ? `${d.avgHuFan.toFixed(1)}점` : '-'}${d.avgHuTotalPts !== null && Math.abs(d.avgHuTotalPts - (d.avgHuFan ?? 0)) >= 0.05 ? `<small> (${d.avgHuTotalPts.toFixed(1)})</small>` : ''}</b></div>
                <div class="oms-row"><span class="oms-k">평균 방총</span><b class="oms-v is-danger">${d.avgDealInFan !== null ? `${d.avgDealInFan.toFixed(1)}점` : '-'}</b></div>
                <div class="oms-row"><span class="oms-k">평균 화료순</span><b class="oms-v">${fmtNum(d.avgHuTurn, 2)}</b></div>
              </div>
              <div class="oms-col">
                <div class="oms-row"><span class="oms-k">화료율</span><b class="oms-v is-gold">${fmtPct(d.huRate)}</b></div>
                <div class="oms-row"><span class="oms-k">쯔모율</span><b class="oms-v">${fmtPct(d.tsumoRate)}</b></div>
                <div class="oms-row"><span class="oms-k">방총률</span><b class="oms-v is-danger">${fmtPct(d.dealInRate)}</b></div>
                <div class="oms-row"><span class="oms-k">후로율</span><b class="oms-v">${fmtPct(d.callRate)}</b></div>
                <div class="oms-row" title="국표 마작은 유국 시 점수 이동 없이 종료"><span class="oms-k">유국률</span><b class="oms-v is-muted">${fmtPct(d.drawRate)}</b></div>
              </div>
            </div>`
      }
    `;
  } else if (state.subTab === 'extra') {
    const hasSamples = bucket.games > 0 || bucket.rounds > 0;
    bodyHtml = `
      <div class="oms-banner-head">
        <span class="oms-banner-title">${MODE_LABELS[state.mode]} · ${LENGTH_LABELS[state.length]} 상세 분석</span>
        <span class="oms-banner-sub">문전·후로 효율 및 고타점 달성 기록</span>
      </div>
      ${
        !hasSamples
          ? `<div class="oms-empty">집계된 상세 대국 데이터가 아직 없어요.</div>`
          : `<div class="oms-grid-3">
              <div class="oms-col">
                <div class="oms-row" title="오픈 후로 없이 화료한 비율 (안깡 허용)"><span class="oms-k">문전 화료율</span><b class="oms-v is-gold">${fmtPct(d.menzenHuRate)}</b></div>
                <div class="oms-row"><span class="oms-k">후로 후 화료율</span><b class="oms-v">${fmtPct(d.huAfterCallRate)}</b></div>
                <div class="oms-row"><span class="oms-k">후로 후 방총률</span><b class="oms-v is-danger">${fmtPct(d.dealInAfterCallRate)}</b></div>
                <div class="oms-row"><span class="oms-k">후로 후 유국률</span><b class="oms-v is-muted">${fmtPct(d.drawAfterCallRate)}</b></div>
                <div class="oms-row" title="방총 시 내가 후로 상태였던 비율"><span class="oms-k">방총 시 후로율</span><b class="oms-v">${fmtPct(d.callRateWhenDealIn)}</b></div>
              </div>
              <div class="oms-col">
                <div class="oms-row" title="국당 평균 화료 획득 점수 (화료율 × 평균 화료 이득)"><span class="oms-k">화료 효율</span><b class="oms-v is-gold">${fmtNum(d.huEfficiency, 2)}</b></div>
                <div class="oms-row" title="국당 평균 방총 손실 점수 (방총률 × 평균 방총 손실)"><span class="oms-k">방총 손실</span><b class="oms-v is-danger">${fmtNum(d.dealInCost, 2)}</b></div>
                <div class="oms-row" title="화료 효율 − 방총 손실"><span class="oms-k">알짜 화료 효율</span><b class="oms-v ${(d.netHuEfficiency ?? 0) >= 0 ? 'is-accent' : 'is-danger'}">${fmtNum(d.netHuEfficiency, 2, true)}</b></div>
                <div class="oms-row" title="모든 국의 평균 점수 증감"><span class="oms-k">평균 국수지</span><b class="oms-v ${(d.avgRoundDelta ?? 0) >= 0 ? 'is-accent' : 'is-danger'}">${fmtNum(d.avgRoundDelta, 2, true)}</b></div>
                <div class="oms-row"><span class="oms-k">평균 대국점수</span><b class="oms-v">${fmtNum(d.avgMatchScore, 1, true)}</b></div>
              </div>
              <div class="oms-col">
                <div class="oms-row"><span class="oms-k">최고 화료 점수</span><b class="oms-v is-gold">${bucket.maxHuFan > 0 ? `${bucket.maxHuFan}점${bucket.maxHuTotalPts > bucket.maxHuFan ? ` (${bucket.maxHuTotalPts})` : ''}` : '-'}</b></div>
                <div class="oms-row"><span class="oms-k">최고 대국 점수</span><b class="oms-v">${bucket.games > 0 ? fmtInt(bucket.maxMatchScore, '점', true) : '-'}</b></div>
                <div class="oms-row"><span class="oms-k">최대 연속 화료</span><b class="oms-v">${bucket.maxHuStreak}연승</b></div>
                <div class="oms-row"><span class="oms-k">16점+ / 24점+</span><b class="oms-v">${bucket.highFan16} / ${bucket.highFan24}</b></div>
                <div class="oms-row"><span class="oms-k">32점+ / 64점+ / 88점</span><b class="oms-v is-gold">${bucket.highFan32} / ${bucket.highFan64} / ${bucket.highFan88}</b></div>
              </div>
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
          <button type="button" class="oms-mini-btn ${state.yakuSort === 'points' ? 'is-active' : ''}" data-oms-ysort="points">번수 순</button>
          <button type="button" class="oms-mini-btn ${state.yakuSort === 'count' ? 'is-active' : ''}" data-oms-ysort="count">달성 순</button>
          <button type="button" class="oms-mini-btn ${state.hideZeroYaku ? 'is-active' : ''}" data-oms-yhide="1">달성 역만</button>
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
    : `<div class="oms-prof-head">
        <span class="osp-corner tl" aria-hidden="true"></span>
        <span class="osp-corner tr" aria-hidden="true"></span>
        <span class="osp-corner bl" aria-hidden="true"></span>
        <span class="osp-corner br" aria-hidden="true"></span>
        ${
          stats.profile.avatarIconId !== undefined || stats.profile.avatarVoiceId
            ? `<div class="oms-prof-avatar"><img src="${esc(resolveProfileIconUrl(stats.profile.avatarIconId, stats.profile.avatarVoiceId))}" alt="" draggable="false" /></div>`
            : ''
        }
        <div class="oms-prof-emblem">${renderTierEmblemSvg(stats.profile.tierCode as TierCode, 46)}</div>
        <div class="oms-prof-info">
          <div class="oms-prof-name">
            <strong>${esc(stats.profile.nickname)}</strong><span>#${esc(stats.profile.nicknameTag)}</span>
            <span class="oms-tier-seal" data-open-tier-ladder="1" data-tier-code="${esc(tier.code)}" style="--tier-col:${tier.accentColor}" title="클릭해 등급 기준표 보기">${esc(tier.labelKo)}</span>
          </div>
          <div class="oms-prof-sub">
            <b>${stats.profile.rating} R</b> · 최고 ${stats.profile.peakRating} R · ${esc(stats.profile.seasonLabel)}
          </div>
        </div>
      </div>`;

  return `
    <div class="oms-panel ${opts?.compact ? 'is-compact' : ''}">
      ${profileHeaderHtml}
      <div class="oms-top-controls">
        <div class="oms-mode-tabs">${modeTabsHtml}</div>
        <div class="oms-sub-tabs">${subTabsHtml}</div>
      </div>
      <div class="oms-len-bar">${lengthTabsHtml}</div>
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
      <div class="mp-modal oms-modal" role="dialog" aria-modal="true" aria-label="대전 상세 스탯">
        <div class="mp-modal-head oms-modal-head">
          <h3>대전 상세 스탯${stats ? ` · ${esc(stats.profile.nickname)}` : opts.fallbackName ? ` · ${esc(opts.fallbackName)}` : ''}</h3>
          <button type="button" class="mp-icon-btn" id="oms-modal-close" aria-label="닫기">×</button>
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
