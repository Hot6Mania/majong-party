/**
 * Main SPA App Shell for 작연(雀宴 · Mahjong Party).
 * Clean paipu-review style navigation bar with Jakyeon calligraphy brand logo
 * and crisp inline SVG dark/light mode toggle icons.
 */

import { LiveMcrAiPool } from '../ai/liveMcrAiPool.ts';
import { McrGameEngine } from '../mcr/mcrGame.ts';
import { LocalMcrSession } from '../session/localMcrSession.ts';
import type { McrGameSession, McrTableSnapshot } from '../session/types.ts';
import {
  clearActiveMatchCheckpoint,
  loadActiveMatchCheckpoint,
  markActiveMatchInTable,
  saveActiveMatchCheckpoint,
} from '../storage/activeMatchCheckpoint.ts';
import { type SavedMatchRecord, saveMatchRecord } from '../storage/matchHistory.ts';
import { DEFAULT_COACH_MODEL_ID, isCoachAndReviewAllowedModelId } from '../storage/mcrModelCatalog.ts';
import { openFeedbackModal } from './feedbackModal.ts';
import { renderHistoryView } from './historyView.ts';
import { type StartMatchPayload, loadLobbyPrefs, renderLobbyView } from './lobbyView.ts';
import {
  canNativePwaInstall,
  enterImmersiveTableModeOnMobile,
  isStandalonePwa,
  onPwaStateChange,
  openAppInstallModal,
  syncLiveViewportHeight,
  triggerMobileAddressBarHide,
} from './mobileViewport.ts';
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
  private activeMatchRecordId: string | null = null;
  private viewedPaipuRecord: SavedMatchRecord | null = null;
  private paipuReturnTab: AppTab = 'history';
  private paipuBackLabel = '← 돌아가기';
  private paipuInitialRoundIdx: number | undefined = undefined;
  private resumingActiveMatch = false;
  private darkTheme = true;

  constructor(root: HTMLElement) {
    this.root = root;
    try {
      this.darkTheme = localStorage.getItem('mahjong_party_theme') !== 'light';
    } catch {
      this.darkTheme = true;
    }
    document.documentElement.dataset.theme = this.darkTheme ? 'dark' : 'light';
    // Support PWA manifest shortcut URLs (`/?tab=history`, `/?tab=models`)
    try {
      const urlTab = new URLSearchParams(window.location.search).get('tab');
      if (urlTab === 'models' || urlTab === 'history' || urlTab === 'play') {
        this.activeTab = urlTab;
      }
    } catch {
      // ignore
    }
    // Auto-resume an in-progress match if the user reloaded or returned to the tabletop
    const savedCp = loadActiveMatchCheckpoint();
    if (savedCp?.inTable) {
      this.restoreFromCheckpoint(savedCp, false);
    }
    onPwaStateChange(() => {
      const inFullStage =
        (this.activeTab === 'play' && this.activeSession !== null) || this.activeTab === 'paipu';
      if (!inFullStage) this.updateTopbarInstallBtn();
    });
    this.renderShell();
    void this.renderActiveTab();
  }

  private updateTopbarInstallBtn(): void {
    const btn = this.root.querySelector<HTMLButtonElement>('#nav-install-btn');
    if (!btn) return;
    if (isStandalonePwa()) {
      btn.hidden = true;
      return;
    }
    btn.hidden = false;
    btn.classList.toggle('is-ready', canNativePwaInstall());
    btn.textContent = canNativePwaInstall() ? '⬇ 앱 설치' : '앱 설치';
  }

  private renderShell(): void {
    const inFullStage =
      (this.activeTab === 'play' && this.activeSession !== null) || this.activeTab === 'paipu';
    document.documentElement.classList.toggle('is-in-table', inFullStage);
    document.body.classList.toggle('is-in-table', inFullStage);
    syncLiveViewportHeight();
    if (inFullStage) {
      triggerMobileAddressBarHide();
    }
    const logoSrc = this.darkTheme
      ? '/brand/jakyeon-logo-darkmode.png?v=2'
      : '/brand/jakyeon-logo-lightmode.png?v=2';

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
              <button class="mp-btn mp-btn-sm mp-btn-install ${canNativePwaInstall() ? 'is-ready' : ''}" id="nav-install-btn" ${isStandalonePwa() ? 'hidden' : ''} title="모바일 앱(Android/iOS) · PC 앱 설치 (주소창 없는 전체화면)">${canNativePwaInstall() ? '⬇ 앱 설치' : '앱 설치'}</button>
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
    this.root.querySelector('#nav-install-btn')?.addEventListener('click', () => {
      openAppInstallModal();
    });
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

  private persistCheckpoint(engine: McrGameEngine, inTable: boolean): void {
    if (!this.activePayload) return;
    if (engine.phase === 'match_end') {
      clearActiveMatchCheckpoint();
      return;
    }
    saveActiveMatchCheckpoint({
      version: 1,
      savedAt: Date.now(),
      inTable,
      matchRecordId: this.activeMatchRecordId,
      matchLength: engine.matchLength,
      players: this.activePayload.players,
      prefs: loadLobbyPrefs(),
      engineState: engine.serializeState(),
    });
  }

  private closeActiveMatch(options?: { keepCheckpoint?: boolean }): void {
    if (options?.keepCheckpoint && this.activeSession instanceof LocalMcrSession) {
      this.persistCheckpoint(this.activeSession.engine, false);
    } else if (!options?.keepCheckpoint) {
      clearActiveMatchCheckpoint();
    }
    this.activeTableCtrl?.dispose();
    this.activeTableCtrl = null;
    this.activeSession?.dispose();
    this.activeSession = null;
    this.activePayload = null;
    this.activeMatchRecordId = null;
    this.resumingActiveMatch = false;
  }

  private restoreFromCheckpoint(
    cp: NonNullable<ReturnType<typeof loadActiveMatchCheckpoint>>,
    shouldRender = true,
  ): void {
    this.activeTableCtrl?.dispose();
    this.activeTableCtrl = null;
    this.activeSession?.dispose();
    this.activeSession = null;

    const latestPrefs = loadLobbyPrefs();
    const rawCoachId = latestPrefs.coachModelId || DEFAULT_COACH_MODEL_ID;
    const coachModelId =
      latestPrefs.aiCoachMode !== 'off' && isCoachAndReviewAllowedModelId(rawCoachId)
        ? rawCoachId
        : null;

    const restoredEngine = McrGameEngine.fromSerialized(cp.engineState);
    this.activePayload = { prefs: latestPrefs, players: cp.players };
    this.activeMatchRecordId = cp.matchRecordId;
    this.resumingActiveMatch = true;
    this.activeSession = new LocalMcrSession(
      {
        matchLength: restoredEngine.matchLength,
        players: cp.players,
        autoFlowerForHuman: latestPrefs.autoFlowerForHuman,
        aiDelayMs: latestPrefs.aiDelayMs,
        aiPace: latestPrefs.aiPace,
        coachModelId,
        showDealIn: latestPrefs.showDealInBar,
      },
      this.aiPool,
      {
        initialEngine: restoredEngine,
        onStateChanged: (eng) => this.persistCheckpoint(eng, this.activeTab === 'play'),
      },
    );
    this.persistCheckpoint(restoredEngine, true);
    this.activeTab = 'play';
    if (shouldRender) {
      this.renderShell();
      void this.renderActiveTab();
    }
  }

  private startMatch(payload: StartMatchPayload): void {
    this.closeActiveMatch({ keepCheckpoint: false });
    this.viewedPaipuRecord = null;
    this.activePayload = payload;
    const rawCoachId = payload.prefs.coachModelId || DEFAULT_COACH_MODEL_ID;
    const coachModelId =
      payload.prefs.aiCoachMode !== 'off' && isCoachAndReviewAllowedModelId(rawCoachId)
        ? rawCoachId
        : null;
    const session = new LocalMcrSession(
      {
        matchLength: payload.prefs.matchLength,
        players: payload.players,
        autoFlowerForHuman: payload.prefs.autoFlowerForHuman,
        aiDelayMs: payload.prefs.aiDelayMs,
        aiPace: payload.prefs.aiPace,
        coachModelId,
        showDealIn: payload.prefs.showDealInBar,
      },
      this.aiPool,
      {
        onStateChanged: (eng) => this.persistCheckpoint(eng, this.activeTab === 'play'),
      },
    );
    this.activeSession = session;
    this.persistCheckpoint(session.engine, true);
    this.activeTab = 'play';
    this.renderShell();
    enterImmersiveTableModeOnMobile();
    void this.renderActiveTab();
  }

  private buildMatchRecordFromSnap(snap: McrTableSnapshot): SavedMatchRecord | null {
    if (!this.activeSession || !this.activePayload || snap.completedRounds.length === 0) return null;
    const finalScores: [number, number, number, number] = [0, 0, 0, 0];
    for (const st of snap.seats) finalScores[st.playerIdx] = st.score;
    if (!this.activeMatchRecordId) {
      this.activeMatchRecordId = `${Date.now()}`;
    }
    return {
      id: this.activeMatchRecordId,
      savedAt: Date.now(),
      matchLength: snap.matchLength,
      players: this.activePayload.players,
      finalScores,
      rounds: snap.completedRounds,
      botzoneJsonl: this.activeSession.exportBotzoneJsonl(),
    };
  }

  private async handleMatchCompleted(snap: McrTableSnapshot): Promise<void> {
    clearActiveMatchCheckpoint();
    const rec = this.buildMatchRecordFromSnap(snap);
    if (!rec) return;
    await saveMatchRecord(rec);
  }

  private openPaipuViewer(
    record: SavedMatchRecord,
    returnTab: AppTab,
    options?: { preserveActiveMatch?: boolean; backLabel?: string; initialRoundIdx?: number },
  ): void {
    if (options?.preserveActiveMatch) {
      // Keep activeSession & activePayload intact so returning resumes the exact in-progress match!
      this.activeTableCtrl?.dispose();
      this.activeTableCtrl = null;
    } else {
      this.closeActiveMatch({ keepCheckpoint: true });
    }
    this.activePaipuCtrl?.dispose();
    this.activePaipuCtrl = null;
    this.viewedPaipuRecord = record;
    this.paipuReturnTab = returnTab;
    this.paipuBackLabel = options?.backLabel ?? '← 돌아가기';
    this.paipuInitialRoundIdx = options?.initialRoundIdx;
    this.activeTab = 'paipu';
    this.renderShell();
    void this.renderActiveTab();
  }

  private async renderActiveTab(): Promise<void> {
    const main = this.root.querySelector<HTMLElement>('#mp-main');
    if (!main) return;

    if (this.activeTab === 'paipu' && this.viewedPaipuRecord) {
      this.activePaipuCtrl?.dispose();
      this.activePaipuCtrl = new PaipuViewerController(
        main,
        this.viewedPaipuRecord,
        this.aiPool,
        () => {
          this.activePaipuCtrl?.dispose();
          this.activePaipuCtrl = null;
          this.activeTab = this.paipuReturnTab;
          if (this.activeTab === 'play' && this.activeSession && this.activePayload) {
            this.activePayload = {
              ...this.activePayload,
              prefs: loadLobbyPrefs(),
            };
            this.resumingActiveMatch = true;
          }
          this.renderShell();
          void this.renderActiveTab();
        },
        null,
        {
          backLabel: this.paipuBackLabel,
          initialRoundIdx: this.paipuInitialRoundIdx,
        },
      );
      return;
    }

    if (this.activeTab === 'play') {
      if (this.activeSession && this.activePayload) {
        const isResuming = this.resumingActiveMatch;
        this.resumingActiveMatch = false;
        this.activeTableCtrl?.dispose();
        this.activeTableCtrl = new McrTableViewController(
          main,
          this.activeSession,
          this.activePayload.prefs,
          () => {
            const isFinished = this.activeSession?.getSnapshot().phase === 'match_end';
            this.closeActiveMatch({ keepCheckpoint: !isFinished });
            if (!isFinished) markActiveMatchInTable(false);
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
            this.openPaipuViewer(rec, 'play', {
              preserveActiveMatch: true,
              backLabel: snap.phase === 'match_end' ? '← 결과로 돌아가기' : '← 대국으로 돌아가기',
              initialRoundIdx: Math.max(0, rec.rounds.length - 1),
            });
          },
          { isResuming },
        );
      } else {
        await renderLobbyView(
          main,
          (payload) => this.startMatch(payload),
          () => this.switchTab('models'),
          () => {
            const cp = loadActiveMatchCheckpoint();
            if (cp) this.restoreFromCheckpoint(cp, true);
          },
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
