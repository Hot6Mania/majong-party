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
import { type SavedMatchRecord, saveMatchRecord } from '../storage/matchHistory.ts';
import {
  DEFAULT_COACH_MODEL_ID,
  MCR_MODEL_MAP,
  isCoachAndReviewAllowedModelId,
  isNeuralCatalogEntry,
} from '../storage/mcrModelCatalog.ts';
import { downloadRemoteModelToVault, listVaultModels } from '../storage/mcrModelVault.ts';
import {
  type TableAppearancePrefs,
  getActiveCustomMatItem,
  loadTableAppearance,
  saveTableAppearance,
} from '../storage/tableAppearance.ts';
import { openFeedbackModal } from './feedbackModal.ts';
import { isFullscreenActive, isStandalonePwa, toggleAppFullscreen } from './mobileViewport.ts';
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
  private toolbarOpen = true;
  private showWallOpen = false; // `패산` 모달 오버레이
  private showAllHands = false; // 우측 패널: 손패 표시 (다른 사람 손패 전부 표시) — 기본 끔
  private showDealInTiles = false; // 우측 패널: 방총패 표시 — 기본 끔
  private showNicknames = true; // 우측 패널: 닉네임 표시 — 기본 켜짐
  private showRoundPicker = false;
  private showReviewDrawer = true;
  private focusPlayerIdx: number;

  private playing = false;
  private playTimer: ReturnType<typeof setInterval> | null = null;
  private fxEnabled = false; // 우측 패널: 연출 재생 — 기본 끔

  private persistent3dCanvas: HTMLCanvasElement | null = null;
  private renderer3d: McrTable3DRenderer | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private cleanup2dScaler: (() => void) | null = null;
  private fxPortalHost: HTMLDivElement | null = null;
  private shoutTimer: ReturnType<typeof setTimeout> | null = null;
  private shoutSeq = 0;
  private lastRenderedSnap: ReturnType<typeof replayFrameToTableSnapshot> | null = null;

  private reviewModelId = DEFAULT_COACH_MODEL_ID;
  private availableModels: Array<{ id: string; name: string; shortName: string; color: string; ready: boolean }> = [];
  private reviewResult: MatchAiReviewResult | null = null;
  private reviewing = false;
  private downloadingReviewModel = false;
  private reviewProgressText = '';
  private sideTab: 'review' | 'compare' | 'display' = 'review';
  private uiDetailMode: 'simple' | 'detail' = 'detail';
  private compareCache = new Map<
    string,
    Array<{ id: string; name: string; shortName: string; color: string; output: AiDecisionOutput }>
  >();
  private comparingModels = false;
  private compareStatusText = '';
  private activeCompareModelId: string | null = null;
  private backLabel = '← 돌아가기';
  private keyHandler: (e: KeyboardEvent) => void;

  constructor(
    container: HTMLElement,
    match: SavedMatchRecord,
    aiProvider: McrAiDecisionProvider,
    onBack: () => void,
    initialReview?: MatchAiReviewResult | null,
    options?: { backLabel?: string; initialRoundIdx?: number },
  ) {
    this.container = container;
    this.match = match;
    this.aiProvider = aiProvider;
    this.onBack = onBack;
    this.reviewResult = initialReview ?? match.aiReview ?? null;
    this.backLabel = options?.backLabel ?? '← 돌아가기';
    try {
      this.fxEnabled = localStorage.getItem('mahjong_party_paipu_fx_v2') === '1';
      this.showAllHands = localStorage.getItem('mahjong_party_paipu_hands_v1') === '1';
      this.showDealInTiles = localStorage.getItem('mahjong_party_paipu_dealin_v1') === '1';
      this.showNicknames = localStorage.getItem('mahjong_party_paipu_nicks_v1') !== '0';
      this.uiDetailMode =
        localStorage.getItem('mahjong_party_paipu_ui_mode_v1') === 'simple' ? 'simple' : 'detail';
    } catch {
      this.fxEnabled = false;
      this.showAllHands = false;
      this.showDealInTiles = false;
      this.showNicknames = true;
      this.uiDetailMode = 'detail';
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
      } else if (e.key === ' ') {
        e.preventDefault();
        this.toggleAutoPlay();
      } else if (e.key.toLowerCase() === 't') {
        this.toolbarOpen = !this.toolbarOpen;
        this.render();
      } else if (e.key === 'Escape' && this.showWallOpen) {
        this.showWallOpen = false;
        this.render();
      }
    };
    window.addEventListener('keydown', this.keyHandler);

    void this.initModelsAndRender();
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
        color: s.entry.accentColor || '#60a5fa',
        ready: s.ready,
      }));
    for (const cm of vaultFiles) {
      if (cm.customModelId) {
        neuralModels.push({
          id: cm.customModelId,
          name: `[커스텀] ${cm.customName || cm.fileName}`,
          shortName: cm.customName || cm.fileName,
          color: '#a78bfa',
          ready: true,
        });
      }
    }
    this.availableModels = neuralModels;
    const preferred =
      this.availableModels.find((m) => m.id === DEFAULT_COACH_MODEL_ID) ??
      this.availableModels.find((m) => m.id === 'kdens-s0') ??
      this.availableModels.find((m) => m.id === 'kdens3-master') ??
      this.availableModels.find((m) => m.id === 'arthals-resnet20') ??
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
      if (actSeat.river.length > 0 && act.tile !== undefined) {
        this.renderer3d?.triggerDiscardFlight(rel, actSeat.river.length - 1, act.tile);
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
    } else if (kind === 'chi') {
      playAudio.playActionVoice(actSeat.voiceId, 'chi');
      this.renderer3d?.triggerSlamRing(rel, 'chi');
      this.triggerReplayShout('치', 'chi', pos);
    } else if (kind === 'pon') {
      playAudio.playActionVoice(actSeat.voiceId, 'pon');
      this.renderer3d?.triggerSlamRing(rel, 'pon');
      this.triggerReplayShout('퐁', 'pon', pos);
    } else if (kind === 'daiminkan' || kind === 'shominkan' || kind === 'ankan') {
      playAudio.playActionVoice(actSeat.voiceId, 'kan');
      this.renderer3d?.triggerSlamRing(rel, 'kan');
      this.triggerReplayShout(kind === 'ankan' ? '안깡' : '깡', 'kan', pos);
    } else if (kind === 'tsumo' || kind === 'ron') {
      playAudio.playActionVoice(actSeat.voiceId, 'hu');
      const totalPts = snap.settlement?.totalPointsWithFlowers ?? 8;
      playAudio.playHoraImpact(kind, totalPts >= 16);
      const settle = snap.settlement;
      const loserSeatAbs = settle?.loserSeat;
      const loserRel =
        loserSeatAbs !== undefined ? ((loserSeatAbs - snap.viewerSeat) % 4 + 4) % 4 : undefined;
      const loserRiverIdx =
        loserSeatAbs !== undefined ? Math.max(0, snap.seats[loserSeatAbs].river.length - 1) : undefined;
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
      this.triggerReplayShout(kind === 'tsumo' ? '쯔모' : '론', 'win', pos, kind);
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
    const targetTurn = Math.max(0, cur.turnNumber + turnDelta);
    const frames = this.curFrames;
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
    this.render();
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

  private jumpBlunder(dir: 1 | -1): void {
    if (!this.reviewResult) return;
    const blunders = this.reviewResult.decisions.filter(
      (d) => d.severity === 'bad' || d.severity === 'critical',
    );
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

  private async startAiReview(): Promise<void> {
    if (this.reviewing) return;
    if (
      this.availableModels.length === 0 ||
      !this.reviewModelId ||
      !isCoachAndReviewAllowedModelId(this.reviewModelId)
    ) {
      this.reviewProgressText =
        '초급·중급 기초 봇으로는 복기할 수 없어요. 먼저 딥러닝 AI 모델을 다운로드해 주세요.';
      this.render();
      return;
    }
    this.reviewing = true;
    this.reviewProgressText = '모델 준비 중...';
    this.render();

    const modelName =
      this.availableModels.find((m) => m.id === this.reviewModelId)?.name ?? this.reviewModelId;
    try {
      const result = await runMatchAiReview(
        this.match,
        this.aiProvider,
        this.reviewModelId,
        modelName,
        this.focusPlayerIdx,
        (done, total) => {
          this.reviewProgressText = `${done} / ${total}수 분석 중`;
          const prog = this.container.querySelector<HTMLElement>('#rv-progress-txt');
          if (prog) prog.textContent = this.reviewProgressText;
        },
      );
      this.reviewResult = result;
      this.match.aiReview = result;
      await saveMatchRecord(this.match);
    } catch (err) {
      this.reviewProgressText = `오류: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      this.reviewing = false;
      this.render();
    }
  }

  private getCurrentReviewedDecision(): ReviewedDecision | null {
    if (!this.reviewResult) return null;
    return (
      this.reviewResult.decisions.find(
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
  private renderWallDrawerHtml(frame: ReplayStepFrame, viewerSeat: number): string {
    if (!this.showWallOpen) return '';
    const round = this.match.rounds[this.roundIdx];
    const frames = this.curFrames;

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
      const frontDone = Math.min(totalLive, frame.state.frontDrawsDone);
      const backDone = Math.min(totalLive - frontDone, frame.state.backDrawsDone);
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
            <span>앞 쯔모 <b>${frame.state.frontDrawsDone}</b> · 끝단 보충(화/깡) <b>${frame.state.backDrawsDone}</b> · 잔여 <b>${frame.state.wallRemaining}</b>장</span>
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
    if (!this.showDealInTiles || frame.state.isEnd) return map;

    const vis = new Array<number>(34).fill(0);
    for (let s = 0; s < 4; s++) {
      for (const rv of frame.state.rivers[s]) {
        if (!rv.claimed && rv.tile >= 0 && rv.tile < 34) vis[rv.tile]++;
      }
      for (const m of frame.state.melds[s]) {
        for (const t of m.tiles) {
          if (t >= 0 && t < 34) vis[t]++;
        }
      }
    }

    for (let s = 0; s < 4; s++) {
      if (s === viewerSeat) continue;
      const conc = frame.state.hands[s];
      const melds = frame.state.melds[s];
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
    if (this.availableModels.length === 0) {
      this.compareStatusText = '설치된 딥러닝 AI 모델이 없어요. 먼저 모델을 다운로드해 주세요.';
      this.render();
      return;
    }

    this.comparingModels = true;
    this.compareStatusText = `${this.availableModels.length}개 AI 모델 비교 준비 중…`;
    this.render();

    const results: Array<{
      id: string;
      name: string;
      shortName: string;
      color: string;
      output: AiDecisionOutput;
    }> = [];
    try {
      for (let i = 0; i < this.availableModels.length; i++) {
        const m = this.availableModels[i];
        this.compareStatusText = `${m.shortName} 추론 중 (${i + 1}/${this.availableModels.length})…`;
        const stEl = this.container.querySelector<HTMLElement>('#rv-cmp-status');
        if (stEl) stEl.textContent = this.compareStatusText;
        const out = this.aiProvider.evaluateForAssist
          ? (await this.aiProvider.evaluateForAssist(m.id, ctx, true)) ??
            (await this.aiProvider.chooseAction(m.id, ctx))
          : await this.aiProvider.chooseAction(m.id, ctx);
        results.push({
          id: m.id,
          name: m.name,
          shortName: m.shortName,
          color: m.color,
          output: out,
        });
      }
      this.compareCache.set(this.getCompareCacheKey(viewerSeat), results);
      if (!this.activeCompareModelId || !results.some((r) => r.id === this.activeCompareModelId)) {
        this.activeCompareModelId = results[0]?.id ?? null;
      }
      this.compareStatusText = `✓ ${results.length}개 모델 비교 완료`;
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
    const seed: ScenarioStudioSeed = {
      roundWind: round.roundWind,
      roundNumber: round.roundNumber,
      viewerSeat,
      turnNumber: frame.turnNumber,
      wallRemaining: frame.state.wallRemaining,
      hand: [...(frame.state.hands[viewerSeat] ?? [])],
      drawnTile: frame.state.drawnTiles[viewerSeat],
      melds: frame.state.melds,
      flowers: frame.state.flowers,
      rivers: frame.state.rivers,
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
    const cmpList = this.compareCache.get(this.getCompareCacheKey(viewerSeat)) ?? [];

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
    } else if (curDec && this.reviewResult) {
      const mInfo = MCR_MODEL_MAP.get(this.reviewResult.modelId);
      const top = curDec.candidates[0];
      models.push({
        id: this.reviewResult.modelId,
        name: this.reviewResult.modelName,
        shortName: mInfo?.shortName ?? this.reviewResult.modelName,
        color: getModelAccentColor(this.reviewResult.modelId),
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

    const nkSnap: McrNanikiruSnapshot = {
      roundWind: round.roundWind,
      roundNumber: round.roundNumber,
      turnNumber: frame.turnNumber,
      wallRemaining: frame.state.wallRemaining,
      viewerSeat,
      seatNames: [snap.seats[0].name, snap.seats[1].name, snap.seats[2].name, snap.seats[3].name],
      scores: [snap.seats[0].score, snap.seats[1].score, snap.seats[2].score, snap.seats[3].score],
      flowers: [
        snap.seats[0].flowers.length,
        snap.seats[1].flowers.length,
        snap.seats[2].flowers.length,
        snap.seats[3].flowers.length,
      ],
      rivers: frame.state.rivers,
      melds: frame.state.melds,
      hand: [...(frame.state.hands[viewerSeat] ?? [])],
      hasDrawn: snap.seats[viewerSeat].hasDrawn,
      actualLabel: curDec?.actualLabel,
      models,
    };
    openMcrNanikiruModal(nkSnap);
  }

  private renderMcrAssistCardHtml(frame: ReplayStepFrame, viewerSeat: number): string {
    if (frame.state.isEnd) return '';
    const hand = (frame.state.hands[viewerSeat] ?? []).filter((t) => t >= 0 && t < 34);
    const melds = frame.state.melds[viewerSeat] ?? [];
    if (hand.length === 0) return '';

    const pot = analyzeHandYakuPotential(
      hand,
      melds,
      frame.state.roundWind,
      viewerSeat,
      frame.state.visibleCounts,
    );
    const expected13 = 13 - melds.length * 3;
    const expected14 = 14 - melds.length * 3;

    let tenpaiBlock = '';
    if (hand.length === expected14) {
      const sh = buildScoreHand(hand, melds);
      const opts = evaluateDiscardTenpaiOptions(
        hand,
        sh.callBlocks,
        frame.state.visibleCounts,
        TileId.E + viewerSeat,
        TileId.E + frame.state.roundWind,
      );
      if (opts.size > 0) {
        const sorted = Array.from(opts.values()).sort(
          (a, b) =>
            Number(b.hasEligible8FanWait) - Number(a.hasEligible8FanWait) ||
            b.totalRemaining - a.totalRemaining ||
            b.maxFan - a.maxFan,
        );
        tenpaiBlock = `
          <div class="rv-assist-tenpai">
            <div class="rv-assist-sub">텐파이 타패 후보 (${sorted.length}종)</div>
            ${sorted
              .slice(0, 4)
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
        frame.state.visibleCounts,
        TileId.E + viewerSeat,
        TileId.E + frame.state.roundWind,
      );
      if (waits.length > 0) {
        const totRem = waits.reduce((s, w) => s + w.remaining, 0);
        tenpaiBlock = `
          <div class="rv-assist-tenpai">
            <div class="rv-assist-sub">현재 텐파이 대기패 · 총 ${totRem}매</div>
            <div class="rv-assist-wchips">
              ${waits
                .slice(0, 6)
                .map((w) => {
                  const ok = w.canTsumoHu || w.canRonHu;
                  const pts = Math.max(w.tsumoScore.totalScore, w.ronScore.totalScore);
                  return `<span class="rv-aw-chip ${ok ? 'is-ok' : 'is-warn'}">${renderTileSvg(w.tile, 'sm')}<b>${w.remaining}매</b><small>${pts}점</small></span>`;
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
      <div class="rv-side-card rv-assist-card">
        <div class="rv-side-head">
          <b>MCR 어시스트 · 8점 로드맵</b>
          <span class="rv-shanten-pill ${pot.bestShanten <= 0 ? 'is-tenpai' : ''}">${shLabel}</span>
        </div>
        <div class="rv-assist-meta">
          ${pot.ukeireCount > 0 ? `<span>유효패 <b>${pot.ukeireCount}장</b></span>` : ''}
          ${pot.currentMinGuaranteedPts > 0 ? `<span class="is-ok">확보 <b>${pot.currentMinGuaranteedPts}점+</b></span>` : ''}
          ${pot.specialAlert ? `<span class="is-special">${esc(pot.specialAlert)}</span>` : ''}
        </div>
        ${
          pot.routes.length > 0
            ? `<div class="rv-assist-routes">${pot.routes
                .slice(0, 3)
                .map(
                  (r) => `<div class="rv-ar-pill tone-${r.tone}"><b>${esc(r.nameKo)}</b><span>${esc(r.summary)}</span></div>`,
                )
                .join('')}</div>`
            : ''
        }
        ${tenpaiBlock}
      </div>
    `;
  }

  private renderSidePanelHtml(frame: ReplayStepFrame, viewerSeat: number): string {
    if (!this.showReviewDrawer) return '';
    const dec = this.getCurrentReviewedDecision();
    const rev = this.reviewResult;
    const isSimple = this.uiDetailMode === 'simple';
    const cmpKey = this.getCompareCacheKey(viewerSeat);
    const cmpList = this.compareCache.get(cmpKey) ?? [];

    const modelOpts = this.availableModels
      .map(
        (m) =>
          `<option value="${esc(m.id)}" ${m.id === this.reviewModelId ? 'selected' : ''}>${esc(m.name)}</option>`,
      )
      .join('');

    const summaryHtml = rev
      ? `<div class="rv-ai-summary">
          <span class="rv-grade grade-${rev.grade.replace('+', 'p')}">${rev.grade}</span>
          <span>일치율 <b>${rev.top1Rate.toFixed(1)}%</b></span>
          <span>Top-3 <b>${rev.top3Rate.toFixed(1)}%</b></span>
          ${
            rev.avgEvLoss !== undefined
              ? `<span>EV 손실 <b>-${rev.avgEvLoss.toFixed(2)}점</b></span>`
              : rev.avgProbGap !== undefined
                ? `<span>평균 격차 <b>${rev.avgProbGap.toFixed(1)}%</b></span>`
                : ''
          }
          <span>악수 <b>${rev.blunderCount}</b></span>
        </div>
        <div class="rv-blunder-nav">
          <button class="mp-btn mp-btn-sm" id="rv-prev-blunder">◀ 이전 악수</button>
          <button class="mp-btn mp-btn-sm" id="rv-next-blunder">다음 악수 ▶</button>
        </div>`
      : '';

    const roundDecs = rev ? rev.decisions.filter((d) => d.roundIndex === this.roundIdx) : [];
    let chartHtml = '';
    if (!isSimple && roundDecs.length >= 2) {
      const W = 320;
      const H = 52;
      const vals = roundDecs.map((d) => d.stateEval?.valueEv ?? d.bestEv ?? (d.actualProb * 20 - 10));
      const minV = Math.min(-8, ...vals);
      const maxV = Math.max(8, ...vals);
      const span = Math.max(1, maxV - minV);
      const pts = roundDecs.map((d, idx) => {
        const x = 10 + (idx / Math.max(1, roundDecs.length - 1)) * (W - 20);
        const y = H - 7 - ((vals[idx] - minV) / span) * (H - 14);
        return { x, y, d };
      });
      const poly = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
      const zeroY = H - 7 - ((0 - minV) / span) * (H - 14);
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
          const r = isCur ? 4.8 : p.d.severity === 'bad' || p.d.severity === 'critical' ? 3.5 : 2.1;
          return `<circle class="rv-chart-dot" data-jump-step="${p.d.stepIdx}" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${r}" fill="${col}" stroke="${isCur ? '#ffffff' : 'none'}" stroke-width="1.5"><title>${p.d.turnNumber}순 · ${esc(p.d.actualLabel)} (${SEVERITY_LABEL[p.d.severity]})</title></circle>`;
        })
        .join('');
      chartHtml = `
        <div class="rv-ev-chart" title="클릭해 해당 순으로 이동">
          <span class="rv-ev-lbl">국면 EV · 일치 추이</span>
          <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
            <line x1="8" y1="${zeroY.toFixed(1)}" x2="${W - 8}" y2="${zeroY.toFixed(1)}" stroke="rgba(148,163,184,0.28)" stroke-dasharray="3 3" />
            <polyline fill="none" stroke="#818cf8" stroke-width="1.8" points="${poly}" />
            ${dots}
          </svg>
        </div>
      `;
    }

    const fanLabels = ['<8', '8~15', '16~23', '24~31', '32+'];
    const stepCardHtml = dec
      ? `<div class="rv-step-eval sev-${dec.severity}">
          <div class="rv-eval-top">
            <span class="rv-sev-pill sev-${dec.severity}">${SEVERITY_LABEL[dec.severity]}</span>
            <span>실제 <b>${esc(dec.actualLabel)}</b> ${Math.round(dec.actualProb * 100)}%</span>
            <span>추천 <b>${esc(dec.aiTopLabel)}</b> ${Math.round(dec.aiTopProb * 100)}%</span>
            ${!isSimple && dec.evLoss !== undefined && dec.evLoss >= 0.3 ? `<span class="rv-metric-pill is-neg">EV -${dec.evLoss.toFixed(1)}점</span>` : ''}
            ${!isSimple && this.showDealInTiles && dec.actualDealIn !== undefined ? `<span class="rv-metric-pill ${dec.actualDealIn >= 0.07 ? 'is-neg' : ''}">방총 ${(dec.actualDealIn * 100).toFixed(1)}%</span>` : ''}
            ${!isSimple && dec.bestEightFan !== undefined ? `<span class="rv-metric-pill is-ok">8점 ${Math.round(dec.bestEightFan * 100)}%</span>` : ''}
          </div>
          ${!isSimple && dec.explanationKo ? `<div class="rv-auto-explain">${esc(dec.explanationKo)}</div>` : ''}
          <div class="rv-cand-bars">
            ${dec.candidates
              .slice(0, isSimple ? 3 : 4)
              .map((c, i) => {
                const subMetrics: string[] = [];
                if (!isSimple && c.ev !== undefined && dec.bestEv !== undefined) {
                  subMetrics.push(`EV ${c.ev >= 0 ? `+${c.ev.toFixed(1)}` : c.ev.toFixed(1)}`);
                }
                if (!isSimple && this.showDealInTiles && c.dealInProb !== undefined) {
                  subMetrics.push(`방총 ${(c.dealInProb * 100).toFixed(1)}%`);
                }
                if (!isSimple && c.eightFanProb !== undefined) {
                  subMetrics.push(`8점 ${Math.round(c.eightFanProb * 100)}%`);
                }
                const fanMini =
                  !isSimple && c.fanBuckets
                    ? `<div class="rv-fan-mini" title="예상 타점 구간 (8~15 / 16~23 / 24~31 / 32+)">${c.fanBuckets
                        .slice(1)
                        .map((p, bi) => `<span class="rfm-bar" style="height:${Math.max(2, Math.round(p * 18))}px" title="${fanLabels[bi + 1]}점 ${Math.round(p * 100)}%"></span>`)
                        .join('')}</div>`
                    : '';
                return `
                  <div class="rv-cand-chip ${i === 0 ? 'is-best' : ''}">
                    <div class="rc-main"><span>${esc(c.label)}</span><b>${Math.round(c.prob * 100)}%</b>${fanMini}</div>
                    ${subMetrics.length > 0 ? `<div class="rc-sub">${subMetrics.join(' · ')}</div>` : ''}
                  </div>`;
              })
              .join('')}
          </div>
        </div>`
      : rev
        ? `<div class="rv-step-empty">현재 스텝은 분석 대상 타패·후로 국면이 아니에요. 좌우 화살표나 악수 이동 버튼으로 이동해 보세요.</div>`
        : '';

    const hasNeuralModel = this.availableModels.length > 0;
    const controlsHtml = hasNeuralModel
      ? `
          <div class="rv-ai-run-row">
            <select id="rv-model-sel" class="mp-select rv-sel">${modelOpts}</select>
            <button class="mp-btn mp-btn-sm mp-btn-primary" id="rv-run-ai" ${this.reviewing ? 'disabled' : ''}>
              ${this.reviewing ? '복기 중…' : rev ? '다시 복기' : 'AI 복기 실행'}
            </button>
          </div>
          <div id="rv-progress-txt" class="rv-prog-txt">${esc(this.reviewProgressText)}</div>
          ${summaryHtml}
        `
      : `
          <span class="rv-need-neural-msg">AI 복기는 딥러닝 모델 전용이에요.</span>
          <button class="mp-btn mp-btn-sm mp-btn-primary" id="rv-dl-mars-btn" ${this.downloadingReviewModel ? 'disabled' : ''}>
            ${this.downloadingReviewModel ? 'Mars-PPO 다운로드 중…' : '⬇ Mars-PPO (10.6 MB) 바로 받기'}
          </button>
          <span id="rv-progress-txt" class="rv-prog-txt">${esc(this.reviewProgressText)}</span>
        `;

    // Tab 2: Multi-Model Comparison content
    const canCompareNow = this.buildDecisionCtxForCurrentView(frame, viewerSeat) !== null;
    let compareBodyHtml = '';
    if (cmpList.length > 0) {
      const topLabels = cmpList.map((item) => item.output.candidates[0]?.label ?? '-');
      const votes = new Map<string, number>();
      for (const l of topLabels) votes.set(l, (votes.get(l) ?? 0) + 1);
      const [bestCons, bestVote] =
        Array.from(votes.entries()).sort((a, b) => b[1] - a[1])[0] ?? ['-', 0];
      const consText =
        cmpList.length >= 2 && bestVote === cmpList.length
          ? `전원 일치 · ${bestCons} (${bestVote}/${cmpList.length})`
          : `다수 추천 · ${bestCons} (${bestVote}/${cmpList.length})`;

      compareBodyHtml = `
        <div class="rv-cmp-consensus">${esc(consText)}</div>
        <div class="rv-cmp-list">
          ${cmpList
            .map((item) => {
              const isSelected = item.id === this.activeCompareModelId;
              return `
                <div class="rv-cmp-card ${isSelected ? 'is-selected' : ''}" data-rv-cmp-pick="${esc(item.id)}" title="클릭하면 손패 위 확률 막대를 이 모델 기준으로 보여줘요">
                  <div class="rv-cmp-head">
                    <span class="rv-cmp-dot" style="background:${esc(item.color)}"></span>
                    <b>${esc(item.shortName)}</b>
                    <small>${Math.round(item.output.latencyMs)}ms</small>
                  </div>
                  <div class="rv-cmp-cands">
                    ${item.output.candidates
                      .slice(0, 3)
                      .map((c, idx) => {
                        const extra: string[] = [];
                        if (c.eightFanProb !== undefined) extra.push(`8점 ${Math.round(c.eightFanProb * 100)}%`);
                        if (this.showDealInTiles && c.dealInProb !== undefined) {
                          extra.push(`방총 ${(c.dealInProb * 100).toFixed(1)}%`);
                        }
                        return `<span class="rv-cmp-pill ${idx === 0 ? 'is-top' : ''}"><b>${esc(c.label)}</b> <em>${Math.round(c.prob * 100)}%</em>${extra.length ? `<small>${extra.join(' · ')}</small>` : ''}</span>`;
                      })
                      .join('')}
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
        <button type="button" class="mp-btn mp-btn-sm" id="rv-cmp-nanikiru-btn" style="width:100%">비교 결과 나니키루 PNG 만들기</button>
      `;
    } else {
      compareBodyHtml = `<div class="rv-step-empty">${
        canCompareNow
          ? '위 버튼을 누르면 설치된 모든 딥러닝 모델이 현재 국면을 동시에 평가해 추천을 나란히 비교해 줘요.'
          : '현재 시점 플레이어의 14장 타패 또는 후로 선택 국면으로 이동해 비교를 실행해 주세요.'
      }</div>`;
    }

    const reviewTabHtml = `
      <div class="rv-side-card rv-side-ai-card">
        <div class="rv-side-head">
          <b>AI 복기 분석</b>
          <div class="rv-ui-seg" role="group" aria-label="복기 UI 밀도">
            <button type="button" class="rv-ui-seg-btn ${isSimple ? 'is-active' : ''}" data-rv-uimode="simple">단순</button>
            <button type="button" class="rv-ui-seg-btn ${!isSimple ? 'is-active' : ''}" data-rv-uimode="detail">상세</button>
          </div>
        </div>
        ${controlsHtml}
        ${chartHtml}
        ${stepCardHtml}
      </div>
      ${!isSimple ? this.renderMcrAssistCardHtml(frame, viewerSeat) : ''}
    `;

    const compareTabHtml = `
      <div class="rv-side-card">
        <div class="rv-side-head">
          <b>다중 모델 비교</b>
          <span class="rv-side-hint">딥러닝 ${this.availableModels.length}종</span>
        </div>
        <button type="button" class="mp-btn mp-btn-sm mp-btn-primary" id="rv-run-compare-btn" ${this.comparingModels || !canCompareNow || !hasNeuralModel ? 'disabled' : ''} style="width:100%">
          ${this.comparingModels ? '모델별 추론 중…' : `설치된 모든 AI로 현재 수 비교 (${this.availableModels.length})`}
        </button>
        <div id="rv-cmp-status" class="rv-prog-txt">${esc(this.compareStatusText)}</div>
        ${compareBodyHtml}
      </div>
    `;

    const displayTabHtml = `
      <div class="rv-side-card">
        <div class="rv-side-head">
          <b>표시 옵션</b>
          <span class="rv-side-hint">닉네임 뱃지 클릭 시 시점 전환</span>
        </div>
        <div class="rv-opt-list">
          <label class="rv-opt-row">
            <div class="rv-opt-copy">
              <b>손패 표시</b>
              <span>다른 사람 손패 전부 표시</span>
            </div>
            <input type="checkbox" class="rv-switch" id="rv-opt-hands" ${this.showAllHands ? 'checked' : ''} />
          </label>
          <label class="rv-opt-row">
            <div class="rv-opt-copy">
              <b>방총패 표시</b>
              <span>상대 8점+ 텐파이 방총패 및 방총률 표시</span>
            </div>
            <input type="checkbox" class="rv-switch" id="rv-opt-dealin" ${this.showDealInTiles ? 'checked' : ''} />
          </label>
          <label class="rv-opt-row">
            <div class="rv-opt-copy">
              <b>연출 재생</b>
              <span>타패 · 보화 · 후로 · 화료 연출 재생</span>
            </div>
            <input type="checkbox" class="rv-switch" id="rv-opt-fx" ${this.fxEnabled ? 'checked' : ''} />
          </label>
          <label class="rv-opt-row">
            <div class="rv-opt-copy">
              <b>닉네임 표시</b>
              <span>탁자 이름표에 플레이어 닉네임 표시</span>
            </div>
            <input type="checkbox" class="rv-switch" id="rv-opt-nicks" ${this.showNicknames ? 'checked' : ''} />
          </label>
        </div>
      </div>

      <div class="rv-side-card">
        <div class="rv-side-head">
          <b>국면 도구 (What-If · 공유)</b>
        </div>
        <div class="rv-tool-actions">
          <button type="button" class="mp-btn mp-btn-sm mp-btn-primary" id="rv-open-studio-btn">국면 편집 · 자유 편집 · 이어치기</button>
          <button type="button" class="mp-btn mp-btn-sm" id="rv-open-nanikiru-btn">이미지로 나니키루 PNG 만들기</button>
        </div>
      </div>
    `;

    return `
      <aside class="rv-side-panel" aria-label="패보 보기 설정 및 AI 복기">
        <div class="rv-side-tabs" role="tablist">
          <button type="button" class="rv-side-tab ${this.sideTab === 'review' ? 'is-active' : ''}" data-rv-tab="review">AI 복기</button>
          <button type="button" class="rv-side-tab ${this.sideTab === 'compare' ? 'is-active' : ''}" data-rv-tab="compare">모델 비교${cmpList.length ? ` (${cmpList.length})` : ''}</button>
          <button type="button" class="rv-side-tab ${this.sideTab === 'display' ? 'is-active' : ''}" data-rv-tab="display">표시 · 도구</button>
        </div>
        <div class="rv-side-scroll">
          ${this.sideTab === 'review' ? reviewTabHtml : this.sideTab === 'compare' ? compareTabHtml : displayTabHtml}
        </div>
      </aside>
    `;
  }

  private persistCursor(): void {
    savePaipuCursor(this.match.id, {
      roundIdx: this.roundIdx,
      stepIdx: this.stepIdx,
      focusPlayerIdx: this.focusPlayerIdx,
    });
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
    const snap = replayFrameToTableSnapshot(
      frame,
      round,
      this.match.players,
      this.match.matchLength,
      this.match.rounds.length,
      this.scoresBeforeRound[this.roundIdx],
      viewerSeat,
      this.showAllHands,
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

    const oppHudHtml = is3d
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

    const roundPickerHtml = this.showRoundPicker
      ? `<div class="rv-round-picker">
          ${this.match.rounds
            .map((r, i) => {
              const lbl = `${['동', '남', '서', '북'][r.roundWind]} ${r.roundNumber}국`;
              const sub =
                r.settlement.kind === 'hu'
                  ? `${r.settlement.totalPointsWithFlowers}점`
                  : '황패';
              return `<button class="rv-rp-btn ${i === this.roundIdx ? 'is-active' : ''}" data-ridx="${i}">
                <b>${lbl}</b><span>${sub}</span>
              </button>`;
            })
            .join('')}
        </div>`
      : '';

    const endBannerHtml = frame.state.isEnd
      ? `<div class="rv-end-chip">
          ${
            round.settlement.kind === 'hu' && round.settlement.scoreResult
              ? `화료 · ${esc(this.match.players[round.settlement.winnerPlayerIdx ?? 0]?.name)} · <b>${round.settlement.totalPointsWithFlowers}점</b> · ${round.settlement.scoreResult.yakus
                  .slice(0, 3)
                  .map((y) => YAKU_INFO_MAP.get(y.yaku)?.nameKo ?? '')
                  .join(' · ')}`
              : '황패'
          }
        </div>`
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
          <div class="rv-ms-toolbar">
            <button class="rv-ms-gold-btn ${this.showWallOpen ? 'is-active' : ''}" id="rv-wall-btn" title="패산 및 전 좌석 손패 공개 전환">패산</button>
            <span class="rv-ms-sep"></span>
            <button class="rv-ms-icon" id="rv-prev-round" title="이전 국" aria-label="이전 국">${svgPrevRound}</button>
            <button class="rv-ms-gold-btn rv-ms-round-btn" id="rv-round-btn">${roundLabelKo}</button>
            <button class="rv-ms-icon" id="rv-next-round" title="다음 국" aria-label="다음 국">${svgNextRound}</button>
            <span class="rv-ms-sep"></span>
            <button class="rv-ms-icon" id="rv-prev-turn" title="이전 순" aria-label="이전 순">${svgPrevTurn}</button>
            <span class="rv-ms-gold-pill">${frame.turnNumber}순</span>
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
            <button class="mp-btn mp-btn-sm" id="rv-back-btn">${esc(this.backLabel)}</button>
            <div class="hud-round-pill">
              <b>패보 복기</b>
              <span>${roundLabelKo} · ${this.stepIdx + 1}/${this.curFrames.length}수</span>
            </div>
            ${endBannerHtml}
          </div>
          <div class="hud-right-grp">
            <select id="rv-seat-sel" class="mp-select rv-seat-sel" title="시점 전환">
              ${this.match.players
                .map((p) => {
                  const sIdx = Math.max(0, round.seatToPlayer.indexOf(p.playerIdx));
                  const label = this.showNicknames ? p.name : `${WIND_NAMES_KO[sIdx]}가`;
                  return `<option value="${p.playerIdx}" ${p.playerIdx === this.focusPlayerIdx ? 'selected' : ''}>시점: ${esc(label)}</option>`;
                })
                .join('')}
            </select>
            <button class="mp-btn mp-btn-sm rv-head-pill-btn is-wall-btn ${this.showWallOpen ? 'is-active' : ''}" id="rv-wall-head-btn" title="남은 패산 · 향후 쯔모 · 끝단 보충 보기">패산</button>
            <button class="mp-btn mp-btn-sm" id="rv-studio-head-btn" title="현재 국면 자유 편집 · 이어치기 (What-If)">국면 편집</button>
            <button class="mp-btn mp-btn-sm" id="rv-nanikiru-head-btn" title="현재 국면 나니키루 PNG 이미지 생성">나니키루</button>
            <button class="mp-btn mp-btn-sm ${is3d ? 'mp-btn-primary' : ''}" id="rv-mode-btn">${is3d ? '3D 탁자' : '2D 탁자'}</button>
            <button class="mp-btn mp-btn-sm ${this.showReviewDrawer ? 'is-on' : ''}" id="rv-ai-drawer-btn">우측 패널</button>
            ${!isStandalonePwa() ? `<button class="mp-btn mp-btn-sm ${isFullscreenActive() ? 'is-on' : ''}" id="rv-fullscreen-btn" title="전체화면 전환 (모바일 주소창 숨김)">${isFullscreenActive() ? '창모드' : '전체화면'}</button>` : ''}
            <button class="mp-btn mp-btn-sm" id="rv-feedback-btn" title="복기 중 버그 제보 · 건의 (Discord 전달)">피드백</button>
          </div>
        </div>

        <div class="rv-viewer-body ${this.showReviewDrawer ? 'has-side' : ''}">
          <div class="rv-viewer-main">
            <div class="mcr-stage pr-play-stage ${is3d ? 'is-3d is-tilt-3d' : 'is-2d'}" id="rv-stage" ${stageLook.dataAttrs} style="${stageLook.stageStyle}">
              ${
                is3d
                  ? `<div class="mcr-3d-mount" id="rv-3d-mount"></div>${oppHudHtml}`
                  : renderMcrBoard2DHtml(snap, {
                      showTsumogiri: true,
                      revealAllHands: this.showAllHands,
                      showNicknames: this.showNicknames,
                      clickableSeatPlates: true,
                      outerStyleAttr: stageLook.outerStyleAttr,
                    })
              }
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
                    const cmpListForBars = this.compareCache.get(this.getCompareCacheKey(viewerSeat)) ?? [];
                    const activeCmpForBars =
                      this.sideTab === 'compare' && cmpListForBars.length > 0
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

          ${this.renderSidePanelHtml(frame, viewerSeat)}
        </div>
      </div>
    `;

    const activeImg = getActiveCustomMatItem(this.appearancePrefs);
    const placePlates = () => {
      if (!this.renderer3d) return;
      const a = this.renderer3d.getSeatPlateAnchors();
      const topEl = this.container.querySelector<HTMLElement>('.mcr-3d-plate.hud-top');
      const leftEl = this.container.querySelector<HTMLElement>('.mcr-3d-plate.hud-left');
      const rightEl = this.container.querySelector<HTMLElement>('.mcr-3d-plate.hud-right');
      if (topEl) { topEl.style.left = `${a.top.x}px`; topEl.style.top = `${a.top.y}px`; topEl.style.transform = 'translate(-50%, -50%)'; }
      if (leftEl) { leftEl.style.left = `${a.left.x}px`; leftEl.style.top = `${a.left.y}px`; leftEl.style.transform = 'translate(-100%, -50%)'; }
      if (rightEl) { rightEl.style.left = `${a.right.x}px`; rightEl.style.top = `${a.right.y}px`; rightEl.style.transform = 'translate(0, -50%)'; }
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

  private bindEvents(): void {
    this.container.querySelector('#rv-back-btn')?.addEventListener('click', () => {
      this.stopAutoPlay();
      this.onBack();
    });
    // Right-panel 4 display toggles
    this.container.querySelector<HTMLInputElement>('#rv-opt-hands')?.addEventListener('change', (e) => {
      this.showAllHands = (e.target as HTMLInputElement).checked;
      try {
        localStorage.setItem('mahjong_party_paipu_hands_v1', this.showAllHands ? '1' : '0');
      } catch {
        // ignore
      }
      this.render();
    });
    this.container.querySelector<HTMLInputElement>('#rv-opt-dealin')?.addEventListener('change', (e) => {
      this.showDealInTiles = (e.target as HTMLInputElement).checked;
      try {
        localStorage.setItem('mahjong_party_paipu_dealin_v1', this.showDealInTiles ? '1' : '0');
      } catch {
        // ignore
      }
      this.render();
    });
    this.container.querySelector<HTMLInputElement>('#rv-opt-fx')?.addEventListener('change', (e) => {
      this.fxEnabled = (e.target as HTMLInputElement).checked;
      try {
        localStorage.setItem('mahjong_party_paipu_fx_v2', this.fxEnabled ? '1' : '0');
      } catch {
        // ignore
      }
      this.render();
    });
    this.container.querySelector<HTMLInputElement>('#rv-opt-nicks')?.addEventListener('change', (e) => {
      this.showNicknames = (e.target as HTMLInputElement).checked;
      try {
        localStorage.setItem('mahjong_party_paipu_nicks_v1', this.showNicknames ? '1' : '0');
      } catch {
        // ignore
      }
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
      saveTableAppearance(this.appearancePrefs);
      this.render();
    });
    this.container.querySelector('#rv-ai-drawer-btn')?.addEventListener('click', () => {
      this.showReviewDrawer = !this.showReviewDrawer;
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

    // Screenshot diamond ON/OFF toolbar toggle
    this.container.querySelector('#rv-toggle-toolbar')?.addEventListener('click', () => {
      this.toolbarOpen = !this.toolbarOpen;
      this.showRoundPicker = false;
      this.render();
    });

    // Screenshot replay toolbar & header wall buttons + backdrop click close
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
    this.container.querySelector('#rv-prev-round')?.addEventListener('click', () => {
      this.stopAutoPlay();
      this.selectRound(this.roundIdx - 1);
    });
    this.container.querySelector('#rv-next-round')?.addEventListener('click', () => {
      this.stopAutoPlay();
      this.selectRound(this.roundIdx + 1);
    });
    this.container.querySelector('#rv-round-btn')?.addEventListener('click', () => {
      this.showRoundPicker = !this.showRoundPicker;
      this.render();
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-ridx]').forEach((b) => {
      b.addEventListener('click', () => this.selectRound(Number(b.dataset.ridx)));
    });
    this.container.querySelector('#rv-prev-turn')?.addEventListener('click', () => {
      this.stopAutoPlay();
      this.jumpTurn(-1);
    });
    this.container.querySelector('#rv-next-turn')?.addEventListener('click', () => {
      this.stopAutoPlay();
      this.jumpTurn(1);
    });
    this.container.querySelector('#rv-prev-step')?.addEventListener('click', () => {
      this.stopAutoPlay();
      this.stepDelta(-1);
    });
    this.container.querySelector('#rv-next-step')?.addEventListener('click', () => {
      this.stopAutoPlay();
      this.stepDelta(1);
    });
    this.container.querySelector('#rv-play-btn')?.addEventListener('click', () => {
      this.toggleAutoPlay();
    });

    // AI review, multi-model compare, simple/detail UI, Studio & Nanikiru controls
    this.container.querySelectorAll<HTMLButtonElement>('[data-rv-tab]').forEach((b) => {
      b.addEventListener('click', () => {
        this.sideTab = b.dataset.rvTab as 'review' | 'compare' | 'display';
        this.render();
      });
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-rv-uimode]').forEach((b) => {
      b.addEventListener('click', () => {
        this.uiDetailMode = b.dataset.rvUimode === 'simple' ? 'simple' : 'detail';
        try {
          localStorage.setItem('mahjong_party_paipu_ui_mode_v1', this.uiDetailMode);
        } catch {
          // ignore
        }
        this.render();
      });
    });
    this.container.querySelector('#rv-run-compare-btn')?.addEventListener('click', () => {
      void this.runMultiModelCompare();
    });
    this.container.querySelectorAll<HTMLElement>('[data-rv-cmp-pick]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = el.dataset.rvCmpPick;
        if (id) {
          this.activeCompareModelId = id;
          this.render();
        }
      });
    });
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
    this.container.querySelector('#rv-cmp-nanikiru-btn')?.addEventListener('click', () => {
      this.openCurrentFrameNanikiru();
    });

    this.container.querySelector<HTMLSelectElement>('#rv-model-sel')?.addEventListener('change', (e) => {
      const next = (e.target as HTMLSelectElement).value;
      if (isCoachAndReviewAllowedModelId(next)) {
        this.reviewModelId = next;
      }
    });
    this.container.querySelector('#rv-run-ai')?.addEventListener('click', () => {
      void this.startAiReview();
    });
    this.container.querySelector('#rv-dl-mars-btn')?.addEventListener('click', () => {
      void this.downloadDefaultReviewModel();
    });
    this.container.querySelector('#rv-prev-blunder')?.addEventListener('click', () => this.jumpBlunder(-1));
    this.container.querySelector('#rv-next-blunder')?.addEventListener('click', () => this.jumpBlunder(1));
    this.container.querySelectorAll<SVGCircleElement>('.rv-chart-dot').forEach((dot) => {
      dot.addEventListener('click', () => {
        const targetStep = Number(dot.dataset.jumpStep);
        if (!Number.isNaN(targetStep)) {
          this.stopAutoPlay();
          this.stepIdx = targetStep;
          this.render();
        }
      });
    });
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
    if (this.shoutTimer) clearTimeout(this.shoutTimer);
    this.fxPortalHost?.remove();
    this.fxPortalHost = null;
    window.removeEventListener('keydown', this.keyHandler);
    this.cleanup3d();
  }
}
