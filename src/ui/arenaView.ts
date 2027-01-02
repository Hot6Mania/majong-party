/**
 * Full-Page Modern UI AI Benchmark & Model Evaluation Lab (`/arena`).
 *
 * Strictly follows `UI_PHILOSOPHY.local.md` (Modern UI sky-white / deep-navy palette,
 * chamfered & skewed shape hierarchy, crisp inline SVG icons, tabular numerals).
 * Dynamically driven by `/benchmark/ai-arena-latest.json` so re-running
 * `tools/ai-arena/publish-latest.sh` updates the entire page automatically.
 */

import { MCR_MODEL_MAP } from '../storage/mcrModelCatalog.ts';

interface CiStat {
  mean: number;
  se: number;
  ciLow: number;
  ciHigh: number;
  pValue?: number;
  n: number;
}

export interface ArenaStandingRow {
  modelId: string;
  name: string;
  shortName: string;
  abbr: string;
  tier: string;
  color: string;
  ffaBoards: number;
  ffaRounds: number;
  elo: number;
  eloCiLow: number;
  eloCiHigh: number;
  netPtsPerRound: CiStat;
  expected16RoundPts: number;
  avgRank: number;
  firstRate: number;
  fourthRate: number;
  fullMatchCount: number;
  fullMatchAvgMp: CiStat;
  fullMatchRawPts: CiStat;
  fullMatchAvgRank: number;
  fullMatchRankRates: [number, number, number, number];
}

export interface ArenaStyleRow {
  modelId: string;
  totalRounds: number;
  winRate: number;
  tsumoShareOfWins: number;
  dealInRate: number;
  drawRate: number;
  avgPureFanOnWin: number;
  avgTotalFanOnWin: number;
  highFan16Rate: number;
  highFan24Rate: number;
  openMeldRoundRate: number;
  avgMeldsPerRound: number;
  avgWinTurn: number;
  avgInferMs: number;
  totalDecisions: number;
}

export interface ArenaH2HCell {
  focalId: string;
  opponentId: string;
  boards: number;
  rounds: number;
  netPtsPerRound: CiStat;
  boardWinRate: number;
  avgRank: number;
  fullMatchCount: number;
  fullMatchAvgMp: CiStat;
}

export interface ArenaRonCell {
  winnerId: string;
  loserId: string;
  ronCount: number;
  totalPoints: number;
  sharedRounds: number;
  ronPer100Rounds: number;
}

export interface ArenaSummaryJson {
  runId: string;
  generatedAt: string;
  preset: string;
  h2hMode: string;
  totalBoards: number;
  totalRounds: number;
  ffaBoards: number;
  ffaRounds: number;
  ffaFullMatches: number;
  h2hBoards: number;
  h2hRounds: number;
  h2hFullMatches: number;
  standings: ArenaStandingRow[];
  h2hMatrix: Record<string, ArenaH2HCell>;
  directRonMatrix?: Record<string, ArenaRonCell>;
  styleProfiles: Record<string, ArenaStyleRow>;
  insights: string[];
}

export interface ArenaViewCallbacks {
  onGoPlay: () => void;
  onGoModels: () => void;
}

export interface ArenaViewOptions {
  initialDataset?: 'finals' | 'league';
  embedded?: boolean;
  initialSection?: 'standings' | 'style' | 'h2h' | 'duel';
}

type SortKey = 'mp' | 'pts' | 'elo' | 'h2h';
type ScatterMode = 'offense_defense' | 'fan_meld' | 'speed_mp';
type MatrixMode = 'dir_1v3' | 'pure_edge' | 'direct_ron';

const SVG_TROPHY = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/></svg>`;
const SVG_SWORDS = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="14.5 17.5 3 6 3 3 6 3 17.5 14.5"/><line x1="13" y1="19" x2="19" y2="13"/><line x1="16" y1="16" x2="20" y2="20"/><line x1="19" y1="21" x2="21" y2="19"/><polyline points="14.5 6.5 18 3 21 3 21 6 17.5 9.5"/><line x1="5" y1="14" x2="9" y2="18"/><line x1="7" y1="17" x2="4" y2="20"/><line x1="3" y1="19" x2="5" y2="21"/></svg>`;
const SVG_SCATTER = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3v18h18"/><circle cx="7.5" cy="14.5" r="1.5" fill="currentColor"/><circle cx="11.5" cy="9.5" r="1.5" fill="currentColor"/><circle cx="16.5" cy="12.5" r="1.5" fill="currentColor"/><circle cx="18.5" cy="6.5" r="1.5" fill="currentColor"/></svg>`;
const SVG_GRID = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>`;
const SVG_BOOK = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>`;
const SVG_EXT = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`;
const SVG_SWAP = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 3l4 4-4 4"/><path d="M20 7H4"/><path d="M8 21l-4-4 4-4"/><path d="M4 17h16"/></svg>`;
const SVG_CHEVRON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>`;

let cachedLatest: ArenaSummaryJson | null = null;
let cachedFinals: ArenaSummaryJson | null | undefined = undefined;

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtSigned(v: number, digits = 2): string {
  const s = v.toFixed(digits);
  return v > 0 ? `+${s}` : s;
}

function sigStars(p?: number): string {
  if (p === undefined) return '';
  if (p < 0.001) return '***';
  if (p < 0.01) return '**';
  if (p < 0.05) return '*';
  return '';
}

function computeH2hAvg(data: ArenaSummaryJson, modelId: string): number {
  let sum = 0;
  let cnt = 0;
  for (const opp of data.standings) {
    if (opp.modelId === modelId) continue;
    const c = data.h2hMatrix[`${modelId}::${opp.modelId}`];
    if (c && c.boards > 0) {
      sum += c.netPtsPerRound.mean;
      cnt++;
    }
  }
  return cnt > 0 ? sum / cnt : 0;
}

function formatIsoDateKo(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일`;
}

export async function loadLatestArenaSummary(): Promise<ArenaSummaryJson> {
  if (cachedLatest) return cachedLatest;
  const resp = await fetch('/benchmark/ai-arena-latest.json');
  if (!resp.ok) {
    throw new Error(`벤치마크 데이터 로드 실패 (HTTP ${resp.status})`);
  }
  const json = (await resp.json()) as ArenaSummaryJson;
  cachedLatest = json;
  return json;
}

export async function loadFinalsArenaSummary(): Promise<ArenaSummaryJson | null> {
  if (cachedFinals !== undefined) return cachedFinals;
  try {
    const resp = await fetch('/benchmark/ai-arena-finals.json');
    if (!resp.ok) {
      cachedFinals = null;
      return null;
    }
    const ct = resp.headers.get('content-type') ?? '';
    if (!ct.includes('json') && !ct.includes('octet-stream') && !ct.includes('text/plain')) {
      cachedFinals = null;
      return null;
    }
    const json = (await resp.json()) as ArenaSummaryJson;
    if (!json || !Array.isArray(json.standings) || json.standings.length === 0) {
      cachedFinals = null;
      return null;
    }
    cachedFinals = json;
    return json;
  } catch {
    cachedFinals = null;
    return null;
  }
}

