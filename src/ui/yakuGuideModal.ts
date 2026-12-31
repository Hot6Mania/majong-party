/**
 * Interactive 81-Fan MCR Yaku Guide Modal (점수대별 필터 · 검색 · 설명).
 */

import { YAKU_CATALOG } from '../mcr/yakuCatalog.ts';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const POINT_GROUPS = [88, 64, 48, 32, 24, 16, 12, 8, 6, 4, 2, 1];

export function openYakuGuideModal(opts?: { onClose?: () => void }): void {
  const existing = document.getElementById('mcr-yaku-modal');
  if (existing) existing.remove();

  let selectedPts: number | 'all' = 'all';
  let query = '';

  const overlay = document.createElement('div');
  overlay.id = 'mcr-yaku-modal';
  overlay.className = 'mp-modal-overlay';

  const renderContent = () => {
    const q = query.trim().toLowerCase();
    const filtered = YAKU_CATALOG.filter((y) => {
      if (selectedPts !== 'all' && y.points !== selectedPts) return false;
      if (!q) return true;
      return (
        y.nameKo.toLowerCase().includes(q) ||
        y.nameZh.toLowerCase().includes(q) ||
        y.nameEn.toLowerCase().includes(q) ||
        y.descKo.toLowerCase().includes(q)
      );
    });

    const listEl = overlay.querySelector<HTMLElement>('.yk-list');
    if (listEl) {
      listEl.innerHTML =
        filtered.length === 0
          ? `<div class="mp-empty">검색 결과가 없습니다.</div>`
          : filtered
              .map(
                (y) => `
              <div class="yk-card">
                <div class="yk-pts pts-${y.points >= 24 ? 'high' : y.points >= 8 ? 'mid' : 'low'}">${y.points}점</div>
                <div class="yk-body">
                  <div class="yk-title">
                    <strong>${esc(y.nameKo)}</strong>
                    <span class="yk-zh">${esc(y.nameZh)}</span>
                    <span class="yk-en">${esc(y.nameEn)}</span>
                  </div>
                  <div class="yk-desc">${esc(y.descKo)}</div>
                </div>
              </div>`,
              )
              .join('');
    }
    overlay.querySelectorAll<HTMLButtonElement>('.yk-chip').forEach((btn) => {
      const val = btn.dataset.pts;
      btn.classList.toggle('is-active', String(selectedPts) === val);
    });
  };

  overlay.innerHTML = `
    <div class="mp-modal mp-modal-lg">
      <div class="mp-modal-head">
        <div>
          <h3>국표 마작 역 도감</h3>
        </div>
        <button class="mp-icon-btn" id="yk-close" title="닫기">✕</button>
      </div>
      <div class="yk-toolbar">
        <input type="search" id="yk-search" class="mp-input" placeholder="역 이름·한자·조건 검색..." />
        <div class="yk-chips">
          <button class="yk-chip is-active" data-pts="all">전체</button>
          ${POINT_GROUPS.map((p) => `<button class="yk-chip" data-pts="${p}">${p}점</button>`).join('')}
        </div>
      </div>
      <div class="yk-list"></div>
    </div>
  `;

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    overlay.remove();
    opts?.onClose?.();
  };

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || (e.target as HTMLElement).id === 'yk-close') {
      close();
    }
  });
  overlay.querySelector('#yk-search')?.addEventListener('input', (e) => {
    query = (e.target as HTMLInputElement).value;
    renderContent();
  });
  overlay.querySelectorAll<HTMLButtonElement>('.yk-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = btn.dataset.pts;
      selectedPts = v === 'all' ? 'all' : Number(v);
      renderContent();
    });
  });

  document.body.appendChild(overlay);
  renderContent();
}
