/**
 * Reusable Detailed AI Model Info Modal (`modelDetailModal.ts`).
 *
 * Uses `.mp-modal-overlay` (the app's real fixed backdrop class!) and provides
 * two clean tabs per model:
 *  - `쉬운 설명`: Toss-style plain Korean guide (기풍, 핵심 강점, 추천 활용, 참고)
 *  - `심층 아키텍처 · 레포 분석`: Deep engineering & upstream repository report
 *    (input tensors, backbone layers, training pipeline, ONNX quantization, repo link)
 */

import { openBenchmarkReportModal } from './benchmarkReportModal.ts';
import {
  MCR_MODEL_CATALOG,
  MCR_MODEL_MAP,
  type McrModelCatalogEntry,
} from '../storage/mcrModelCatalog.ts';

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function openModelDetailModal(
  initialModelId: string,
  options?: { initialTab?: 'easy' | 'deep' },
): void {
  document.getElementById('mp-model-detail-modal')?.remove();

  let currentId = MCR_MODEL_MAP.has(initialModelId)
    ? initialModelId
    : MCR_MODEL_CATALOG[0].id;
  let activeTab: 'easy' | 'deep' = options?.initialTab ?? 'easy';

  const overlay = document.createElement('div');
  overlay.id = 'mp-model-detail-modal';
  overlay.className = 'mp-modal-overlay mp-model-detail-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'AI 모델 상세 안내');

  const close = () => {
    window.removeEventListener('keydown', onKey);
    overlay.remove();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };
  window.addEventListener('keydown', onKey);

  const renderModal = () => {
    const prevSwitcher = overlay.querySelector<HTMLElement>('.mdm-switcher');
    const prevScrollLeft = prevSwitcher ? prevSwitcher.scrollLeft : 0;
    const entry: McrModelCatalogEntry =
      MCR_MODEL_MAP.get(currentId) ?? MCR_MODEL_CATALOG[0];
    const g = entry.detailedGuide;

    const switcherHtml = MCR_MODEL_CATALOG.map(
      (m) => `
        <button type="button" class="mdm-tab ${m.id === entry.id ? 'is-active' : ''}" data-mdm-id="${esc(m.id)}" style="--mdm-col:${esc(m.accentColor)}">
          <span class="mdm-dot"></span>
          <span>${esc(m.shortName)}</span>
        </button>
      `,
    ).join('');

    const isNeural = entry.engine !== 'heuristic' && entry.engine !== 'botzone_bridge';

    const bm = entry.benchmarkStats;
    const isTop5Finals = entry.tier === '최상급';
    const benchmarkHtml = bm
      ? `
      <div class="mdm-section mdm-bench-card">
        <div class="mdm-sec-head">
          <h4>${isTop5Finals ? '상위 5종 10만국 정밀 평가 실측 성적표' : '전체 9종 통합 평가 실측 성적표'}</h4>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <span class="mdm-chip is-accent">${isTop5Finals ? `상위 5종 10만국 #${bm.rank}` : `9종 통합 #${bm.rank}`} · 일장전 ${bm.avgMp.toFixed(2)} MP</span>
            <button type="button" class="mp-btn mp-btn-xs" id="mdm-open-full-bench">전체 실측표 · 상성 보기 ↗</button>
          </div>
        </div>
        <div class="mdm-bench-grid">
          <div class="mdm-bench-cell"><span>일장전 평균 MP</span><strong class="${bm.avgMp >= 1.75 ? 'is-pos' : 'is-neg'}">${bm.avgMp.toFixed(2)}</strong><small>4·2·1·0 기준 1.75</small></div>
          <div class="mdm-bench-cell"><span>Plackett-Luce Elo</span><strong>${bm.elo}</strong><small>1위율 ${bm.firstRatePct}%</small></div>
          <div class="mdm-bench-cell"><span>화료율 / 방총률</span><strong>${bm.winRatePct.toFixed(1)}% / ${bm.dealInRatePct.toFixed(1)}%</strong><small>평균 역점 ${bm.avgPureFan.toFixed(1)}점</small></div>
          <div class="mdm-bench-cell"><span>후로국 / 1:3 상성</span><strong>${bm.meldRatePct.toFixed(1)}%</strong><small class="${bm.h2h1v3AvgPts >= 0 ? 'is-pos' : 'is-neg'}">1:3 ${bm.h2h1v3AvgPts >= 0 ? `+${bm.h2h1v3AvgPts.toFixed(2)}` : bm.h2h1v3AvgPts.toFixed(2)}점/국</small></div>
        </div>
      </div>`
      : '';

    const easyTabHtml = `
      <div class="mdm-hero">
        <div class="mdm-style-tag">${esc(entry.styleTag)}</div>
        <p class="mdm-friendly">${esc(entry.friendlyDesc)}</p>
        <div class="mdm-badges">
          <span class="mdm-chip ${isNeural ? 'is-ok' : 'is-warn'}">${isNeural ? '딥러닝 ONNX · 코칭/복기 가능' : entry.engine === 'heuristic' ? '규칙 기반 · 연습 대국 전용' : '외부 파이썬 브리지'}</span>
          ${entry.id === 'mars-transformer-bc' ? '<span class="mdm-chip is-accent">EV · 방총률 · 8점 달성률 지원</span>' : ''}
          <span class="mdm-chip">라이선스: ${esc(entry.license)}</span>
        </div>
      </div>

      ${benchmarkHtml}

      <div class="mdm-section">
        <h4>핵심 강점</h4>
        <ul class="mdm-list">
          ${g.strengths.map((st) => `<li>${esc(st)}</li>`).join('')}
        </ul>
      </div>

      <div class="mdm-grid-2">
        <div class="mdm-section">
          <h4>대국 기풍</h4>
          <p>${esc(g.playstyle)}</p>
        </div>
        <div class="mdm-section">
          <h4>추천 활용</h4>
          <p>${esc(g.bestFor)}</p>
        </div>
      </div>

      <div class="mdm-section">
        <h4>모델 구조 요약</h4>
        <p>${esc(g.architecture)}</p>
      </div>

      ${
        g.caveats
          ? `<div class="mdm-caveat"><strong>참고</strong><span>${esc(g.caveats)}</span></div>`
          : ''
      }
    `;

    const deepSpecs = g.deepSpecs ?? [];
    const repoNotes = g.repoNotes ?? [];
    const deepTabHtml = `
      <div class="mdm-section">
        <div class="mdm-sec-head">
          <h4>기술 사양 · 텐서 구조</h4>
          ${
            g.sourceUrl
              ? `<a class="mdm-ext-link" href="${esc(g.sourceUrl)}" target="_blank" rel="noopener noreferrer">원본 레포지토리 열기 ↗</a>`
              : ''
          }
        </div>
        <div class="mdm-spec-table">
          ${deepSpecs
            .map(
              (row) => `
            <div class="mdm-spec-row">
              <span class="mdm-spec-k">${esc(row.label)}</span>
              <span class="mdm-spec-v">${esc(row.value)}</span>
            </div>`,
            )
            .join('')}
          <div class="mdm-spec-row">
            <span class="mdm-spec-k">핵심 요약</span>
            <span class="mdm-spec-v">${esc(entry.techSpec)}</span>
          </div>
          <div class="mdm-spec-row">
            <span class="mdm-spec-k">출처 / 라이선스</span>
            <span class="mdm-spec-v"><code>${esc(entry.sourceRepo)}</code> · ${esc(entry.license)}</span>
          </div>
          ${
            entry.localFiles.length > 0
              ? `<div class="mdm-spec-row">
                  <span class="mdm-spec-k">모델 파일</span>
                  <span class="mdm-spec-v"><code>${esc(entry.localFiles.join(', '))}</code> (${esc(entry.sizeLabel)})</span>
                </div>`
              : ''
          }
        </div>
      </div>

      ${
        repoNotes.length > 0
          ? `<div class="mdm-section">
              <h4>원본 레포 · 학습 파이프라인 심층 분석</h4>
              <ul class="mdm-list">
                ${repoNotes.map((n) => `<li>${esc(n)}</li>`).join('')}
              </ul>
            </div>`
          : ''
      }

      <div class="mdm-section">
        <h4>아키텍처 해설</h4>
        <p>${esc(g.architecture)}</p>
      </div>
    `;

    overlay.innerHTML = `
      <div class="mp-modal mp-model-detail-dialog" style="--mdm-col:${esc(entry.accentColor)}">
        <div class="mp-modal-head mdm-head">
          <div class="mdm-title-wrap">
            <span class="mdm-tier">${esc(entry.tier)}</span>
            <h3>${esc(entry.name)}</h3>
            <span class="mdm-size">${esc(entry.sizeLabel)}</span>
          </div>
          <button type="button" class="mp-icon-btn" id="mdm-close-btn" aria-label="닫기">✕</button>
        </div>

        <div class="mdm-switcher" role="tablist" aria-label="AI 모델 전환">${switcherHtml}</div>

        <div class="mdm-mode-tabs" role="tablist" aria-label="설명 보기 깊이">
          <button type="button" class="mdm-mode-btn ${activeTab === 'easy' ? 'is-active' : ''}" data-mdm-tab="easy">쉬운 설명 (요약 · 기풍)</button>
          <button type="button" class="mdm-mode-btn ${activeTab === 'deep' ? 'is-active' : ''}" data-mdm-tab="deep">심층 기술 · 레포 분석</button>
        </div>

        <div class="mdm-body">
          ${activeTab === 'easy' ? easyTabHtml : deepTabHtml}
        </div>

        <div class="mdm-foot">
          ${
            activeTab === 'easy'
              ? `<button type="button" class="mp-btn mp-btn-sm" id="mdm-jump-deep">심층 기술 · 레포 분석 보기 →</button>`
              : `<button type="button" class="mp-btn mp-btn-sm" id="mdm-jump-easy">← 쉬운 설명으로</button>`
          }
          <button type="button" class="mp-btn mp-btn-primary mp-btn-sm" id="mdm-ok-btn">닫기</button>
        </div>
      </div>
    `;

    overlay.querySelector('#mdm-close-btn')?.addEventListener('click', close);
    overlay.querySelector('#mdm-open-full-bench')?.addEventListener('click', () => {
      openBenchmarkReportModal('standings');
    });
    overlay.querySelector('#mdm-ok-btn')?.addEventListener('click', close);
    overlay.querySelector('#mdm-jump-deep')?.addEventListener('click', () => {
      activeTab = 'deep';
      renderModal();
    });
    overlay.querySelector('#mdm-jump-easy')?.addEventListener('click', () => {
      activeTab = 'easy';
      renderModal();
    });
    overlay.querySelectorAll<HTMLButtonElement>('[data-mdm-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const t = btn.dataset.mdmTab === 'deep' ? 'deep' : 'easy';
        if (t !== activeTab) {
          activeTab = t;
          renderModal();
        }
      });
    });
    overlay.querySelectorAll<HTMLButtonElement>('[data-mdm-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextId = btn.dataset.mdmId;
        if (nextId && nextId !== currentId) {
          currentId = nextId;
          renderModal();
        }
      });
    });

    // Preserve horizontal scroll position of model switcher & keep active pill smoothly in view
    const nextSwitcher = overlay.querySelector<HTMLElement>('.mdm-switcher');
    if (nextSwitcher) {
      nextSwitcher.scrollLeft = prevScrollLeft;
      const activeTabEl = nextSwitcher.querySelector<HTMLElement>('.mdm-tab.is-active');
      if (activeTabEl) {
        const swRect = nextSwitcher.getBoundingClientRect();
        const tabRect = activeTabEl.getBoundingClientRect();
        if (tabRect.left < swRect.left) {
          nextSwitcher.scrollLeft -= swRect.left - tabRect.left + 8;
        } else if (tabRect.right > swRect.right) {
          nextSwitcher.scrollLeft += tabRect.right - swRect.right + 8;
        }
      }
    }
  };

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });

  renderModal();
  document.body.appendChild(overlay);
}
