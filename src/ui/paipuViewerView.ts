/**
 * Paipu Replay & On-Device MCR AI Review Viewer (`paipuViewerView.ts`).
 *
 * Includes:
 *  - Identical 2D/3D tabletop as live play (zero UI disruption)
 *  - Toggleable Mahjong-Soul style floating replay toolbar (exact design from screenshots):
 *      - Corner diamond button `ON/OFF` + `툴바` pill
 *      - Bar: `패산 | ⏮ 동 1국 ⏭ | ⏪ 0순 ⏩ | ◁ ▶ ▷`
 *  - On-Device MCR AI Review: run any installed local MCR model across the entire match,
 *    inspect Top-1/Top-3 agreement, grade, candidate bars, and jump between blunders.
 */

import { buildScoreHand, type McrLegalAction } from '../mcr/mcrGame.ts';
import {
  MINIMUM_HU_SCORE,
  evaluateDiscardTenpaiOptions,
  evaluateTenpaiWaits,
} from '../mcr/tenpaiCalculator.ts';
import { TileId, WIND_CHARS, WIND_NAMES_KO, tileNameKo } from '../mcr/tiles.ts';
import { YAKU_INFO_MAP } from '../mcr/yakuCatalog.ts';
import { analyzeHandYakuPotential } from '../mcr/yakuPotential.ts';
import {
  attachBoard2DScaler,
  computeStageAppearanceStyling,
  orderWinningHandForDisplay,
  renderMcrBoard2DHtml,
  renderMeldBlockHtml,
  renderTileSvg,
} from '../render/mcrTable2d.ts';
import { McrTable3DRenderer } from '../render/mcrTable3dCanvas.ts';
import { playAudio } from '../render/playAudio.ts';
import {
  type MatchAiReviewResult,
  type ReviewedDecision,
  runMatchAiReview,
} from '../replay/mcrAiReview.ts';
import {
  type ReplayStepFrame,
  buildRoundReplayFrames,
  replayFrameToTableSnapshot,
} from '../replay/mcrReplay.ts';
import type { AiDecisionContext, AiDecisionOutput, McrAiDecisionProvider } from '../session/types.ts';
import { loadPaipuCursor, savePaipuCursor } from '../storage/activeMatchCheckpoint.ts';
import {
  type SavedMatchRecord,
  getSavedMatchReview,
  getSavedMatchReviews,
  saveMatchRecord,
  upsertSavedMatchReview,
} from '../storage/matchHistory.ts';
import { publishSharedMatch } from '../storage/cloudSync.ts';
import { showNativeToast } from './updateModal.ts';
import {
  DEFAULT_COACH_MODEL_ID,
  MCR_MODEL_MAP,
  getModelAbbr,
  isCoachAndReviewAllowedModelId,
  isNeuralCatalogEntry,
  loadSelectedReviewModelIds,
  saveSelectedReviewModelIds,
} from '../storage/mcrModelCatalog.ts';
import { downloadRemoteModelToVault, listVaultModels } from '../storage/mcrModelVault.ts';
import {
  type TableAppearancePrefs,
  getActiveCustomMatItem,
  loadTableAppearance,
  markTableModeExplicit,
  saveTableAppearance,
} from '../storage/tableAppearance.ts';
import { openFeedbackModal } from './feedbackModal.ts';
import { isFullscreenActive, isStandalonePwa, toggleAppFullscreen } from './mobileViewport.ts';
import { openModelDetailModal } from './modelDetailModal.ts';
import { inspectAllModelStatuses } from './modelsView.ts';
import {
  type McrNanikiruModelRec,
  type McrNanikiruSnapshot,
  openMcrNanikiruModal,
} from './nanikiruShare.ts';
import {
  type ScenarioStudioSeed,
  getModelAccentColor,
  openScenarioStudioModal,
} from './scenarioStudioModal.ts';

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function koRoParticle(label: string): string {
  const s = String(label || '').trim().replace(/[\s)\]}'".,!?·-]+$/, '');
  if (!s) return '로';
  const lastCh = s[s.length - 1];
  const code = lastCh.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) {
    const jong = (code - 0xac00) % 28;
    return jong === 0 || jong === 8 ? '로' : '으로';
  }
  if (/[0-9]/.test(lastCh)) {
    return lastCh === '0' || lastCh === '3' || lastCh === '6' ? '으로' : '로';
  }
  const wordMatch = s.match(/[A-Za-z]+$/);
  if (wordMatch) {
    const low = wordMatch[0].toLowerCase();
    if (/(?:ng|ck|[mnkpb])$/.test(low)) return '으로';
  }
  return '로';
}

const SEVERITY_LABEL: Record<ReviewedDecision['severity'], string> = {
  match: '일치',
  good: '양호',
  minor: '미세차',
  bad: '악수',
  critical: '대악수',
};

export class PaipuViewerController {
  private container: HTMLElement;
  private match: SavedMatchRecord;
  private aiProvider: McrAiDecisionProvider;
  private onBack: () => void;

  private roundFramesCache: ReplayStepFrame[][] = [];
  private scoresBeforeRound: Array<[number, number, number, number]> = [];

  private roundIdx = 0;
  private stepIdx = 0;
  private appearancePrefs: TableAppearancePrefs = loadTableAppearance();
  private toolbarOpen = false;
  private dockExpanded = false; // 왼쪽 표시 옵션 접이식 바 (인게임 정화후보텐역AI 바와 동일 UX)
  private showWallOpen = false; // `패산` 모달 오버레이
  private showAllHands = false; // 손패 표시 (다른 사람 손패 전부 표시) — 기본 끔
  private showDealInTiles = false; // 방총패 표시 — 기본 끔
  private showSeatPlates = false; // 탁자 위 플레이어 표시 (이름표) — 패보에서는 손패 가림 방지를 위해 기본 숨김
  private showNicknames = true; // 닉네임 표시 — 기본 켜짐
  private showRoundPicker = false;
  private showTurnPicker = false;
  private showDockTurnPicker = false;
  private showMinRoundPicker = false;
  private showMinTurnPicker = false;
  private focusPlayerIdx: number;

  private playing = false;
  private playTimer: ReturnType<typeof setInterval> | null = null;
  private fxEnabled = false; // 연출 재생 — 기본 끔

  private persistent3dCanvas: HTMLCanvasElement | null = null;
  private renderer3d: McrTable3DRenderer | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private cleanup2dScaler: (() => void) | null = null;
  private fxPortalHost: HTMLDivElement | null = null;
  private shoutTimer: ReturnType<typeof setTimeout> | null = null;
  private shoutSeq = 0;
  private lastRenderedSnap: ReturnType<typeof replayFrameToTableSnapshot> | null = null;

  private reviewModelId = DEFAULT_COACH_MODEL_ID;
  private availableModels: Array<{
    id: string;
    name: string;
    shortName: string;
    abbr: string;
    styleTag: string;
    color: string;
    ready: boolean;
  }> = [];
  private selectedModelIds: string[] = [];
  private sidePanelWidthPx: number | null = null;
  private reviewing = false;
  private downloadingReviewModel = false;
  private reviewProgressText = '';
  private uiMode: 'detail' | 'minimal' = 'detail';
  private blunderFilter: 'bad' | 'critical' | 'mismatch' = 'bad';
  private mobFabMinimized = false;
  private mobFabDrawerOpen = false;
  private showAllReviewEngines = false;
  private mobFabPos: { x: number; y: number } | null = null;
  private suppressFabClickUntil = 0;
  private lastFabGripTapAt = 0;
  private hoveredTileId: number | null = null;
  private cleanupActiveScrub: (() => void) | null = null;
  private cleanupActiveFabDrag: (() => void) | null = null;
  private compareCache = new Map<
    string,
    Array<{ id: string; name: string; shortName: string; color: string; output: AiDecisionOutput }>
  >();
  private comparingModels = false;
  private compareStatusText = '';
  private activeCompareModelId: string | null = null;
  private backLabel = '← 돌아가기';
  private isSharedPreview = false;
  private savedSharedToLocal = false;
  private sharingPaipu = false;
  private showSettlementModal = false;
  private lastWheelStepAt = 0;
  private wheelDeltaAccum = 0;
  private keyHandler: (e: KeyboardEvent) => void;

  constructor(
    container: HTMLElement,
    match: SavedMatchRecord,
    aiProvider: McrAiDecisionProvider,
    onBack: () => void,
    initialReview?: MatchAiReviewResult | null,
    options?: { backLabel?: string; initialRoundIdx?: number; isSharedPreview?: boolean },
  ) {
    this.container = container;
    this.match = match;
    this.aiProvider = aiProvider;
    this.onBack = onBack;
    if (initialReview) {
      upsertSavedMatchReview(this.match, initialReview);
    }
    this.backLabel = options?.backLabel ?? '← 돌아가기';
    this.isSharedPreview = Boolean(options?.isSharedPreview);
    try {
      const savedSideW = Number(localStorage.getItem('mahjong_party_paipu_side_w_v1'));
      if (Number.isFinite(savedSideW) && savedSideW >= 320 && savedSideW <= 680) {
        this.sidePanelWidthPx = Math.round(savedSideW);
      }
    } catch {
      // ignore
    }
    try {
      const savedFab = localStorage.getItem('mahjong_party_rv_fab_pos_v1');
      if (savedFab) {
        const parsed = JSON.parse(savedFab) as { x?: unknown; y?: unknown };
        if (typeof parsed.x === 'number' && typeof parsed.y === 'number' && Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) {
          this.mobFabPos = { x: parsed.x, y: parsed.y };
        }
      }
    } catch {
      // ignore
    }
    try {
      this.fxEnabled = localStorage.getItem('mahjong_party_paipu_fx_v2') === '1';
      this.showAllHands = localStorage.getItem('mahjong_party_paipu_hands_v1') === '1';
      this.showDealInTiles = localStorage.getItem('mahjong_party_paipu_dealin_v1') === '1';
      this.showSeatPlates = localStorage.getItem('mahjong_party_paipu_plates_v1') === '1';
      this.showNicknames = localStorage.getItem('mahjong_party_paipu_nicks_v1') !== '0';
      const isMobInit = this.isMobileViewport();
      this.dockExpanded = isMobInit ? false : localStorage.getItem('mahjong_party_paipu_dock_exp_v1') === '1';
      const modeKey = isMobInit ? 'mahjong_party_paipu_ui_mode_mob_v1' : 'mahjong_party_paipu_ui_mode_v2';
      const savedMode = localStorage.getItem(modeKey);
      if (savedMode === 'minimal' || savedMode === 'detail') {
        this.uiMode = savedMode;
      } else {
        this.uiMode = isMobInit ? 'minimal' : 'detail';
      }
    } catch {
      this.fxEnabled = false;
      this.showAllHands = false;
      this.showDealInTiles = false;
      this.showNicknames = true;
      this.dockExpanded = false;
      this.uiMode = this.isMobileViewport() ? 'minimal' : 'detail';
    }
    const human = match.players.find((p) => p.isHuman);
    this.focusPlayerIdx = human ? human.playerIdx : 0;

    // Precompute round frames and running scores before each round
    const running: [number, number, number, number] = [0, 0, 0, 0];
    for (const r of match.rounds) {
      this.scoresBeforeRound.push([...running] as [number, number, number, number]);
      this.roundFramesCache.push(buildRoundReplayFrames(r));
      for (let p = 0; p < 4; p++) running[p] = r.settlement.scoresAfter[p];
    }

    // Restore saved cursor (exact round & step/순) when re-opening a match from history!
    const savedCursor = loadPaipuCursor(match.id);
    if (options?.initialRoundIdx !== undefined && match.rounds.length > 0) {
      this.roundIdx = Math.max(0, Math.min(match.rounds.length - 1, options.initialRoundIdx));
      if (savedCursor && savedCursor.roundIdx === this.roundIdx) {
        const maxS = Math.max(0, (this.roundFramesCache[this.roundIdx]?.length ?? 1) - 1);
        this.stepIdx = Math.max(0, Math.min(maxS, savedCursor.stepIdx));
      }
    } else if (savedCursor && match.rounds.length > 0) {
      this.roundIdx = Math.max(0, Math.min(match.rounds.length - 1, savedCursor.roundIdx));
      const maxS = Math.max(0, (this.roundFramesCache[this.roundIdx]?.length ?? 1) - 1);
      this.stepIdx = Math.max(0, Math.min(maxS, savedCursor.stepIdx));
      if (match.players.some((p) => p.playerIdx === savedCursor.focusPlayerIdx)) {
        this.focusPlayerIdx = savedCursor.focusPlayerIdx;
      }
    }

    this.keyHandler = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (e.shiftKey) this.jumpTurn(1);
        else this.stepDelta(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (e.shiftKey) this.jumpTurn(-1);
        else this.stepDelta(-1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (e.shiftKey) this.jumpBlunder(-1);
        else this.jumpTurn(-1);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (e.shiftKey) this.jumpBlunder(1);
        else this.jumpTurn(1);
      } else if (e.key === '[') {
        e.preventDefault();
        this.stopAutoPlay();
        this.selectRound(this.roundIdx - 1);
      } else if (e.key === ']') {
        e.preventDefault();
        this.stopAutoPlay();
        this.selectRound(this.roundIdx + 1);
      } else if (e.key === ' ') {
        e.preventDefault();
        this.toggleAutoPlay();
      } else if (e.key.toLowerCase() === 't') {
        this.toolbarOpen = !this.toolbarOpen;
        this.render();
      } else if (e.key === 'Escape' && this.showSettlementModal) {
        this.showSettlementModal = false;
        this.render();
      } else if (e.key === 'Escape' && this.showWallOpen) {
        this.showWallOpen = false;
        this.render();
      }
    };
    window.addEventListener('keydown', this.keyHandler);

    void this.initModelsAndRender();
  }

  private isMobileViewport(): boolean {
    return (
      typeof window !== 'undefined' &&
      (window.innerWidth <= 760 || Boolean(window.matchMedia?.('(pointer: coarse)')?.matches))
    );
  }

  private async initModelsAndRender(): Promise<void> {
    const [statuses, vaultFiles] = await Promise.all([
      inspectAllModelStatuses(),
      listVaultModels(),
    ]);
    // ONLY allow deep-learning neural models & custom neural models for AI review
    // (beginner/intermediate heuristic bots are strictly blocked).
    const neuralModels = statuses
      .filter((s) => s.ready && isNeuralCatalogEntry(s.entry))
      .map((s) => ({
        id: s.entry.id,
        name: s.entry.name,
        shortName: s.entry.shortName || s.entry.name,
        abbr: getModelAbbr(s.entry.id, s.entry.shortName || s.entry.name),
        styleTag: s.entry.styleTag,
        color: s.entry.accentColor || '#60a5fa',
        ready: s.ready,
      }));
    for (const cm of vaultFiles) {
      if (cm.customModelId) {
        const nm = cm.customName || cm.fileName;
        neuralModels.push({
          id: cm.customModelId,
          name: `[커스텀] ${nm}`,
          shortName: nm,
          abbr: getModelAbbr(cm.customModelId, nm),
          styleTag: '직접 등록한 신경망',
          color: '#a78bfa',
          ready: true,
        });
      }
    }
    this.availableModels = neuralModels;
    this.selectedModelIds = loadSelectedReviewModelIds(neuralModels.map((m) => m.id));
    const savedForPov = this.getSavedReviewsForPov();
    const savedAug = savedForPov.find((r) => r.modelId === DEFAULT_COACH_MODEL_ID);
    const preferred =
      (savedAug && this.availableModels.find((m) => m.id === savedAug.modelId)) ??
      (savedForPov[0] && this.availableModels.find((m) => m.id === savedForPov[0].modelId)) ??
      this.availableModels.find((m) => m.id === DEFAULT_COACH_MODEL_ID) ??
      this.availableModels.find((m) => this.selectedModelIds.includes(m.id)) ??
      this.availableModels.find((m) => m.id === 'kdens3-master') ??
      this.availableModels[0];
    this.reviewModelId = preferred ? preferred.id : '';
    this.render();
  }

  private async downloadDefaultReviewModel(): Promise<void> {
    if (this.downloadingReviewModel) return;
    const entry = MCR_MODEL_MAP.get(DEFAULT_COACH_MODEL_ID);
    if (!entry) return;
    this.downloadingReviewModel = true;
    this.reviewProgressText = `${entry.name} 연결 중...`;
    this.render();
    try {
      await downloadRemoteModelToVault(entry, (loaded, total) => {
        const tot = Math.max(1, total || entry.sizeBytes);
        const pct = Math.min(100, Math.round((loaded * 100) / tot));
        this.reviewProgressText = `${entry.name} 다운로드 중 · ${(loaded / 1e6).toFixed(1)} / ${(tot / 1e6).toFixed(1)} MB (${pct}%)`;
        const prog = this.container.querySelector<HTMLElement>('#rv-progress-txt');
        if (prog) prog.textContent = this.reviewProgressText;
      });
      this.reviewProgressText = `${entry.name} 준비 완료!`;
      this.downloadingReviewModel = false;
      await this.initModelsAndRender();
    } catch (err) {
      this.downloadingReviewModel = false;
      this.reviewProgressText = `다운로드 실패: ${err instanceof Error ? err.message : String(err)}`;
      this.render();
    }
  }

  private get curFrames(): ReplayStepFrame[] {
    return this.roundFramesCache[this.roundIdx] ?? [];
  }

  private get curFrame(): ReplayStepFrame | null {
    return this.curFrames[this.stepIdx] ?? null;
  }

  private stepDelta(delta: number): void {
    const frames = this.curFrames;
    if (frames.length === 0) return;
    const prevRoundIdx = this.roundIdx;
    const prevStepIdx = this.stepIdx;
    const next = this.stepIdx + delta;
    if (next < 0) {
      if (this.roundIdx > 0) {
        this.roundIdx--;
        this.stepIdx = Math.max(0, this.curFrames.length - 1);
      }
    } else if (next >= frames.length) {
      if (this.roundIdx + 1 < this.match.rounds.length) {
        this.roundIdx++;
        this.stepIdx = 0;
      } else {
        this.stopAutoPlay();
      }
    } else {
      this.stepIdx = next;
    }
    const steppedForwardOne =
      delta === 1 && this.roundIdx === prevRoundIdx && this.stepIdx === prevStepIdx + 1;
    this.render(steppedForwardOne && this.fxEnabled);
  }

  private ensureFxPortalHost(): HTMLDivElement {
    if (!this.fxPortalHost) {
      const host = document.createElement('div');
      host.className = 'mcr-fx-portal-host';
      host.innerHTML = `<div class="mcr-fx-shout-slot" id="rv-fx-shout-slot"></div>`;
      document.body.appendChild(host);
      this.fxPortalHost = host;
    }
    const stageEl = this.container.querySelector<HTMLElement>('#rv-stage');
    if (stageEl) {
      const r = stageEl.getBoundingClientRect();
      this.fxPortalHost.style.left = `${Math.round(r.left)}px`;
      this.fxPortalHost.style.top = `${Math.round(r.top)}px`;
      this.fxPortalHost.style.width = `${Math.round(r.width)}px`;
      this.fxPortalHost.style.height = `${Math.round(r.height)}px`;
    }
    return this.fxPortalHost;
  }

  private triggerReplayShout(
    text: string,
    kind: 'chi' | 'pon' | 'kan' | 'flower' | 'win',
    pos: 'bottom' | 'right' | 'top' | 'left',
    winKind?: 'tsumo' | 'ron',
  ): void {
    const host = this.ensureFxPortalHost();
    const slot = host.querySelector<HTMLElement>('#rv-fx-shout-slot');
    if (!slot) return;
    const seq = ++this.shoutSeq;
    const isWin = kind === 'win';
    const rippleCls = isWin ? (winKind === 'ron' ? 'is-ron' : 'is-tsumo') : `is-${kind}`;
    slot.innerHTML = `
      <div class="mcr-shout-layer is-pos-${pos}" data-sseq="${seq}">
        <div class="mcr-stage-ripple ${rippleCls}" aria-hidden="true">
          <span class="sr-ring r1"></span>
          <span class="sr-ring r2"></span>
          <span class="sr-ring r3"></span>
          ${isWin ? '<span class="sr-ring r4"></span><span class="sr-flash"></span>' : ''}
        </div>
        <div class="mcr-call-shout is-kind-${kind}${winKind ? ` is-${winKind}` : ''}">
          <span>${esc(text)}</span>
        </div>
      </div>
    `;
    if (this.shoutTimer) clearTimeout(this.shoutTimer);
    this.shoutTimer = setTimeout(() => {
      if (this.shoutSeq === seq) {
        const cur = this.fxPortalHost?.querySelector<HTMLElement>('#rv-fx-shout-slot');
        if (cur) cur.innerHTML = '';
      }
    }, isWin ? 1400 : 880);
  }

  private triggerReplayStepFx(
    frame: ReplayStepFrame,
    snap: ReturnType<typeof replayFrameToTableSnapshot>,
  ): void {
    const act = frame.state.lastActionLabel;
    if (!act) return;
    const actSeat = snap.seats[act.seat];
    if (!actSeat) return;
    const rel = ((act.seat - snap.viewerSeat) % 4 + 4) % 4;
    const posDirs: Array<'bottom' | 'right' | 'top' | 'left'> = ['bottom', 'right', 'top', 'left'];
    const pos = posDirs[rel];
    const kind = act.kind;

    if (kind === 'discard') {
      playAudio.playDiscard();
      const visRiverLen = actSeat.river.filter((r) => !r.claimed).length;
      if (visRiverLen > 0 && act.tile !== undefined) {
        this.renderer3d?.triggerDiscardFlight(rel, visRiverLen - 1, act.tile);
      }
    } else if (kind === 'flower') {
      playAudio.playActionVoice(actSeat.voiceId, 'flower');
      const fIdx = Math.max(0, actSeat.flowers.length - 1);
      if (act.tile !== undefined) {
        this.renderer3d?.triggerFlowerFlight(rel, fIdx, act.tile);
      } else {
        this.renderer3d?.triggerSlamRing(rel, 'flower');
      }
      setTimeout(() => playAudio.playFlowerSlam(), 145);
      this.triggerReplayShout('보화', 'flower', pos);
    } else if (kind === 'chi' || kind === 'pon' || kind === 'daiminkan' || kind === 'shominkan' || kind === 'ankan') {
      const voiceKind = kind === 'chi' ? 'chi' : kind === 'pon' ? 'pon' : 'kan';
      const shoutTxt =
        kind === 'chi' ? '치' : kind === 'pon' ? '퐁' : kind === 'ankan' ? '안깡' : '깡';
      playAudio.playActionVoice(actSeat.voiceId, voiceKind);
      const meldIdx =
        kind === 'shominkan'
          ? Math.max(
              0,
              actSeat.melds.findIndex(
                (m) => m.type === 'shominkan' && (act.tile === undefined || m.tiles.includes(act.tile)),
              ),
            )
          : Math.max(0, actSeat.melds.length - 1);
      const targetMeld = actSeat.melds[meldIdx];
      const isCalledMeld = kind === 'chi' || kind === 'pon' || kind === 'daiminkan';
      const fromSeatAbs = isCalledMeld && targetMeld ? targetMeld.fromSeat : undefined;
      const fromSeatRel =
        fromSeatAbs !== undefined ? ((fromSeatAbs - snap.viewerSeat) % 4 + 4) % 4 : undefined;
      const fromRiverIdx =
        fromSeatAbs !== undefined
          ? snap.seats[fromSeatAbs].river.filter((r) => !r.claimed).length
          : undefined;
      if (this.renderer3d && targetMeld) {
        this.renderer3d.triggerMeldFlight({
          seatRel: rel,
          seatSnapshot: actSeat,
          meldIdx,
          kind: voiceKind,
          fromSeatRel,
          fromRiverIdx,
          onlyStackedFourth: kind === 'shominkan',
        });
      } else {
        this.renderer3d?.triggerSlamRing(rel, voiceKind);
      }
      setTimeout(() => playAudio.playDiscard(), 195);
      this.triggerReplayShout(shoutTxt, voiceKind, pos);
    } else if (kind === 'tsumo' || kind === 'ron') {
      playAudio.playActionVoice(actSeat.voiceId, 'hu');
      const totalPts = snap.settlement?.totalPointsWithFlowers ?? 8;
      playAudio.playHoraImpact(kind, totalPts >= 16);
      const settle = snap.settlement;
      const loserSeatAbs = settle?.loserSeat;
      const loserRel =
        loserSeatAbs !== undefined ? ((loserSeatAbs - snap.viewerSeat) % 4 + 4) % 4 : undefined;
      const loserRiverIdx =
        loserSeatAbs !== undefined
          ? Math.max(0, snap.seats[loserSeatAbs].river.filter((r) => !r.claimed).length - 1)
          : undefined;
      const winnerHandLen = settle?.revealedHands?.[act.seat]?.length ?? actSeat.concealedCount;
      this.renderer3d?.triggerHoraFx(kind, rel, {
        loserSeatRel: loserRel,
        loserRiverIdx,
        isRobbingKong: Boolean(settle?.isRobbingKong),
        winnerHandLen,
        winningTile: settle?.winningTile,
      });
      if (kind === 'ron') {
        setTimeout(() => playAudio.playDiscard(), 610);
      }
      if (snap.seats.some((st) => st.melds.some((m) => m.type === 'ankan'))) {
        setTimeout(() => {
          this.renderer3d?.triggerAnkanRevealFx();
          playAudio.playAnkanReveal();
        }, 420);
      }
      this.triggerReplayShout('후', 'win', pos, kind);
    } else if (kind === 'draw') {
      playAudio.playRyukyokuWhoosh();
      if (snap.seats.some((st) => st.melds.some((m) => m.type === 'ankan'))) {
        this.renderer3d?.triggerAnkanRevealFx();
        setTimeout(() => playAudio.playAnkanReveal(), 200);
      }
    }
  }

