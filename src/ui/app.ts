/**
 * Main SPA App Shell for 작연(雀宴 · Mahjong Party).
 * Clean paipu-review style navigation bar with Jakyeon calligraphy brand logo
 * and crisp inline SVG dark/light mode toggle icons.
 */

import { LiveMcrAiPool } from '../ai/liveMcrAiPool.ts';
import { type MatchLength, McrGameEngine } from '../mcr/mcrGame.ts';
import { LocalEncryptedAiComputeBridge } from '../online/localAiComputeWorker.ts';
import { onlineClient } from '../online/onlineClient.ts';
import type { OnlinePaipuDetailResponse, SpectateMatchSummary } from '../online/protocol.ts';
import { LocalMcrSession } from '../session/localMcrSession.ts';
import { RemoteWsMcrSession, SpectatorWsMcrSession } from '../session/remoteWsMcrSession.ts';
import type { McrGameSession, McrTableSnapshot, OnlineMatchMode } from '../session/types.ts';
import {
  clearActiveMatchCheckpoint,
  loadActiveMatchCheckpoint,
  markActiveMatchInTable,
  saveActiveMatchCheckpoint,
} from '../storage/activeMatchCheckpoint.ts';
import {
  fetchSharedMatch,
  installAutoCloudSyncListeners,
  syncAllWithCloud,
} from '../storage/cloudSync.ts';
import { type SavedMatchRecord, listMatchRecords, saveMatchRecord } from '../storage/matchHistory.ts';
import { DEFAULT_COACH_MODEL_ID, isCoachAndReviewAllowedModelId } from '../storage/mcrModelCatalog.ts';
import { applyThemePref, getThemePref, resolveEffectiveTheme, subscribeThemeChange } from '../storage/theme.ts';
import {
  type AppRouteTab,
  pathForRoute,
  resolveRouteFromPath,
  syncBrowserUrl,
  syncDocumentTitle,
} from './router.ts';
import {
  checkNativeUpdate,
  getNativeAppInfo,
  getNativeUpdateDownloadState,
  isDesktopNativeApp,
  isNativeApp,
  isSelfUpdateEnabled,
  type NativeUpdateDownloadState,
  type NativeUpdateInfo,
  registerNativeBackHandler,
  subscribeNativeUpdateState,
} from '../native/androidBridge.ts';
import {
  getDesktopFullscreen,
  getDesktopZoom,
  getDesktopZoomLocked,
  setDesktopZoom,
  stepDesktopZoom,
  subscribeDesktopFullscreen,
  subscribeDesktopZoom,
} from '../native/desktopBridge.ts';
import { openFeedbackModal } from './feedbackModal.ts';
import {
  renderBackgroundUpdateBanner,
  showNativeToast,
  showNativeUpdateModal,
  syncOpenUpdateModalState,
} from './updateModal.ts';
import { renderArenaView } from './arenaView.ts';
import { renderHistoryView } from './historyView.ts';
import { type StartMatchPayload, loadLobbyPrefs, renderLobbyView } from './lobbyView.ts';
import {
  canNativePwaInstall,
  canUseFullscreenApi,
  enterImmersiveTableModeOnMobile,
  isFullscreenActive,
  isStandalonePwa,
  onPwaStateChange,
  openAppInstallModal,
  setOnlineForcedLandscapeEligible,
  setPreferredScreenOrientation,
  syncLiveViewportHeight,
  toggleAppFullscreen,
  triggerMobileAddressBarHide,
} from './mobileViewport.ts';
import { OnlineLobbyController } from './onlineLobbyView.ts';
import { openOnlineReportModal } from './onlineSocialModals.ts';
import { PaipuViewerController } from './paipuViewerView.ts';
import { initPwaPullToRefresh } from './pullToRefresh.ts';
import {
  type ScenarioStudioMountHandle,
  mountScenarioStudioPage,
} from './scenarioStudioModal.ts';
import { renderSettingsView, setActiveSettingsSubTab } from './settingsView.ts';
import { McrTableViewController } from './tableView.ts';
import { openYakuGuideModal } from './yakuGuideModal.ts';

type AppTab = AppRouteTab;

