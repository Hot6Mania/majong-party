/**
 * Real AI Benchmark Data Viewer (`benchmarkReportModal.ts`).
 *
 * Loads the latest duplicate-deal MCR benchmark dataset
 * (`/benchmark/ai-arena-latest.json` + full interactive `/benchmark/ai-arena-latest.html`).
 */

interface CiStat {
  mean: number;
  se: number;
  ciLow: number;
  ciHigh: number;
  pValue?: number;
  n: number;
}

interface BenchmarkStanding {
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

interface StyleProfile {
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

interface H2HCell {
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

interface BenchmarkSummary {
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
  standings: BenchmarkStanding[];
  h2hMatrix: Record<string, H2HCell>;
  styleProfiles: Record<string, StyleProfile>;
  insights: string[];
}

let cachedSummary: BenchmarkSummary | null = null;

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

function renderInsightLine(raw: string): string {
  return esc(raw).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
}

type BenchTab = 'standings' | 'style' | 'h2h' | 'dashboard';

export function openBenchmarkReportModal(initialTab: BenchTab = 'standings'): void {
  document.getElementById('mp-benchmark-modal')?.remove();

  const overlay = document.createElement('div');
  overlay.id = 'mp-benchmark-modal';
  overlay.className = 'mp-modal-overlay bm-modal-overlay';

  let activeTab: BenchTab = initialTab;
  let data: BenchmarkSummary | null = cachedSummary;
  let loading = !data;
  let errorMsg = '';

  const close = () => {
    window.removeEventListener('keydown', onKey);
    overlay.remove();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };
  window.addEventListener('keydown', onKey);

  const renderBody = (): string => {
    if (loading) {
      return `<div class="oms-loading">실측 AI 벤치마크 데이터를 불러오고 있어요…</div>`;
    }
    if (errorMsg || !data) {
      return `<div class="oms-empty">${esc(errorMsg || '실측 벤치마크 데이터를 불러오지 못했어요.')}</div>`;
    }

    const d = data;
    const order = d.standings;

    if (activeTab === 'standings') {
      return `
        <div class="bm-meta-strip">
          <span><b>${d.totalRounds.toLocaleString()}국</b> 복식 리그 실측 (${d.totalBoards.toLocaleString()}보드)</span>
          <span>4인 혼합 FFA ${d.ffaRounds.toLocaleString()}국 · 1:3 상성 ${d.h2hRounds.toLocaleString()}국</span>
          <span>일장전(16국) ${d.ffaFullMatches + d.h2hFullMatches}판 · 4·2·1·0 MP 기준 1.75</span>
        </div>

        <div class="bm-scroll-hint">← 좌우로 밀어 전체 지표를 확인하세요 →</div>
        <div class="bm-table-wrap">
          <table class="bm-table">
            <thead>
              <tr>
                <th>순위</th>
                <th>AI 모델</th>
                <th>일장전 MP (95% CI)</th>
                <th>1위 / 4위율</th>
                <th>Elo (95% CI)</th>
                <th>국당 순득점 (95% CI)</th>
                <th>일장전 기대점</th>
              </tr>
            </thead>
            <tbody>
              ${order
                .map((s, idx) => {
                  const mpCls = s.fullMatchAvgMp.mean >= 1.75 ? 'is-pos' : 'is-neg';
                  const ptsCls = s.netPtsPerRound.mean >= 0 ? 'is-pos' : 'is-neg';
                  return `<tr>
                    <td><span class="bm-rank r-${idx < 3 ? idx + 1 : 'n'}">${idx + 1}위</span></td>
                    <td>
                      <div class="bm-model-cell">
                        <span class="bm-dot" style="background:${esc(s.color)}"></span>
                        <strong>${esc(s.shortName)}</strong>
                        <small>${esc(s.name)}</small>
                      </div>
                    </td>
                    <td>
                      <b class="${mpCls}">${s.fullMatchAvgMp.mean.toFixed(2)} MP</b>
                      <small class="bm-ci">[${s.fullMatchAvgMp.ciLow.toFixed(2)}, ${s.fullMatchAvgMp.ciHigh.toFixed(2)}]</small>
                    </td>
                    <td>
                      <b>${(s.fullMatchRankRates[0] * 100).toFixed(1)}%</b> / <span class="bm-muted">${(s.fullMatchRankRates[3] * 100).toFixed(1)}%</span>
                    </td>
                    <td>
                      <b>${Math.round(s.elo)}</b>
                      <small class="bm-ci">[${Math.round(s.eloCiLow)}, ${Math.round(s.eloCiHigh)}]</small>
                    </td>
                    <td>
                      <b class="${ptsCls}">${fmtSigned(s.netPtsPerRound.mean, 2)}점</b>
                      <small class="bm-ci">[${fmtSigned(s.netPtsPerRound.ciLow, 2)}, ${fmtSigned(s.netPtsPerRound.ciHigh, 2)}]</small>
                    </td>
                    <td><b class="${ptsCls}">${fmtSigned(s.expected16RoundPts, 1)}점</b></td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>

        <div class="bm-insights-card">
          <h4>핵심 실측 인사이트</h4>
          <ul>
            ${d.insights.map((line) => `<li>${renderInsightLine(line)}</li>`).join('')}
          </ul>
        </div>
      `;
    }

    if (activeTab === 'style') {
      return `
        <div class="bm-meta-strip">
          <span>각 모델별 실전 복식 로그 기반 기풍 · 화료·방총·후로·추론 속도 비교</span>
        </div>
        <div class="bm-scroll-hint">← 좌우로 밀어 전체 지표를 확인하세요 →</div>
        <div class="bm-table-wrap">
          <table class="bm-table">
            <thead>
              <tr>
                <th>모델</th>
                <th>화료율</th>
                <th>방총률</th>
                <th>쯔모 비율</th>
                <th>후로국 비율</th>
                <th>평균 역점 (화패포함)</th>
                <th>16점+ / 24점+</th>
                <th>평균 화료순</th>
                <th>평균 추론</th>
              </tr>
            </thead>
            <tbody>
              ${order
                .map((s) => {
                  const p = d.styleProfiles[s.modelId];
                  if (!p) return '';
                  return `<tr>
                    <td>
                      <div class="bm-model-cell">
                        <span class="bm-dot" style="background:${esc(s.color)}"></span>
                        <strong>${esc(s.shortName)}</strong>
                      </div>
                    </td>
                    <td><b class="is-gold">${(p.winRate * 100).toFixed(1)}%</b></td>
                    <td><b class="is-neg">${(p.dealInRate * 100).toFixed(1)}%</b></td>
                    <td>${(p.tsumoShareOfWins * 100).toFixed(1)}%</td>
                    <td>${(p.openMeldRoundRate * 100).toFixed(1)}%</td>
                    <td><b>${p.avgPureFanOnWin.toFixed(1)}점</b> <small class="bm-ci">(${p.avgTotalFanOnWin.toFixed(1)})</small></td>
                    <td>${(p.highFan16Rate * 100).toFixed(1)}% / ${(p.highFan24Rate * 100).toFixed(1)}%</td>
                    <td>${p.avgWinTurn.toFixed(2)}순</td>
                    <td>${p.avgInferMs.toFixed(1)}ms</td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      `;
    }

    if (activeTab === 'h2h') {
      return `
        <div class="bm-meta-strip">
          <span><b>1:3 상성 매트릭스</b> — 행(Row) 모델 1명 vs 열(Column) 모델 3명 복식전 국당 순득점</span>
        </div>
        <div class="bm-scroll-hint">← 좌우로 밀어 전체 지표를 확인하세요 →</div>
        <div class="bm-table-wrap">
          <table class="bm-table bm-h2h-table">
            <thead>
              <tr>
                <th>1인 \\ 3인 상대</th>
                ${order.map((c) => `<th><span class="bm-dot" style="background:${esc(c.color)}"></span>${esc(c.shortName)}</th>`).join('')}
              </tr>
            </thead>
            <tbody>
              ${order
                .map((row) => {
                  return `<tr>
                    <th><span class="bm-dot" style="background:${esc(row.color)}"></span>${esc(row.shortName)}</th>
                    ${order
                      .map((col) => {
                        if (row.modelId === col.modelId) {
                          return `<td class="bm-h2h-self">—</td>`;
                        }
                        const cell = d.h2hMatrix[`${row.modelId}::${col.modelId}`];
                        if (!cell) return `<td>-</td>`;
                        const v = cell.netPtsPerRound.mean;
                        const strength = Math.min(0.45, Math.abs(v) / 14);
                        const bg =
                          v > 0.25
                            ? `rgba(16, 185, 129, ${strength.toFixed(2)})`
                            : v < -0.25
                              ? `rgba(239, 68, 68, ${strength.toFixed(2)})`
                              : 'transparent';
                        return `<td style="background:${bg}" title="${esc(row.shortName)} vs ${esc(col.shortName)}×3: 국당 ${fmtSigned(v, 2)}점 · 보드 승률 ${(cell.boardWinRate * 100).toFixed(1)}% · 일장전 ${cell.fullMatchAvgMp.mean.toFixed(2)} MP">
                          <b class="${v >= 0 ? 'is-pos' : 'is-neg'}">${fmtSigned(v, 2)}</b>
                          <small class="bm-ci">${(cell.boardWinRate * 100).toFixed(0)}%</small>
                        </td>`;
                      })
                      .join('')}
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      `;
    }

    return `
      <div class="bm-meta-strip" style="justify-content:space-between">
        <span>원본 AI Arena HTML 대시보드 (<code>${esc(d.runId)}</code>)</span>
        <a class="mp-btn mp-btn-xs mp-btn-primary" href="/benchmark/ai-arena-latest.html" target="_blank" rel="noopener noreferrer">새 탭에서 크게 열기 ↗</a>
      </div>
      <iframe class="bm-iframe" src="/benchmark/ai-arena-latest.html" title="AI Arena 실측 대시보드"></iframe>
    `;
  };

  const renderModal = () => {
    const modelCnt = data?.standings.length ?? 9;
    const roundCnt = data ? `${data.totalRounds.toLocaleString()}국` : '10,656국';
    overlay.innerHTML = `
      <div class="mp-modal bm-modal" role="dialog" aria-modal="true" aria-label="AI 실측 벤치마크 데이터">
        <div class="mp-modal-head oms-modal-head bm-modal-head">
          <div>
            <h3>딥러닝 AI ${modelCnt}종 · ${roundCnt} 복식 리그 실측 데이터</h3>
            <small class="mp-sub">동일 패산 4좌석 순환 복식 벤치마크 · 공식 MCR 4·2·1·0 표준점수(MP) & Plackett-Luce Elo</small>
          </div>
          <div style="display:flex;align-items:center;gap:8px">
            <a class="mp-btn mp-btn-xs mp-btn-primary" href="/arena">전체 분석 페이지 ↗</a>
            <a class="mp-btn mp-btn-xs" href="/benchmark/ai-arena-latest.html" target="_blank" rel="noopener noreferrer">원본 HTML ↗</a>
            <button type="button" class="mp-icon-btn" id="bm-modal-close" aria-label="닫기">×</button>
          </div>
        </div>
        <div class="bm-tabs">
          <button type="button" class="bm-tab-btn ${activeTab === 'standings' ? 'is-active' : ''}" data-bm-tab="standings">종합 서열표 (MP · Elo)</button>
          <button type="button" class="bm-tab-btn ${activeTab === 'style' ? 'is-active' : ''}" data-bm-tab="style">기풍 · 스타일 비교</button>
          <button type="button" class="bm-tab-btn ${activeTab === 'h2h' ? 'is-active' : ''}" data-bm-tab="h2h">1:3 상성 매트릭스</button>
          <button type="button" class="bm-tab-btn ${activeTab === 'dashboard' ? 'is-active' : ''}" data-bm-tab="dashboard">전체 HTML 대시보드</button>
        </div>
        <div class="mp-modal-body bm-modal-body">${renderBody()}</div>
      </div>
    `;

    overlay.querySelector('#bm-modal-close')?.addEventListener('click', close);
    overlay.querySelectorAll<HTMLButtonElement>('[data-bm-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.bmTab as BenchTab;
        renderModal();
      });
    });
  };

  overlay.addEventListener('click', (ev) => {
    if (ev.target === overlay) close();
  });

  document.body.appendChild(overlay);
  renderModal();

  if (!data) {
    void fetch('/benchmark/ai-arena-latest.json')
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<BenchmarkSummary>;
      })
      .then((json) => {
        cachedSummary = json;
        data = json;
        loading = false;
        if (overlay.isConnected) renderModal();
      })
      .catch(() => {
        loading = false;
        errorMsg = '실측 벤치마크 JSON을 불러오지 못했어요.';
        if (overlay.isConnected) renderModal();
      });
  }
}
