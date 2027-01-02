/**
 * Live 2D/3D MCR Mahjong Tabletop View (`tableView.ts`).
 * Ported closely from paipu-review's live play UX, upgraded with MCR-specific intelligence:
 *  - Crisp 3D perspective canvas (4-row river clearance, champagne-obsidian center console, MCR blossom icons)
 *  - Manual hand drag-to-reorder when `자동 정리` is OFF
 *  - Hand-top vertical AI probability bars (`항상 보기`) & `버린 직후` judgement overlay + edge vignette
 *  - Hand-under calibrated 8-fan Ron deal-in risk bars (`DealIn-PC-V2` + `Mars` multi-head)
 *  - Real-time MCR 8-fan target yaku roadmap chips & Furo 8-fan safety badges
 *  - Exact 6-option left slide-out toolbar (정·화·후·보·텐·AI), right-click/double-tap pass & tsumogiri
 *  - Same-tile board highlight on hand hover, in-game 81-Yaku Guide (`Y`), custom mat color & image
 */

import { formatActionLabelKo } from '../ai/features/action235.ts';
import type { McrLegalAction } from '../mcr/mcrGame.ts';
import { WIND_CHARS, WIND_NAMES_KO, tileNameKo } from '../mcr/tiles.ts';
import { YAKU_INFO_MAP, Yaku } from '../mcr/yakuCatalog.ts';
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
import { aiPaceToBaseDelayMs } from '../session/localMcrSession.ts';
import { RemoteWsMcrSession } from '../session/remoteWsMcrSession.ts';
import type { AiCandidateHint, AiPaceMode, McrGameSession, McrTableSnapshot, OnlineMatchMode } from '../session/types.ts';
import {
  DEFAULT_COACH_MODEL_ID,
  isCoachAndReviewAllowedModelId,
  isNeuralCatalogEntry,
} from '../storage/mcrModelCatalog.ts';
import { listVaultModels } from '../storage/mcrModelVault.ts';
import {
  type TableAppearancePrefs,
  bindAppearanceControls,
  getActiveCustomMatItem,
  loadTableAppearance,
  markTableModeExplicit,
  renderAppearanceControlsHtml,
  saveTableAppearance,
} from '../storage/tableAppearance.ts';
import { bindAudioMixerEvents, renderAudioMixerHtml } from './audioMixerUi.ts';
import { onlineClient } from '../online/onlineClient.ts';
import { ONLINE_STAMPS, resolveProfileIconUrl } from '../online/protocol.ts';
import { renderRippleIcon } from '../online/rippleIcons.ts';
import type { OnlinePlayerStatsResponse } from '../online/statsTypes.ts';
import { getTierByCode } from '../online/tierMeta.ts';
import { openFeedbackModal } from './feedbackModal.ts';
import { type LiveAiCoachMode, type LobbyMatchPrefs, saveLobbyPrefs } from './lobbyView.ts';
import {
  enterImmersiveTableModeOnMobile,
  exitFullscreenSafe,
  isFullscreenActive,
  isMobileOrientationControlDevice,
  isOnlineForcedLandscapeActive,
  isStandalonePwa,
  setPreferredScreenOrientation,
  toggleAppFullscreen,
} from './mobileViewport.ts';
import { inspectAllModelStatuses } from './modelsView.ts';
import { normalizeStatsLength, openOnlineStatsModal, renderSeatMiniStatsHtml, type StatsLengthFilter } from './onlineStatsPanel.ts';
import { openYakuGuideModal } from './yakuGuideModal.ts';

interface AfterDiscardFeedback {
  verdict: 'match' | 'inacc' | 'blunder';
  actualAction: McrLegalAction;
  actualLabel: string;
  actualProb: number;
  bestAction: McrLegalAction;
  bestLabel: string;
  bestProb: number;
  evDiff?: number;
  actualDealIn?: number;
  bestDealIn?: number;
  actualEightFan?: number;
  bestEightFan?: number;
  candidates: AiCandidateHint[];
  seq: number;
}

function getYakuScoreTier(points: number): 'common' | 'uncommon' | 'rare' | 'epic' | 'legend' | 'mythic' {
  if (points >= 64) return 'mythic';
  if (points >= 32) return 'legend';
  if (points >= 16) return 'epic';
  if (points >= 8) return 'rare';
  if (points >= 4) return 'uncommon';
  return 'common';
}

function renderAiBadgeHtml(isHuman: boolean): string {
  return isHuman ? '' : `<span class="mcr-ai-badge" title="AI 플레이어">AI</span>`;
}

function renderCompactTileLaneLabel(tid: number): { html: string; suitCls: string } {
  if (tid >= 0 && tid <= 8) {
    return { html: `<b class="hl-num">${tid + 1}</b><em class="hl-suit">만</em>`, suitCls: 'is-man' };
  }
  if (tid >= 9 && tid <= 17) {
    return { html: `<b class="hl-num">${tid - 8}</b><em class="hl-suit">통</em>`, suitCls: 'is-pin' };
  }
  if (tid >= 18 && tid <= 26) {
    return { html: `<b class="hl-num">${tid - 17}</b><em class="hl-suit">삭</em>`, suitCls: 'is-sou' };
  }
  const honors = ['동', '남', '서', '북', '백', '발', '중'];
  const ch = honors[tid - 27] ?? '?';
  const honorCls =
    tid === 31 ? 'is-white' : tid === 32 ? 'is-fa' : tid === 33 ? 'is-zhong' : 'is-wind';
  return { html: `<b class="hl-honor">${ch}</b>`, suitCls: honorCls };
}

function renderActionTileChipHtml(action: McrLegalAction, label: string, size: 'hd' | 'sm' = 'hd'): string {
  if (action.type === 'discard' && action.tile !== undefined && action.tile >= 0) {
    return renderTileSvg(action.tile, size);
  }
  const short =
    action.type === 'skip'
      ? '패스'
      : action.type === 'hu'
        ? '후'
        : action.type === 'chi'
          ? '치'
          : action.type === 'pon'
            ? '퐁'
            : action.type === 'ankan'
              ? '안깡'
              : action.type === 'daiminkan' || action.type === 'shominkan'
                ? '깡'
                : label;
  return `<span class="mcr-act-tile-chip is-${size} is-act-${action.type}"><b>${esc(short)}</b>${action.tile !== undefined && action.tile >= 0 ? renderTileSvg(action.tile, 'sm') : ''}</span>`;
}

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function renderFlowerBadgeHtml(count: number): string {
  if (count <= 0) return '';
  const icon = count >= 4 ? '/brand/flower-icon-red.png' : '/brand/flower-icon-gold.png';
  return `<span class="mcr-fl-pill" title="화패 ${count}장 (+${count}점)"><img class="mcr-flower-ico" src="${icon}" alt="화패" /><span>×${count}</span></span>`;
}

function sameLegalAction(a: McrLegalAction, b: McrLegalAction): boolean {
  if (a.type !== b.type) return false;
  if (a.type === 'skip' || a.type === 'hu') return true;
  if (a.type === 'chi') {
    if (a.chiMidTile !== undefined && b.chiMidTile !== undefined) return a.chiMidTile === b.chiMidTile;
    return a.consume?.[0] === b.consume?.[0] && a.consume?.[1] === b.consume?.[1];
  }
  return a.tile === b.tile;
}

export class McrTableViewController {
  private container: HTMLElement;
  private session: McrGameSession;
  private lobbyPrefs: LobbyMatchPrefs;
  private appearancePrefs: TableAppearancePrefs = loadTableAppearance();
  private onExitLobby: () => void;
  private onMatchCompleted: (snap: McrTableSnapshot) => void;
  private onOpenPaipu?: (snap: McrTableSnapshot) => void;
  private onReportSeat?: (info: { userId: string; name: string; matchId?: string; roundIndex: number }) => void;
  private onMobileOrientationChange?: (pref: 'landscape' | 'portrait') => void;

  private onlineTimerTick: ReturnType<typeof setInterval> | null = null;
  private inspectedOnlineSeat: number | null = null;
  private inspectedStatsCache = new Map<string, OnlinePlayerStatsResponse>();
  private inspectedStatsLoadingUid: string | null = null;
  private inspectedStatsMode: OnlineMatchMode = 'ranked';
  private inspectedStatsLen: StatsLengthFilter = 'all';
  private seatReportExpanded = false;
  private seatReportCategory: 'stall' | 'cheat' | 'nickname' | 'abandon' | 'other' = 'stall';
  private seatReportStatus = '';
  private lastShownStampSeq = 0;
  private lastStampSentAt = 0;
  private showStampDrawer = false;
  private activeStampTimer: ReturnType<typeof setTimeout> | null = null;
  private stampHudTopPct = 64;
  private suppressStampClickUntil = 0;
  private suppressStampSendUntil = 0;
  private cleanupActiveStampDrag: (() => void) | null = null;
  private cleanupStampScrollDrag: (() => void) | null = null;
  private cleanupActiveHandGesture: (() => void) | null = null;
  private suppressHandClickUntil = 0;

  private unsub: (() => void) | null = null;
  private persistent3dCanvas: HTMLCanvasElement | null = null;
  private renderer3d: McrTable3DRenderer | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private cleanup2dScaler: (() => void) | null = null;

  private selectedTileIdx: number | null = null;
  private hoveredTileId: number | null = null;
  private showChiPicker = false;
  private showThemePopover = false;
  private immersiveMode = false;
  private mobileOrientationPref: 'landscape' | 'portrait' = 'landscape';
  private portraitPanelOpen = false;
  private landscapePanelOpen = false;
  private lastViewportBucket: 'mobile_portrait' | 'mobile_landscape' | 'desktop' = 'desktop';
  private orientResizeHandler: () => void;
  private rightPanelTab: 'ai' | 'settings' = 'ai';
  private audioMixerOpen = false;
  private dockExpanded = false;
  private waitPopPinned = false;
  private manualHand: number[] = [];

  private afterFeedback: AfterDiscardFeedback | null = null;
  private lastAfterReview: AfterDiscardFeedback | null = null;
  private afterFeedbackTimer: ReturnType<typeof setTimeout> | null = null;
  private afterFeedbackSeq = 0;
  private afterPortalHost: HTMLDivElement | null = null;
  private handBeamPortalHost: HTMLDivElement | null = null;
  private handBeamClearTimer: ReturnType<typeof setTimeout> | null = null;
  private lastDrawnAnimKey = '';
  private tedashiGap: {
    tiles: Array<number | null>;
    drawnIdx: number;
    roundIndex: number;
  } | null = null;
  private tedashiGapTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingSelfHandFlip: {
    before: Map<string, DOMRect>;
    drawnKey: string | null;
    durationMs: number;
    liftArc: boolean;
    staggerMs: number;
    movedKey?: string | null;
  } | null = null;
  private fxPortalHost: HTMLDivElement | null = null;
  private coachCombo = 0;
  private lastCallPromptVersion = -1;
  private lastDrawWhooshRound = -1;
  private lastTouchTapAt = 0;

  private lastSnap: McrTableSnapshot | null = null;
  private lastVersion = -1;
  private lastRoundIdx = -1;
  private lastActionSeqKey = '';
  private lastAutoHuKey = '';
  private pendingNoCallClaimKey = '';
  private pendingNoCallFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private rankFirstSlamTimer: ReturnType<typeof setTimeout> | null = null;
  private matchSaved = false;
  private isResuming = false;
  private callShoutTimer: ReturnType<typeof setTimeout> | null = null;
  private callShoutSeq = 0;
  private phaseBannerSeq = 0;
  private phaseBannerTimers: ReturnType<typeof setTimeout>[] = [];
  private settlementDelayTimer: ReturnType<typeof setTimeout> | null = null;
  private settlementDelayActive = false;
  private settlementDelayStartedAt = 0;
  private tempHora3dActive = false;
  private pendingHoraFxCall: {
    kind: 'tsumo' | 'ron';
    rel: number;
    opts: {
      loserSeatRel?: number;
      loserRiverIdx?: number;
      isRobbingKong?: boolean;
      winnerHandLen?: number;
      winningTile?: number;
      selfWinTileClientX?: number;
    };
  } | null = null;
  private ronLandingPending = false;
  private ronLandingTimer: ReturnType<typeof setTimeout> | null = null;
  private settleRevealedCount = 0;
  private settleScoreTickedCount = 0;
  private settleSpeakingIdx = -1;
  private settleRevealDone = true;
  private settleModalPage: 'round' | 'standings' = 'round';
  private settleRevealRoundKey = '';
  private settleItemScores: number[] = [];
  private settleRowDurations = new Map<number, number>();
  private keyHandler: (e: KeyboardEvent) => void;

