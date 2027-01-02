/**
 * Unified Modern UI AI Benchmark Report Modal (`benchmarkReportModal.ts`).
 *
 * Mounts the exact same `renderArenaView` Modern UI component used by `/arena`
 * (defaulting to the 100,160-round Top-5 precision benchmark with 1-click toggle
 * to the 9-model 10,656-round dataset) so every entry point shares one UI.
 */

import { renderArenaView } from './arenaView.ts';
import { setActiveSettingsSubTab } from './settingsView.ts';

type BenchTab = 'standings' | 'style' | 'h2h' | 'dashboard';

export function openBenchmarkReportModal(initialTab: BenchTab = 'standings'): void {
  document.getElementById('mp-benchmark-modal')?.remove();

  const overlay = document.createElement('div');
  overlay.id = 'mp-benchmark-modal';
  overlay.className = 'mp-modal-overlay bm-modal-overlay';

  const close = () => {
    window.removeEventListener('keydown', onKey);
    overlay.remove();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };
  window.addEventListener('keydown', onKey);

  const goTab = (tab: 'play' | 'models' | 'arena') => {
    close();
    if (tab === 'models') {
      setActiveSettingsSubTab('models');
      const settingsBtn = document.querySelector<HTMLButtonElement>('.mp-nav-btn[data-tab="settings"]');
      if (settingsBtn) {
        settingsBtn.click();
        return;
      }
    }
    const navBtn = document.querySelector<HTMLButtonElement>(`.mp-nav-btn[data-tab="${tab}"]`);
    if (navBtn) {
      navBtn.click();
      return;
    }
    const targetPath = tab === 'arena' ? '/arena' : tab === 'models' ? '/models' : '/play';
    if (window.location.pathname !== targetPath) {
      window.location.href = targetPath;
    }
  };

  overlay.innerHTML = `
    <div class="mp-modal bm-modal is-modern-arena-modal" role="dialog" aria-modal="true" aria-label="AI 실측 벤치마크 데이터">
      <div class="bm-modal-head">
        <div class="bm-modal-head-copy">
          <h3>AI 실측 벤치마크 · 상위 5종 10만국 &amp; 전체 9종 통합</h3>
          <small>동일 패산 4좌석 순환 복식 실측 · 공식 일장전 MP · Plackett-Luce Elo · 1:3 상성</small>
        </div>
        <div class="bm-modal-head-acts">
          <button type="button" class="bm-head-page-btn" id="bm-open-arena-page">벤치마크 페이지로 열기</button>
          <button type="button" class="bm-head-close-btn" id="bm-modal-close" aria-label="닫기">×</button>
        </div>
      </div>
      <div class="bm-modal-body" id="bm-arena-mount"></div>
    </div>
  `;

  overlay.querySelector('#bm-modal-close')?.addEventListener('click', close);
  overlay.querySelector('#bm-open-arena-page')?.addEventListener('click', () => goTab('arena'));
  overlay.addEventListener('click', (ev) => {
    if (ev.target === overlay) close();
  });

  document.body.appendChild(overlay);

  const mount = overlay.querySelector<HTMLElement>('#bm-arena-mount');
  if (mount) {
    const initialSection =
      initialTab === 'style'
        ? 'style'
        : initialTab === 'h2h'
          ? 'h2h'
          : undefined;
    void renderArenaView(
      mount,
      {
        onGoPlay: () => goTab('play'),
        onGoModels: () => goTab('models'),
      },
      {
        initialDataset: 'finals',
        embedded: true,
        initialSection,
      },
    );
  }
}