const SVG_MOON = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;
const SVG_SUN = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>`;
const SVG_FS_ENTER = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>`;
const SVG_FS_EXIT = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/></svg>`;
const SVG_NAV_PLAY = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="2" width="16" height="20" rx="2.5"/><circle cx="12" cy="9" r="2.2"/><circle cx="9.2" cy="15.5" r="1.4" fill="currentColor" stroke="none"/><circle cx="14.8" cy="15.5" r="1.4" fill="currentColor" stroke="none"/></svg>`;
const SVG_NAV_ONLINE = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="3" y1="12" x2="21" y2="12"/><path d="M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18"/></svg>`;
const SVG_NAV_HISTORY = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>`;
const SVG_NAV_STUDIO = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.2"/><rect x="14" y="3" width="7" height="7" rx="1.2"/><rect x="3" y="14" width="7" height="7" rx="1.2"/><line x1="17.5" y1="14" x2="17.5" y2="21"/><line x1="14" y1="17.5" x2="21" y2="17.5"/></svg>`;
const SVG_NAV_YAKU = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z"/><path d="M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z"/></svg>`;
const SVG_NAV_ARENA = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>`;
const SVG_NAV_SETTINGS = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;

export class MahjongPartyApp {
  private root: HTMLElement;
  private aiPool = new LiveMcrAiPool();
  private aiComputeBridge = new LocalEncryptedAiComputeBridge(onlineClient, this.aiPool);
  private activeTab: AppTab = 'online';
  private activeSession: McrGameSession | null = null;
  private activeTableCtrl: McrTableViewController | null = null;
  private activePaipuCtrl: PaipuViewerController | null = null;
  private activeOnlineLobbyCtrl: OnlineLobbyController | null = null;
  private activeStudioHandle: ScenarioStudioMountHandle | null = null;
  private pendingOnlineRoomCode?: string;
  private activePayload: StartMatchPayload | null = null;
  private activeMatchRecordId: string | null = null;
  private viewedPaipuRecord: SavedMatchRecord | null = null;
  private paipuReturnTab: AppTab = 'history';
  private paipuBackLabel = '← 돌아가기';
  private paipuInitialRoundIdx: number | undefined = undefined;
  private paipuIsSharedPreview = false;
  private resumingActiveMatch = false;
  private tableMobileLandscapePref = true;
  private darkTheme = true;
  private availableUpdate: NativeUpdateInfo | null = null;
  private nativeUpdateState: NativeUpdateDownloadState | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
    onlineClient.ensureNativeAuthBridge();
    this.aiComputeBridge.start();
    window.addEventListener('mp-session-kicked', (ev: Event) => {
      const detail = (ev as CustomEvent<{ reason?: string }>).detail;
      const reason =
        detail?.reason || '다른 기기 또는 새 창에서 로그인되어 온라인 접속이 종료되었습니다.';
      const inOnlineMatch = this.activeSession?.kind === 'remote_ws';
      const inOnlineArea =
        this.activeTab === 'online' ||
        inOnlineMatch ||
        (this.activeTab === 'paipu' && this.paipuReturnTab === 'online');

      // Remove any open online popups/modals so nothing lingers over the AI lobby
      document.querySelectorAll('.mp-modal-overlay').forEach((el) => el.remove());

      if (inOnlineMatch) {
        this.closeActiveMatch({ keepCheckpoint: false });
      }
      if (this.activeOnlineLobbyCtrl) {
        this.activeOnlineLobbyCtrl.dispose();
        this.activeOnlineLobbyCtrl = null;
      }
      if (this.activeTab === 'paipu' && this.paipuReturnTab === 'online' && this.activePaipuCtrl) {
        this.activePaipuCtrl.dispose();
        this.activePaipuCtrl = null;
      }

      if (inOnlineArea) {
        this.switchTab('play', { historyMode: 'replace' });
        showNativeToast(`${reason} AI 대국 화면으로 이동했어요.`, 5200);
      } else {
        showNativeToast(reason, 4200);
      }
    });
    installAutoCloudSyncListeners();
    initPwaPullToRefresh();
    this.darkTheme = applyThemePref(getThemePref(), true) === 'dark';
    subscribeThemeChange((eff) => {
      this.darkTheme = eff === 'dark';
      const inFullStage =
        (this.activeTab === 'play' && this.activeSession !== null) ||
        this.activeTab === 'online' ||
        this.activeTab === 'paipu';
      if (!inFullStage) {
        this.renderShell();
        void this.renderActiveTab();
      }
    });
    subscribeDesktopZoom((scale) => {
      const btn = this.root.querySelector<HTMLButtonElement>('#nav-zoom-reset');
      if (btn) btn.textContent = `${Math.round(scale * 100)}%`;
    });
    subscribeDesktopFullscreen(() => this.updateTopbarFullscreenBtn());
    if (onlineClient.getToken()) {
      void syncAllWithCloud().catch(() => {});
    }
    // Resolve initial tab from clean URL path (`/play`, `/models`, `/history`, `/paipu/<id>`, `/yaku`)
    const initRoute = resolveRouteFromPath(window.location.pathname, window.location.search);
    if (initRoute.tab === 'models') {
      setActiveSettingsSubTab('models');
      this.activeTab = 'settings';
    } else {
      this.activeTab = initRoute.tab === 'paipu' ? 'history' : initRoute.tab;
    }
    this.pendingOnlineRoomCode = initRoute.onlineRoomCode;

    // Auto-resume an in-progress match ONLY when landing on `/` or `/play`
    if (initRoute.tab === 'play' && !initRoute.openYakuModal) {
      const savedCp = loadActiveMatchCheckpoint();
      if (savedCp?.inTable) {
        this.restoreFromCheckpoint(savedCp, false);
      }
    }

    syncBrowserUrl(
      initRoute.openYakuModal
        ? '/yaku'
        : initRoute.shareId
          ? `/share/${encodeURIComponent(initRoute.shareId)}`
          : pathForRoute(initRoute.tab === 'paipu' ? 'paipu' : this.activeTab, initRoute.matchId),
      'replace',
    );
    syncDocumentTitle(initRoute.openYakuModal ? 'yaku' : this.activeTab);
    if (this.activeTab === 'online') {
      setPreferredScreenOrientation('landscape');
    }

    window.addEventListener('popstate', () => {
      void this.handlePopState();
    });
    onPwaStateChange(() => {
      const inFullStage =
        (this.activeTab === 'play' && this.activeSession !== null) || this.activeTab === 'paipu';
      if (!inFullStage) {
        this.updateTopbarInstallBtn();
        this.updateTopbarFullscreenBtn();
      }
    });
    if (isNativeApp()) {
      this.nativeUpdateState = getNativeUpdateDownloadState();
      if (this.nativeUpdateState && this.nativeUpdateState.state !== 'idle') {
        renderBackgroundUpdateBanner(this.nativeUpdateState, showNativeToast);
      }
      subscribeNativeUpdateState((st) => {
        this.nativeUpdateState = st;
        syncOpenUpdateModalState(st);
        renderBackgroundUpdateBanner(st, showNativeToast);
      });
      registerNativeBackHandler(() => this.handleAndroidBack());
      void this.checkNativeUpdateOnLaunch();
    }
    this.renderShell();
    void this.renderActiveTab();

    // Handle direct deep-link to `/share/<shareId>`, `/paipu/<matchId>`, `/online/paipu/<id>`, or `/yaku`
    if (initRoute.shareId) {
      void this.openSharedPaipuFromDeepLink(initRoute.shareId);
    } else if (initRoute.tab === 'paipu') {
      void this.openPaipuFromDeepLink(initRoute.matchId);
    } else if (initRoute.onlinePaipuId) {
      void this.openOnlinePaipuById(initRoute.onlinePaipuId);
    } else if (initRoute.openYakuModal) {
      this.openYakuModalWithRoute('replace');
    }
  }

  private openYakuModalWithRoute(mode: 'push' | 'replace' = 'push'): void {
    const returnPath = pathForRoute(this.activeTab, this.viewedPaipuRecord?.id);
    const returnTab = this.activeTab;
    syncBrowserUrl('/yaku', mode);
    syncDocumentTitle('yaku');
    openYakuGuideModal({
      onClose: () => {
        if (window.location.pathname.replace(/\/+$/, '').toLowerCase() === '/yaku') {
          syncBrowserUrl(returnPath, 'replace');
        }
        syncDocumentTitle(returnTab);
      },
    });
  }

  private async openOnlinePaipuById(matchId: string): Promise<void> {
    const detail = await onlineClient.getOnlinePaipu(matchId);
    if (detail) {
      this.openOnlinePaipuDetail(detail, 'online');
    }
  }

  private openOnlinePaipuDetail(detail: OnlinePaipuDetailResponse, returnTab: AppTab): void {
    const rec: SavedMatchRecord = {
      id: detail.matchId,
      savedAt: detail.finishedAt,
      matchLength: detail.matchLength,
      players: detail.players,
      finalScores: detail.finalScores,
      rounds: detail.rounds,
      botzoneJsonl: detail.botzoneJsonl,
    };
    this.openPaipuViewer(rec, returnTab, {
      backLabel: '← 온라인 로비로',
    });
  }

  private enterOnlineMatch(info: { matchId: string; mode: OnlineMatchMode; matchLength: MatchLength }): void {
    if (this.activeSession?.kind === 'remote_ws' && this.activeMatchRecordId === info.matchId) {
      return;
    }
    this.closeActiveMatch({ keepCheckpoint: false });
    this.activeOnlineLobbyCtrl?.dispose();
    this.activeOnlineLobbyCtrl = null;

    const prefs = loadLobbyPrefs();
    const rawCoachId = prefs.coachModelId || DEFAULT_COACH_MODEL_ID;
    const onlineFriendCoachId =
      prefs.aiCoachMode !== 'off' && isCoachAndReviewAllowedModelId(rawCoachId)
        ? rawCoachId
        : null;
    const session = new RemoteWsMcrSession(onlineClient, {
      matchId: info.matchId,
      mode: info.mode,
      matchLength: info.matchLength,
      aiProvider: this.aiPool,
      coachModelId: onlineFriendCoachId,
      showDealIn: prefs.showDealInBar,
    });
    this.activeSession = session;
    this.activePayload = { prefs, players: [] };
    this.activeMatchRecordId = info.matchId;
    this.activeTab = 'online';
    this.renderShell();
    enterImmersiveTableModeOnMobile();
    void this.renderActiveTab();
  }

  private enterOnlineSpectate(match: SpectateMatchSummary): void {
    this.closeActiveMatch({ keepCheckpoint: false });
    this.activeOnlineLobbyCtrl?.dispose();
    this.activeOnlineLobbyCtrl = null;

    const prefs = loadLobbyPrefs();
    const session = new SpectatorWsMcrSession(onlineClient, {
      matchId: match.matchId,
      mode: match.mode,
      matchLength: match.matchLength,
      spectateDelaySec: match.spectateDelaySec,
    });
    this.activeSession = session;
    this.activePayload = { prefs, players: [] };
    this.activeMatchRecordId = match.matchId;
    this.activeTab = 'online';
    this.renderShell();
    enterImmersiveTableModeOnMobile();
    void this.renderActiveTab();
  }

  private async openSharedPaipuFromDeepLink(shareId: string): Promise<void> {
    try {
      const { record } = await fetchSharedMatch(shareId);
      this.openPaipuViewer(record, 'history', {
        backLabel: '← 대국 기록으로',
        skipHistoryPush: true,
        isSharedPreview: true,
      });
      syncBrowserUrl(`/share/${encodeURIComponent(shareId)}`, 'replace');
    } catch (err) {
      showNativeToast(err instanceof Error ? err.message : '공유된 패보를 불러오지 못했어요.');
      this.switchTab('history', { historyMode: 'replace' });
    }
  }

  private async openPaipuFromDeepLink(matchId?: string): Promise<void> {
    const records = await listMatchRecords();
    const target = matchId ? records.find((r) => r.id === matchId) : records[0];
    if (target) {
      this.openPaipuViewer(target, 'history', { skipHistoryPush: true });
      syncBrowserUrl(pathForRoute('paipu', target.id), 'replace');
    } else {
      this.switchTab('history', { historyMode: 'replace' });
    }
  }

  private async handlePopState(): Promise<void> {
    const route = resolveRouteFromPath(window.location.pathname, window.location.search);
    document.getElementById('mcr-yaku-modal')?.remove();
    document.getElementById('mp-studio-modal')?.remove();
    if (route.openYakuModal) {
      this.openYakuModalWithRoute('replace');
      return;
    }
    if (route.shareId) {
      await this.openSharedPaipuFromDeepLink(route.shareId);
      return;
    }
    if (route.tab === 'paipu') {
      if (this.viewedPaipuRecord && (!route.matchId || this.viewedPaipuRecord.id === route.matchId)) {
        this.activeTab = 'paipu';
        syncDocumentTitle('paipu');
        this.renderShell();
        void this.renderActiveTab();
      } else {
        await this.openPaipuFromDeepLink(route.matchId);
      }
      return;
    }
    this.switchTab(route.tab, { historyMode: 'none' });
  }

  private handleAndroidBack(): 'handled' | 'root' {
    // 1. Dismiss topmost modal overlay if open
    const modals = document.querySelectorAll('.mp-modal-overlay');
    if (modals.length > 0) {
      modals[modals.length - 1].remove();
      return 'handled';
    }
    // 2. Return from paipu viewer
    if (this.activeTab === 'paipu') {
      this.activePaipuCtrl?.dispose();
      this.activePaipuCtrl = null;
      this.activeTab = this.paipuReturnTab;
      if (this.activeTab === 'play' && this.activeSession && this.activePayload) {
        this.resumingActiveMatch = true;
      }
      this.renderShell();
      void this.renderActiveTab();
      return 'handled';
    }
    // 3. Return from in-progress table to lobby while preserving checkpoint
    if (this.activeTab === 'play' && this.activeSession) {
      const isFinished = this.activeSession.getSnapshot().phase === 'match_end';
      this.closeActiveMatch({ keepCheckpoint: !isFinished });
      if (!isFinished) markActiveMatchInTable(false);
      this.renderShell();
      void this.renderActiveTab();
      return 'handled';
    }
    // 4. Switch secondary tabs back to main online lobby
    if (this.activeTab !== 'online') {
      this.switchTab('online');
      return 'handled';
    }
    return 'root';
  }

  private async checkNativeUpdateOnLaunch(): Promise<void> {
    if (!isSelfUpdateEnabled()) return;
    try {
      const info = await checkNativeUpdate();
      this.availableUpdate = info;
      this.updateNativeUpdateBtn();
      if (!info.hasUpdate || (!info.apkUrl && !info.otaUrl)) return;
      showNativeUpdateModal({
        info,
        cachedBgState: this.nativeUpdateState,
        onToast: showNativeToast,
      });
    } catch {
      // Silent on offline startup
    }
  }

  private updateNativeUpdateBtn(): void {
    const btn = this.root.querySelector<HTMLButtonElement>('#nav-update-btn');
    if (!btn) return;
    const hasNew = Boolean(this.availableUpdate?.hasUpdate);
    btn.classList.toggle('is-has-update', hasNew);
    btn.textContent = hasNew
      ? `업데이트 v${this.availableUpdate!.latestVersion}`
      : '업데이트 확인';
  }

  private async triggerManualUpdateCheck(): Promise<void> {
    if (!isSelfUpdateEnabled()) return;
    if (this.availableUpdate?.hasUpdate && (this.availableUpdate.apkUrl || this.availableUpdate.otaUrl)) {
      showNativeUpdateModal({
        info: this.availableUpdate,
        cachedBgState: this.nativeUpdateState,
        onToast: showNativeToast,
      });
      return;
    }
    showNativeToast('새 버전을 확인하고 있어요…');
    try {
      const info = await checkNativeUpdate();
      this.availableUpdate = info;
      this.updateNativeUpdateBtn();
      if (info.hasUpdate && (info.apkUrl || info.otaUrl)) {
        showNativeUpdateModal({
          info,
          cachedBgState: this.nativeUpdateState,
          onToast: showNativeToast,
        });
      } else {
        showNativeToast(`현재 최신 버전(v${info.currentVersion})이에요.`);
      }
    } catch (err) {
      showNativeToast(err instanceof Error ? err.message : '업데이트 확인에 실패했어요.');
    }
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

  private updateTopbarFullscreenBtn(): void {
    const btn = this.root.querySelector<HTMLButtonElement>('#nav-fullscreen-btn');
    if (!btn) return;
    const active = isDesktopNativeApp() ? getDesktopFullscreen() : isFullscreenActive();
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    btn.title = active ? '창 모드로 돌아가기 · F11' : '전체 창모드 전환 · F11';
    btn.innerHTML = active ? SVG_FS_EXIT : SVG_FS_ENTER;
  }

  private renderShell(): void {
    const inFullStage =
      (this.activeTab === 'play' && this.activeSession !== null) ||
      this.activeTab === 'online' ||
      this.activeTab === 'paipu';
    const inOnlineLobby = this.activeTab === 'online' && this.activeSession === null;
    const inLiveTable =
      (this.activeTab === 'play' || this.activeTab === 'online') && this.activeSession !== null;
    document.documentElement.classList.toggle('is-in-table', inFullStage);
    document.body.classList.toggle('is-in-table', inFullStage);
    setOnlineForcedLandscapeEligible(inOnlineLobby || (inLiveTable && this.tableMobileLandscapePref));
    if (inFullStage) {
      triggerMobileAddressBarHide();
    }
    const logoSrc = this.darkTheme
      ? '/brand/jakyeon-logo-darkmode.png?v=2'
      : '/brand/jakyeon-logo-lightmode.png?v=2';
    const isDesktop = isDesktopNativeApp();
    const showZoom = isDesktop && !getDesktopZoomLocked();
    const showFsBtn = isDesktop || canUseFullscreenApi();
    const fsActive = isDesktop ? getDesktopFullscreen() : isFullscreenActive();
    const zoomPct = Math.round((getDesktopZoom() || 1) * 100);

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
              <button class="mp-nav-btn ${this.activeTab === 'play' ? 'is-active' : ''}" data-tab="play" title="AI 대국">
                <span class="mp-nav-ico">${SVG_NAV_PLAY}</span>
                <span class="mp-nav-lbl-full">AI 대국</span>
                <span class="mp-nav-lbl-short">AI대국</span>
              </button>
              <button class="mp-nav-btn ${this.activeTab === 'history' ? 'is-active' : ''}" data-tab="history" title="대국 기록">
                <span class="mp-nav-ico">${SVG_NAV_HISTORY}</span>
                <span class="mp-nav-lbl-full">대국 기록</span>
                <span class="mp-nav-lbl-short">기록</span>
              </button>
              <button class="mp-nav-btn ${this.activeTab === 'studio' ? 'is-active' : ''}" data-tab="studio" title="국면 분석 · 손패 및 4인 국면 AI 분석">
                <span class="mp-nav-ico">${SVG_NAV_STUDIO}</span>
                <span class="mp-nav-lbl-full">국면 분석</span>
                <span class="mp-nav-lbl-short">국면</span>
              </button>
              <button class="mp-nav-btn" id="nav-yaku-btn" title="역 도감">
                <span class="mp-nav-ico">${SVG_NAV_YAKU}</span>
                <span class="mp-nav-lbl-full">역 도감</span>
                <span class="mp-nav-lbl-short">역도감</span>
              </button>
              <button class="mp-nav-btn ${this.activeTab === 'arena' ? 'is-active' : ''}" data-tab="arena" title="AI 실측 벤치마크 · 모델 비교">
                <span class="mp-nav-ico">${SVG_NAV_ARENA}</span>
                <span class="mp-nav-lbl-full">AI 벤치마크</span>
                <span class="mp-nav-lbl-short">벤치마크</span>
              </button>
              <button class="mp-nav-btn ${this.activeTab === 'settings' || this.activeTab === 'models' ? 'is-active' : ''}" data-tab="settings" title="설정 · 모델 보관함">
                <span class="mp-nav-ico">${SVG_NAV_SETTINGS}</span>
                <span class="mp-nav-lbl-full">설정</span>
                <span class="mp-nav-lbl-short">설정</span>
              </button>
              <button class="mp-nav-btn is-online-cta ${this.activeTab === 'online' ? 'is-active' : ''}" data-tab="online" title="온라인 대전 (메인 로비)">
                <span class="mp-nav-ico">${SVG_NAV_ONLINE}</span>
                <span class="mp-nav-lbl-full">온라인 대전</span>
                <span class="mp-nav-lbl-short">온라인</span>
              </button>
            </nav>
            <div class="mp-topbar-right">
              ${
                showZoom
                  ? `<div class="mp-zoom-seg" role="group" aria-label="화면 배율">
                      <button type="button" class="mp-zoom-btn" id="nav-zoom-out" title="화면 축소 (Ctrl -)">−</button>
                      <button type="button" class="mp-zoom-val" id="nav-zoom-reset" title="기본 크기 100% (Ctrl 0)">${zoomPct}%</button>
                      <button type="button" class="mp-zoom-btn" id="nav-zoom-in" title="화면 확대 (Ctrl +)">+</button>
                    </div>`
                  : ''
              }
              ${
                showFsBtn
                  ? `<button type="button" class="mp-icon-btn mp-fs-btn ${fsActive ? 'is-active' : ''}" id="nav-fullscreen-btn" title="${fsActive ? '창 모드로 돌아가기 · F11' : '전체 창모드 전환 · F11'}" aria-label="전체 창모드 전환" aria-pressed="${fsActive ? 'true' : 'false'}">${fsActive ? SVG_FS_EXIT : SVG_FS_ENTER}</button>`
                  : ''
              }
              ${
                isNativeApp() && isSelfUpdateEnabled()
                  ? `<button class="mp-btn mp-btn-sm mp-btn-update ${this.availableUpdate?.hasUpdate ? 'is-has-update' : ''}" id="nav-update-btn" title="앱 업데이트 확인">${
                      this.availableUpdate?.hasUpdate
                        ? `업데이트 v${this.availableUpdate.latestVersion}`
                        : '업데이트 확인'
                    }</button>`
                  : ''
              }
              <button class="mp-btn mp-btn-sm mp-btn-install ${canNativePwaInstall() ? 'is-ready' : ''}" id="nav-install-btn" ${isStandalonePwa() ? 'hidden' : ''} title="PC(.exe) · 모바일(.apk) · 웹 앱 설치">${canNativePwaInstall() ? '⬇ 앱 설치' : '앱 설치'}</button>
              <button class="mp-btn mp-btn-sm" id="nav-feedback-btn" title="버그 제보 및 기능 건의 (Discord 전달)">피드백</button>
              <button class="mp-icon-btn mp-theme-btn" id="nav-theme-btn" title="${this.darkTheme ? '라이트 모드로 전환' : '다크 모드로 전환'}" aria-label="테마 전환">
                ${this.darkTheme ? SVG_SUN : SVG_MOON}
              </button>
            </div>
          </div>
        </header>
        <main class="mp-main" id="mp-main">${inFullStage ? '' : '<div class="mp-loading" role="status" aria-live="polite">화면을 불러오고 있습니다…</div>'}</main>
        <footer class="mp-footer" ${inFullStage ? 'hidden' : ''}>
          <span>작연 (雀宴 · Mahjong Party) · 로컬 국표마작 AI 대국${
            getNativeAppInfo()
              ? ` · v${getNativeAppInfo()!.versionName} · ⚡ ${getNativeAppInfo()!.providerLabel}`
              : ''
          }</span>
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
      this.openYakuModalWithRoute('push');
    });
    this.root.querySelector('#nav-zoom-out')?.addEventListener('click', () => void stepDesktopZoom(-0.1));
    this.root.querySelector('#nav-zoom-reset')?.addEventListener('click', () => void setDesktopZoom(1.0));
    this.root.querySelector('#nav-zoom-in')?.addEventListener('click', () => void stepDesktopZoom(0.1));
    this.root.querySelector('#nav-fullscreen-btn')?.addEventListener('click', () => {
      void toggleAppFullscreen().then(() => this.updateTopbarFullscreenBtn());
    });
    const handleFeedback = () => {
      openFeedbackModal({ currentView: this.activeTab });
    };
    this.root.querySelector('#nav-install-btn')?.addEventListener('click', () => {
      openAppInstallModal();
    });
    this.root.querySelector('#nav-update-btn')?.addEventListener('click', () => {
      void this.triggerManualUpdateCheck();
    });
    this.root.querySelector('#nav-feedback-btn')?.addEventListener('click', handleFeedback);
    this.root.querySelector('#footer-feedback-btn')?.addEventListener('click', handleFeedback);
    this.root.querySelector('#nav-theme-btn')?.addEventListener('click', () => {
      const nextPref = resolveEffectiveTheme(getThemePref()) === 'dark' ? 'light' : 'dark';
      this.darkTheme = applyThemePref(nextPref, true) === 'dark';
      this.renderShell();
      void this.renderActiveTab();
    });
  }

  private switchTab(tab: AppTab, opts?: { historyMode?: 'push' | 'replace' | 'none' }): void {
    const resolvedTab: AppTab = tab === 'models' ? 'settings' : tab;
    if (tab === 'models') {
      setActiveSettingsSubTab('models');
    }
    this.activeTab = resolvedTab;
    if (resolvedTab === 'online') {
      setPreferredScreenOrientation('landscape', { fromUserGesture: true });
    } else {
      setPreferredScreenOrientation('auto');
    }
    if (resolvedTab !== 'play' && resolvedTab !== 'online' && this.activeTableCtrl) {
      this.closeActiveMatch({ keepCheckpoint: true });
    }
    if (resolvedTab !== 'online' && this.activeOnlineLobbyCtrl) {
      this.activeOnlineLobbyCtrl.dispose();
      this.activeOnlineLobbyCtrl = null;
    }
    if (resolvedTab !== 'paipu' && this.activePaipuCtrl) {
      this.activePaipuCtrl.dispose();
      this.activePaipuCtrl = null;
    }
    if (resolvedTab !== 'studio' && this.activeStudioHandle) {
      this.activeStudioHandle.dispose();
      this.activeStudioHandle = null;
    }
    const mode = opts?.historyMode ?? 'push';
    if (mode !== 'none') {
      syncBrowserUrl(pathForRoute(tab === 'models' ? 'models' : resolvedTab), mode);
    }
    syncDocumentTitle(tab === 'models' ? 'models' : resolvedTab);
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
    if (this.activeTab !== 'online') {
      setPreferredScreenOrientation('auto');
    }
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
    this.tableMobileLandscapePref = true;
    this.activeTab = 'play';
    if (shouldRender) {
      setPreferredScreenOrientation('landscape', { fromUserGesture: true });
      this.renderShell();
      void this.renderActiveTab();
    }
  }

  private startMatch(payload: StartMatchPayload): void {
    this.closeActiveMatch({ keepCheckpoint: false });
    this.viewedPaipuRecord = null;
    this.activePayload = payload;
    this.tableMobileLandscapePref = true;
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
    setPreferredScreenOrientation('landscape', { fromUserGesture: true });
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
    options?: {
      preserveActiveMatch?: boolean;
      backLabel?: string;
      initialRoundIdx?: number;
      skipHistoryPush?: boolean;
      isSharedPreview?: boolean;
    },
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
    this.paipuIsSharedPreview = Boolean(options?.isSharedPreview);
    this.activeTab = 'paipu';
    if (!options?.skipHistoryPush) {
      syncBrowserUrl(pathForRoute('paipu', record.id), 'push');
    }
    syncDocumentTitle('paipu');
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
          syncBrowserUrl(pathForRoute(this.activeTab), 'push');
          syncDocumentTitle(this.activeTab);
          this.renderShell();
          void this.renderActiveTab();
        },
        null,
        {
          backLabel: this.paipuBackLabel,
          initialRoundIdx: this.paipuInitialRoundIdx,
          isSharedPreview: this.paipuIsSharedPreview,
        },
      );
      return;
    }

    if (this.activeTab === 'online') {
      if (this.activeSession && this.activeSession.kind === 'remote_ws' && this.activePayload) {
        this.activeOnlineLobbyCtrl?.dispose();
        this.activeOnlineLobbyCtrl = null;
        this.activeTableCtrl?.dispose();
        this.activeTableCtrl = new McrTableViewController(
          main,
          this.activeSession,
          this.activePayload.prefs,
          () => {
            this.closeActiveMatch({ keepCheckpoint: false });
            this.activeTab = 'online';
            this.renderShell();
            void this.renderActiveTab();
          },
          (snap) => {
            if (!snap.isSpectator) {
              void this.handleMatchCompleted(snap);
            }
          },
          async (snap) => {
            const matchId = snap.onlineSettlement?.paipuMatchId || snap.matchId;
            if (matchId) {
              const detail = await onlineClient.getOnlinePaipu(matchId);
              if (detail) {
                this.openOnlinePaipuDetail(detail, 'online');
                return;
              }
            }
            const rec = this.buildMatchRecordFromSnap(snap);
            if (rec) {
              await saveMatchRecord(rec);
              this.openPaipuViewer(rec, 'online', { backLabel: '← 온라인 로비로' });
            }
          },
          {
            onReportSeat: (info) =>
              openOnlineReportModal({
                targetUserId: info.userId,
                targetName: info.name,
                matchId: info.matchId,
                roundIndex: info.roundIndex,
              }),
            onMobileOrientationChange: (pref) => {
              this.tableMobileLandscapePref = pref === 'landscape';
              setOnlineForcedLandscapeEligible(pref === 'landscape');
            },
          },
        );
      } else {
        this.activeTableCtrl?.dispose();
        this.activeTableCtrl = null;
        this.activeOnlineLobbyCtrl?.dispose();
        const roomCode = this.pendingOnlineRoomCode;
        this.pendingOnlineRoomCode = undefined;
        this.activeOnlineLobbyCtrl = new OnlineLobbyController(
          main,
          {
            onBackToAiLobby: () => this.switchTab('play'),
            onGoModels: () => this.switchTab('models'),
            onModelsDownloaded: () => {
              void this.aiComputeBridge.refreshAndRegisterWorker();
            },
            onThemeChanged: () => {
              this.darkTheme = resolveEffectiveTheme(getThemePref()) === 'dark';
            },
            onCheckUpdate: () => void this.triggerManualUpdateCheck(),
            hasAvailableUpdate: Boolean(this.availableUpdate?.hasUpdate),
            latestUpdateVersion: this.availableUpdate?.latestVersion,
            onEnterOnlineMatch: (info) => this.enterOnlineMatch(info),
            onEnterSpectate: (match) => this.enterOnlineSpectate(match),
            onOpenOnlinePaipu: (detail) => this.openOnlinePaipuDetail(detail, 'online'),
          },
          { initialRoomCode: roomCode },
        );
      }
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
          {
            isResuming,
            onMobileOrientationChange: (pref) => {
              this.tableMobileLandscapePref = pref === 'landscape';
              setOnlineForcedLandscapeEligible(pref === 'landscape');
            },
          },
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
          () => this.switchTab('online'),
        );
      }
      return;
    }

    if (this.activeTab === 'models') {
      setActiveSettingsSubTab('models');
      this.activeTab = 'settings';
    }

    if (this.activeTab === 'arena') {
      await renderArenaView(main, {
        onGoPlay: () => this.switchTab('play'),
        onGoModels: () => this.switchTab('models'),
      });
      return;
    }

    if (this.activeTab === 'studio') {
      this.activeStudioHandle?.dispose();
      this.activeStudioHandle = mountScenarioStudioPage(main, {
        aiProvider: this.aiPool,
      });
      return;
    }

    if (this.activeTab === 'history') {
      await renderHistoryView(main, this.aiPool, (rec) => this.openPaipuViewer(rec, 'history'));
      return;
    }

    if (this.activeTab === 'settings') {
      await renderSettingsView(main, {
        onThemeChanged: () => {
          this.darkTheme = resolveEffectiveTheme(getThemePref()) === 'dark';
          this.renderShell();
          void this.renderActiveTab();
        },
        onModelsCleared: () => {
          this.aiPool.dispose();
        },
        onCheckUpdate: () => void this.triggerManualUpdateCheck(),
        hasAvailableUpdate: Boolean(this.availableUpdate?.hasUpdate),
        latestUpdateVersion: this.availableUpdate?.latestVersion,
      });
    }
  }
}
