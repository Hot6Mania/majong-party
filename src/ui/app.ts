/**
 * Main SPA App Shell for 작연(雀宴 · Mahjong Party).
 * Clean paipu-review style navigation bar with Jakyeon calligraphy brand logo
 * and crisp inline SVG dark/light mode toggle icons.
 */

import { LiveMcrAiPool } from '../ai/liveMcrAiPool.ts';
import { LocalMcrSession } from '../session/localMcrSession.ts';
import type { McrGameSession, McrTableSnapshot } from '../session/types.ts';
import { type SavedMatchRecord, saveMatchRecord } from '../storage/matchHistory.ts';
import { openFeedbackModal } from './feedbackModal.ts';
import { renderHistoryView } from './historyView.ts';
import { type StartMatchPayload, renderLobbyView } from './lobbyView.ts';
import { renderModelsView } from './modelsView.ts';
import { PaipuViewerController } from './paipuViewerView.ts';
import { McrTableViewController } from './tableView.ts';
import { openYakuGuideModal } from './yakuGuideModal.ts';

type AppTab = 'play' | 'models' | 'history' | 'paipu';

const SVG_MOON = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;
const SVG_SUN = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>`;

export class MahjongPartyApp {
  private root: HTMLElement;
  private aiPool = new LiveMcrAiPool();
  private activeTab: AppTab = 'play';
  private activeSession: McrGameSession | null = null;
  private activeTableCtrl: McrTableViewController | null = null;
  private activePaipuCtrl: PaipuViewerController | null = null;
  private activePayload: StartMatchPayload | null = null;
  private lastSavedMatch: SavedMatchRecord | null = null;
  private paipuReturnTab: AppTab = 'history';
  private darkTheme = true;

  constructor(root: HTMLElement) {
    this.root = root;
    try {
      this.darkTheme = localStorage.getItem('mahjong_party_theme') !== 'light';
    } catch {
      this.darkTheme = true;
    }
    document.documentElement.dataset.theme = this.darkTheme ? 'dark' : 'light';
    this.renderShell();
    void this.renderActiveTab();
  }

  private renderShell(): void {
    const inFullStage =
      (this.activeTab === 'play' && this.activeSession !== null) || this.activeTab === 'paipu';
    const logoSrc = this.darkTheme
      ? '/brand/jakyeon-logo-darkmode.png'
      : '/brand/jakyeon-logo-lightmode.png';

    this.root.innerHTML = `
      <div class="mp-app ${inFullStage ? 'is-in-table' : ''}">
        <header class="mp-topbar" ${inFullStage ? 'hidden' : ''}>
          <div class="mp-topbar-inner">
            <div class="mp-brand" id="nav-brand">
              <img src="${logoSrc}" alt="작연 雀宴" class="mp-brand-logo-img" />
              <div class="mp-brand-text">
                <span class="mp-brand-title">작연</span>
                <span class="mp-brand-sub">Mahjong Party</span>
              </div>
            </div>
            <nav class="mp-nav" role="tablist">
              <button class="mp-nav-btn ${this.activeTab === 'play' ? 'is-active' : ''}" data-tab="play">AI 대국</button>
              <button class="mp-nav-btn ${this.activeTab === 'models' ? 'is-active' : ''}" data-tab="models">모델 보관함</button>
              <button class="mp-nav-btn ${this.activeTab === 'history' ? 'is-active' : ''}" data-tab="history">대국 기록</button>
              <button class="mp-nav-btn" id="nav-yaku-btn">역 도감</button>
            </nav>
            <div class="mp-topbar-right">
              <button class="mp-btn mp-btn-sm" id="nav-feedback-btn" title="버그 제보 및 기능 건의 (Discord 전달)">피드백</button>
              <button class="mp-icon-btn mp-theme-btn" id="nav-theme-btn" title="${this.darkTheme ? '라이트 모드로 전환' : '다크 모드로 전환'}" aria-label="테마 전환">
                ${this.darkTheme ? SVG_SUN : SVG_MOON}
              </button>
            </div>
          </div>
        </header>
        <main class="mp-main" id="mp-main"></main>
        <footer class="mp-footer" ${inFullStage ? 'hidden' : ''}>
          <span>작연 (雀宴 · Mahjong Party) · 로컬 국표마작 AI 대국</span>
          <div class="mp-footer-links">
            <button type="button" class="mp-link-btn" id="footer-feedback-btn">피드백/건의</button>
            <a href="https://github.com/Hot6Mania/majong-party" target="_blank" rel="noopener noreferrer">GitHub</a>
          </div>
        </footer>
      </div>
    `;

    this.root.querySelector('#nav-brand')?.addEventListener('click', () => {
      this.switchTab('play');
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) => {
      b.addEventListener('click', () => this.switchTab(b.dataset.tab as AppTab));
    });
    this.root.querySelector('#nav-yaku-btn')?.addEventListener('click', () => {
      openYakuGuideModal();
    });
    const handleFeedback = () => {
      openFeedbackModal({ currentView: this.activeTab });
    };
    this.root.querySelector('#nav-feedback-btn')?.addEventListener('click', handleFeedback);
    this.root.querySelector('#footer-feedback-btn')?.addEventListener('click', handleFeedback);
    this.root.querySelector('#nav-theme-btn')?.addEventListener('click', () => {
      this.darkTheme = !this.darkTheme;
      document.documentElement.dataset.theme = this.darkTheme ? 'dark' : 'light';
      try {
        localStorage.setItem('mahjong_party_theme', this.darkTheme ? 'dark' : 'light');
      } catch {
        // ignore
      }
      this.renderShell();
      void this.renderActiveTab();
    });
  }

  private switchTab(tab: AppTab): void {
    this.activeTab = tab;
    if (tab !== 'play' && this.activeTableCtrl) {
      this.closeActiveMatch();
    }
    if (tab !== 'paipu' && this.activePaipuCtrl) {
      this.activePaipuCtrl.dispose();
      this.activePaipuCtrl = null;
    }
    this.renderShell();
    void this.renderActiveTab();
  }

  private closeActiveMatch(): void {
    this.activeTableCtrl?.dispose();
    this.activeTableCtrl = null;
    this.activeSession?.dispose();
    this.activeSession = null;
    this.activePayload = null;
  }

  private startMatch(payload: StartMatchPayload): void {
    this.closeActiveMatch();
    this.lastSavedMatch = null;
    this.activePayload = payload;
    this.activeSession = new LocalMcrSession(
      {
        matchLength: payload.prefs.matchLength,
        players: payload.players,
        autoFlowerForHuman: payload.prefs.autoFlowerForHuman,
        aiDelayMs: payload.prefs.aiDelayMs,
        aiPace: payload.prefs.aiPace,
        coachModelId: payload.prefs.aiCoachMode !== 'off' ? (payload.prefs.coachModelId || 'mars-transformer-ppo') : null,
        showDealIn: payload.prefs.showDealInBar,
      },
      this.aiPool,
    );
    this.activeTab = 'play';
    this.renderShell();
    void this.renderActiveTab();
  }

  private buildMatchRecordFromSnap(snap: McrTableSnapshot): SavedMatchRecord | null {
    if (!this.activeSession || !this.activePayload || snap.completedRounds.length === 0) return null;
    const finalScores: [number, number, number, number] = [0, 0, 0, 0];
    for (const st of snap.seats) finalScores[st.playerIdx] = st.score;
    return {
      id: this.lastSavedMatch?.id ?? `${Date.now()}`,
      savedAt: Date.now(),
      matchLength: snap.matchLength,
      players: this.activePayload.players,
      finalScores,
      rounds: snap.completedRounds,
      botzoneJsonl: this.activeSession.exportBotzoneJsonl(),
    };
  }

  private async handleMatchCompleted(snap: McrTableSnapshot): Promise<void> {
    const rec = this.buildMatchRecordFromSnap(snap);
    if (!rec) return;
    this.lastSavedMatch = rec;
    await saveMatchRecord(rec);
  }

  private openPaipuViewer(record: SavedMatchRecord, returnTab: AppTab): void {
    this.closeActiveMatch();
    this.activePaipuCtrl?.dispose();
    this.activePaipuCtrl = null;
    this.lastSavedMatch = record;
    this.paipuReturnTab = returnTab;
    this.activeTab = 'paipu';
    this.renderShell();
    void this.renderActiveTab();
  }

  private async renderActiveTab(): Promise<void> {
    const main = this.root.querySelector<HTMLElement>('#mp-main');
    if (!main) return;

    if (this.activeTab === 'paipu' && this.lastSavedMatch) {
      this.activePaipuCtrl?.dispose();
      this.activePaipuCtrl = new PaipuViewerController(
        main,
        this.lastSavedMatch,
        this.aiPool,
        () => {
          this.activePaipuCtrl?.dispose();
          this.activePaipuCtrl = null;
          this.activeTab = this.paipuReturnTab;
          this.renderShell();
          void this.renderActiveTab();
        },
      );
      return;
    }

    if (this.activeTab === 'play') {
      if (this.activeSession && this.activePayload) {
        this.activeTableCtrl?.dispose();
        this.activeTableCtrl = new McrTableViewController(
          main,
          this.activeSession,
          this.activePayload.prefs,
          () => {
            this.closeActiveMatch();
            this.renderShell();
            void this.renderActiveTab();
          },
          (snap) => {
            void this.handleMatchCompleted(snap);
          },
          async (snap) => {
            const rec = this.buildMatchRecordFromSnap(snap);
            if (!rec) return;
            await saveMatchRecord(rec);
            this.openPaipuViewer(rec, 'play');
          },
        );
      } else {
        await renderLobbyView(
          main,
          (payload) => this.startMatch(payload),
          () => this.switchTab('models'),
        );
      }
      return;
    }

    if (this.activeTab === 'models') {
      await renderModelsView(main);
      return;
    }

    if (this.activeTab === 'history') {
      await renderHistoryView(main, (rec) => this.openPaipuViewer(rec, 'history'));
    }
  }
}