  constructor(
    container: HTMLElement,
    session: McrGameSession,
    lobbyPrefs: LobbyMatchPrefs,
    onExitLobby: () => void,
    onMatchCompleted: (snap: McrTableSnapshot) => void,
    onOpenPaipu?: (snap: McrTableSnapshot) => void,
    options?: {
      isResuming?: boolean;
      onReportSeat?: (info: { userId: string; name: string; matchId?: string; roundIndex: number }) => void;
      onMobileOrientationChange?: (pref: 'landscape' | 'portrait') => void;
    },
  ) {
    this.container = container;
    this.session = session;
    this.lobbyPrefs = { ...lobbyPrefs, noCallForHuman: false };
    try {
      const savedTop = Number(localStorage.getItem('mp_stamp_hud_top_pct'));
      if (Number.isFinite(savedTop) && savedTop >= 16 && savedTop <= 84) {
        this.stampHudTopPct = savedTop;
      }
    } catch {
      // ignore
    }
    // Online matches & spectate default to 3D tabletop unless user explicitly chose 2D in online mode.
    if (session.kind === 'remote_ws') {
      try {
        if (localStorage.getItem('mp_online_2d_explicit') !== '1') {
          this.appearancePrefs = { ...this.appearancePrefs, mode: '3d' };
        }
      } catch {
        this.appearancePrefs = { ...this.appearancePrefs, mode: '3d' };
      }
    }
    if (!isCoachAndReviewAllowedModelId(this.lobbyPrefs.coachModelId)) {
      this.lobbyPrefs.coachModelId = DEFAULT_COACH_MODEL_ID;
    }
    this.onExitLobby = onExitLobby;
    this.onMatchCompleted = onMatchCompleted;
    this.onOpenPaipu = onOpenPaipu;
    this.onReportSeat = options?.onReportSeat;
    this.onMobileOrientationChange = options?.onMobileOrientationChange;
    this.isResuming = Boolean(options?.isResuming);

    this.keyHandler = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'y' || e.key === 'Y') {
        const existing = document.getElementById('mcr-yaku-modal');
        if (existing) existing.remove();
        else openYakuGuideModal();
      } else if (e.key === 'a' || e.key === 'A') {
        const s = this.lastSnap;
        if (s && !s.isSpectator && (s.sessionKind !== 'remote_ws' || Boolean(s.allowAiAssist))) {
          this.cycleAiCoachMode();
        }
      } else if (e.key === 'Escape') {
        document.getElementById('mcr-yaku-modal')?.remove();
        if (this.showThemePopover || this.inspectedOnlineSeat !== null || this.immersiveMode) {
          this.showThemePopover = false;
          this.inspectedOnlineSeat = null;
          this.immersiveMode = false;
          this.render();
        }
      }
    };
    window.addEventListener('keydown', this.keyHandler);
    this.lastViewportBucket = this.getViewportOrientationBucket();
    this.orientResizeHandler = () => {
      const nextBucket = this.getViewportOrientationBucket();
      if (nextBucket !== this.lastViewportBucket) {
        this.lastViewportBucket = nextBucket;
        if (nextBucket === 'mobile_portrait') {
          this.immersiveMode = false;
        }
        this.render();
      } else {
        if (this.fxPortalHost) this.positionPortalToStage(this.fxPortalHost);
        if (this.afterPortalHost && this.afterFeedback) this.positionPortalToStage(this.afterPortalHost);
      }
    };
    window.addEventListener('resize', this.orientResizeHandler);

    this.unsub = this.session.subscribe((snap) => this.onSnapshot(snap));

    // Smooth 100ms live countdown update for online 5+20s turn timer
    this.onlineTimerTick = setInterval(() => this.refreshOnlineTimerDom(), 120);
  }

  /** Sync manual hand order with engine's true concealed hand multiset when autoSort is OFF */
  private syncManualHand(trueHand: readonly number[], drawnTile: number | null, hasDrawn: boolean): number[] {
    if (this.lobbyPrefs.autoSort) {
      this.manualHand = [...trueHand];
      return this.manualHand;
    }

    // Separate one copy of drawnTile if hasDrawn so drawn tile sits on the far right
    const basePool = [...trueHand];
    let drawnVal: number | null = null;
    if (hasDrawn && drawnTile !== null) {
      const di = basePool.lastIndexOf(drawnTile);
      if (di >= 0) {
        drawnVal = basePool.splice(di, 1)[0];
      }
    }

    const need = new Map<number, number>();
    for (const t of basePool) need.set(t, (need.get(t) ?? 0) + 1);

    const next: number[] = [];
    for (const t of this.manualHand) {
      const rem = need.get(t) ?? 0;
      if (rem > 0) {
        next.push(t);
        need.set(t, rem - 1);
      }
    }
    // Append any newly gained tiles (e.g. previous drawn tile that wasn't discarded)
    for (const t of basePool) {
      const rem = need.get(t) ?? 0;
      if (rem > 0) {
        next.push(t);
        need.set(t, rem - 1);
      }
    }
    if (drawnVal !== null) next.push(drawnVal);
    this.manualHand = next;
    return next;
  }

  private onSnapshot(snap: McrTableSnapshot): void {
    const prevSnap = this.lastSnap;
    this.lastSnap = snap;

    if (snap.roundIndex !== this.lastRoundIdx) {
      this.lastRoundIdx = snap.roundIndex;
      this.tempHora3dActive = false;
      this.pendingHoraFxCall = null;
      // 다음 국 시작 시 후로 끄기는 자동 해제 (디폴트 OFF)
      this.lobbyPrefs.noCallForHuman = false;
      this.lastAutoHuKey = '';
      this.pendingNoCallClaimKey = '';
      if (this.pendingNoCallFallbackTimer) {
        clearTimeout(this.pendingNoCallFallbackTimer);
        this.pendingNoCallFallbackTimer = null;
      }
      if (this.ronLandingTimer) {
        clearTimeout(this.ronLandingTimer);
        this.ronLandingTimer = null;
      }
      this.ronLandingPending = false;
      if (this.rankFirstSlamTimer) {
        clearTimeout(this.rankFirstSlamTimer);
        this.rankFirstSlamTimer = null;
      }
      this.selectedTileIdx = null;
      this.hoveredTileId = null;
      this.showChiPicker = false;
      this.waitPopPinned = false;
      this.manualHand = [];
      this.lastDrawnAnimKey = '';
      if (this.tedashiGapTimer) {
        clearTimeout(this.tedashiGapTimer);
        this.tedashiGapTimer = null;
      }
      this.tedashiGap = null;
      this.pendingSelfHandFlip = null;
      this.afterFeedback = null;
      this.lastAfterReview = null;
      this.coachCombo = 0;
      this.settlementDelayActive = false;
      if (this.settlementDelayTimer) {
        clearTimeout(this.settlementDelayTimer);
        this.settlementDelayTimer = null;
      }
      playAudio.stopYakuSequence();
      this.syncAfterPortalOverlay();
      const skipOpeningFx =
        (prevSnap === null && this.isResuming) ||
        snap.phase === 'round_end' ||
        snap.phase === 'match_end';
      if (!skipOpeningFx) {
        this.playOpeningPhaseSequence(snap);
      }
    }

    let triggeredLiveHora = false;
    if (snap.lastActionLabel) {
      const key =
        snap.lastActionLabel.seq !== undefined
          ? `${snap.roundIndex}:${snap.lastActionLabel.seq}`
          : `${snap.roundIndex}:${snap.version}:${snap.lastActionLabel.seat}:${snap.lastActionLabel.kind}`;
      if (key !== this.lastActionSeqKey && prevSnap) {
        this.lastActionSeqKey = key;
        const actSeatIdx = snap.lastActionLabel.seat;
        const actSeat = snap.seats[actSeatIdx];
        const rel = ((actSeatIdx - snap.viewerSeat) % 4 + 4) % 4;
        const posDirs: Array<'bottom' | 'right' | 'top' | 'left'> = ['bottom', 'right', 'top', 'left'];
        const pos = posDirs[rel];
        const kind = snap.lastActionLabel.kind;
        if (kind === 'discard') {
          playAudio.playDiscard();
          const visRiverLen = actSeat.river.filter((r) => !r.claimed).length;
          if (visRiverLen > 0 && snap.lastActionLabel.tile !== undefined) {
            this.renderer3d?.triggerDiscardFlight(rel, visRiverLen - 1, snap.lastActionLabel.tile);
          }
        } else if (kind === 'flower') {
          playAudio.playActionVoice(actSeat.voiceId, 'flower');
          const fIdx = Math.max(0, actSeat.flowers.length - 1);
          const fTile = snap.lastActionLabel.tile ?? actSeat.flowers[fIdx];
          if (fTile !== undefined) {
            this.renderer3d?.triggerFlowerFlight(rel, fIdx, fTile);
          } else {
            this.renderer3d?.triggerSlamRing(rel, 'flower');
          }
          // Sync crisp tile-slam clack ("팍!") right as the flower strikes the felt!
          setTimeout(() => playAudio.playFlowerSlam(), 145);
          this.triggerCallShout('보화', 'flower', pos);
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
                    (m) => m.type === 'shominkan' && (snap.lastActionLabel?.tile === undefined || m.tiles.includes(snap.lastActionLabel.tile)),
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
          this.triggerCallShout(shoutTxt, voiceKind, pos);
        } else if (kind === 'tsumo' || kind === 'ron') {
          triggeredLiveHora = true;
          // Pre-arm sequential reveal state BEFORE modal opens so zero 1-frame flash of yakus / 8-17 / ranks!
          this.settleRevealDone = false;
          this.settleModalPage = 'round';
          this.settleRevealedCount = 0;
          this.settleScoreTickedCount = 0;
          this.settleSpeakingIdx = -1;
          this.settleRowDurations.clear();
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
          const winnerHandLen = settle?.revealedHands?.[actSeatIdx]?.length ?? actSeat.concealedCount;

          const selfWinBtn =
            kind === 'tsumo' && rel === 0
              ? this.container.querySelector<HTMLElement>('#self-hand-strip .hand-tile-btn.is-drawn-gap, #self-hand-strip .hand-tile-btn:last-of-type')
              : null;
          const selfWinRect = selfWinBtn?.getBoundingClientRect();
          const selfWinTileClientX =
            selfWinRect && selfWinRect.width > 0 ? selfWinRect.left + selfWinRect.width * 0.5 : undefined;

          // Auto-switch to 3D tabletop during Hu so 2D players ALSO experience the full 3D winning-tile slam & hand reveal!
          if (this.appearancePrefs.mode !== '3d') {
            this.tempHora3dActive = true;
          }
          const horaFxOpts = {
            loserSeatRel: loserRel,
            loserRiverIdx,
            isRobbingKong: Boolean(settle?.isRobbingKong),
            winnerHandLen,
            winningTile: settle?.winningTile,
            selfWinTileClientX,
          };
          if (this.renderer3d && this.appearancePrefs.mode === '3d') {
            this.renderer3d.triggerHoraFx(kind, rel, horaFxOpts);
          } else {
            this.pendingHoraFxCall = { kind, rel, opts: horaFxOpts };
          }
          if (kind === 'ron') {
            this.ronLandingPending = true;
            if (this.ronLandingTimer) clearTimeout(this.ronLandingTimer);
            const ronRoundIdx = snap.roundIndex;
            this.ronLandingTimer = setTimeout(() => {
              this.ronLandingTimer = null;
              if (!this.lastSnap || this.lastSnap.roundIndex !== ronRoundIdx) return;
              this.ronLandingPending = false;
              playAudio.playDiscard();
              this.container
                .querySelectorAll<HTMLElement>('.is-ron-landing-hidden')
                .forEach((el) => {
                  el.classList.remove('is-ron-landing-hidden');
                  el.classList.add('is-ron-landed-pop');
                });
            }, 620);
          } else {
            this.ronLandingPending = false;
            const tsumoRoundIdx = snap.roundIndex;
            setTimeout(() => {
              if (!this.lastSnap || this.lastSnap.roundIndex !== tsumoRoundIdx) return;
              playAudio.playDiscard();
            }, 340);
          }
          this.triggerCallShout('후', 'win', pos, kind);

          // MCR 3.6.8(2): reveal any concealed Ankan (암공) with crisp flip choreography on Hu
          const hasAnkan = snap.seats.some((st) => st.melds.some((m) => m.type === 'ankan'));
          if (hasAnkan) {
            setTimeout(() => {
              if (!this.lastSnap || this.lastSnap.roundIndex !== snap.roundIndex) return;
              this.renderer3d?.triggerAnkanRevealFx();
              playAudio.playAnkanReveal();
            }, kind === 'ron' ? 760 : 520);
          }

          // Rich wait beat to fully enjoy the 3D winning-tile slam ("쾅!"), domino hand reveal,
          // and full revealed winning hand on the 3D tabletop before opening the settlement modal!
          this.settlementDelayActive = true;
          this.settlementDelayStartedAt = performance.now();
          if (this.settlementDelayTimer) clearTimeout(this.settlementDelayTimer);
          const settleRoundIdx = snap.roundIndex;
          const baseDelayMs = kind === 'ron' ? 3500 : 3100;
          const delayMs = hasAnkan ? baseDelayMs + 350 : baseDelayMs;
          this.settlementDelayTimer = setTimeout(() => {
            this.settlementDelayTimer = null;
            if (!this.lastSnap || this.lastSnap.roundIndex !== settleRoundIdx) return;
            this.settlementDelayActive = false;
            this.render();
            this.startSettlementYakuReveal(this.lastSnap);
          }, delayMs);
        } else if (kind === 'draw') {
          const hasNewFinalDiscard =
            snap.lastDiscarder !== null &&
            snap.lastDiscardedTile !== null &&
            snap.seats[snap.lastDiscarder].river.length >
              (prevSnap.seats[snap.lastDiscarder]?.river.length ?? 0);
          if (hasNewFinalDiscard) {
            const voiceId = actSeat.voiceId;
            setTimeout(() => playAudio.playActionVoice(voiceId, 'draw'), 520);
          } else {
            playAudio.playActionVoice(actSeat.voiceId, 'draw');
          }
        }
      }
    }
    if (
      (snap.phase === 'round_end' || snap.phase === 'match_end') &&
      snap.settlement?.kind === 'hu' &&
      !triggeredLiveHora &&
      !this.settlementDelayActive
    ) {
      const huKey = this.getHuSettlementKey(snap);
      if (prevSnap === null) {
        // Resuming onto an already-settled Hu round after page reload: reveal all yakus immediately
        const totalItems =
          (snap.settlement.scoreResult?.yakus.length ?? 0) + ((snap.settlement.flowerCount ?? 0) > 0 ? 1 : 0);
        this.settleRevealRoundKey = huKey;
        this.settleRevealedCount = totalItems;
        this.settleScoreTickedCount = totalItems;
        this.settleSpeakingIdx = -1;
        this.settleRevealDone = true;
      } else if (this.settleRevealRoundKey !== huKey) {
        // Live transition into Hu settlement where lastActionLabel wasn't processed separately: still read all yakus!
        this.startSettlementYakuReveal(snap);
      }
      // Otherwise: a subsequent online snapshot (`roundReadySeats`, `match_ended`, `match_stamp`, `match_seat_conn`)
      // arrived while yaku reveal is already running or completed — NEVER clobber or cut it off!
    }
    if (
      (snap.phase === 'round_end' || snap.phase === 'match_end') &&
      snap.settlement?.kind === 'draw' &&
      this.lastDrawWhooshRound !== snap.roundIndex
    ) {
      this.lastDrawWhooshRound = snap.roundIndex;
      if (prevSnap !== null) {
        const discarderIdx = snap.lastDiscarder;
        const discardedTile = snap.lastDiscardedTile;
        const hasNewFinalDiscard =
          discarderIdx !== null &&
          discardedTile !== null &&
          snap.seats[discarderIdx].river.length > (prevSnap.seats[discarderIdx]?.river.length ?? 0);

        if (hasNewFinalDiscard && discarderIdx !== null && discardedTile !== null) {
          // Play the final discard sound & 3D flight FIRST so players clearly see what was discarded before draw!
          const dSeat = snap.seats[discarderIdx];
          const dRel = ((discarderIdx - snap.viewerSeat) % 4 + 4) % 4;
          const visRiverLen = dSeat.river.filter((r) => !r.claimed).length;
          playAudio.playDiscard();
          if (visRiverLen > 0) {
            this.renderer3d?.triggerDiscardFlight(dRel, visRiverLen - 1, discardedTile);
          }
        }

        const hasAnkan = snap.seats.some((st) => st.melds.some((m) => m.type === 'ankan'));
        const whooshDelayMs = hasNewFinalDiscard ? 520 : 0;
        const modalDelayMs = hasNewFinalDiscard
          ? hasAnkan
            ? 1800
            : 1500
          : hasAnkan
            ? 1150
            : 650;
        const settleRoundIdx = snap.roundIndex;

        if (whooshDelayMs > 0) {
          setTimeout(() => {
            if (!this.lastSnap || this.lastSnap.roundIndex !== settleRoundIdx) return;
            playAudio.playRyukyokuWhoosh();
          }, whooshDelayMs);
        } else {
          playAudio.playRyukyokuWhoosh();
        }

        if (hasAnkan) {
          setTimeout(() => {
            if (!this.lastSnap || this.lastSnap.roundIndex !== settleRoundIdx) return;
            this.renderer3d?.triggerAnkanRevealFx();
            setTimeout(() => playAudio.playAnkanReveal(), 220);
          }, whooshDelayMs);
        }

        this.settlementDelayActive = true;
        this.settlementDelayStartedAt = performance.now();
        if (this.settlementDelayTimer) clearTimeout(this.settlementDelayTimer);
        if (this.ronLandingTimer) clearTimeout(this.ronLandingTimer);
        this.settlementDelayTimer = setTimeout(() => {
          this.settlementDelayTimer = null;
          if (!this.lastSnap || this.lastSnap.roundIndex !== settleRoundIdx) return;
          this.settlementDelayActive = false;
          this.render();
        }, modalDelayMs);
      }
    }
    if (prevSnap === null && snap.phase === 'match_end') {
      this.matchSaved = true;
    }
    this.lastVersion = snap.version;

    // Play call/ron prompt chime ONCE when human receives a reaction opportunity
    if (
      (snap.phase === 'claim' || snap.phase === 'robbing_kong') &&
      snap.viewerLegalActions.length > 0 &&
      this.lastCallPromptVersion !== snap.version
    ) {
      const hasHu = snap.viewerLegalActions.some((a) => a.type === 'hu');
      const willAutoSkip = this.lobbyPrefs.noCallForHuman && !hasHu;
      const willAutoHu = this.lobbyPrefs.autoHuForHuman && hasHu;
      if (!willAutoSkip && !willAutoHu) {
        this.lastCallPromptVersion = snap.version;
        playAudio.playCallPrompt(hasHu);
      }
    }

    // Convenience auto-actions (자동 화료 / 후로 끄기)
    // - 자동 화료: 화료 가능 시 지연 없이 즉시 화료 선언 (우클릭·더블탭 쯔모기리 경합 원천 차단)
    // - 후로 끄기: 후로 선택지를 아예 표시하지 않고 즉시 스루 (로컬 AI 코치 ON 시에만 최소 대기)
    if (snap.viewerLegalActions.length > 0 && !snap.isSpectator) {
      const autoHu = this.getAutoHuAction(snap);
      if (autoHu) {
        const huKey = `${snap.roundIndex}:${snap.phase}:${snap.actionSeq ?? snap.lastActionLabel?.seq ?? snap.wallRemaining}:${snap.currentSeat}:${snap.seats[snap.viewerSeat].drawnTile ?? -1}`;
        if (this.lastAutoHuKey !== huKey) {
          this.lastAutoHuKey = huKey;
          void this.dispatchHumanAction(autoHu);
        }
      } else if (this.shouldAutoSkipNoCall(snap)) {
        const skip = snap.viewerLegalActions.find((a) => a.type === 'skip');
        if (skip) {
          const claimKey = `${snap.roundIndex}:${snap.phase}:${snap.actionSeq ?? snap.lastActionLabel?.seq ?? snap.lastDiscarder ?? -1}:${snap.lastDiscardedTile ?? -1}`;
          const needCoach =
            !snap.isSpectator &&
            (snap.sessionKind !== 'remote_ws' || Boolean(snap.allowAiAssist)) &&
            this.lobbyPrefs.aiCoachMode !== 'off';
          const coachReady = Boolean(snap.coachHints && snap.coachHints.length > 0);
          if (!needCoach || coachReady) {
            if (this.pendingNoCallClaimKey !== `${claimKey}:done`) {
              this.pendingNoCallClaimKey = `${claimKey}:done`;
              if (this.pendingNoCallFallbackTimer) {
                clearTimeout(this.pendingNoCallFallbackTimer);
                this.pendingNoCallFallbackTimer = null;
              }
              void this.dispatchHumanAction(skip, { silent: true });
            }
          } else if (this.pendingNoCallClaimKey !== claimKey && this.pendingNoCallClaimKey !== `${claimKey}:done`) {
            this.pendingNoCallClaimKey = claimKey;
            void this.session.dispatch({ type: 'request_coach' });
            if (this.pendingNoCallFallbackTimer) clearTimeout(this.pendingNoCallFallbackTimer);
            this.pendingNoCallFallbackTimer = setTimeout(() => {
              this.pendingNoCallFallbackTimer = null;
              if (this.pendingNoCallClaimKey === claimKey) {
                this.pendingNoCallClaimKey = `${claimKey}:done`;
                void this.dispatchHumanAction(skip, { silent: true });
              }
            }, 450);
          }
        }
      }
    } else if (this.pendingNoCallFallbackTimer) {
      clearTimeout(this.pendingNoCallFallbackTimer);
      this.pendingNoCallFallbackTimer = null;
    }

    if (snap.phase === 'match_end' && !this.matchSaved) {
      this.matchSaved = true;
      this.onMatchCompleted(snap);
    }

    // Online character emote stamp popup — mounted ONCE in persistent FX portal so re-renders NEVER replay it!
    const incomingStamp =
      snap.recentStamp && snap.recentStamp.seq !== this.lastShownStampSeq ? snap.recentStamp : null;
    if (incomingStamp) {
      this.lastShownStampSeq = incomingStamp.seq;
    }

    this.render();

    if (incomingStamp) {
      this.showPortalStamp(incomingStamp.seat, snap.viewerSeat, incomingStamp.stampId);
    }
  }

  private getAutoHuAction(snap: McrTableSnapshot): McrLegalAction | null {
    if (!this.lobbyPrefs.autoHuForHuman || snap.isSpectator) return null;
    return snap.viewerLegalActions.find((a) => a.type === 'hu') ?? null;
  }

  private shouldAutoSkipNoCall(snap: McrTableSnapshot): boolean {
    if (!this.lobbyPrefs.noCallForHuman || snap.isSpectator) return false;
    if (snap.phase !== 'claim' && snap.phase !== 'robbing_kong') return false;
    if (snap.viewerLegalActions.length === 0) return false;
    if (snap.viewerLegalActions.some((a) => a.type === 'hu')) return false;
    return snap.viewerLegalActions.some((a) => a.type === 'skip');
  }

  private getHuSettlementKey(snap: McrTableSnapshot): string {
    const s = snap.settlement;
    return `${snap.roundIndex}:${s?.winnerSeat ?? -1}:${s?.totalPointsWithFlowers ?? 0}:${s?.winningTile ?? -1}`;
  }

  private showPortalStamp(seat: number, viewerSeat: number, stampId: string): void {
    const stampDef = ONLINE_STAMPS.find((s) => s.id === stampId);
    if (!stampDef) return;
    const host = this.ensureFxPortalHost();
    const slot = host.querySelector<HTMLElement>('#mcr-fx-stamp-slot');
    if (!slot) return;
    const rel = ((seat - viewerSeat) % 4 + 4) % 4;
    const posCls = rel === 0 ? 'pos-self' : rel === 1 ? 'pos-right' : rel === 2 ? 'pos-top' : 'pos-left';
    slot.innerHTML = `
      <div class="mcr-stamp-bubble is-img ${posCls}">
        <img src="${stampDef.img}" alt="${esc(stampDef.label)}" class="sb-img" draggable="false" />
      </div>
    `;
    if (this.activeStampTimer) clearTimeout(this.activeStampTimer);
    this.activeStampTimer = setTimeout(() => {
      this.activeStampTimer = null;
      const liveSlot = this.fxPortalHost?.querySelector<HTMLElement>('#mcr-fx-stamp-slot');
      if (liveSlot) liveSlot.innerHTML = '';
    }, 2100);
  }

  /** Capture pre-render self hand tile rects keyed by `tileId#occurrence` (skipping optional discarded index for exact tedashi->resort FLIP!) */
  private captureSelfHandRects(skipHidx?: number): { rects: Map<string, DOMRect>; drawnKey: string | null } {
    const rects = new Map<string, DOMRect>();
    let drawnKey: string | null = null;
    const occMap = new Map<number, number>();
    const btns = this.container.querySelectorAll<HTMLElement>('#self-hand-strip .hand-tile-btn[data-tid]');
    btns.forEach((btn) => {
      const hidx = Number(btn.dataset.hidx ?? -1);
      if (skipHidx !== undefined && hidx === skipHidx) return;
      const tid = Number(btn.dataset.tid ?? -1);
      if (!Number.isFinite(tid) || tid < 0) return;
      const occ = (occMap.get(tid) ?? 0) + 1;
      occMap.set(tid, occ);
      const key = `${tid}#${occ}`;
      const r = btn.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        rects.set(key, r);
        if (btn.classList.contains('is-drawn-gap')) {
          drawnKey = key;
        }
      }
    });
    return { rects, drawnKey };
  }

  /** Silky paipu-review FLIP glide when drawn tile enters sorted hand or when auto-sort / manual reorder runs */
  private animateSelfHandFlipGlide(
    before: Map<string, DOMRect>,
    opts: { durationMs?: number; staggerMs?: number; liftArc?: boolean; movedKey?: string | null; drawnKey?: string | null } = {},
  ): void {
    if (before.size === 0) return;
    const dur = opts.durationMs ?? 270;
    const stagger = opts.staggerMs ?? 0;
    const liftArc = Boolean(opts.liftArc);
    const movedKey = opts.movedKey ?? null;
    const drawnKey = opts.drawnKey ?? null;
    let movedIdx = 0;

    this.container.querySelectorAll<HTMLElement>('#self-hand-strip [data-hand-key]').forEach((el) => {
      const k = el.getAttribute('data-hand-key');
      const prev = k ? before.get(k) : undefined;
      if (!prev) return;
      const after = el.getBoundingClientRect();
      const dx = prev.left - after.left;
      const dy = prev.top - after.top;
      if (Math.hypot(dx, dy) < 0.8) return;

      const isMoved = Boolean(movedKey && k === movedKey);
      const isDrawnEntering = Boolean(drawnKey && k === drawnKey);
      const delay = stagger > 0 ? Math.min(96, movedIdx * stagger) : 0;
      movedIdx++;

      if (isMoved) {
        el.style.zIndex = '18';
        const anim = el.animate(
          [
            { transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(1.06)` },
            { transform: 'translate3d(0, 0, 0) scale(1)' },
          ],
          { duration: dur, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'backwards' },
        );
        anim.onfinish = () => { el.style.zIndex = ''; };
        anim.oncancel = () => { el.style.zIndex = ''; };
      } else if (isDrawnEntering && Math.abs(dx) > 12) {
        // Drawn tile hops cleanly in an upper arc right into its sorted slot (paipu-review 리패 정리!)
        el.style.zIndex = '16';
        const arcY = -Math.min(26, Math.max(12, Math.abs(dx) * 0.09));
        const anim = el.animate(
          [
            { transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)` },
            { transform: `translate3d(${(dx * 0.48).toFixed(1)}px, ${(dy * 0.48 + arcY).toFixed(1)}px, 0)`, offset: 0.46 },
            { transform: 'translate3d(0, 0, 0)' },
          ],
          { duration: Math.max(250, dur), easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'backwards' },
        );
        anim.onfinish = () => { el.style.zIndex = ''; };
        anim.oncancel = () => { el.style.zIndex = ''; };
      } else if (liftArc && Math.abs(dx) > 22) {
        const arcY = dx < 0 ? -7 : 3;
        el.animate(
          [
            { transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)` },
            { transform: `translate3d(${(dx * 0.42).toFixed(1)}px, ${(dy * 0.42 + arcY).toFixed(1)}px, 0)`, offset: 0.48 },
            { transform: 'translate3d(0, 0, 0)' },
          ],
          { duration: dur, delay, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'backwards' },
        );
      } else {
        el.animate(
          [
            { transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)` },
            { transform: 'translate3d(0, 0, 0)' },
          ],
          { duration: dur, delay, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'backwards' },
        );
      }
    });
  }

  /**
   * Rhythm-game note-hit vertical key-beams shooting straight upward from the EXACT screen
   * slot of the player's discarded hand tile AND the AI #1 recommended hand tile!
   */
  private spawnHandCoachKeyBeams(beams: Array<{
    rect: DOMRect;
    tone: 'match' | 'inacc' | 'blunder' | 'best';
    label: string;
    delayMs?: number;
  }>): void {
    if (beams.length === 0) return;
    if (!this.handBeamPortalHost) {
      const host = document.createElement('div');
      host.className = 'mcr-hand-beam-host';
      document.body.appendChild(host);
      this.handBeamPortalHost = host;
    }
    const seq = this.afterFeedbackSeq;
    this.handBeamPortalHost.innerHTML = beams
      .map((b, i) => {
        const delayStyle = b.delayMs ? `--hkb-delay:${b.delayMs}ms;` : '--hkb-delay:0ms;';
        const hasLaneExt = b.rect.height > 110;
        const laneWaveHtml = hasLaneExt
          ? `<span class="hkb-lane-wave" aria-hidden="true"><span class="hlw-wash"></span><span class="hlw-sweep"></span></span>`
          : '';
        return `
          <div class="mcr-hand-keybeam is-${b.tone}${hasLaneExt ? ' has-lane-wave' : ''}" data-hkb-seq="${seq}-${i}" style="left:${b.rect.left.toFixed(1)}px;top:${b.rect.top.toFixed(1)}px;width:${b.rect.width.toFixed(1)}px;height:${b.rect.height.toFixed(1)}px;${delayStyle}">
            <span class="hkb-pillar" aria-hidden="true">
              <span class="hkb-outer"></span>
              <span class="hkb-core"></span>
              <span class="hkb-streak s1"></span>
              <span class="hkb-streak s2"></span>
            </span>
            <span class="hkb-judge-line" aria-hidden="true"></span>
            <span class="hkb-pad" aria-hidden="true"></span>
            ${laneWaveHtml}
            ${b.label ? `<span class="hkb-tag is-${b.tone}">${esc(b.label)}</span>` : ''}
          </div>
        `;
      })
      .join('');
    if (this.handBeamClearTimer) clearTimeout(this.handBeamClearTimer);
    this.handBeamClearTimer = setTimeout(() => {
      this.handBeamClearTimer = null;
      if (this.handBeamPortalHost) this.handBeamPortalHost.innerHTML = '';
    }, 1550);
  }

  /** Capture pre-action AI evaluation for 'after' (버린 직후) mode before dispatching */
  private async dispatchHumanAction(
    action: McrLegalAction,
    opts?: { silent?: boolean; sourceEl?: HTMLElement | null },
  ): Promise<void> {
    const snap = this.lastSnap;
    // Absolute guarantee: when 자동 화료 is ON and a legal Hu exists, NEVER allow discard/skip to override Hu!
    if (snap && action.type !== 'hu') {
      const forcedHu = this.getAutoHuAction(snap);
      if (forcedHu) {
        action = forcedHu;
      }
    }

    // Locate exact discarded hand tile DOM element BEFORE engine mutates hand (for FLIP & rhythm key-beams!)
    let discardBtnEl: HTMLElement | null = opts?.sourceEl ?? null;
    if (action.type === 'discard' && action.tile !== undefined) {
      if (!discardBtnEl) {
        discardBtnEl =
          this.container.querySelector<HTMLElement>(
            `#self-hand-strip .hand-tile-btn.is-drawn-gap[data-tid="${action.tile}"]`,
          ) ??
          Array.from(
            this.container.querySelectorAll<HTMLElement>(`#self-hand-strip .hand-tile-btn[data-tid="${action.tile}"]`),
          ).pop() ??
          null;
      }
      const skipIdx = discardBtnEl ? Number(discardBtnEl.dataset.hidx ?? -1) : -1;
      const allHandBtns = Array.from(
        this.container.querySelectorAll<HTMLElement>('#self-hand-strip .hand-tile-btn[data-tid]'),
      );
      const drawnBtnIdx = allHandBtns.findIndex((b) => b.classList.contains('is-drawn-gap'));
      const isTedashi =
        snap &&
        snap.phase === 'turn' &&
        skipIdx >= 0 &&
        drawnBtnIdx >= 0 &&
        skipIdx !== drawnBtnIdx &&
        allHandBtns.length >= 2;

      if (this.tedashiGapTimer) {
        clearTimeout(this.tedashiGapTimer);
        this.tedashiGapTimer = null;
      }

      if (isTedashi && snap) {
        // Exact paipu-review 2-beat tedashi choreography:
        // Beat 1 (~115ms): discarded inner tile turns into an empty gap while drawn tile stays out!
        // Beat 2 (~245ms): capture live DOM rects, close gap, and arc the drawn tile into its sorted slot!
        const beforeTiles = allHandBtns.map((b, i) => (i === skipIdx ? null : Number(b.dataset.tid ?? -1)));
        const roundIdxAtDiscard = snap.roundIndex;
        this.tedashiGap = {
          tiles: beforeTiles,
          drawnIdx: drawnBtnIdx,
          roundIndex: roundIdxAtDiscard,
        };
        this.pendingSelfHandFlip = null;
        this.tedashiGapTimer = setTimeout(() => {
          this.tedashiGapTimer = null;
          if (!this.tedashiGap || !this.lastSnap || this.lastSnap.roundIndex !== roundIdxAtDiscard) {
            this.tedashiGap = null;
            return;
          }
          const cap = this.captureSelfHandRects();
          this.tedashiGap = null;
          if (cap.rects.size > 0) {
            this.pendingSelfHandFlip = {
              before: cap.rects,
              drawnKey: cap.drawnKey,
              durationMs: 245,
              liftArc: false,
              staggerMs: 0,
            };
          }
          this.render();
        }, 115);
      } else {
        this.tedashiGap = null;
        const cap = this.captureSelfHandRects(skipIdx >= 0 ? skipIdx : undefined);
        if (cap.rects.size > 0) {
          this.pendingSelfHandFlip = {
            before: cap.rects,
            drawnKey: cap.drawnKey,
            durationMs: 245,
            liftArc: false,
            staggerMs: 0,
          };
        }
      }
    }

    if (
      snap &&
      this.lobbyPrefs.aiCoachMode === 'after' &&
      snap.coachHints &&
      snap.coachHints.length >= 2 &&
      action.type !== 'flower'
    ) {
      const cands = snap.coachHints;
      const top = cands[0];
      const matched = cands.find((c) => sameLegalAction(c.action, action));
      const actualProb = matched?.prob ?? 0;
      const gap = Math.max(0, top.prob - actualProb);
      const verdict: 'match' | 'inacc' | 'blunder' =
        sameLegalAction(top.action, action) || gap < 0.14
          ? 'match'
          : gap < 0.42
            ? 'inacc'
            : 'blunder';
      if (verdict === 'match') {
        this.coachCombo++;
        playAudio.playCoachMatch(this.coachCombo);
      } else {
        this.coachCombo = 0;
        if (verdict === 'blunder') playAudio.playCoachBlunder();
      }
      const evDiff =
        top.ev !== undefined && matched?.ev !== undefined ? matched.ev - top.ev : undefined;
      const seq = ++this.afterFeedbackSeq;

      // Fire subtle rhythm-game vertical light beams directly from the EXACT hand tile positions
      // (text/tile comparison is unified in `.mcr-after-float-stage` identically for both discards & calls!)
      if (action.type === 'discard') {
        const beamList: Array<{ rect: DOMRect; tone: 'match' | 'inacc' | 'blunder' | 'best'; label: string; delayMs?: number }> = [];
        const actualRect = discardBtnEl?.getBoundingClientRect();
        const isExactBest = sameLegalAction(top.action, action);
        if (actualRect && actualRect.width > 0) {
          beamList.push({
            rect: actualRect,
            tone: verdict,
            label: '',
            delayMs: 0,
          });
        }
        if (!isExactBest && top.action.type === 'discard' && top.action.tile !== undefined) {
          const allBestBtns = Array.from(
            this.container.querySelectorAll<HTMLElement>(
              `#self-hand-strip .hand-tile-btn[data-tid="${top.action.tile}"]`,
            ),
          );
          const bestBtnEl =
            allBestBtns.find((b) => b !== discardBtnEl) ?? allBestBtns[allBestBtns.length - 1] ?? null;
          const bestRect = bestBtnEl?.getBoundingClientRect();
          if (bestRect && bestRect.width > 0) {
            beamList.push({
              rect: bestRect,
              tone: 'best',
              label: '',
              delayMs: 90,
            });
          }
        }
        if (beamList.length > 0) {
          this.spawnHandCoachKeyBeams(beamList);
        }
      }

      this.afterFeedback = {
        verdict,
        actualAction: action,
        actualLabel: formatActionLabelKo(action),
        actualProb,
        bestAction: top.action,
        bestLabel: top.label,
        bestProb: top.prob,
        evDiff,
        actualDealIn: matched?.dealInProb,
        bestDealIn: top.dealInProb,
        actualEightFan: matched?.eightFanProb,
        bestEightFan: top.eightFanProb,
        candidates: cands.slice(0, 5),
        seq,
      };
      this.lastAfterReview = this.afterFeedback;
      // Mount ONCE in persistent portal host so opponent turns NEVER re-trigger entrance animation!
      this.syncAfterPortalOverlay();
      if (this.afterFeedbackTimer) clearTimeout(this.afterFeedbackTimer);
      this.afterFeedbackTimer = setTimeout(() => {
        if (this.afterFeedback?.seq === seq) {
          this.afterFeedback = null;
          this.syncAfterPortalOverlay();
        }
      }, verdict === 'match' ? 1850 : 2300);
    }

    if (action.type === 'skip' && !opts?.silent) {
      playAudio.playCallSkip();
    }

    await this.session.dispatch({ type: 'action', action });
  }

  private positionPortalToStage(host: HTMLElement): void {
    const stageEl = this.container.querySelector<HTMLElement>('#mcr-stage');
    if (stageEl) {
      const r = stageEl.getBoundingClientRect();
      if (isOnlineForcedLandscapeActive()) {
        const sw = Math.round(stageEl.clientWidth || r.height);
        const sh = Math.round(stageEl.clientHeight || r.width);
        host.style.left = `${Math.round(r.right)}px`;
        host.style.top = `${Math.round(r.top)}px`;
        host.style.width = `${sw}px`;
        host.style.height = `${sh}px`;
        host.style.transformOrigin = 'top left';
        host.style.transform = 'rotate(90deg)';
      } else {
        host.style.left = `${Math.round(r.left)}px`;
        host.style.top = `${Math.round(r.top)}px`;
        host.style.width = `${Math.round(r.width)}px`;
        host.style.height = `${Math.round(r.height)}px`;
        host.style.transformOrigin = '';
        host.style.transform = '';
      }
    }
  }

  private ensureFxPortalHost(): HTMLDivElement {
    if (!this.fxPortalHost) {
      const host = document.createElement('div');
      host.className = 'mcr-fx-portal-host';
      host.innerHTML = `<div class="mcr-fx-phase-slot" id="mcr-fx-phase-slot"></div><div class="mcr-fx-shout-slot" id="mcr-fx-shout-slot"></div><div class="mcr-fx-stamp-slot" id="mcr-fx-stamp-slot"></div>`;
      document.body.appendChild(host);
      this.fxPortalHost = host;
    }
    this.positionPortalToStage(this.fxPortalHost);
    return this.fxPortalHost;
  }

  /**
   * Persistent independent overlay for `버린 직후` pond-ripple AI feedback — completely decoupled from
   * `this.container.innerHTML` so opponent discards NEVER cause flicker or re-animation!
   */
  private syncAfterPortalOverlay(): void {
    const fb = this.afterFeedback;
    if (!fb || this.lobbyPrefs.aiCoachMode !== 'after') {
      if (this.afterPortalHost) {
        this.afterPortalHost.innerHTML = '';
        this.afterPortalHost.style.display = 'none';
      }
      return;
    }

    if (!this.afterPortalHost) {
      const host = document.createElement('div');
      host.className = 'mcr-after-portal-host';
      document.body.appendChild(host);
      this.afterPortalHost = host;
    }

    this.positionPortalToStage(this.afterPortalHost);

    const vLabel =
      fb.verdict === 'match'
        ? this.coachCombo >= 2
          ? `AI 일치 ✓ · ${this.coachCombo}연속`
          : 'AI 일치 ✓'
        : fb.verdict === 'inacc'
          ? '소실수'
          : '악수!';
    const detailParts: string[] = [
      `내 선택 <b>${esc(fb.actualLabel)}</b> (${Math.round(fb.actualProb * 100)}%)`,
    ];
    if (fb.verdict !== 'match') {
      detailParts.push(`AI 추천 <b>${esc(fb.bestLabel)}</b> (${Math.round(fb.bestProb * 100)}%)`);
    }
    if (fb.evDiff !== undefined && Math.abs(fb.evDiff) >= 0.4) {
      detailParts.push(`EV ${fb.evDiff >= 0 ? `+${fb.evDiff.toFixed(1)}` : fb.evDiff.toFixed(1)}점`);
    }
    if (fb.actualDealIn !== undefined && fb.actualDealIn >= 0.03) {
      detailParts.push(`방총 ${(fb.actualDealIn * 100).toFixed(1)}%`);
    }

    // Pond-ripple feedback scaled by error severity:
    //  - match   : 1 crisp, punchy emerald impact wave ("탕!")
    //  - inacc   : 2 amber/gold warning ripples
    //  - blunder : 4 crimson cascading ripples (more error = more ripples!)
    const ringCount = fb.verdict === 'match' ? 1 : fb.verdict === 'inacc' ? 2 : 4;
    const ringsHtml = Array.from({ length: ringCount }, (_, i) => `<span class="mcr-pond-ring r${i + 1}"></span>`).join('');
    const pondRippleHtml = `
      <div class="mcr-pond-origin is-${fb.verdict}" aria-hidden="true">
        ${ringsHtml}
        <span class="mcr-pond-core"></span>
      </div>
    `;

    // Unified floating AI-comparison UI for BOTH discards (타패) AND call decisions (후로: 패스/치/퐁/깡)!
    const floatTilesHtml =
      fb.verdict === 'match'
        ? `
          <div class="mcr-after-float-stage is-match">
            <div class="maf-tile-unit is-best is-solo">
              <div class="maf-beam is-match" aria-hidden="true"><span class="mb-core"></span><span class="mb-glow"></span></div>
              <span class="maf-tag is-match">${vLabel}</span>
              <span class="maf-pct">${Math.round(fb.actualProb * 100)}%</span>
              <div class="maf-tile-box">${renderActionTileChipHtml(fb.actualAction, fb.actualLabel, 'hd')}</div>
            </div>
          </div>
        `
        : `
          <div class="mcr-after-float-stage is-${fb.verdict} is-mismatch">
            <div class="maf-tile-unit is-wrong">
              <div class="maf-beam is-${fb.verdict}" aria-hidden="true"><span class="mb-core"></span><span class="mb-glow"></span></div>
              <span class="maf-tag is-${fb.verdict}">내 선택 · ${Math.round(fb.actualProb * 100)}%</span>
              <div class="maf-tile-box">${renderActionTileChipHtml(fb.actualAction, fb.actualLabel, 'hd')}</div>
            </div>
            <div class="maf-connector is-${fb.verdict}" aria-hidden="true">
              <span class="mc-trail"></span>
              <span class="mc-head">➜</span>
            </div>
            <div class="maf-tile-unit is-best is-delayed">
              <div class="maf-beam is-match is-beam-delayed" aria-hidden="true"><span class="mb-core"></span><span class="mb-glow"></span></div>
              <span class="maf-tag is-match">AI 추천 · ${Math.round(fb.bestProb * 100)}%</span>
              <div class="maf-tile-box">${renderActionTileChipHtml(fb.bestAction, fb.bestLabel, 'hd')}</div>
            </div>
          </div>
        `;

    const uiStyle = this.lobbyPrefs.aiAfterUiStyle === 'card' ? 'card' : 'float';
    const cardHtml =
      uiStyle === 'card'
        ? `<div class="mcr-after-card is-${fb.verdict}">
            <span class="ac-badge">${vLabel}</span>
            <span class="ac-detail">${detailParts.join(' · ')}</span>
          </div>`
        : '';

    this.afterPortalHost.style.display = 'block';
    this.afterPortalHost.innerHTML = `
      <div class="mcr-after-portal" data-fb-seq="${fb.seq}">
        <div class="mcr-after-vignette is-${fb.verdict}"></div>
        ${pondRippleHtml}
        ${uiStyle === 'float' ? floatTilesHtml : ''}
        ${cardHtml}
      </div>
    `;
  }

  private clearPhaseTimers(): void {
    for (const t of this.phaseBannerTimers) clearTimeout(t);
    this.phaseBannerTimers = [];
  }

  /**
   * Typography-crafted opening FlowerPhase -> RoundStart choreography mounted in persistent FX portal
   * so opponent discards NEVER re-trigger or flicker the banner!
   */
  private playOpeningPhaseSequence(snap: McrTableSnapshot): void {
    this.clearPhaseTimers();
    const steps = snap.initFlowerSteps;
    const roundHanja = `${WIND_CHARS[snap.roundWind]} ${snap.roundNumber} 局`;
    const roundKo = `${['동', '남', '서', '북'][snap.roundWind]} ${snap.roundNumber}국 · 개국`;

    if (steps.length > 0 && !snap.isSpectator) {
      const firstSeat = steps[0].seat;
      playAudio.playActionVoice(snap.seats[firstSeat].voiceId, 'flower');
      this.showPhaseBannerInPortal('flower', '보화', '花牌', `초기 화패 ${steps.length}장 보충`);
      const seatFlowerCount = new Map<number, number>();
      steps.forEach((st, idx) => {
        const fIdx = seatFlowerCount.get(st.seat) ?? 0;
        seatFlowerCount.set(st.seat, fIdx + 1);
        const rel = ((st.seat - snap.viewerSeat) % 4 + 4) % 4;
        this.phaseBannerTimers.push(
          setTimeout(() => {
            this.renderer3d?.triggerFlowerFlight(rel, fIdx, st.flowerTile);
            setTimeout(() => playAudio.playFlowerSlam(), 145);
          }, 140 + idx * 170),
        );
      });
      this.phaseBannerTimers.push(
        setTimeout(() => {
          this.showPhaseBannerInPortal('round_start', roundHanja, '開局', roundKo);
        }, 1220),
      );
      this.phaseBannerTimers.push(
        setTimeout(() => {
          this.clearPhaseBannerPortal();
        }, 2320),
      );
    } else {
      this.showPhaseBannerInPortal('round_start', roundHanja, '開局', roundKo);
      this.phaseBannerTimers.push(
        setTimeout(() => {
          this.clearPhaseBannerPortal();
        }, 1180),
      );
    }
  }

  private showPhaseBannerInPortal(
    kind: 'flower' | 'round_start',
    mainTitle: string,
    watermark: string,
    sub: string,
  ): void {
    const host = this.ensureFxPortalHost();
    const slot = host.querySelector<HTMLElement>('#mcr-fx-phase-slot');
    if (!slot) return;
    const seq = ++this.phaseBannerSeq;
    slot.innerHTML = `
      <div class="mcr-phase-typo is-${kind}" data-pseq="${seq}">
        <svg class="pt-brush-svg" viewBox="0 0 720 220" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id="ptInkG-${seq}" x1="0%" y1="50%" x2="100%" y2="50%">
              <stop offset="0%" stop-color="#070a12" stop-opacity="0" />
              <stop offset="16%" stop-color="#080c16" stop-opacity="0.78" />
              <stop offset="50%" stop-color="#060912" stop-opacity="0.9" />
              <stop offset="84%" stop-color="#080c16" stop-opacity="0.76" />
              <stop offset="100%" stop-color="#070a12" stop-opacity="0" />
            </linearGradient>
            <filter id="ptInkBlur-${seq}" x="-8%" y="-16%" width="116%" height="132%">
              <feGaussianBlur stdDeviation="7.5" />
            </filter>
          </defs>
          <!-- Soft sumi-e outer ink mist -->
          <path
            d="M 28,116 C 120,44 260,26 376,34 C 504,42 612,56 694,104 C 624,166 502,190 364,186 C 228,182 114,166 28,116 Z"
            fill="url(#ptInkG-${seq})"
            filter="url(#ptInkBlur-${seq})"
            opacity="0.88"
          />
          <!-- Main expressive calligraphic brush sweep with organic bristle edges -->
          <path
            d="M 46,104 C 138,60 256,50 388,54 C 498,58 594,64 676,94 C 646,108 662,120 638,136 C 556,162 456,168 338,166 C 218,164 128,154 58,134 C 76,122 34,116 46,104 Z"
            fill="url(#ptInkG-${seq})"
            filter="url(#ptInkBlur-${seq})"
            opacity="0.95"
          />
          <!-- Dry-brush bristle streaks (갈필) -->
          <path
            d="M 74,78 Q 280,58 624,84"
            stroke="rgba(10,14,24,0.52)"
            stroke-width="6"
            stroke-linecap="round"
            fill="none"
            filter="url(#ptInkBlur-${seq})"
          />
          <path
            d="M 96,154 Q 360,172 608,144"
            stroke="rgba(10,14,24,0.48)"
            stroke-width="5"
            stroke-linecap="round"
            fill="none"
            filter="url(#ptInkBlur-${seq})"
          />
        </svg>
        <div class="mcr-phase-pond" aria-hidden="true">
          <span class="pp-ring r1"></span>
          <span class="pp-ring r2"></span>
        </div>
        <span class="pt-watermark" aria-hidden="true">${esc(watermark)}</span>
        <div class="pt-rule"></div>
        <div class="pt-main">${esc(mainTitle)}</div>
        <div class="pt-sub"><span>${esc(sub)}</span></div>
      </div>
    `;
  }

  private clearPhaseBannerPortal(): void {
    const slot = this.fxPortalHost?.querySelector<HTMLElement>('#mcr-fx-phase-slot');
    if (slot) slot.innerHTML = '';
  }

  private triggerCallShout(
    text: string,
    kind: 'chi' | 'pon' | 'kan' | 'flower' | 'win',
    pos: 'bottom' | 'right' | 'top' | 'left',
    winKind?: 'tsumo' | 'ron',
  ): void {
    const host = this.ensureFxPortalHost();
    const slot = host.querySelector<HTMLElement>('#mcr-fx-shout-slot');
    if (!slot) return;
    const seq = ++this.callShoutSeq;
    const isWin = kind === 'win';
    const rippleCls = isWin ? (winKind === 'ron' ? 'is-ron' : 'is-tsumo') : `is-${kind}`;
    slot.innerHTML = `
      ${isWin && this.appearancePrefs.mode !== '3d' ? `<canvas class="mcr-2d-hora-canvas" id="mcr-2d-hora-canvas"></canvas>` : ''}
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
    if (isWin && this.appearancePrefs.mode !== '3d') {
      const cv = slot.querySelector<HTMLCanvasElement>('#mcr-2d-hora-canvas');
      if (cv) {
        // Wait 1 frame so the freshly rendered winning tile DOM element is measurable!
        requestAnimationFrame(() => {
          if (cv.isConnected) this.animate2dWallBounceHora(cv, pos, winKind ?? 'tsumo');
        });
      }
    }
    if (this.callShoutTimer) clearTimeout(this.callShoutTimer);
    this.callShoutTimer = setTimeout(() => {
      if (this.callShoutSeq === seq) {
        const cur = this.fxPortalHost?.querySelector<HTMLElement>('#mcr-fx-shout-slot');
        if (cur) cur.innerHTML = '';
      }
    }, isWin ? 1850 : 940);
  }

  /** 2D Mode Winning-Tile-Originated Wall-Bouncing Pond-Ripple + Crisp Vertical Z-Axis Pillar Hora FX */
  private animate2dWallBounceHora(
    canvas: HTMLCanvasElement,
    pos: 'bottom' | 'right' | 'top' | 'left',
    kind: 'tsumo' | 'ron',
  ): void {
    const rotated = isOnlineForcedLandscapeActive();
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(240, canvas.clientWidth || (rotated ? rect.height : rect.width) || 640);
    const h = Math.max(200, canvas.clientHeight || (rotated ? rect.width : rect.height) || 480);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let ox = pos === 'left' ? w * 0.26 : pos === 'right' ? w * 0.74 : w * 0.5;
    let oy = pos === 'top' ? h * 0.22 : pos === 'bottom' ? h * 0.78 : h * 0.45;

    // Anchor directly to the exact winning tile DOM rect when present!
    const tileEl =
      kind === 'ron'
        ? this.container.querySelector<HTMLElement>('[data-ron-win-tile="1"], .rv-river-row .mj-tile.rv.is-last-discard')
        : pos === 'bottom'
          ? this.container.querySelector<HTMLElement>('.self-hand-strip .hand-tile-btn:last-child')
          : this.container.querySelector<HTMLElement>('[data-tsumo-win-tile="1"]');
    if (tileEl) {
      const tr = tileEl.getBoundingClientRect();
      if (tr.width > 0 && tr.height > 0) {
        if (rotated) {
          ox = Math.max(18, Math.min(w - 18, tr.top + tr.height * 0.5 - rect.top));
          oy = Math.max(18, Math.min(h - 16, rect.right - (tr.left + tr.width * 0.5)));
        } else {
          ox = Math.max(18, Math.min(w - 18, tr.left + tr.width * 0.5 - rect.left));
          oy = Math.max(18, Math.min(h - 16, tr.top + tr.height * 0.5 - rect.top));
        }
      }
    }

    const startedAt = performance.now();
    const isRon = kind === 'ron';
    const maxR = Math.hypot(w, h) * 0.94;
    const ringDefs = isRon
      ? [
          { del: 0, dur: 1320, col: '239, 68, 68', bounce: '251, 146, 60', lw: 3.4 },
          { del: 95, dur: 1240, col: '251, 146, 60', bounce: '253, 224, 71', lw: 2.6 },
          { del: 190, dur: 1160, col: '253, 224, 71', bounce: '254, 215, 170', lw: 2.0 },
        ]
      : [
          { del: 0, dur: 1360, col: '56, 189, 248', bounce: '186, 230, 253', lw: 3.4 },
          { del: 85, dur: 1280, col: '251, 191, 36', bounce: '254, 240, 138', lw: 2.6 },
          { del: 175, dur: 1200, col: '125, 211, 252', bounce: '224, 242, 254', lw: 2.0 },
        ];

    const step = () => {
      if (!canvas.isConnected) return;
      const elapsed = performance.now() - startedAt;
      if (elapsed >= 1650) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        return;
      }
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const strokeCircle = (cx: number, cy: number, r: number, col: string, alpha: number, lw: number) => {
        if (alpha <= 0.01) return;
        ctx.strokeStyle = `rgba(${col}, ${alpha.toFixed(3)})`;
        ctx.lineWidth = lw;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.stroke();
      };

      for (const rd of ringDefs) {
        const rp = (elapsed - rd.del) / rd.dur;
        if (rp <= 0 || rp >= 1) continue;
        const ease = 1 - Math.pow(1 - rp, 1.85);
        const rad = 14 + ease * maxR;
        const baseA = Math.pow(1 - rp, 1.25);
        strokeCircle(ox, oy, rad, rd.col, baseA * 0.9, rd.lw);
        // Mirror reflections off all 4 stage walls
        if (rad > ox) strokeCircle(-ox, oy, rad, rd.bounce, baseA * 0.62, rd.lw * 0.85);
        if (rad > w - ox) strokeCircle(2 * w - ox, oy, rad, rd.bounce, baseA * 0.62, rd.lw * 0.85);
        if (rad > oy) strokeCircle(ox, -oy, rad, rd.bounce, baseA * 0.62, rd.lw * 0.85);
        if (rad > h - oy) strokeCircle(ox, 2 * h - oy, rad, rd.bounce, baseA * 0.62, rd.lw * 0.85);
      }

      // Crisp upward Z-axis vertical aura pillar + rising streaks anchored directly on the winning tile
      const bp = elapsed / 1020;
      if (bp > 0 && bp < 1) {
        const bAlpha = bp < 0.14 ? bp / 0.14 : Math.pow(1 - (bp - 0.14) / 0.86, 1.45);
        const beamH = Math.min(h * 0.62, 180 + bp * 95);
        const hw = 18 + bp * 10;
        const grad = ctx.createLinearGradient(ox, oy, ox, oy - beamH);
        grad.addColorStop(0, isRon ? `rgba(239, 68, 68, ${(bAlpha * 0.72).toFixed(3)})` : `rgba(56, 189, 248, ${(bAlpha * 0.7).toFixed(3)})`);
        grad.addColorStop(0.45, `rgba(253, 224, 71, ${(bAlpha * 0.42).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
        ctx.fillStyle = grad;
        ctx.fillRect(ox - hw, oy - beamH, hw * 2, beamH);

        const coreGrad = ctx.createLinearGradient(ox, oy, ox, oy - beamH * 0.85);
        coreGrad.addColorStop(0, `rgba(255, 255, 255, ${(bAlpha * 0.92).toFixed(3)})`);
        coreGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
        ctx.fillStyle = coreGrad;
        ctx.fillRect(ox - 4, oy - beamH * 0.85, 8, beamH * 0.85);
      }

      const streakCol = isRon ? '254, 215, 170' : '186, 230, 253';
      for (let i = 0; i < 6; i++) {
        const sp = (elapsed - i * 55) / 820;
        if (sp <= 0 || sp >= 1) continue;
        const sx = ox + (i - 2.5) * 14;
        const headY = oy - (1 - Math.pow(1 - sp, 2.0)) * (135 + (i % 2) * 45);
        const tailY = Math.min(oy, headY + 38);
        const sa = (sp < 0.16 ? sp / 0.16 : Math.pow(1 - (sp - 0.16) / 0.84, 1.4)) * 0.82;
        const sg = ctx.createLinearGradient(sx, tailY, sx, headY);
        sg.addColorStop(0, `rgba(${streakCol}, 0)`);
        sg.addColorStop(1, `rgba(255, 255, 255, ${sa.toFixed(3)})`);
        ctx.strokeStyle = sg;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(sx, tailY);
        ctx.lineTo(sx, headY);
        ctx.stroke();
      }

      ctx.restore();
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);

    // 2D Ron Claim Tile Flight: physically carry the winning tile from loser's river -> winner's hand!
    const winTileId = this.lastSnap?.settlement?.winningTile;
    if (isRon && winTileId !== undefined && winTileId >= 0) {
      const targetEl =
        pos === 'bottom'
          ? this.container.querySelector<HTMLElement>('.self-hand-strip .hand-tile-btn:last-child')
          : this.container.querySelector<HTMLElement>('[data-tsumo-win-tile="1"]');
      const slot = this.fxPortalHost?.querySelector<HTMLElement>('#mcr-fx-shout-slot');
      if (slot && targetEl) {
        const tr = targetEl.getBoundingClientRect();
        const tx = Math.max(20, Math.min(w - 20, tr.left + tr.width * 0.5 - rect.left));
        const ty = Math.max(20, Math.min(h - 20, tr.top + tr.height * 0.5 - rect.top));
        const flyer = document.createElement('div');
        flyer.className = 'mcr-2d-ron-flight';
        flyer.innerHTML = renderTileSvg(winTileId, 'ml', 'is-win-tile');
        flyer.style.left = `${ox}px`;
        flyer.style.top = `${oy}px`;
        flyer.style.setProperty('--rf-dx', `${tx - ox}px`);
        flyer.style.setProperty('--rf-dy', `${ty - oy}px`);
        slot.appendChild(flyer);
        setTimeout(() => flyer.remove(), 760);
      }
    }
  }

  private startSettlementYakuReveal(snap: McrTableSnapshot): void {
    const s = snap.settlement;
    if (!s || s.kind !== 'hu' || !s.scoreResult) return;
    const winnerSeat = s.winnerSeat !== undefined ? snap.seats[s.winnerSeat] : null;
    if (!winnerSeat) return;

    const yakus = s.scoreResult.yakus;
    const hasFlower = (s.flowerCount ?? 0) > 0;
    const revealYakuIds: Yaku[] = yakus.map((y) => y.yaku);
    const itemScores: number[] = yakus.map((y) => y.score);
    if (hasFlower) {
      revealYakuIds.push(Yaku.FlowerTiles);
      itemScores.push(s.flowerCount ?? 0);
    }

    const roundKey = this.getHuSettlementKey(snap);
    this.settleRevealRoundKey = roundKey;
    this.settleItemScores = itemScores;
    this.settleRevealedCount = 0;
    this.settleScoreTickedCount = 0;
    this.settleSpeakingIdx = -1;
    this.settleRevealDone = false;
    this.settleRowDurations.clear();
    this.applySettlementRevealDom();

    void playAudio.playYakuRevealSequence(winnerSeat.voiceId, revealYakuIds, {
      onItemStart: (idx, _yaku, speakMs) => {
        if (this.settleRevealRoundKey !== roundKey || this.settleRevealDone) return;
        this.settleRowDurations.set(idx, speakMs);
        this.settleRevealedCount = Math.max(this.settleRevealedCount, idx + 1);
        this.settleSpeakingIdx = idx;
        this.applySettlementRevealDom();
        // Snap total score & high-tier chime right as the kinetic whip line strikes the badge (~185ms)!
        setTimeout(() => {
          if (this.settleRevealRoundKey !== roundKey || this.settleRevealDone) return;
          if (this.settleScoreTickedCount < idx + 1) {
            this.settleScoreTickedCount = idx + 1;
            const pts = this.settleItemScores[idx] ?? 0;
            if (pts >= 16) playAudio.playYakuTierAccent(pts);
            this.applySettlementRevealDom();
          }
        }, 185);
      },
      onItemFinish: (idx) => {
        if (this.settleRevealRoundKey !== roundKey || this.settleRevealDone) return;
        if (this.settleScoreTickedCount < idx + 1) {
          this.settleScoreTickedCount = idx + 1;
          this.applySettlementRevealDom();
        }
      },
      onComplete: () => {
        if (this.settleRevealRoundKey !== roundKey) return;
        this.settleRevealedCount = revealYakuIds.length;
        this.settleScoreTickedCount = revealYakuIds.length;
        this.settleSpeakingIdx = -1;
        this.settleRevealDone = true;
        this.applySettlementRevealDom(true);
      },
    });
  }

  private finishSettlementRevealImmediately(): void {
    if (this.settleRevealDone) return;
    playAudio.stopYakuSequence();
    this.settleRevealedCount = this.settleItemScores.length;
    this.settleScoreTickedCount = this.settleItemScores.length;
    this.settleSpeakingIdx = -1;
    this.settleRevealDone = true;
    const grid = this.container.querySelector<HTMLElement>('#settle-yaku-grid');
    if (grid) grid.classList.add('is-instant');
    this.applySettlementRevealDom(true);
  }

  private applySettlementRevealDom(finalPop = false): void {
    const grid = this.container.querySelector<HTMLElement>('#settle-yaku-grid');
    if (!grid) return;
    const rows = grid.querySelectorAll<HTMLElement>('.settle-yaku-row');
    let running = 0;
    rows.forEach((row, idx) => {
      const revealed = this.settleRevealDone || idx < this.settleRevealedCount;
      const speaking = !this.settleRevealDone && idx === this.settleSpeakingIdx;
      const scored = this.settleRevealDone || idx < this.settleScoreTickedCount;
      const durMs = this.settleRowDurations.get(idx);
      if (durMs !== undefined) {
        row.style.setProperty('--sy-dur', `${durMs}ms`);
      }
      row.classList.toggle('is-hidden', !revealed);
      row.classList.toggle('is-revealed', revealed);
      row.classList.toggle('is-speaking', speaking);
      row.classList.toggle('is-scored', scored);
      if (scored) running += this.settleItemScores[idx] ?? Number(row.dataset.pts ?? 0);
    });
    const totalEl = this.container.querySelector<HTMLElement>('#settle-running-pts');
    if (totalEl) {
      const finalPts = Number(totalEl.dataset.finalPts ?? running);
      const nextText = String(this.settleRevealDone ? finalPts : running);
      const changed = totalEl.textContent !== nextText;
      totalEl.textContent = nextText;
      const wrap = totalEl.closest<HTMLElement>('.sw-total');
      if (wrap) {
        if (changed && !this.settleRevealDone) {
          wrap.classList.remove('is-tick');
          void wrap.offsetWidth;
          wrap.classList.add('is-tick');
        }
        wrap.classList.toggle('is-final-pop', finalPop || this.settleRevealDone);
      }
      if (finalPop) {
        playAudio.playScoreConfirm(finalPts >= 16);
      }
    }
    const confirmBurst = this.container.querySelector<HTMLElement>('#settle-confirm-burst');
    if (confirmBurst) {
      confirmBurst.classList.toggle('is-fired', finalPop);
    }
    const payEl = this.container.querySelector<HTMLElement>('#settle-pay-badge');
    if (payEl) {
      payEl.classList.toggle('is-visible', this.settleRevealDone);
      payEl.classList.toggle('is-pop', finalPop);
    }
    const isMatchEnd = this.lastSnap?.phase === 'match_end';
    const scoreRows = this.container.querySelectorAll<HTMLElement>('.settle-score-row');
    if (this.rankFirstSlamTimer) {
      clearTimeout(this.rankFirstSlamTimer);
      this.rankFirstSlamTimer = null;
    }
    scoreRows.forEach((sr, idx) => {
      let delayMs = 0;
      if (finalPop) {
        if (isMatchEnd) {
          // Dramatic suspense cascade: 4위 -> 3위 -> 2위 -> 1위 SLAM!!
          delayMs = idx === 0 ? 1040 : 520 + (3 - idx) * 125;
        } else {
          delayMs = 540 + idx * 90;
        }
      }
      sr.style.setProperty('--sr-delay', `${delayMs}ms`);
      sr.classList.toggle('is-hidden', !this.settleRevealDone);
      sr.classList.toggle('is-revealed', this.settleRevealDone);
      sr.classList.toggle('is-first-slam', Boolean(finalPop && isMatchEnd && idx === 0));
    });
    if (finalPop && isMatchEnd) {
      this.rankFirstSlamTimer = setTimeout(() => {
        this.rankFirstSlamTimer = null;
        playAudio.playRankFirstSlam();
      }, 1040);
    }
    const skipBtn = this.container.querySelector<HTMLElement>('#settle-skip-reveal');
    if (skipBtn) skipBtn.hidden = this.settleRevealDone;
  }

  private renderTenpaiTooltipHtml(snap: McrTableSnapshot): string {
    if (!this.lobbyPrefs.showTenpaiAssist) return '';
    const selfSeat = snap.seats[snap.viewerSeat];
    const hand = this.manualHand.length > 0 ? this.manualHand : (selfSeat.hand ?? []);

    const inspectTile =
      this.hoveredTileId ??
      (this.selectedTileIdx !== null ? hand[this.selectedTileIdx] ?? null : null);

    if (inspectTile !== null && snap.discardTenpaiMap.has(inspectTile)) {
      const opt = snap.discardTenpaiMap.get(inspectTile)!;
      return `
        <div class="mcr-tenpai-box">
          <div class="tp-head">
            <span><b>${esc(tileNameKo(inspectTile))}</b> 타패 시 텐파이</span>
            <span class="tp-rem">잔여 ${opt.totalRemaining}매</span>
          </div>
          <div class="tp-waits">
            ${opt.waits
              .map((w) => {
                const ok = w.canTsumoHu || w.canRonHu;
                const topYaku = w.tsumoScore.yakus[0]
                  ? YAKU_INFO_MAP.get(w.tsumoScore.yakus[0].yaku)?.nameKo ?? ''
                  : '';
                return `
                  <div class="tp-wait-chip ${ok ? 'is-ok' : 'is-under'}">
                    ${renderTileSvg(w.tile, 'sm')}
                    <div class="tp-wait-meta">
                      <div><b>쯔모 ${w.tsumoScore.totalScore}점</b> / 론 ${w.ronScore.totalScore}점</div>
                      <div class="tp-wait-sub">${ok ? esc(topYaku || '최소 8점 충족') : '최소 8점 미만'} · ${w.remaining}매</div>
                    </div>
                  </div>`;
              })
              .join('')}
          </div>
        </div>
      `;
    }

    if (this.waitPopPinned && snap.currentTenpaiWaits.length > 0) {
      return `
        <div class="mcr-tenpai-box is-waiting">
          <div class="tp-head">
            <span>현재 텐파이 대기패</span>
            <span class="tp-rem">잔여 ${snap.currentTenpaiWaits.reduce((s, w) => s + w.remaining, 0)}매</span>
          </div>
          <div class="tp-waits">
            ${snap.currentTenpaiWaits
              .map((w) => {
                const ok = w.canTsumoHu || w.canRonHu;
                const topYaku = w.tsumoScore.yakus[0]
                  ? YAKU_INFO_MAP.get(w.tsumoScore.yakus[0].yaku)?.nameKo ?? ''
                  : '';
                return `
                  <div class="tp-wait-chip ${ok ? 'is-ok' : 'is-under'}">
                    ${renderTileSvg(w.tile, 'sm')}
                    <div class="tp-wait-meta">
                      <div>쯔모 <b>${w.tsumoScore.totalScore}</b> / 론 <b>${w.ronScore.totalScore}</b></div>
                      <div class="tp-wait-sub">${ok ? esc(topYaku || '8점 충족') : '8점 미만'} · ${w.remaining}매</div>
                    </div>
                  </div>`;
              })
              .join('')}
          </div>
        </div>
      `;
    }
    return '';
  }

  private renderActionDockHtml(snap: McrTableSnapshot): string {
    const legal = snap.viewerLegalActions;
    if (legal.length === 0) return '';
    // 후로 끄기 ON이면 후로 선택지를 아예 표시하지 않음 · 자동 화료 ON + 화료 가능 시 즉시 화료
    if (this.shouldAutoSkipNoCall(snap) || this.getAutoHuAction(snap) !== null) return '';

    const hu = legal.find((a) => a.type === 'hu');
    const flower = legal.find((a) => a.type === 'flower');
    const pon = legal.find((a) => a.type === 'pon');
    const daimin = legal.find((a) => a.type === 'daiminkan');
    const ankan = legal.find((a) => a.type === 'ankan');
    const shomin = legal.find((a) => a.type === 'shominkan');
    const chis = legal.filter((a) => a.type === 'chi');
    const skip = legal.find((a) => a.type === 'skip');

    const hasSpecial = hu || flower || pon || daimin || ankan || shomin || chis.length > 0 || skip;
    if (!hasSpecial) return '';

    const selfSeat = snap.seats[snap.viewerSeat];
    const showAiProbs = this.lobbyPrefs.aiCoachMode === 'always' && snap.coachHints && snap.coachHints.length > 0;
    const probTagFor = (type: McrLegalAction['type']): string => {
      if (!showAiProbs || !snap.coachHints) return '';
      const sum = snap.coachHints
        .filter((c) => c.action.type === type)
        .reduce((acc, c) => acc + c.prob, 0);
      const pct = Math.round(sum * 100);
      return pct >= 1 ? `<small class="act-ai-pct">${pct}%</small>` : '';
    };

    const btns: string[] = [];
    if (hu) {
      const fan = hu.huScore?.totalScore ?? 8;
      const fl = selfSeat.flowers.length;
      btns.push(
        `<button class="act-btn act-hu" data-act="hu">후 <span>${fan}점${fl ? ` +${fl}` : ''}</span></button>`,
      );
    }
    if (flower) {
      btns.push(
        `<button class="act-btn act-flower" data-act="flower">보화 ${esc(tileNameKo(flower.tile ?? 34))}</button>`,
      );
    }
    if (daimin) btns.push(`<button class="act-btn act-kan" data-act="daiminkan">대명깡 ${probTagFor('daiminkan')}</button>`);
    if (ankan) btns.push(`<button class="act-btn act-kan" data-act="ankan">안깡 ${esc(tileNameKo(ankan.tile ?? 0))} ${probTagFor('ankan')}</button>`);
    if (shomin) btns.push(`<button class="act-btn act-kan" data-act="shominkan">가깡 ${esc(tileNameKo(shomin.tile ?? 0))} ${probTagFor('shominkan')}</button>`);
    if (pon) btns.push(`<button class="act-btn act-pon" data-act="pon">퐁 ${probTagFor('pon')}</button>`);
    if (chis.length === 1) {
      const [c1, c2] = chis[0].consume!;
      btns.push(
        `<button class="act-btn act-chi" data-act="chi" data-chi-idx="0">치 ${esc(tileNameKo(c1))}·${esc(tileNameKo(c2))} ${probTagFor('chi')}</button>`,
      );
    } else if (chis.length > 1) {
      btns.push(`<button class="act-btn act-chi" data-act="chi-open">치 ${chis.length}종 ${probTagFor('chi')}</button>`);
    }
    if (skip) btns.push(`<button class="act-btn act-skip" data-act="skip">패스 ${probTagFor('skip')}</button>`);

    const chiPickerHtml =
      this.showChiPicker && chis.length > 1
        ? `<div class="mcr-chi-picker">
            ${chis
              .map(
                (c, i) => `
              <button class="chi-opt-btn" data-act="chi" data-chi-idx="${i}">
                ${renderTileSvg(c.consume![0], 'sm')}
                ${renderTileSvg(c.consume![1], 'sm')}
              </button>`,
              )
              .join('')}
          </div>`
        : '';

    return `<div class="mcr-action-dock">${chiPickerHtml}<div class="mcr-action-row">${btns.join('')}</div></div>`;
  }

  private getViewportOrientationBucket(): 'mobile_portrait' | 'mobile_landscape' | 'desktop' {
    if (typeof window === 'undefined') return 'desktop';
    if (isOnlineForcedLandscapeActive()) return 'mobile_landscape';
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (w <= 760 && h > w) return 'mobile_portrait';
    if (h <= 560 && w >= h) return 'mobile_landscape';
    return 'desktop';
  }

  private isPanelOpenForCurrentViewport(): boolean {
    const bucket = this.getViewportOrientationBucket();
    if (bucket === 'mobile_portrait') return this.portraitPanelOpen;
    if (bucket === 'mobile_landscape') return this.landscapePanelOpen;
    return this.lobbyPrefs.tableUiLayout === 'sidebar';
  }

  private renderCoachBarHtml(_snap: McrTableSnapshot): string {
    // Hand-top probability bars (and side/bottom AI panel) already display live recommendations cleanly.
    return '';
  }

  private renderAfterDiscardPortalHtml(): string {
    // Rendered in persistent `this.afterPortalHost` outside `this.container` so opponent turns never re-animate it!
    return '';
  }

  private renderYakuRoadmapHtml(snap: McrTableSnapshot): string {
    if (snap.isSpectator || (snap.sessionKind === 'remote_ws' && !snap.allowAiAssist)) return '';
    if (!this.lobbyPrefs.showYakuRoadmap || snap.phase === 'round_end' || snap.phase === 'match_end') return '';
    const selfSeat = snap.seats[snap.viewerSeat];
    const hand = selfSeat.hand ?? [];
    if (hand.length < 2) return '';
    const pot = analyzeHandYakuPotential(hand, selfSeat.melds, snap.roundWind, snap.viewerSeat);
    if (pot.routes.length === 0 && !pot.specialAlert) return '';

    return `
      <div class="mcr-yaku-roadmap">
        <span class="yr-tag">목표 역</span>
        ${pot.routes
          .map(
            (r) =>
              `<span class="yr-chip is-${r.tone}" title="${esc(r.summary)}"><b>${esc(r.nameKo)}</b> <small>${r.points}점</small></span>`,
          )
          .join('')}
        ${pot.specialAlert ? `<span class="yr-chip is-alert">${esc(pot.specialAlert)}</span>` : ''}
        <button type="button" class="yr-hide-btn" id="yr-hide-btn" title="목표 역 어시스트 끄기 (상단 '목표 역' 버튼으로 다시 켤 수 있어요)" aria-label="목표 역 끄기">×</button>
      </div>
    `;
  }

  private renderLeftAutoDockHtml(aiAssistAllowed = true, isSpectator = false): string {
    if (isSpectator) return '';
    const aiMode = aiAssistAllowed ? this.lobbyPrefs.aiCoachMode : 'off';
    const aiShort = aiMode === 'always' ? 'AI상시' : aiMode === 'after' ? 'AI직후' : 'AI꺼짐';
    const aiFull = aiMode === 'always' ? 'AI 항상 보기' : aiMode === 'after' ? 'AI 버린 직후' : 'AI 끄기';

    return `
      <div class="mcr-3d-left-dock ${this.dockExpanded ? 'is-expanded' : ''}" role="toolbar" aria-label="편의 어시스트 툴바">
        <button type="button" class="dock-btn ${this.lobbyPrefs.autoSort ? 'is-on' : ''}" id="dock-auto-sort" title="자동 정리 · 끄면 손패를 드래그해 부드럽게 리패해요">
          <span class="dk-k">정</span><span class="dk-short">정리</span><span class="dk-l">자동 정리</span>
        </button>
        <button type="button" class="dock-btn ${this.lobbyPrefs.autoHuForHuman ? 'is-on' : ''}" id="dock-auto-hu" title="최소 8점 충족 시 자동 화료">
          <span class="dk-k">화</span><span class="dk-short">화료</span><span class="dk-l">자동 화료</span>
        </button>
        <button type="button" class="dock-btn ${this.lobbyPrefs.noCallForHuman ? 'is-on' : ''}" id="dock-no-call" title="치·퐁·깡 자동 패스">
          <span class="dk-k">후</span><span class="dk-short">후로끔</span><span class="dk-l">후로 끄기</span>
        </button>
        ${
          aiAssistAllowed
            ? `<button type="button" class="dock-btn ${aiMode !== 'off' ? 'is-on' : ''} ${aiMode === 'after' ? 'is-after' : ''}" id="dock-ai-mode" title="실시간 AI 전환 (단축키 A: OFF → 직후 → 항상)">
                <span class="dk-k">AI</span><span class="dk-short">${aiShort}</span><span class="dk-l">${aiFull}</span>
              </button>`
            : ''
        }
        <div class="dock-extra-drawer" aria-hidden="${!this.dockExpanded}">
          <div class="dock-extra-inner">
            <button type="button" class="dock-btn ${this.lobbyPrefs.autoFlowerForHuman ? 'is-on' : ''}" id="dock-auto-fl" title="화패 자동 교체">
              <span class="dk-k">보</span><span class="dk-short">보화</span><span class="dk-l">자동 보화</span>
            </button>
            <button type="button" class="dock-btn ${this.lobbyPrefs.showTenpaiAssist ? 'is-on' : ''}" id="dock-assist" title="바닥 동일패 · 대기패 점수 안내">
              <span class="dk-k">텐</span><span class="dk-short">텐파이</span><span class="dk-l">텐파이 안내</span>
            </button>
            ${
              aiAssistAllowed
                ? `<button type="button" class="dock-btn ${this.lobbyPrefs.showYakuRoadmap ? 'is-on' : ''}" id="dock-roadmap" title="목표 역 어시스트 ON/OFF">
                    <span class="dk-k">역</span><span class="dk-short">목표역</span><span class="dk-l">목표 역</span>
                  </button>`
                : ''
            }
          </div>
        </div>
        <button type="button" class="dock-toggle" id="dock-toggle" title="${this.dockExpanded ? '접기' : '편의 옵션 더 보기 (보·텐·역)'}">
          <span class="rv-dk-desk-ico">${this.dockExpanded ? '◀' : '▶'}</span>
          <span class="rv-dk-mob-ico">${this.dockExpanded ? '✕ 닫기' : '⚙ 편의'}</span>
        </button>
        ${aiAssistAllowed ? `<span class="dk-ai-mini" aria-hidden="true">${aiShort}</span>` : ''}
      </div>
    `;
  }

  private renderSettlementModalHtml(snap: McrTableSnapshot): string {
    const s = snap.settlement;
    if (!s || (snap.phase !== 'round_end' && snap.phase !== 'match_end')) return '';
    if (this.settlementDelayActive) return '';

    const isMatchEnd = snap.phase === 'match_end';
    const winnerSeat = s.winnerSeat !== undefined ? snap.seats[s.winnerSeat] : null;
    const loserSeat = s.loserSeat !== undefined ? snap.seats[s.loserSeat] : null;

    let bodyHtml = '';
    const isHu = s.kind === 'hu' && winnerSeat && s.scoreResult;
    const huTone = isHu ? (s.isTsumo ? 'is-tsumo' : 'is-ron') : '';
    if (isHu && winnerSeat && s.scoreResult) {
      // Place the single winning tile cleanly at the VERY END of the entire hand (after concealed tiles & melds)!
      const orderedWin = orderWinningHandForDisplay(s.revealedHands[s.winnerSeat!], s.winningTile);
      const baseWinTiles = orderedWin.base.map((t) => renderTileSvg(t, 'ml')).join('');
      const winTileEndHtml =
        orderedWin.winTile !== null
          ? `<div class="settle-win-slot" title="${s.isTsumo ? '쯔모 화료패' : '론 화료패'}">${renderTileSvg(orderedWin.winTile, 'ml', 'is-win-tile is-win-gap')}</div>`
          : '';
      // Authentic paipu-review meld blocks (sideways called tile, stacked shominkan, revealed ankan!)
      const winMelds = s.revealedMelds[s.winnerSeat!]
        .map((m) =>
          renderMeldBlockHtml(m, s.winnerSeat!, 'ml', {
            revealed: true,
            animateAnkanReveal: true,
          }),
        )
        .join('');
      const winFlowers = s.revealedFlowers[s.winnerSeat!]
        .map((f) => renderTileSvg(f, 'fl', 'is-flower'))
        .join('');

      const yakusHtml = s.scoreResult.yakus
        .map((y, idx) => {
          const info = YAKU_INFO_MAP.get(y.yaku);
          const tier = getYakuScoreTier(y.score);
          const revealed = this.settleRevealDone || idx < this.settleRevealedCount;
          const speaking = !this.settleRevealDone && idx === this.settleSpeakingIdx;
          const scored = this.settleRevealDone || idx < this.settleScoreTickedCount;
          const durMs = this.settleRowDurations.get(idx);
          const cls = [
            `tier-${tier}`,
            revealed ? 'is-revealed' : 'is-hidden',
            speaking ? 'is-speaking' : '',
            scored ? 'is-scored' : '',
          ]
            .filter(Boolean)
            .join(' ');
          return `
            <div class="settle-yaku-row ${cls}" data-yidx="${idx}" data-pts="${y.score}"${durMs !== undefined ? ` style="--sy-dur:${durMs}ms"` : ''}>
              <span class="sy-ripple-node" aria-hidden="true"><span class="sy-ring"></span><span class="sy-dot"></span></span>
              <span class="sy-name">
                <strong>${esc(info?.nameKo ?? String(y.yaku))}</strong>
                <small>${esc(info?.nameZh ?? '')}</small>${y.count > 1 ? ` <em class="sy-mult">×${y.count}</em>` : ''}
              </span>
              <span class="sy-leader" aria-hidden="true">
                <span class="sy-leader-track"></span>
                <span class="sy-leader-fill"></span>
              </span>
              <span class="sy-pts">${y.score}점</span>
            </div>`;
        })
        .join('');

      const flowerIdx = s.scoreResult.yakus.length;
      const flowerRevealed = this.settleRevealDone || flowerIdx < this.settleRevealedCount;
      const flowerSpeaking = !this.settleRevealDone && flowerIdx === this.settleSpeakingIdx;
      const flowerScored = this.settleRevealDone || flowerIdx < this.settleScoreTickedCount;
      const flowerDurMs = this.settleRowDurations.get(flowerIdx);
      const flowerCls = [
        'is-flower',
        flowerRevealed ? 'is-revealed' : 'is-hidden',
        flowerSpeaking ? 'is-speaking' : '',
        flowerScored ? 'is-scored' : '',
      ]
        .filter(Boolean)
        .join(' ');
      const flowerRow =
        (s.flowerCount ?? 0) > 0
          ? `<div class="settle-yaku-row ${flowerCls}" data-yidx="${flowerIdx}" data-pts="${s.flowerCount}"${flowerDurMs !== undefined ? ` style="--sy-dur:${flowerDurMs}ms"` : ''}>
              <span class="sy-ripple-node" aria-hidden="true"><span class="sy-ring"></span><span class="sy-dot"></span></span>
              <span class="sy-name">
                <strong>화패</strong> <small>花牌</small> <span class="sy-flower-cnt"><img class="mcr-flower-ico" src="/brand/flower-icon-red.png" alt="화패" />×${s.flowerCount}</span>
              </span>
              <span class="sy-leader" aria-hidden="true">
                <span class="sy-leader-track"></span>
                <span class="sy-leader-fill"></span>
              </span>
              <span class="sy-pts">+${s.flowerCount}점</span>
            </div>`
          : '';

      const winTypeText = s.isRobbingKong
        ? `창공화 · 방총 ${esc(loserSeat?.name)}`
        : s.isTsumo
          ? '쯔모 화료'
          : `론 화료 · 방총 ${esc(loserSeat?.name)}`;

      const initPts = this.settleRevealDone
        ? (s.totalPointsWithFlowers ?? 0)
        : this.settleItemScores.slice(0, this.settleScoreTickedCount).reduce((a, b) => a + b, 0);
      const totalPtsAll = s.totalPointsWithFlowers ?? 0;
      const payUnit = totalPtsAll + 8;
      const payLabel = s.isTsumo ? `${payUnit} ALL` : `8 - ${payUnit}`;
      const payTitle = s.isTsumo
        ? `타가 전원 각 ${payUnit}점 지급 (총 +${payUnit * 3}점)`
        : `타가 각 8점 · 방총자 ${payUnit}점 지급 (총 +${payUnit + 16}점)`;

      bodyHtml = `
        <div class="settle-winner-banner ${huTone}">
          <div class="settle-pond-ripples ${huTone}" aria-hidden="true">
            <span class="sp-ring r1"></span>
            <span class="sp-ring r2"></span>
            <span class="sp-ring r3"></span>
          </div>
          <div class="sw-title">
            <span class="sw-kind-chip ${huTone}">${s.isTsumo ? '쯔모' : '론'}</span>
            <span class="sw-player-inline"><span class="sw-seat-ko">${WIND_NAMES_KO[winnerSeat.seat]}가</span>${renderAiBadgeHtml(winnerSeat.isHuman)}<b>${esc(winnerSeat.name)}</b><span class="sw-sep">·</span><span>${winTypeText}</span></span>
          </div>
          <div class="sw-total-col">
            <div class="sw-confirm-burst ${huTone}" id="settle-confirm-burst" aria-hidden="true">
              <span class="cb-ring r1"></span>
              <span class="cb-ring r2"></span>
            </div>
            <div class="sw-total ${this.settleRevealDone ? 'is-final-pop' : ''}">
              <b id="settle-running-pts" data-final-pts="${totalPtsAll}">${initPts}</b><span>점</span>
            </div>
            <span class="sw-pay-badge ${huTone} ${this.settleRevealDone ? 'is-visible' : ''}" id="settle-pay-badge" title="${esc(payTitle)}">${esc(payLabel)}</span>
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
          <button type="button" class="mp-link-btn sy-skip-btn" id="settle-skip-reveal" ${this.settleRevealDone ? 'hidden' : ''}>모두 바로 보기</button>
        </div>
        <div class="settle-yaku-grid ${this.settleRevealDone ? 'is-instant' : ''}" id="settle-yaku-grid" title="클릭하면 모든 역을 바로 표시해요">
          ${yakusHtml}
          ${flowerRow}
        </div>
      `;
    } else {
      const lastDiscarderSeat =
        snap.lastDiscarder !== null ? snap.seats[snap.lastDiscarder] : null;
      const lastDiscardHtml =
        lastDiscarderSeat && snap.lastDiscardedTile !== null
          ? `<div class="settle-draw-last-discard">
               <div class="sdld-meta">
                 <span class="sdld-tag">마지막 타패</span>
                 <span class="sdld-who">${WIND_NAMES_KO[lastDiscarderSeat.seat]}가 <b>${esc(lastDiscarderSeat.name)}</b></span>
               </div>
               <div class="sdld-tile">${renderTileSvg(snap.lastDiscardedTile, 'sm')}</div>
             </div>`
          : '';
      bodyHtml = `
        <div class="settle-draw-banner">
          <div class="sdb-main">
            <h3>황패 · 유국</h3>
            <p>패산이 모두 소진되어 점수 변동 없이 다음 국으로 넘어가요.</p>
          </div>
          ${lastDiscardHtml}
        </div>
      `;
    }

    const showFinalStandingsPage = isMatchEnd && this.settleModalPage === 'standings';
    const crownSvg = `<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style="vertical-align:-1px;margin-right:3px"><path d="M2 18h20l-2-11-5 4-3-6-3 6-5-4-2 11zm2 2h16v2H4v-2z"/></svg>`;

    const onlineRcMap = new Map(
      (snap.onlineSettlement?.ratingChanges ?? []).map((rc) => [rc.playerIdx, rc]),
    );

    // 1. Dedicated Final Standings Modal (separated cleanly from the round winning-hand modal!)
    if (showFinalStandingsPage) {
      const standRows = snap.seats
        .map((st) => ({
          st,
          delta: s.scoreDeltas[st.playerIdx],
          after: s.scoresAfter[st.playerIdx],
        }))
        .sort((a, b) => b.after - a.after);

      const mpLadder = [4, 2, 1, 0];
      const matchMpByPlayerIdx = new Map<number, number>();
      for (const r of standRows) {
        const rc = onlineRcMap.get(r.st.playerIdx);
        if (rc?.tablePoints !== undefined) {
          matchMpByPlayerIdx.set(r.st.playerIdx, rc.tablePoints);
        } else {
          let better = 0;
          let equal = 0;
          for (const o of standRows) {
            if (o.after > r.after) better++;
            else if (o.after === r.after) equal++;
          }
          let sum = 0;
          for (let pos = better; pos < better + equal; pos++) sum += mpLadder[pos] ?? 0;
          matchMpByPlayerIdx.set(r.st.playerIdx, Math.round((sum / Math.max(1, equal)) * 100) / 100);
        }
      }

      const finalRowsHtml = standRows
        .map((r, i) => {
          const isFirst = i === 0;
          const rc = onlineRcMap.get(r.st.playerIdx);
          const mpVal = matchMpByPlayerIdx.get(r.st.playerIdx) ?? mpLadder[i] ?? 0;
          const mpBadge = `<span class="ss-mp-badge ${mpVal >= 2 ? 'pos' : mpVal === 0 ? 'neg' : ''}" title="국표 공식 순위점 (4·2·1·0)">${Number.isInteger(mpVal) ? mpVal : mpVal.toFixed(1)} MP</span>`;
          const ratingBadge =
            rc && !rc.isAi && snap.onlineMode === 'ranked'
              ? `<span class="ss-rating-chip ${rc.delta > 0 ? 'pos' : rc.delta < 0 ? 'neg' : ''}">
                  ${rc.after}R (${rc.delta >= 0 ? `+${rc.delta}` : rc.delta})${rc.promoted ? ' <b>승급!</b>' : rc.abandoned ? ' <em>이탈</em>' : ''}
                </span>`
              : '';
          const canReportRow =
            snap.sessionKind === 'remote_ws' &&
            !snap.isSpectator &&
            r.st.isHuman &&
            r.st.userId &&
            r.st.seat !== snap.viewerSeat;
          return `
            <div class="settle-score-row ${r.st.isHuman ? 'is-human' : ''} ${isFirst ? 'is-rank-1 is-first-slam' : ''} is-revealed" style="--sr-delay:${isFirst ? 220 : (3 - i) * 75}ms">
              <span class="ss-who">
                <span class="ss-rank-pill r-${i + 1}">${isFirst ? `${crownSvg}1위` : `${i + 1}위`}</span>
                ${renderAiBadgeHtml(r.st.isHuman)}<b class="ss-name">${esc(r.st.name)}</b>
                ${ratingBadge}
              </span>
              ${mpBadge}
              <span class="ss-after">${r.after > 0 ? `+${r.after}` : r.after}점</span>
              ${canReportRow ? `<button type="button" class="mp-btn mp-btn-xs settle-report-btn" data-report-uid="${esc(r.st.userId)}" data-report-name="${esc(r.st.name)}">신고</button>` : ''}
              ${isFirst ? '<span class="ss-first-burst" aria-hidden="true"><span class="fb-ring r1"></span><span class="fb-ring r2"></span></span>' : ''}
            </div>`;
        })
        .join('');

      const winnerName = standRows[0]?.st.name ?? '';
      const winnerScore = standRows[0]?.after ?? 0;

      return `
        <div class="mp-modal-overlay settle-overlay">
          <div class="mp-modal settle-modal is-final-standings">
            <div class="mp-modal-head">
              <h3>대국 종료 · 최종 순위</h3>
              <span class="settle-head-sub">공식 순위점 4 · 2 · 1 · 0 MP</span>
            </div>
            <div class="settle-final-hero">
              <div class="sfh-left">
                <span class="sfh-tag">${crownSvg}최종 1위</span>
                <b class="sfh-winner">${esc(winnerName)}</b>
              </div>
              <div class="sfh-right">
                <span class="sfh-mp">4 MP</span>
                <b class="sfh-score">${winnerScore > 0 ? `+${winnerScore}` : winnerScore}점</b>
              </div>
            </div>
            <div class="settle-scores is-final-table">${finalRowsHtml}</div>
            <div class="settle-foot">
              <button type="button" class="mp-btn" id="settle-back-round-btn">‹ 화료창 다시 보기</button>
              <button type="button" class="mp-btn" id="settle-exit-btn">로비로</button>
              <button type="button" class="mp-btn mp-btn-primary" id="settle-paipu-btn">패보 보기 · AI 복기</button>
            </div>
          </div>
        </div>
      `;
    }

    // 2. Dedicated Round Winning-Hand / Draw Settlement Modal (spacious hand + yakus + round delta)
    const rows = snap.seats
      .map((st) => ({
        st,
        delta: s.scoreDeltas[st.playerIdx],
        after: s.scoresAfter[st.playerIdx],
      }))
      .sort((a, b) => a.st.seat - b.st.seat);

    const scoresRevealed = !isHu || this.settleRevealDone;
    const scoreRowsHtml = rows
      .map((r) => {
        return `
      <div class="settle-score-row ${r.st.isHuman ? 'is-human' : ''} ${r.delta > 0 ? 'is-winner' : ''} ${scoresRevealed ? 'is-revealed' : 'is-hidden'}" style="--sr-delay:0ms">
        <span class="ss-who">
          <span class="ss-rank-pill">${WIND_NAMES_KO[r.st.seat]}가</span>
          ${renderAiBadgeHtml(r.st.isHuman)}<b class="ss-name">${esc(r.st.name)}</b>
        </span>
        <span class="ss-delta ${r.delta > 0 ? 'pos' : r.delta < 0 ? 'neg' : ''}">${r.delta > 0 ? `+${r.delta}` : r.delta}</span>
        <span class="ss-after">${r.after > 0 ? `+${r.after}` : r.after}점</span>
      </div>`;
      })
      .join('');

    const viewerReady = Boolean(snap.roundReadySeats?.includes(snap.viewerSeat));
    const autoRemainSec =
      snap.sessionKind === 'remote_ws' && snap.roundEndAutoNextAt
        ? Math.max(0, Math.ceil((snap.roundEndAutoNextAt - onlineClient.getServerNow()) / 1000))
        : null;
    const autoSecHtml =
      autoRemainSec !== null
        ? ` <span id="settle-auto-sec" class="settle-auto-sec">(${autoRemainSec}초)</span>`
        : '';
    const nextBtnLabel =
      snap.sessionKind === 'remote_ws'
        ? viewerReady
          ? `타가 준비 대기 중${autoSecHtml}`
          : `다음 국 준비${autoSecHtml} ▶`
        : '다음 국 진행 ▶';

    return `
      <div class="mp-modal-overlay settle-overlay">
        <div class="mp-modal settle-modal is-round-hu ${huTone}">
          <div class="mp-modal-head">
            <h3>${WIND_CHARS[snap.roundWind]}${snap.roundNumber}局 ${isHu ? '화료 결과' : '황패 · 유국'} · ${snap.roundIndex + 1}/${snap.totalRounds}국</h3>
          </div>
          ${bodyHtml}
          <div class="settle-scores is-round-deltas">${scoreRowsHtml}</div>
          <div class="settle-foot">
            ${
              isMatchEnd
                ? `<button type="button" class="mp-btn mp-btn-primary" id="settle-to-standings-btn">최종 순위 보기 ▶</button>`
                : snap.isSpectator
                  ? `<span class="mp-sub">관전 중 · 다음 국 자동 진행</span>`
                  : `${snap.sessionKind !== 'remote_ws' ? `<button class="mp-btn" id="settle-paipu-btn">지금까지 패보 보기</button>` : ''}
                     <button class="mp-btn mp-btn-primary" id="settle-next-btn" ${viewerReady ? 'disabled' : ''}>${nextBtnLabel}</button>`
            }
          </div>
        </div>
      </div>
    `;
  }

  private position3DPlates(): void {
    if (!this.renderer3d) return;
    const anchors = this.renderer3d.getSeatPlateAnchors();
    const apply = (sel: string, a: { x: number; y: number; tx: string; ty: string }) => {
      const el = this.container.querySelector<HTMLElement>(sel);
      if (!el) return;
      el.style.left = `${Math.round(a.x)}px`;
      el.style.top = `${Math.round(a.y)}px`;
      el.style.transform = `translate(${a.tx}, ${a.ty})`;
      el.classList.toggle('is-compact', anchors.compact);
    };
    apply('.mcr-3d-plate.hud-top', anchors.top);
    apply('.mcr-3d-plate.hud-left', anchors.left);
    apply('.mcr-3d-plate.hud-right', anchors.right);
    apply('.mcr-3d-plate.hud-self', anchors.self);
  }

  private renderSettingsBodyHtml(): string {
    return `
      ${renderAppearanceControlsHtml(this.appearancePrefs)}
      <div class="tp-sec-title" style="margin-top:10px">타패 방식 · 조작</div>
      <div class="mp-seg-group tp-pace-seg">
        <button type="button" class="mp-seg-btn ${this.lobbyPrefs.oneClickDiscard ? 'is-active' : ''}" data-pop-discard-mode="one">원클릭 타패</button>
        <button type="button" class="mp-seg-btn ${!this.lobbyPrefs.oneClickDiscard ? 'is-active' : ''}" data-pop-discard-mode="two">투클릭 · 투탭</button>
      </div>
      <div class="tp-opt-list" style="margin-top:6px">
        <label class="mp-toggle"><input type="checkbox" id="pop-right-click" ${this.lobbyPrefs.rightClickPass ? 'checked' : ''} /><span>우클릭 쯔모기리 · 패스</span></label>
        <label class="mp-toggle"><input type="checkbox" id="pop-double-tap" ${this.lobbyPrefs.doubleTapPass ? 'checked' : ''} /><span>빈 곳 더블탭 쯔모기리 · 패스</span></label>
      </div>
      ${
        !this.lastSnap?.isSpectator && (this.lastSnap?.sessionKind !== 'remote_ws' || Boolean(this.lastSnap?.allowAiAssist))
          ? `<div class="tp-sec-title" style="margin-top:10px">AI 타패 직후 코치 팝업 스타일</div>
             <div class="mp-seg-group tp-pace-seg">
               <button type="button" class="mp-seg-btn ${(this.lobbyPrefs.aiAfterUiStyle ?? 'float') === 'float' ? 'is-active' : ''}" data-pop-after-style="float">플로팅 (기본)</button>
               <button type="button" class="mp-seg-btn ${this.lobbyPrefs.aiAfterUiStyle === 'card' ? 'is-active' : ''}" data-pop-after-style="card">하단 바</button>
             </div>`
          : ''
      }
      ${
        this.lastSnap?.sessionKind !== 'remote_ws'
          ? `<div class="tp-sec-title" style="margin-top:10px">AI 타패 속도</div>
             <div class="mp-seg-group tp-pace-seg">
               ${(
                 [
                   ['instant', '즉시'],
                   ['fast', '빠름'],
                   ['normal', '보통'],
                   ['slow', '느림'],
                   ['natural', '자연'],
                 ] as Array<[AiPaceMode, string]>
               )
                 .map(
                   ([id, lbl]) =>
                     `<button type="button" class="mp-seg-btn ${this.lobbyPrefs.aiPace === id ? 'is-active' : ''}" data-pop-pace="${id}">${lbl}</button>`,
                 )
                 .join('')}
             </div>`
          : ''
      }
      <div class="tp-sec-title" style="margin-top:10px">표시 옵션</div>
      <div class="tp-opt-list">
        ${
          !this.lastSnap?.isSpectator && (this.lastSnap?.sessionKind !== 'remote_ws' || Boolean(this.lastSnap?.allowAiAssist))
            ? `<label class="mp-toggle"><input type="checkbox" id="pop-dealin" ${this.lobbyPrefs.showDealInBar ? 'checked' : ''} /><span>방총률 · 위험도</span></label>
               <label class="mp-toggle"><input type="checkbox" id="pop-roadmap" ${this.lobbyPrefs.showYakuRoadmap ? 'checked' : ''} /><span>목표 역 로드맵</span></label>`
            : ''
        }
        <label class="mp-toggle"><input type="checkbox" id="pop-tsumogiri" ${this.lobbyPrefs.showTsumogiri ? 'checked' : ''} /><span>쯔모기리 음영</span></label>
      </div>
      <div class="tp-audio-wrap" style="margin-top:10px">
        ${renderAudioMixerHtml('dock', this.audioMixerOpen)}
      </div>
      <div class="tp-quick-links" style="margin-top:10px;display:flex;flex-wrap:wrap;gap:6px">
        <button type="button" class="mp-btn mp-btn-xs mp-btn-yaku" id="pop-open-yaku">역 도감</button>
        ${!isStandalonePwa() ? `<button type="button" class="mp-btn mp-btn-xs" id="pop-toggle-fs">${isFullscreenActive() ? '창모드' : '전체화면'}</button>` : ''}
        <button type="button" class="mp-btn mp-btn-xs" id="pop-open-feedback">피드백</button>
      </div>
    `;
  }

  /** paipu-review Style Right Side Panel: Live AI Candidates (local) OR Online Match Console (remote_ws) */
  private renderRightPanelHtml(snap: McrTableSnapshot): string {
    if (!this.isPanelOpenForCurrentViewport()) return '';
    const isOnline = snap.sessionKind === 'remote_ws';
    const isAiTab = this.rightPanelTab === 'ai';

    if (isOnline && !(snap.allowAiAssist && !snap.isSpectator)) {
      const modeLabel =
        snap.isSpectator
          ? `${Math.round((snap.spectateDelaySec ?? 420) / 60)}분 딜레이 관전`
          : snap.onlineMode === 'ranked'
            ? '단위전 · 5+20초'
            : snap.onlineMode === 'tournament'
              ? '대회전 · 5+20초'
              : '우인전';
      const stampsHtml = !snap.isSpectator
        ? `<div class="rp-quick-card">
            <div class="rp-sec-title">캐릭터 스탬프</div>
            <div class="rp-stamp-img-grid">
              ${ONLINE_STAMPS.map(
                (st) =>
                  `<button type="button" class="rp-stamp-img-btn" data-send-stamp="${st.id}" title="${esc(st.label)}"><img src="${st.img}" alt="${esc(st.label)}" loading="lazy" draggable="false" /></button>`,
              ).join('')}
            </div>
          </div>`
        : '';
      const playersCardHtml = `
        <div class="rp-quick-card">
          <div class="rp-sec-title">참가 플레이어 ${snap.spectatorCount ? `· 관전 ${snap.spectatorCount}` : ''}</div>
          <div class="rp-online-seats">
            ${snap.seats
              .map((st) => {
                const tier = st.tierCode ? getTierByCode(st.tierCode) : null;
                const connBadge =
                  st.connectionState === 'disconnected'
                    ? `<span class="rp-conn-tag is-bolt">${renderRippleIcon('bolt', 11)} 끊김</span>`
                    : st.connectionState === 'afk'
                      ? `<span class="rp-conn-tag is-afk">${renderRippleIcon('afk', 11)} AFK</span>`
                      : st.connectionState === 'reconnecting'
                        ? '<span class="rp-conn-tag is-reconn">재접속</span>'
                        : '';
                const canReport =
                  !snap.isSpectator && st.isHuman && st.userId && st.seat !== snap.viewerSeat;
                const rowClickable = Boolean(snap.isSpectator || st.isHuman);
                const rowTitle = snap.isSpectator
                  ? '클릭해 이 플레이어 시점으로 전환'
                  : '클릭해 스탯·프로필 보기';
                const seatTag =
                  st.seat === snap.viewerSeat ? (snap.isSpectator ? ' (시점)' : ' (나)') : '';
                return `<div class="rp-online-seat-row ${rowClickable ? 'is-clickable' : ''}" ${rowClickable ? `data-inspect-seat="${st.seat}" title="${rowTitle}"` : ''}>
                  <span class="mcr-wind-chip">${WIND_NAMES_KO[st.seat]}</span>
                  <div class="rp-seat-main">
                    <strong>${esc(st.name)}${seatTag}</strong>
                    <small>${tier ? `${tier.shortKo} · ${st.rating ?? 1500}R` : st.isHuman ? '플레이어' : 'AI'}</small>
                  </div>
                  ${connBadge}
                  ${canReport ? `<button type="button" class="mp-btn mp-btn-xs" data-report-uid="${esc(st.userId)}" data-report-name="${esc(st.name)}">신고</button>` : ''}
                </div>`;
              })
              .join('')}
          </div>
        </div>`;

      return `
        <aside class="mcr-right-panel" aria-label="온라인 대국 정보 및 설정">
          <div class="rp-tabs">
            <button type="button" class="rp-tab-btn ${isAiTab ? 'is-active' : ''}" data-rp-tab="ai">온라인 대국</button>
            <button type="button" class="rp-tab-btn ${!isAiTab ? 'is-active' : ''}" data-rp-tab="settings">설정</button>
          </div>
          <div class="rp-scroll">
            ${
              isAiTab
                ? `
                  <div class="rp-online-head">
                    <span class="mp-pill">${esc(modeLabel)}</span>
                    <small>공정 대국 · 실시간 AI 가이드 차단</small>
                  </div>
                  ${stampsHtml}
                  ${playersCardHtml}
                  <div class="rp-quick-card">
                    <div class="rp-sec-title">빠른 조작</div>
                    <div class="mp-seg-group tp-pace-seg">
                      <button type="button" class="mp-seg-btn ${this.lobbyPrefs.oneClickDiscard ? 'is-active' : ''}" data-pop-discard-mode="one">원클릭</button>
                      <button type="button" class="mp-seg-btn ${!this.lobbyPrefs.oneClickDiscard ? 'is-active' : ''}" data-pop-discard-mode="two">투클릭·투탭</button>
                    </div>
                    <div class="tp-opt-list" style="margin-top:6px">
                      <label class="mp-toggle"><input type="checkbox" id="pop-right-click" ${this.lobbyPrefs.rightClickPass ? 'checked' : ''} /><span>우클릭 쯔모기리 · 패스</span></label>
                      <label class="mp-toggle"><input type="checkbox" id="pop-double-tap" ${this.lobbyPrefs.doubleTapPass ? 'checked' : ''} /><span>빈 곳 더블탭 쯔모기리 · 패스</span></label>
                    </div>
                  </div>
                `
                : `<div class="rp-settings-wrap">${this.renderSettingsBodyHtml()}</div>`
            }
          </div>
        </aside>
      `;
    }

    const aiMode = this.lobbyPrefs.aiCoachMode;
    const isFriendAiAssistRoom = isOnline && Boolean(snap.allowAiAssist) && !snap.isSpectator;
    const friendOnlineToolsHtml = isFriendAiAssistRoom
      ? `<div class="rp-online-head" style="margin-bottom:8px">
           <span class="mp-pill is-ok">우인전 · AI 어시스트 허용</span>
           <small>연습방 · 로컬 딥러닝 코치 사용 가능</small>
         </div>`
      : '';
    const friendStampsFooterHtml = isFriendAiAssistRoom
      ? `<div class="rp-quick-card" style="margin-top:10px">
           <div class="rp-sec-title">캐릭터 스탬프</div>
           <div class="rp-stamp-img-grid">
             ${ONLINE_STAMPS.map(
               (st) =>
                 `<button type="button" class="rp-stamp-img-btn" data-send-stamp="${st.id}" title="${esc(st.label)}"><img src="${st.img}" alt="${esc(st.label)}" loading="lazy" draggable="false" /></button>`,
             ).join('')}
           </div>
         </div>`
      : '';

    const renderCandRow = (c: AiCandidateHint, idx: number, highlightKind?: 'best' | 'actual') => {
      const pct = Math.round(c.prob * 100);
      const metas: string[] = [];
      if (c.ev !== undefined) metas.push(`EV ${c.ev >= 0 ? `+${c.ev.toFixed(1)}` : c.ev.toFixed(1)}`);
      if (c.dealInProb !== undefined) metas.push(`방총 ${(c.dealInProb * 100).toFixed(1)}%`);
      if (c.eightFanProb !== undefined) metas.push(`8점 ${Math.round(c.eightFanProb * 100)}%`);
      return `
        <div class="rp-cand-row ${idx === 0 ? 'is-top' : ''} ${highlightKind ? `is-${highlightKind}` : ''}">
          <div class="rp-cand-tile">${renderActionTileChipHtml(c.action, c.label, 'sm')}</div>
          <div class="rp-cand-info">
            <div class="rp-cand-head">
              <span class="rp-cand-lbl">${esc(c.label)}</span>
              <b class="rp-cand-pct">${pct}%</b>
            </div>
            <div class="rp-cand-bar"><span style="width:${Math.max(3, Math.min(100, pct))}%"></span></div>
            ${metas.length ? `<div class="rp-cand-meta">${metas.join(' · ')}</div>` : ''}
          </div>
        </div>
      `;
    };

    let aiBodyHtml = '';
    if (aiMode === 'off') {
      aiBodyHtml = `<div class="rp-empty-card">실시간 AI 가이드가 꺼져 있어요.<br/>위에서 <b>버린 직후</b> 또는 <b>항상 보기</b>를 선택하면 AI 후보 수와 기대값을 확인할 수 있어요.</div>`;
    } else if (aiMode === 'always') {
      const ev = snap.coachEval;
      const metricsHtml = ev
        ? `<div class="rp-metrics-grid">
            ${ev.valueEv !== undefined ? `<div class="rp-metric"><span>국면 EV</span><b>${ev.valueEv >= 0 ? `+${ev.valueEv.toFixed(1)}` : ev.valueEv.toFixed(1)}</b></div>` : ''}
            ${ev.eightFanProb !== undefined ? `<div class="rp-metric"><span>8점 달성</span><b>${Math.round(ev.eightFanProb * 100)}%</b></div>` : ''}
            ${ev.dealInProb !== undefined ? `<div class="rp-metric"><span>방총 위험</span><b>${(ev.dealInProb * 100).toFixed(1)}%</b></div>` : ''}
          </div>`
        : '';
      const cands = snap.coachHints ?? [];
      aiBodyHtml = `
        ${metricsHtml}
        <div class="rp-sec-title">AI 추천 선택지</div>
        ${
          cands.length > 0
            ? `<div class="rp-cand-list">${cands.slice(0, 6).map((c, i) => renderCandRow(c, i)).join('')}</div>`
            : `<div class="rp-empty-card">내 차례 또는 후로 국면에서 AI 후보 수가 실시간으로 표시돼요.</div>`
        }
      `;
    } else {
      // 'after' mode: show last turn's verdict + full ranked candidates!
      const rev = this.lastAfterReview;
      if (rev) {
        const badgeTxt =
          rev.verdict === 'match'
            ? this.coachCombo >= 2
              ? `AI 일치 ✓ · ${this.coachCombo}연속`
              : 'AI 일치 ✓'
            : rev.verdict === 'inacc'
              ? '소실수'
              : '악수!';
        aiBodyHtml = `
          <div class="rp-verdict-box is-${rev.verdict}">
            <div class="rvb-top">
              <span class="rvb-badge">${badgeTxt}</span>
              ${rev.evDiff !== undefined && Math.abs(rev.evDiff) >= 0.3 ? `<span class="rvb-ev">EV ${rev.evDiff >= 0 ? `+${rev.evDiff.toFixed(1)}` : rev.evDiff.toFixed(1)}점</span>` : ''}
            </div>
            <div class="rvb-compare">
              <span>내 선택 <b>${esc(rev.actualLabel)}</b> (${Math.round(rev.actualProb * 100)}%)</span>
              ${rev.verdict !== 'match' ? `<span>AI 추천 <b>${esc(rev.bestLabel)}</b> (${Math.round(rev.bestProb * 100)}%)</span>` : ''}
            </div>
          </div>
          <div class="rp-sec-title">직전 국면 AI 선택지</div>
          <div class="rp-cand-list">
            ${rev.candidates
              .slice(0, 5)
              .map((c, i) =>
                renderCandRow(
                  c,
                  i,
                  sameLegalAction(c.action, rev.actualAction)
                    ? rev.verdict === 'match'
                      ? 'best'
                      : 'actual'
                    : i === 0
                      ? 'best'
                      : undefined,
                ),
              )
              .join('')}
          </div>
        `;
      } else {
        aiBodyHtml = `<div class="rp-empty-card"><b>버린 직후</b> 모드예요.<br/>패를 버리거나 후로 판단을 내리면 방금 수의 AI 선택지와 정답 비교가 여기에 표시돼요.</div>`;
      }
    }

    return `
      <aside class="mcr-right-panel" aria-label="AI 선택지 및 대국 설정">
        <div class="rp-tabs">
          <button type="button" class="rp-tab-btn ${isAiTab ? 'is-active' : ''}" data-rp-tab="ai">AI 선택지</button>
          <button type="button" class="rp-tab-btn ${!isAiTab ? 'is-active' : ''}" data-rp-tab="settings">설정</button>
        </div>
        <div class="rp-scroll">
          ${
            isAiTab
              ? `
                ${friendOnlineToolsHtml}
                <div class="rp-mode-bar">
                  <button type="button" class="mp-seg-btn ${aiMode === 'off' ? 'is-active' : ''}" data-rp-aimode="off">OFF</button>
                  <button type="button" class="mp-seg-btn ${aiMode === 'after' ? 'is-active' : ''}" data-rp-aimode="after">버린 직후</button>
                  <button type="button" class="mp-seg-btn ${aiMode === 'always' ? 'is-active' : ''}" data-rp-aimode="always">항상 보기</button>
                </div>
                ${aiBodyHtml}
                ${friendStampsFooterHtml}
                <div class="rp-quick-card">
                  <div class="rp-sec-title">빠른 조작</div>
                  <div class="mp-seg-group tp-pace-seg">
                    <button type="button" class="mp-seg-btn ${this.lobbyPrefs.oneClickDiscard ? 'is-active' : ''}" data-pop-discard-mode="one">원클릭</button>
                    <button type="button" class="mp-seg-btn ${!this.lobbyPrefs.oneClickDiscard ? 'is-active' : ''}" data-pop-discard-mode="two">투클릭·투탭</button>
                  </div>
                  <div class="tp-opt-list" style="margin-top:6px">
                    <label class="mp-toggle"><input type="checkbox" id="pop-right-click" ${this.lobbyPrefs.rightClickPass ? 'checked' : ''} /><span>우클릭 쯔모기리 · 패스</span></label>
                    <label class="mp-toggle"><input type="checkbox" id="pop-double-tap" ${this.lobbyPrefs.doubleTapPass ? 'checked' : ''} /><span>빈 곳 더블탭 쯔모기리 · 패스</span></label>
                  </div>
                </div>
              `
              : `<div class="rp-settings-wrap">${this.renderSettingsBodyHtml()}</div>`
          }
        </div>
      </aside>
    `;
  }

  private renderOnlineStageOverlaysHtml(snap: McrTableSnapshot): string {
    if (snap.sessionKind !== 'remote_ws') return '';
    const parts: string[] = [];

    // 1. Friend Room (`우인전`) Early-End Vote Banner (among real human players)
    if (snap.onlineEndVote && !snap.isSpectator && snap.onlineMode === 'friend') {
      const ev = snap.onlineEndVote;
      const myUid = onlineClient.getState().user?.id ?? '';
      const iVoted = Boolean(myUid && ev.acceptedUserIds.includes(myUid));
      parts.push(`
        <div class="mcr-online-banner is-vote" id="mcr-end-vote-banner">
          <span><b>${esc(ev.proposerName)}</b>님이 우인전 대국 종료를 제안했어요 (${ev.acceptedUserIds.length}/${ev.requiredHumans})</span>
          <div class="mvb-actions">
            <button type="button" class="mp-btn mp-btn-danger mp-btn-xs" id="btn-vote-end-accept" ${iVoted ? 'disabled' : ''}>${iVoted ? '동의 완료' : '종료 동의'}</button>
            <button type="button" class="mp-btn mp-btn-xs" id="btn-vote-end-decline">계속 대국</button>
          </div>
        </div>
      `);
    }

    // 2. Reconnecting / AFK Recovery banners
    if (snap.wsConnectionState === 'reconnecting' || snap.wsConnectionState === 'disconnected') {
      parts.push(`
        <div class="mcr-online-banner is-warn">
          ${renderRippleIcon('bolt', 15)} <span>서버와 재접속 중이에요… (연결 끊김 시 자동 화료 · 빠른 쯔모기리로 대국이 보호됩니다)</span>
        </div>
      `);
    } else if (!snap.isSpectator && snap.seats[snap.viewerSeat]?.connectionState === 'afk') {
      parts.push(`
        <div class="mcr-online-banner is-afk">
          ${renderRippleIcon('afk', 15)} <span>자리비움 자동 대행 중 (빠른 쯔모기리 · 자동 화료)</span>
          <button type="button" class="mp-btn mp-btn-primary mp-btn-sm" id="btn-cancel-afk">복귀하기</button>
        </div>
      `);
    }

    // 3. Spectator 10-minute delay bar + waiting countdown
    if (snap.isSpectator) {
      const delayMin = Math.round((snap.spectateDelaySec ?? 420) / 60);
      parts.push(`
        <div class="mcr-spectate-bar">
          <span class="sp-badge">${renderRippleIcon('spectate', 14)} ${delayMin > 0 ? `${delayMin}분 딜레이 관전` : '실시간 관전'} · ${snap.spectatorCount ?? 1}명</span>
          <div class="sp-controls">
            <button type="button" class="mp-btn mp-btn-xs ${snap.spectateRevealAll ? 'is-on' : ''}" id="sp-toggle-reveal">${snap.spectateRevealAll ? '4인 손패 공개 ON' : '손패 숨김'}</button>
            <div class="mp-seg-group">
              ${[0, 1, 2, 3]
                .map(
                  (s) =>
                    `<button type="button" class="mp-seg-btn ${snap.viewerSeat === s ? 'is-active' : ''}" data-sp-seat="${s}">${WIND_NAMES_KO[s]}</button>`,
                )
                .join('')}
            </div>
            <div class="sp-play-row">
              <button type="button" class="mp-btn mp-btn-xs" id="sp-toggle-pause">${snap.spectatePaused ? '재생' : '일시정지'}</button>
              <button type="button" class="mp-btn mp-btn-xs" id="sp-toggle-speed">${(snap.spectateSpeed ?? 1) >= 2 ? '2×' : '1×'}</button>
            </div>
          </div>
        </div>
      `);
      if ((snap.spectateWaitRemainingSec ?? 0) > 0) {
        const rem = snap.spectateWaitRemainingSec!;
        const mm = String(Math.floor(rem / 60)).padStart(2, '0');
        const ss = String(rem % 60).padStart(2, '0');
        parts.push(`
          <div class="mcr-spectate-wait-overlay">
            <div class="sw-wait-card">
              <span class="mp-pill">공정 관전 보호</span>
              <h3>${delayMin}분 딜레이 대기 중</h3>
              <div class="sw-wait-clock">${mm}:${ss}</div>
              <p>부정행위(고스팅) 방지를 위해 단위전·대회전 관전은 ${delayMin}분 지연 송출됩니다.<br/>카운트다운이 끝나면 동1국 1순부터 자동으로 재생돼요.</p>
            </div>
          </div>
        `);
      }
    }

    // 4. Floating Character Stamp Popup is mounted in persistent `fxPortalHost` (`#mcr-fx-stamp-slot`)
    // so turn/timer re-renders NEVER destroy & replay the stamp animation!

    // 4b. MCR-Masters-Unity Right-Edge Slide-Out Stamp HUD (vertically draggable & persisted!)
    if (!snap.isSpectator && snap.phase !== 'match_end') {
      parts.push(`
        <div class="mcr-stamp-hud ${this.showStampDrawer ? 'is-open' : ''}" id="mcr-stamp-hud" style="top:${this.stampHudTopPct.toFixed(1)}%">
          <button type="button" class="msh-open-tab" id="mcr-stamp-fab" title="클릭: 스탬프 열기 · 위아래 드래그: 위치 이동" aria-label="스탬프 열기" aria-expanded="${this.showStampDrawer ? 'true' : 'false'}">
            <span class="msh-open-inner">
              <svg class="msh-smiley-svg" viewBox="0 0 48 48" fill="none" aria-hidden="true">
                <circle cx="24" cy="24" r="16.5" stroke="currentColor" stroke-width="3.2"/>
                <circle cx="18.2" cy="19.5" r="2.6" fill="currentColor"/>
                <circle cx="29.8" cy="19.5" r="2.6" fill="currentColor"/>
                <path d="M15.8 26.2C17.2 31.8 30.8 31.8 32.2 26.2Z" fill="currentColor"/>
              </svg>
            </span>
          </button>
          <div class="msh-panel-wrap" id="mcr-stamp-drawer" aria-hidden="${this.showStampDrawer ? 'false' : 'true'}">
            <button type="button" class="msh-close-handle" id="mcr-stamp-close" title="클릭: 스탬프 접기 · 위아래 드래그: 위치 이동" aria-label="스탬프 접기">
              <svg viewBox="0 0 16 24" width="14" height="22" fill="currentColor" aria-hidden="true">
                <polygon points="3,3 14,12 3,21"/>
              </svg>
            </button>
            <div class="msh-panel-body">
              <div class="msh-panel-inner-wrap">
                <div class="msh-drag-bar" id="mcr-stamp-drag-bar" title="위아래로 드래그해 위치 이동" aria-label="스탬프 패널 위아래 이동">
                  <span class="msh-drag-grip" aria-hidden="true"></span>
                </div>
                <div class="msh-panel-inner">
                  <div class="msh-scroll-grid">
                    ${ONLINE_STAMPS.map(
                      (st) =>
                        `<button type="button" class="msh-stamp-btn" data-send-stamp="${st.id}" title="${esc(st.label)}"><img src="${st.img}" alt="${esc(st.label)}" draggable="false" /></button>`,
                    ).join('')}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      `);
    }

    // 5. Inspected seat popover (Tier / Rating / Live MCR Stats / Add Friend / Expandable Inline Report)
    if (this.inspectedOnlineSeat !== null) {
      const st = snap.seats[this.inspectedOnlineSeat];
      if (st) {
        const tier = st.tierCode ? getTierByCode(st.tierCode) : null;
        const canSocial = st.isHuman && st.userId && st.seat !== snap.viewerSeat;
        const canStats = Boolean(st.isHuman && st.userId);
        const cachedStats = st.userId ? this.inspectedStatsCache.get(st.userId) ?? null : null;
        const statsLoading = Boolean(st.userId && this.inspectedStatsLoadingUid === st.userId);
        const reportCats: Array<[typeof this.seatReportCategory, string]> = [
          ['stall', '고의 지연 (시간 끌기)'],
          ['cheat', '부정행위 의심'],
          ['abandon', '고의 탈주 · 방해'],
          ['nickname', '부적절한 닉네임'],
          ['other', '기타 사유'],
        ];
        parts.push(`
          <div class="mcr-seat-popover" id="mcr-seat-popover">
            <div class="spop-head">
              <strong>${esc(st.name)}${st.seat === snap.viewerSeat ? ' <small class="spop-me-tag">(나)</small>' : ''}</strong>
              <button type="button" class="mp-icon-btn" id="spop-close" aria-label="닫기">×</button>
            </div>
            <div class="spop-meta">
              <span>${WIND_NAMES_KO[st.seat]}가</span>
              ${tier ? `<span class="mp-pill" data-open-tier-ladder="1" data-tier-code="${esc(tier.code)}" title="클릭해 등급 기준표 보기" style="border-color:${tier.color}">${tier.labelKo} · ${st.rating ?? 1500}R</span>` : ''}
              ${st.friendCode ? `<button type="button" class="mp-friend-code-chip is-sm" data-copy-friend-code="${esc(st.friendCode)}" title="클릭해 친구 코드 복사"><span>${esc(st.friendCode)}</span>${renderRippleIcon('copy', 11)}</button>` : ''}
            </div>
            ${
              canStats
                ? renderSeatMiniStatsHtml(cachedStats, statsLoading, this.inspectedStatsMode, this.inspectedStatsLen)
                : `<div class="spop-stats-empty">AI 대역 좌석이에요.</div>`
            }
            ${
              canSocial
                ? `<div class="spop-actions">
                    <button type="button" class="mp-btn mp-btn-sm" id="spop-add-friend" data-uid="${esc(st.userId)}">${renderRippleIcon('friends', 14)} 친구 요청</button>
                    <button type="button" class="mp-btn mp-btn-sm mp-btn-danger ${this.seatReportExpanded ? 'is-open' : ''}" id="spop-toggle-report">${renderRippleIcon('report', 14)} 신고하기 ${this.seatReportExpanded ? '▴' : '▾'}</button>
                  </div>
                  ${
                    this.seatReportExpanded
                      ? `<div class="spop-report-drawer" id="spop-report-drawer">
                          <div class="spop-rep-cats">
                            ${reportCats
                              .map(
                                ([cid, lbl]) =>
                                  `<button type="button" class="spop-rep-cat-btn ${this.seatReportCategory === cid ? 'is-active' : ''}" data-inline-rep-cat="${cid}">${lbl}</button>`,
                              )
                              .join('')}
                          </div>
                          <input type="text" id="spop-rep-note" class="mp-input spop-rep-note" maxlength="200" placeholder="간단한 사유 입력 (선택 · 기본 사유 자동 첨부)" />
                          <div class="spop-rep-foot">
                            <span class="spop-rep-msg" id="spop-rep-msg">${esc(this.seatReportStatus)}</span>
                            <button type="button" class="mp-btn mp-btn-danger mp-btn-xs" id="spop-rep-submit" data-uid="${esc(st.userId)}">즉시 신고 접수</button>
                          </div>
                        </div>`
                      : ''
                  }`
                : ''
            }
          </div>
        `);
      }
    }

    return parts.join('');
  }

  private renderMyHandTimerHtml(snap: McrTableSnapshot, hasActionDock = false): string {
    if (
      snap.sessionKind !== 'remote_ws' ||
      snap.isSpectator ||
      !snap.turnTimer ||
      snap.phase === 'round_end' ||
      snap.phase === 'match_end'
    ) {
      return '';
    }
    const tt = snap.turnTimer;
    if ((tt.baseTotalMs <= 0 && tt.bankTotalMs <= 0) || tt.deadlineAt <= 0) return '';
    // Strictly show ONLY when it is the local player's own turn/claim — never show opponents' timer!
    if (!tt.activeSeats.includes(snap.viewerSeat)) return '';
    return `
      <div class="mcr-hand-timer-typo ${hasActionDock ? 'is-above-actions' : ''}" id="mcr-online-timer" aria-live="off">
        <span class="mht-base" id="ot-base-sec">-</span>
        <span class="mht-bank-grp">
          <span class="mht-plus">+</span><span class="mht-bank" id="ot-bank-sec">-</span>
        </span>
      </div>
    `;
  }

  private renderOnlinePingChipHtml(snap: McrTableSnapshot): string {
    if (snap.sessionKind !== 'remote_ws') return '';
    const st = onlineClient.getState();
    const ms = st.pingMs;
    const tone =
      st.wsState !== 'connected'
        ? 'is-warn'
        : ms === null
          ? ''
          : ms <= 80
            ? 'is-good'
            : ms <= 180
              ? 'is-mid'
              : 'is-bad';
    const label =
      st.wsState !== 'connected' ? '재연결' : ms !== null ? `${ms}ms` : '…';
    return `
      <div class="mcr-online-ping-chip ${tone}" id="mcr-online-ping" title="서버 응답 지연 시간 (Ping)">
        <span class="mop-dot" id="mcr-ping-dot"></span>
        <span class="mop-val" id="mcr-ping-val">${label}</span>
      </div>
    `;
  }

  private refreshOnlineTimerDom(): void {
    const snap = this.lastSnap;
    if (!snap || snap.sessionKind !== 'remote_ws') return;

    // Live bottom-right Ping badge update (in-place, zero re-render flicker)
    const pingWrap = this.container.querySelector<HTMLElement>('#mcr-online-ping');
    const pingVal = this.container.querySelector<HTMLElement>('#mcr-ping-val');
    if (pingWrap && pingVal) {
      const st = onlineClient.getState();
      const ms = st.pingMs;
      pingWrap.classList.remove('is-good', 'is-mid', 'is-bad', 'is-warn');
      if (st.wsState !== 'connected') {
        pingWrap.classList.add('is-warn');
        pingVal.textContent = '재연결';
      } else if (ms !== null) {
        pingWrap.classList.add(ms <= 80 ? 'is-good' : ms <= 180 ? 'is-mid' : 'is-bad');
        pingVal.textContent = `${ms}ms`;
      } else {
        pingVal.textContent = '…';
      }
    }

    const autoSecEl = this.container.querySelector<HTMLElement>('#settle-auto-sec');
    if (autoSecEl && snap.phase === 'round_end' && snap.roundEndAutoNextAt) {
      const rem = Math.max(0, Math.ceil((snap.roundEndAutoNextAt - onlineClient.getServerNow()) / 1000));
      autoSecEl.textContent = `(${rem}초)`;
    }

    if (!snap.turnTimer) return;
    const wrap = this.container.querySelector<HTMLElement>('#mcr-online-timer');
    const baseEl = this.container.querySelector<HTMLElement>('#ot-base-sec');
    const bankEl = this.container.querySelector<HTMLElement>('#ot-bank-sec');
    if (!wrap || !baseEl || !bankEl) return;

    const tt = snap.turnTimer;
    if (
      (tt.baseTotalMs <= 0 && tt.bankTotalMs <= 0) ||
      tt.deadlineAt <= 0 ||
      !tt.activeSeats.includes(snap.viewerSeat)
    ) {
      wrap.style.display = 'none';
      return;
    }
    wrap.style.display = '';

    const now = onlineClient.getServerNow();
    const elapsedMs = Math.max(0, now - tt.turnStartedAt);
    const bankStart = tt.bankRemainingMs[snap.viewerSeat] ?? 0;

    let baseLeftMs = Math.max(0, tt.baseTotalMs - elapsedMs);
    let bankLeftMs = bankStart;
    if (elapsedMs > tt.baseTotalMs) {
      baseLeftMs = 0;
      bankLeftMs = Math.max(0, bankStart - (elapsedMs - tt.baseTotalMs));
    }
    const baseSec = Math.ceil(baseLeftMs / 1000);
    const bankSec = Math.ceil(bankLeftMs / 1000);
    const totalLeftSec = baseSec + bankSec;
    baseEl.textContent = String(baseSec);
    bankEl.textContent = String(bankSec);
    const bankGrp = wrap.querySelector<HTMLElement>('.mht-bank-grp');
    if (bankGrp) {
      bankGrp.style.display = bankSec > 0 ? '' : 'none';
    }
    wrap.classList.toggle('is-bank-draining', baseSec === 0 && bankSec > 0);
    wrap.classList.toggle('is-urgent', totalLeftSec <= 5 && totalLeftSec > 0);
  }

  private render(): void {
    this.cleanupActiveHandGesture?.();
    const prevStampScrollTop =
      this.container.querySelector<HTMLElement>('.msh-panel-inner')?.scrollTop ?? 0;
    const snap = this.lastSnap;
    if (!snap) return;

    const isOnline = snap.sessionKind === 'remote_ws';
    const isSpectator = Boolean(snap.isSpectator);
    const selfSeat = snap.seats[snap.viewerSeat];
    const hand = this.syncManualHand(selfSeat.hand ?? [], selfSeat.drawnTile, selfSeat.hasDrawn);
    const hasAutoHu = this.getAutoHuAction(snap) !== null;
    const canDiscard =
      !isSpectator &&
      !hasAutoHu &&
      snap.phase === 'turn' &&
      snap.currentSeat === snap.viewerSeat &&
      snap.viewerLegalActions.some((a) => a.type === 'discard');

    const audioPrefs = playAudio.getPrefs();
    const is3d = this.appearancePrefs.mode === '3d' || this.tempHora3dActive;
    const darkTheme = document.documentElement.dataset.theme !== 'light';
    const stageLook = computeStageAppearanceStyling(this.appearancePrefs, is3d, darkTheme);
    const aiAssistAllowed = !isSpectator && (!isOnline || Boolean(snap.allowAiAssist));
    const aiMode = aiAssistAllowed ? this.lobbyPrefs.aiCoachMode : 'off';

    // Build per-tile AI probability map for hand-top vertical bars (`paipu-review` style!)
    const probByTile = new Map<number, number>();
    let bestDiscardTile: number | null = null;
    if (aiAssistAllowed && aiMode === 'always' && snap.coachHints) {
      for (const c of snap.coachHints) {
        if (c.action.type === 'discard' && c.action.tile !== undefined) {
          probByTile.set(c.action.tile, (probByTile.get(c.action.tile) ?? 0) + c.prob);
          if (bestDiscardTile === null) bestDiscardTile = c.action.tile;
        }
      }
    }

    const handDealIn = aiAssistAllowed && this.lobbyPrefs.showDealInBar ? snap.coachEval?.handDealIn : undefined;
    const hasDealInRow = Boolean(handDealIn && Object.keys(handDealIn).length > 0 && canDiscard);

    const preAnchors = is3d ? this.renderer3d?.getSeatPlateAnchors() ?? null : null;
    const plateInlineStyle = (cls: string): string => {
      if (!preAnchors) return '';
      const a =
        cls === 'hud-top'
          ? preAnchors.top
          : cls === 'hud-left'
            ? preAnchors.left
            : cls === 'hud-right'
              ? preAnchors.right
              : preAnchors.self;
      return `style="left:${Math.round(a.x)}px;top:${Math.round(a.y)}px;transform:translate(${a.tx},${a.ty})"`;
    };

    const oppHudHtml = is3d
      ? [
          { rel: 2, cls: 'hud-top' },
          { rel: 3, cls: 'hud-left' },
          { rel: 1, cls: 'hud-right' },
          { rel: 0, cls: 'hud-self' },
        ]
          .map(({ rel, cls }) => {
            const abs = (snap.viewerSeat + rel) % 4;
            const st = snap.seats[abs];
            const isTurn = snap.currentSeat === abs && snap.phase === 'turn';
            const tier = isOnline && st.tierCode ? getTierByCode(st.tierCode) : null;
            const connTag =
              st.connectionState === 'disconnected'
                ? `<span class="mcr-conn-bolt" title="네트워크 끊김 · 자동화료 및 빠른 쯔모기리 중">${renderRippleIcon('bolt', 11)}</span>`
                : st.connectionState === 'afk'
                  ? `<span class="mcr-conn-afk" title="자리비움 자동 대행 중">${renderRippleIcon('afk', 11)}</span>`
                  : st.connectionState === 'reconnecting'
                    ? `<span class="mcr-conn-reconn" title="재접속 대기 중">…</span>`
                    : '';
            const inspectAttr = isOnline
              ? `data-inspect-seat="${abs}" title="${
                  isSpectator
                    ? rel === 0
                      ? '현재 관전 시점'
                      : '클릭해 이 플레이어 시점으로 전환'
                    : rel === 0
                      ? '클릭해 내 스탯 보기'
                      : '클릭해 스탯·프로필·친구추가·신고'
                }"`
              : '';
            const portraitUrl = resolveProfileIconUrl(st.avatarIconId, st.voiceId);
            const scoreStr = st.score > 0 ? `+${st.score}` : String(st.score);
            const cornerTag = tier
              ? `<span class="p3d-corner-tag" style="background:${tier.color}">${tier.shortKo}</span>`
              : !st.isHuman
                ? `<span class="p3d-corner-tag is-ai">AI</span>`
                : '';
            const flowerCorner =
              st.flowers.length > 0
                ? `<span class="p3d-flower-corner" title="화패 ${st.flowers.length}장">🌸${st.flowers.length}</span>`
                : '';
            return `<div class="mcr-3d-plate is-square-badge ${cls} ${preAnchors?.compact ? 'is-compact' : ''} ${isTurn ? 'is-turn' : ''} ${isOnline ? 'is-clickable-plate' : ''}" ${inspectAttr} ${plateInlineStyle(cls)}>
              <div class="p3d-avatar-box">
                <img src="${portraitUrl}" alt="" class="p3d-avatar-img" draggable="false" />
                <span class="p3d-wind-corner">${WIND_CHARS[abs]}</span>
                ${cornerTag}
                ${flowerCorner}
                ${connTag ? `<span class="p3d-conn-corner">${connTag}</span>` : ''}
              </div>
              <div class="p3d-name-bar" title="${esc(st.name)}">${esc(st.name)}</div>
              <div class="p3d-score-bar ${st.score > 0 ? 'pos' : st.score < 0 ? 'neg' : ''}">${scoreStr}</div>
            </div>`;
          })
          .join('')
      : '';

    const viewportBucket = this.getViewportOrientationBucket();
    const isPortraitMobile = viewportBucket === 'mobile_portrait';
    const isSidebarUi = this.isPanelOpenForCurrentViewport();
    const isPortraitLaneMode = isPortraitMobile && !isSidebarUi;
    const themePopoverHtml =
      !isSidebarUi && this.showThemePopover
        ? `<div class="mcr-theme-pop" id="mcr-theme-pop">${this.renderSettingsBodyHtml()}</div>`
        : '';

    const isRoundOver = snap.phase === 'round_end' || snap.phase === 'match_end';
    const isSelfWinner = isRoundOver && snap.settlement?.kind === 'hu' && snap.settlement.winnerSeat === snap.viewerSeat;
    let displayHand = hand;
    let winHandIdx = -1;
    if (isSelfWinner && snap.settlement?.winningTile !== undefined) {
      const ord = orderWinningHandForDisplay(
        snap.settlement.revealedHands[snap.viewerSeat] ?? hand,
        snap.settlement.winningTile,
      );
      displayHand = ord.winTile !== null ? [...ord.base, ord.winTile] : ord.base;
      winHandIdx = ord.winTile !== null ? displayHand.length - 1 : -1;
    }

    // Exact paipu-review drawn-tile drop key (animates top-to-bottom slide ONCE per fresh draw!)
    const drawAnimKey =
      !isRoundOver && selfSeat.hasDrawn && selfSeat.drawnTile !== null
        ? `${snap.roundIndex}:${snap.wallRemaining}:${selfSeat.drawnTile}:${selfSeat.river.length}:${selfSeat.melds.length}:${snap.actionSeq ?? snap.lastActionLabel?.seq ?? 0}`
        : '';
    const shouldAnimateDraw = Boolean(drawAnimKey && drawAnimKey !== this.lastDrawnAnimKey);
    if (shouldAnimateDraw) {
      this.lastDrawnAnimKey = drawAnimKey;
    }

    // If a new draw arrived or round ended, cancel any active tedashi gap immediately
    if (this.tedashiGap && (isRoundOver || selfSeat.hasDrawn || this.tedashiGap.roundIndex !== snap.roundIndex)) {
      if (this.tedashiGapTimer) {
        clearTimeout(this.tedashiGapTimer);
        this.tedashiGapTimer = null;
      }
      this.tedashiGap = null;
    }

    const idleProbSpacerHtml = aiMode === 'always' ? `<span class="mcr-prob-bar is-idle" aria-hidden="true"></span>` : '';
    const emptyLaneSpacerHtml = isPortraitLaneMode ? `<span class="hand-lane-ext is-empty-lane" aria-hidden="true"></span>` : '';
    const occHandMap = new Map<number, number>();
    const handTilesHtml = this.tedashiGap
      ? this.tedashiGap.tiles
          .map((t, idx) => {
            const isGapDrawn = idx === this.tedashiGap!.drawnIdx;
            if (t === null || t < 0) {
              return `<span class="hand-tile-btn is-tedashi-gap${isGapDrawn ? ' is-drawn-gap' : ''}" aria-hidden="true">${idleProbSpacerHtml}<span class="hand-tile-wrap"><span class="mj-tile hd" aria-hidden="true"></span></span>${emptyLaneSpacerHtml}</span>`;
            }
            const occ = (occHandMap.get(t) ?? 0) + 1;
            occHandMap.set(t, occ);
            const laneInfo = isPortraitLaneMode ? renderCompactTileLaneLabel(t) : null;
            const laneExtHtml = laneInfo
              ? `<span class="hand-lane-ext ${idx % 2 === 0 ? 'is-even' : 'is-odd'} ${laneInfo.suitCls}" aria-hidden="true"><span class="hl-guide"></span><span class="hl-lbl">${laneInfo.html}</span></span>`
              : '';
            return `<span class="hand-tile-btn${isGapDrawn ? ' is-drawn-gap' : ''}" data-hidx="${idx}" data-tid="${t}" data-hand-key="${t}#${occ}">${idleProbSpacerHtml}<span class="hand-tile-wrap">${renderTileSvg(t, 'hd')}</span>${laneExtHtml}</span>`;
          })
          .join('')
      : displayHand
          .map((t, idx) => {
            const occ = (occHandMap.get(t) ?? 0) + 1;
            occHandMap.set(t, occ);
            const isWinEndTile = idx === winHandIdx;
            const isLastDrawn = isWinEndTile || (idx === displayHand.length - 1 && selfSeat.hasDrawn);
            const isFreshDrawAnim = isLastDrawn && !isWinEndTile && shouldAnimateDraw;
            const isSelected = this.selectedTileIdx === idx;
            const isTenpaiDiscard = this.lobbyPrefs.showTenpaiAssist && snap.discardTenpaiMap.has(t);
            const has8Fan = isTenpaiDiscard && snap.discardTenpaiMap.get(t)!.hasEligible8FanWait;
            const canReorder = !this.lobbyPrefs.autoSort && !isLastDrawn && !isRoundOver;

            // paipu-review hand-top vertical AI probability bar
            const prob = probByTile.get(t) ?? 0;
            const probPct = Math.round(prob * 100);
            const barH = probPct >= 1 ? Math.max(3, Math.round(Math.min(1, prob) * 34)) : 0;
            const isBest = Boolean(canDiscard && bestDiscardTile !== null && bestDiscardTile === t);
            const probBarHtml =
              aiMode === 'always'
                ? canDiscard
                  ? `<span class="mcr-prob-bar ${isBest ? 'is-best' : ''}">${probPct >= 1 ? `<span class="mcr-prob-lbl">${probPct}%</span><span class="mcr-prob-fill" style="height:${barH}px"></span>` : ''}</span>`
                  : `<span class="mcr-prob-bar is-idle" aria-hidden="true"></span>`
                : '';

            // paipu-review hand-under 8-fan Ron deal-in risk bar
            let dealInHtml = '';
            if (hasDealInRow && handDealIn) {
              const di = handDealIn[t];
              if (di !== undefined) {
                const diPct = di * 100;
                const diTxt = diPct < 0.1 ? '0%' : diPct < 10 ? `${diPct.toFixed(1)}%` : `${Math.round(diPct)}%`;
                const tone = diPct >= 7 ? 'is-danger' : diPct >= 2 ? 'is-warn' : 'is-safe';
                const fillW = Math.max(4, Math.min(100, Math.round((diPct / 15) * 100)));
                dealInHtml = `<span class="mcr-di-under ${tone}" title="8점 론 방총률 ${diTxt}"><span class="di-track"><span class="di-fill" style="width:${fillW}%"></span></span><span class="di-pct">${diTxt}</span></span>`;
              } else {
                dealInHtml = `<span class="mcr-di-under is-empty"></span>`;
              }
            }

            const cls = [
              canDiscard ? 'is-clickable' : '',
              canReorder ? 'is-draggable' : '',
              isLastDrawn ? 'is-drawn-gap' : '',
              isFreshDrawAnim ? 'is-drawn-anim' : '',
              isWinEndTile ? 'is-win-end-btn' : '',
              isWinEndTile && this.ronLandingPending ? 'is-ron-landing-hidden' : '',
              isSelected ? 'is-selected' : '',
              isTenpaiDiscard ? (has8Fan ? 'is-tp-8' : 'is-tp-low') : '',
              isBest ? 'is-ai-rec' : '',
            ]
              .filter(Boolean)
              .join(' ');
            const dot = isTenpaiDiscard
              ? `<span class="tp-dot ${has8Fan ? 'ok' : 'low'}" title="${has8Fan ? '최소 8점 충족 텐파이' : '8점 미만 텐파이'}"></span>`
              : '';
            const tileSvgHtml = renderTileSvg(t, 'hd', isWinEndTile ? 'is-win-tile' : '');
            const tileInnerHtml = isLastDrawn && !isWinEndTile
              ? `<span class="mcr-draw-clip">${tileSvgHtml}</span>`
              : tileSvgHtml;
            const laneInfo = isPortraitLaneMode ? renderCompactTileLaneLabel(t) : null;
            const laneExtHtml = laneInfo
              ? `<span class="hand-lane-ext ${idx % 2 === 0 ? 'is-even' : 'is-odd'} ${laneInfo.suitCls}" aria-hidden="true"><span class="hl-guide"></span><span class="hl-lbl">${laneInfo.html}</span></span>`
              : '';
            return `<button class="hand-tile-btn ${cls}" data-hidx="${idx}" data-tid="${t}" data-hand-key="${t}#${occ}" data-can-click="${canDiscard ? '1' : '0'}" data-can-reorder="${canReorder ? '1' : '0'}" type="button">
              ${probBarHtml}
              <span class="hand-tile-wrap">${dot}${tileInnerHtml}</span>
              ${dealInHtml}
              ${laneExtHtml}
            </button>`;
          })
          .join('');

    // Reserve exact pixel-identical drawn-tile slot when not holding a drawn tile (0.000px horizontal drift!)
    const needDrawnSpacer = !this.tedashiGap && !selfSeat.hasDrawn && !isSelfWinner && displayHand.length % 3 === 1;
    const handHtml = needDrawnSpacer
      ? `${handTilesHtml}<span class="hand-tile-btn is-drawn-gap is-spacer" aria-hidden="true">${idleProbSpacerHtml}<span class="hand-tile-wrap"><span class="mj-tile hd" aria-hidden="true"></span></span>${emptyLaneSpacerHtml}</span>`
      : handTilesHtml;

    const selfMeldsHtml = !is3d
      ? selfSeat.melds
          .map((m) =>
            renderMeldBlockHtml(m, selfSeat.seat, 'ml', {
              revealed: isRoundOver,
              animateAnkanReveal: isRoundOver,
              highlightTileId: this.lobbyPrefs.showTenpaiAssist ? this.hoveredTileId : null,
              isOwner: true,
            }),
          )
          .join('')
      : '';

    const hasWaitsDock = this.lobbyPrefs.showTenpaiAssist && snap.currentTenpaiWaits.length > 0;
    const aiHudLabel = aiMode === 'always' ? 'AI상시' : aiMode === 'after' ? 'AI직후' : 'AI끔';
    const actionDockHtml = this.renderActionDockHtml(snap);
    const hasActionDock = Boolean(actionDockHtml);
    const muted = playAudio.isAllMuted();
    const svgVol = muted
      ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`
      : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;
    const svgImmersive = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>`;
    const svgExitImmersive = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/></svg>`;
    const svgOrient = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="6" width="18" height="12" rx="2"/><line x1="17" y1="10" x2="17" y2="14"/></svg>`;
    const isMobOrient = isMobileOrientationControlDevice();

    this.container.innerHTML = `
      <div class="mcr-play-shell ${isSidebarUi ? 'is-layout-sidebar' : 'is-layout-overlay'} ${this.immersiveMode ? 'is-immersive' : ''} ${is3d ? 'is-mode-3d' : 'is-mode-2d'}" ${stageLook.dataAttrs}>
        <div class="mcr-hud-bar">
          <div class="hud-left-grp">
            <button class="mp-btn mp-btn-sm hud-exit-pill" id="tb-exit" title="로비로 돌아가기">종료</button>
            ${
              isOnline && !isSpectator && snap.onlineMode === 'friend' && snap.phase !== 'match_end'
                ? `<button class="mp-btn mp-btn-sm mp-btn-danger" id="tb-friend-end-vote" title="우인전 실제 플레이어 투표를 통해 대국을 조기 종료합니다">${
                    snap.seats.filter((s) => s.isHuman).length <= 1 ? '대국 종료' : '종료 투표'
                  }</button>`
                : ''
            }
            <div class="hud-round-pill">
              <b>${WIND_CHARS[snap.roundWind]}${snap.roundNumber}局</b>
              <span class="hud-desk-only">${snap.roundIndex + 1}/${snap.totalRounds}국</span>
              <span><em class="hud-desk-only">남은 패 </em><b>${snap.wallRemaining}</b><em class="hud-unit-jang">장</em></span>
            </div>
          </div>
          <div class="hud-right-grp">
            <button class="mp-btn mp-btn-sm hud-view-switch ${is3d ? 'is-3d' : 'is-2d'}" id="tb-toggle-3d" title="3D 입체 / 2D 평면 시점 전환" aria-label="3D 2D 시점 전환">
              <span class="hvs-opt ${is3d ? 'is-active' : ''}">3D</span>
              <span class="hvs-opt ${!is3d ? 'is-active' : ''}">2D</span>
            </button>
            ${
              isMobOrient && !isOnline
                ? `<button class="mp-btn mp-btn-sm hud-view-switch hud-orient-switch ${this.mobileOrientationPref === 'landscape' ? 'is-land' : 'is-port'}" id="tb-orient" title="가로·세로 화면 방향 전환" aria-label="가로 세로 전환">
                    <span class="hvs-opt ${this.mobileOrientationPref === 'landscape' ? 'is-active' : ''}">가로</span>
                    <span class="hvs-opt ${this.mobileOrientationPref === 'portrait' ? 'is-active' : ''}">세로</span>
                  </button>`
                : ''
            }
            <button class="mp-btn mp-btn-sm hud-view-switch hud-layout-switch ${isSidebarUi ? 'is-panel' : 'is-full'}" id="tb-layout-btn" title="AI·설정 패널 UI ↔ 전체 화면 UI 전환" aria-label="패널 전체 전환">
              <span class="hvs-opt ${isSidebarUi ? 'is-active' : ''}">패널</span>
              <span class="hvs-opt ${!isSidebarUi ? 'is-active' : ''}">전체</span>
            </button>
            ${
              aiAssistAllowed
                ? `<button class="mp-btn mp-btn-sm hud-ai-pill ${aiMode !== 'off' ? 'is-on' : ''}" id="tb-ai-mode" title="단축키 A">${aiHudLabel}</button>
                   <button class="mp-btn mp-btn-sm hud-desk-only ${this.lobbyPrefs.showDealInBar ? 'is-on' : ''}" id="tb-dealin">위험도</button>
                   <button class="mp-btn mp-btn-sm hud-desk-only ${this.lobbyPrefs.showYakuRoadmap ? 'is-on' : ''}" id="tb-roadmap" title="목표 역 어시스트 ON/OFF">목표 역</button>`
                : ''
            }
            <button class="mp-btn mp-btn-sm hud-icon-pill ${!muted ? 'is-on' : ''}" id="tb-mute" title="${muted ? '소리 켜기' : '음소거'}" aria-label="음소거 전환">${svgVol}</button>
            <button class="mp-btn mp-btn-sm hud-immersive-pill" id="tb-immersive" title="몰입 모드 (상단바·우측 패널 숨기고 탁자 전체화면)">${svgImmersive}<span>몰입</span></button>
            <button class="mp-btn mp-btn-sm mp-btn-yaku hud-desk-only" id="tb-yaku-guide" title="단축키 Y">역 도감</button>
            ${
              isOnline && !isSpectator && selfSeat.userId
                ? `<button class="mp-btn mp-btn-sm" id="tb-online-stats" title="내 단위전·우인전 상세 스탯 및 역 달성 기록 보기">스탯</button>`
                : ''
            }
            ${!isStandalonePwa() ? `<button class="mp-btn mp-btn-sm hud-desk-only ${isFullscreenActive() ? 'is-on' : ''}" id="tb-fullscreen" title="전체화면 전환 (모바일 주소창 숨김)">${isFullscreenActive() ? '창모드' : '전체화면'}</button>` : ''}
            <button class="mp-btn mp-btn-sm hud-desk-only" id="tb-feedback" title="대국 중 버그 제보 · 기능 건의 (Discord 전달)">피드백</button>
            <button class="mp-btn mp-btn-sm ${(!isSidebarUi && this.showThemePopover) || (isSidebarUi && this.rightPanelTab === 'settings') ? 'is-on' : ''}" id="tb-theme-btn">설정</button>
          </div>
          ${themePopoverHtml}
        </div>

        <div class="mcr-play-body">
          <div class="mcr-play-main ${is3d ? 'is-3d-floating' : ''}">
            <div class="mcr-stage pr-play-stage ${is3d ? 'is-3d is-tilt-3d' : 'is-2d'}" id="mcr-stage" ${stageLook.dataAttrs} style="${stageLook.stageStyle}">
              ${
                is3d
                  ? `<div class="mcr-3d-mount" id="mcr-3d-mount"></div>${oppHudHtml}`
                  : renderMcrBoard2DHtml(snap, {
                      showTsumogiri: this.lobbyPrefs.showTsumogiri,
                      highlightTileId: this.lobbyPrefs.showTenpaiAssist ? this.hoveredTileId : null,
                      outerStyleAttr: stageLook.outerStyleAttr,
                    })
              }

              ${
                this.immersiveMode
                  ? `<button type="button" class="mcr-immersive-exit-btn" id="tb-exit-immersive" title="몰입 모드 해제 (ESC)" aria-label="몰입 모드 해제">${svgExitImmersive}</button>`
                  : ''
              }

              ${!isPortraitMobile ? this.renderLeftAutoDockHtml(aiAssistAllowed, isSpectator) : ''}
              ${this.renderOnlineStageOverlaysHtml(snap)}

              ${
                hasWaitsDock
                  ? `<button type="button" class="mcr-wait-dock-btn ${this.waitPopPinned ? 'is-open' : ''}" id="mcr-wait-dock-btn" title="현재 텐파이 대기패 보기">
                      <span class="wd-q">?</span><span>대기패 ${snap.currentTenpaiWaits.length}종</span>
                    </button>`
                  : ''
              }

              ${this.renderTenpaiTooltipHtml(snap)}
              <div class="mcr-drag-hint" id="mcr-drag-hint" aria-hidden="true">놓으면 타패</div>
              ${actionDockHtml}
              ${this.renderMyHandTimerHtml(snap, hasActionDock)}
              ${this.renderOnlinePingChipHtml(snap)}
              ${this.renderCoachBarHtml(snap)}
              ${this.renderAfterDiscardPortalHtml()}
            </div>

            <div class="mcr-self-dock ${hasDealInRow ? 'has-dealin' : ''} ${aiMode === 'always' ? 'has-ai-bars' : ''} ${isPortraitLaneMode ? 'is-portrait-lanes' : ''} ${is3d && isSelfWinner ? 'is-hora-3d-hidden' : ''}">
              ${this.renderYakuRoadmapHtml(snap)}
              ${
                !is3d
                  ? `<div class="self-badge ${snap.currentSeat === snap.viewerSeat && snap.phase === 'turn' ? 'is-turn' : ''} ${isOnline ? 'is-clickable-plate' : ''}" ${isOnline ? `data-inspect-seat="${snap.viewerSeat}" title="클릭해 내 스탯 보기"` : ''}>
                      <img src="${esc(resolveProfileIconUrl(selfSeat.avatarIconId, selfSeat.voiceId))}" alt="" class="self-badge-avatar" draggable="false" />
                      <span class="mcr-wind-chip">${WIND_NAMES_KO[selfSeat.seat]}가</span>
                      <strong>${esc(selfSeat.name)}</strong>
                      <span class="self-score ${selfSeat.score > 0 ? 'pos' : selfSeat.score < 0 ? 'neg' : ''}">${selfSeat.score > 0 ? `+${selfSeat.score}` : selfSeat.score}</span>
                      ${renderFlowerBadgeHtml(selfSeat.flowers.length)}
                    </div>`
                  : ''
              }
              <div class="self-hand-row">
                <div class="self-hand-strip ${!this.lobbyPrefs.autoSort ? 'is-manual-sort' : ''}" id="self-hand-strip">
                  ${handHtml}
                </div>
                ${selfMeldsHtml ? `<div class="self-melds-strip">${selfMeldsHtml}</div>` : ''}
              </div>
              ${
                isPortraitMobile && !isSpectator
                  ? `<div class="mcr-portrait-under-dock">${this.renderLeftAutoDockHtml(aiAssistAllowed, isSpectator)}</div>`
                  : ''
              }
            </div>
          </div>

          ${this.renderRightPanelHtml(snap)}
        </div>

        ${this.renderSettlementModalHtml(snap)}
      </div>
    `;

    if (this.pendingSelfHandFlip) {
      const flip = this.pendingSelfHandFlip;
      this.pendingSelfHandFlip = null;
      this.animateSelfHandFlipGlide(flip.before, {
        durationMs: flip.durationMs,
        staggerMs: flip.staggerMs,
        liftArc: flip.liftArc,
        drawnKey: flip.drawnKey,
        movedKey: flip.movedKey,
      });
    }

    if (prevStampScrollTop > 0) {
      const stampScrollEl = this.container.querySelector<HTMLElement>('.msh-panel-inner');
      if (stampScrollEl) stampScrollEl.scrollTop = prevStampScrollTop;
    }
    if (this.ronLandingPending && !is3d) {
      this.container
        .querySelectorAll<HTMLElement>('[data-tsumo-win-tile="1"]')
        .forEach((el) => el.classList.add('is-ron-landing-hidden'));
    }

    const activeImg = getActiveCustomMatItem(this.appearancePrefs);
    if (is3d) {
      if (this.cleanup2dScaler) {
        this.cleanup2dScaler();
        this.cleanup2dScaler = null;
      }
      const mount = this.container.querySelector<HTMLElement>('#mcr-3d-mount');
      if (mount) {
        // Keep 3D canvas & McrTable3DRenderer ALIVE across renders so discard flights,
        // meld pond-ripples, and Hora shockwaves animate smoothly at 60 FPS!
        if (!this.persistent3dCanvas || !this.renderer3d) {
          const cv = document.createElement('canvas');
          cv.id = 'mcr-3d-canvas';
          cv.className = 'mcr-3d-canvas';
          this.persistent3dCanvas = cv;
          this.renderer3d = new McrTable3DRenderer(cv);
          this.resizeObserver?.disconnect();
          this.resizeObserver = new ResizeObserver(() => {
            if (this.lastSnap) {
              this.renderer3d?.render(this.lastSnap);
              this.position3DPlates();
              if (this.fxPortalHost) this.positionPortalToStage(this.fxPortalHost);
              if (this.afterPortalHost && this.afterFeedback) {
                this.positionPortalToStage(this.afterPortalHost);
              }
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
        this.renderer3d.setVisualOptions({
          showTsumogiri: this.lobbyPrefs.showTsumogiri,
          highlightTileId: this.lobbyPrefs.showTenpaiAssist ? this.hoveredTileId : null,
        });
        if (this.pendingHoraFxCall) {
          const p = this.pendingHoraFxCall;
          this.pendingHoraFxCall = null;
          this.renderer3d.triggerHoraFx(p.kind, p.rel, p.opts);
        }
        this.renderer3d.render(snap);
        this.position3DPlates();
      }
    } else {
      this.cleanup3dOnly();
      if (this.cleanup2dScaler) {
        this.cleanup2dScaler();
        this.cleanup2dScaler = null;
      }
      this.cleanup2dScaler = attachBoard2DScaler(this.container);
    }

    if (this.fxPortalHost) this.positionPortalToStage(this.fxPortalHost);
    if (this.afterPortalHost && this.afterFeedback) {
      this.positionPortalToStage(this.afterPortalHost);
    }

    // Anchor overlay settings popover directly underneath the `설정` button (`#tb-theme-btn`)!
    if (!isSidebarUi && this.showThemePopover) {
      const pop = this.container.querySelector<HTMLElement>('#mcr-theme-pop');
      const btn = this.container.querySelector<HTMLElement>('#tb-theme-btn');
      if (pop && btn) {
        const br = btn.getBoundingClientRect();
        if (isOnlineForcedLandscapeActive()) {
          const shell = this.container.querySelector<HTMLElement>('.mcr-play-shell');
          const shellW = shell?.clientWidth || Math.max(window.innerWidth, window.innerHeight);
          const sr = shell?.getBoundingClientRect();
          const pw = Math.min(370, shellW - 24);
          const btnCenterX = br.top - (sr?.top ?? 0) + br.height * 0.5;
          const btnBottomY = (sr?.right ?? window.innerWidth) - br.left;
          const left = Math.max(12, Math.min(shellW - pw - 12, btnCenterX - pw * 0.5));
          pop.style.left = `${Math.round(left)}px`;
          pop.style.right = 'auto';
          pop.style.top = `${Math.round(btnBottomY + 6)}px`;
        } else {
          const pw = Math.min(370, window.innerWidth - 24);
          const left = Math.max(12, Math.min(window.innerWidth - pw - 12, br.left + br.width * 0.5 - pw * 0.5));
          pop.style.left = `${Math.round(left)}px`;
          pop.style.right = 'auto';
          pop.style.top = `${Math.round(br.bottom + 6)}px`;
        }
      }
    }

    this.bindEvents(snap, canDiscard);
    this.refreshOnlineTimerDom();
  }

  private async resolveReadyNeuralCoachId(preferred: string | null): Promise<string | null> {
    const [statuses, vaultFiles] = await Promise.all([
      inspectAllModelStatuses(),
      listVaultModels(),
    ]);
    const readyIds = new Set<string>(
      statuses.filter((s) => s.ready && isNeuralCatalogEntry(s.entry)).map((s) => s.entry.id),
    );
    for (const cm of vaultFiles) {
      if (cm.customModelId) readyIds.add(cm.customModelId);
    }
    if (preferred && isCoachAndReviewAllowedModelId(preferred) && readyIds.has(preferred)) {
      return preferred;
    }
    for (const id of [
      DEFAULT_COACH_MODEL_ID,
      'kdens3-master',
      'kd10-s8',
      'kdens3-fold',
      'arthals-resnet20',
      'kdens-s0',
      'rl-league-l7b',
      'aug-bc-s0',
      'mars-transformer-bc',
      'fieldclone-def',
    ]) {
      if (readyIds.has(id)) return id;
    }
    return readyIds.values().next().value ?? null;
  }

  private setAiCoachModeExplicit(next: LiveAiCoachMode): void {
    if (next === 'off') {
      this.lobbyPrefs.aiCoachMode = 'off';
      this.lobbyPrefs.aiCoachModeExplicit = true;
      saveLobbyPrefs(this.lobbyPrefs);
      this.session.setOptions({ coachModelId: null });
      this.render();
      return;
    }

    void this.resolveReadyNeuralCoachId(this.lobbyPrefs.coachModelId).then((readyCoachId) => {
      if (!readyCoachId) {
        this.lobbyPrefs.aiCoachMode = 'off';
        saveLobbyPrefs(this.lobbyPrefs);
        this.session.setOptions({ coachModelId: null });
        window.alert(
          '실시간 AI 코칭은 딥러닝 AI 모델이 필요해요 (초급·중급 기초 봇 사용 불가). 모델 보관함에서 딥러닝 AI를 먼저 다운로드해 주세요.',
        );
        this.render();
        return;
      }
      this.lobbyPrefs.aiCoachMode = next;
      this.lobbyPrefs.aiCoachModeExplicit = true;
      this.lobbyPrefs.coachModelId = readyCoachId;
      saveLobbyPrefs(this.lobbyPrefs);
      this.session.setOptions({ coachModelId: readyCoachId });
      this.render();
    });
  }

  private cycleAiCoachMode(): void {
    const order: LiveAiCoachMode[] = ['off', 'after', 'always'];
    const curIdx = order.indexOf(this.lobbyPrefs.aiCoachMode);
    const next = order[(curIdx + 1) % order.length];
    this.setAiCoachModeExplicit(next);
  }

  private triggerQuickPassOrTsumogiri(snap: McrTableSnapshot): void {
    const legal = snap.viewerLegalActions;
    if (legal.length === 0) return;
    // 자동 화료 ON 상태에서 화료 가능하면 우클릭·더블탭 시 절대 쯔모기리/패스하지 않고 즉시 화료!
    const autoHu = this.getAutoHuAction(snap);
    if (autoHu) {
      void this.dispatchHumanAction(autoHu);
      return;
    }
    if (snap.phase === 'claim' || snap.phase === 'robbing_kong') {
      const skip = legal.find((a) => a.type === 'skip');
      if (skip) void this.dispatchHumanAction(skip);
      return;
    }
    if (snap.phase === 'turn' && snap.currentSeat === snap.viewerSeat) {
      const drawn = snap.seats[snap.viewerSeat].drawnTile;
      if (drawn !== null) {
        const disc = legal.find((a) => a.type === 'discard' && a.tile === drawn);
        if (disc) void this.dispatchHumanAction(disc);
      }
    }
  }

  private bindEvents(snap: McrTableSnapshot, canDiscard: boolean): void {
    if (snap.abortedReason) {
      playAudio.stopYakuSequence();
      this.onExitLobby();
      return;
    }

    this.container.querySelector('#tb-exit')?.addEventListener('click', () => {
      playAudio.stopYakuSequence();
      this.onExitLobby();
    });
    this.container.querySelector('#tb-friend-end-vote')?.addEventListener('click', () => {
      if (this.session instanceof RemoteWsMcrSession) {
        this.session.sendEndVote('propose');
      }
    });
    this.container.querySelector('#btn-vote-end-accept')?.addEventListener('click', () => {
      if (this.session instanceof RemoteWsMcrSession) {
        this.session.sendEndVote('accept');
      }
    });
    this.container.querySelector('#btn-vote-end-decline')?.addEventListener('click', () => {
      if (this.session instanceof RemoteWsMcrSession) {
        this.session.sendEndVote('decline');
      }
    });

    this.container.querySelector('#tb-toggle-3d')?.addEventListener('click', () => {
      this.appearancePrefs.mode = this.appearancePrefs.mode === '3d' ? '2d' : '3d';
      markTableModeExplicit(this.appearancePrefs.mode);
      saveTableAppearance(this.appearancePrefs);
      this.render();
    });

    this.container.querySelector('#tb-immersive')?.addEventListener('click', () => {
      this.immersiveMode = true;
      this.showThemePopover = false;
      enterImmersiveTableModeOnMobile();
      this.render();
    });

    this.container.querySelector('#tb-exit-immersive')?.addEventListener('click', () => {
      this.immersiveMode = false;
      this.render();
    });

    this.container.querySelector('#tb-orient')?.addEventListener('click', () => {
      this.mobileOrientationPref = this.mobileOrientationPref === 'landscape' ? 'portrait' : 'landscape';
      if (this.mobileOrientationPref === 'portrait') {
        this.immersiveMode = false;
        void exitFullscreenSafe();
        setPreferredScreenOrientation('portrait');
      } else {
        setPreferredScreenOrientation('landscape', { fromUserGesture: true });
        enterImmersiveTableModeOnMobile();
      }
      this.onMobileOrientationChange?.(this.mobileOrientationPref);
      this.lastViewportBucket = this.getViewportOrientationBucket();
      this.render();
    });

    this.container.querySelector('#tb-layout-btn')?.addEventListener('click', () => {
      const bucket = this.getViewportOrientationBucket();
      if (bucket === 'mobile_portrait') {
        this.portraitPanelOpen = !this.portraitPanelOpen;
      } else if (bucket === 'mobile_landscape') {
        this.landscapePanelOpen = !this.landscapePanelOpen;
      } else {
        this.lobbyPrefs.tableUiLayout = this.lobbyPrefs.tableUiLayout === 'sidebar' ? 'overlay' : 'sidebar';
        this.lobbyPrefs.tableUiLayoutExplicit = true;
        saveLobbyPrefs(this.lobbyPrefs);
      }
      this.showThemePopover = false;
      this.render();
    });

    this.container.querySelector('#tb-theme-btn')?.addEventListener('click', () => {
      if (this.isPanelOpenForCurrentViewport()) {
        this.rightPanelTab = this.rightPanelTab === 'settings' ? 'ai' : 'settings';
      } else {
        this.showThemePopover = !this.showThemePopover;
      }
      this.render();
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-rp-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.rightPanelTab = btn.dataset.rpTab === 'settings' ? 'settings' : 'ai';
        this.render();
      });
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-rp-aimode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.setAiCoachModeExplicit(btn.dataset.rpAimode as LiveAiCoachMode);
      });
    });

    bindAppearanceControls(this.container, this.appearancePrefs, () => {
      if (this.session.kind === 'remote_ws') {
        try {
          localStorage.setItem('mp_online_2d_explicit', this.appearancePrefs.mode === '2d' ? '1' : '0');
        } catch {
          // ignore
        }
      }
      this.render();
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-pop-discard-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.lobbyPrefs.oneClickDiscard = btn.dataset.popDiscardMode === 'one';
        this.lobbyPrefs.oneClickDiscardExplicit = true;
        saveLobbyPrefs(this.lobbyPrefs);
        this.render();
      });
    });
    this.container.querySelector<HTMLInputElement>('#pop-right-click')?.addEventListener('change', (e) => {
      this.lobbyPrefs.rightClickPass = (e.target as HTMLInputElement).checked;
      saveLobbyPrefs(this.lobbyPrefs);
    });
    this.container.querySelector<HTMLInputElement>('#pop-double-tap')?.addEventListener('change', (e) => {
      this.lobbyPrefs.doubleTapPass = (e.target as HTMLInputElement).checked;
      saveLobbyPrefs(this.lobbyPrefs);
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-pop-after-style]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.lobbyPrefs.aiAfterUiStyle = btn.dataset.popAfterStyle === 'card' ? 'card' : 'float';
        saveLobbyPrefs(this.lobbyPrefs);
        this.render();
      });
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-pop-pace]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pace = btn.dataset.popPace as AiPaceMode;
        this.lobbyPrefs.aiPace = pace;
        this.lobbyPrefs.aiDelayMs = aiPaceToBaseDelayMs(pace);
        saveLobbyPrefs(this.lobbyPrefs);
        this.session.setOptions({ aiPace: pace, aiDelayMs: this.lobbyPrefs.aiDelayMs });
        this.render();
      });
    });

    bindAudioMixerEvents(this.container, {
      previewVoiceId: this.lobbyPrefs.humanVoiceId,
      onToggleOpen: (open) => {
        this.audioMixerOpen = open;
      },
      onAudioChanged: () => {
        this.render();
      },
    });

    this.container.querySelector('#pop-open-yaku')?.addEventListener('click', () => {
      this.showThemePopover = false;
      openYakuGuideModal();
    });
    this.container.querySelector('#pop-toggle-fs')?.addEventListener('click', () => {
      this.showThemePopover = false;
      void toggleAppFullscreen().then(() => this.render());
    });
    this.container.querySelector('#pop-open-feedback')?.addEventListener('click', () => {
      this.showThemePopover = false;
      openFeedbackModal({
        currentView: snap.sessionKind === 'remote_ws' ? 'online_table' : 'ai_table',
        extraMeta: {
          국: `${snap.roundIndex + 1}/${snap.totalRounds}`,
          시점: this.appearancePrefs.mode.toUpperCase(),
        },
      });
    });

    this.container.querySelector<HTMLInputElement>('#pop-dealin')?.addEventListener('change', (e) => {
      this.lobbyPrefs.showDealInBar = (e.target as HTMLInputElement).checked;
      saveLobbyPrefs(this.lobbyPrefs);
      this.session.setOptions({ showDealIn: this.lobbyPrefs.showDealInBar });
      this.render();
    });
    this.container.querySelector<HTMLInputElement>('#pop-roadmap')?.addEventListener('change', (e) => {
      this.lobbyPrefs.showYakuRoadmap = (e.target as HTMLInputElement).checked;
      saveLobbyPrefs(this.lobbyPrefs);
      this.render();
    });
    this.container.querySelector<HTMLInputElement>('#pop-tsumogiri')?.addEventListener('change', (e) => {
      this.lobbyPrefs.showTsumogiri = (e.target as HTMLInputElement).checked;
      saveLobbyPrefs(this.lobbyPrefs);
      this.render();
    });

    this.container.querySelector('#tb-ai-mode')?.addEventListener('click', () => this.cycleAiCoachMode());
    this.container.querySelector('#tb-dealin')?.addEventListener('click', () => {
      this.lobbyPrefs.showDealInBar = !this.lobbyPrefs.showDealInBar;
      saveLobbyPrefs(this.lobbyPrefs);
      this.session.setOptions({ showDealIn: this.lobbyPrefs.showDealInBar });
      this.render();
    });
    const toggleYakuRoadmap = () => {
      this.lobbyPrefs.showYakuRoadmap = !this.lobbyPrefs.showYakuRoadmap;
      saveLobbyPrefs(this.lobbyPrefs);
      this.render();
    };
    this.container.querySelector('#tb-roadmap')?.addEventListener('click', toggleYakuRoadmap);
    this.container.querySelector('#dock-roadmap')?.addEventListener('click', toggleYakuRoadmap);
    this.container.querySelector('#yr-hide-btn')?.addEventListener('click', toggleYakuRoadmap);
    this.container.querySelector('#tb-yaku-guide')?.addEventListener('click', () => openYakuGuideModal());
    this.container.querySelector('#tb-online-stats')?.addEventListener('click', () => {
      const me = snap.seats[snap.viewerSeat];
      if (!me?.userId) return;
      openOnlineStatsModal({
        userId: me.userId,
        fallbackName: me.name,
        initialMode: snap.onlineMode ?? 'ranked',
        initialLength: snap.matchLength ?? 'all',
        initialStats: this.inspectedStatsCache.get(me.userId) ?? null,
      });
    });
    this.container.querySelector('#tb-fullscreen')?.addEventListener('click', () => {
      void toggleAppFullscreen().then(() => {
        const btn = this.container.querySelector<HTMLButtonElement>('#tb-fullscreen');
        if (btn) {
          btn.classList.toggle('is-on', isFullscreenActive());
          btn.textContent = isFullscreenActive() ? '창모드' : '전체화면';
        }
      });
    });
    this.container.querySelector('#tb-feedback')?.addEventListener('click', () => {
      const isOnlineSnap = snap.sessionKind === 'remote_ws';
      openFeedbackModal({
        currentView: isOnlineSnap ? 'online_table' : 'ai_table',
        extraMeta: isOnlineSnap
          ? {
              국면: `${WIND_CHARS[snap.roundWind]}${snap.roundNumber}국 (${snap.roundIndex + 1}/${snap.totalRounds})`,
              시점: this.appearancePrefs.mode.toUpperCase(),
              모드: snap.onlineMode ?? 'ranked',
            }
          : {
              국면: `${WIND_CHARS[snap.roundWind]}${snap.roundNumber}국 (${snap.roundIndex + 1}/${snap.totalRounds})`,
              시점: this.appearancePrefs.mode.toUpperCase(),
              AI코치: this.lobbyPrefs.aiCoachMode,
              상대: snap.seats.filter((s) => !s.isHuman).map((s) => s.name).join(', '),
            },
      });
    });

    this.container.querySelector('#tb-mute')?.addEventListener('click', () => {
      playAudio.toggleAllMute();
      this.render();
    });

    // Right-click (anywhere on tabletop) & Double-click / Mobile double-tap tsumogiri/pass
    const shellEl = this.container.querySelector<HTMLElement>('.mcr-play-shell');
    if (shellEl) {
      shellEl.addEventListener('contextmenu', (e) => {
        if (!this.lobbyPrefs.rightClickPass) return;
        const target = e.target as HTMLElement;
        if (target.closest('input, textarea, select, .mcr-theme-pop, .mp-modal')) return;
        e.preventDefault();
        this.triggerQuickPassOrTsumogiri(snap);
      });
    }
    const stageEl = this.container.querySelector<HTMLElement>('#mcr-stage');
    if (stageEl) {
      // Tap stage after 1.4s of 3D Hora showcase to optionally open settlement modal early
      stageEl.addEventListener('click', (e) => {
        if (!this.settlementDelayActive) return;
        if ((e.target as HTMLElement).closest('button, .mcr-theme-pop')) return;
        const minWaitMs = this.lastSnap?.settlement?.kind === 'draw' ? 500 : 1400;
        if (performance.now() - this.settlementDelayStartedAt < minWaitMs) return;
        if (this.settlementDelayTimer) {
          clearTimeout(this.settlementDelayTimer);
          this.settlementDelayTimer = null;
        }
        this.settlementDelayActive = false;
        this.render();
        if (this.lastSnap?.settlement?.kind === 'hu') {
          this.startSettlementYakuReveal(this.lastSnap);
        }
      });

      // Prevent accidental browser text highlighting when double-clicking stage
      stageEl.addEventListener('mousedown', (e) => {
        if (e.detail >= 2) e.preventDefault();
      });
      stageEl.addEventListener('dblclick', (e) => {
        if (!this.lobbyPrefs.doubleTapPass) return;
        if ((e.target as HTMLElement).closest('button, .mcr-theme-pop')) return;
        e.preventDefault();
        this.triggerQuickPassOrTsumogiri(snap);
      });
      stageEl.addEventListener(
        'touchend',
        (e) => {
          if (!this.lobbyPrefs.doubleTapPass) return;
          if ((e.target as HTMLElement).closest('button, .mcr-theme-pop')) return;
          if (performance.now() < this.suppressHandClickUntil) return;
          const now = Date.now();
          if (now - this.lastTouchTapAt <= 320) {
            this.lastTouchTapAt = 0;
            e.preventDefault();
            this.triggerQuickPassOrTsumogiri(snap);
          } else {
            this.lastTouchTapAt = now;
          }
        },
        { passive: false },
      );
    }

    // Exact 6-option left convenience slide-out dock
    this.container.querySelector('#dock-auto-sort')?.addEventListener('click', () => {
      const animateSortBack = !this.lobbyPrefs.autoSort;
      if (animateSortBack) {
        const cap = this.captureSelfHandRects();
        if (cap.rects.size > 0) {
          this.pendingSelfHandFlip = {
            before: cap.rects,
            drawnKey: null,
            durationMs: 340,
            staggerMs: 12,
            liftArc: true,
          };
        }
      }
      this.lobbyPrefs.autoSort = !this.lobbyPrefs.autoSort;
      saveLobbyPrefs(this.lobbyPrefs);
      this.render();
    });
    this.container.querySelector('#dock-auto-hu')?.addEventListener('click', () => {
      this.lobbyPrefs.autoHuForHuman = !this.lobbyPrefs.autoHuForHuman;
      saveLobbyPrefs(this.lobbyPrefs);
      const cur = this.lastSnap;
      const autoHu = cur ? this.getAutoHuAction(cur) : null;
      if (autoHu) {
        void this.dispatchHumanAction(autoHu);
        return;
      }
      this.render();
    });
    this.container.querySelector('#dock-no-call')?.addEventListener('click', () => {
      this.lobbyPrefs.noCallForHuman = !this.lobbyPrefs.noCallForHuman;
      saveLobbyPrefs(this.lobbyPrefs);
      const cur = this.lastSnap;
      if (cur && this.shouldAutoSkipNoCall(cur)) {
        const skip = cur.viewerLegalActions.find((a) => a.type === 'skip');
        if (skip) {
          void this.dispatchHumanAction(skip, { silent: true });
          return;
        }
      }
      this.render();
    });
    this.container.querySelector('#dock-auto-fl')?.addEventListener('click', () => {
      this.lobbyPrefs.autoFlowerForHuman = !this.lobbyPrefs.autoFlowerForHuman;
      saveLobbyPrefs(this.lobbyPrefs);
      this.session.setOptions({ autoFlowerForHuman: this.lobbyPrefs.autoFlowerForHuman });
      this.render();
    });
    this.container.querySelector('#dock-assist')?.addEventListener('click', () => {
      this.lobbyPrefs.showTenpaiAssist = !this.lobbyPrefs.showTenpaiAssist;
      saveLobbyPrefs(this.lobbyPrefs);
      this.render();
    });
    this.container.querySelector('#dock-ai-mode')?.addEventListener('click', () => this.cycleAiCoachMode());
    this.container.querySelector('#dock-toggle')?.addEventListener('click', () => {
      this.dockExpanded = !this.dockExpanded;
      const dockEl = this.container.querySelector<HTMLElement>('.mcr-3d-left-dock');
      if (dockEl) {
        dockEl.classList.toggle('is-expanded', this.dockExpanded);
        const drawer = dockEl.querySelector<HTMLElement>('.dock-extra-drawer');
        if (drawer) drawer.setAttribute('aria-hidden', String(!this.dockExpanded));
        const deskIco = dockEl.querySelector<HTMLElement>('.rv-dk-desk-ico');
        if (deskIco) deskIco.textContent = this.dockExpanded ? '◀' : '▶';
        const mobIco = dockEl.querySelector<HTMLElement>('.rv-dk-mob-ico');
        if (mobIco) mobIco.textContent = this.dockExpanded ? '✕ 닫기' : '⚙ 편의';
        const togBtn = dockEl.querySelector<HTMLButtonElement>('#dock-toggle');
        if (togBtn) togBtn.title = this.dockExpanded ? '접기' : '편의 옵션 더 보기 (보·텐·역)';
      } else {
        this.render();
      }
    });

    this.container.querySelector('#mcr-wait-dock-btn')?.addEventListener('click', () => {
      this.waitPopPinned = !this.waitPopPinned;
      this.render();
    });

    // Unified 60fps Pointer Controller (ported from paipu-review):
    //  - Hover / touch scrub ("드르르륵") highlights matching table tiles & tenpai waits even during opponents' turns
    //  - Drag UPWARD onto table -> smooth drag-and-drop discard (PC mouse + mobile touch)
    //  - Drag HORIZONTALLY when autoSort is OFF -> smooth 60fps live neighbor-sliding manual reorder
    //  - Tap / Click / Double-tap discard cleanly coexists with zero ghost clicks
    const handStrip = this.container.querySelector<HTMLElement>('#self-hand-strip');
    const handBtns = Array.from(this.container.querySelectorAll<HTMLButtonElement>('.hand-tile-btn'));
    const dragHintEl = this.container.querySelector<HTMLElement>('#mcr-drag-hint');
    const playMainEl = this.container.querySelector<HTMLElement>('.mcr-play-main');

    const findScrubHandBtn = (clientX: number, clientY: number): HTMLButtonElement | null => {
      const direct = document
        .elementFromPoint(clientX, clientY)
        ?.closest<HTMLButtonElement>('.hand-tile-btn');
      if (direct && !direct.classList.contains('is-tedashi-gap')) return direct;
      if (!handStrip || handBtns.length === 0) return null;
      const stripRect = handStrip.getBoundingClientRect();
      if (
        clientY < stripRect.top - 32 ||
        clientY > stripRect.bottom + 28 ||
        clientX < stripRect.left - 14 ||
        clientX > stripRect.right + 14
      ) {
        return null;
      }
      const rotated = isOnlineForcedLandscapeActive();
      let best: HTMLButtonElement | null = null;
      let bestDist = Infinity;
      for (const b of handBtns) {
        if (b.classList.contains('is-tedashi-gap')) continue;
        const r = b.getBoundingClientRect();
        if (rotated) {
          if (clientY >= r.top - 2 && clientY <= r.bottom + 2) return b;
          const d = Math.abs(clientY - (r.top + r.height * 0.5));
          if (d < bestDist && d <= r.height * 0.75) {
            bestDist = d;
            best = b;
          }
        } else {
          if (clientX >= r.left - 2 && clientX <= r.right + 2) return b;
          const d = Math.abs(clientX - (r.left + r.width * 0.5));
          if (d < bestDist && d <= r.width * 0.75) {
            bestDist = d;
            best = b;
          }
        }
      }
      return best;
    };

    const applyHoverTile = (tid: number | null) => {
      if (this.hoveredTileId === tid) return;
      this.hoveredTileId = tid;
      if (this.lobbyPrefs.showTenpaiAssist) {
        const eff = tid ?? (this.selectedTileIdx !== null ? Number(handBtns[this.selectedTileIdx]?.dataset.tid ?? NaN) : NaN);
        const effTid = Number.isFinite(eff) ? eff : null;
        this.renderer3d?.setVisualOptions({ highlightTileId: effTid });
        this.update2DSameTileHighlight(effTid);
        this.updateTenpaiBoxInPlace(snap);
      }
    };

    // Outside-to-Hand Touch/Pointer Scrubbing ("밖에 찍고 드르륵"):
    // Touch/press outside the hand (on the table/dock) and slide across the hand tiles to lift them
    // and highlight matching tiles on the 3D/2D board + Tenpai waits whenever Tenpai Assist is ON!
    if (playMainEl && handBtns.length > 0) {
      playMainEl.addEventListener('pointerdown', (downEv) => {
        if (downEv.button !== 0 && downEv.pointerType === 'mouse') return;
        const target = downEv.target as HTMLElement | null;
        if (!target) return;
        if (
          target.closest(
            '.hand-tile-btn, button, a, input, select, .mcr-3d-left-dock, .mcr-call-bar, .mcr-yaku-roadmap, .mcr-theme-pop, .mcr-3d-plate, .mcr-stamp-popover, .mcr-online-timer',
          )
        ) {
          return;
        }
        this.cleanupActiveHandGesture?.();
        const pointerId = downEv.pointerId;
        let lastScrubIdx: number | null = null;
        let didScrub = false;

        const clearAllScrub = () => {
          for (const b of handBtns) b.classList.remove('is-touch-scrub');
        };

        const onMove = (ev: PointerEvent) => {
          if (ev.pointerId !== pointerId) return;
          const el = findScrubHandBtn(ev.clientX, ev.clientY);
          if (el) {
            didScrub = true;
            const sIdx = Number(el.dataset.hidx);
            const sTid = Number(el.dataset.tid);
            if (lastScrubIdx !== sIdx) {
              lastScrubIdx = sIdx;
              clearAllScrub();
              el.classList.add('is-touch-scrub');
              if (ev.pointerType !== 'mouse') playAudio.playDraw();
              applyHoverTile(sTid);
            }
          } else if (lastScrubIdx !== null) {
            lastScrubIdx = null;
            clearAllScrub();
            applyHoverTile(null);
          }
        };

        const detach = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          clearAllScrub();
          if (didScrub) {
            applyHoverTile(null);
          }
          if (this.cleanupActiveHandGesture === detach) {
            this.cleanupActiveHandGesture = null;
          }
        };

        const onUp = (ev: PointerEvent) => {
          if (ev.pointerId !== pointerId) return;
          detach();
          if (didScrub) {
            this.lastTouchTapAt = 0;
            this.suppressHandClickUntil = performance.now() + 340;
          } else if (
            this.selectedTileIdx !== null ||
            this.hoveredTileId !== null ||
            this.waitPopPinned
          ) {
            this.selectedTileIdx = null;
            this.hoveredTileId = null;
            this.waitPopPinned = false;
            for (const b of handBtns) b.classList.remove('is-selected');
            this.renderer3d?.setVisualOptions({ highlightTileId: null });
            this.update2DSameTileHighlight(null);
            this.updateTenpaiBoxInPlace(snap);
            this.container.querySelector('#mcr-wait-dock-btn')?.classList.remove('is-open');
          }
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
        this.cleanupActiveHandGesture = detach;
      });
    }

    const executeHandDiscard = (tid: number, sourceEl?: HTMLElement | null) => {
      const autoHu = this.getAutoHuAction(snap);
      if (autoHu) {
        void this.dispatchHumanAction(autoHu);
        return;
      }
      if (!canDiscard) return;
      this.selectedTileIdx = null;
      this.hoveredTileId = null;
      void this.dispatchHumanAction({ type: 'discard', tile: tid }, { sourceEl });
    };

    if (handStrip) {
      handStrip.addEventListener('mouseleave', () => {
        applyHoverTile(null);
      });
    }

    handBtns.forEach((btn) => {
      const hidx = Number(btn.dataset.hidx);
      const tid = Number(btn.dataset.tid);
      const canClick = btn.dataset.canClick === '1';
      const canReorder = btn.dataset.canReorder === '1';

      btn.addEventListener('pointerenter', (ev) => {
        if (ev.pointerType === 'mouse') applyHoverTile(tid);
      });

      btn.addEventListener('pointerdown', (downEv) => {
        if (downEv.button !== 0 && downEv.pointerType === 'mouse') return;
        if (downEv.pointerType === 'mouse') downEv.preventDefault();
        this.cleanupActiveHandGesture?.();
        applyHoverTile(tid);
        const startX = downEv.clientX;
        const startY = downEv.clientY;
        const pointerId = downEv.pointerId;
        const tapSlop = downEv.pointerType === 'mouse' ? 6 : 12;

        const concealedBtns = handBtns.filter((b) => b.dataset.canReorder === '1');
        const reorderStartIdx = concealedBtns.indexOf(btn);
        const rects = concealedBtns.map((b) => b.getBoundingClientRect());
        const btnRect = btn.getBoundingClientRect();
        const tileH = Math.max(44, btnRect.height);
        const stepW =
          rects.length >= 2
            ? Math.max(18, rects[1].left - rects[0].left)
            : Math.max(18, btnRect.width + 2);
        const minReorderDx = reorderStartIdx >= 0 ? -(reorderStartIdx * stepW) - stepW * 0.25 : -400;
        const maxReorderDx =
          reorderStartIdx >= 0 ? (concealedBtns.length - 1 - reorderStartIdx) * stepW + stepW * 0.25 : 400;

        let mode: 'idle' | 'scrub' | 'reorder' | 'discard' = 'idle';
        let targetReorderIdx = reorderStartIdx;
        let lastScrubIdx: number | null = null;
        let lastDx = 0;
        let lastDy = 0;
        let prevDx = 0;
        let rafId = 0;
        const DISCARD_ENTER_Y = -Math.max(18, Math.round(tileH * 0.26));
        const DISCARD_COMMIT_Y = -Math.max(42, Math.round(tileH * 0.56));

        const clearSiblingShifts = () => {
          for (const b of concealedBtns) {
            if (b !== btn) {
              b.style.transform = '';
              b.classList.remove('is-reorder-shift');
            }
          }
        };

        const clearScrubHighlight = () => {
          for (const b of handBtns) b.classList.remove('is-touch-scrub');
        };

        const applyFrame = () => {
          rafId = 0;
          const velTilt = Math.max(-4, Math.min(4, (lastDx - prevDx) * 0.22));
          prevDx = lastDx;
          if (mode === 'discard') {
            btn.style.transform = `translate3d(${lastDx}px, ${lastDy}px, 0) scale(1.09) rotate(${(velTilt * 0.65).toFixed(2)}deg)`;
            const ready = lastDy <= DISCARD_COMMIT_Y;
            btn.classList.toggle('is-drag-discard-ready', ready);
            stageEl?.classList.toggle('is-drag-drop-active', ready);
            dragHintEl?.classList.toggle('is-visible', ready);
          } else if (mode === 'reorder') {
            const clampedDx = Math.max(minReorderDx, Math.min(maxReorderDx, lastDx));
            btn.style.transform = `translate3d(${clampedDx}px, -10px, 0) scale(1.06) rotate(${velTilt.toFixed(2)}deg)`;
            btn.classList.remove('is-drag-discard-ready');
            stageEl?.classList.remove('is-drag-drop-active');
            dragHintEl?.classList.remove('is-visible');
            const dragCenterX = btnRect.left + btnRect.width * 0.5 + clampedDx;
            let bestIdx = reorderStartIdx;
            if (rects.length > 0) {
              bestIdx = 0;
              for (let i = 0; i < rects.length; i++) {
                const midX = rects[i].left + rects[i].width * 0.5;
                if (dragCenterX > midX) bestIdx = i;
              }
              if (dragCenterX < rects[0].left + rects[0].width * 0.5) bestIdx = 0;
            }
            const clamped = Math.max(0, Math.min(concealedBtns.length - 1, bestIdx));
            targetReorderIdx = clamped;
            for (let i = 0; i < concealedBtns.length; i++) {
              const sib = concealedBtns[i];
              if (sib === btn) continue;
              sib.classList.add('is-reorder-shift');
              if (clamped > reorderStartIdx && i > reorderStartIdx && i <= clamped) {
                sib.style.transform = `translate3d(${-stepW}px, 0, 0)`;
              } else if (clamped < reorderStartIdx && i >= clamped && i < reorderStartIdx) {
                sib.style.transform = `translate3d(${stepW}px, 0, 0)`;
              } else {
                sib.style.transform = '';
              }
            }
          }
        };

        const onMove = (ev: PointerEvent) => {
          if (ev.pointerId !== pointerId) return;
          const rotated = isOnlineForcedLandscapeActive();
          const dx = rotated ? ev.clientY - startY : ev.clientX - startX;
          const dy = rotated ? -(ev.clientX - startX) : ev.clientY - startY;
          lastDx = dx;
          lastDy = dy;

          if (mode === 'idle') {
            const dist = Math.hypot(dx, dy);
            if (dist < tapSlop) return;
            if (canClick && dy <= -tapSlop && Math.abs(dy) >= Math.abs(dx) * 0.65) {
              mode = 'discard';
              btn.classList.add('is-dragging');
            } else if (canReorder && reorderStartIdx >= 0 && Math.abs(dx) >= Math.abs(dy) * 0.55) {
              mode = 'reorder';
              btn.classList.add('is-dragging');
            } else {
              mode = 'scrub';
            }
          }

          // Allow fluid promotion from scrub into upward drag-discard if the user pulls upward!
          if (mode === 'scrub' && canClick && dy <= DISCARD_ENTER_Y && Math.abs(dy) >= Math.abs(dx) * 0.72) {
            mode = 'discard';
            clearScrubHighlight();
            btn.classList.add('is-dragging');
          }

          if (mode === 'scrub') {
            const el = findScrubHandBtn(ev.clientX, ev.clientY);
            if (el) {
              const sIdx = Number(el.dataset.hidx);
              const sTid = Number(el.dataset.tid);
              if (lastScrubIdx !== sIdx) {
                lastScrubIdx = sIdx;
                clearScrubHighlight();
                el.classList.add('is-touch-scrub');
                if (ev.pointerType !== 'mouse') {
                  playAudio.playDraw();
                }
                applyHoverTile(sTid);
              }
            } else {
              lastScrubIdx = null;
              clearScrubHighlight();
              applyHoverTile(null);
            }
            return;
          }

          // Fluid mid-gesture switch between horizontal manual reorder and upward drag-discard
          if (mode === 'reorder' && canClick && dy <= DISCARD_COMMIT_Y) {
            mode = 'discard';
            clearSiblingShifts();
            targetReorderIdx = reorderStartIdx;
          } else if (mode === 'discard' && canReorder && reorderStartIdx >= 0 && dy > DISCARD_ENTER_Y + 12) {
            mode = 'reorder';
            btn.classList.remove('is-drag-discard-ready');
            stageEl?.classList.remove('is-drag-drop-active');
            dragHintEl?.classList.remove('is-visible');
          }

          if (!rafId) rafId = window.requestAnimationFrame(applyFrame);
        };

        const detachGesture = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
          if (rafId) {
            window.cancelAnimationFrame(rafId);
            rafId = 0;
          }
          if (this.cleanupActiveHandGesture === detachGesture) {
            this.cleanupActiveHandGesture = null;
          }
        };

        const finish = (ev: PointerEvent, cancelled: boolean) => {
          if (ev.pointerId !== pointerId) return;
          detachGesture();
          stageEl?.classList.remove('is-drag-drop-active');
          btn.classList.remove('is-drag-discard-ready');
          dragHintEl?.classList.remove('is-visible');
          clearScrubHighlight();

          const endedOnSameBtn =
            !cancelled &&
            mode === 'scrub' &&
            Math.hypot(ev.clientX - startX, ev.clientY - startY) < 28 &&
            document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.hand-tile-btn') === btn;
          if (mode !== 'idle' && !endedOnSameBtn) {
            this.suppressHandClickUntil = performance.now() + 320;
          }

          if (mode === 'discard') {
            if (!cancelled && canClick && lastDy <= DISCARD_COMMIT_Y) {
              btn.classList.remove('is-dragging');
              btn.style.transform = '';
              executeHandDiscard(tid, btn);
            } else {
              btn.classList.remove('is-dragging');
              btn.classList.add('is-drag-snapback');
              btn.style.transform = '';
              setTimeout(() => btn.classList.remove('is-drag-snapback'), 200);
            }
          } else if (mode === 'reorder') {
            const selfHasDrawn = snap.seats[snap.viewerSeat].hasDrawn;
            const maxReorderIdx = selfHasDrawn ? this.manualHand.length - 2 : this.manualHand.length - 1;
            const didMove =
              !cancelled &&
              reorderStartIdx >= 0 &&
              targetReorderIdx >= 0 &&
              targetReorderIdx !== reorderStartIdx &&
              reorderStartIdx <= maxReorderIdx &&
              targetReorderIdx <= maxReorderIdx;
            if (didMove) {
              const cap = this.captureSelfHandRects();
              const movedKey = btn.getAttribute('data-hand-key');
              btn.classList.remove('is-dragging');
              clearSiblingShifts();
              btn.style.transform = '';
              const [moved] = this.manualHand.splice(reorderStartIdx, 1);
              this.manualHand.splice(targetReorderIdx, 0, moved);
              this.selectedTileIdx = null;
              if (cap.rects.size > 0) {
                this.pendingSelfHandFlip = {
                  before: cap.rects,
                  drawnKey: null,
                  movedKey,
                  durationMs: 250,
                  liftArc: false,
                  staggerMs: 0,
                };
              }
              playAudio.playDraw();
              this.render();
            } else {
              btn.classList.remove('is-dragging');
              clearSiblingShifts();
              btn.style.transform = '';
              btn.classList.add('is-drag-snapback');
              setTimeout(() => btn.classList.remove('is-drag-snapback'), 220);
            }
          } else if (mode === 'scrub') {
            if (ev.pointerType !== 'mouse' && lastScrubIdx !== null && !cancelled) {
              const scrubBtn = handBtns[lastScrubIdx];
              const scrubTid = scrubBtn ? Number(scrubBtn.dataset.tid) : null;
              this.selectedTileIdx = lastScrubIdx;
              this.hoveredTileId = scrubTid;
              this.render();
            } else if (ev.pointerType !== 'mouse') {
              applyHoverTile(null);
            }
          }
        };

        const onUp = (ev: PointerEvent) => finish(ev, false);
        const onCancel = (ev: PointerEvent) => finish(ev, true);
        this.cleanupActiveHandGesture = detachGesture;
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
      });

      btn.addEventListener('click', () => {
        if (performance.now() < this.suppressHandClickUntil || !canClick) return;
        if (this.lobbyPrefs.oneClickDiscard || this.selectedTileIdx === hidx) {
          executeHandDiscard(tid, btn);
        } else {
          this.selectedTileIdx = hidx;
          this.hoveredTileId = tid;
          playAudio.playDraw();
          this.render();
        }
      });

      btn.addEventListener('dblclick', () => {
        if (performance.now() < this.suppressHandClickUntil || !canClick) return;
        executeHandDiscard(tid, btn);
      });
    });

    // Action dock buttons
    this.container.querySelectorAll<HTMLButtonElement>('[data-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const actKind = btn.dataset.act!;
        const legal = snap.viewerLegalActions;
        if (actKind === 'chi-open') {
          this.showChiPicker = !this.showChiPicker;
          this.render();
          return;
        }
        let chosen: McrLegalAction | undefined;
        if (actKind === 'chi') {
          const chis = legal.filter((a) => a.type === 'chi');
          chosen = chis[Number(btn.dataset.chiIdx ?? 0)];
        } else {
          chosen = legal.find((a) => a.type === actKind);
        }
        if (chosen) {
          this.showChiPicker = false;
          this.selectedTileIdx = null;
          void this.dispatchHumanAction(chosen);
        }
      });
    });

    // Settlement modal buttons & click-to-skip sequential yaku reveal
    this.container.querySelector('#settle-skip-reveal')?.addEventListener('click', () => {
      this.finishSettlementRevealImmediately();
    });
    this.container.querySelector('#settle-yaku-grid')?.addEventListener('click', () => {
      this.finishSettlementRevealImmediately();
    });
    this.container.querySelector('#settle-to-standings-btn')?.addEventListener('click', () => {
      playAudio.stopYakuSequence();
      this.settleRevealDone = true;
      this.settleModalPage = 'standings';
      this.render();
    });
    this.container.querySelector('#settle-back-round-btn')?.addEventListener('click', () => {
      this.settleModalPage = 'round';
      this.render();
    });
    this.container.querySelector('#settle-next-btn')?.addEventListener('click', () => {
      // In online matches, other seats may still be reading yakus until the next round actually starts;
      // onSnapshot automatically stops yaku voice when snap.roundIndex advances.
      if (snap.sessionKind !== 'remote_ws') {
        playAudio.stopYakuSequence();
      }
      this.settleModalPage = 'round';
      void this.session.dispatch({ type: 'next_round' });
    });
    this.container.querySelector('#settle-paipu-btn')?.addEventListener('click', () => {
      playAudio.stopYakuSequence();
      if (this.lastSnap && this.onOpenPaipu) this.onOpenPaipu(this.lastSnap);
    });
    this.container.querySelector('#settle-exit-btn')?.addEventListener('click', () => {
      playAudio.stopYakuSequence();
      this.onExitLobby();
    });

    // Online-specific controls (AFK recovery, stamps + vertical drag reposition, seat inspect, friend request, report, spectator bar)
    this.container.querySelector('#btn-cancel-afk')?.addEventListener('click', () => {
      void this.session.dispatch({ type: 'cancel_afk' });
    });
    const stampHud = this.container.querySelector<HTMLElement>('#mcr-stamp-hud');
    const stampFab = this.container.querySelector<HTMLElement>('#mcr-stamp-fab');
    const stampClose = this.container.querySelector<HTMLElement>('#mcr-stamp-close');
    const stampDragBar = this.container.querySelector<HTMLElement>('#mcr-stamp-drag-bar');

    const attachStampVerticalDrag = (handleEl: HTMLElement | null) => {
      if (!handleEl || !stageEl) return;
      handleEl.addEventListener('pointerdown', (downEv) => {
        if (downEv.button !== 0 && downEv.pointerType === 'mouse') return;
        downEv.preventDefault();
        downEv.stopPropagation();
        this.cleanupActiveStampDrag?.();
        const pointerId = downEv.pointerId;
        const rotated = isOnlineForcedLandscapeActive();
        const startAxis = rotated ? downEv.clientX : downEv.clientY;
        const startTopPct = this.stampHudTopPct;
        const liveStage = this.container.querySelector<HTMLElement>('#mcr-stage') ?? stageEl;
        const stageH = Math.max(
          180,
          liveStage.clientHeight || (rotated ? liveStage.getBoundingClientRect().width : liveStage.getBoundingClientRect().height),
        );
        const dragSlop = downEv.pointerType === 'mouse' ? 4 : 8;
        let dragging = false;

        const onMove = (ev: PointerEvent) => {
          if (ev.pointerId !== pointerId) return;
          const dy = rotated ? startAxis - ev.clientX : ev.clientY - startAxis;
          const liveHud = this.container.querySelector<HTMLElement>('#mcr-stamp-hud');
          if (!dragging) {
            if (Math.abs(dy) < dragSlop) return;
            dragging = true;
            liveHud?.classList.add('is-repositioning');
          }
          const nextPct = Math.max(16, Math.min(84, startTopPct + (dy / stageH) * 100));
          this.stampHudTopPct = nextPct;
          if (liveHud) liveHud.style.top = `${nextPct.toFixed(1)}%`;
        };

        const detach = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onEnd);
          window.removeEventListener('pointercancel', onEnd);
          this.container.querySelector<HTMLElement>('#mcr-stamp-hud')?.classList.remove('is-repositioning');
          if (this.cleanupActiveStampDrag === detach) {
            this.cleanupActiveStampDrag = null;
          }
        };

        const onEnd = (ev: PointerEvent) => {
          if (ev.pointerId !== pointerId) return;
          detach();
          if (dragging) {
            this.suppressStampClickUntil = performance.now() + 280;
            try {
              localStorage.setItem('mp_stamp_hud_top_pct', this.stampHudTopPct.toFixed(1));
            } catch {
              // ignore
            }
          }
        };

        this.cleanupActiveStampDrag = detach;
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onEnd);
        window.addEventListener('pointercancel', onEnd);
      });
    };
    attachStampVerticalDrag(stampFab);
    attachStampVerticalDrag(stampClose);
    attachStampVerticalDrag(stampDragBar);

    stampFab?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (performance.now() < this.suppressStampClickUntil) return;
      this.showStampDrawer = true;
      if (stampHud) {
        stampHud.classList.add('is-open');
        stampFab.setAttribute('aria-expanded', 'true');
        stampHud.querySelector('#mcr-stamp-drawer')?.setAttribute('aria-hidden', 'false');
      } else {
        this.render();
      }
    });
    stampClose?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (performance.now() < this.suppressStampClickUntil) return;
      this.showStampDrawer = false;
      if (stampHud) {
        stampHud.classList.remove('is-open');
        stampFab?.setAttribute('aria-expanded', 'false');
        stampHud.querySelector('#mcr-stamp-drawer')?.setAttribute('aria-hidden', 'true');
      } else {
        this.render();
      }
    });
    const stampInner = this.container.querySelector<HTMLElement>('.msh-panel-inner');
    if (stampInner) {
      stampInner.addEventListener('pointerdown', (downEv) => {
        if (downEv.button !== 0 && downEv.pointerType === 'mouse') return;
        this.cleanupStampScrollDrag?.();
        const pointerId = downEv.pointerId;
        const startY = downEv.clientY;
        const startScroll = stampInner.scrollTop;
        const slop = downEv.pointerType === 'mouse' ? 5 : 7;
        let moved = false;

        const onMove = (ev: PointerEvent) => {
          if (ev.pointerId !== pointerId) return;
          const dy = ev.clientY - startY;
          const liveInner = this.container.querySelector<HTMLElement>('.msh-panel-inner');
          if (!liveInner) return;
          if (!moved) {
            if (Math.abs(dy) < slop) return;
            moved = true;
            liveInner.classList.add('is-drag-scrolling');
          }
          ev.preventDefault();
          liveInner.scrollTop = startScroll - dy;
        };

        const detach = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onEnd);
          window.removeEventListener('pointercancel', onEnd);
          this.container.querySelector<HTMLElement>('.msh-panel-inner')?.classList.remove('is-drag-scrolling');
          if (this.cleanupStampScrollDrag === detach) {
            this.cleanupStampScrollDrag = null;
          }
        };

        const onEnd = (ev: PointerEvent) => {
          if (ev.pointerId !== pointerId) return;
          detach();
          if (moved) {
            this.suppressStampSendUntil = performance.now() + 260;
          }
        };

        this.cleanupStampScrollDrag = detach;
        window.addEventListener('pointermove', onMove, { passive: false });
        window.addEventListener('pointerup', onEnd);
        window.addEventListener('pointercancel', onEnd);
      });
    }

    this.container.querySelectorAll<HTMLButtonElement>('[data-send-stamp]').forEach((btn) => {
      // Prevent browser focus auto-scroll from snapping 4th-row stamps back to the top!
      btn.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
      });
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const now = performance.now();
        if (now < this.suppressStampSendUntil || now - this.lastStampSentAt < 650) return;
        this.lastStampSentAt = now;
        btn.blur();
        const sid = btn.dataset.sendStamp!;
        void this.session.dispatch({ type: 'send_stamp', stampId: sid });
      });
    });
    const toggleSeatInspect = (s: number) => {
      if (this.inspectedOnlineSeat === s) {
        this.inspectedOnlineSeat = null;
        this.seatReportExpanded = false;
        this.seatReportStatus = '';
        this.render();
        return;
      }
      this.inspectedOnlineSeat = s;
      this.seatReportExpanded = false;
      this.seatReportStatus = '';
      this.inspectedStatsMode = snap.onlineMode ?? 'ranked';
      this.inspectedStatsLen = normalizeStatsLength(snap.matchLength);
      const targetSeat = snap.seats[s];
      if (targetSeat?.isHuman && targetSeat.userId) {
        const uid = targetSeat.userId;
        this.inspectedStatsLoadingUid = uid;
        this.render();
        void onlineClient.getPlayerStats(uid).then((res) => {
          if (res) this.inspectedStatsCache.set(uid, res);
          if (this.inspectedStatsLoadingUid === uid) this.inspectedStatsLoadingUid = null;
          if (this.inspectedOnlineSeat === s) this.render();
        });
      } else {
        this.render();
      }
    };

    const handleSeatPlateClick = (s: number) => {
      if (snap.isSpectator) {
        if (s !== snap.viewerSeat) {
          void this.session.dispatch({ type: 'spectate_set_seat', seat: s });
        }
        return;
      }
      toggleSeatInspect(s);
    };

    this.container.querySelectorAll<HTMLElement>('[data-inspect-seat]').forEach((el) => {
      el.addEventListener('click', () => {
        const s = Number(el.dataset.inspectSeat);
        if (Number.isFinite(s)) handleSeatPlateClick(s);
      });
    });
    // Also allow clicking 2D player plates in online mode to switch spectator POV or inspect stats/profile
    if (snap.sessionKind === 'remote_ws') {
      this.container.querySelectorAll<HTMLElement>('#mcr-board-2d .pr-play-plate[data-seat]').forEach((el) => {
        const s = Number(el.dataset.seat);
        if (Number.isFinite(s)) {
          el.style.cursor = 'pointer';
          el.addEventListener('click', () => handleSeatPlateClick(s));
        }
      });
    }
    this.container.querySelectorAll<HTMLButtonElement>('[data-spop-st-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.inspectedStatsMode = btn.dataset.spopStMode as OnlineMatchMode;
        this.render();
      });
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-spop-st-len]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.inspectedStatsLen = btn.dataset.spopStLen as StatsLengthFilter;
        this.render();
      });
    });
    this.container.querySelector<HTMLButtonElement>('#spop-open-full-stats')?.addEventListener('click', () => {
      if (this.inspectedOnlineSeat === null) return;
      const st = snap.seats[this.inspectedOnlineSeat];
      if (!st?.userId) return;
      openOnlineStatsModal({
        userId: st.userId,
        fallbackName: st.name,
        initialMode: this.inspectedStatsMode,
        initialLength: this.inspectedStatsLen,
        initialStats: this.inspectedStatsCache.get(st.userId) ?? null,
      });
    });
    this.container.querySelector('#spop-close')?.addEventListener('click', () => {
      this.inspectedOnlineSeat = null;
      this.seatReportExpanded = false;
      this.seatReportStatus = '';
      this.render();
    });
    this.container.querySelector('#spop-toggle-report')?.addEventListener('click', () => {
      this.seatReportExpanded = !this.seatReportExpanded;
      this.seatReportStatus = '';
      this.render();
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-inline-rep-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.seatReportCategory = btn.dataset.inlineRepCat as typeof this.seatReportCategory;
        this.render();
      });
    });
    this.container.querySelector<HTMLButtonElement>('#spop-rep-submit')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      const uid = btn.dataset.uid;
      if (!uid) return;
      const note = this.container.querySelector<HTMLInputElement>('#spop-rep-note')?.value.trim() || '';
      const defaultLabels: Record<typeof this.seatReportCategory, string> = {
        stall: '인게임 고의 지연(시간 끌기) 신고',
        cheat: '인게임 부정행위 의심 신고',
        abandon: '인게임 고의 탈주 및 방해 신고',
        nickname: '부적절한 닉네임 신고',
        other: '인게임 기타 비매너 신고',
      };
      btn.disabled = true;
      const r = await onlineClient.submitReport({
        targetUserId: uid,
        matchId: snap.matchId,
        roundIndex: snap.roundIndex,
        category: this.seatReportCategory,
        detail: note.length >= 3 ? note : defaultLabels[this.seatReportCategory],
      });
      this.seatReportStatus = r.ok ? '✓ 신고가 접수되었어요.' : r.error || '신고 접수 실패';
      this.render();
      if (r.ok) {
        setTimeout(() => {
          this.inspectedOnlineSeat = null;
          this.seatReportExpanded = false;
          this.seatReportStatus = '';
          this.render();
        }, 1200);
      }
    });
    this.container.querySelector<HTMLButtonElement>('#spop-add-friend')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      const uid = btn.dataset.uid;
      if (!uid) return;
      btn.disabled = true;
      const r = await onlineClient.sendFriendRequest(uid);
      btn.textContent = r.ok ? '✓ 요청 전송됨' : r.error || '요청 실패';
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-report-uid]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const userId = btn.dataset.reportUid!;
        const name = btn.dataset.reportName || '플레이어';
        this.inspectedOnlineSeat = null;
        this.render();
        this.onReportSeat?.({
          userId,
          name,
          matchId: snap.matchId,
          roundIndex: snap.roundIndex,
        });
      });
    });
    this.container.querySelector('#sp-toggle-reveal')?.addEventListener('click', () => {
      void this.session.dispatch({
        type: 'spectate_toggle_reveal',
        revealAll: !snap.spectateRevealAll,
      });
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-sp-seat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void this.session.dispatch({ type: 'spectate_set_seat', seat: Number(btn.dataset.spSeat) });
      });
    });
    this.container.querySelector('#sp-toggle-pause')?.addEventListener('click', () => {
      void this.session.dispatch({ type: 'spectate_set_playback', paused: !snap.spectatePaused });
    });
    this.container.querySelector('#sp-toggle-speed')?.addEventListener('click', () => {
      void this.session.dispatch({
        type: 'spectate_set_playback',
        speed: (snap.spectateSpeed ?? 1) >= 2 ? 1 : 2,
      });
    });
  }

  private update2DSameTileHighlight(tileId: number | null): void {
    const board = this.container.querySelector('#mcr-board-2d');
    if (!board) return;
    board.querySelectorAll<HTMLElement>('[data-board-tid]').forEach((el) => {
      const match = tileId !== null && Number(el.dataset.boardTid) === tileId;
      el.classList.toggle('is-play-same-hi', match);
    });
  }

  private updateTenpaiBoxInPlace(snap: McrTableSnapshot): void {
    const stage = this.container.querySelector('.mcr-stage');
    if (!stage) return;
    const oldBox = stage.querySelector('.mcr-tenpai-box');
    const html = this.renderTenpaiTooltipHtml(snap);
    if (oldBox) oldBox.remove();
    if (html) stage.insertAdjacentHTML('beforeend', html);
  }

  private cleanup3dOnly(): void {
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (this.renderer3d) {
      this.renderer3d.dispose();
      this.renderer3d = null;
    }
    this.persistent3dCanvas = null;
  }

  private cleanup3d(): void {
    if (this.cleanup2dScaler) {
      this.cleanup2dScaler();
      this.cleanup2dScaler = null;
    }
    this.cleanup3dOnly();
  }

  dispose(): void {
    this.cleanupActiveHandGesture?.();
    this.cleanupActiveStampDrag?.();
    this.cleanupStampScrollDrag?.();
    window.removeEventListener('keydown', this.keyHandler);
    window.removeEventListener('resize', this.orientResizeHandler);
    playAudio.stopYakuSequence();
    if (this.onlineTimerTick) clearInterval(this.onlineTimerTick);
    if (this.activeStampTimer) clearTimeout(this.activeStampTimer);
    if (this.callShoutTimer) clearTimeout(this.callShoutTimer);
    if (this.afterFeedbackTimer) clearTimeout(this.afterFeedbackTimer);
    if (this.handBeamClearTimer) clearTimeout(this.handBeamClearTimer);
    if (this.tedashiGapTimer) clearTimeout(this.tedashiGapTimer);
    this.tedashiGap = null;
    if (this.settlementDelayTimer) clearTimeout(this.settlementDelayTimer);
    if (this.ronLandingTimer) clearTimeout(this.ronLandingTimer);
    if (this.pendingNoCallFallbackTimer) clearTimeout(this.pendingNoCallFallbackTimer);
    if (this.rankFirstSlamTimer) clearTimeout(this.rankFirstSlamTimer);
    this.afterPortalHost?.remove();
    this.afterPortalHost = null;
    this.handBeamPortalHost?.remove();
    this.handBeamPortalHost = null;
    this.fxPortalHost?.remove();
    this.fxPortalHost = null;
    this.clearPhaseTimers();
    if (this.unsub) {
      this.unsub();
      this.unsub = null;
    }
    this.cleanup3d();
  }
}