  private jumpTurn(turnDelta: number): void {
    const cur = this.curFrame;
    if (!cur) return;
    if (turnDelta < 0 && cur.turnNumber === 0 && this.roundIdx > 0) {
      // Pressing `이전 순` at 0순 seamlessly jumps to the previous round's last turn!
      this.roundIdx--;
      const prevFrames = this.curFrames;
      const lastTurn = prevFrames[prevFrames.length - 1]?.turnNumber ?? 0;
      const firstOfLastTurn = prevFrames.findIndex((f) => f.turnNumber === lastTurn);
      this.stepIdx = firstOfLastTurn >= 0 ? firstOfLastTurn : Math.max(0, prevFrames.length - 1);
      this.showRoundPicker = false;
      this.showTurnPicker = false;
      this.render();
      return;
    }
    const frames = this.curFrames;
    if (
      turnDelta > 0 &&
      this.stepIdx >= frames.length - 1 &&
      this.roundIdx + 1 < this.match.rounds.length
    ) {
      // Pressing `다음 순` at the end of a round jumps cleanly to the next round's 0순!
      this.roundIdx++;
      this.stepIdx = 0;
      this.showRoundPicker = false;
      this.showTurnPicker = false;
      this.render();
      return;
    }
    const targetTurn = Math.max(0, cur.turnNumber + turnDelta);
    if (turnDelta > 0) {
      const idx = frames.findIndex((f, i) => i > this.stepIdx && f.turnNumber >= targetTurn);
      this.stepIdx = idx >= 0 ? idx : frames.length - 1;
    } else {
      let found = 0;
      for (let i = this.stepIdx - 1; i >= 0; i--) {
        if (frames[i].turnNumber <= targetTurn) {
          found = i;
          break;
        }
      }
      this.stepIdx = found;
    }
    this.render();
  }

  private selectRound(idx: number): void {
    const clamped = Math.max(0, Math.min(this.match.rounds.length - 1, idx));
    this.roundIdx = clamped;
    this.stepIdx = 0;
    this.showRoundPicker = false;
    this.showTurnPicker = false;
    this.showDockTurnPicker = false;
    this.showMinRoundPicker = false;
    this.showMinTurnPicker = false;
    this.render();
  }

  private getAvailableTurnsForCurrentRound(viewerSeat: number): Array<{
    turnNumber: number;
    stepIdx: number;
    worstSeverity: 'critical' | 'bad' | null;
  }> {
    const frames = this.curFrames;
    const rev = this.getActiveReviewForPov();
    const badByStep = new Map<number, 'critical' | 'bad'>();
    if (rev) {
      for (const d of rev.decisions) {
        if (d.roundIndex !== this.roundIdx) continue;
        if (d.severity === 'critical') badByStep.set(d.stepIdx, 'critical');
        else if (d.severity === 'bad' && badByStep.get(d.stepIdx) !== 'critical') {
          badByStep.set(d.stepIdx, 'bad');
        }
      }
    }

    const byTurn = new Map<
      number,
      { firstIdx: number; povIdx: number | null; worstSeverity: 'critical' | 'bad' | null }
    >();
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      const t = f.turnNumber;
      let ent = byTurn.get(t);
      if (!ent) {
        ent = { firstIdx: i, povIdx: null, worstSeverity: null };
        byTurn.set(t, ent);
      }
      if (ent.povIdx === null && f.actorSeat === viewerSeat) {
        ent.povIdx = i;
      }
      const sev = badByStep.get(i);
      if (sev === 'critical') ent.worstSeverity = 'critical';
      else if (sev === 'bad' && ent.worstSeverity !== 'critical') ent.worstSeverity = 'bad';
    }

