/**
 * Report Generator for Local MCR AI Arena (`reportGen.ts`).
 *
 * Emits 3 artifacts into `tools/ai-arena/results/<run-id>/`:
 *  1. `report.md`         — Crisp Markdown standings, 7×7 1:3 matchup table, 7×7 direct Ron matrix, style table
 *  2. `dashboard.html`    — Self-contained interactive HTML dashboard with color-coded heatmaps & Elo error bars
 *  3. `highlights/*.json` — Top high-fan / upset rounds saved in 작연 SavedMatchRecord format for replay
 */

import fs from 'node:fs';
import path from 'node:path';

import {
  ARENA_MODEL_MAP,
  type ArenaSummaryReport,
  type DuplicateBoardResult,
  type HighlightCandidate,
} from './types.ts';

function fmtSign(v: number, digits = 2): string {
  return `${v >= 0 ? '+' : ''}${v.toFixed(digits)}`;
}

function sigStars(p: number): string {
  if (p < 0.001) return '***';
  if (p < 0.01) return '**';
  if (p < 0.05) return '*';
  return '';
}

function escHtml(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderMarkdownReport(report: ArenaSummaryReport): string {
  const orderedIds = report.standings.map((s) => s.modelId);
  const n = orderedIds.length;
  const shortOf = (id: string) => ARENA_MODEL_MAP.get(id)?.shortName ?? id;
  const abbrOf = (id: string) => ARENA_MODEL_MAP.get(id)?.abbr ?? id.slice(0, 3);

  const lines: string[] = [];
  lines.push(`# 작연(雀宴) 고급 이상 ${n}종 MCR AI 로컬 벤치마크 리포트`);
  lines.push('');
  lines.push(`- **Run ID**: \`${report.runId}\``);
  lines.push(`- **생성 시각**: ${report.generatedAt}`);
  lines.push(
    `- **구성**: 프리셋 \`${report.preset}\` · 상성 모드 \`${report.h2hMode}\` · 총 **${report.totalBoards.toLocaleString()}패산 (${report.totalRounds.toLocaleString()}국)** (Stage 1 4인 혼합 ${report.ffaRounds.toLocaleString()}국 + Stage 2 ${report.h2hMode} ${report.h2hRounds.toLocaleString()}국)`,
  );
  lines.push('');

  if (report.insights.length > 0) {
    lines.push('## 핵심 요약');
    lines.push('');
    for (const ins of report.insights) {
      lines.push(`- ${ins}`);
    }
    lines.push('');
  }

  // Section 1: Overall 4-Player Duplicate League Standings (Official MCR 16-Round 4·2·1·0 Table Points + Raw Score)
  lines.push(
    `## 1. 전반적 종합 서열 (Stage 1 · 16국 가상 일장전 공식 \`4·2·1·0\` 표준점수 기준 · 총 ${report.ffaFullMatches} 일장전 / ${report.ffaRounds.toLocaleString()}국)`,
  );
  lines.push('');
  lines.push(
    '| 순위 | AI 모델 | 계급 | 일장전 평균 MP (4·2·1·0, 기준 1.75) | 일장전 1/2/3/4위율 | 일장전 평균 순위 | 일장전 평균 원점수 | 국당 득실 (95% CI) | Plackett-Luce Elo |',
  );
  lines.push('| :-: | :--- | :-: | :-: | :-: | :-: | :-: | :-: | :-: |');
  report.standings.forEach((s, idx) => {
    const ci = s.netPtsPerRound;
    const mp = s.fullMatchAvgMp;
    const mpStr =
      s.fullMatchCount > 0
        ? `**${mp.mean.toFixed(2)} MP**${sigStars(mp.pValue)} [${mp.ciLow.toFixed(2)}~${mp.ciHigh.toFixed(2)}]`
        : '–';
    const rDist =
      s.fullMatchCount > 0
        ? s.fullMatchRankRates.map((x) => `${(x * 100).toFixed(0)}%`).join(' / ')
        : '–';
    const fmAvgR = s.fullMatchCount > 0 ? `${s.fullMatchAvgRank.toFixed(2)}위` : `${s.avgRank.toFixed(2)}위`;
    const fmRaw =
      s.fullMatchCount > 0
        ? `${fmtSign(s.fullMatchRawPts.mean, 1)}점`
        : `${fmtSign(s.expected16RoundPts, 1)}점`;
    lines.push(
      `| **${idx + 1}** | **${s.shortName}** (\`${s.abbr}\`) | ${s.tier} | ${mpStr} | ${rDist} | ${fmAvgR} | ${fmRaw} | **${fmtSign(ci.mean)}**${sigStars(ci.pValue)} [${fmtSign(ci.ciLow)}, ${fmtSign(ci.ciHigh)}] | **${Math.round(s.elo)}** (${Math.round(s.eloCiLow)}~${Math.round(s.eloCiHigh)}) |`,
    );
  });
  lines.push('');
  lines.push(
    '> 국표 룰북 제9조 3.9.2 · 제10조 3.10.1 기준: 4개 복식 패산(16국 · 동남서북 4장풍 완주) = 1 가상 일장전. 1위 4점 · 2위 2점 · 3위 1점 · 4위 0점(동점 균등 분할, 평균 1.75). `*` p<0.05, `**` p<0.01, `***` p<0.001.',
  );
  lines.push('');

  // Section 2: Stage 2 Directed Matchup Matrix (1:3 or 2:2)
  if (report.h2hBoards > 0) {
    const titleSuffix =
      report.h2hMode === '1v3'
        ? '행(A) 1명 vs 열(B) 3명 · A의 국당 득실'
        : '행(A) 2명 vs 열(B) 2명 · A의 국당 득실';
    lines.push(`## 2. ${n}×${n} 상성 매트릭스 (Stage 2 · \`${report.h2hMode}\` — ${titleSuffix})`);
    lines.push('');
    lines.push(`| 행(A) \\ 열(B) | ${orderedIds.map((id) => `**${abbrOf(id)}**`).join(' | ')} | **평균 상성** |`);
    lines.push(`| :--- | ${orderedIds.map(() => ':-:').join(' | ')} | :-: |`);

    for (const rowId of orderedIds) {
      const cells: string[] = [];
      let sum = 0;
      let cnt = 0;
      for (const colId of orderedIds) {
        if (rowId === colId) {
          cells.push('—');
          continue;
        }
        const cell = report.h2hMatrix[`${rowId}::${colId}`];
        if (!cell || cell.boards === 0) {
          cells.push('–');
        } else {
          const stars = sigStars(cell.netPtsPerRound.pValue);
          const mpBit = cell.fullMatchCount > 0 ? ` (${cell.fullMatchAvgMp.mean.toFixed(2)}MP)` : '';
          cells.push(`${fmtSign(cell.netPtsPerRound.mean)}${stars}${mpBit}`);
          sum += cell.netPtsPerRound.mean;
          cnt++;
        }
      }
      const rowAvg = cnt > 0 ? fmtSign(sum / cnt) : '–';
      lines.push(`| **${shortOf(rowId)}** (\`${abbrOf(rowId)}\`) | ${cells.join(' | ')} | **${rowAvg}** |`);
    }
    lines.push('');

    if (report.h2hMode === '1v3') {
      lines.push('### 2-1. 1:3 순수 상성 우위 지수 `(A vs 3B) − (B vs 3A)`');
      lines.push('');
      lines.push(`| 행(A) \\ 열(B) | ${orderedIds.map((id) => `**${abbrOf(id)}**`).join(' | ')} |`);
      lines.push(`| :--- | ${orderedIds.map(() => ':-:').join(' | ')} |`);
      for (const rowId of orderedIds) {
        const cells: string[] = [];
        for (const colId of orderedIds) {
          if (rowId === colId) {
            cells.push('—');
            continue;
          }
          const ab = report.h2hMatrix[`${rowId}::${colId}`];
          const ba = report.h2hMatrix[`${colId}::${rowId}`];
          if (!ab || !ba) cells.push('–');
          else cells.push(fmtSign(ab.netPtsPerRound.mean - ba.netPtsPerRound.mean));
        }
        lines.push(`| **${shortOf(rowId)}** | ${cells.join(' | ')} |`);
      }
      lines.push('');
    }
  }

  // Section 3: Direct Ron Matrix (All Rounds)
  lines.push(`## 3. ${n}×${n} 직격(론) 매트릭스 (행 A가 열 B에게 론으로 따낸 횟수 · 100국당 직격률)`);
  lines.push('');
  lines.push(`| 화료(A) \\ 방총(B) | ${orderedIds.map((id) => `**${abbrOf(id)}**`).join(' | ')} |`);
  lines.push(`| :--- | ${orderedIds.map(() => ':-:').join(' | ')} |`);
  for (const rowId of orderedIds) {
    const cells: string[] = [];
    for (const colId of orderedIds) {
      if (rowId === colId) {
        cells.push('—');
        continue;
      }
      const c = report.directRonMatrix[`${rowId}::${colId}`];
      if (!c || c.sharedRounds === 0) cells.push('–');
      else cells.push(`${c.ronCount}회 (${c.ronPer100Rounds.toFixed(1)}%)`);
    }
    lines.push(`| **${shortOf(rowId)}** | ${cells.join(' | ')} |`);
  }
  lines.push('');

  // Section 4: Playstyle Profiles
  lines.push(`## 4. ${n}종 AI 실전 기풍 프로파일 (전체 국 집계)`);
  lines.push('');
  lines.push(
    '| AI 모델 | 화료율 | 쯔모 비중 | 방총률 | 평균 역점 | 화패포함 타점 | 16점+ | 24점+ | 후로국 비율 | 평균 화료순 | 추론 속도 |',
  );
  lines.push('| :--- | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: |');
  for (const id of orderedIds) {
    const p = report.styleProfiles[id];
    if (!p) continue;
    lines.push(
      `| **${shortOf(id)}** | ${(p.winRate * 100).toFixed(1)}% | ${(p.tsumoShareOfWins * 100).toFixed(0)}% | ${(p.dealInRate * 100).toFixed(1)}% | ${p.avgPureFanOnWin.toFixed(1)}점 | ${p.avgTotalFanOnWin.toFixed(1)}점 | ${(p.highFan16Rate * 100).toFixed(1)}% | ${(p.highFan24Rate * 100).toFixed(1)}% | ${(p.openMeldRoundRate * 100).toFixed(1)}% | ${p.avgWinTurn.toFixed(1)}순 | ${p.avgInferMs.toFixed(1)}ms |`,
    );
  }
  lines.push('');

  return lines.join('\n');
}

function heatBg(val: number, maxAbs = 6): string {
  const norm = Math.max(-1, Math.min(1, val / maxAbs));
  if (norm >= 0) {
    const alpha = (0.08 + norm * 0.44).toFixed(2);
    return `rgba(34, 197, 94, ${alpha})`;
  }
  const alpha = (0.08 + -norm * 0.44).toFixed(2);
  return `rgba(239, 68, 68, ${alpha})`;
}

export function renderHtmlDashboard(report: ArenaSummaryReport): string {
  const ordered = report.standings;
  const orderedIds = ordered.map((s) => s.modelId);
  const shortOf = (id: string) => ARENA_MODEL_MAP.get(id)?.shortName ?? id;
  const abbrOf = (id: string) => ARENA_MODEL_MAP.get(id)?.abbr ?? id.slice(0, 3);
  const colorOf = (id: string) => ARENA_MODEL_MAP.get(id)?.color ?? '#6366f1';

  const minElo = Math.min(...ordered.map((s) => s.eloCiLow), 1400) - 20;
  const maxElo = Math.max(...ordered.map((s) => s.eloCiHigh), 1600) + 20;
  const eloSpan = Math.max(40, maxElo - minElo);

  const eloBarsHtml = ordered
    .map((s, idx) => {
      const leftPct = (((s.eloCiLow - minElo) / eloSpan) * 100).toFixed(1);
      const widthPct = Math.max(1.5, ((s.eloCiHigh - s.eloCiLow) / eloSpan) * 100).toFixed(1);
      const dotPct = (((s.elo - minElo) / eloSpan) * 100).toFixed(1);
      const zeroPct = (((1500 - minElo) / eloSpan) * 100).toFixed(1);
      return `
        <div class="elo-row">
          <div class="elo-lbl">
            <span class="rank-num">#${idx + 1}</span>
            <i class="swatch" style="background:${escHtml(s.color)}"></i>
            <strong>${escHtml(s.shortName)}</strong>
            <span class="elo-val">${Math.round(s.elo)}</span>
          </div>
          <div class="elo-track">
            <span class="elo-ref" style="left:${zeroPct}%"></span>
            <span class="elo-ci" style="left:${leftPct}%;width:${widthPct}%;background:${escHtml(s.color)}"></span>
            <span class="elo-dot" style="left:${dotPct}%;background:${escHtml(s.color)}"></span>
          </div>
          <div class="elo-pts ${s.fullMatchCount > 0 ? (s.fullMatchAvgMp.mean >= 1.75 ? 'pos' : 'neg') : s.netPtsPerRound.mean >= 0 ? 'pos' : 'neg'}">
            ${s.fullMatchCount > 0 ? `<b>${s.fullMatchAvgMp.mean.toFixed(2)} MP</b> <small>(1위 ${(s.fullMatchRankRates[0] * 100).toFixed(0)}% · ${fmtSign(s.fullMatchRawPts.mean, 0)}점/16국)</small>` : `${fmtSign(s.netPtsPerRound.mean)}점/국 <small>(${fmtSign(s.expected16RoundPts, 1)}/16국)</small>`}
          </div>
        </div>
      `;
    })
    .join('');

  const h2hRowsHtml = orderedIds
    .map((rowId) => {
      let sum = 0;
      let cnt = 0;
      const tds = orderedIds
        .map((colId) => {
          if (rowId === colId) return `<td class="diag">—</td>`;
          const c = report.h2hMatrix[`${rowId}::${colId}`];
          if (!c || c.boards === 0) return `<td class="empty">–</td>`;
          sum += c.netPtsPerRound.mean;
          cnt++;
          const st = sigStars(c.netPtsPerRound.pValue);
          const mpLine =
            c.fullMatchCount > 0
              ? `\n16국 일장전 (${c.fullMatchCount}회): 평균 ${c.fullMatchAvgMp.mean.toFixed(2)} MP (기준 1.75, 95% CI [${c.fullMatchAvgMp.ciLow.toFixed(2)}, ${c.fullMatchAvgMp.ciHigh.toFixed(2)}])`
              : '';
          const tip = `${shortOf(rowId)} vs ${shortOf(colId)} (${c.boards}패산 ${c.rounds}국)\n국당 ${fmtSign(c.netPtsPerRound.mean)}점 (95% CI [${fmtSign(c.netPtsPerRound.ciLow)}, ${fmtSign(c.netPtsPerRound.ciHigh)}], p=${c.netPtsPerRound.pValue.toFixed(3)})${mpLine}\n패산 승률 ${(c.boardWinRate * 100).toFixed(1)}% · 평균 ${c.avgRank.toFixed(2)}위`;
          const subCell = c.fullMatchCount > 0 ? `${c.fullMatchAvgMp.mean.toFixed(2)} MP` : `${(c.boardWinRate * 100).toFixed(0)}%`;
          return `<td style="background:${heatBg(c.netPtsPerRound.mean, 5.5)}" title="${escHtml(tip)}"><b>${fmtSign(c.netPtsPerRound.mean)}</b>${st ? `<span class="stars">${st}</span>` : ''}<small>${subCell}</small></td>`;
        })
        .join('');
      const avg = cnt > 0 ? sum / cnt : 0;
      return `<tr><th><i class="swatch" style="background:${escHtml(colorOf(rowId))}"></i>${escHtml(shortOf(rowId))}</th>${tds}<td class="row-avg ${avg >= 0 ? 'pos' : 'neg'}"><b>${cnt > 0 ? fmtSign(avg) : '–'}</b></td></tr>`;
    })
    .join('');

  const ronRowsHtml = orderedIds
    .map((rowId) => {
      const tds = orderedIds
        .map((colId) => {
          if (rowId === colId) return `<td class="diag">—</td>`;
          const c = report.directRonMatrix[`${rowId}::${colId}`];
          const rev = report.directRonMatrix[`${colId}::${rowId}`];
          if (!c || c.sharedRounds === 0) return `<td class="empty">–</td>`;
          const diffRate = c.ronPer100Rounds - (rev?.ronPer100Rounds ?? 0);
          const tip = `${shortOf(rowId)} → ${shortOf(colId)} 직격 론 ${c.ronCount}회 (총 ${c.totalPoints}점, 공유 ${c.sharedRounds}국)\n반대 방향(${shortOf(colId)} → ${shortOf(rowId)}): ${rev?.ronCount ?? 0}회`;
          return `<td style="background:${heatBg(diffRate, 4)}" title="${escHtml(tip)}"><b>${c.ronCount}</b><small>${c.ronPer100Rounds.toFixed(1)}%</small></td>`;
        })
        .join('');
      return `<tr><th><i class="swatch" style="background:${escHtml(colorOf(rowId))}"></i>${escHtml(shortOf(rowId))}</th>${tds}</tr>`;
    })
    .join('');

  const styleRowsHtml = orderedIds
    .map((id) => {
      const p = report.styleProfiles[id];
      if (!p) return '';
      return `
        <tr>
          <th><i class="swatch" style="background:${escHtml(colorOf(id))}"></i>${escHtml(shortOf(id))}</th>
          <td><b>${(p.winRate * 100).toFixed(1)}%</b></td>
          <td>${(p.tsumoShareOfWins * 100).toFixed(0)}%</td>
          <td class="${p.dealInRate <= 0.13 ? 'pos' : p.dealInRate >= 0.18 ? 'neg' : ''}"><b>${(p.dealInRate * 100).toFixed(1)}%</b></td>
          <td><b>${p.avgPureFanOnWin.toFixed(1)}</b></td>
          <td>${p.avgTotalFanOnWin.toFixed(1)}</td>
          <td>${(p.highFan16Rate * 100).toFixed(1)}%</td>
          <td>${(p.highFan24Rate * 100).toFixed(1)}%</td>
          <td>${(p.openMeldRoundRate * 100).toFixed(1)}%</td>
          <td>${p.avgWinTurn.toFixed(1)}순</td>
          <td>${p.avgInferMs.toFixed(1)}ms</td>
        </tr>
      `;
    })
    .join('');

  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>작연 MCR AI 아레나 리포트 · ${escHtml(report.runId)}</title>
<style>
  :root {
    --bg: #0b1120; --card: #111827; --card2: #1e293b; --text: #f1f5f9; --sub: #94a3b8;
    --border: rgba(148,163,184,0.2); --pos: #4ade80; --neg: #f87171;
  }
  [data-theme="light"] {
    --bg: #f8fafc; --card: #ffffff; --card2: #f1f5f9; --text: #0f172a; --sub: #475569;
    --border: rgba(15,23,42,0.12); --pos: #15803d; --neg: #dc2626;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: "Pretendard", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: var(--bg); color: var(--text); padding: 24px 18px 56px; }
  .wrap { max-width: 1180px; margin: 0 auto; display: flex; flex-direction: column; gap: 18px; }
  .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; flex-wrap: wrap; }
  h1 { margin: 0 0 6px; font-size: 22px; letter-spacing: -0.02em; }
  .meta { font-size: 13px; color: var(--sub); }
  .theme-btn { border: 1px solid var(--border); background: var(--card); color: var(--text); padding: 7px 12px; border-radius: 9px; font-weight: 700; cursor: pointer; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 16px; padding: 18px 20px; }
  .card h2 { margin: 0 0 12px; font-size: 16px; letter-spacing: -0.01em; }
  .sub-note { font-size: 12px; color: var(--sub); margin: -6px 0 12px; }
  .insights { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 6px; font-size: 13.5px; line-height: 1.5; }
  .elo-list { display: flex; flex-direction: column; gap: 10px; }
  .elo-row { display: grid; grid-template-columns: 185px minmax(180px, 1fr) 175px; align-items: center; gap: 12px; }
  .elo-lbl { display: flex; align-items: center; gap: 7px; font-size: 13.5px; }
  .rank-num { width: 22px; font-weight: 800; color: var(--sub); }
  .elo-val { margin-left: auto; font-variant-numeric: tabular-nums; font-weight: 800; }
  .elo-track { position: relative; height: 22px; border-radius: 999px; background: var(--card2); border: 1px solid var(--border); }
  .elo-ref { position: absolute; top: 0; bottom: 0; width: 1px; background: var(--sub); opacity: 0.45; }
  .elo-ci { position: absolute; top: 7px; height: 8px; border-radius: 999px; opacity: 0.42; }
  .elo-dot { position: absolute; top: 4px; width: 14px; height: 14px; margin-left: -7px; border-radius: 50%; border: 2px solid var(--card); }
  .elo-pts { text-align: right; font-size: 13px; font-weight: 700; font-variant-numeric: tabular-nums; }
  .elo-pts small { font-weight: 500; color: var(--sub); }
  .pos { color: var(--pos); } .neg { color: var(--neg); }
  .swatch { display: inline-block; width: 9px; height: 9px; border-radius: 3px; flex-shrink: 0; margin-right: 6px; vertical-align: middle; }
  .tbl-wrap { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; font-variant-numeric: tabular-nums; }
  th, td { padding: 8px 7px; border: 1px solid var(--border); text-align: center; white-space: nowrap; }
  tbody th { text-align: left; padding-left: 10px; background: var(--card2); font-weight: 700; }
  thead th { background: var(--card2); font-weight: 800; }
  td.diag { background: rgba(148,163,184,0.08); color: var(--sub); }
  td small { display: block; font-size: 10.5px; opacity: 0.78; margin-top: 2px; }
  .stars { color: #facc15; margin-left: 2px; font-weight: 900; }
  .row-avg { background: var(--card2); }
  @media (max-width: 720px) { .elo-row { grid-template-columns: 1fr; gap: 4px; } .elo-pts { text-align: left; } }
</style>
</head>
<body>
<div class="wrap">
  <div class="head">
    <div>
      <h1>작연(雀宴) 고급 이상 ${orderedIds.length}종 MCR AI 벤치마크 아레나</h1>
      <div class="meta">Run <b>${escHtml(report.runId)}</b> · 프리셋 <b>${escHtml(report.preset)}</b> · 상성 <b>${escHtml(report.h2hMode)}</b> · 총 <b>${report.totalRounds.toLocaleString()}국</b> (${report.totalBoards.toLocaleString()} 복식 패산)</div>
    </div>
    <button class="theme-btn" onclick="document.documentElement.dataset.theme = document.documentElement.dataset.theme==='light'?'dark':'light'">라이트/다크 전환</button>
  </div>

  <section class="card">
    <h2>핵심 인사이트</h2>
    <ul class="insights">${report.insights.map((s) => `<li>${escHtml(s).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')}</li>`).join('')}</ul>
  </section>

  <section class="card">
    <h2>1. 전반적 종합 서열 · 16국 가상 일장전 공식 4·2·1·0 표준점수(MP) &amp; Elo (Stage 1 · ${report.ffaFullMatches} 일장전 / ${report.ffaRounds.toLocaleString()}국)</h2>
    <p class="sub-note">국표 룰북 제9조 3.9.2 · 제10조 3.10.1 기준(1위 4점 · 2위 2점 · 3위 1점 · 4위 0점, 평균 1.75 MP). 가로 막대는 Plackett-Luce Elo 95% 신뢰구간입니다.</p>
    <div class="elo-list">${eloBarsHtml}</div>
  </section>

  ${
    report.h2hBoards > 0
      ? `<section class="card">
    <h2>2. ${orderedIds.length}×${orderedIds.length} 상성 히트맵 (Stage 2 · ${escHtml(report.h2hMode)} · ${report.h2hRounds.toLocaleString()}국)</h2>
    <p class="sub-note">${report.h2hMode === '1v3' ? '각 셀은 <b>행(A) 1명 vs 열(B) 3명</b> 복식전에서의 A 국당 평균 득실과 패산 승률입니다. (마우스 호버로 95% CI·p값 확인)' : '각 셀은 <b>행(A) 2명 vs 열(B) 2명</b> 대각 복식전에서의 A 국당 평균 득실과 패산 승률입니다.'}</p>
    <div class="tbl-wrap">
      <table>
        <thead><tr><th>행(A) \\ 열(B)</th>${orderedIds.map((id) => `<th>${escHtml(abbrOf(id))}</th>`).join('')}<th>평균</th></tr></thead>
        <tbody>${h2hRowsHtml}</tbody>
      </table>
    </div>
  </section>`
      : ''
  }

  <section class="card">
    <h2>3. ${orderedIds.length}×${orderedIds.length} 직격(론) 매트릭스 (행 A가 열 B에게 론으로 따낸 횟수 · 공유 100국당 비율)</h2>
    <p class="sub-note">초록색이 진할수록 반대 방향(B→A)보다 A→B 직격 비율이 높습니다.</p>
    <div class="tbl-wrap">
      <table>
        <thead><tr><th>화료(A) \\ 방총(B)</th>${orderedIds.map((id) => `<th>${escHtml(abbrOf(id))}</th>`).join('')}</tr></thead>
        <tbody>${ronRowsHtml}</tbody>
      </table>
    </div>
  </section>

  <section class="card">
    <h2>4. ${orderedIds.length}종 AI 실전 기풍 프로파일 (전체 ${report.totalRounds.toLocaleString()}국 집계)</h2>
    <div class="tbl-wrap">
      <table>
        <thead><tr><th>AI 모델</th><th>화료율</th><th>쯔모 비중</th><th>방총률</th><th>평균 역점</th><th>화패포함</th><th>16점+</th><th>24점+</th><th>후로국률</th><th>평균 화료순</th><th>추론속도</th></tr></thead>
        <tbody>${styleRowsHtml}</tbody>
      </table>
    </div>
  </section>
</div>
</body>
</html>`;
}

export function writeArenaArtifacts(
  outDir: string,
  report: ArenaSummaryReport,
  boards: readonly DuplicateBoardResult[],
): { mdPath: string; htmlPath: string; jsonPath: string; highlightCount: number } {
  fs.mkdirSync(outDir, { recursive: true });
  const mdPath = path.join(outDir, 'report.md');
  const htmlPath = path.join(outDir, 'dashboard.html');
  const jsonPath = path.join(outDir, 'summary.json');

  const writeAtomic = (target: string, content: string) => {
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, target);
  };
  writeAtomic(mdPath, renderMarkdownReport(report));
  writeAtomic(htmlPath, renderHtmlDashboard(report));
  writeAtomic(jsonPath, JSON.stringify(report, null, 2));

  // Export up to 12 best highlights (top high-fan & upsets) as 작연 SavedMatchRecord JSON
  const highlights: HighlightCandidate[] = [];
  for (const b of boards) {
    if (b.highlight) highlights.push(b.highlight);
  }
  highlights.sort((a, b) => b.totalPointsWithFlowers - a.totalPointsWithFlowers);
  const topHighlights = highlights.slice(0, 12);

  if (topHighlights.length > 0) {
    const hlDir = path.join(outDir, 'highlights');
    fs.mkdirSync(hlDir, { recursive: true });
    topHighlights.forEach((hl, i) => {
      const safeWin = (ARENA_MODEL_MAP.get(hl.winnerModelId)?.abbr ?? 'AI').replace(/[^A-Za-z0-9]/g, '');
      const fname = `${String(i + 1).padStart(2, '0')}_${hl.tag}_${safeWin}_${hl.totalPointsWithFlowers}pt_${hl.boardId}.json`;
      const savedMatchCompat = {
        id: `arena-${report.runId}-${hl.boardId}-r${hl.rotationIdx}`,
        savedAt: Date.now(),
        matchLength: 'one_round',
        players: [0, 1, 2, 3].map((p) => {
          const mid = hl.seatModels[p];
          return {
            playerIdx: p,
            name: ARENA_MODEL_MAP.get(mid)?.shortName ?? mid,
            isHuman: false,
            aiModelId: mid,
            voiceId: 'zundamon',
          };
        }),
        finalScores: hl.roundRecord.settlement.scoresAfter,
        rounds: [hl.roundRecord],
        botzoneJsonl: JSON.stringify({
          title: hl.title,
          stage: hl.stage,
          boardId: hl.boardId,
          events: hl.botzoneEvents,
        }),
      };
      fs.writeFileSync(path.join(hlDir, fname), JSON.stringify(savedMatchCompat, null, 2), 'utf8');
    });
  }

  return { mdPath, htmlPath, jsonPath, highlightCount: topHighlights.length };
}
