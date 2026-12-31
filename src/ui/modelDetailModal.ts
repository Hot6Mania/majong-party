/**
 * Reusable Detailed AI Model Info Modal (`modelDetailModal.ts`).
 * Lets users inspect in-depth explanations (기풍, 핵심 강점, 아키텍처/학습, 추천 용도, 주의사항)
 * and switch between all catalog models from Lobby, Models Vault, or Paipu Review.
 */

import {
  MCR_MODEL_CATALOG,
  MCR_MODEL_MAP,
  type McrModelCatalogEntry,
} from '../storage/mcrModelCatalog.ts';

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function openModelDetailModal(initialModelId: string): void {
  document.getElementById('mp-model-detail-modal')?.remove();

  let currentId = MCR_MODEL_MAP.has(initialModelId)
    ? initialModelId
    : MCR_MODEL_CATALOG[0].id;

  const overlay = document.createElement('div');
  overlay.id = 'mp-model-detail-modal';
  overlay.className = 'mp-modal-backdrop mp-model-detail-backdrop';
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

        <div class="mdm-body">
          <div class="mdm-hero">
            <div class="mdm-style-tag">${esc(entry.styleTag)}</div>
            <p class="mdm-friendly">${esc(entry.friendlyDesc)}</p>
            <div class="mdm-badges">
              <span class="mdm-chip ${isNeural ? 'is-ok' : 'is-warn'}">${isNeural ? '딥러닝 ONNX · 코칭/복기 가능' : entry.engine === 'heuristic' ? '규칙 기반 · 연습 대국 전용' : '외부 파이썬 브리지'}</span>
              ${entry.id === 'mars-transformer-ppo' ? '<span class="mdm-chip is-accent">EV · 방총률 · 8점 달성률 지원</span>' : ''}
              <span class="mdm-chip">라이선스: ${esc(entry.license)}</span>
            </div>
          </div>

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
            <h4>모델 구조 · 학습 방식</h4>
            <p>${esc(g.architecture)}</p>
            <div class="mdm-tech-line">
              <b>기술 사양</b>
              <span>${esc(entry.techSpec)}</span>
            </div>
            <div class="mdm-repo-line">출처: <code>${esc(entry.sourceRepo)}</code></div>
          </div>

          ${
            g.caveats
              ? `<div class="mdm-caveat"><strong>참고</strong><span>${esc(g.caveats)}</span></div>`
              : ''
          }
        </div>

        <div class="mdm-foot">
          <button type="button" class="mp-btn mp-btn-primary mp-btn-sm" id="mdm-ok-btn">닫기</button>
        </div>
      </div>
    `;

    overlay.querySelector('#mdm-close-btn')?.addEventListener('click', close);
    overlay.querySelector('#mdm-ok-btn')?.addEventListener('click', close);
    overlay.querySelectorAll<HTMLButtonElement>('[data-mdm-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextId = btn.dataset.mdmId;
        if (nextId && nextId !== currentId) {
          currentId = nextId;
          renderModal();
        }
      });
    });
  };

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });

  renderModal();
  document.body.appendChild(overlay);
}