    return [...byTurn.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([turnNumber, info]) => ({
        turnNumber,
        stepIdx: info.povIdx ?? info.firstIdx,
        worstSeverity: info.worstSeverity,
      }));
  }

  private selectTurn(targetTurn: number, viewerSeat: number): void {
    const turns = this.getAvailableTurnsForCurrentRound(viewerSeat);
    const hit = turns.find((t) => t.turnNumber === targetTurn);
    if (hit) {
      this.stepIdx = hit.stepIdx;
    } else {
      const idx = this.curFrames.findIndex((f) => f.turnNumber >= targetTurn);
      this.stepIdx = idx >= 0 ? idx : Math.max(0, this.curFrames.length - 1);
    }
    this.showTurnPicker = false;
    this.showDockTurnPicker = false;
    this.showMinTurnPicker = false;
    this.render();
  }

  private renderRoundPickerHtml(extraCls = ''): string {
    const rev = this.getActiveReviewForPov();
    return `<div class="rv-round-picker${extraCls ? ` ${extraCls}` : ''}" role="listbox" aria-label="국 선택">
      ${this.match.rounds
        .map((r, i) => {
          const lbl = `${['동', '남', '서', '북'][r.roundWind]} ${r.roundNumber}국`;
          const sub =
            r.settlement.kind === 'hu'
              ? `${r.settlement.totalPointsWithFlowers}점`
              : '황패';
          const bCnt = rev
            ? rev.decisions.filter(
                (d) => d.roundIndex === i && (d.severity === 'bad' || d.severity === 'critical'),
              ).length
            : 0;
          return `<button type="button" class="rv-rp-btn ${i === this.roundIdx ? 'is-active' : ''}" data-ridx="${i}">
            <b>${lbl}</b>
            <span>${sub}${bCnt > 0 ? ` · <em class="rv-rp-bad">악${bCnt}</em>` : ''}</span>
          </button>`;
        })
        .join('')}
    </div>`;
  }

  private renderTurnPickerHtml(viewerSeat: number, extraCls = ''): string {
    const curTurn = this.curFrame?.turnNumber ?? 0;
    const turns = this.getAvailableTurnsForCurrentRound(viewerSeat);
    return `<div class="rv-turn-picker${extraCls ? ` ${extraCls}` : ''}" role="listbox" aria-label="순 선택">
      ${turns
        .map(
          (t) => `<button type="button" class="rv-tp-btn ${t.turnNumber === curTurn ? 'is-active' : ''}${t.worstSeverity ? ` has-${t.worstSeverity}` : ''}" data-tnum="${t.turnNumber}" title="${t.turnNumber}순으로 이동">
            <span>${t.turnNumber}순</span>${t.worstSeverity ? `<i class="rv-tp-dot is-${t.worstSeverity}" aria-hidden="true"></i>` : ''}
          </button>`,
        )
        .join('')}
    </div>`;
  }

  private toggleAutoPlay(): void {
    if (this.playing) {
      this.stopAutoPlay();
    } else {
      this.playing = true;
      this.playTimer = setInterval(() => this.stepDelta(1), 650);
    }
    this.render();
  }

  private stopAutoPlay(): void {
    this.playing = false;
    if (this.playTimer) {
      clearInterval(this.playTimer);
      this.playTimer = null;
    }
  }

  /** Returns all saved full-match reviews strictly matching the currently viewed player POV. */
  private getSavedReviewsForPov(): MatchAiReviewResult[] {
    return getSavedMatchReviews(this.match, this.focusPlayerIdx);
  }

  /**
   * Returns the active full-match review strictly for `this.focusPlayerIdx`.
   * NEVER leaks another player's review data (e.g., human's EV/blunders) when switching POV!
   */
  private getActiveReviewForPov(): MatchAiReviewResult | null {
    const povReviews = this.getSavedReviewsForPov();
    if (povReviews.length === 0) return null;
    if (this.activeCompareModelId) {
      const hit = povReviews.find((r) => r.modelId === this.activeCompareModelId);
      if (hit) return hit;
    }
    if (this.reviewModelId) {
      const hit = povReviews.find((r) => r.modelId === this.reviewModelId);
      if (hit) return hit;
    }
    const selHit = povReviews.find((r) => this.selectedModelIds.includes(r.modelId));
    return selHit ?? povReviews[0] ?? null;
  }

  private getSelectedModels() {
    const selSet = new Set(this.selectedModelIds);
    const chosen = this.availableModels.filter((m) => selSet.has(m.id));
    return chosen.length > 0 ? chosen : this.availableModels.slice(0, 1);
  }

  private toggleSelectedModel(modelId: string): void {
    if (!this.availableModels.some((m) => m.id === modelId)) return;
    if (this.selectedModelIds.includes(modelId)) {
      if (this.selectedModelIds.length <= 1) return; // keep at least 1 engine selected
      this.selectedModelIds = this.selectedModelIds.filter((id) => id !== modelId);
    } else {
      this.selectedModelIds = [...this.selectedModelIds, modelId];
    }
    saveSelectedReviewModelIds(this.selectedModelIds);
    if (!this.selectedModelIds.includes(this.reviewModelId)) {
      this.reviewModelId = this.selectedModelIds[0] ?? this.reviewModelId;
    }
    if (this.activeCompareModelId && !this.selectedModelIds.includes(this.activeCompareModelId)) {
      this.activeCompareModelId = this.selectedModelIds[0] ?? null;
    }
    this.render();
  }

  /**
   * Unified per-step comparison entries for the user's selected engines:
   *  1) Instantly reads matching step decisions from pre-computed full-match reviews (`aiReviewsByKey`)
   *  2) Merges with any on-demand single-step `compareCache` outputs
   *  3) Strictly scoped to `this.focusPlayerIdx` and `this.selectedModelIds`!
   */
  private getEffectiveCompareEntries(viewerSeat: number): Array<{
    id: string;
    name: string;
    shortName: string;
    abbr: string;
    styleTag: string;
    color: string;
    output: AiDecisionOutput;
  }> {
    const selected = this.getSelectedModels();
    const selIds = new Set(selected.map((m) => m.id));
    const byId = new Map<
      string,
      {
        id: string;
        name: string;
        shortName: string;
        abbr: string;
        styleTag: string;
        color: string;
        output: AiDecisionOutput;
      }
    >();

    // 1) Pre-analyzed full-match reviews for this exact player POV
    for (const rv of this.getSavedReviewsForPov()) {
      if (!selIds.has(rv.modelId)) continue;
      const d = rv.decisions.find(
        (x) => x.roundIndex === this.roundIdx && x.stepIdx === this.stepIdx,
      );
      if (!d || d.candidates.length === 0) continue;
      const m = this.availableModels.find((x) => x.id === rv.modelId);
      const cat = MCR_MODEL_MAP.get(rv.modelId);
      byId.set(rv.modelId, {
        id: rv.modelId,
        name: m?.name ?? cat?.name ?? rv.modelName,
        shortName: m?.shortName ?? cat?.shortName ?? rv.modelName,
        abbr: m?.abbr ?? getModelAbbr(rv.modelId, cat?.shortName ?? rv.modelName),
        styleTag: m?.styleTag ?? cat?.styleTag ?? '',
        color: m?.color ?? getModelAccentColor(rv.modelId),
        output: {
          chosen: d.aiTopAction,
          candidates: d.candidates,
          engineLabel: rv.modelName,
          latencyMs: 0,
          stateEval: d.stateEval,
        },
      });
    }

    // 2) On-demand single-step cache for this viewerSeat
    const cached = this.compareCache.get(this.getCompareCacheKey(viewerSeat)) ?? [];
    for (const item of cached) {
      if (!selIds.has(item.id) || byId.has(item.id)) continue;
      const m = this.availableModels.find((x) => x.id === item.id);
      const cat = MCR_MODEL_MAP.get(item.id);
      byId.set(item.id, {
        ...item,
        abbr: m?.abbr ?? getModelAbbr(item.id, item.shortName),
        styleTag: m?.styleTag ?? cat?.styleTag ?? '',
      });
    }

    // Preserve catalog / user selection order
    const ordered: Array<{
      id: string;
      name: string;
      shortName: string;
      abbr: string;
      styleTag: string;
      color: string;
      output: AiDecisionOutput;
    }> = [];
    for (const m of selected) {
      const hit = byId.get(m.id);
      if (hit) ordered.push(hit);
    }
    return ordered;
  }

  private getFilteredBlunders(): ReviewedDecision[] {
    const rev = this.getActiveReviewForPov();
    if (!rev) return [];
    const decs = rev.decisions;
    if (this.blunderFilter === 'critical') {
      return decs.filter((d) => d.severity === 'critical');
    }
    if (this.blunderFilter === 'mismatch') {
      return decs.filter((d) => d.severity !== 'match');
    }
    return decs.filter((d) => d.severity === 'bad' || d.severity === 'critical');
  }

  private getBlunderFilterMeta(): { cls: string; lbl: string; cnt: number } {
    const cnt = this.getFilteredBlunders().length;
    if (this.blunderFilter === 'critical') {
      return { cls: 'is-major', lbl: '대악수', cnt };
    }
    if (this.blunderFilter === 'mismatch') {
      return { cls: 'is-mismatch', lbl: '불일치', cnt };
    }
    return { cls: '', lbl: '악수', cnt };
  }

  private cycleBlunderFilter(): void {
    this.blunderFilter =
      this.blunderFilter === 'bad'
        ? 'critical'
        : this.blunderFilter === 'critical'
          ? 'mismatch'
          : 'bad';
    this.render();
  }

  private jumpBlunder(dir: 1 | -1): void {
    const revObj = this.getActiveReviewForPov();
    if (!revObj) return;
    const blunders = this.getFilteredBlunders();
    if (blunders.length === 0) return;

    const curKey = this.roundIdx * 10000 + this.stepIdx;
    let target: ReviewedDecision | undefined;
    if (dir > 0) {
      target = blunders.find((b) => b.roundIndex * 10000 + b.stepIdx > curKey) ?? blunders[0];
    } else {
      const rev = [...blunders].reverse();
      target = rev.find((b) => b.roundIndex * 10000 + b.stepIdx < curKey) ?? rev[0];
    }
    if (target) {
      this.roundIdx = target.roundIndex;
      this.stepIdx = target.stepIdx;
      this.render();
    }
  }

  private async cycleActiveModel(targetModelId?: string): Promise<void> {
    const pool = this.getSelectedModels().length >= 2 ? this.getSelectedModels() : this.availableModels;
    if (pool.length < 2 || this.comparingModels) return;
    const round = this.match.rounds[this.roundIdx];
    const frame = this.curFrame;
    if (!round || !frame) return;
    const viewerSeat = Math.max(0, round.seatToPlayer.indexOf(this.focusPlayerIdx));
    const cmpKey = this.getCompareCacheKey(viewerSeat);
    const cmpList = this.compareCache.get(cmpKey) ?? [];
    const activeRev = this.getActiveReviewForPov();

    const curId =
      this.activeCompareModelId ?? activeRev?.modelId ?? this.reviewModelId ?? pool[0]?.id;
    const curIdx = Math.max(0, pool.findIndex((m) => m.id === curId));
    const nextModel =
      (targetModelId ? this.availableModels.find((m) => m.id === targetModelId) : null) ??
      pool[(curIdx + 1) % pool.length];
    if (!nextModel) return;

    this.reviewModelId = nextModel.id;
    this.activeCompareModelId = nextModel.id;

    // Instant switch if full-match review OR single-step cache already exists for this model!
    if (
      getSavedMatchReview(this.match, this.focusPlayerIdx, nextModel.id) ||
      cmpList.some((x) => x.id === nextModel.id)
    ) {
      this.render();
      return;
    }

    // Otherwise run quick single-step inference for the newly selected model so Simple UI updates right away
    const ctx = this.buildDecisionCtxForCurrentView(frame, viewerSeat);
    if (!ctx) {
      this.render();
      return;
    }
    this.comparingModels = true;
    this.render();
    try {
      const out = this.aiProvider.evaluateForAssist
        ? (await this.aiProvider.evaluateForAssist(nextModel.id, ctx, true)) ??
          (await this.aiProvider.chooseAction(nextModel.id, ctx))
        : await this.aiProvider.chooseAction(nextModel.id, ctx);
      const nextList = [
        ...cmpList.filter((x) => x.id !== nextModel.id),
        {
          id: nextModel.id,
          name: nextModel.name,
          shortName: nextModel.shortName,
          color: nextModel.color,
          output: out,
        },
      ];
      this.compareCache.set(cmpKey, nextList);
    } catch {
      // keep previous state silently
    } finally {
      this.comparingModels = false;
      this.render();
    }
  }

  /**
   * Runs full-match AI review for ONLY the user's selected deep-learning engine(s)
   * on the currently viewed player (`this.focusPlayerIdx`).
   */
  private async startAiReview(forceAllSelected = false): Promise<void> {
    if (this.reviewing) return;
    const targets = this.getSelectedModels().filter((m) => isCoachAndReviewAllowedModelId(m.id));
    if (targets.length === 0) {
      this.reviewProgressText =
        '초급·중급 기초 봇으로는 복기할 수 없어요. 먼저 딥러닝 AI 모델을 다운로드해 주세요.';
      this.render();
      return;
    }
    const pending = forceAllSelected
      ? targets
      : targets.filter((m) => !getSavedMatchReview(this.match, this.focusPlayerIdx, m.id));
    const queue = pending.length > 0 ? pending : targets;

    this.reviewing = true;
    this.reviewProgressText = `${queue.length}개 선택 엔진 전체 복기 준비 중…`;
    this.render();

    try {
      for (let i = 0; i < queue.length; i++) {
        const m = queue[i];
        this.reviewProgressText = `[${i + 1}/${queue.length}] ${m.shortName} 로딩 중…`;
        const pEl = this.container.querySelector<HTMLElement>('#rv-progress-txt');
        if (pEl) pEl.textContent = this.reviewProgressText;

        const result = await runMatchAiReview(
          this.match,
          this.aiProvider,
          m.id,
          m.name,
          this.focusPlayerIdx,
          (done, total) => {
            this.reviewProgressText = `[${i + 1}/${queue.length}] ${m.shortName} · ${done}/${total}수 분석 중`;
            const prog = this.container.querySelector<HTMLElement>('#rv-progress-txt');
            if (prog) prog.textContent = this.reviewProgressText;
          },
        );
        upsertSavedMatchReview(this.match, result);
        await saveMatchRecord(this.match);
        this.reviewModelId = m.id;
        this.activeCompareModelId = m.id;
      }
      this.reviewProgressText = `✓ ${queue.length}개 엔진 전체 복기 완료`;
    } catch (err) {
      this.reviewProgressText = `오류: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      this.reviewing = false;
      this.render();
    }
  }

  private getCurrentReviewedDecision(): ReviewedDecision | null {
    const rev = this.getActiveReviewForPov();
    if (!rev) return null;
    return (
      rev.decisions.find(
        (d) => d.roundIndex === this.roundIdx && d.stepIdx === this.stepIdx,
      ) ?? null
    );
  }

  /**
   * Official MCR Wall (국표 패산 — 왕패 없음! All 144 tiles playable) Overlay:
   *  - Section 1: Initial 52 dealt tiles (official 3×4 + 1 stack order, viewer's 13 in warm gold `.is-dealt-self`)
   *  - Section 2: Continuous 92-tile live wall (`wall[52..143]` with ZERO dead wall!):
   *      - Front draws (`0 .. frontDrawsDone - 1`): dimmed `.is-past`
   *      - Undrawn live tiles: bright `.is-future` (every remaining tile is playable!)
   *      - Tail replacement draws for Flower/Kong (`92 - backDrawsDone .. 91`): highlighted `.is-back-used`
   */
  private getDisplayState(frame: ReplayStepFrame, viewerSeat: number) {
    return frame.preState && frame.actorSeat === viewerSeat ? frame.preState : frame.state;
  }

  private renderWallDrawerHtml(frame: ReplayStepFrame, viewerSeat: number): string {
    if (!this.showWallOpen) return '';
    const round = this.match.rounds[this.roundIdx];
    const frames = this.curFrames;
    const dState = this.getDisplayState(frame, viewerSeat);

    const dealtRowTiles: string[] = [];
    const liveRowTiles: string[] = [];

    const yamaCell = (tileId: number, cls: string, tip = ''): string =>
      `<span class="rv-yama-tile ${cls}"${tip ? ` title="${esc(tip)}"` : ''}>${renderTileSvg(tileId, 'sm')}</span>`;

    if (round?.initialWall && round.initialWall.length === 144) {
      const wall = round.initialWall;
      const isStackDeal = round.wallDealStyle !== 'sequential';

      // 1) Initial 52 dealt tiles (wall[0..51])
      for (let i = 0; i < 52; i++) {
        const ownerSeat = isStackDeal
          ? i < 48
            ? Math.floor(i / 4) % 4
            : i - 48
          : Math.floor(i / 13);
        const cls = ownerSeat === viewerSeat ? 'is-dealt-self' : 'is-past';
        dealtRowTiles.push(yamaCell(wall[i], cls));
      }

      // 2) Continuous 92-tile live wall (wall[52..143]) — NO dead wall (왕패 없음)!
      // Front draws advance from index 0 upward; flower/kong replacements draw from index 91 downward.
      const totalLive = 92;
      const frontDone = Math.min(totalLive, dState.frontDrawsDone);
      const backDone = Math.min(totalLive - frontDone, dState.backDrawsDone);
      const backStartIdx = totalLive - backDone;

      for (let i = 0; i < totalLive; i++) {
        let cls = 'is-future';
        let tip = '남은 패산 (사용 가능)';
        if (i < frontDone) {
          cls = 'is-past';
          tip = '앞패산 쯔모 완료';
        } else if (i >= backStartIdx) {
          cls = 'is-back-used';
          tip = '끝단 보충 (화패 · 공상패)';
        }
        liveRowTiles.push(yamaCell(wall[52 + i], cls, tip));
      }
    } else {
      // Fallback for older saved matches without `initialWall`
      const dealEv = round?.events.find((e) => e.type === 'deal' && e.hands);
      if (dealEv?.hands) {
        for (let s = 0; s < 4; s++) {
          const cls = s === viewerSeat ? 'is-dealt-self' : 'is-past';
          for (const t of dealEv.hands[s] ?? []) {
            dealtRowTiles.push(yamaCell(t, cls));
          }
        }
      }
      const frontEvents: Array<{ tile: number; stepIdx: number }> = [];
      const backEvents: Array<{ tile: number; stepIdx: number }> = [];
      let prevBackDraws = 0;
      let prevFrontDraws = 0;
      for (const fr of frames) {
        if (fr.state.frontDrawsDone > prevFrontDraws && fr.event.tile !== undefined) {
          frontEvents.push({ tile: fr.event.tile, stepIdx: fr.stepIdx });
        }
        if (fr.state.backDrawsDone > prevBackDraws && fr.event.tile !== undefined) {
          backEvents.push({ tile: fr.event.tile, stepIdx: fr.stepIdx });
        }
        prevFrontDraws = fr.state.frontDrawsDone;
        prevBackDraws = fr.state.backDrawsDone;
      }
      for (const item of frontEvents) {
        liveRowTiles.push(yamaCell(item.tile, item.stepIdx <= frame.stepIdx ? 'is-past' : 'is-future'));
      }
      const unknownLive = Math.max(0, 92 - frontEvents.length - backEvents.length);
      for (let i = 0; i < unknownLive; i++) {
        liveRowTiles.push(yamaCell(-1, 'is-unknown'));
      }
      for (let i = backEvents.length - 1; i >= 0; i--) {
        const item = backEvents[i];
        liveRowTiles.push(
          yamaCell(item.tile, item.stepIdx <= frame.stepIdx ? 'is-back-used' : 'is-future', '끝단 보충 (화패 · 공상패)'),
        );
      }
    }

    return `
      <div class="rv-yama-backdrop" id="rv-wall-modal" role="dialog" aria-modal="true" aria-label="패산">
        <div class="rv-yama-box">
          <div class="rv-yama-meta">
            <span><b>국표 패산</b> · 왕패 없음 (144매 전량 사용)</span>
            <span>앞 쯔모 <b>${dState.frontDrawsDone}</b> · 끝단 보충(화/깡) <b>${dState.backDrawsDone}</b> · 잔여 <b>${dState.wallRemaining}</b>장</span>
          </div>
          <div class="rv-yama-scroll">
            ${dealtRowTiles.length ? `<div class="rv-yama-grid">${dealtRowTiles.join('')}</div><div class="rv-yama-sep"></div>` : ''}
            <div class="rv-yama-grid">${liveRowTiles.join('')}</div>
          </div>
        </div>
      </div>
    `;
  }

  private computeRealDealInMap(
    frame: ReplayStepFrame,
    viewerSeat: number,
    roundWind: number,
  ): Map<number, Array<{ seat: number; fan: number }>> {
    const map = new Map<number, Array<{ seat: number; fan: number }>>();
    const dState = this.getDisplayState(frame, viewerSeat);
    if (!this.showDealInTiles || dState.isEnd) return map;

    const vis = new Array<number>(34).fill(0);
    for (let s = 0; s < 4; s++) {
      for (const rv of dState.rivers[s]) {
        if (!rv.claimed && rv.tile >= 0 && rv.tile < 34) vis[rv.tile]++;
      }
      for (const m of dState.melds[s]) {
        for (const t of m.tiles) {
          if (t >= 0 && t < 34) vis[t]++;
        }
      }
    }

    for (let s = 0; s < 4; s++) {
      if (s === viewerSeat) continue;
      const conc = dState.hands[s];
      const melds = dState.melds[s];
      // Waiting opponent has 13 - 3 * melds.length concealed tiles
      if (conc.length + melds.length * 3 !== 13) continue;
      const scoreHand = buildScoreHand(conc, melds);
      const waits = evaluateTenpaiWaits(scoreHand, vis, TileId.E + s, TileId.E + roundWind);
      for (const w of waits) {
        if (!w.canRonHu || w.ronScore.totalScore < MINIMUM_HU_SCORE) continue;
        const arr = map.get(w.tile) ?? [];
        arr.push({ seat: s, fan: w.ronScore.totalScore });
        map.set(w.tile, arr);
      }
    }
    return map;
  }

  private getCompareCacheKey(viewerSeat: number): string {
    return `${this.roundIdx}:${this.stepIdx}:${viewerSeat}`;
  }

  private buildDecisionCtxForCurrentView(
    frame: ReplayStepFrame,
    viewerSeat: number,
  ): AiDecisionContext | null {
    if (frame.decisionCtx && frame.actorSeat === viewerSeat) {
      return frame.decisionCtx;
    }
    const hand = frame.state.hands[viewerSeat] ?? [];
    const melds = frame.state.melds[viewerSeat] ?? [];
    if (hand.length + melds.length * 3 !== 14) return null;
    const uniqueTiles = Array.from(new Set(hand.filter((t) => t >= 0 && t < 34)));
    if (uniqueTiles.length === 0) return null;
    const legalActions: McrLegalAction[] = uniqueTiles.map((tile) => ({ type: 'discard', tile }));
    const round = this.match.rounds[this.roundIdx];
    const eventsSoFar = round ? round.events.slice(0, frame.stepIdx + 1) : [];
    return {
      seat: viewerSeat,
      roundWind: frame.state.roundWind,
      hand: [...hand],
      drawnTile: frame.state.drawnTiles[viewerSeat],
      melds: frame.state.melds,
      flowers: frame.state.flowers,
      rivers: frame.state.rivers,
      wallRemaining: frame.state.wallRemaining,
      visibleCounts: [...frame.state.visibleCounts],
      lastDiscarder: frame.state.lastDiscarder,
      lastDiscardedTile: frame.state.lastDiscardedTile,
      phase: 'turn',
      legalActions,
      roundEvents: eventsSoFar,
    };
  }

  private async runMultiModelCompare(): Promise<void> {
    if (this.comparingModels) return;
    const frame = this.curFrame;
    const round = this.match.rounds[this.roundIdx];
    if (!frame || !round) return;
    const viewerSeat = Math.max(0, round.seatToPlayer.indexOf(this.focusPlayerIdx));
    const ctx = this.buildDecisionCtxForCurrentView(frame, viewerSeat);
    if (!ctx) {
      this.compareStatusText = '현재 시점 손패가 14장 타패·후로 국면일 때 모델 비교를 실행할 수 있어요.';
      this.render();
      return;
    }
    const targets = this.getSelectedModels();
    if (targets.length === 0) {
      this.compareStatusText = '설치된 딥러닝 AI 모델이 없어요. 먼저 모델을 다운로드해 주세요.';
      this.render();
      return;
    }

    const cmpKey = this.getCompareCacheKey(viewerSeat);
    const existing = this.compareCache.get(cmpKey) ?? [];
    const byId = new Map(existing.map((e) => [e.id, e]));

    // Only run ONNX inference for selected engines not already covered by full-match reviews!
    const needRun = targets.filter((m) => {
      const saved = getSavedMatchReview(this.match, this.focusPlayerIdx, m.id);
      const hasSavedStep = saved?.decisions.some(
        (d) => d.roundIndex === this.roundIdx && d.stepIdx === this.stepIdx,
      );
      return !hasSavedStep;
    });

    if (needRun.length === 0) {
      this.compareStatusText = `✓ 선택된 ${targets.length}종 복기 데이터로 즉시 비교 중`;
      this.render();
      return;
    }

    this.comparingModels = true;
    this.compareStatusText = `선택한 ${needRun.length}개 AI 모델 비교 준비 중…`;
    this.render();

    try {
      for (let i = 0; i < needRun.length; i++) {
        const m = needRun[i];
        this.compareStatusText = `${m.shortName} 추론 중 (${i + 1}/${needRun.length})…`;
        const stEl = this.container.querySelector<HTMLElement>('#rv-cmp-status');
        if (stEl) stEl.textContent = this.compareStatusText;
        const out = this.aiProvider.evaluateForAssist
          ? (await this.aiProvider.evaluateForAssist(m.id, ctx, true)) ??
            (await this.aiProvider.chooseAction(m.id, ctx))
          : await this.aiProvider.chooseAction(m.id, ctx);
        byId.set(m.id, {
          id: m.id,
          name: m.name,
          shortName: m.shortName,
          color: m.color,
          output: out,
        });
      }
      this.compareCache.set(cmpKey, Array.from(byId.values()));
      if (!this.activeCompareModelId || !targets.some((t) => t.id === this.activeCompareModelId)) {
        this.activeCompareModelId = targets[0]?.id ?? null;
      }
      this.compareStatusText = `✓ 선택한 ${targets.length}개 모델 비교 완료`;
    } catch (err) {
      this.compareStatusText = `비교 실패: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      this.comparingModels = false;
      this.render();
    }
  }

  private openCurrentFrameInStudio(): void {
    const frame = this.curFrame;
    const round = this.match.rounds[this.roundIdx];
    const snap = this.lastRenderedSnap;
    if (!frame || !round || !snap) return;
    const viewerSeat = Math.max(0, round.seatToPlayer.indexOf(this.focusPlayerIdx));
    const dState = this.getDisplayState(frame, viewerSeat);
    const seed: ScenarioStudioSeed = {
      roundWind: round.roundWind,
      roundNumber: round.roundNumber,
      viewerSeat,
      turnNumber: frame.turnNumber,
      wallRemaining: dState.wallRemaining,
      hand: [...(dState.hands[viewerSeat] ?? [])],
      drawnTile: dState.drawnTiles[viewerSeat],
      melds: dState.melds,
      flowers: dState.flowers,
      rivers: dState.rivers,
      scores: [snap.seats[0].score, snap.seats[1].score, snap.seats[2].score, snap.seats[3].score],
      seatNames: [snap.seats[0].name, snap.seats[1].name, snap.seats[2].name, snap.seats[3].name],
      roundEvents: round.events.slice(0, frame.stepIdx + 1),
    };
    openScenarioStudioModal({ aiProvider: this.aiProvider, seed });
  }

  private openCurrentFrameNanikiru(): void {
    const frame = this.curFrame;
    const round = this.match.rounds[this.roundIdx];
    const snap = this.lastRenderedSnap;
    if (!frame || !round || !snap) return;
    const viewerSeat = Math.max(0, round.seatToPlayer.indexOf(this.focusPlayerIdx));
    const curDec = this.getCurrentReviewedDecision();
    const activeRev = this.getActiveReviewForPov();
    const cmpList = this.getEffectiveCompareEntries(viewerSeat);

    const models: McrNanikiruModelRec[] = [];
    if (cmpList.length > 0) {
      for (const item of cmpList) {
        const top = item.output.candidates[0];
        models.push({
          id: item.id,
          name: item.name,
          shortName: item.shortName,
          color: item.color,
          bestLabel: top?.label ?? '',
          bestTile: top?.action.type === 'discard' ? top.action.tile : undefined,
          bestProb: top?.prob ?? 0,
          actualLabel: curDec?.actualLabel,
          candidates: item.output.candidates.slice(0, 4).map((c) => ({
            label: c.label,
            tile: c.action.type === 'discard' ? c.action.tile : undefined,
            prob: c.prob,
            ev: c.ev,
            dealInProb: c.dealInProb,
            eightFanProb: c.eightFanProb,
          })),
        });
      }
    } else if (curDec && activeRev) {
      const mInfo = MCR_MODEL_MAP.get(activeRev.modelId);
      const top = curDec.candidates[0];
      models.push({
        id: activeRev.modelId,
        name: activeRev.modelName,
        shortName: mInfo?.shortName ?? activeRev.modelName,
        color: getModelAccentColor(activeRev.modelId),
        bestLabel: curDec.aiTopLabel,
        bestTile: top?.action.type === 'discard' ? top.action.tile : undefined,
        bestProb: curDec.aiTopProb,
        actualLabel: curDec.actualLabel,
        actualProb: curDec.actualProb,
        candidates: curDec.candidates.slice(0, 4).map((c) => ({
          label: c.label,
          tile: c.action.type === 'discard' ? c.action.tile : undefined,
          prob: c.prob,
          ev: c.ev,
          dealInProb: c.dealInProb,
          eightFanProb: c.eightFanProb,
        })),
      });
    }

    const dState = this.getDisplayState(frame, viewerSeat);
    const nkSnap: McrNanikiruSnapshot = {
      roundWind: round.roundWind,
      roundNumber: round.roundNumber,
      turnNumber: frame.turnNumber,
      wallRemaining: dState.wallRemaining,
      viewerSeat,
      seatNames: [snap.seats[0].name, snap.seats[1].name, snap.seats[2].name, snap.seats[3].name],
      scores: [snap.seats[0].score, snap.seats[1].score, snap.seats[2].score, snap.seats[3].score],
      flowers: [
        snap.seats[0].flowers.length,
        snap.seats[1].flowers.length,
        snap.seats[2].flowers.length,
        snap.seats[3].flowers.length,
      ],
      rivers: dState.rivers,
      melds: dState.melds,
      hand: [...(dState.hands[viewerSeat] ?? [])],
      hasDrawn: snap.seats[viewerSeat].hasDrawn,
      actualLabel: curDec?.actualLabel,
      models,
    };
    openMcrNanikiruModal(nkSnap);
  }

  /**
   * Left-side collapsible display/tool dock matching in-game `.mcr-3d-left-dock` (`정·화·후·보·텐·역·AI`).
   */
  private renderLeftDisplayDockHtml(): string {
    return `
      <div class="mcr-3d-left-dock rv-left-dock ${this.dockExpanded ? 'is-expanded' : ''}" role="toolbar" aria-label="복기 표시 옵션 툴바">
        <button type="button" class="dock-btn ${this.showAllHands ? 'is-on' : ''}" id="rv-dock-hands" title="다른 사람 손패 전부 표시">
          <span class="dk-k">손</span><span class="dk-l">손패 표시</span>
        </button>
        <button type="button" class="dock-btn ${this.showDealInTiles ? 'is-on' : ''}" id="rv-dock-dealin" title="상대 8점+ 텐파이 방총패 및 방총률 표시">
          <span class="dk-k">방</span><span class="dk-l">방총패 표시</span>
        </button>
        <button type="button" class="dock-btn ${this.fxEnabled ? 'is-on' : ''}" id="rv-dock-fx" title="타패 · 보화 · 후로 · 화료 연출 재생">
          <span class="dk-k">연</span><span class="dk-l">연출 재생</span>
        </button>
        <button type="button" class="dock-btn ${this.showSeatPlates ? 'is-on' : ''}" id="rv-dock-plates" title="탁자 위 상대 플레이어 이름표 표시/숨김 (패보 기본 숨김)">
          <span class="dk-k">명</span><span class="dk-l">플레이어 표시</span>
        </button>
        <button type="button" class="dock-btn ${this.showNicknames ? 'is-on' : ''}" id="rv-dock-nicks" title="닉네임 표시 (끄면 방위명만 표시)">
          <span class="dk-k">닉</span><span class="dk-l">닉네임 표시</span>
        </button>
        <button type="button" class="dock-btn ${this.showWallOpen ? 'is-on' : ''}" id="rv-dock-wall" title="남은 패산 · 향후 쯔모 · 끝단 보충 보기">
          <span class="dk-k">산</span><span class="dk-l">패산 보기</span>
        </button>
        <button type="button" class="dock-btn" id="rv-dock-studio" title="현재 국면 자유 편집 · 이어치기 (What-If)">
          <span class="dk-k">편</span><span class="dk-l">국면 편집</span>
        </button>
        <button type="button" class="dock-btn" id="rv-dock-nanikiru" title="현재 국면 나니키루 PNG 이미지 생성">
          <span class="dk-k">짤</span><span class="dk-l">나니키루</span>
        </button>
        <button type="button" class="dock-toggle" id="rv-dock-toggle" title="${this.dockExpanded ? '접기' : '표시 옵션 펼치기'}">
          <span class="rv-dk-desk-ico">${this.dockExpanded ? '◀' : '▶'}</span>
          <span class="rv-dk-mob-ico">${this.dockExpanded ? '✕ 닫기' : '⚙ 옵션'}</span>
        </button>
      </div>
    `;
  }

  private renderActionTokenHtml(action: McrLegalAction, label: string, size: 'sm' | 'xs' = 'sm'): string {
    const xsCls = size === 'xs' ? 'is-xs' : '';
    // Chi: show the 2 consumed hand tiles + highlighted called tile as a clear 3-tile sequence meld!
    if (action.type === 'chi') {
      const c = action.consume;
      const called = action.tile;
      if (c && c.length === 2 && called !== undefined && called >= 0 && called < 34) {
        const seq = [c[0], c[1], called].sort((a, b) => a - b);
        const tilesHtml = seq
          .map((t) =>
            renderTileSvg(
              t,
              'sm',
              [xsCls, t === called ? 'is-called-chi' : ''].filter(Boolean).join(' '),
              `title="${esc(tileNameKo(t))}${t === called ? ' (치 대상패)' : ' (손패 소모)'}"`,
            ),
          )
          .join('');
        const text = `치 ${tileNameKo(c[0])}·${tileNameKo(c[1])}`;
        return `<span class="rv-act-tok is-chi"><span class="rv-act-seq">${tilesHtml}</span><span class="rv-act-tok-lbl">${esc(text)}</span></span>`;
      }
    }
    if (action.tile !== undefined && action.tile >= 0 && action.tile < 34) {
      const text =
        action.type === 'discard'
          ? tileNameKo(action.tile)
          : label || tileNameKo(action.tile);
      return `<span class="rv-act-tok">${renderTileSvg(action.tile, 'sm', xsCls)}<span class="rv-act-tok-lbl">${esc(text)}</span></span>`;
    }
    return `<span class="rv-act-tok is-verb"><span class="rv-act-tok-lbl">${esc(label)}</span></span>`;
  }

  private actionKey(action: McrLegalAction): string {
    if (action.type === 'skip' || action.type === 'hu') return action.type;
    if (action.type === 'chi') {
      return `chi:${action.chiMidTile ?? action.consume?.join(',') ?? action.tile ?? ''}`;
    }
    return `${action.type}:${action.tile ?? ''}`;
  }

  /**
   * Compact paipu-review-style MCR Assist strip (Shanten + 8-fan Target Routes + Tenpai waits).
   */
  private renderMcrAssistStripHtml(frame: ReplayStepFrame, viewerSeat: number): string {
    const dState = this.getDisplayState(frame, viewerSeat);
    if (dState.isEnd) return '';
    const hand = (dState.hands[viewerSeat] ?? []).filter((t) => t >= 0 && t < 34);
    const melds = dState.melds[viewerSeat] ?? [];
    if (hand.length === 0) return '';

    const pot = analyzeHandYakuPotential(
      hand,
      melds,
      dState.roundWind,
      viewerSeat,
      dState.visibleCounts,
    );
    const expected13 = 13 - melds.length * 3;
    const expected14 = 14 - melds.length * 3;

    let tenpaiHtml = '';
    if (hand.length === expected14) {
      const sh = buildScoreHand(hand, melds);
      const opts = evaluateDiscardTenpaiOptions(
        hand,
        sh.callBlocks,
        dState.visibleCounts,
        TileId.E + viewerSeat,
        TileId.E + dState.roundWind,
      );
      if (opts.size > 0) {
        const sorted = Array.from(opts.values()).sort(
          (a, b) =>
            Number(b.hasEligible8FanWait) - Number(a.hasEligible8FanWait) ||
            b.totalRemaining - a.totalRemaining ||
            b.maxFan - a.maxFan,
        );
        tenpaiHtml = `
          <div class="rv-assist-tenpai">
            ${sorted
              .slice(0, 3)
              .map(
                (o) => `
              <div class="rv-assist-trow">
                <span class="rv-at-disc">${renderTileSvg(o.discardTile, 'sm')}<b>${tileNameKo(o.discardTile)}</b></span>
                <span class="rv-at-waits">${o.waits
                  .slice(0, 4)
                  .map((w) => `${tileNameKo(w.tile)}(${w.remaining})`)
                  .join(' ')}</span>
                <span class="rv-at-pts ${o.hasEligible8FanWait ? 'is-ok' : 'is-warn'}">${o.hasEligible8FanWait ? `${o.maxFan}점` : '8점미만'}</span>
              </div>`,
              )
              .join('')}
          </div>
        `;
      }
    } else if (hand.length === expected13) {
      const sh = buildScoreHand(hand, melds);
      const waits = evaluateTenpaiWaits(
        sh,
        dState.visibleCounts,
        TileId.E + viewerSeat,
        TileId.E + dState.roundWind,
      );
      if (waits.length > 0) {
        const totRem = waits.reduce((s, w) => s + w.remaining, 0);
        tenpaiHtml = `
          <div class="rv-assist-tenpai">
            <div class="rv-assist-wchips">
              <span class="rv-assist-sub">대기 ${totRem}매</span>
              ${waits
                .slice(0, 5)
                .map((w) => {
                  const ok = w.canTsumoHu || w.canRonHu;
                  const pts = Math.max(w.tsumoScore.totalScore, w.ronScore.totalScore);
                  return `<span class="rv-aw-chip ${ok ? 'is-ok' : 'is-warn'}">${renderTileSvg(w.tile, 'sm')}<b>${w.remaining}</b><small>${pts}점</small></span>`;
                })
                .join('')}
            </div>
          </div>
        `;
      }
    }

    const shLabel =
      pot.bestShanten < 0 ? '화료형' : pot.bestShanten === 0 ? '텐파이' : `${pot.bestShanten}샹텐`;

    return `
      <div class="rv-tenpai-line">
        <div class="rv-tl-head">
          <span class="rv-shanten-pill ${pot.bestShanten <= 0 ? 'is-tenpai' : ''}">${shLabel}</span>
          ${pot.ukeireCount > 0 ? `<span class="rv-tl-meta">유효 ${pot.ukeireCount}장</span>` : ''}
          ${pot.currentMinGuaranteedPts > 0 ? `<span class="rv-tl-meta is-ok">확보 ${pot.currentMinGuaranteedPts}점+</span>` : ''}
          ${pot.specialAlert ? `<span class="rv-tl-meta is-special">${esc(pot.specialAlert)}</span>` : ''}
        </div>
        ${
          pot.routes.length > 0
            ? `<div class="rv-tl-routes">${pot.routes
                .slice(0, 3)
                .map(
                  (r) => `<span class="rv-tl-rchip tone-${r.tone}" title="${esc(r.summary)}"><b>${esc(r.nameKo)}</b> <small>${r.points}점</small></span>`,
                )
                .join('')}</div>`
            : ''
        }
        ${tenpaiHtml}
      </div>
    `;
  }

  /**
   * Builds paipu-review style interactive severity timeline bars for the current round.
   */
  private renderTimelineHtml(): string {
    const rev = this.getActiveReviewForPov();
    if (!rev) return '';
    const roundDecs = rev.decisions.filter((d) => d.roundIndex === this.roundIdx);
    if (roundDecs.length === 0) return '';
    return roundDecs
      .map((d) => {
        const isCur = d.stepIdx === this.stepIdx;
        const h =
          d.severity === 'critical'
            ? 24
            : d.severity === 'bad'
              ? 19
              : d.severity === 'minor'
                ? 13
                : d.severity === 'good'
                  ? 8
                  : 5;
        return `<button type="button" class="rv-tl-col ${isCur ? 'active' : ''}" data-jump-step="${d.stepIdx}" title="${d.turnNumber}순 · ${esc(d.actualLabel)} (${SEVERITY_LABEL[d.severity]} · 추천 ${esc(d.aiTopLabel)})"><span class="rv-tl-bar sev-${d.severity} ${isCur ? 'active' : ''}" style="height:${h}px"></span></button>`;
      })
      .join('');
  }

  /**
   * Compact tile/verb action renderer tailored for `paipu-review` Simple UI `.rv-min-vs` boxes.
   */
  private renderMinimalActionHtml(action: McrLegalAction, label: string): string {
    if (action.type === 'discard' && action.tile !== undefined && action.tile >= 0 && action.tile < 34) {
      return renderTileSvg(action.tile, 'sm', 'rv-min-tile', `title="${esc(tileNameKo(action.tile))}"`);
    }
    if (action.type === 'chi') {
      const c = action.consume;
      const called = action.tile;
      if (c && c.length === 2 && called !== undefined && called >= 0 && called < 34) {
        const seq = [c[0], c[1], called].sort((a, b) => a - b);
        const tilesHtml = seq
          .map((t) =>
            renderTileSvg(
              t,
              'sm',
              ['rv-min-chi-tile', t === called ? 'is-called-chi' : ''].filter(Boolean).join(' '),
              `title="${esc(tileNameKo(t))}"`,
            ),
          )
          .join('');
        return `<span class="rv-min-vs-call"><span class="rv-act-seq">${tilesHtml}</span><span class="rv-min-vs-subverb">치</span></span>`;
      }
    }
    if (action.tile !== undefined && action.tile >= 0 && action.tile < 34) {
      const verb =
        action.type === 'pon'
          ? '퐁'
          : action.type === 'daiminkan' || action.type === 'ankan' || action.type === 'shominkan'
            ? '깡'
            : label;
      return `<span class="rv-min-vs-call">${renderTileSvg(action.tile, 'sm', 'rv-min-tile')}<span class="rv-min-vs-subverb">${esc(verb)}</span></span>`;
    }
    return `<span class="rv-min-vs-verb">${esc(label || (action.type === 'skip' ? '패스' : action.type === 'hu' ? '후' : ''))}</span>`;
  }

  /**
   * paipu-review Simple UI (`uiMode === 'minimal'`) compact 2-column bottom deck
   * (Left: 2×4 thumb nav grid, Right: glanceable VS box + 2-row filter/AI-cycle/tools).
   */
  private renderMinimalDeckHtml(
    frame: ReplayStepFrame,
    viewerSeat: number,
    roundLabelKo: string,
  ): string {
    const dec = this.getCurrentReviewedDecision();
    const rev = this.getActiveReviewForPov();
    const cmpList = this.getEffectiveCompareEntries(viewerSeat);
    const activeCmp =
      cmpList.length > 0
        ? (cmpList.find((x) => x.id === this.activeCompareModelId) ?? cmpList[0])
        : null;

    const povReviewedIdsMin = new Set(this.getSavedReviewsForPov().map((r) => r.modelId));
    const reviewedPool = this.availableModels.filter((m) => povReviewedIdsMin.has(m.id));
    const cyclePool =
      reviewedPool.length > 0
        ? reviewedPool
        : this.getSelectedModels().length > 0
          ? this.getSelectedModels()
          : this.availableModels;
    const curModelId =
      activeCmp?.id ?? rev?.modelId ?? this.reviewModelId ?? cyclePool[0]?.id ?? '';
    const curIdx = cyclePool.findIndex((m) => m.id === curModelId);
    const curModelInfo = activeCmp
      ? { id: activeCmp.id, name: activeCmp.shortName, color: activeCmp.color }
      : rev && (!this.activeCompareModelId || this.activeCompareModelId === rev.modelId)
        ? {
            id: rev.modelId,
            name: MCR_MODEL_MAP.get(rev.modelId)?.shortName ?? rev.modelName,
            color: getModelAccentColor(rev.modelId),
          }
        : cyclePool[curIdx >= 0 ? curIdx : 0]
          ? {
              id: cyclePool[curIdx >= 0 ? curIdx : 0].id,
              name: cyclePool[curIdx >= 0 ? curIdx : 0].shortName,
              color: cyclePool[curIdx >= 0 ? curIdx : 0].color,
            }
          : null;

    const hasMultiModels = cyclePool.length >= 2;
    const safeIdx = curIdx >= 0 ? curIdx : 0;
    const nextModel = hasMultiModels
      ? cyclePool[(safeIdx + 1) % cyclePool.length]
      : null;
    const prevModel = hasMultiModels
      ? cyclePool[(safeIdx - 1 + cyclePool.length) % cyclePool.length]
      : null;

    const filterMeta = this.getBlunderFilterMeta();
    const bestCand = activeCmp?.output.candidates[0] ?? dec?.candidates[0] ?? null;
    const actualProbForActive =
      dec && activeCmp
        ? activeCmp.output.candidates.find(
            (c) => this.actionKey(c.action) === this.actionKey(dec.actualAction),
          )?.prob ?? 0
        : dec?.actualProb ?? 0;
    const isMatch =
      dec && bestCand
        ? this.actionKey(bestCand.action) === this.actionKey(dec.actualAction)
        : false;

    const vsHtml =
      dec && bestCand
        ? `
          <div class="rv-min-vs is-sev-${dec.severity}">
            <div class="rv-min-vs-item is-ai">
              <span class="rv-min-vs-lbl">AI <b>${Math.round(bestCand.prob * 100)}%</b></span>
              <div class="rv-min-vs-body">${this.renderMinimalActionHtml(bestCand.action, bestCand.label)}</div>
            </div>
            <span class="rv-min-vs-eq ${isMatch ? 'is-eq' : 'is-neq'}">${isMatch ? '=' : '&gt;'}</span>
            <div class="rv-min-vs-item is-me ${isMatch ? 'is-match' : ''}">
              <span class="rv-min-vs-lbl">내 선택 <b>${Math.round(actualProbForActive * 100)}%</b></span>
              <div class="rv-min-vs-body">${this.renderMinimalActionHtml(dec.actualAction, dec.actualLabel)}</div>
            </div>
          </div>
        `
        : bestCand
          ? `
            <div class="rv-min-vs">
              <div class="rv-min-vs-item is-ai" style="flex:1">
                <span class="rv-min-vs-lbl">AI 추천 <b>${Math.round(bestCand.prob * 100)}%</b></span>
                <div class="rv-min-vs-body">${this.renderMinimalActionHtml(bestCand.action, bestCand.label)}</div>
              </div>
            </div>
          `
          : `<div class="rv-min-idle">${
              rev
                ? `${esc(roundLabelKo)} · ${frame.turnNumber}순`
                : `<button type="button" class="mp-btn mp-btn-sm mp-btn-primary" id="rv-run-ai" ${this.reviewing || this.availableModels.length === 0 ? 'disabled' : ''}>${this.reviewing ? 'AI 복기 중…' : 'AI 복기 실행'}</button>`
            }</div>`;

    const tlHtml = this.renderTimelineHtml();
    const canCompareNow = this.buildDecisionCtxForCurrentView(frame, viewerSeat) !== null;
    const swapSvg = `<svg class="rv-min-m-sw" width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>`;
    const filterSvg = `<svg class="rv-min-flt-ico" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>`;

    const modelBadgeHtml = curModelInfo
      ? nextModel
        ? `<button type="button" class="rv-min-model-tag is-switchable" data-rv-cycle-model="${esc(nextModel.id)}" title="${esc(nextModel.shortName)}${koRoParticle(nextModel.shortName)} 전환"><i class="rv-leg-swatch" style="background:${esc(curModelInfo.color)}"></i><span>${esc(curModelInfo.name)}</span>${swapSvg}</button>`
        : `<span class="rv-min-model-tag"><i class="rv-leg-swatch" style="background:${esc(curModelInfo.color)}"></i><span>${esc(curModelInfo.name)}</span></span>`
      : '';

    const aiCycleBtnHtml = nextModel
      ? `<button type="button" class="rv-min-tool is-ai-cycle" data-rv-cycle-model="${esc(nextModel.id)}" ${this.comparingModels ? 'disabled' : ''} style="--prev-ai-c:${esc(prevModel?.color ?? curModelInfo?.color ?? '#6366f1')};--cur-ai-c:${esc(curModelInfo?.color ?? '#6366f1')};--next-ai-c:${esc(nextModel.color)};" title="${esc(nextModel.shortName)}${koRoParticle(nextModel.shortName)} 전환">
          <span class="rv-ai-peek is-prev" aria-hidden="true"></span>
          <span class="rv-ai-cycle-stack">
            <span class="rv-ai-cycle-top"><i class="rv-leg-swatch" style="background:${esc(nextModel.color)}"></i><span class="rv-ai-cycle-lbl">${esc(nextModel.shortName)}</span></span>
            <span class="rv-ai-cycle-sub">${this.comparingModels ? '추론 중…' : `${koRoParticle(nextModel.shortName)} 전환`}</span>
          </span>
          <span class="rv-ai-peek is-next" aria-hidden="true"></span>
        </button>`
      : `<span class="rv-min-tool is-ai-cycle is-single" style="--cur-ai-c:${esc(curModelInfo?.color ?? '#6366f1')};"><i class="rv-leg-swatch" style="background:${esc(curModelInfo?.color ?? '#6366f1')}"></i><span class="rv-ai-cycle-lbl">${esc(curModelInfo?.name ?? 'AI')}</span></span>`;

    const selectedMinAbbrs = this.getSelectedModels().map((m) => m.abbr).join('·');
    const row1LeftHtml = rev
      ? `<button type="button" class="rv-min-tool is-filter ${filterMeta.cls}" id="rv-min-filter" title="악수 / 대악수 / 불일치 필터 전환">${filterSvg}<span class="rv-min-flt-txt">${filterMeta.lbl}</span><span class="rv-min-flt-cnt">${filterMeta.cnt}</span>${swapSvg}</button>`
      : `<button type="button" class="rv-min-tool is-run-ai" id="rv-run-ai" ${this.reviewing || this.availableModels.length === 0 ? 'disabled' : ''} title="선택된 AI(${esc(selectedMinAbbrs || 'AI')})로 전체 복기">${this.reviewing ? '복기 중…' : selectedMinAbbrs ? `AI 복기 · ${esc(selectedMinAbbrs)}` : 'AI 복기'}</button>`;

    const minNavBlunderHtml = rev
      ? `
          <button type="button" class="rv-min-btn is-bad ${filterMeta.cls}" id="rv-prev-blunder" ${filterMeta.cnt === 0 ? 'disabled' : ''} title="이전 ${filterMeta.lbl} (Shift+↑)">‹ 이전 ${filterMeta.lbl}</button>
          <button type="button" class="rv-min-btn is-bad ${filterMeta.cls}" id="rv-next-blunder" ${filterMeta.cnt === 0 ? 'disabled' : ''} title="다음 ${filterMeta.lbl} (Shift+↓)">다음 ${filterMeta.lbl} ›</button>
        `
      : '';
    const minPickerHtml = this.showMinRoundPicker
      ? this.renderRoundPickerHtml('is-inline')
      : this.showMinTurnPicker
        ? this.renderTurnPickerHtml(viewerSeat, 'is-inline')
        : '';

    return `
      <div class="rv-min-deck" id="rv-min-deck">
        ${tlHtml ? `<div class="rv-min-pc-tl"><div class="rv-timeline">${tlHtml}</div></div>` : ''}
        <div class="rv-min-nav-grid">
          <button type="button" class="rv-min-btn" id="rv-prev-round" title="이전 국 ([)">‹ 이전 국</button>
          <button type="button" class="rv-min-btn" id="rv-next-round" title="다음 국 (])">다음 국 ›</button>
          <button type="button" class="rv-min-btn is-sub" id="rv-prev-step" title="이전 타패 (←)">‹ 이전 타패</button>
          <button type="button" class="rv-min-btn is-sub" id="rv-next-step" title="다음 타패 (→)">다음 타패 ›</button>
          ${minNavBlunderHtml}
          <button type="button" class="rv-min-btn" id="rv-prev-turn" title="이전 순 (↑)">‹ 이전 순</button>
          <button type="button" class="rv-min-btn" id="rv-next-turn" title="다음 순 (↓)">다음 순 ›</button>
        </div>
        <div class="rv-min-info-col">
          <div class="rv-min-glance-box">
            <div class="rv-min-glance-hd">
              <div class="rv-min-rnd-btns">
                <button type="button" class="rv-turn-chip-btn ${this.showMinRoundPicker ? 'is-active' : ''}" id="rv-min-round-btn" title="클릭해 국 선택">${esc(roundLabelKo)} ▾</button>
                <button type="button" class="rv-turn-chip-btn ${this.showMinTurnPicker ? 'is-active' : ''}" id="rv-min-turn-btn" title="클릭해 순 선택">${frame.turnNumber}순 ▾</button>
              </div>
              ${modelBadgeHtml}
            </div>
            ${minPickerHtml}
            ${vsHtml}
          </div>
          <div class="rv-min-foot-btns">
            <div class="rv-min-foot-row1">
              ${row1LeftHtml}
              ${aiCycleBtnHtml}
            </div>
            <div class="rv-min-foot-row2">
              <button type="button" class="rv-min-tool" id="rv-open-studio-btn" title="현재 국면 자유 편집 · 이어치기">편집</button>
              <button type="button" class="rv-min-tool" id="rv-open-nanikiru-btn" title="나니키루 PNG 이미지 생성">이미지</button>
              <button type="button" class="rv-min-tool" id="rv-run-compare-btn" ${this.comparingModels || !canCompareNow || this.availableModels.length === 0 ? 'disabled' : ''} title="설치된 모든 AI 모델 동시 비교">${this.comparingModels ? '비교…' : '비교'}</button>
              <button type="button" class="rv-min-tool is-detail" data-rv-uimode="detail" title="상세 UI로 전환">상세 UI</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  /**
   * paipu-review 2-section Right Column (`.rv-side-col`):
   *  - Top `.rv-dcard` (scrollable): VS card + Engine Compare Matrix + MCR Assist Strip + EV/Match chart
   *  - Bottom `.rv-controls-dock` (locked at bottom-right!): Round selector + KPIs + Model strip + 4x2 Nav Grid (`← 악수`/`악수 →`) + Timeline + Simple UI toggle
   */
  private renderSidePanelHtml(
    frame: ReplayStepFrame,
    viewerSeat: number,
    roundLabelKo: string,
  ): string {
    if (this.uiMode === 'minimal') return '';
    const dec = this.getCurrentReviewedDecision();
    const rev = this.getActiveReviewForPov();
    const cmpList = this.getEffectiveCompareEntries(viewerSeat);
    const selectedModels = this.getSelectedModels();
    const hasNeuralModel = this.availableModels.length > 0;
    const canCompareNow = this.buildDecisionCtxForCurrentView(frame, viewerSeat) !== null;
    const povPlayerName =
      this.match.players.find((p) => p.playerIdx === this.focusPlayerIdx)?.name ?? '선택 플레이어';
    const povReviewedIds = new Set(this.getSavedReviewsForPov().map((r) => r.modelId));
    const reviewedModels = this.availableModels.filter((m) => povReviewedIds.has(m.id));
    const pendingReviewCount = selectedModels.filter((m) => !povReviewedIds.has(m.id)).length;

    // Compact engine filter bar: prioritize already-reviewed models first and tuck unreviewed ones behind `+ 추가`
    const primaryBarModels =
      povReviewedIds.size > 0 && !this.showAllReviewEngines
        ? this.availableModels.filter(
            (m) => povReviewedIds.has(m.id) || this.selectedModelIds.includes(m.id),
          )
        : this.availableModels;
    const hiddenEngineCount = this.availableModels.length - primaryBarModels.length;
    const engineFilterBarHtml =
      this.availableModels.length >= 2
        ? `<div class="rv-eng-filter-bar" aria-label="분석·비교할 AI 엔진 선택">
            <span class="rv-ef-lbl">${povReviewedIds.size > 0 ? '복기됨' : '엔진'}</span>
            <div class="rv-ef-chips">
              ${primaryBarModels
                .map((m) => {
                  const isOn = this.selectedModelIds.includes(m.id);
                  const isDone = povReviewedIds.has(m.id);
                  return `<button type="button" class="rv-ef-chip ${isOn ? 'is-on' : ''} ${isDone ? 'is-done' : ''}" data-rv-eng-toggle="${esc(m.id)}" style="--eng-c:${esc(m.color)}" data-tip="${esc(m.name)}" title="${esc(m.name)} · ${esc(m.styleTag)}${isDone ? ' · 전체 복기 완료' : ''}">
                    <i class="rv-leg-swatch" style="background:${esc(m.color)}"></i>
                    <span>${esc(m.abbr)}</span>
                    ${isDone ? '<em class="rv-ef-ok" aria-label="복기 완료">✓</em>' : ''}
                  </button>`;
                })
                .join('')}
              ${
                hiddenEngineCount > 0
                  ? `<button type="button" class="rv-ef-chip rv-ef-more-btn" id="rv-ef-expand-btn" title="복기하지 않은 다른 AI 엔진 보기">+${hiddenEngineCount} 더보기</button>`
                  : povReviewedIds.size > 0 && this.showAllReviewEngines && this.availableModels.length > reviewedModels.length
                    ? `<button type="button" class="rv-ef-chip rv-ef-more-btn" id="rv-ef-expand-btn" title="복기 완료된 엔진만 보기">접기</button>`
                    : ''
              }
            </div>
          </div>`
        : '';

    // 1. Top Analysis Card (`.rv-dcard`): VS Box + paipu-review Matrix Engine Compare + MCR Assist
    const activeCmp =
      cmpList.length > 0
        ? (cmpList.find((x) => x.id === this.activeCompareModelId) ?? cmpList[0])
        : null;
    const primaryModelName = activeCmp
      ? activeCmp.shortName
      : rev
        ? MCR_MODEL_MAP.get(rev.modelId)?.shortName ?? rev.modelName
        : selectedModels[0]?.shortName ?? 'AI';
    const primaryModelColor = activeCmp
      ? activeCmp.color
      : rev
        ? getModelAccentColor(rev.modelId)
        : selectedModels[0]?.color ?? '#3b82f6';

    let dcardBodyHtml = '';
    if (!hasNeuralModel) {
      dcardBodyHtml = `
        <div class="rv-dcard-empty">
          <span class="rv-need-neural-msg">AI 복기와 모델 비교는 딥러닝 모델 전용이에요.</span>
          <button class="mp-btn mp-btn-sm mp-btn-primary" id="rv-dl-mars-btn" ${this.downloadingReviewModel ? 'disabled' : ''}>
            ${this.downloadingReviewModel ? 'Aug-BC 다운로드 중…' : '⬇ 추천 코치 Aug-BC (28.7 MB) 바로 받기'}
          </button>
          <span id="rv-progress-txt" class="rv-prog-txt">${esc(this.reviewProgressText)}</span>
        </div>
      `;
    } else if (!dec && cmpList.length === 0) {
      dcardBodyHtml = `
        ${engineFilterBarHtml}
        <div class="rv-dcard-empty">
          <div class="rv-dcard-empty-title">${rev ? '현재 스텝은 분석 대상 타패·후로 국면이 아니에요.' : `${esc(povPlayerName)} 시점 AI 복기가 아직 없어요.`}</div>
          <p class="mp-sub" style="margin:0">${rev ? '우하단 ◀ 이전 / 다음 ▶ 또는 ← 악수 / 악수 → 버튼으로 이동할 수 있어요.' : `위에서 원하는 AI 엔진을 고른 뒤 전체 복기를 실행하거나, 대국 기록에서 미리 일괄 복기해 둘 수 있어요.`}</p>
          ${
            !rev || pendingReviewCount > 0
              ? `<button class="mp-btn mp-btn-sm mp-btn-primary" id="rv-run-ai-hero" ${this.reviewing ? 'disabled' : ''}>${this.reviewing ? '복기 분석 중…' : `선택 엔진(${selectedModels.length}종)으로 ${esc(povPlayerName)} 전체 복기`}</button>`
              : ''
          }
          ${
            canCompareNow
              ? `<button class="mp-btn mp-btn-sm" id="rv-run-compare-hero" ${this.comparingModels ? 'disabled' : ''}>${this.comparingModels ? '모델 비교 추론 중…' : `현재 국면만 선택 엔진 비교 (${selectedModels.length}종)`}</button>`
              : ''
          }
          <div id="rv-progress-txt" class="rv-prog-txt">${esc(this.reviewProgressText || this.compareStatusText)}</div>
        </div>
      `;
    } else {
      // Build paipu-review VS Card (when `dec` exists)
      let vsHtml = '';
      if (dec) {
        const isMatch = dec.severity === 'match';
        const aiPct = Math.round(dec.aiTopProb * 100);
        const actPct = Math.round(dec.actualProb * 100);
        vsHtml = `
          <div class="rv-dcard-head">
            <div class="rv-dcard-head-l">
              <span class="rv-turn-tag">${esc(roundLabelKo)} · ${dec.turnNumber}순</span>
              <span class="rv-verdict ${isMatch ? 'is-ok' : 'is-diff'}">${isMatch ? '✓ AI 일치' : `✕ ${SEVERITY_LABEL[dec.severity]}`}</span>
              ${dec.evLoss !== undefined && dec.evLoss >= 0.3 ? `<span class="rv-metric-pill is-neg">EV -${dec.evLoss.toFixed(1)}점</span>` : ''}
            </div>
            <div class="rv-dcard-head-r">
              ${dec.bestEightFan !== undefined ? `<span class="rv-metric-pill is-ok">8점 ${Math.round(dec.bestEightFan * 100)}%</span>` : ''}
              ${this.showDealInTiles && dec.actualDealIn !== undefined ? `<span class="rv-metric-pill ${dec.actualDealIn >= 0.07 ? 'is-neg' : ''}">방총 ${(dec.actualDealIn * 100).toFixed(1)}%</span>` : ''}
            </div>
          </div>

          <div class="rv-dcard-vs">
            <div class="rv-vs-col is-ai" style="--vs-fill:${Math.min(100, aiPct)}%">
              <div class="rv-vs-top">
                <span class="rv-vs-who">AI 추천</span>
                <span class="rv-vs-pct">${aiPct}%</span>
              </div>
              <div class="rv-vs-act">${this.renderActionTokenHtml(dec.aiTopAction, dec.aiTopLabel, 'sm')}</div>
            </div>
            <div class="rv-vs-mid ${isMatch ? 'is-eq' : 'is-neq'}">${isMatch ? '=' : '&gt;'}</div>
            <div class="rv-vs-col ${isMatch ? 'is-match' : 'is-act'}" style="--vs-fill:${Math.min(100, actPct)}%">
              <div class="rv-vs-top">
                <span class="rv-vs-who">실제 선택</span>
                <span class="rv-vs-pct">${actPct}%</span>
              </div>
              <div class="rv-vs-act">${this.renderActionTokenHtml(dec.actualAction, dec.actualLabel, 'sm')}</div>
            </div>
          </div>
          ${dec.explanationKo ? `<div class="rv-auto-explain">${esc(dec.explanationKo)}</div>` : ''}
        `;
      }

      // Build paipu-review Engine Compare Matrix Table (when cmpList.length >= 2) OR Single-Model Candidate Rows
      let matrixOrCandsHtml = '';
      if (cmpList.length >= 2) {
        const primaryEntry =
          cmpList.find((x) => x.id === this.activeCompareModelId) ?? cmpList[0];
        const companions = cmpList.filter((x) => x.id !== primaryEntry.id);
        const topKeys = cmpList.map((e) =>
          e.output.candidates[0] ? this.actionKey(e.output.candidates[0].action) : '',
        );
        const allAgree = topKeys.every((k) => k && k === topKeys[0]);

        // Unified action rows: top 5 of primary + top #1 of each companion + actual move
        const rowMap = new Map<
          string,
          { action: McrLegalAction; label: string; isActual: boolean; dealIn?: number; eightFan?: number }
        >();
        const addActionRow = (
          act: McrLegalAction,
          label: string,
          dealIn?: number,
          eightFan?: number,
        ) => {
          const k = this.actionKey(act);
          const isActual = Boolean(dec && this.actionKey(dec.actualAction) === k);
          const existing = rowMap.get(k);
          if (!existing) {
            rowMap.set(k, { action: act, label, isActual, dealIn, eightFan });
          } else {
            if (existing.dealIn === undefined && dealIn !== undefined) existing.dealIn = dealIn;
            if (existing.eightFan === undefined && eightFan !== undefined) existing.eightFan = eightFan;
          }
        };
        primaryEntry.output.candidates.slice(0, 5).forEach((c) => {
          addActionRow(c.action, c.label, c.dealInProb, c.eightFanProb);
        });
        companions.forEach((comp) => {
          const top = comp.output.candidates[0];
          if (top) addActionRow(top.action, top.label, top.dealInProb, top.eightFanProb);
        });
        if (dec) {
          addActionRow(dec.actualAction, dec.actualLabel, dec.actualDealIn, dec.actualEightFan);
        }

        const rows = Array.from(rowMap.entries());
        const showDiCol =
          this.showDealInTiles && rows.some(([, r]) => r.dealIn !== undefined && r.dealIn >= 0.01);
        const isDense = cmpList.length >= 4;

        const lookupProb = (
          entry: (typeof cmpList)[number],
          key: string,
        ): { prob: number | null; isTop: boolean; eightFan?: number } => {
          const idx = entry.output.candidates.findIndex((c) => this.actionKey(c.action) === key);
          if (idx < 0) return { prob: null, isTop: false };
          const c = entry.output.candidates[idx];
          return { prob: c.prob, isTop: idx === 0, eightFan: c.eightFanProb };
        };

        matrixOrCandsHtml = `
          <div class="rv-matrix">
            <div class="rv-matrix-head">
              <div class="rv-other-head-l">
                <span class="rv-matrix-title">엔진 비교 (${cmpList.length}종)</span>
                <span class="rv-agree-pill ${allAgree ? 'is-agree' : 'is-diff'}">${allAgree ? '✓ 엔진 일치' : '≠ 의견 다름'}</span>
              </div>
              <div class="rv-other-head-r">
                <button type="button" class="rv-other-switch-btn" id="rv-run-compare-btn" ${this.comparingModels ? 'disabled' : ''}>${this.comparingModels ? '비교 중…' : '다시 비교'}</button>
              </div>
            </div>
            <div class="rv-matrix-scroll">
              <div class="rv-matrix-tbl ${showDiCol ? 'has-di-col' : ''} ${isDense ? 'is-dense' : ''}" style="--rv-alt-cols:${companions.length}">
                <div class="rv-matrix-hdr">
                  <span>액션</span>
                  ${showDiCol ? `<span class="rv-mh-di">방총</span>` : ''}
                  <span class="rv-mh-engine is-primary" data-tip="${esc(primaryEntry.name)}" title="${esc(primaryEntry.name)} · ${esc(primaryEntry.styleTag)} (현재 기준)"><i class="rv-leg-swatch" style="background:${esc(primaryEntry.color)}"></i><span>${esc(primaryEntry.abbr)}</span></span>
                  ${companions
                    .map(
                      (comp) =>
                        `<button type="button" class="rv-mh-engine is-clickable" data-rv-cmp-pick="${esc(comp.id)}" data-tip="${esc(comp.name)}" title="${esc(comp.name)} · ${esc(comp.styleTag)} (클릭: 손패 막대 기준 전환)"><i class="rv-leg-swatch" style="background:${esc(comp.color)}"></i><span>${esc(comp.abbr)}</span></button>`,
                    )
                    .join('')}
                </div>
                ${rows
                  .map(([key, row]) => {
                    const pInfo = lookupProb(primaryEntry, key);
                    const pW = pInfo.prob !== null ? Math.min(100, pInfo.prob * 100).toFixed(1) : '0';
                    const compInfos = companions.map((comp) => ({
                      comp,
                      info: lookupProb(comp, key),
                    }));
                    const rowCls = `rv-matrix-row ${pInfo.isTop ? 'is-best' : ''} ${row.isActual ? 'is-actual' : ''}`;
                    return `
                      <div class="${rowCls}">
                        <div class="rv-cand-act">
                          ${this.renderActionTokenHtml(row.action, row.label, 'xs')}
                          ${row.isActual ? '<span class="rv-act-mini-tag">실제</span>' : ''}
                        </div>
                        ${
                          showDiCol
                            ? `<div class="rv-matrix-di-cell">${row.dealIn !== undefined ? `<span class="${row.dealIn >= 0.08 ? 'is-hi' : ''}">${(row.dealIn * 100).toFixed(1)}%</span>` : '–'}</div>`
                            : ''
                        }
                        <div class="rv-matrix-bars-cell">
                          <div class="rv-prob-stack">
                            <div class="rv-prob-track"><div class="rv-prob-fill" style="width:${pW}%;background:${esc(primaryEntry.color)}"></div></div>
                            ${compInfos
                              .slice(0, 3)
                              .map(({ comp, info }) => {
                                const w = info.prob !== null ? Math.min(100, info.prob * 100).toFixed(1) : '0';
                                return `<div class="rv-prob-track"><div class="rv-prob-fill" style="width:${w}%;background:${esc(comp.color)}"></div></div>`;
                              })
                              .join('')}
                          </div>
                          <div class="rv-matrix-pct-col">
                            <strong class="rv-matrix-pct ${pInfo.isTop ? 'is-top' : ''}" style="${pInfo.isTop ? `color:${esc(primaryEntry.color)}` : ''}">${pInfo.prob !== null ? `${Math.round(pInfo.prob * 100)}%` : '–'}</strong>
                            ${pInfo.eightFan !== undefined ? `<span class="rv-matrix-sub">8점 ${Math.round(pInfo.eightFan * 100)}%</span>` : ''}
                          </div>
                        </div>
                        ${compInfos
                          .map(({ comp, info }) => {
                            const w = info.prob !== null ? Math.min(100, info.prob * 100).toFixed(1) : '0';
                            return `
                              <div class="rv-matrix-pct-col is-alt-col">
                                <strong class="rv-matrix-pct is-alt ${info.isTop ? 'is-top' : ''}" style="${info.isTop ? `color:${esc(comp.color)}` : ''}">${info.prob !== null ? `${Math.round(info.prob * 100)}%` : '–'}</strong>
                                <span class="rv-dense-bar"><i style="width:${w}%;background:${esc(comp.color)}"></i></span>
                              </div>
                            `;
                          })
                          .join('')}
                      </div>
                    `;
                  })
                  .join('')}
              </div>
            </div>
          </div>
        `;
      } else {
        const singleCands = activeCmp?.output.candidates ?? dec?.candidates ?? [];
        const showSingleDi =
          this.showDealInTiles &&
          singleCands.some((c) => c.dealInProb !== undefined && c.dealInProb >= 0.01);
        matrixOrCandsHtml = `
          <div class="rv-matrix">
            <div class="rv-matrix-head">
              <div class="rv-other-head-l">
                <i class="rv-leg-swatch" style="background:${esc(primaryModelColor)}"></i>
                <span class="rv-matrix-title">${esc(primaryModelName)} 후보 추천</span>
                ${
                  MCR_MODEL_MAP.has(activeCmp?.id ?? rev?.modelId ?? this.reviewModelId)
                    ? `<button type="button" class="rv-model-info-ico" data-open-model-detail="${esc(activeCmp?.id ?? rev?.modelId ?? this.reviewModelId)}" title="${esc(primaryModelName)} 모델 상세 설명 보기">ⓘ</button>`
                    : ''
                }
              </div>
              <div class="rv-other-head-r">
                ${
                  selectedModels.length >= 2 && canCompareNow
                    ? `<button type="button" class="rv-other-switch-btn is-accent" id="rv-run-compare-btn" ${this.comparingModels ? 'disabled' : ''}>${this.comparingModels ? '비교 중…' : `선택 엔진 비교 (${selectedModels.length}종)`}</button>`
                    : ''
                }
              </div>
            </div>
            <div class="rv-cand-list ${showSingleDi ? 'has-di-col' : ''}">
              ${singleCands
                .slice(0, 5)
                .map((c, idx) => {
                  const pct = Math.round(c.prob * 100);
                  const isAct = Boolean(
                    dec && this.actionKey(dec.actualAction) === this.actionKey(c.action),
                  );
                  const subParts: string[] = [];
                  if (c.eightFanProb !== undefined) subParts.push(`8점 ${Math.round(c.eightFanProb * 100)}%`);
                  if (dec?.bestEv !== undefined && c.ev !== undefined) {
                    subParts.push(`EV ${c.ev >= 0 ? `+${c.ev.toFixed(1)}` : c.ev.toFixed(1)}`);
                  }
                  return `
                    <div class="rv-cand-row ${idx === 0 ? 'is-best' : ''} ${isAct ? 'is-actual' : ''}">
                      <span class="rv-cand-rank">#${idx + 1}</span>
                      <div class="rv-cand-act">
                        ${this.renderActionTokenHtml(c.action, c.label, 'xs')}
                        ${isAct ? '<span class="rv-act-mini-tag">실제</span>' : ''}
                      </div>
                      ${
                        showSingleDi
                          ? `<span class="rv-matrix-di-cell">${c.dealInProb !== undefined ? `${(c.dealInProb * 100).toFixed(1)}%` : '–'}</span>`
                          : ''
                      }
                      <div class="rv-cand-bar-track"><div class="rv-cand-bar-fill" style="width:${Math.min(100, pct)}%"></div></div>
                      <div class="rv-cand-nums">
                        <strong class="rv-cand-pct">${pct}%</strong>
                        ${subParts.length > 0 ? `<span class="rv-cand-loss">${subParts.join(' · ')}</span>` : ''}
                      </div>
                    </div>
                  `;
                })
                .join('')}
            </div>
          </div>
        `;
      }

      // Responsive SVG Expected Value (EV) / Policy Agreement Trend Chart (never overflows!)
      const roundDecs = rev ? rev.decisions.filter((d) => d.roundIndex === this.roundIdx) : [];
      let chartHtml = '';
      if (roundDecs.length >= 2) {
        const W = 320;
        const H = 44;
        const hasEvData = roundDecs.some(
          (d) => d.stateEval?.valueEv !== undefined || d.bestEv !== undefined,
        );
        const vals = roundDecs.map((d) =>
          hasEvData
            ? (d.stateEval?.valueEv ?? d.bestEv ?? 0)
            : Math.round(d.actualProb * 100),
        );
        const minV = hasEvData ? Math.min(-8, ...vals) : 0;
        const maxV = hasEvData ? Math.max(8, ...vals) : 100;
        const span = Math.max(1, maxV - minV);
        const pts = roundDecs.map((d, idx) => {
          const x = 10 + (idx / Math.max(1, roundDecs.length - 1)) * (W - 20);
          const y = H - 6 - ((vals[idx] - minV) / span) * (H - 12);
          return { x, y, d, val: vals[idx] };
        });
        const poly = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
        const refVal = hasEvData ? 0 : 50;
        const refY = H - 6 - ((refVal - minV) / span) * (H - 12);
        const chartLabel = hasEvData ? '기대 EV 추이' : 'AI 일치 확률 추이';
        const dots = pts
          .map((p) => {
            const isCur = p.d.stepIdx === this.stepIdx;
            const col =
              p.d.severity === 'critical'
                ? '#ef4444'
                : p.d.severity === 'bad'
                  ? '#f97316'
                  : p.d.severity === 'minor'
                    ? '#facc15'
                    : '#4ade80';
            const r = isCur ? 4.4 : p.d.severity === 'bad' || p.d.severity === 'critical' ? 3.2 : 2.0;
            const valStr = hasEvData
              ? `기대 EV ${p.val >= 0 ? `+${p.val.toFixed(1)}` : p.val.toFixed(1)}점`
              : `추천율 ${Math.round(p.val)}%`;
            return `<circle class="rv-chart-dot" data-jump-step="${p.d.stepIdx}" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${r}" fill="${col}" stroke="${isCur ? '#ffffff' : 'none'}" stroke-width="1.4"><title>${p.d.turnNumber}순 · ${esc(p.d.actualLabel)} · ${valStr} (${SEVERITY_LABEL[p.d.severity]})</title></circle>`;
          })
          .join('');
        chartHtml = `
          <div class="rv-ev-chart" title="클릭해 해당 순으로 이동">
            <span class="rv-ev-lbl">${chartLabel}</span>
            <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
              <line x1="8" y1="${refY.toFixed(1)}" x2="${W - 8}" y2="${refY.toFixed(1)}" stroke="rgba(148,163,184,0.28)" stroke-dasharray="3 3" />
              <polyline fill="none" stroke="#818cf8" stroke-width="1.8" points="${poly}" />
              ${dots}
            </svg>
          </div>
        `;
      }

      dcardBodyHtml = `
        ${engineFilterBarHtml}
        ${vsHtml}
        ${matrixOrCandsHtml}
        <div id="rv-cmp-status" class="rv-prog-txt">${esc(this.compareStatusText)}</div>
        ${chartHtml}
      `;
    }

    // 2. Bottom Pinned Controls Dock (`.rv-controls-dock` — paipu-review exact bottom-right UX!)
    // Focus the model selector strictly on already-reviewed engines (when reviews exist) or selected engines
    // so unreviewed models never clutter the dropdown!
    const savedReviewsForPov = this.getSavedReviewsForPov();
    const dropdownModels: Array<{ id: string; shortName: string }> =
      savedReviewsForPov.length > 0
        ? savedReviewsForPov.map((r) => {
            const avail = this.availableModels.find((m) => m.id === r.modelId);
            const cat = MCR_MODEL_MAP.get(r.modelId);
            return {
              id: r.modelId,
              shortName: avail?.shortName ?? cat?.shortName ?? r.modelName,
            };
          })
        : (selectedModels.length > 0 ? selectedModels : this.availableModels).map((m) => ({
            id: m.id,
            shortName: m.shortName,
          }));
    const activeDropdownId = dropdownModels.some((m) => m.id === this.reviewModelId)
      ? this.reviewModelId
      : (rev?.modelId ?? dropdownModels[0]?.id ?? this.reviewModelId);
    const modelOpts = dropdownModels
      .map(
        (m) =>
          `<option value="${esc(m.id)}" ${m.id === activeDropdownId ? 'selected' : ''}>${esc(m.shortName)}</option>`,
      )
      .join('');
    const dockStripModels =
      reviewedModels.length > 0 && pendingReviewCount === 0 ? reviewedModels : selectedModels;
    const roundOpts = this.match.rounds
      .map((r, i) => {
        const lbl = `${['동', '남', '서', '북'][r.roundWind]} ${r.roundNumber}국`;
        const bCnt = rev
          ? rev.decisions.filter(
              (d) => d.roundIndex === i && (d.severity === 'bad' || d.severity === 'critical'),
            ).length
          : 0;
        return `<option value="${i}" ${i === this.roundIdx ? 'selected' : ''}>${lbl}${bCnt > 0 ? ` (악수 ${bCnt})` : ''}</option>`;
      })
      .join('');
    const blunderCnt = rev?.blunderCount ?? 0;
    const timelineHtml = this.renderTimelineHtml();

    return `
      <aside class="rv-side-col" aria-label="AI 복기 분석 및 조작 패널">
        <div class="rv-side-scroll">
          <section class="rv-dcard">
            ${dcardBodyHtml}
            ${this.renderMcrAssistStripHtml(frame, viewerSeat)}
          </section>

          <section class="rv-controls-dock">
            <div class="rv-ctrl-top">
              <div class="rv-ctrl-round">
                <select id="rv-round-select" class="rv-round-select" aria-label="국 선택">${roundOpts}</select>
                <button type="button" class="rv-turn-chip-btn ${this.showDockTurnPicker ? 'is-active' : ''}" id="rv-dock-turn-btn" title="클릭해 원하는 순으로 바로 이동">${frame.turnNumber}순 ▾</button>
                <span class="rv-step-pos">${this.stepIdx + 1}/${this.curFrames.length}</span>
              </div>
              ${
                rev
                  ? `<div class="rv-ctrl-stats">
                      <span class="rv-grade grade-${rev.grade.replace('+', 'p')}">${rev.grade}</span>
                      <div class="rv-ctrl-stat"><span>일치율</span><strong>${rev.top1Rate.toFixed(1)}%</strong></div>
                      ${
                        rev.avgEvLoss !== undefined
                          ? `<div class="rv-ctrl-stat"><span>평균 EV 손실</span><strong>-${rev.avgEvLoss.toFixed(2)}점</strong></div>`
                          : `<div class="rv-ctrl-stat"><span>악수</span><strong class="${blunderCnt > 0 ? 'is-warn' : ''}">${blunderCnt}</strong></div>`
                      }
                    </div>`
                  : ''
              }
            </div>
            ${this.showDockTurnPicker ? this.renderTurnPickerHtml(viewerSeat, 'is-inline') : ''}

            ${
              hasNeuralModel
                ? `${
                    dockStripModels.length > 0
                      ? `<div class="rv-dock-ai-strip" id="rv-dock-ai-strip" aria-label="복기할 AI 엔진 약어">
                          <span class="rv-dai-lbl">${reviewedModels.length > 0 && pendingReviewCount === 0 ? '복기 완료' : '복기 AI'}</span>
                          <div class="rv-dai-chips">
                            ${dockStripModels
                              .map((m) => {
                                const isDone = povReviewedIds.has(m.id);
                                return `<span class="rv-dai-chip ${isDone ? 'is-done' : ''}" style="--eng-c:${esc(m.color)}" title="${esc(m.name)} · ${esc(m.styleTag)}${isDone ? ' · 전체 복기 완료' : ' · 복기 예정'}"><i class="rv-leg-swatch" style="background:${esc(m.color)}"></i><b>${esc(m.abbr)}</b>${isDone ? '<em class="rv-ef-ok" aria-label="복기 완료">✓</em>' : ''}</span>`;
                              })
                              .join('')}
                          </div>
                        </div>`
                      : ''
                  }
                  <div class="rv-dock-model-row">
                    <select id="rv-model-sel" class="mp-select rv-sel" title="현재 기준 AI 모델">${modelOpts}</select>
                    <button type="button" class="mp-btn mp-btn-sm mp-btn-primary" id="rv-run-ai" ${this.reviewing ? 'disabled' : ''} title="선택된 ${selectedModels.length}종 엔진(${esc(selectedModels.map((m) => m.abbr).join(', '))})으로 ${esc(povPlayerName)} 시점 전체 복기 실행">${this.reviewing ? '복기 중…' : pendingReviewCount > 0 ? `선택 복기 (${pendingReviewCount}종)` : `재복기 (${selectedModels.length}종)`}</button>
                    ${
                      selectedModels.length >= 2
                        ? `<button type="button" class="mp-btn mp-btn-sm" id="rv-dock-compare-btn" ${this.comparingModels || !canCompareNow ? 'disabled' : ''} title="선택한 ${selectedModels.length}종 AI로 현재 수 즉시 비교">${this.comparingModels ? '비교…' : `비교 (${selectedModels.length})`}</button>`
                        : ''
                    }
                  </div>`
                : ''
            }
            ${this.reviewProgressText ? `<div id="rv-progress-txt" class="rv-prog-txt">${esc(this.reviewProgressText)}</div>` : ''}

            ${timelineHtml ? `<div class="rv-timeline" aria-label="순목 타임라인">${timelineHtml}</div>` : ''}

            <div class="rv-ctrl-actions">
              <div class="rv-ctrl-actions-l">
                <button type="button" class="mp-btn mp-btn-sm" id="rv-open-studio-btn" title="현재 국면 자유 편집 · 이어치기">국면 편집</button>
                <button type="button" class="mp-btn mp-btn-sm" id="rv-open-nanikiru-btn" title="나니키루 PNG 이미지 생성">이미지</button>
                <button type="button" class="mp-btn mp-btn-sm ${this.playing ? 'is-on' : ''}" id="rv-play-btn" title="자동 재생 (Space)">${this.playing ? '⏸ 정지' : '▶ 재생'}</button>
              </div>
              <div class="rv-ctrl-actions-r">
                <button type="button" class="mp-btn mp-btn-sm rv-ctrl-simple-btn" data-rv-uimode="minimal" title="단순 UI로 전환">단순 UI</button>
              </div>
            </div>
          </section>
        </div>

        <div class="rv-sticky-nav-bar" aria-label="국 · 수 · 순 이동">
          <div class="rv-nav-grid-4 ${rev ? 'has-blunders' : 'is-no-blunders'}">
            <button type="button" class="rv-nav-btn" id="rv-prev-round" title="이전 국 ([)">« 국</button>
            <button type="button" class="rv-nav-btn" id="rv-next-round" title="다음 국 (])">국 »</button>
            <button type="button" class="rv-nav-btn" id="rv-prev-step" title="이전 스텝 (←)">◀ 이전</button>
            <button type="button" class="rv-nav-btn primary" id="rv-next-step" title="다음 스텝 (→)">다음 ▶</button>
            ${
              rev
                ? `<button type="button" class="rv-nav-btn warn" id="rv-prev-blunder" ${blunderCnt === 0 ? 'disabled' : ''} title="이전 악수 (Shift+↑)">← 악수</button>
                   <button type="button" class="rv-nav-btn warn" id="rv-next-blunder" ${blunderCnt === 0 ? 'disabled' : ''} title="다음 악수 (Shift+↓)">악수 →</button>`
                : ''
            }
            <button type="button" class="rv-nav-btn" id="rv-prev-turn" title="이전 순 (↑)">‹ 이전순</button>
            <button type="button" class="rv-nav-btn" id="rv-next-turn" title="다음 순 (↓)">다음순 ›</button>
          </div>
        </div>
      </aside>
    `;
  }

  /**
   * paipu-review style Mobile Floating Control Bar (`.rv-mob-fab`):
   * - Portrait Detail UI (`<= 760px portrait`): pinned floating bar while scrolling analysis cards.
   * - Landscape Simple UI (`<= 540px height landscape`): replaces the bulky bottom deck so the 3D board
   *   fills nearly 100% of the screen, with 1-tap `산(패산) / ‹ 순 / ‹ 악수 / 악수 › / 순 › / 패널(우측패널)`!
   */
  private renderMobileDetailFabHtml(frame: ReplayStepFrame, viewerSeat: number): string {
    const isMinimal = this.uiMode === 'minimal';
    const modeCls = isMinimal ? 'is-mode-minimal' : 'is-mode-detail';
    const toggleTargetMode = isMinimal ? 'detail' : 'minimal';
    const toggleLabel = isMinimal ? '패널' : '단순';
    const toggleTitle = isMinimal ? '우측 분석 패널 열기 (보드 / 우측패널)' : '단순 UI로 전환';
    const rev = this.getActiveReviewForPov();
    const filterMeta = this.getBlunderFilterMeta();
    const hasNeural = this.availableModels.length > 0;
    const canCompareNow = this.buildDecisionCtxForCurrentView(frame, viewerSeat) !== null;
    const selectedModels = this.getSelectedModels();
    const curRound = this.match.rounds[this.roundIdx];
    const shortRoundLabel = curRound
      ? `${['동', '남', '서', '북'][curRound.roundWind]}${curRound.roundNumber}국`
      : '동1국';

    const svgPrevRound = `<svg viewBox="0 0 18 18" aria-hidden="true"><rect x="2.5" y="3.5" width="2.2" height="11" rx="0.8" fill="currentColor"/><path d="M14.5 4.2L6.2 9l8.3 4.8V4.2z" fill="currentColor"/></svg>`;
    const svgNextRound = `<svg viewBox="0 0 18 18" aria-hidden="true"><rect x="13.3" y="3.5" width="2.2" height="11" rx="0.8" fill="currentColor"/><path d="M3.5 4.2L11.8 9l-8.3 4.8V4.2z" fill="currentColor"/></svg>`;
    const svgPrevTurn = `<svg viewBox="0 0 20 18" aria-hidden="true"><path d="M9.6 4.2L3 9l6.6 4.8V4.2zm7.4 0L10.4 9l6.6 4.8V4.2z" fill="currentColor"/></svg>`;
    const svgNextTurn = `<svg viewBox="0 0 20 18" aria-hidden="true"><path d="M3 4.2L9.6 9 3 13.8V4.2zm7.4 0L17 9l-6.6 4.8V4.2z" fill="currentColor"/></svg>`;
    const svgPrevStep = `<svg viewBox="0 0 16 18" aria-hidden="true"><path d="M11.6 3.8L4.2 9l7.4 5.2V3.8z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>`;
    const svgNextStep = `<svg viewBox="0 0 16 18" aria-hidden="true"><path d="M4.4 3.8L11.8 9l-7.4 5.2V3.8z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>`;
    const svgPlay = `<svg viewBox="0 0 18 18" aria-hidden="true"><path d="M5 3.6L14.5 9 5 14.4V3.6z" fill="currentColor"/></svg>`;
    const svgPause = `<svg viewBox="0 0 18 18" aria-hidden="true"><rect x="4.5" y="3.5" width="3.2" height="11" rx="1" fill="currentColor"/><rect x="10.3" y="3.5" width="3.2" height="11" rx="1" fill="currentColor"/></svg>`;

    if (this.mobFabMinimized) {
      return `
        <div class="rv-mob-fab-wrap is-minimized ${modeCls}" id="rv-mob-fab-wrap" aria-label="모바일 플로팅 조작 바">
          <div class="rv-mob-fab is-min is-pc-style" id="rv-mob-fab">
            <button type="button" class="rv-fab-btn rv-fab-grip" id="rv-fab-grip" title="드래그해 이동 · 두 번 탭하면 원위치 복구" aria-label="플로팅 바 이동">⠿</button>
            <button type="button" class="rv-fab-btn is-simple" data-rv-uimode="${toggleTargetMode}" title="${toggleTitle}">${toggleLabel}</button>
            <button type="button" class="rv-fab-btn is-expand" id="rv-fab-expand" title="플로팅 조작 바 펼치기">▴</button>
          </div>
        </div>
      `;
    }

    const pickerHtml = this.showRoundPicker
      ? this.renderRoundPickerHtml('is-fab-picker')
      : this.showTurnPicker
        ? this.renderTurnPickerHtml(viewerSeat, 'is-fab-picker')
        : '';

    const drawerHtml = this.mobFabDrawerOpen
      ? `
        <div class="rv-fab-drawer" id="rv-fab-drawer">
          <div class="rv-fab-drawer-row">
            <button type="button" class="rv-fab-d-btn is-accent" id="rv-fab-run-ai" ${this.reviewing || !hasNeural ? 'disabled' : ''}>${this.reviewing ? '복기 중…' : rev ? '재복기' : 'AI 복기'}</button>
            <button type="button" class="rv-fab-d-btn" id="rv-fab-compare" ${this.comparingModels || !canCompareNow || selectedModels.length < 2 ? 'disabled' : ''}>비교 (${selectedModels.length})</button>
            <button type="button" class="rv-fab-d-btn" id="rv-fab-studio">편집</button>
            <button type="button" class="rv-fab-d-btn" id="rv-fab-nanikiru">이미지</button>
          </div>
        </div>
      `
      : '';

    // Blunder jump sub-pill is ONLY shown AFTER AI review has been executed!
    const blunderPillHtml = rev
      ? `
        <div class="rv-fab-blunder-bar" id="rv-fab-blunder-bar">
          <button type="button" class="rv-fab-btn is-bad-flt ${filterMeta.cls}" id="rv-fab-filter" title="악수 · 대악수 · 불일치 전환">${filterMeta.lbl} <b>${filterMeta.cnt}</b></button>
          <span class="rv-fab-sep" aria-hidden="true"></span>
          <button type="button" class="rv-fab-btn is-bad" id="rv-fab-prev-bad" ${filterMeta.cnt === 0 ? 'disabled' : ''} title="이전 ${filterMeta.lbl}">‹ ${filterMeta.lbl}</button>
          <button type="button" class="rv-fab-btn is-bad" id="rv-fab-next-bad" ${filterMeta.cnt === 0 ? 'disabled' : ''} title="다음 ${filterMeta.lbl}">${filterMeta.lbl} ›</button>
        </div>
      `
      : '';

    return `
      <div class="rv-mob-fab-wrap ${modeCls}" id="rv-mob-fab-wrap" aria-label="모바일 플로팅 조작 바">
        ${pickerHtml}
        ${drawerHtml}
        ${blunderPillHtml}
        <div class="rv-mob-fab is-pc-style" id="rv-mob-fab">
          <button type="button" class="rv-fab-btn rv-fab-grip" id="rv-fab-grip" title="드래그해 이동 · 두 번 탭하면 원위치 복구" aria-label="플로팅 바 이동">⠿</button>
          <button type="button" class="rv-fab-btn is-gold is-wall ${this.showWallOpen ? 'is-open' : ''}" id="rv-fab-wall" title="남은 패산 · 향후 쯔모 보기">패산</button>
          <span class="rv-fab-sep" aria-hidden="true"></span>
          <button type="button" class="rv-fab-btn is-ico" id="rv-fab-prev-round" title="이전 국" aria-label="이전 국">${svgPrevRound}</button>
          <button type="button" class="rv-fab-btn is-gold is-round ${this.showRoundPicker ? 'is-open' : ''}" id="rv-fab-round-btn" title="클릭해 국 선택">${shortRoundLabel}</button>
          <button type="button" class="rv-fab-btn is-ico" id="rv-fab-next-round" title="다음 국" aria-label="다음 국">${svgNextRound}</button>
          <span class="rv-fab-sep" aria-hidden="true"></span>
          <button type="button" class="rv-fab-btn is-ico" id="rv-fab-prev-turn" title="이전 순" aria-label="이전 순">${svgPrevTurn}</button>
          <button type="button" class="rv-fab-btn is-gold is-turn ${this.showTurnPicker ? 'is-open' : ''}" id="rv-fab-turn-btn" title="클릭해 순 선택">${frame.turnNumber}순</button>
          <button type="button" class="rv-fab-btn is-ico" id="rv-fab-next-turn" title="다음 순" aria-label="다음 순">${svgNextTurn}</button>
          <span class="rv-fab-sep" aria-hidden="true"></span>
          <button type="button" class="rv-fab-btn is-ico" id="rv-fab-prev-step" title="이전 수" aria-label="이전 수">${svgPrevStep}</button>
          <button type="button" class="rv-fab-btn is-ico is-play ${this.playing ? 'is-on' : ''}" id="rv-fab-play" title="${this.playing ? '일시 정지' : '자동 재생'}" aria-label="${this.playing ? '일시 정지' : '자동 재생'}">${this.playing ? svgPause : svgPlay}</button>
          <button type="button" class="rv-fab-btn is-ico" id="rv-fab-next-step" title="다음 수" aria-label="다음 수">${svgNextStep}</button>
          <span class="rv-fab-sep" aria-hidden="true"></span>
          <button type="button" class="rv-fab-btn is-simple" data-rv-uimode="${toggleTargetMode}" title="${toggleTitle}">${toggleLabel}</button>
          <button type="button" class="rv-fab-btn is-more ${this.mobFabDrawerOpen ? 'is-open' : ''}" id="rv-fab-more" title="AI 복기 · 비교 · 편집 · 이미지" aria-expanded="${this.mobFabDrawerOpen ? 'true' : 'false'}">⚙</button>
          <button type="button" class="rv-fab-btn is-min-btn" id="rv-fab-min" title="우측으로 접기">▾</button>
        </div>
      </div>
    `;
  }

  private persistCursor(): void {
    savePaipuCursor(this.match.id, {
      roundIdx: this.roundIdx,
      stepIdx: this.stepIdx,
      focusPlayerIdx: this.focusPlayerIdx,
    });
  }

  private renderReplaySettlementModalHtml(): string {
    if (!this.showSettlementModal) return '';
    const round = this.match.rounds[this.roundIdx];
    const frames = this.curFrames;
    const endFrame = frames[frames.length - 1];
    if (!round || !endFrame) return '';

    const s = round.settlement;
    const isHu = s.kind === 'hu' && s.winnerSeat !== undefined && s.scoreResult;
    const isLastRound = this.roundIdx === this.match.rounds.length - 1;
    const huTone = isHu ? (s.isTsumo ? 'is-tsumo' : 'is-ron') : 'is-draw';
    const crownSvg = `<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style="vertical-align:-1px;margin-right:3px"><path d="M2 18h20l-2-11-5 4-3-6-3 6-5-4-2 11zm2 2h16v2H4v-2z"/></svg>`;

    const seatMeta = round.seatToPlayer.map((pIdx, seat) => {
      const p = this.match.players.find((x) => x.playerIdx === pIdx) ?? this.match.players[pIdx];
      return {
        seat,
        playerIdx: pIdx,
        name: this.showNicknames ? (p?.name ?? `${WIND_NAMES_KO[seat]}가`) : `${WIND_NAMES_KO[seat]}가`,
        isHuman: Boolean(p?.isHuman),
      };
    });

    let bodyHtml = '';
    if (isHu && s.scoreResult) {
      const winnerMeta = seatMeta[s.winnerSeat!];
      const winRawHand = s.revealedHands[s.winnerSeat!] ?? [];
      const ordered = orderWinningHandForDisplay(winRawHand, s.winningTile);
      const baseWinTiles = ordered.base.map((t: number) => renderTileSvg(t, 'ml')).join('');
      const winTileEndHtml =
        ordered.winTile !== null
          ? `<div class="settle-win-slot" title="${s.isTsumo ? '쯔모 화료패' : '론 화료패'}">${renderTileSvg(ordered.winTile, 'ml', 'is-win-tile is-win-gap')}</div>`
          : '';
      const winMelds = (s.revealedMelds[s.winnerSeat!] ?? [])
        .map((m) => renderMeldBlockHtml(m, s.winnerSeat!, 'ml', { revealed: true, isOwner: true }))
        .join('');
      const winFlowers = (s.revealedFlowers[s.winnerSeat!] ?? [])
        .map((f: number) => renderTileSvg(f, 'fl', 'is-flower'))
        .join('');

      const loserMeta = s.loserSeat !== undefined ? seatMeta[s.loserSeat] : undefined;
      const winTypeText = s.isTsumo
        ? '쯔모 화료'
        : `론 화료${loserMeta ? ` · 방총 ${esc(loserMeta.name)}` : ''}`;
      const basePts = s.totalPointsWithFlowers ?? s.scoreResult.totalScore;
      const payLabel = s.isTsumo ? `${8 + basePts} ALL` : `8 - ${8 + basePts}`;
      const payTitle = s.isTsumo
        ? `타가 전원 각 ${8 + basePts}점 지급 (총 +${(8 + basePts) * 3}점)`
        : `타가 각 8점 · 방총자 ${8 + basePts}점 지급 (총 +${24 + basePts}점)`;

      const tierClass = (pts: number): string => {
        if (pts >= 64) return 'tier-mythic';
        if (pts >= 32) return 'tier-legend';
        if (pts >= 16) return 'tier-epic';
        if (pts >= 8) return 'tier-rare';
        if (pts >= 4) return 'tier-uncommon';
        return 'tier-common';
      };

      const yakusHtml = s.scoreResult.yakus
        .map((y) => {
          const info = YAKU_INFO_MAP.get(y.yaku);
          const pts = y.score;
          return `
            <div class="settle-yaku-row ${tierClass(pts)} is-revealed is-scored">
              <span class="sy-name">
                <span class="sy-ripple-node" aria-hidden="true"><span class="sy-ring"></span><span class="sy-dot"></span></span>
                <strong>${esc(info?.nameKo ?? String(y.yaku))}</strong>
                <small>${esc(info?.nameZh ?? '')}</small>
                ${y.count > 1 ? `<em class="sy-mult">×${y.count}</em>` : ''}
              </span>
              <span class="sy-leader" aria-hidden="true">
                <span class="sy-leader-track"></span>
                <span class="sy-leader-fill"></span>
              </span>
              <span class="sy-pts">${pts}점</span>
            </div>`;
        })
        .join('');

      const flowerCnt = s.flowerCount ?? 0;
      const flowerRow =
        flowerCnt > 0
          ? `<div class="settle-yaku-row is-flower is-revealed is-scored">
              <span class="sy-name">
                <span class="sy-ripple-node" aria-hidden="true"><span class="sy-ring"></span><span class="sy-dot"></span></span>
                <strong>화패</strong> <small>花牌</small> <span class="sy-flower-cnt"><img class="mcr-flower-ico" src="/brand/flower-icon-red.png" alt="화패" />×${flowerCnt}</span>
              </span>
              <span class="sy-leader" aria-hidden="true">
                <span class="sy-leader-track"></span>
                <span class="sy-leader-fill"></span>
              </span>
              <span class="sy-pts">+${flowerCnt}점</span>
            </div>`
          : '';

      bodyHtml = `
        <div class="settle-winner-banner ${huTone}">
          <div class="settle-pond-ripples ${huTone}" aria-hidden="true">
            <span class="sp-ring r1"></span>
            <span class="sp-ring r2"></span>
            <span class="sp-ring r3"></span>
          </div>
          <div class="sw-title">
            <span class="sw-kind-chip ${huTone}">${s.isTsumo ? '쯔모' : '론'}</span>
            <span class="sw-player-inline"><span class="sw-seat-ko">${WIND_NAMES_KO[winnerMeta.seat]}가</span><b>${esc(winnerMeta.name)}</b><span class="sw-sep">·</span><span>${winTypeText}</span></span>
          </div>
          <div class="sw-total-col">
            <div class="sw-total is-final-pop"><b>${basePts}</b><span>점</span></div>
            <span class="sw-pay-badge ${huTone} is-visible" title="${esc(payTitle)}">${esc(payLabel)}</span>
          </div>
        </div>
        <div class="settle-hand-row">
          <div class="settle-tiles">${baseWinTiles}</div>
          ${winTileEndHtml}
          ${winMelds ? `<div class="settle-melds">${winMelds}</div>` : ''}
          ${winFlowers ? `<div class="settle-flowers">${winFlowers}</div>` : ''}
        </div>
        <div class="settle-yaku-head">
          <span class="sy-caption">성립 역</span>
        </div>
        <div class="settle-yaku-grid is-instant">
          ${yakusHtml}
          ${flowerRow}
        </div>
      `;
    } else {
      bodyHtml = `
        <div class="settle-draw-banner">
          <h3>황패 · 유국</h3>
          <p>패산이 모두 소진되어 점수 변동 없이 국이 종료되었어요.</p>
        </div>
      `;
    }

    const rows = seatMeta
      .map((st) => ({
        st,
        delta: s.scoreDeltas[st.playerIdx] ?? 0,
        after: s.scoresAfter[st.playerIdx] ?? 0,
      }))
      .sort((a, b) => (isLastRound ? b.after - a.after : a.st.seat - b.st.seat));

    const mpLadder = [4, 2, 1, 0];
    const mpByPlayer = new Map<number, number>();
    if (isLastRound) {
      for (const r of rows) {
        let better = 0;
        let equal = 0;
        for (const o of rows) {
          if (o.after > r.after) better++;
          else if (o.after === r.after) equal++;
        }
        let sum = 0;
        for (let pos = better; pos < better + equal; pos++) sum += mpLadder[pos] ?? 0;
        mpByPlayer.set(r.st.playerIdx, Math.round((sum / Math.max(1, equal)) * 100) / 100);
      }
    }

    const scoreRowsHtml = rows
      .map((r, i) => {
        const isFirst = isLastRound && i === 0;
        const isFocus = r.st.playerIdx === this.focusPlayerIdx;
        const mpVal = mpByPlayer.get(r.st.playerIdx);
        const mpBadge =
          mpVal !== undefined
            ? `<span class="ss-mp-badge ${mpVal >= 2 ? 'pos' : mpVal === 0 ? 'neg' : ''}" title="국표 공식 순위점 (4·2·1·0)">${Number.isInteger(mpVal) ? mpVal : mpVal.toFixed(1)} MP</span>`
            : '';
        return `
          <div class="settle-score-row ${isFocus ? 'is-human' : ''} ${r.delta > 0 ? 'is-winner' : ''} ${isFirst ? 'is-rank-1' : ''} is-revealed">
            <span class="ss-who">
              <span class="ss-rank-pill ${isLastRound ? `r-${i + 1}` : ''}">${isLastRound ? (i === 0 ? `${crownSvg}1위` : `${i + 1}위`) : `${WIND_NAMES_KO[r.st.seat]}가`}</span>
              ${!r.st.isHuman && this.showNicknames ? '<span class="mcr-ai-badge" title="AI 플레이어">AI</span>' : ''}<b class="ss-name">${esc(r.st.name)}</b>
              ${mpBadge}
            </span>
            <span class="ss-delta ${r.delta > 0 ? 'pos' : r.delta < 0 ? 'neg' : ''}">${r.delta > 0 ? `+${r.delta}` : r.delta}</span>
            <span class="ss-after">${r.after > 0 ? `+${r.after}` : r.after}점</span>
          </div>`;
      })
      .join('');

    return `
      <div class="mp-modal-overlay settle-overlay" id="rv-settle-overlay" role="dialog" aria-modal="true" aria-label="국 화료 결과창">
        <div class="mp-modal settle-modal ${huTone}">
          <div class="mp-modal-head">
            <h3>${WIND_CHARS[round.roundWind]}${round.roundNumber}局 결과 · ${this.roundIdx + 1}/${this.match.rounds.length}국${isLastRound ? ' (최종국)' : ''}</h3>
            <button type="button" class="mui-close-btn" id="rv-settle-close-x" aria-label="닫기"><span>✕</span></button>
          </div>
          ${bodyHtml}
          <div class="settle-scores">${scoreRowsHtml}</div>
          <div class="settle-foot">
            ${this.roundIdx > 0 ? `<button type="button" class="mp-btn" id="rv-settle-prev-round">‹ 이전 국</button>` : ''}
            <button type="button" class="mp-btn" id="rv-settle-close-btn">탁자로 돌아가기</button>
            ${
              this.roundIdx + 1 < this.match.rounds.length
                ? `<button type="button" class="mp-btn mp-btn-primary" id="rv-settle-next-round">다음 국 보기 ▶</button>`
                : ''
            }
          </div>
        </div>
      </div>
    `;
  }

  private render(playStepFx = false): void {
    this.persistCursor();
    const round = this.match.rounds[this.roundIdx];
    const frame = this.curFrame;
    if (!round || !frame) {
      this.container.innerHTML = `<div class="mp-empty-box">재생할 국 기록이 없습니다.</div>`;
      return;
    }

    const viewerSeat = Math.max(0, round.seatToPlayer.indexOf(this.focusPlayerIdx));
    const usePreDecision = Boolean(frame.preState && frame.actorSeat === viewerSeat);
    const snap = replayFrameToTableSnapshot(
      frame,
      round,
      this.match.players,
      this.match.matchLength,
      this.match.rounds.length,
      this.scoresBeforeRound[this.roundIdx],
      viewerSeat,
      this.showAllHands,
      usePreDecision,
    );
    this.lastRenderedSnap = snap;

    const selfSeat = snap.seats[snap.viewerSeat];
    const dealInMap = this.computeRealDealInMap(frame, viewerSeat, round.roundWind);
    const curDec = this.getCurrentReviewedDecision();
    const aiHandDealIn = this.showDealInTiles ? curDec?.stateEval?.handDealIn : undefined;
    const is3d = this.appearancePrefs.mode === '3d';
    const darkTheme = document.documentElement.dataset.theme !== 'light';
    const stageLook = computeStageAppearanceStyling(this.appearancePrefs, is3d, darkTheme);
    const roundLabelKo = `${['동', '남', '서', '북'][round.roundWind]} ${round.roundNumber}국`;

    const oppHudHtml =
      is3d && this.showSeatPlates
        ? [
          { rel: 2, cls: 'hud-top' },
          { rel: 3, cls: 'hud-left' },
          { rel: 1, cls: 'hud-right' },
        ]
          .map(({ rel, cls }) => {
            const abs = (snap.viewerSeat + rel) % 4;
            const st = snap.seats[abs];
            const tipName = this.showNicknames ? st.name : `${WIND_NAMES_KO[abs]}가`;
            return `<div class="mcr-3d-plate ${cls} is-clickable-plate" data-switch-player-idx="${st.playerIdx}" role="button" tabindex="0" title="클릭하면 ${esc(tipName)} 시점으로 전환해요">
              <span class="mcr-wind-chip">${WIND_NAMES_KO[abs]}가</span>
              ${this.showNicknames && !st.isHuman ? '<span class="mcr-ai-badge" title="AI 플레이어">AI</span>' : ''}
              ${this.showNicknames ? `<span class="p-name">${esc(st.name)}</span>` : ''}
              <span class="p-score ${st.score > 0 ? 'pos' : st.score < 0 ? 'neg' : ''}">${st.score > 0 ? `+${st.score}` : st.score}</span>
              ${st.flowers.length ? `<span class="mcr-fl-pill"><img class="mcr-flower-ico" src="${st.flowers.length >= 4 ? '/brand/flower-icon-red.png' : '/brand/flower-icon-gold.png'}" alt="화패" /><span>×${st.flowers.length}</span></span>` : ''}
            </div>`;
          })
          .join('')
      : '';

    const roundPickerHtml = this.showRoundPicker ? this.renderRoundPickerHtml() : '';
    const turnPickerHtml = this.showTurnPicker ? this.renderTurnPickerHtml(viewerSeat) : '';
    const activeRevForBar = this.getActiveReviewForPov();
    const barFilterMeta = this.getBlunderFilterMeta();
    const pcToolbarBlunderHtml = activeRevForBar
      ? `
        <div class="rv-ms-blunder-bar">
          <button type="button" class="rv-ms-bl-flt ${barFilterMeta.cls}" id="rv-ms-filter" title="악수 · 대악수 · 불일치 필터 전환">${barFilterMeta.lbl} <b>${barFilterMeta.cnt}</b></button>
          <span class="rv-ms-sep is-sm"></span>
          <button type="button" class="rv-ms-bl-btn" id="rv-prev-blunder" ${barFilterMeta.cnt === 0 ? 'disabled' : ''} title="이전 ${barFilterMeta.lbl} (Shift+↑)">‹ 이전 ${barFilterMeta.lbl}</button>
          <button type="button" class="rv-ms-bl-btn" id="rv-next-blunder" ${barFilterMeta.cnt === 0 ? 'disabled' : ''} title="다음 ${barFilterMeta.lbl} (Shift+↓)">다음 ${barFilterMeta.lbl} ›</button>
        </div>
      `
      : '';

    const endBannerHtml = frame.state.isEnd
      ? `<button type="button" class="rv-end-chip is-clickable" id="rv-open-settle-chip" title="클릭해 화료창(국 결과 상세) 열기">
          ${
            round.settlement.kind === 'hu' && round.settlement.scoreResult
              ? `화료 · ${esc(this.match.players[round.settlement.winnerPlayerIdx ?? 0]?.name)} · <b>${round.settlement.totalPointsWithFlowers}점</b> · ${round.settlement.scoreResult.yakus
                  .slice(0, 3)
                  .map((y) => YAKU_INFO_MAP.get(y.yaku)?.nameKo ?? '')
                  .join(' · ')} <span class="rv-end-open-tag">화료창 ▸</span>`
              : `황패 <span class="rv-end-open-tag">결과창 ▸</span>`
          }
        </button>`
      : '';

    // Crisp vector SVG icons for the floating replay toolbar (no mismatched OS emojis!)
    const svgPrevRound = `<svg viewBox="0 0 18 18" aria-hidden="true"><rect x="2.5" y="3.5" width="2.2" height="11" rx="0.8" fill="currentColor"/><path d="M14.5 4.2L6.2 9l8.3 4.8V4.2z" fill="currentColor"/></svg>`;
    const svgNextRound = `<svg viewBox="0 0 18 18" aria-hidden="true"><rect x="13.3" y="3.5" width="2.2" height="11" rx="0.8" fill="currentColor"/><path d="M3.5 4.2L11.8 9l-8.3 4.8V4.2z" fill="currentColor"/></svg>`;
    const svgPrevTurn = `<svg viewBox="0 0 20 18" aria-hidden="true"><path d="M9.6 4.2L3 9l6.6 4.8V4.2zm7.4 0L10.4 9l6.6 4.8V4.2z" fill="currentColor"/></svg>`;
    const svgNextTurn = `<svg viewBox="0 0 20 18" aria-hidden="true"><path d="M3 4.2L9.6 9 3 13.8V4.2zm7.4 0L17 9l-6.6 4.8V4.2z" fill="currentColor"/></svg>`;
    const svgPrevStep = `<svg viewBox="0 0 16 18" aria-hidden="true"><path d="M11.6 3.8L4.2 9l7.4 5.2V3.8z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`;
    const svgNextStep = `<svg viewBox="0 0 16 18" aria-hidden="true"><path d="M4.4 3.8L11.8 9l-7.4 5.2V3.8z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`;
    const svgPlay = `<svg viewBox="0 0 18 18" aria-hidden="true"><path d="M5 3.6L14.5 9 5 14.4V3.6z" fill="currentColor"/></svg>`;
    const svgPause = `<svg viewBox="0 0 18 18" aria-hidden="true"><rect x="4.5" y="3.5" width="3.2" height="11" rx="1" fill="currentColor"/><rect x="10.3" y="3.5" width="3.2" height="11" rx="1" fill="currentColor"/></svg>`;

    const replayToolbarHtml = this.toolbarOpen
      ? `
        <div class="rv-ms-toolbar-wrap">
          ${roundPickerHtml}
          ${turnPickerHtml}
          ${pcToolbarBlunderHtml}
          <div class="rv-ms-toolbar">
            <button class="rv-ms-gold-btn ${this.showWallOpen ? 'is-active' : ''}" id="rv-wall-btn" title="패산 및 전 좌석 손패 공개 전환">패산</button>
            <span class="rv-ms-sep"></span>
            <button class="rv-ms-icon" id="rv-prev-round" title="이전 국" aria-label="이전 국">${svgPrevRound}</button>
            <button class="rv-ms-gold-btn rv-ms-round-btn ${this.showRoundPicker ? 'is-active' : ''}" id="rv-round-btn" title="클릭해 국 선택">${roundLabelKo}</button>
            <button class="rv-ms-icon" id="rv-next-round" title="다음 국" aria-label="다음 국">${svgNextRound}</button>
            <span class="rv-ms-sep"></span>
            <button class="rv-ms-icon" id="rv-prev-turn" title="이전 순" aria-label="이전 순">${svgPrevTurn}</button>
            <button class="rv-ms-gold-btn rv-ms-turn-btn ${this.showTurnPicker ? 'is-active' : ''}" id="rv-turn-btn" title="클릭해 원하는 순으로 바로 이동">${frame.turnNumber}순</button>
            <button class="rv-ms-icon" id="rv-next-turn" title="다음 순" aria-label="다음 순">${svgNextTurn}</button>
            <span class="rv-ms-sep"></span>
            <button class="rv-ms-icon" id="rv-prev-step" title="이전 수" aria-label="이전 수">${svgPrevStep}</button>
            <button class="rv-ms-icon rv-ms-play" id="rv-play-btn" title="${this.playing ? '일시 정지' : '자동 재생'}" aria-label="${this.playing ? '일시 정지' : '자동 재생'}">${this.playing ? svgPause : svgPlay}</button>
            <button class="rv-ms-icon" id="rv-next-step" title="다음 수" aria-label="다음 수">${svgNextStep}</button>
          </div>
        </div>
      `
      : '';

    const diamondToggleHtml = `
      <button class="rv-diamond-toggle ${this.toolbarOpen ? 'is-on' : 'is-off'}" id="rv-toggle-toolbar" title="복기 툴바 온/오프 (T)">
        <span class="rv-diamond-shape"><span class="rv-diamond-txt">${this.toolbarOpen ? 'ON' : 'OFF'}</span></span>
        <span class="rv-diamond-label">툴바</span>
      </button>
    `;

    this.container.innerHTML = `
      <div class="mcr-play-shell rv-viewer-shell">
        <div class="mcr-hud-bar">
          <div class="hud-left-grp">
            <button class="mp-btn mp-btn-sm" id="rv-back-btn" title="${esc(this.backLabel)}">${
              this.backLabel.startsWith('←')
                ? `←<span class="rv-desk-lbl">${esc(this.backLabel.slice(1))}</span>`
                : esc(this.backLabel)
            }</button>
            <div class="hud-round-pill">
              <b>패보 복기</b>
              <span>${roundLabelKo} · ${this.stepIdx + 1}/${this.curFrames.length}<em class="rv-desk-lbl">수</em></span>
            </div>
            ${endBannerHtml}
          </div>
          <div class="hud-right-grp">
            <select id="rv-seat-sel" class="mp-select rv-seat-sel" title="시점 전환">
              ${this.match.players
                .map((p) => {
                  const sIdx = Math.max(0, round.seatToPlayer.indexOf(p.playerIdx));
                  const label = this.showNicknames ? p.name : `${WIND_NAMES_KO[sIdx]}가`;
                  return `<option value="${p.playerIdx}" ${p.playerIdx === this.focusPlayerIdx ? 'selected' : ''}>${esc(label)}</option>`;
                })
                .join('')}
            </select>
            <button class="mp-btn mp-btn-sm rv-head-pill-btn rv-hud-desk-only is-wall-btn ${this.showWallOpen ? 'is-active' : ''}" id="rv-wall-head-btn" title="남은 패산 · 향후 쯔모 · 끝단 보충 보기">패산</button>
            <button class="mp-btn mp-btn-sm rv-head-pill-btn ${this.showSettlementModal ? 'is-active' : ''}" id="rv-settle-head-btn" title="현재 국 화료창 · 성립 역 · 점수 결과 보기">${round.settlement.kind === 'hu' ? '화료창' : '국 결과'}</button>
            <button class="mp-btn mp-btn-sm rv-hud-desk-only" id="rv-studio-head-btn" title="현재 국면 자유 편집 · 이어치기 (What-If)">국면 편집</button>
            <button class="mp-btn mp-btn-sm rv-hud-desk-only" id="rv-nanikiru-head-btn" title="현재 국면 나니키루 PNG 이미지 생성">나니키루</button>
            <button class="mp-btn mp-btn-sm" id="rv-share-paipu-btn" ${this.sharingPaipu ? 'disabled' : ''} title="현재 대국과 AI 복기 결과를 극한 압축 링크로 공유">${this.sharingPaipu ? '공유 중…' : '공유'}</button>
            ${
              this.isSharedPreview
                ? `<button class="mp-btn mp-btn-sm mp-btn-primary" id="rv-save-shared-btn" ${this.savedSharedToLocal ? 'disabled' : ''} title="이 공유 패보와 AI 복기 결과를 내 대국 기록(및 클라우드 계정)에 저장">${this.savedSharedToLocal ? '✓ 저장됨' : '내 기록에 저장'}</button>`
                : ''
            }
            <button class="mp-btn mp-btn-sm ${is3d ? 'mp-btn-primary' : ''}" id="rv-mode-btn">${is3d ? '3D' : '2D'}<span class="rv-desk-lbl"> 탁자</span></button>
            <button class="mp-btn mp-btn-sm rv-ui-mode-head-btn ${this.uiMode === 'minimal' ? 'is-on' : ''}" data-rv-uimode="${this.uiMode === 'minimal' ? 'detail' : 'minimal'}" title="${this.uiMode === 'minimal' ? '상세 UI로 전환 (우측 분석·모델 비교 패널)' : '단순 UI로 전환 (탁자 전체 + 하단 컴팩트 조작)'}">${this.uiMode === 'minimal' ? '상세' : '단순'}<span class="rv-desk-lbl"> UI</span></button>
            ${!isStandalonePwa() ? `<button class="mp-btn mp-btn-sm rv-hud-desk-only ${isFullscreenActive() ? 'is-on' : ''}" id="rv-fullscreen-btn" title="전체화면 전환 (모바일 주소창 숨김)">${isFullscreenActive() ? '창모드' : '전체화면'}</button>` : ''}
            <button class="mp-btn mp-btn-sm rv-hud-desk-only" id="rv-feedback-btn" title="복기 중 버그 제보 · 건의 (Discord 전달)">피드백</button>
          </div>
        </div>

        <div class="rv-viewer-body ${this.uiMode === 'detail' ? 'has-side' : 'is-ui-minimal'}" id="rv-viewer-body"${this.uiMode === 'detail' && this.sidePanelWidthPx ? ` style="--rv-side-w:${this.sidePanelWidthPx}px"` : ''}>
          <div class="rv-viewer-main">
            <div class="mcr-stage pr-play-stage ${is3d ? 'is-3d is-tilt-3d' : 'is-2d'}" id="rv-stage" ${stageLook.dataAttrs} style="${stageLook.stageStyle}">
              ${
                is3d
                  ? `<div class="mcr-3d-mount" id="rv-3d-mount"></div>${oppHudHtml}`
                  : renderMcrBoard2DHtml(snap, {
                      showTsumogiri: true,
                      revealAllHands: this.showAllHands,
                      showNicknames: this.showNicknames,
                      hideSeatPlates: !this.showSeatPlates,
                      clickableSeatPlates: true,
                      outerStyleAttr: stageLook.outerStyleAttr,
                    })
              }
              ${this.renderLeftDisplayDockHtml()}
              ${this.renderWallDrawerHtml(frame, viewerSeat)}
              ${replayToolbarHtml}
              ${diamondToggleHtml}
            </div>

            <div class="mcr-self-dock">
              <div class="self-top-strip">
                <div class="self-badge is-clickable-plate is-cur-pov" data-switch-player-idx="${selfSeat.playerIdx}" title="현재 시점 플레이어">
                  <span class="mcr-wind-chip">${WIND_NAMES_KO[selfSeat.seat]}가</span>
                  ${this.showNicknames && !selfSeat.isHuman ? '<span class="mcr-ai-badge" title="AI 플레이어">AI</span>' : ''}
                  ${this.showNicknames ? `<strong>${esc(selfSeat.name)}</strong>` : ''}
                  <span class="self-score ${selfSeat.score > 0 ? 'pos' : selfSeat.score < 0 ? 'neg' : ''}">${selfSeat.score > 0 ? `+${selfSeat.score}` : selfSeat.score}점</span>
                  ${selfSeat.flowers.length > 0 ? `<span class="mcr-fl-pill"><img class="mcr-flower-ico" src="${selfSeat.flowers.length >= 4 ? '/brand/flower-icon-red.png' : '/brand/flower-icon-gold.png'}" alt="화패" /><span>×${selfSeat.flowers.length}</span></span>` : ''}
                </div>
              </div>
              <div class="self-hand-row">
                <div class="self-hand-strip">
                  ${(() => {
                    const rawHand = selfSeat.hand ?? [];
                    const isSelfWin =
                      frame.state.isEnd &&
                      snap.settlement?.kind === 'hu' &&
                      snap.settlement.winnerSeat === selfSeat.seat &&
                      snap.settlement.winningTile !== undefined;
                    if (isSelfWin) {
                      const ord = orderWinningHandForDisplay(
                        snap.settlement!.revealedHands[selfSeat.seat] ?? rawHand,
                        snap.settlement!.winningTile,
                      );
                      return [
                        ...ord.base.map((t) => renderTileSvg(t, 'hd', '', `title="${esc(tileNameKo(t))}"`)),
                        ...(ord.winTile !== null
                          ? [renderTileSvg(ord.winTile, 'hd', 'is-drawn-gap is-win-tile', `title="${esc(tileNameKo(ord.winTile))} (화료패)"`)]
                          : []),
                      ].join('');
                    }
                    // Build MAKA / paipu-review style per-tile AI probability map above hand tiles
                    const cmpListForBars = this.getEffectiveCompareEntries(viewerSeat);
                    const activeCmpForBars =
                      cmpListForBars.length > 0
                        ? (cmpListForBars.find((x) => x.id === this.activeCompareModelId) ?? cmpListForBars[0])
                        : null;
                    const candsForBars = activeCmpForBars
                      ? activeCmpForBars.output.candidates
                      : curDec?.candidates ?? [];
                    const tileProbMap = new Map<number, number>();
                    let aiBestDiscardTile: number | undefined;
                    if (candsForBars.length > 0) {
                      const topC = candsForBars[0];
                      if (topC.action.type === 'discard' && topC.action.tile !== undefined) {
                        aiBestDiscardTile = topC.action.tile;
                      }
                      for (const c of candsForBars) {
                        if (c.action.type === 'discard' && c.action.tile !== undefined) {
                          tileProbMap.set(c.action.tile, Math.max(tileProbMap.get(c.action.tile) ?? 0, c.prob));
                        }
                      }
                    }
                    const actualDiscardTile =
                      curDec?.actualAction.type === 'discard' ? curDec.actualAction.tile : undefined;
                    const showAnyProbBars = tileProbMap.size > 0;

                    return rawHand
                      .map((t, i, arr) => {
                        const isGap = i === arr.length - 1 && selfSeat.hasDrawn;
                        const realHits = dealInMap.get(t);
                        const aiRisk = aiHandDealIn?.[t];
                        const isDanger = Boolean(realHits && realHits.length > 0);
                        const prob = tileProbMap.get(t) ?? 0;
                        const isAiBest = aiBestDiscardTile !== undefined && t === aiBestDiscardTile;
                        const isActual = actualDiscardTile !== undefined && t === actualDiscardTile;
                        const tipParts = [tileNameKo(t)];
                        if (prob >= 0.01) tipParts.push(`AI 추천 확률 ${Math.round(prob * 100)}%`);
                        if (isDanger) {
                          tipParts.push(
                            `방총 위험: ${realHits!.map((h) => `${WIND_NAMES_KO[h.seat]}가 ${h.fan}점`).join(', ')}`,
                          );
                        } else if (aiRisk !== undefined) {
                          tipParts.push(`AI 추정 방총률 ${(aiRisk * 100).toFixed(1)}%`);
                        }
                        const tileEl = renderTileSvg(
                          t,
                          'hd',
                          [
                            !showAnyProbBars && !this.showDealInTiles && isGap ? 'is-drawn-gap' : '',
                            isDanger ? 'is-dealin-danger' : '',
                            isAiBest ? 'is-ai-best-tile' : '',
                            isActual && !isAiBest ? 'is-actual-tile' : '',
                          ]
                            .filter(Boolean)
                            .join(' '),
                          `title="${esc(tipParts.join(' · '))}"`,
                        );

                        const barHtml = showAnyProbBars
                          ? prob >= 0.01
                            ? `<span class="rv-hand-prob-col ${isAiBest ? 'is-best' : isActual ? 'is-actual' : ''}"><span class="rv-hp-pct">${Math.round(prob * 100)}%</span><span class="rv-hp-bar" style="height:${Math.max(4, Math.round(prob * 36))}px"></span></span>`
                            : `<span class="rv-hand-prob-col is-empty"></span>`
                          : '';

                        let dealBadgeHtml = '';
                        if (this.showDealInTiles) {
                          if (isDanger) {
                            const maxFan = Math.max(...realHits!.map((h) => h.fan));
                            dealBadgeHtml = `<span class="rv-dealin-badge is-real">방총 ${maxFan}점</span>`;
                          } else if (aiRisk !== undefined && aiRisk >= 0.05) {
                            dealBadgeHtml = `<span class="rv-dealin-badge is-est">${Math.round(aiRisk * 100)}%</span>`;
                          }
                        }

                        if (!showAnyProbBars && !dealBadgeHtml) return tileEl;
                        return `<span class="rv-hand-tile-wrap${isGap ? ' is-drawn-gap' : ''}${showAnyProbBars ? ' has-prob-bar' : ''}">${barHtml}${tileEl}${dealBadgeHtml}</span>`;
                      })
                      .join('');
                  })()}
                </div>
                ${
                  !is3d && selfSeat.melds.length > 0
                    ? `<div class="self-melds-strip">${selfSeat.melds
                        .map((m) =>
                          renderMeldBlockHtml(m, selfSeat.seat, 'ml', {
                            revealed: frame.state.isEnd || this.showAllHands,
                            animateAnkanReveal: frame.state.isEnd,
                            isOwner: true,
                          }),
                        )
                        .join('')}</div>`
                    : ''
                }
              </div>
            </div>
          </div>

          ${
            this.uiMode === 'minimal'
              ? (() => {
                  const mobTl = this.renderTimelineHtml();
                  const mobTlHtml = mobTl
                    ? `<div class="rv-mob-tl-strip"><div class="rv-timeline">${mobTl}</div></div>`
                    : '';
                  return `<aside class="rv-min-side-panel" aria-label="간단 복기 조작 패널">${mobTlHtml}${this.renderMinimalDeckHtml(frame, viewerSeat, roundLabelKo)}</aside>`;
                })()
              : ''
          }
          ${this.uiMode === 'detail' ? `<div class="rv-room-splitter" id="rv-room-splitter" role="separator" aria-orientation="vertical" title="드래그해 좌우 폭 조절 · 더블클릭으로 기본 크기 복원"></div>` : ''}
          ${this.renderSidePanelHtml(frame, viewerSeat, roundLabelKo)}
        </div>
        ${this.renderMobileDetailFabHtml(frame, viewerSeat)}
        ${this.renderReplaySettlementModalHtml()}
      </div>
    `;

    const activeImg = getActiveCustomMatItem(this.appearancePrefs);
    const placePlates = () => {
      if (!this.renderer3d) return;
      const a = this.renderer3d.getSeatPlateAnchors();
      const topEl = this.container.querySelector<HTMLElement>('.mcr-3d-plate.hud-top');
      const leftEl = this.container.querySelector<HTMLElement>('.mcr-3d-plate.hud-left');
      const rightEl = this.container.querySelector<HTMLElement>('.mcr-3d-plate.hud-right');
      if (topEl) { topEl.style.left = `${a.top.x}px`; topEl.style.top = `${a.top.y}px`; topEl.style.transform = `translate(${a.top.tx}, ${a.top.ty})`; }
      if (leftEl) { leftEl.style.left = `${a.left.x}px`; leftEl.style.top = `${a.left.y}px`; leftEl.style.transform = `translate(${a.left.tx}, ${a.left.ty})`; }
      if (rightEl) { rightEl.style.left = `${a.right.x}px`; rightEl.style.top = `${a.right.y}px`; rightEl.style.transform = `translate(${a.right.tx}, ${a.right.ty})`; }
    };

    if (is3d) {
      if (this.cleanup2dScaler) {
        this.cleanup2dScaler();
        this.cleanup2dScaler = null;
      }
      const mount = this.container.querySelector<HTMLElement>('#rv-3d-mount');
      if (mount) {
        if (!this.persistent3dCanvas || !this.renderer3d) {
          const cv = document.createElement('canvas');
          cv.id = 'mcr-3d-canvas';
          cv.className = 'mcr-3d-canvas';
          this.persistent3dCanvas = cv;
          this.renderer3d = new McrTable3DRenderer(cv);
          this.resizeObserver?.disconnect();
          this.resizeObserver = new ResizeObserver(() => {
            if (this.lastRenderedSnap) {
              this.renderer3d?.render(this.lastRenderedSnap);
              placePlates();
            }
          });
          this.resizeObserver.observe(cv);
        }
        mount.replaceWith(this.persistent3dCanvas);
        this.renderer3d.setThemes(
          this.appearancePrefs.matTheme,
          this.appearancePrefs.backTheme,
          activeImg ? '' : this.appearancePrefs.customMatColor,
          this.appearancePrefs.customBackColor,
          activeImg?.dataUrl || '',
          this.appearancePrefs.customSurroundColor,
          activeImg?.avgColor || '',
          darkTheme,
        );
        if (playStepFx) {
          this.triggerReplayStepFx(frame, snap);
        }
        this.renderer3d.render(snap);
        placePlates();
      }
    } else {
      this.cleanup3dOnly();
      if (this.cleanup2dScaler) {
        this.cleanup2dScaler();
        this.cleanup2dScaler = null;
      }
      this.cleanup2dScaler = attachBoard2DScaler(this.container);
      if (playStepFx) {
        this.triggerReplayStepFx(frame, snap);
      }
    }

    this.bindEvents();
  }

  private update2DSameTileHighlight(tid: number | null): void {
    this.container.querySelectorAll<HTMLElement>('.mcr-stage [data-board-tid]').forEach((el) => {
      const match = tid !== null && Number(el.dataset.boardTid) === tid;
      el.classList.toggle('is-same-tile-hl', match);
    });
  }

  private applyPaipuHoverTile(tid: number | null): void {
    if (this.hoveredTileId === tid) return;
    this.hoveredTileId = tid;
    this.renderer3d?.setVisualOptions({ highlightTileId: tid });
    this.update2DSameTileHighlight(tid);
  }

  private applyMobFabSavedPos(wrap: HTMLElement | null): void {
    if (!wrap) return;
    if (!this.mobFabPos) {
      wrap.classList.remove('is-custom-pos');
      wrap.style.left = '';
      wrap.style.top = '';
      wrap.style.right = '';
      wrap.style.bottom = '';
      wrap.style.transform = '';
      return;
    }
    const vw = window.innerWidth || 667;
    const vh = window.innerHeight || 375;
    const rect = wrap.getBoundingClientRect();
    const w = Math.max(80, rect.width || 240);
    const h = Math.max(24, rect.height || 26);
    const cx = Math.max(4, Math.min(vw - w - 4, this.mobFabPos.x));
    const cy = Math.max(4, Math.min(vh - h - 4, this.mobFabPos.y));
    wrap.classList.add('is-custom-pos');
    wrap.style.left = `${Math.round(cx)}px`;
    wrap.style.top = `${Math.round(cy)}px`;
    wrap.style.right = 'auto';
    wrap.style.bottom = 'auto';
    wrap.style.transform = 'none';
  }

  private bindEvents(): void {
    this.cleanupActiveScrub?.();
    this.cleanupActiveFabDrag?.();
    const viewerMain = this.container.querySelector<HTMLElement>('.rv-viewer-main');
    const handStrip = this.container.querySelector<HTMLElement>('.self-hand-strip');
    const handTiles = Array.from(
      this.container.querySelectorAll<HTMLElement>('.self-hand-strip .mj-tile.hd[data-board-tid]'),
    );

    const getTileVisualTarget = (tileEl: HTMLElement): HTMLElement =>
      tileEl.closest<HTMLElement>('.rv-hand-tile-wrap') ?? tileEl;

    const clearHandScrubVisual = () => {
      for (const t of handTiles) {
        t.classList.remove('is-touch-scrub');
        getTileVisualTarget(t).classList.remove('is-touch-scrub');
      }
    };

    const findScrubTile = (clientX: number, clientY: number): HTMLElement | null => {
      const direct = document
        .elementFromPoint(clientX, clientY)
        ?.closest<HTMLElement>('.self-hand-strip .mj-tile.hd[data-board-tid]');
      if (direct) return direct;
      if (!handStrip || handTiles.length === 0) return null;
      const stripRect = handStrip.getBoundingClientRect();
      if (
        clientY < stripRect.top - 34 ||
        clientY > stripRect.bottom + 28 ||
        clientX < stripRect.left - 14 ||
        clientX > stripRect.right + 14
      ) {
        return null;
      }
      let best: HTMLElement | null = null;
      let bestDist = Infinity;
      for (const t of handTiles) {
        const r = t.getBoundingClientRect();
        if (clientX >= r.left - 2 && clientX <= r.right + 2) return t;
        const d = Math.abs(clientX - (r.left + r.width * 0.5));
        if (d < bestDist && d <= r.width * 0.75) {
          bestDist = d;
          best = t;
        }
      }
      return best;
    };

    // Desktop mouse hover over hand tiles highlights matching board tiles
    for (const tileEl of handTiles) {
      const tid = Number(tileEl.dataset.boardTid);
      if (!Number.isFinite(tid)) continue;
      tileEl.addEventListener('pointerenter', (ev) => {
        if (ev.pointerType === 'mouse') this.applyPaipuHoverTile(tid);
      });
    }
    if (handStrip) {
      handStrip.addEventListener('mouseleave', () => {
        this.applyPaipuHoverTile(null);
      });
    }

    // Touch / pointer outside-to-hand & across-hand scrubbing ("밖에 찍고 드르륵") in Paipu Viewer!
    if (viewerMain && handTiles.length > 0) {
      viewerMain.addEventListener('pointerdown', (downEv) => {
        if (downEv.button !== 0 && downEv.pointerType === 'mouse') return;
        const target = downEv.target as HTMLElement | null;
        if (!target) return;
        if (
          target.closest(
            'button, a, input, select, .rv-left-dock, .rv-diamond-toggle, .rv-floating-bar, .rv-wall-modal, .rv-mob-fab-wrap, .self-badge, .mcr-3d-plate',
          )
        ) {
          return;
        }
        this.cleanupActiveScrub?.();
        const pointerId = downEv.pointerId;
        let lastEl: HTMLElement | null = null;

        const updateAt = (x: number, y: number, isTouch: boolean) => {
          const hit = findScrubTile(x, y);
          if (hit) {
            if (hit !== lastEl) {
              lastEl = hit;
              clearHandScrubVisual();
              getTileVisualTarget(hit).classList.add('is-touch-scrub');
              hit.classList.add('is-touch-scrub');
              if (isTouch) playAudio.playDraw();
              const tid = Number(hit.dataset.boardTid);
              this.applyPaipuHoverTile(Number.isFinite(tid) ? tid : null);
            }
          } else if (lastEl !== null) {
            lastEl = null;
            clearHandScrubVisual();
            this.applyPaipuHoverTile(null);
          }
        };

        if (target.closest('.self-hand-strip')) {
          updateAt(downEv.clientX, downEv.clientY, downEv.pointerType !== 'mouse');
        }

        const onMove = (ev: PointerEvent) => {
          if (ev.pointerId !== pointerId) return;
          updateAt(ev.clientX, ev.clientY, ev.pointerType !== 'mouse');
        };
        const detach = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onEnd);
          window.removeEventListener('pointercancel', onEnd);
          clearHandScrubVisual();
          this.applyPaipuHoverTile(null);
          if (this.cleanupActiveScrub === detach) this.cleanupActiveScrub = null;
        };
        const onEnd = (ev: PointerEvent) => {
          if (ev.pointerId !== pointerId) return;
          detach();
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onEnd);
        window.addEventListener('pointercancel', onEnd);
        this.cleanupActiveScrub = detach;
      });
    }

    // Draggable Mobile Floating Replay Bar (drag anywhere to move + double-tap grip/bar to reset!)
    const fabWrap = this.container.querySelector<HTMLElement>('#rv-mob-fab-wrap');
    const fabBar = this.container.querySelector<HTMLElement>('#rv-mob-fab');
    const fabGrip = this.container.querySelector<HTMLElement>('#rv-fab-grip');
    if (fabWrap && fabBar) {
      this.applyMobFabSavedPos(fabWrap);
      const resetFabPosition = () => {
        this.mobFabPos = null;
        try { localStorage.removeItem('mahjong_party_rv_fab_pos_v1'); } catch { /* ignore */ }
        this.applyMobFabSavedPos(fabWrap);
        fabWrap.classList.add('is-pos-reset');
        setTimeout(() => fabWrap.classList.remove('is-pos-reset'), 260);
      };

      fabBar.addEventListener(
        'click',
        (ev) => {
          if (performance.now() < this.suppressFabClickUntil) {
            ev.preventDefault();
            ev.stopPropagation();
          }
        },
        true,
      );

      fabGrip?.addEventListener('click', (ev) => {
        ev.preventDefault();
        const now = performance.now();
        if (now - this.lastFabGripTapAt <= 360) {
          this.lastFabGripTapAt = 0;
          resetFabPosition();
        } else {
          this.lastFabGripTapAt = now;
        }
      });

      fabBar.addEventListener('dblclick', (ev) => {
        if ((ev.target as HTMLElement).closest('button:not(#rv-fab-grip)')) return;
        ev.preventDefault();
        resetFabPosition();
      });

      fabBar.addEventListener('pointerdown', (downEv) => {
        if (downEv.button !== 0 && downEv.pointerType === 'mouse') return;
        this.cleanupActiveFabDrag?.();
        const pointerId = downEv.pointerId;
        const startX = downEv.clientX;
        const startY = downEv.clientY;
        const initRect = fabWrap.getBoundingClientRect();
        let dragging = false;

        const onMove = (ev: PointerEvent) => {
          if (ev.pointerId !== pointerId) return;
          const dx = ev.clientX - startX;
          const dy = ev.clientY - startY;
          if (!dragging) {
            if (Math.hypot(dx, dy) < 6) return;
            dragging = true;
            fabWrap.classList.add('is-dragging');
          }
          const vw = window.innerWidth || 667;
          const vh = window.innerHeight || 375;
          const nextX = Math.max(4, Math.min(vw - initRect.width - 4, initRect.left + dx));
          const nextY = Math.max(4, Math.min(vh - initRect.height - 4, initRect.top + dy));
          this.mobFabPos = { x: nextX, y: nextY };
          this.applyMobFabSavedPos(fabWrap);
        };

        const detach = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          fabWrap.classList.remove('is-dragging');
          if (this.cleanupActiveFabDrag === detach) this.cleanupActiveFabDrag = null;
        };

        const onUp = (ev: PointerEvent) => {
          if (ev.pointerId !== pointerId) return;
          detach();
          if (dragging && this.mobFabPos) {
            this.suppressFabClickUntil = performance.now() + 280;
            try {
              localStorage.setItem('mahjong_party_rv_fab_pos_v1', JSON.stringify(this.mobFabPos));
            } catch { /* ignore */ }
          }
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
        this.cleanupActiveFabDrag = detach;
      });
    }
    this.container.querySelector('#rv-back-btn')?.addEventListener('click', () => {
      this.stopAutoPlay();
      this.onBack();
    });

    // Left collapsible display dock (matching in-game 정화후보텐역AI bar!)
    this.container.querySelector('#rv-dock-hands')?.addEventListener('click', () => {
      this.showAllHands = !this.showAllHands;
      try { localStorage.setItem('mahjong_party_paipu_hands_v1', this.showAllHands ? '1' : '0'); } catch { /* ignore */ }
      this.render();
    });
    this.container.querySelector('#rv-dock-dealin')?.addEventListener('click', () => {
      this.showDealInTiles = !this.showDealInTiles;
      try { localStorage.setItem('mahjong_party_paipu_dealin_v1', this.showDealInTiles ? '1' : '0'); } catch { /* ignore */ }
      this.render();
    });
    this.container.querySelector('#rv-dock-fx')?.addEventListener('click', () => {
      this.fxEnabled = !this.fxEnabled;
      try { localStorage.setItem('mahjong_party_paipu_fx_v2', this.fxEnabled ? '1' : '0'); } catch { /* ignore */ }
      this.render();
    });
    this.container.querySelector('#rv-dock-plates')?.addEventListener('click', () => {
      this.showSeatPlates = !this.showSeatPlates;
      try { localStorage.setItem('mahjong_party_paipu_plates_v1', this.showSeatPlates ? '1' : '0'); } catch { /* ignore */ }
      this.render();
    });
    this.container.querySelector('#rv-dock-nicks')?.addEventListener('click', () => {
      this.showNicknames = !this.showNicknames;
      try { localStorage.setItem('mahjong_party_paipu_nicks_v1', this.showNicknames ? '1' : '0'); } catch { /* ignore */ }
      this.render();
    });
    this.container.querySelector('#rv-dock-wall')?.addEventListener('click', () => {
      this.showWallOpen = !this.showWallOpen;
      this.render();
    });
    this.container.querySelector('#rv-dock-studio')?.addEventListener('click', () => {
      this.openCurrentFrameInStudio();
    });
    this.container.querySelector('#rv-dock-nanikiru')?.addEventListener('click', () => {
      this.openCurrentFrameNanikiru();
    });
    this.container.querySelector('#rv-dock-toggle')?.addEventListener('click', () => {
      this.dockExpanded = !this.dockExpanded;
      try { localStorage.setItem('mahjong_party_paipu_dock_exp_v1', this.dockExpanded ? '1' : '0'); } catch { /* ignore */ }
      this.render();
    });

    // Click any player's nickname plate (3D or 2D) to switch viewer POV to that player
    this.container.querySelectorAll<HTMLElement>('[data-switch-player-idx]').forEach((el) => {
      const switchTo = () => {
        const nextIdx = Number(el.dataset.switchPlayerIdx);
        if (!Number.isNaN(nextIdx) && nextIdx !== this.focusPlayerIdx) {
          this.focusPlayerIdx = nextIdx;
          this.render();
        }
      };
      el.addEventListener('click', switchTo);
      el.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          switchTo();
        }
      });
    });
    this.container.querySelector('#rv-mode-btn')?.addEventListener('click', () => {
      this.appearancePrefs.mode = this.appearancePrefs.mode === '3d' ? '2d' : '3d';
      markTableModeExplicit(this.appearancePrefs.mode);
      saveTableAppearance(this.appearancePrefs);
      this.render();
    });
    this.container.querySelector('#rv-fullscreen-btn')?.addEventListener('click', () => {
      void toggleAppFullscreen().then(() => {
        const btn = this.container.querySelector<HTMLButtonElement>('#rv-fullscreen-btn');
        if (btn) {
          btn.classList.toggle('is-on', isFullscreenActive());
          btn.textContent = isFullscreenActive() ? '창모드' : '전체화면';
        }
      });
    });
    this.container.querySelector('#rv-share-paipu-btn')?.addEventListener('click', async () => {
      if (this.sharingPaipu) return;
      this.sharingPaipu = true;
      this.render();
      try {
        const res = await publishSharedMatch(this.match);
        let copied = false;
        try {
          await navigator.clipboard.writeText(res.shareUrl);
          copied = true;
        } catch {
          window.prompt('아래 공유 링크를 복사해 전달해 주세요:', res.shareUrl);
        }
        const rawKb = res.rawBytes < 1024 ? `${res.rawBytes}B` : `${(res.rawBytes / 1024).toFixed(1)}KB`;
        const cmpKb = res.compressedBytes < 1024 ? `${res.compressedBytes}B` : `${(res.compressedBytes / 1024).toFixed(1)}KB`;
        const revTxt = res.reviewCount > 0 ? ` · AI 복기 ${res.reviewCount}건 포함` : '';
        showNativeToast(
          `${copied ? '패보 공유 링크 복사 완료!' : '패보 공유 링크 생성 완료!'} (${rawKb} → ${cmpKb}${revTxt})`,
        );
      } catch (err) {
        showNativeToast(err instanceof Error ? err.message : '공유 링크 생성에 실패했어요.');
      } finally {
        this.sharingPaipu = false;
        this.render();
      }
    });
    this.container.querySelector('#rv-save-shared-btn')?.addEventListener('click', async () => {
      if (this.savedSharedToLocal) return;
      try {
        await saveMatchRecord(this.match);
        this.savedSharedToLocal = true;
        showNativeToast('공유 패보와 AI 복기를 내 대국 기록에 저장했어요!');
        this.render();
      } catch (err) {
        showNativeToast(err instanceof Error ? err.message : '저장에 실패했어요.');
      }
    });
    this.container.querySelector('#rv-feedback-btn')?.addEventListener('click', () => {
      openFeedbackModal({
        currentView: 'paipu_viewer',
        extraMeta: {
          국: `${this.roundIdx + 1}/${this.match.rounds.length}`,
          스텝: `${this.stepIdx + 1}/${this.curFrames.length}`,
          시점: this.appearancePrefs.mode.toUpperCase(),
        },
      });
    });
    this.container.querySelector<HTMLSelectElement>('#rv-seat-sel')?.addEventListener('change', (e) => {
      this.focusPlayerIdx = Number((e.target as HTMLSelectElement).value);
      this.render();
    });
    this.container.querySelector<HTMLSelectElement>('#rv-round-select')?.addEventListener('change', (e) => {
      this.stopAutoPlay();
      this.selectRound(Number((e.target as HTMLSelectElement).value));
    });

    // Screenshot diamond ON/OFF toolbar toggle
    this.container.querySelector('#rv-toggle-toolbar')?.addEventListener('click', () => {
      this.toolbarOpen = !this.toolbarOpen;
      this.showRoundPicker = false;
      this.showTurnPicker = false;
      this.render();
    });

    // Wall modal buttons & backdrop close
    const toggleWall = () => {
      this.showWallOpen = !this.showWallOpen;
      this.render();
    };
    this.container.querySelector('#rv-wall-btn')?.addEventListener('click', toggleWall);
    this.container.querySelector('#rv-wall-head-btn')?.addEventListener('click', toggleWall);
    this.container.querySelector('#rv-wall-modal')?.addEventListener('click', (e) => {
      if ((e.target as HTMLElement)?.id === 'rv-wall-modal') {
        this.showWallOpen = false;
        this.render();
      }
    });

    // Navigation buttons (works across right dock, minimal deck, and optional floating toolbar!)
    this.container.querySelectorAll('#rv-prev-round').forEach((el) =>
      el.addEventListener('click', () => {
        this.stopAutoPlay();
        this.selectRound(this.roundIdx - 1);
      }),
    );
    this.container.querySelectorAll('#rv-next-round').forEach((el) =>
      el.addEventListener('click', () => {
        this.stopAutoPlay();
        this.selectRound(this.roundIdx + 1);
      }),
    );
    this.container.querySelector('#rv-round-btn')?.addEventListener('click', () => {
      this.showRoundPicker = !this.showRoundPicker;
      if (this.showRoundPicker) this.showTurnPicker = false;
      this.render();
    });
    this.container.querySelector('#rv-turn-btn')?.addEventListener('click', () => {
      this.showTurnPicker = !this.showTurnPicker;
      if (this.showTurnPicker) this.showRoundPicker = false;
      this.render();
    });
    this.container.querySelector('#rv-dock-turn-btn')?.addEventListener('click', () => {
      this.showDockTurnPicker = !this.showDockTurnPicker;
      this.render();
    });
    this.container.querySelector('#rv-min-round-btn')?.addEventListener('click', () => {
      this.showMinRoundPicker = !this.showMinRoundPicker;
      if (this.showMinRoundPicker) this.showMinTurnPicker = false;
      this.render();
    });
    this.container.querySelector('#rv-min-turn-btn')?.addEventListener('click', () => {
      this.showMinTurnPicker = !this.showMinTurnPicker;
      if (this.showMinTurnPicker) this.showMinRoundPicker = false;
      this.render();
    });
    this.container.querySelector('#rv-ms-filter')?.addEventListener('click', () => {
      this.cycleBlunderFilter();
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-ridx]').forEach((b) => {
      b.addEventListener('click', () => {
        this.stopAutoPlay();
        this.selectRound(Number(b.dataset.ridx));
      });
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-tnum]').forEach((b) => {
      b.addEventListener('click', () => {
        this.stopAutoPlay();
        const curRnd = this.match.rounds[this.roundIdx];
        const vSeat = curRnd ? Math.max(0, curRnd.seatToPlayer.indexOf(this.focusPlayerIdx)) : 0;
        this.selectTurn(Number(b.dataset.tnum), vSeat);
      });
    });
    this.container.querySelectorAll('#rv-prev-turn').forEach((el) =>
      el.addEventListener('click', () => {
        this.stopAutoPlay();
        this.jumpTurn(-1);
      }),
    );
    this.container.querySelectorAll('#rv-next-turn').forEach((el) =>
      el.addEventListener('click', () => {
        this.stopAutoPlay();
        this.jumpTurn(1);
      }),
    );
    this.container.querySelectorAll('#rv-prev-step').forEach((el) =>
      el.addEventListener('click', () => {
        this.stopAutoPlay();
        this.stepDelta(-1);
      }),
    );
    this.container.querySelectorAll('#rv-next-step').forEach((el) =>
      el.addEventListener('click', () => {
        this.stopAutoPlay();
        this.stepDelta(1);
      }),
    );
    this.container.querySelectorAll('#rv-play-btn').forEach((el) =>
      el.addEventListener('click', () => {
        this.toggleAutoPlay();
      }),
    );
    this.container.querySelectorAll('#rv-prev-blunder').forEach((el) =>
      el.addEventListener('click', () => {
        this.stopAutoPlay();
        this.jumpBlunder(-1);
      }),
    );
    this.container.querySelectorAll('#rv-next-blunder').forEach((el) =>
      el.addEventListener('click', () => {
        this.stopAutoPlay();
        this.jumpBlunder(1);
      }),
    );

    // Simple UI <-> Detail UI switch (guaranteed working from HUD, right dock, minimal deck, and mobile FAB!)
    this.container.querySelectorAll<HTMLButtonElement>('[data-rv-uimode]').forEach((b) => {
      b.addEventListener('click', () => {
        const nextMode = b.dataset.rvUimode === 'minimal' ? 'minimal' : 'detail';
        if (nextMode !== this.uiMode) {
          this.uiMode = nextMode;
          this.mobFabDrawerOpen = false;
          try {
            const modeKey = this.isMobileViewport()
              ? 'mahjong_party_paipu_ui_mode_mob_v1'
              : 'mahjong_party_paipu_ui_mode_v2';
            localStorage.setItem(modeKey, this.uiMode);
          } catch {
            // ignore
          }
          this.render();
        }
      });
    });

    // Mobile Floating Control Bar (`.rv-mob-fab`) actions
    this.container.querySelector('#rv-fab-wall')?.addEventListener('click', () => {
      this.showWallOpen = !this.showWallOpen;
      this.showRoundPicker = false;
      this.showTurnPicker = false;
      this.mobFabDrawerOpen = false;
      this.render();
    });
    this.container.querySelector('#rv-fab-round-btn')?.addEventListener('click', () => {
      this.showRoundPicker = !this.showRoundPicker;
      if (this.showRoundPicker) {
        this.showTurnPicker = false;
        this.mobFabDrawerOpen = false;
      }
      this.render();
    });
    this.container.querySelector('#rv-fab-turn-btn')?.addEventListener('click', () => {
      this.showTurnPicker = !this.showTurnPicker;
      if (this.showTurnPicker) {
        this.showRoundPicker = false;
        this.mobFabDrawerOpen = false;
      }
      this.render();
    });
    this.container.querySelector('#rv-fab-more')?.addEventListener('click', () => {
      this.mobFabDrawerOpen = !this.mobFabDrawerOpen;
      if (this.mobFabDrawerOpen) {
        this.showRoundPicker = false;
        this.showTurnPicker = false;
      }
      this.render();
    });
    this.container.querySelector('#rv-fab-filter')?.addEventListener('click', () => {
      this.cycleBlunderFilter();
    });
    this.container.querySelector('#rv-fab-min')?.addEventListener('click', () => {
      this.mobFabMinimized = true;
      this.mobFabDrawerOpen = false;
      this.showRoundPicker = false;
      this.showTurnPicker = false;
      this.render();
    });
    this.container.querySelector('#rv-fab-expand')?.addEventListener('click', () => {
      this.mobFabMinimized = false;
      this.render();
    });
    this.container.querySelector('#rv-fab-prev-turn')?.addEventListener('click', () => {
      this.stopAutoPlay();
      this.jumpTurn(-1);
    });
    this.container.querySelector('#rv-fab-next-turn')?.addEventListener('click', () => {
      this.stopAutoPlay();
      this.jumpTurn(1);
    });
    this.container.querySelector('#rv-fab-prev-bad')?.addEventListener('click', () => {
      this.stopAutoPlay();
      this.jumpBlunder(-1);
    });
    this.container.querySelector('#rv-fab-next-bad')?.addEventListener('click', () => {
      this.stopAutoPlay();
      this.jumpBlunder(1);
    });
    this.container.querySelector('#rv-fab-prev-round')?.addEventListener('click', () => {
      this.stopAutoPlay();
      this.mobFabDrawerOpen = false;
      this.selectRound(this.roundIdx - 1);
    });
    this.container.querySelector('#rv-fab-next-round')?.addEventListener('click', () => {
      this.stopAutoPlay();
      this.mobFabDrawerOpen = false;
      this.selectRound(this.roundIdx + 1);
    });
    this.container.querySelector('#rv-fab-prev-step')?.addEventListener('click', () => {
      this.stopAutoPlay();
      this.stepDelta(-1);
    });
    this.container.querySelector('#rv-fab-next-step')?.addEventListener('click', () => {
      this.stopAutoPlay();
      this.stepDelta(1);
    });
    this.container.querySelector('#rv-fab-run-ai')?.addEventListener('click', () => {
      this.mobFabDrawerOpen = false;
      void this.startAiReview();
    });
    this.container.querySelector('#rv-fab-compare')?.addEventListener('click', () => {
      this.mobFabDrawerOpen = false;
      void this.runMultiModelCompare();
    });
    this.container.querySelector('#rv-fab-studio')?.addEventListener('click', () => {
      this.mobFabDrawerOpen = false;
      this.openCurrentFrameInStudio();
    });
    this.container.querySelector('#rv-fab-nanikiru')?.addEventListener('click', () => {
      this.mobFabDrawerOpen = false;
      this.openCurrentFrameNanikiru();
    });
    this.container.querySelector('#rv-fab-play')?.addEventListener('click', () => {
      this.toggleAutoPlay();
    });

    // Simple UI blunder filter cycle & AI model cycle buttons
    this.container.querySelector('#rv-min-filter')?.addEventListener('click', () => {
      this.cycleBlunderFilter();
    });
    this.container.querySelectorAll<HTMLElement>('[data-rv-cycle-model]').forEach((el) => {
      el.addEventListener('click', () => {
        const targetId = el.dataset.rvCycleModel;
        void this.cycleActiveModel(targetId);
      });
    });

    // Engine selection toggle chips (synced across Paipu Viewer & Match History!)
    this.container.querySelectorAll<HTMLButtonElement>('[data-rv-eng-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mid = btn.dataset.rvEngToggle;
        if (mid) this.toggleSelectedModel(mid);
      });
    });
    this.container.querySelector('#rv-ef-expand-btn')?.addEventListener('click', () => {
      this.showAllReviewEngines = !this.showAllReviewEngines;
      this.render();
    });
    this.container.querySelector('#rv-dock-ai-strip')?.addEventListener('click', () => {
      const bar = this.container.querySelector<HTMLElement>('.rv-eng-filter-bar');
      bar?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });

    // Desktop draggable divider bar between left tabletop and right analysis panel
    const splitter = this.container.querySelector<HTMLElement>('#rv-room-splitter');
    const viewerBody = this.container.querySelector<HTMLElement>('#rv-viewer-body');
    if (splitter && viewerBody) {
      splitter.addEventListener('dblclick', () => {
        this.sidePanelWidthPx = null;
        viewerBody.style.removeProperty('--rv-side-w');
        try { localStorage.removeItem('mahjong_party_paipu_side_w_v1'); } catch { /* ignore */ }
      });
      splitter.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        splitter.classList.add('is-dragging');
        document.body.style.cursor = 'col-resize';
        const bodyRect = viewerBody.getBoundingClientRect();
        const maxSide = Math.min(680, Math.max(360, Math.floor(bodyRect.width * 0.56)));
        const onMove = (ev: PointerEvent) => {
          const nextW = Math.round(Math.max(310, Math.min(maxSide, bodyRect.right - ev.clientX)));
          this.sidePanelWidthPx = nextW;
          viewerBody.style.setProperty('--rv-side-w', `${nextW}px`);
        };
        const onUp = () => {
          splitter.classList.remove('is-dragging');
          document.body.style.cursor = '';
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          if (this.sidePanelWidthPx !== null) {
            try {
              localStorage.setItem('mahjong_party_paipu_side_w_v1', String(this.sidePanelWidthPx));
            } catch { /* ignore */ }
          }
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });
    }

    // Model detail info modal button (`ⓘ`)
    this.container.querySelectorAll<HTMLButtonElement>('[data-open-model-detail]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mid = btn.dataset.openModelDetail;
        if (mid) openModelDetailModal(mid);
      });
    });

    // Multi-model comparison & active model bar pickers
    const triggerCompare = () => {
      void this.runMultiModelCompare();
    };
    this.container.querySelector('#rv-run-compare-btn')?.addEventListener('click', triggerCompare);
    this.container.querySelector('#rv-run-compare-hero')?.addEventListener('click', triggerCompare);
    this.container.querySelector('#rv-dock-compare-btn')?.addEventListener('click', triggerCompare);
    this.container.querySelectorAll<HTMLElement>('[data-rv-cmp-pick]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = el.dataset.rvCmpPick;
        if (id) {
          this.activeCompareModelId = id;
          this.render();
        }
      });
    });

    // Studio & Nanikiru PNG buttons
    this.container.querySelector('#rv-studio-head-btn')?.addEventListener('click', () => {
      this.openCurrentFrameInStudio();
    });
    this.container.querySelector('#rv-open-studio-btn')?.addEventListener('click', () => {
      this.openCurrentFrameInStudio();
    });
    this.container.querySelector('#rv-nanikiru-head-btn')?.addEventListener('click', () => {
      this.openCurrentFrameNanikiru();
    });
    this.container.querySelector('#rv-open-nanikiru-btn')?.addEventListener('click', () => {
      this.openCurrentFrameNanikiru();
    });

    // AI review run / download
    this.container.querySelector<HTMLSelectElement>('#rv-model-sel')?.addEventListener('change', (e) => {
      const next = (e.target as HTMLSelectElement).value;
      if (isCoachAndReviewAllowedModelId(next)) {
        this.reviewModelId = next;
        this.activeCompareModelId = next;
        if (!this.selectedModelIds.includes(next)) {
          this.selectedModelIds = [next, ...this.selectedModelIds];
          saveSelectedReviewModelIds(this.selectedModelIds);
        }
        this.render();
      }
    });
    this.container.querySelector('#rv-run-ai')?.addEventListener('click', () => {
      void this.startAiReview();
    });
    this.container.querySelector('#rv-run-ai-hero')?.addEventListener('click', () => {
      void this.startAiReview();
    });
    this.container.querySelector('#rv-dl-mars-btn')?.addEventListener('click', () => {
      void this.downloadDefaultReviewModel();
    });

    // Timeline bars & chart dots jump
    this.container.querySelectorAll<HTMLElement>('[data-jump-step]').forEach((el) => {
      el.addEventListener('click', () => {
        const targetStep = Number(el.dataset.jumpStep);
        if (!Number.isNaN(targetStep)) {
          this.stopAutoPlay();
          this.stepIdx = targetStep;
          this.render();
        }
      });
    });

    // Settlement modal open / close / round jump in Paipu Review
    const openSettle = () => {
      this.stopAutoPlay();
      this.showSettlementModal = true;
      this.render();
    };
    this.container.querySelector('#rv-open-settle-chip')?.addEventListener('click', openSettle);
    this.container.querySelector('#rv-settle-head-btn')?.addEventListener('click', openSettle);
    const closeSettle = () => {
      this.showSettlementModal = false;
      this.render();
    };
    this.container.querySelector('#rv-settle-close-x')?.addEventListener('click', closeSettle);
    this.container.querySelector('#rv-settle-close-btn')?.addEventListener('click', closeSettle);
    this.container.querySelector('#rv-settle-overlay')?.addEventListener('click', (ev) => {
      if (ev.target === ev.currentTarget) closeSettle();
    });
    this.container.querySelector('#rv-settle-prev-round')?.addEventListener('click', () => {
      this.showSettlementModal = false;
      this.selectRound(this.roundIdx - 1);
    });
    this.container.querySelector('#rv-settle-next-round')?.addEventListener('click', () => {
      this.showSettlementModal = false;
      this.selectRound(this.roundIdx + 1);
    });

    // Stage click -> Next Step (or open Settlement Modal when already at round end!)
    const stageClickEl = this.container.querySelector<HTMLElement>('#rv-stage');
    if (stageClickEl) {
      let downX = 0;
      let downY = 0;
      let downValid = false;
      const isInteractiveTarget = (t: EventTarget | null): boolean => {
        if (!(t instanceof Element)) return true;
        return Boolean(
          t.closest(
            'button, a, input, select, textarea, label, [data-switch-player-idx], [data-board-tid], .rv-left-dock, .rv-ms-toolbar-wrap, .rv-mob-fab, .rv-diamond-toggle, .rv-wall-drawer, .rv-end-chip, .mp-modal-overlay',
          ),
        );
      };
      stageClickEl.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0 || this.showSettlementModal || this.showWallOpen) {
          downValid = false;
          return;
        }
        if (isInteractiveTarget(ev.target)) {
          downValid = false;
          return;
        }
        downValid = true;
        downX = ev.clientX;
        downY = ev.clientY;
      });
      stageClickEl.addEventListener('pointerup', (ev) => {
        if (!downValid || ev.button !== 0) return;
        downValid = false;
        if (Math.hypot(ev.clientX - downX, ev.clientY - downY) > 8) return;
        if (isInteractiveTarget(ev.target)) return;
        this.stopAutoPlay();
        if (this.curFrame?.state.isEnd) {
          this.showSettlementModal = true;
          this.render();
        } else {
          this.stepDelta(1);
        }
      });
    }

    // Mouse Wheel on Board/Main area -> Rapid Next (down) / Prev (up) Step!
    const mainWheelEl = this.container.querySelector<HTMLElement>('.rv-viewer-main');
    mainWheelEl?.addEventListener(
      'wheel',
      (ev) => {
        if (this.showSettlementModal || this.showWallOpen) return;
        const target = ev.target as Element | null;
        if (
          target?.closest(
            '.rv-wall-drawer, .rv-right-panel, .mp-modal-overlay, select, textarea, .rv-round-picker, .rv-turn-picker',
          )
        ) {
          return;
        }
        if (Math.abs(ev.deltaY) < Math.abs(ev.deltaX) || ev.deltaY === 0) return;
        ev.preventDefault();
        const now = performance.now();
        this.wheelDeltaAccum += ev.deltaY;
        if (now - this.lastWheelStepAt < 45 && Math.abs(this.wheelDeltaAccum) < 120) return;
        if (Math.abs(this.wheelDeltaAccum) < 20) return;
        const dir = this.wheelDeltaAccum > 0 ? 1 : -1;
        this.wheelDeltaAccum = 0;
        this.lastWheelStepAt = now;
        this.stopAutoPlay();
        this.stepDelta(dir);
      },
      { passive: false },
    );
  }

  private cleanup3dOnly(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.renderer3d?.dispose();
    this.renderer3d = null;
    this.persistent3dCanvas = null;
  }

  private cleanup3d(): void {
    this.cleanup2dScaler?.();
    this.cleanup2dScaler = null;
    this.cleanup3dOnly();
  }

  dispose(): void {
    this.stopAutoPlay();
    this.cleanupActiveScrub?.();
    this.cleanupActiveFabDrag?.();
    if (this.shoutTimer) clearTimeout(this.shoutTimer);
    this.fxPortalHost?.remove();
    this.fxPortalHost = null;
    window.removeEventListener('keydown', this.keyHandler);
    this.cleanup3d();
  }
}