export async function renderArenaView(
  container: HTMLElement,
  callbacks: ArenaViewCallbacks,
  options?: ArenaViewOptions,
): Promise<void> {
  container.innerHTML = `<div class="mp-loading">실측 AI 아레나 벤치마크 데이터를 불러오고 있어요…</div>`;

  let leagueData: ArenaSummaryJson;
  let finalsData: ArenaSummaryJson | null = null;
  try {
    [leagueData, finalsData] = await Promise.all([
      loadLatestArenaSummary(),
      loadFinalsArenaSummary(),
    ]);
  } catch (err) {
    container.innerHTML = `
      <div class="ar-page${options?.embedded ? ' is-embedded' : ''}">
        <div class="ar-empty-card">
          <h3>실측 벤치마크 데이터를 불러오지 못했어요</h3>
          <p>${esc(err instanceof Error ? err.message : String(err))}</p>
        </div>
      </div>
    `;
    return;
  }

  const preferFinals = options?.initialDataset !== 'league';
  let activeDataset: 'league' | 'finals' = preferFinals && finalsData ? 'finals' : 'league';
  let data: ArenaSummaryJson = activeDataset === 'finals' && finalsData ? finalsData : leagueData;
  let standingsById = new Map(data.standings.map((s) => [s.modelId, s]));
  let h2hAvgById = new Map(data.standings.map((s) => [s.modelId, computeH2hAvg(data, s.modelId)]));

  // Interactive UI state
  let sortKey: SortKey = 'mp';
  let scatterMode: ScatterMode = 'offense_defense';
  let matrixMode: MatrixMode = 'dir_1v3';
  let selectedScatterId: string = data.standings[0]?.modelId ?? '';
  let duelA: string =
    standingsById.has('hzl-rlv6-m250') ? 'hzl-rlv6-m250' : (data.standings[0]?.modelId ?? '');
  let duelB: string =
    standingsById.has('kdens3-master') ? 'kdens3-master' : (data.standings[1]?.modelId ?? '');
  if (duelA === duelB && data.standings.length >= 2) {
    duelA = data.standings[0].modelId;
    duelB = data.standings[1].modelId;
  }

  const getDuelPresets = (): Array<{ label: string; a: string; b: string }> =>
    [
      { label: '선두 대조 · HZL-RLV6 vs KDens3', a: 'hzl-rlv6-m250', b: 'kdens3-master' },
      { label: '증류 vs 앙상블 · KD10 vs KDens3', a: 'kd10-s8', b: 'kdens3-master' },
      { label: '상위권 대조 · HZL-RLV6 vs KD10', a: 'hzl-rlv6-m250', b: 'kd10-s8' },
      { label: '공방 대결 · KDens-Fold vs HZL-RLV6', a: 'kdens3-fold', b: 'hzl-rlv6-m250' },
      { label: '원조 Bot(Easy) · Zashiki vs KDens3', a: 'arthals-resnet20', b: 'kdens3-master' },
      { label: '원조 Bot(Easy) · Zashiki vs Aug-BC', a: 'arthals-resnet20', b: 'aug-bc-s0' },
    ].filter((p) => standingsById.has(p.a) && standingsById.has(p.b));

  const switchDataset = (next: 'league' | 'finals') => {
    if (next === 'finals' && !finalsData) return;
    activeDataset = next;
    data = next === 'finals' && finalsData ? finalsData : leagueData;
    standingsById = new Map(data.standings.map((s) => [s.modelId, s]));
    h2hAvgById = new Map(data.standings.map((s) => [s.modelId, computeH2hAvg(data, s.modelId)]));
    if (!standingsById.has(selectedScatterId)) {
      selectedScatterId = data.standings[0]?.modelId ?? '';
    }
    if (!standingsById.has(duelA)) {
      duelA = standingsById.has('hzl-rlv6-m250') ? 'hzl-rlv6-m250' : (data.standings[0]?.modelId ?? '');
    }
    if (!standingsById.has(duelB) || duelB === duelA) {
      duelB =
        data.standings.find((s) => s.modelId !== duelA)?.modelId ??
        data.standings[1]?.modelId ??
        duelB;
    }
  };

  const getSortedStandings = (): ArenaStandingRow[] => {
    const arr = [...data.standings];
    arr.sort((a, b) => {
      if (sortKey === 'pts') return b.netPtsPerRound.mean - a.netPtsPerRound.mean;
      if (sortKey === 'elo') return b.elo - a.elo;
      if (sortKey === 'h2h') return (h2hAvgById.get(b.modelId) ?? 0) - (h2hAvgById.get(a.modelId) ?? 0);
      return b.fullMatchAvgMp.mean - a.fullMatchAvgMp.mean || b.netPtsPerRound.mean - a.netPtsPerRound.mean;
    });
    return arr;
  };

  const renderDuelSection = (): string => {
    const mA = standingsById.get(duelA) ?? data.standings[0];
    const mB = standingsById.get(duelB) ?? data.standings[1];
    if (!mA || !mB) return '';

    const fwd = data.h2hMatrix[`${mA.modelId}::${mB.modelId}`];
    const rev = data.h2hMatrix[`${mB.modelId}::${mA.modelId}`];
    const fwdPts = fwd?.netPtsPerRound.mean ?? 0;
    const revPts = rev?.netPtsPerRound.mean ?? 0;
    const pureEdge = fwdPts - revPts;
    const pureSe = Math.sqrt((fwd?.netPtsPerRound.se ?? 0) ** 2 + (rev?.netPtsPerRound.se ?? 0) ** 2);

    const ronAB = data.directRonMatrix?.[`${mA.modelId}::${mB.modelId}`];
    const ronBA = data.directRonMatrix?.[`${mB.modelId}::${mA.modelId}`];

    const maxScale = 12;
    const barPct = (v: number) => Math.min(48, (Math.abs(v) / maxScale) * 48);
    const barStyle = (v: number, color: string) =>
      v >= 0
        ? `left:50%;width:${barPct(v).toFixed(1)}%;background:${color}`
        : `right:50%;width:${barPct(v).toFixed(1)}%;background:#dc2626`;

    return `
      <div class="ar-duel-controls">
        <div class="ar-duel-selects">
          <label class="ar-select-box">
            <span>모델 A</span>
            <select id="ar-duel-a">
              ${data.standings
                .map(
                  (s) =>
                    `<option value="${esc(s.modelId)}" ${s.modelId === mA.modelId ? 'selected' : ''}>${esc(s.shortName)} (${esc(s.abbr)})</option>`,
                )
                .join('')}
            </select>
          </label>
          <button type="button" class="ar-swap-btn" id="ar-duel-swap" title="A/B 맞바꾸기">${SVG_SWAP}</button>
          <label class="ar-select-box">
            <span>모델 B</span>
            <select id="ar-duel-b">
              ${data.standings
                .map(
                  (s) =>
                    `<option value="${esc(s.modelId)}" ${s.modelId === mB.modelId ? 'selected' : ''}>${esc(s.shortName)} (${esc(s.abbr)})</option>`,
                )
                .join('')}
            </select>
          </label>
        </div>
        <div class="ar-preset-chips">
          ${getDuelPresets()
            .map(
              (p) =>
                `<button type="button" class="ar-chip ${p.a === mA.modelId && p.b === mB.modelId ? 'is-active' : ''}" data-duel-a="${esc(p.a)}" data-duel-b="${esc(p.b)}">${esc(p.label)}</button>`,
            )
            .join('')}
        </div>
      </div>

      <div class="ar-duel-card">
        <div class="ar-duel-side" style="--accent:${esc(mA.color)}">
          <div class="ar-duel-head">
            <span class="ar-dot" style="background:${esc(mA.color)}"></span>
            <strong>${esc(mA.shortName)}</strong>
            <span class="ar-duel-sub">1명 vs ${esc(mB.shortName)} 3명 (${fwd?.rounds ?? 0}국)</span>
          </div>
          <div class="ar-duel-big ${fwdPts >= 0 ? 'is-pos' : 'is-neg'}">
            ${fmtSigned(fwdPts, 2)}<small>점/국${sigStars(fwd?.netPtsPerRound.pValue)}</small>
          </div>
          <div class="ar-duel-ci">95% CI [${fmtSigned(fwd?.netPtsPerRound.ciLow ?? 0, 2)}, ${fmtSigned(fwd?.netPtsPerRound.ciHigh ?? 0, 2)}] · 일장전 <b>${(fwd?.fullMatchAvgMp.mean ?? 0).toFixed(2)} MP</b> · 보드 승률 <b>${((fwd?.boardWinRate ?? 0) * 100).toFixed(0)}%</b></div>
          <div class="ar-tug-track">
            <div class="ar-tug-zero"></div>
            <div class="ar-tug-bar" style="${barStyle(fwdPts, mA.color)}"></div>
          </div>
          <div class="ar-tug-scale"><span>-12점</span><span>0</span><span>+12점</span></div>
        </div>

        <div class="ar-duel-center">
          <div class="ar-edge-badge ${pureEdge >= 0 ? 'is-pos' : 'is-neg'}">
            <span class="ar-edge-label">${esc(mA.shortName)} 순수 상성 우위</span>
            <strong class="ar-edge-val">${fmtSigned(pureEdge, 2)}점</strong>
            <span class="ar-edge-se">± ${(1.96 * pureSe).toFixed(2)} (A→B − B→A)</span>
          </div>
          ${
            ronAB && ronBA
              ? `<div class="ar-ron-compare">
                  <span>직격 론 (공유 100국당)</span>
                  <div>
                    <b style="color:${esc(mA.color)}">${esc(mA.abbr)}→${esc(mB.abbr)} ${ronAB.ronPer100Rounds.toFixed(1)}%</b>
                    <em>(${ronAB.ronCount}회)</em>
                    ·
                    <b style="color:${esc(mB.color)}">${esc(mB.abbr)}→${esc(mA.abbr)} ${ronBA.ronPer100Rounds.toFixed(1)}%</b>
                    <em>(${ronBA.ronCount}회)</em>
                  </div>
                </div>`
              : ''
          }
        </div>

        <div class="ar-duel-side" style="--accent:${esc(mB.color)}">
          <div class="ar-duel-head">
            <span class="ar-dot" style="background:${esc(mB.color)}"></span>
            <strong>${esc(mB.shortName)}</strong>
            <span class="ar-duel-sub">1명 vs ${esc(mA.shortName)} 3명 (${rev?.rounds ?? 0}국)</span>
          </div>
          <div class="ar-duel-big ${revPts >= 0 ? 'is-pos' : 'is-neg'}">
            ${fmtSigned(revPts, 2)}<small>점/국${sigStars(rev?.netPtsPerRound.pValue)}</small>
          </div>
          <div class="ar-duel-ci">95% CI [${fmtSigned(rev?.netPtsPerRound.ciLow ?? 0, 2)}, ${fmtSigned(rev?.netPtsPerRound.ciHigh ?? 0, 2)}] · 일장전 <b>${(rev?.fullMatchAvgMp.mean ?? 0).toFixed(2)} MP</b> · 보드 승률 <b>${((rev?.boardWinRate ?? 0) * 100).toFixed(0)}%</b></div>
          <div class="ar-tug-track">
            <div class="ar-tug-zero"></div>
            <div class="ar-tug-bar" style="${barStyle(revPts, mB.color)}"></div>
          </div>
          <div class="ar-tug-scale"><span>-12점</span><span>0</span><span>+12점</span></div>
        </div>
      </div>
    `;
  };

  const renderStandingsSection = (): string => {
    const rows = getSortedStandings();
    const eloMin = Math.min(...data.standings.map((s) => s.eloCiLow)) - 10;
    const eloMax = Math.max(...data.standings.map((s) => s.eloCiHigh)) + 10;
    const eloSpan = Math.max(40, eloMax - eloMin);
    const eloPct = (v: number) => Math.max(0, Math.min(100, ((v - eloMin) / eloSpan) * 100));

    return `
      <div class="ar-sort-row">
        <span class="ar-sort-label">정렬 기준</span>
        <div class="ar-seg">
          <button type="button" class="ar-seg-btn ${sortKey === 'mp' ? 'is-active' : ''}" data-sort="mp">일장전 MP (공식 4·2·1·0)</button>
          <button type="button" class="ar-seg-btn ${sortKey === 'pts' ? 'is-active' : ''}" data-sort="pts">국당 원점수</button>
          <button type="button" class="ar-seg-btn ${sortKey === 'elo' ? 'is-active' : ''}" data-sort="elo">Plackett-Luce Elo</button>
          <button type="button" class="ar-seg-btn ${sortKey === 'h2h' ? 'is-active' : ''}" data-sort="h2h">1:3 평균 상성</button>
        </div>
      </div>

      <div class="ar-table-scroll">
        <table class="ar-table">
          <thead>
            <tr>
              <th>순위</th>
              <th>AI 모델</th>
              <th>일장전 MP (기준 1.75)</th>
              <th>일장전 1/2/3/4위 분포</th>
              <th>평균 순위</th>
              <th>국당 득실 (95% CI)</th>
              <th>Plackett-Luce Elo (95% CI)</th>
              <th>1:3 평균</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map((s, idx) => {
                const mp = s.fullMatchAvgMp;
                const pts = s.netPtsPerRound;
                const h2hAvg = h2hAvgById.get(s.modelId) ?? 0;
                const [r1, r2, r3, r4] = s.fullMatchRankRates;
                const isTop3 = idx < 3;
                const ciL = eloPct(s.eloCiLow);
                const ciW = Math.max(2, eloPct(s.eloCiHigh) - ciL);
                const dotX = eloPct(s.elo);
                const zeroX = eloPct(1500);
                return `
                  <tr class="${isTop3 ? 'is-top3' : ''}">
                    <td><span class="ar-rank-badge r-${idx < 3 ? idx + 1 : 'n'}">${idx + 1}</span></td>
                    <td>
                      <div class="ar-model-cell">
                        <span class="ar-dot" style="background:${esc(s.color)}"></span>
                        <div>
                          <strong>${esc(s.shortName)}</strong>
                          <span class="ar-abbr">${esc(s.abbr)}</span>
                          ${(() => {
                            const liveTier = MCR_MODEL_MAP.get(s.modelId)?.tier ?? s.tier;
                            return `<span class="ar-tier-pill ${liveTier === '최상급' ? 'is-s' : 'is-a'}">${esc(liveTier)}</span>`;
                          })()}
                        </div>
                      </div>
                    </td>
                    <td>
                      <div class="ar-metric-main ${mp.mean >= 1.75 ? 'is-pos' : 'is-neg'}">
                        ${mp.mean.toFixed(2)} MP${sigStars(mp.pValue)}
                      </div>
                      <div class="ar-metric-sub">[${mp.ciLow.toFixed(2)} ~ ${mp.ciHigh.toFixed(2)}]</div>
                    </td>
                    <td>
                      <div class="ar-dist-bar" title="1위 ${(r1 * 100).toFixed(1)}% · 2위 ${(r2 * 100).toFixed(1)}% · 3위 ${(r3 * 100).toFixed(1)}% · 4위 ${(r4 * 100).toFixed(1)}%">
                        <span class="d1" style="width:${(r1 * 100).toFixed(1)}%"></span>
                        <span class="d2" style="width:${(r2 * 100).toFixed(1)}%"></span>
                        <span class="d3" style="width:${(r3 * 100).toFixed(1)}%"></span>
                        <span class="d4" style="width:${(r4 * 100).toFixed(1)}%"></span>
                      </div>
                      <div class="ar-metric-sub">${Math.round(r1 * 100)}% / ${Math.round(r2 * 100)}% / ${Math.round(r3 * 100)}% / ${Math.round(r4 * 100)}%</div>
                    </td>
                    <td><b>${s.fullMatchAvgRank.toFixed(2)}위</b></td>
                    <td>
                      <div class="ar-metric-main ${pts.mean >= 0 ? 'is-pos' : 'is-neg'}">
                        ${fmtSigned(pts.mean, 2)}점${sigStars(pts.pValue)}
                      </div>
                      <div class="ar-metric-sub">[${fmtSigned(pts.ciLow, 2)}, ${fmtSigned(pts.ciHigh, 2)}]</div>
                    </td>
                    <td>
                      <div class="ar-elo-cell">
                        <div class="ar-elo-track">
                          <span class="ar-elo-zero" style="left:${zeroX.toFixed(1)}%"></span>
                          <span class="ar-elo-ci" style="left:${ciL.toFixed(1)}%;width:${ciW.toFixed(1)}%;background:${esc(s.color)}"></span>
                          <span class="ar-elo-dot" style="left:${dotX.toFixed(1)}%;background:${esc(s.color)}"></span>
                        </div>
                        <span class="ar-elo-num"><b>${Math.round(s.elo)}</b> <small>(${Math.round(s.eloCiLow)}~${Math.round(s.eloCiHigh)})</small></span>
                      </div>
                    </td>
                    <td><b class="${h2hAvg >= 0 ? 'is-pos' : 'is-neg'}">${fmtSigned(h2hAvg, 2)}</b></td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      </div>
      <div class="ar-footnote">
        국표마작 공식 룰북 제9조 3.9.2 · 제10조 3.10.1 기준: 4개 복식 패산(16국 · 동남서북 4장풍 완주) = 1 가상 일장전. 1위 4점 · 2위 2점 · 3위 1점 · 4위 0점(동점 균등 분할, 기대 평균 1.75 MP). <code>*</code> p&lt;0.05 · <code>**</code> p&lt;0.01 · <code>***</code> p&lt;0.001.
      </div>
    `;
  };

  const renderScatterAndStyleSection = (): string => {
    const pts = data.standings
      .map((s) => {
        const p = data.styleProfiles[s.modelId];
        if (!p) return null;
        let x = 0;
        let y = 0;
        if (scatterMode === 'offense_defense') {
          x = p.winRate * 100;
          y = p.dealInRate * 100;
        } else if (scatterMode === 'fan_meld') {
          x = p.openMeldRoundRate * 100;
          y = p.avgPureFanOnWin;
        } else {
          x = p.avgInferMs;
          y = s.fullMatchAvgMp.mean;
        }
        return { s, p, x, y };
      })
      .filter((v): v is { s: ArenaStandingRow; p: ArenaStyleRow; x: number; y: number } => Boolean(v));

    const W = 680;
    const H = 310;
    const padL = 56;
    const padR = 28;
    const padT = 26;
    const padB = 42;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const xs = pts.map((d) => d.x);
    const ys = pts.map((d) => d.y);
    const xRawMin = Math.min(...xs);
    const xRawMax = Math.max(...xs);
    const yRawMin = Math.min(...ys);
    const yRawMax = Math.max(...ys);
    const xMargin = Math.max(0.5, (xRawMax - xRawMin) * 0.16);
    const yMargin = Math.max(0.15, (yRawMax - yRawMin) * 0.18);
    const xMin = xRawMin - xMargin;
    const xMax = xRawMax + xMargin;
    const yMin = yRawMin - yMargin;
    const yMax = yRawMax + yMargin;
    const meanX = xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
    const meanY = ys.reduce((a, b) => a + b, 0) / Math.max(1, ys.length);

    // For offense_defense, lower deal-in rate is BETTER -> invert Y so top-right = Best (high win, low deal-in)!
    const invertY = scatterMode === 'offense_defense';
    const sx = (v: number) => padL + ((v - xMin) / Math.max(1e-6, xMax - xMin)) * plotW;
    const sy = (v: number) =>
      invertY
        ? padT + ((v - yMin) / Math.max(1e-6, yMax - yMin)) * plotH
        : padT + (1 - (v - yMin) / Math.max(1e-6, yMax - yMin)) * plotH;

    const axisLabels =
      scatterMode === 'offense_defense'
        ? {
            xLbl: '화료율 (%) → 높을수록 공격력 우수',
            yLbl: '방총률 (%) ↑ 위쪽일수록 낮은 방총률',
            qTR: '고화료 · 저방총 (최상위 공방)',
            qBL: '저화료 · 고방총',
            fmtX: (v: number) => `${v.toFixed(1)}%`,
            fmtY: (v: number) => `${v.toFixed(1)}%`,
          }
        : scatterMode === 'fan_meld'
          ? {
              xLbl: '후로국 비율 (%) → 높을수록 적극 후로',
              yLbl: '평균 순수 역점 (점) ↑',
              qTR: '적극 후로 · 고타점',
              qBL: '멘젠 지향 · 실속형',
              fmtX: (v: number) => `${v.toFixed(0)}%`,
              fmtY: (v: number) => `${v.toFixed(1)}점`,
            }
          : {
              xLbl: '평균 추론 속도 (ms/수) ← 왼쪽일수록 빠름',
              yLbl: '일장전 평균 MP ↑',
              qTR: '대형/앙상블 최상급',
              qBL: '경량/실속형',
              fmtX: (v: number) => `${v.toFixed(0)}ms`,
              fmtY: (v: number) => `${v.toFixed(2)}`,
            };

    const ticks = [0, 0.25, 0.5, 0.75, 1];
    const sel = pts.find((d) => d.s.modelId === selectedScatterId) ?? pts[0];
    const selCat = sel ? MCR_MODEL_MAP.get(sel.s.modelId) : undefined;

    return `
      <div class="ar-sort-row">
        <span class="ar-sort-label">산점도 축 선택</span>
        <div class="ar-seg">
          <button type="button" class="ar-seg-btn ${scatterMode === 'offense_defense' ? 'is-active' : ''}" data-scatter="offense_defense">공방 균형 (화료 vs 방총)</button>
          <button type="button" class="ar-seg-btn ${scatterMode === 'fan_meld' ? 'is-active' : ''}" data-scatter="fan_meld">타점 vs 후로율</button>
          <button type="button" class="ar-seg-btn ${scatterMode === 'speed_mp' ? 'is-active' : ''}" data-scatter="speed_mp">속도 vs 기력 (MP)</button>
        </div>
      </div>

      <div class="ar-scatter-layout">
        <div class="ar-scatter-card">
          <svg class="ar-scatter-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="AI 기풍 산점도">
            ${ticks
              .map((t) => {
                const vx = xMin + (xMax - xMin) * t;
                const px = sx(vx);
                const vy = yMin + (yMax - yMin) * t;
                const py = sy(vy);
                return `
                  <line x1="${px.toFixed(1)}" y1="${padT}" x2="${px.toFixed(1)}" y2="${H - padB}" class="ar-grid-line"/>
                  <text x="${px.toFixed(1)}" y="${H - padB + 16}" text-anchor="middle" class="ar-axis-tick">${axisLabels.fmtX(vx)}</text>
                  <line x1="${padL}" y1="${py.toFixed(1)}" x2="${W - padR}" y2="${py.toFixed(1)}" class="ar-grid-line"/>
                  <text x="${padL - 8}" y="${(py + 4).toFixed(1)}" text-anchor="end" class="ar-axis-tick">${axisLabels.fmtY(vy)}</text>
                `;
              })
              .join('')}
            <line x1="${sx(meanX).toFixed(1)}" y1="${padT}" x2="${sx(meanX).toFixed(1)}" y2="${H - padB}" class="ar-mean-line"/>
            <line x1="${padL}" y1="${sy(meanY).toFixed(1)}" x2="${W - padR}" y2="${sy(meanY).toFixed(1)}" class="ar-mean-line"/>
            <text x="${W - padR - 4}" y="${padT + 14}" text-anchor="end" class="ar-quad-lbl">${esc(axisLabels.qTR)}</text>
            <text x="${padL + 6}" y="${H - padB - 8}" text-anchor="start" class="ar-quad-lbl">${esc(axisLabels.qBL)}</text>
            <text x="${padL + plotW / 2}" y="${H - 6}" text-anchor="middle" class="ar-axis-title">${esc(axisLabels.xLbl)}</text>
            <text x="14" y="${padT + plotH / 2}" text-anchor="middle" transform="rotate(-90 14 ${padT + plotH / 2})" class="ar-axis-title">${esc(axisLabels.yLbl)}</text>
            ${pts
              .map(({ s, x, y }) => {
                const cx = sx(x);
                const cy = sy(y);
                const isSel = s.modelId === sel?.s.modelId;
                return `
                  <g class="ar-node ${isSel ? 'is-selected' : ''}" data-scatter-id="${esc(s.modelId)}" style="cursor:pointer">
                    ${isSel ? `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="14" fill="${esc(s.color)}" opacity="0.22"/>` : ''}
                    <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${isSel ? 8.5 : 6.5}" fill="${esc(s.color)}" stroke="#ffffff" stroke-width="2"/>
                    <text x="${(cx + 10).toFixed(1)}" y="${(cy + 4).toFixed(1)}" class="ar-node-lbl">${esc(s.shortName)}</text>
                  </g>
                `;
              })
              .join('')}
          </svg>
        </div>

        ${
          sel
            ? `<div class="ar-inspector-card" style="border-left-color:${esc(sel.s.color)}">
                <div class="ar-inspector-head">
                  <span class="ar-dot" style="background:${esc(sel.s.color)}"></span>
                  <div>
                    <h4>${esc(sel.s.name)}</h4>
                    <small>${esc(selCat?.styleTag ?? `${sel.s.tier} · ${sel.s.abbr}`)}</small>
                  </div>
                </div>
                <div class="ar-inspector-grid">
                  <div><span>일장전 MP</span><b>${sel.s.fullMatchAvgMp.mean.toFixed(2)} MP</b></div>
                  <div><span>Plackett-Luce Elo</span><b>${Math.round(sel.s.elo)}</b></div>
                  <div><span>화료율</span><b>${(sel.p.winRate * 100).toFixed(1)}%</b></div>
                  <div><span>방총률</span><b>${(sel.p.dealInRate * 100).toFixed(1)}%</b></div>
                  <div><span>평균 역점</span><b>${sel.p.avgPureFanOnWin.toFixed(1)}점</b></div>
                  <div><span>후로국 비율</span><b>${(sel.p.openMeldRoundRate * 100).toFixed(1)}%</b></div>
                  <div><span>24점+ 대역</span><b>${(sel.p.highFan24Rate * 100).toFixed(1)}%</b></div>
                  <div><span>추론 속도</span><b>${sel.p.avgInferMs.toFixed(1)}ms</b></div>
                </div>
                <p class="ar-inspector-desc">${esc(selCat?.friendlyDesc ?? '')}</p>
              </div>`
            : ''
        }
      </div>

      <div class="ar-table-scroll">
        <table class="ar-table ar-style-table">
          <thead>
            <tr>
              <th>AI 모델</th>
              <th>화료율</th>
              <th>쯔모 비중</th>
              <th>방총률</th>
              <th>평균 역점 (화패포함)</th>
              <th>16점+ / 24점+</th>
              <th>후로국 비율</th>
              <th>평균 화료순</th>
              <th>추론 속도</th>
            </tr>
          </thead>
          <tbody>
            ${data.standings
              .map((s) => {
                const p = data.styleProfiles[s.modelId];
                if (!p) return '';
                return `
                  <tr class="${s.modelId === sel?.s.modelId ? 'is-highlight' : ''}" data-scatter-id="${esc(s.modelId)}" style="cursor:pointer">
                    <td>
                      <div class="ar-model-cell">
                        <span class="ar-dot" style="background:${esc(s.color)}"></span>
                        <strong>${esc(s.shortName)}</strong>
                      </div>
                    </td>
                    <td><b>${(p.winRate * 100).toFixed(1)}%</b></td>
                    <td>${(p.tsumoShareOfWins * 100).toFixed(0)}%</td>
                    <td><b>${(p.dealInRate * 100).toFixed(1)}%</b></td>
                    <td><b>${p.avgPureFanOnWin.toFixed(1)}점</b> <span class="ar-metric-sub">(${p.avgTotalFanOnWin.toFixed(1)})</span></td>
                    <td>${(p.highFan16Rate * 100).toFixed(1)}% / ${ (p.highFan24Rate * 100).toFixed(1)}%</td>
                    <td>${(p.openMeldRoundRate * 100).toFixed(1)}%</td>
                    <td>${p.avgWinTurn.toFixed(1)}순</td>
                    <td>${p.avgInferMs.toFixed(1)}ms</td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    `;
  };

  const renderMatrixSection = (): string => {
    const order = data.standings;
    return `
      <div class="ar-sort-row">
        <span class="ar-sort-label">매트릭스 보기</span>
        <div class="ar-seg">
          <button type="button" class="ar-seg-btn ${matrixMode === 'dir_1v3' ? 'is-active' : ''}" data-matrix="dir_1v3">1:3 단방향 (A vs 3B)</button>
          <button type="button" class="ar-seg-btn ${matrixMode === 'pure_edge' ? 'is-active' : ''}" data-matrix="pure_edge">1:3 순수 우위 (A→B − B→A)</button>
          <button type="button" class="ar-seg-btn ${matrixMode === 'direct_ron' ? 'is-active' : ''}" data-matrix="direct_ron">직격(론) 매트릭스</button>
        </div>
        <span class="ar-hint-inline">셀을 클릭하면 위 1:3 맞대결 뷰어로 바로 비교합니다</span>
      </div>

      <div class="ar-table-scroll">
        <table class="ar-table ar-matrix-table">
          <thead>
            <tr>
              <th>${matrixMode === 'direct_ron' ? '화료(A) \\ 방총(B)' : '행(A) \\ 열(B)'}</th>
              ${order.map((c) => `<th><span class="ar-dot" style="background:${esc(c.color)}"></span>${esc(c.abbr)}</th>`).join('')}
              ${matrixMode === 'dir_1v3' ? '<th>평균</th>' : ''}
            </tr>
          </thead>
          <tbody>
            ${order
              .map((row) => {
                const avgH2h = h2hAvgById.get(row.modelId) ?? 0;
                return `
                  <tr>
                    <th><span class="ar-dot" style="background:${esc(row.color)}"></span>${esc(row.shortName)}</th>
                    ${order
                      .map((col) => {
                        if (row.modelId === col.modelId) return `<td class="is-self">—</td>`;

                        if (matrixMode === 'direct_ron') {
                          const ab = data.directRonMatrix?.[`${row.modelId}::${col.modelId}`];
                          const ba = data.directRonMatrix?.[`${col.modelId}::${row.modelId}`];
                          if (!ab || ab.sharedRounds === 0) return `<td>–</td>`;
                          const diff = ab.ronPer100Rounds - (ba?.ronPer100Rounds ?? ab.ronPer100Rounds);
                          const alpha = Math.min(0.42, Math.abs(diff) / 7);
                          const bg =
                            diff > 0.3
                              ? `rgba(18, 184, 157, ${alpha.toFixed(2)})`
                              : diff < -0.3
                                ? `rgba(220, 38, 38, ${alpha.toFixed(2)})`
                                : 'transparent';
                          return `<td class="ar-mx-cell" data-mx-a="${esc(row.modelId)}" data-mx-b="${esc(col.modelId)}" style="background:${bg}" title="${esc(row.shortName)} → ${esc(col.shortName)} 직격 ${ab.ronCount}회 (${ab.ronPer100Rounds.toFixed(1)}%)">
                            <b>${ab.ronPer100Rounds.toFixed(1)}%</b>
                            <small>${ab.ronCount}회</small>
                          </td>`;
                        }

                        const fwd = data.h2hMatrix[`${row.modelId}::${col.modelId}`];
                        const rev = data.h2hMatrix[`${col.modelId}::${row.modelId}`];
                        if (!fwd) return `<td>–</td>`;

                        const val =
                          matrixMode === 'pure_edge'
                            ? fwd.netPtsPerRound.mean - (rev?.netPtsPerRound.mean ?? 0)
                            : fwd.netPtsPerRound.mean;
                        const denom = matrixMode === 'pure_edge' ? 18 : 11;
                        const alpha = Math.min(0.46, Math.abs(val) / denom);
                        const bg =
                          val > 0.25
                            ? `rgba(18, 184, 157, ${alpha.toFixed(2)})`
                            : val < -0.25
                              ? `rgba(220, 38, 38, ${alpha.toFixed(2)})`
                              : 'transparent';
                        return `<td class="ar-mx-cell" data-mx-a="${esc(row.modelId)}" data-mx-b="${esc(col.modelId)}" style="background:${bg}" title="${esc(row.shortName)} vs ${esc(col.shortName)}: ${fmtSigned(val, 2)}점">
                          <b class="${val >= 0 ? 'is-pos' : 'is-neg'}">${fmtSigned(val, 2)}${matrixMode === 'dir_1v3' ? sigStars(fwd.netPtsPerRound.pValue) : ''}</b>
                          ${matrixMode === 'dir_1v3' ? `<small>${fwd.fullMatchAvgMp.mean.toFixed(2)}MP</small>` : ''}
                        </td>`;
                      })
                      .join('')}
                    ${matrixMode === 'dir_1v3' ? `<td class="is-avg"><b class="${avgH2h >= 0 ? 'is-pos' : 'is-neg'}">${fmtSigned(avgH2h, 2)}</b></td>` : ''}
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    `;
  };

  const renderArchetypeCards = (): string => {
    const byId = (id: string) => ({
      s: standingsById.get(id),
      p: data.styleProfiles[id],
      h2h: h2hAvgById.get(id) ?? 0,
    });
    const isFinalsMode = activeDataset === 'finals';
    const hzl = byId('hzl-rlv6-m250');
    const kd3 = byId('kdens3-master');
    const kd10 = byId('kd10-s8');
    const kdf = byId('kdens3-fold');
    const zsk = byId('arthals-resnet20');
    const mars = byId('mars-transformer-bc');

    const cards: Array<{
      id: string;
      badge: string;
      headline: string;
      summary: string;
      tradeoff: string;
    }> = [
      {
        id: 'hzl-rlv6-m250',
        badge: isFinalsMode
          ? '기본 추천 코치 · 10만국 1위 · 1:3 전승'
          : `기본 추천 코치 · Elo ${Math.round(hzl.s?.elo ?? 0)} · 1:3 ${fmtSigned(hzl.h2h, 2)}`,
        headline: 'HZL-RLV6 — SE-FiLM ResNet + 공간 어텐션 RL 모델',
        summary: `일장전 ${(hzl.s?.fullMatchAvgMp.mean ?? 0).toFixed(2)} MP, 화료율 ${((hzl.p?.winRate ?? 0) * 100).toFixed(1)}%, 1:3 평균 ${fmtSigned(hzl.h2h, 2)}점을 기록한 종합 1위 모델로 기본 추천 코치로 지정되어 있습니다.`,
        tradeoff: `93.4 MB 대형 모델이며 수당 약 ${(hzl.p?.avgInferMs ?? 35).toFixed(0)}ms가 걸립니다. 빠른 응답이 필요하면 KD10을 함께 활용하세요.`,
      },
      {
        id: 'kdens3-master',
        badge: `Elo ${Math.round(kd3.s?.elo ?? 0)} · 4위율 ${Math.round((kd3.s?.fullMatchRankRates[3] ?? 0) * 100)}% 최저`,
        headline: 'KDens3 — 순위 방어력이 높은 안정형 3모델 앙상블',
        summary: `일장전 평균 ${(kd3.s?.fullMatchAvgMp.mean ?? 0).toFixed(2)} MP, 4위율 ${Math.round((kd3.s?.fullMatchRankRates[3] ?? 0) * 100)}%로 기복이 가장 적고 평균 역점(${(kd3.p?.avgPureFanOnWin ?? 0).toFixed(1)}점)도 안정적입니다.`,
        tradeoff: `3개 모델을 함께 추론하므로 용량 79.5 MB와 수당 약 ${(kd3.p?.avgInferMs ?? 33).toFixed(0)}ms가 필요합니다.`,
      },
      {
        id: 'kd10-s8',
        badge: `고속 코치 · ${(kd10.p?.avgInferMs ?? 12.6).toFixed(1)}ms 최속`,
        headline: 'KD10 — 10교사 압축 증류 단일 모델',
        summary: `국당 ${fmtSigned(kd10.s?.netPtsPerRound.mean ?? 0, 2)}점, 일장전 ${(kd10.s?.fullMatchAvgMp.mean ?? 0).toFixed(2)} MP를 28.7 MB 단일 모델로 ${(kd10.p?.avgInferMs ?? 0).toFixed(1)}ms에 처리합니다.`,
        tradeoff: '최상급 기력과 28.7 MB 경량·고속 추론을 겸비해 모바일 실시간 코칭과 빠른 일괄 복기에 가장 적합합니다.',
      },
      {
        id: 'kdens3-fold',
        badge: `방총률 ${((kdf.p?.dealInRate ?? 0) * 100).toFixed(1)}% · 추가 0 MB`,
        headline: 'KDens-Fold — 10순 이후 현물 하차 수비형',
        summary: `방총률 ${((kdf.p?.dealInRate ?? 0) * 100).toFixed(1)}%로 방총 억제에 특화돼 있으며 후반 위협 시 안전패 위주로 손실을 줄입니다.`,
        tradeoff: 'KDens3 설치 시 추가 용량 없이 바로 실행되며, 후반 하차 타이밍 연습에 유용합니다.',
      },
      {
        id: 'arthals-resnet20',
        badge: `원조 Bot(Easy) · ${(zsk.p?.avgInferMs ?? 15.5).toFixed(1)}ms 고속`,
        headline: 'Zashiki — 60채널 보드맵 + 117차원 샹텐 벡터',
        summary: `1:3 평균 ${fmtSigned(zsk.h2h, 2)}점, 방총률 ${((zsk.p?.dealInRate ?? 0) * 100).toFixed(1)}%를 기록한 패 효율 중심 모델입니다.`,
        tradeoff: `ResFused 계열과 다른 아키텍처로 수당 ${(zsk.p?.avgInferMs ?? 15.5).toFixed(1)}ms에 동작해 교차 복기 참고 가치가 큽니다.`,
      },
      {
        id: 'mars-transformer-bc',
        badge: '9.8 MB 경량 · 7-헤드 보조 지표',
        headline: 'Mars-BC — 기대 점수와 8점 달성률 동시 산출',
        summary: `9.8 MB 경량 Transformer로 24점 이상 비중 ${((mars.p?.highFan24Rate ?? 0) * 100).toFixed(1)}%와 7개 보조 지표를 함께 출력합니다.`,
        tradeoff: '순수 대국 기력은 상위 8종보다 낮지만, 복기 시 EV와 8점 달성률 확인에 활용하기 좋습니다.',
      },
    ].filter((c) => standingsById.has(c.id));

    return `
      <div class="ar-archetype-grid">
        ${cards
          .map((c) => {
            const s = standingsById.get(c.id)!;
            return `
              <article class="ar-arch-card" style="border-left-color:${esc(s.color)}">
                <div class="ar-arch-top">
                  <span class="ar-arch-badge" style="color:${esc(s.color)}">${esc(c.badge)}</span>
                  <span class="ar-abbr">${esc(s.abbr)}</span>
                </div>
                <h4>${esc(c.headline)}</h4>
                <p class="ar-arch-summary">${esc(c.summary)}</p>
                <p class="ar-arch-tradeoff">${esc(c.tradeoff)}</p>
              </article>
            `;
          })
          .join('')}
      </div>
    `;
  };

  const renderQaSection = (): string => {
    const items = [
      {
        q: 'AI가 추천한 수와 내 수가 다르면 무조건 실수인가요?',
        a: '아닙니다. 마작은 기풍 간 상성이 존재해 같은 국면에서도 모델마다 우선순위가 갈립니다. 단일 모델보다 구조가 다른 2~3개 모델인 KD10, HZL-RLV6, Zashiki를 함께 비교해 공통으로 지적하는 수순부터 점검하는 편이 효과적입니다.',
      },
      {
        q: '왜 일장전 MP, 원점수, Elo, 1:3 상성 순위가 조금씩 다른가요?',
        a: '지표마다 평가 기준이 다릅니다. 일장전 MP는 16국 누적 순위와 4위 회피를, 국당 원점수는 평균 득실을, 1:3 상성은 동일 기풍 3명 상대로의 돌파력을 측정합니다. 한 지표만 보지 않고 함께 비교해야 모델 성향이 보입니다.',
      },
      {
        q: '용도별로 어떤 모델을 고르는 게 좋나요?',
        a: '기본 실시간 코칭과 정밀 복기는 10만국 1위 HZL-RLV6, 안정적인 교차 복기는 HZL-RLV6와 KDens3 조합, 모바일이나 빠른 일괄 복기는 12.6ms 경량 모델 KD10을 추천합니다. 최강 스파링은 HZL-RLV6 · KDens3 · KD10 조합, 후반 하차 수비는 KDens-Fold, 기대 점수와 8점 달성률 보조 지표는 Mars-BC를 함께 활용하세요.',
      },
      {
        q: '데이터의 통계적 정밀도와 한계는 어떻게 되나요?',
        a: '모든 수치는 동일 144장 패산을 4좌석 순환 대국하는 복식 마작 AI 시뮬레이션 결과입니다. 상위 5종 정밀 평가는 100,160국(모델당 3,200 일장전 + 1:3 상성 36,160국)으로 일장전 MP 오차를 ±0.05 MP, 국당 득실 오차를 ±0.21점 수준까지 좁혔습니다. 전체 9종 통합 평가(10,656국)와 함께 비교하면 체급 격차와 최상위권 기풍 차이를 모두 확인할 수 있습니다.',
      },
    ];

    return `
      <div class="ar-qa-list">
        ${items
          .map(
            (item, i) => `
          <details class="ar-qa-item" ${i === 0 ? 'open' : ''}>
            <summary>
              <span>${esc(item.q)}</span>
              <span class="ar-qa-ico">${SVG_CHEVRON}</span>
            </summary>
            <div class="ar-qa-body">${esc(item.a)}</div>
          </details>
        `,
          )
          .join('')}
      </div>
    `;
  };

  const renderFull = () => {
    const top1 = data.standings[0];
    const perModelMatches = top1?.fullMatchCount ?? 0;
    const perModelFfaRounds = top1?.ffaRounds ?? 0;
    const isFinals = activeDataset === 'finals';
    const rawHtmlHref = isFinals ? '/benchmark/ai-arena-finals.html' : '/benchmark/ai-arena-latest.html';

    const datasetSwitchHtml = finalsData
      ? `
        <div class="ar-dataset-switch" role="tablist" aria-label="벤치마크 데이터셋 선택">
          <button type="button" role="tab" aria-selected="${isFinals}" class="ar-ds-btn ${isFinals ? 'is-active' : ''}" data-dataset="finals">
            <span class="ar-ds-title">상위 ${finalsData.standings.length}종 정밀 평가</span>
            <span class="ar-ds-meta">${finalsData.totalRounds.toLocaleString()}국 · 10만국 검증 완료</span>
          </button>
          <button type="button" role="tab" aria-selected="${!isFinals}" class="ar-ds-btn ${!isFinals ? 'is-active' : ''}" data-dataset="league">
            <span class="ar-ds-title">전체 ${leagueData.standings.length}종 통합 평가</span>
            <span class="ar-ds-meta">${leagueData.totalRounds.toLocaleString()}국 · 전체 서열</span>
          </button>
        </div>
      `
      : '';

    container.innerHTML = `
      <div class="ar-page${options?.embedded ? ' is-embedded' : ''}">
        <section class="ar-hero">
          <div class="ar-hero-accent"></div>
          <div class="ar-hero-body">
            ${datasetSwitchHtml}
            <div class="ar-hero-kicker">
              <span class="ar-live-pill">${isFinals ? '상위 5종 10만국 정밀 평가' : '전체 9종 통합 평가'} · ${formatIsoDateKo(data.generatedAt)}</span>
              <span class="ar-run-tag">${data.totalRounds.toLocaleString()}국 복식 검증 완료</span>
            </div>
            <h1>${
              isFinals
                ? `상위 ${data.standings.length}종 정밀 평가 리포트 · ${data.totalRounds.toLocaleString()}국`
                : `작연 ${data.standings.length}종 국표마작 AI 실측 리포트`
            }</h1>
            <p class="ar-hero-lead">
              동일한 144장 패산을 4좌석 순환 대국하는 <strong>${data.totalRounds.toLocaleString()}국 복식 마작</strong> 실측 데이터입니다.
              95% 신뢰구간과 1:3 양방향 상성, 직격 론, 기풍 지표를 투명하게 공개합니다.
            </p>
            <div class="ar-hero-stats">
              <div class="ar-stat-tick">
                <span>총 실측 대국</span>
                <strong>${data.totalRounds.toLocaleString()}국</strong>
                <small>${data.totalBoards.toLocaleString()} 복식 패산</small>
              </div>
              <div class="ar-stat-tick">
                <span>4인 혼합 FFA</span>
                <strong>${data.ffaRounds.toLocaleString()}국</strong>
                <small>${data.ffaFullMatches.toLocaleString()} 가상 일장전</small>
              </div>
              <div class="ar-stat-tick">
                <span>1:3 양방향 상성</span>
                <strong>${data.h2hRounds.toLocaleString()}국</strong>
                <small>${data.standings.length}×${data.standings.length} 전체 매트릭스</small>
              </div>
              <div class="ar-stat-tick is-gold">
                <span>종합 MP 1위</span>
                <strong>${esc(top1?.shortName ?? '-')}</strong>
                <small>${top1 ? `${top1.fullMatchAvgMp.mean.toFixed(2)} MP · 4위율 ${Math.round(top1.fullMatchRankRates[3] * 100)}%` : ''}</small>
              </div>
            </div>
            <div class="ar-hero-actions">
              <button type="button" class="ar-cta-skew" id="ar-go-play"><span>AI 대국 바로 시작</span></button>
              <button type="button" class="ar-btn-sec" id="ar-go-models">모델 보관함 · 설치</button>
              <a class="ar-btn-ghost" href="${rawHtmlHref}" target="_blank" rel="noopener noreferrer">
                원본 HTML 대시보드 ${SVG_EXT}
              </a>
            </div>
          </div>
        </section>

        <section class="ar-section" id="ar-sec-duel">
          <div class="ar-sec-head">
            <h2>${SVG_SWORDS} 1:3 양방향 맞대결 우위 비교 (Head-to-Head Edge)</h2>
            <p>두 모델을 고르면 <strong>A 1명 vs B 3명</strong>과 <strong>B 1명 vs A 3명</strong> 복식전 결과를 나란히 대조해 순수 상성 우위와 직격(론) 비율을 보여줍니다.</p>
          </div>
          <div id="ar-duel-mount">${renderDuelSection()}</div>
        </section>

        <section class="ar-section" id="ar-sec-standings">
          <div class="ar-sec-head">
            <h2>${SVG_TROPHY} 1. 전반적 종합 서열 · 공식 일장전 MP &amp; Plackett-Luce Elo</h2>
            <p>참가 ${data.standings.length}종이 4인 혼합 복식전(모델당 ${perModelMatches.toLocaleString()} 공식 일장전 · ${perModelFfaRounds.toLocaleString()}국)에서 겨룬 결과입니다. 지표별 정렬을 바꿔 MP·원점수·Elo·1:3 상성 차이를 직접 확인하세요.</p>
          </div>
          <div id="ar-standings-mount">${renderStandingsSection()}</div>
        </section>

        <section class="ar-section" id="ar-sec-style">
          <div class="ar-sec-head">
            <h2>${SVG_SCATTER} 2. 플레이 성향 산점도 &amp; 기풍 프로파일</h2>
            <p>각 모델은 단순 강약뿐 아니라 공격·수비·타점·속도 성향이 뚜렷하게 다릅니다. 점을 클릭해 세부 지표를 확인하세요.</p>
          </div>
          <div id="ar-style-mount">${renderScatterAndStyleSection()}</div>
        </section>

        <section class="ar-section" id="ar-sec-matrix">
          <div class="ar-sec-head">
            <h2>${SVG_GRID} 3. ${data.standings.length}×${data.standings.length} 상성 &amp; 직격(론) 히트맵</h2>
            <p>마작 특유의 상성 루프와 "누가 누구에게 론을 가장 많이 따내는지"를 한눈에 확인합니다.</p>
          </div>
          <div id="ar-matrix-mount">${renderMatrixSection()}</div>
        </section>

        <section class="ar-section" id="ar-sec-guide">
          <div class="ar-sec-head">
            <h2>${SVG_BOOK} 4. 모델별 핵심 강점 &amp; 트레이드오프 · Q&amp;A</h2>
            <p>실측 데이터를 바탕으로 각 AI의 뚜렷한 성격과 대가, 그리고 해석 시 유의점을 정리했습니다.</p>
          </div>
          ${renderArchetypeCards()}
          <h3 class="ar-sub-title">자주 묻는 질문 (Q&amp;A · 통계 해석 가이드)</h3>
          ${renderQaSection()}
        </section>
      </div>
    `;

    container.querySelector('#ar-go-play')?.addEventListener('click', () => callbacks.onGoPlay());
    container.querySelector('#ar-go-models')?.addEventListener('click', () => callbacks.onGoModels());
    container.querySelectorAll<HTMLButtonElement>('[data-dataset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.dataset === 'finals' ? 'finals' : 'league';
        if (next !== activeDataset) {
          switchDataset(next);
          renderFull();
        }
      });
    });

    const bindDuelEvents = () => {
      const selA = container.querySelector<HTMLSelectElement>('#ar-duel-a');
      const selB = container.querySelector<HTMLSelectElement>('#ar-duel-b');
      const rerenderDuel = () => {
        const mount = container.querySelector('#ar-duel-mount');
        if (mount) {
          mount.innerHTML = renderDuelSection();
          bindDuelEvents();
        }
      };
      selA?.addEventListener('change', () => {
        duelA = selA.value;
        if (duelA === duelB) {
          duelB = data.standings.find((s) => s.modelId !== duelA)?.modelId ?? duelB;
        }
        rerenderDuel();
      });
      selB?.addEventListener('change', () => {
        duelB = selB.value;
        if (duelB === duelA) {
          duelA = data.standings.find((s) => s.modelId !== duelB)?.modelId ?? duelA;
        }
        rerenderDuel();
      });
      container.querySelector('#ar-duel-swap')?.addEventListener('click', () => {
        const tmp = duelA;
        duelA = duelB;
        duelB = tmp;
        rerenderDuel();
      });
      container.querySelectorAll<HTMLButtonElement>('[data-duel-a]').forEach((btn) => {
        btn.addEventListener('click', () => {
          duelA = btn.dataset.duelA || duelA;
          duelB = btn.dataset.duelB || duelB;
          rerenderDuel();
        });
      });
    };

    const bindStandingsEvents = () => {
      container.querySelectorAll<HTMLButtonElement>('[data-sort]').forEach((btn) => {
        btn.addEventListener('click', () => {
          sortKey = (btn.dataset.sort as SortKey) || 'mp';
          const mount = container.querySelector('#ar-standings-mount');
          if (mount) {
            mount.innerHTML = renderStandingsSection();
            bindStandingsEvents();
          }
        });
      });
    };

    const bindStyleEvents = () => {
      const rerenderStyle = () => {
        const mount = container.querySelector('#ar-style-mount');
        if (mount) {
          mount.innerHTML = renderScatterAndStyleSection();
          bindStyleEvents();
        }
      };
      container.querySelectorAll<HTMLButtonElement>('[data-scatter]').forEach((btn) => {
        btn.addEventListener('click', () => {
          scatterMode = (btn.dataset.scatter as ScatterMode) || 'offense_defense';
          rerenderStyle();
        });
      });
      container.querySelectorAll<HTMLElement | SVGElement>('[data-scatter-id]').forEach((el) => {
        el.addEventListener('click', () => {
          const id = el.getAttribute('data-scatter-id');
          if (id && id !== selectedScatterId) {
            selectedScatterId = id;
            rerenderStyle();
          }
        });
      });
    };

    const bindMatrixEvents = () => {
      container.querySelectorAll<HTMLButtonElement>('[data-matrix]').forEach((btn) => {
        btn.addEventListener('click', () => {
          matrixMode = (btn.dataset.matrix as MatrixMode) || 'dir_1v3';
          const mount = container.querySelector('#ar-matrix-mount');
          if (mount) {
            mount.innerHTML = renderMatrixSection();
            bindMatrixEvents();
          }
        });
      });
      container.querySelectorAll<HTMLElement>('[data-mx-a]').forEach((cell) => {
        cell.addEventListener('click', () => {
          const a = cell.dataset.mxA;
          const b = cell.dataset.mxB;
          if (!a || !b || a === b) return;
          duelA = a;
          duelB = b;
          const mount = container.querySelector('#ar-duel-mount');
          if (mount) {
            mount.innerHTML = renderDuelSection();
            bindDuelEvents();
          }
          container.querySelector('#ar-sec-duel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      });
    };

    bindDuelEvents();
    bindStandingsEvents();
    bindStyleEvents();
    bindMatrixEvents();
  };

  renderFull();

  if (options?.initialSection) {
    const secId =
      options.initialSection === 'style'
        ? '#ar-sec-style'
        : options.initialSection === 'h2h'
          ? '#ar-sec-matrix'
          : options.initialSection === 'duel'
            ? '#ar-sec-duel'
            : '#ar-sec-standings';
    requestAnimationFrame(() => {
      container.querySelector(secId)?.scrollIntoView({ behavior: 'auto', block: 'start' });
    });
  }
}
