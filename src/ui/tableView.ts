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
import { WIND_CHARS, tileNameKo } from '../mcr/tiles.ts';
import { YAKU_INFO_MAP } from '../mcr/yakuCatalog.ts';
import { analyzeHandYakuPotential, evaluateFuroSafety } from '../mcr/yakuPotential.ts';
import {
  attachBoard2DScaler,
  computeStageAppearanceStyling,
  renderMcrBoard2DHtml,
  renderTileSvg,
} from '../render/mcrTable2d.ts';
import { McrTable3DRenderer } from '../render/mcrTable3dCanvas.ts';
import { playAudio } from '../render/playAudio.ts';
import { aiPaceToBaseDelayMs } from '../session/localMcrSession.ts';
import type { AiCandidateHint, AiPaceMode, McrGameSession, McrTableSnapshot } from '../session/types.ts';
import {
  type TableAppearancePrefs,
  bindAppearanceControls,
  getActiveCustomMatItem,
  loadTableAppearance,
  renderAppearanceControlsHtml,
  saveTableAppearance,
} from '../storage/tableAppearance.ts';
import { bindAudioMixerEvents, renderAudioMixerHtml } from './audioMixerUi.ts';
import { openFeedbackModal } from './feedbackModal.ts';
import { type LiveAiCoachMode, type LobbyMatchPrefs, saveLobbyPrefs } from './lobbyView.ts';
import { openYakuGuideModal } from './yakuGuideModal.ts';

interface AfterDiscardFeedback {
  verdict: 'match' | 'inacc' | 'blunder';
  actualLabel: string;
  actualProb: number;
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

  private unsub: (() => void) | null = null;
  private renderer3d: McrTable3DRenderer | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private cleanup2dScaler: (() => void) | null = null;

  private selectedTileIdx: number | null = null;
  private hoveredTileId: number | null = null;
  private showChiPicker = false;
  private showThemePopover = false;
  private audioMixerOpen = false;
  private dockExpanded = false;
  private waitPopPinned = false;
  private manualHand: number[] = [];
  private dragSrcIdx: number | null = null;
  private dragMoved = false;

  private afterFeedback: AfterDiscardFeedback | null = null;
  private afterFeedbackTimer: ReturnType<typeof setTimeout> | null = null;
  private afterFeedbackSeq = 0;
  private afterPortalHost: HTMLDivElement | null = null;
  private coachCombo = 0;
  private lastCallPromptVersion = -1;
  private lastDrawWhooshRound = -1;

  private lastSnap: McrTableSnapshot | null = null;
  private lastVersion = -1;
  private lastRoundIdx = -1;
  private lastActionSeqKey = '';
  private lastAutoActVersion = -1;
  private matchSaved = false;
  private callShoutTimer: ReturnType<typeof setTimeout> | null = null;
  private callShout: {
    text: string;
    kind: 'chi' | 'pon' | 'kan' | 'flower' | 'win';
    pos: 'bottom' | 'right' | 'top' | 'left';
  } | null = null;
  private phaseBanner: { kind: 'flower' | 'round_start'; sub?: string } | null = null;
  private phaseBannerTimers: ReturnType<typeof setTimeout>[] = [];
  private keyHandler: (e: KeyboardEvent) => void;

  constructor(
    container: HTMLElement,
    session: McrGameSession,
    lobbyPrefs: LobbyMatchPrefs,
    onExitLobby: () => void,
    onMatchCompleted: (snap: McrTableSnapshot) => void,
    onOpenPaipu?: (snap: McrTableSnapshot) => void,
  ) {
    this.container = container;
    this.session = session;
    this.lobbyPrefs = { ...lobbyPrefs };
    this.onExitLobby = onExitLobby;
    this.onMatchCompleted = onMatchCompleted;
    this.onOpenPaipu = onOpenPaipu;

    this.keyHandler = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'y' || e.key === 'Y') {
        const existing = document.getElementById('mcr-yaku-modal');
        if (existing) existing.remove();
        else openYakuGuideModal();
      } else if (e.key === 'a' || e.key === 'A') {
        this.cycleAiCoachMode();
      } else if (e.key === 'Escape') {
        document.getElementById('mcr-yaku-modal')?.remove();
        if (this.showThemePopover) {
          this.showThemePopover = false;
          this.render();
        }
      }
    };
    window.addEventListener('keydown', this.keyHandler);

    this.unsub = this.session.subscribe((snap) => this.onSnapshot(snap));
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
      this.selectedTileIdx = null;
      this.hoveredTileId = null;
      this.showChiPicker = false;
      this.waitPopPinned = false;
      this.manualHand = [];
      this.afterFeedback = null;
      this.coachCombo = 0;
      this.syncAfterPortalOverlay();
      this.playOpeningPhaseSequence(snap);
    }

    if (snap.version !== this.lastVersion && snap.lastActionLabel) {
      const key = `${snap.roundIndex}:${snap.version}:${snap.lastActionLabel.seat}:${snap.lastActionLabel.kind}`;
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
          if (actSeat.river.length > 0 && snap.lastActionLabel.tile !== undefined) {
            this.renderer3d?.triggerDiscardFlight(rel, actSeat.river.length - 1, snap.lastActionLabel.tile);
          }
        } else if (kind === 'flower') {
          playAudio.playActionVoice(actSeat.voiceId, 'flower');
          this.renderer3d?.triggerSlamRing(rel, 'flower');
          this.triggerCallShout('보화', 'flower', pos);
        } else if (kind === 'chi') {
          playAudio.playActionVoice(actSeat.voiceId, 'chi');
          this.renderer3d?.triggerSlamRing(rel, 'meld');
          this.triggerCallShout('치', 'chi', pos);
        } else if (kind === 'pon') {
          playAudio.playActionVoice(actSeat.voiceId, 'pon');
          this.renderer3d?.triggerSlamRing(rel, 'meld');
          this.triggerCallShout('퐁', 'pon', pos);
        } else if (kind === 'daiminkan' || kind === 'shominkan' || kind === 'ankan') {
          playAudio.playActionVoice(actSeat.voiceId, 'kan');
          this.renderer3d?.triggerSlamRing(rel, 'meld');
          this.triggerCallShout(kind === 'ankan' ? '안깡' : '깡', 'kan', pos);
        } else if (kind === 'tsumo' || kind === 'ron') {
          playAudio.playActionVoice(actSeat.voiceId, 'hu');
          const totalPts = snap.settlement?.totalPointsWithFlowers ?? 8;
          playAudio.playHoraImpact(kind, totalPts >= 16);
          this.renderer3d?.triggerHoraFx(kind, rel);
          this.triggerCallShout(kind === 'tsumo' ? '쯔모' : '론', 'win', pos);
          if (snap.settlement?.scoreResult) {
            const yakus = snap.settlement.scoreResult.yakus.map((y) => y.yaku);
            setTimeout(() => {
              void playAudio.playYakuSequence(actSeat.voiceId, yakus);
            }, 650);
          }
        } else if (kind === 'draw') {
          playAudio.playActionVoice(actSeat.voiceId, 'draw');
        }
      }
    }
    if (
      (snap.phase === 'round_end' || snap.phase === 'match_end') &&
      snap.settlement?.kind === 'draw' &&
      this.lastDrawWhooshRound !== snap.roundIndex
    ) {
      this.lastDrawWhooshRound = snap.roundIndex;
      playAudio.playRyukyokuWhoosh();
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
    if (snap.viewerLegalActions.length > 0 && this.lastAutoActVersion !== snap.version) {
      const hu = snap.viewerLegalActions.find((a) => a.type === 'hu');
      if (this.lobbyPrefs.autoHuForHuman && hu) {
        this.lastAutoActVersion = snap.version;
        setTimeout(() => {
          void this.dispatchHumanAction(hu);
        }, 120);
      } else if (this.lobbyPrefs.noCallForHuman && snap.phase === 'claim' && !hu) {
        const skip = snap.viewerLegalActions.find((a) => a.type === 'skip');
        if (skip) {
          this.lastAutoActVersion = snap.version;
          setTimeout(() => {
            void this.dispatchHumanAction(skip);
          }, 80);
        }
      }
    }

    if (snap.phase === 'match_end' && !this.matchSaved) {
      this.matchSaved = true;
      this.onMatchCompleted(snap);
    }

    this.render();
  }

  /** Capture pre-action AI evaluation for 'after' (버린 직후) mode before dispatching */
  private async dispatchHumanAction(action: McrLegalAction): Promise<void> {
    const snap = this.lastSnap;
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
      this.afterFeedback = {
        verdict,
        actualLabel: formatActionLabelKo(action),
        actualProb,
        bestLabel: top.label,
        bestProb: top.prob,
        evDiff,
        actualDealIn: matched?.dealInProb,
        bestDealIn: top.dealInProb,
        actualEightFan: matched?.eightFanProb,
        bestEightFan: top.eightFanProb,
        candidates: cands.slice(0, 3),
        seq,
      };
      // Mount ONCE in persistent portal host so opponent turns NEVER re-trigger entrance animation!
      this.syncAfterPortalOverlay();
      if (this.afterFeedbackTimer) clearTimeout(this.afterFeedbackTimer);
      this.afterFeedbackTimer = setTimeout(() => {
        if (this.afterFeedback?.seq === seq) {
          this.afterFeedback = null;
          this.syncAfterPortalOverlay();
        }
      }, verdict === 'match' ? 1650 : 2750);
    }

    if (action.type === 'skip') {
      playAudio.playCallSkip();
    }

    await this.session.dispatch({ type: 'action', action });
  }

  /**
   * Persistent independent overlay for `버린 직후` feedback — completely decoupled from
   * `this.container.innerHTML` so opponent discards never cause "탁탁탁" re-animation flicker!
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

    const stageEl = this.container.querySelector<HTMLElement>('#mcr-stage');
    if (stageEl) {
      const r = stageEl.getBoundingClientRect();
      this.afterPortalHost.style.left = `${Math.round(r.left)}px`;
      this.afterPortalHost.style.top = `${Math.round(r.top)}px`;
      this.afterPortalHost.style.width = `${Math.round(r.width)}px`;
      this.afterPortalHost.style.height = `${Math.round(r.height)}px`;
    }

    const vLabel = fb.verdict === 'match' ? 'AI 일치 ✓' : fb.verdict === 'inacc' ? '소실수' : '악수!';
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

    this.afterPortalHost.style.display = 'block';
    this.afterPortalHost.innerHTML = `
      <div class="mcr-after-portal" data-fb-seq="${fb.seq}">
        ${fb.verdict !== 'match' ? `<div class="mcr-after-vignette is-${fb.verdict}"></div>` : ''}
        <div class="mcr-after-card is-${fb.verdict}">
          <span class="ac-badge">${vLabel}</span>
          <span class="ac-detail">${detailParts.join(' · ')}</span>
        </div>
      </div>
    `;
  }

  private clearPhaseTimers(): void {
    for (const t of this.phaseBannerTimers) clearTimeout(t);
    this.phaseBannerTimers = [];
  }

  /** MCR-Masters-Unity style opening FlowerPhase -> RoundStart choreography */
  private playOpeningPhaseSequence(snap: McrTableSnapshot): void {
    this.clearPhaseTimers();
    const steps = snap.initFlowerSteps;
    if (steps.length > 0) {
      const firstSeat = steps[0].seat;
      playAudio.playActionVoice(snap.seats[firstSeat].voiceId, 'flower');
      this.phaseBanner = { kind: 'flower', sub: `초기 화패 ${steps.length}장 보화` };
      // Stagger slam rings on each seat that had initial flowers
      const seenSeats = new Set<number>();
      steps.forEach((st, idx) => {
        if (!seenSeats.has(st.seat)) {
          seenSeats.add(st.seat);
          const rel = ((st.seat - snap.viewerSeat) % 4 + 4) % 4;
          this.phaseBannerTimers.push(
            setTimeout(() => this.renderer3d?.triggerSlamRing(rel, 'flower'), 180 + idx * 200),
          );
        }
      });
      this.phaseBannerTimers.push(
        setTimeout(() => {
          this.phaseBanner = { kind: 'round_start', sub: `${WIND_CHARS[snap.roundWind]}${snap.roundNumber}局` };
          this.updatePhaseBannerInPlace();
        }, 1250),
      );
      this.phaseBannerTimers.push(
        setTimeout(() => {
          this.phaseBanner = null;
          this.updatePhaseBannerInPlace();
        }, 2150),
      );
    } else {
      this.phaseBanner = { kind: 'round_start', sub: `${WIND_CHARS[snap.roundWind]}${snap.roundNumber}局` };
      this.phaseBannerTimers.push(
        setTimeout(() => {
          this.phaseBanner = null;
          this.updatePhaseBannerInPlace();
        }, 950),
      );
    }
  }

  private updatePhaseBannerInPlace(): void {
    const el = this.container.querySelector<HTMLElement>('#mcr-phase-banner');
    if (!el) return;
    if (!this.phaseBanner) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    el.hidden = false;
    const src = this.phaseBanner.kind === 'flower' ? '/brand/flower-phase.png' : '/brand/round-start.png';
    el.className = `mcr-phase-banner is-${this.phaseBanner.kind}`;
    el.innerHTML = `<img src="${src}" alt="${this.phaseBanner.kind}" />${this.phaseBanner.sub ? `<div class="pb-sub">${esc(this.phaseBanner.sub)}</div>` : ''}`;
  }

  private triggerCallShout(
    text: string,
    kind: 'chi' | 'pon' | 'kan' | 'flower' | 'win',
    pos: 'bottom' | 'right' | 'top' | 'left',
  ): void {
    this.callShout = { text, kind, pos };
    if (this.callShoutTimer) clearTimeout(this.callShoutTimer);
    this.callShoutTimer = setTimeout(() => {
      this.callShout = null;
      const el = this.container.querySelector<HTMLElement>('#mcr-call-shout');
      if (el) el.remove();
    }, kind === 'win' ? 1250 : 900);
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
    const selfHand = selfSeat.hand ?? [];
    const showAiProbs = this.lobbyPrefs.aiCoachMode === 'always' && snap.coachHints && snap.coachHints.length > 0;
    const probTagFor = (type: McrLegalAction['type']): string => {
      if (!showAiProbs || !snap.coachHints) return '';
      const sum = snap.coachHints
        .filter((c) => c.action.type === type)
        .reduce((acc, c) => acc + c.prob, 0);
      const pct = Math.round(sum * 100);
      return pct >= 1 ? `<small class="act-ai-pct">${pct}%</small>` : '';
    };
    const furoTipFor = (type: 'chi' | 'pon' | 'daiminkan', tile: number | undefined): string => {
      if (!this.lobbyPrefs.showYakuRoadmap || tile === undefined) return '';
      const hint = evaluateFuroSafety(selfHand, selfSeat.melds, tile, type, snap.roundWind, snap.viewerSeat);
      return `<small class="act-furo-tip is-${hint.status}">${esc(hint.label)}</small>`;
    };

    const btns: string[] = [];
    if (hu) {
      const fan = hu.huScore?.totalScore ?? 8;
      const fl = selfSeat.flowers.length;
      const label = snap.phase === 'turn' ? '쯔모 화료' : '론 화료';
      btns.push(
        `<button class="act-btn act-hu" data-act="hu">${label} <span>${fan}점${fl ? ` +${fl}` : ''}</span></button>`,
      );
    }
    if (flower) {
      btns.push(
        `<button class="act-btn act-flower" data-act="flower">보화 ${esc(tileNameKo(flower.tile ?? 34))}</button>`,
      );
    }
    if (daimin) btns.push(`<button class="act-btn act-kan" data-act="daiminkan">대명깡 ${furoTipFor('daiminkan', daimin.tile)} ${probTagFor('daiminkan')}</button>`);
    if (ankan) btns.push(`<button class="act-btn act-kan" data-act="ankan">안깡 ${esc(tileNameKo(ankan.tile ?? 0))} ${probTagFor('ankan')}</button>`);
    if (shomin) btns.push(`<button class="act-btn act-kan" data-act="shominkan">가깡 ${esc(tileNameKo(shomin.tile ?? 0))} ${probTagFor('shominkan')}</button>`);
    if (pon) btns.push(`<button class="act-btn act-pon" data-act="pon">퐁 ${furoTipFor('pon', pon.tile)} ${probTagFor('pon')}</button>`);
    if (chis.length === 1) {
      const [c1, c2] = chis[0].consume!;
      btns.push(
        `<button class="act-btn act-chi" data-act="chi" data-chi-idx="0">치 ${esc(tileNameKo(c1))}·${esc(tileNameKo(c2))} ${furoTipFor('chi', chis[0].tile)} ${probTagFor('chi')}</button>`,
      );
    } else if (chis.length > 1) {
      btns.push(`<button class="act-btn act-chi" data-act="chi-open">치 ${chis.length}종 ${furoTipFor('chi', chis[0].tile)} ${probTagFor('chi')}</button>`);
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

  private renderCoachBarHtml(snap: McrTableSnapshot): string {
    if (this.lobbyPrefs.aiCoachMode !== 'always') return '';
    if (!snap.coachHints || snap.coachHints.length === 0) {
      return `<div class="mcr-coach-bar"><span class="coach-tag">AI 추천</span> <span class="coach-sub">국면을 읽고 있어요...</span></div>`;
    }
    const ev = snap.coachEval;
    const stateChips: string[] = [];
    if (ev?.valueEv !== undefined) {
      stateChips.push(`EV <b>${ev.valueEv >= 0 ? `+${ev.valueEv.toFixed(1)}` : ev.valueEv.toFixed(1)}</b>`);
    }
    if (ev?.eightFanProb !== undefined) {
      stateChips.push(`8점 <b>${Math.round(ev.eightFanProb * 100)}%</b>`);
    }
    if (ev?.dealInProb !== undefined) {
      stateChips.push(`방총 <b>${(ev.dealInProb * 100).toFixed(1)}%</b>`);
    }

    return `
      <div class="mcr-coach-bar">
        <span class="coach-tag">AI 추천</span>
        <div class="coach-cands">
          ${snap.coachHints
            .slice(0, 3)
            .map((c, i) => {
              const extras: string[] = [];
              if (c.ev !== undefined) extras.push(`EV ${c.ev >= 0 ? `+${c.ev.toFixed(1)}` : c.ev.toFixed(1)}`);
              if (c.dealInProb !== undefined) extras.push(`방총 ${(c.dealInProb * 100).toFixed(1)}%`);
              return `
                <span class="coach-pill ${i === 0 ? 'is-top' : ''}" title="${esc(extras.join(' · '))}">
                  ${esc(c.label)} <b>${Math.round(c.prob * 100)}%</b>
                  ${c.ev !== undefined ? `<small class="cp-ev">${c.ev >= 0 ? `+${c.ev.toFixed(1)}` : c.ev.toFixed(1)}</small>` : ''}
                </span>`;
            })
            .join('')}
        </div>
        ${stateChips.length > 0 ? `<div class="coach-state-meta">${stateChips.join(' · ')}</div>` : ''}
      </div>
    `;
  }

  private renderAfterDiscardPortalHtml(): string {
    // Rendered in persistent `this.afterPortalHost` outside `this.container` so opponent turns never re-animate it!
    return '';
  }

  private renderYakuRoadmapHtml(snap: McrTableSnapshot): string {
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

  private renderLeftAutoDockHtml(): string {
    const aiMode = this.lobbyPrefs.aiCoachMode;
    const aiShort = aiMode === 'always' ? 'AI상시' : aiMode === 'after' ? 'AI직후' : 'AI꺼짐';
    const aiFull = aiMode === 'always' ? 'AI 항상 보기' : aiMode === 'after' ? 'AI 버린 직후' : 'AI 끄기';

    return `
      <div class="mcr-3d-left-dock ${this.dockExpanded ? 'is-expanded' : ''}" role="toolbar" aria-label="편의 어시스트 툴바">
        <button type="button" class="dock-btn ${this.lobbyPrefs.autoSort ? 'is-on' : ''}" id="dock-auto-sort" title="자동 정리 · 끄면 손패를 드래그해 부드럽게 리패해요">
          <span class="dk-k">정</span><span class="dk-l">자동 정리</span>
        </button>
        <button type="button" class="dock-btn ${this.lobbyPrefs.autoHuForHuman ? 'is-on' : ''}" id="dock-auto-hu" title="최소 8점 충족 시 자동 화료">
          <span class="dk-k">화</span><span class="dk-l">자동 화료</span>
        </button>
        <button type="button" class="dock-btn ${this.lobbyPrefs.noCallForHuman ? 'is-on' : ''}" id="dock-no-call" title="치·퐁·깡 자동 패스">
          <span class="dk-k">후</span><span class="dk-l">후로 끄기</span>
        </button>
        <button type="button" class="dock-btn ${this.lobbyPrefs.autoFlowerForHuman ? 'is-on' : ''}" id="dock-auto-fl" title="화패 자동 교체">
          <span class="dk-k">보</span><span class="dk-l">자동 보화</span>
        </button>
        <button type="button" class="dock-btn ${this.lobbyPrefs.showTenpaiAssist ? 'is-on' : ''}" id="dock-assist" title="바닥 동일패 · 대기패 점수 안내">
          <span class="dk-k">텐</span><span class="dk-l">텐파이 안내</span>
        </button>
        <button type="button" class="dock-btn ${this.lobbyPrefs.showYakuRoadmap ? 'is-on' : ''}" id="dock-roadmap" title="목표 역 어시스트 ON/OFF">
          <span class="dk-k">역</span><span class="dk-l">목표 역</span>
        </button>
        <button type="button" class="dock-btn ${aiMode !== 'off' ? 'is-on' : ''} ${aiMode === 'after' ? 'is-after' : ''}" id="dock-ai-mode" title="실시간 AI 전환 (단축키 A: OFF → 직후 → 항상)">
          <span class="dk-k">AI</span><span class="dk-l">${aiFull}</span>
        </button>
        <button type="button" class="dock-toggle" id="dock-toggle" title="${this.dockExpanded ? '접기' : '펼치기'}">${this.dockExpanded ? '◀' : '▶'}</button>
        <span class="dk-ai-mini" aria-hidden="true">${aiShort}</span>
      </div>
    `;
  }

  private renderSettlementModalHtml(snap: McrTableSnapshot): string {
    const s = snap.settlement;
    if (!s || (snap.phase !== 'round_end' && snap.phase !== 'match_end')) return '';

    const isMatchEnd = snap.phase === 'match_end';
    const winnerSeat = s.winnerSeat !== undefined ? snap.seats[s.winnerSeat] : null;
    const loserSeat = s.loserSeat !== undefined ? snap.seats[s.loserSeat] : null;

    let bodyHtml = '';
    if (s.kind === 'hu' && winnerSeat && s.scoreResult) {
      const winTiles = s.revealedHands[s.winnerSeat!]
        .map((t) => renderTileSvg(t, 'ml', t === s.winningTile ? 'is-win-tile' : ''))
        .join('');
      const winMelds = s.revealedMelds[s.winnerSeat!]
        .map((m) => `<span class="mcr-meld-group">${m.tiles.map((t) => renderTileSvg(t, 'ml')).join('')}</span>`)
        .join('');
      const winFlowers = s.revealedFlowers[s.winnerSeat!]
        .map((f) => renderTileSvg(f, 'fl', 'is-flower'))
        .join('');

      const yakusHtml = s.scoreResult.yakus
        .map((y) => {
          const info = YAKU_INFO_MAP.get(y.yaku);
          return `
            <div class="settle-yaku-row">
              <span><strong>${esc(info?.nameKo ?? String(y.yaku))}</strong> <small>${esc(info?.nameZh ?? '')}</small>${y.count > 1 ? ` ×${y.count}` : ''}</span>
              <span class="sy-pts">${y.score}점</span>
            </div>`;
        })
        .join('');

      const flowerRow =
        (s.flowerCount ?? 0) > 0
          ? `<div class="settle-yaku-row is-flower">
              <span><strong>화패</strong> <img class="mcr-flower-ico" src="/brand/flower-icon-red.png" alt="화패" /> ×${s.flowerCount}</span>
              <span class="sy-pts">+${s.flowerCount}점</span>
            </div>`
          : '';

      const winTypeText = s.isRobbingKong
        ? `창공화 · 방총 ${esc(loserSeat?.name)}`
        : s.isTsumo
          ? '쯔모 화료'
          : `론 화료 · 방총 ${esc(loserSeat?.name)}`;

      bodyHtml = `
        <div class="settle-winner-banner">
          <div class="sw-title">${WIND_CHARS[winnerSeat.seat]}가 <b>${esc(winnerSeat.name)}</b> · ${winTypeText}</div>
          <div class="sw-total">${s.totalPointsWithFlowers}<span>점</span></div>
        </div>
        <div class="settle-hand-row">
          <div class="settle-tiles">${winTiles}</div>
          ${winMelds ? `<div class="settle-melds">${winMelds}</div>` : ''}
          ${winFlowers ? `<div class="settle-flowers">${winFlowers}</div>` : ''}
        </div>
        <div class="settle-yaku-grid">
          ${yakusHtml}
          ${flowerRow}
        </div>
      `;
    } else {
      bodyHtml = `
        <div class="settle-draw-banner">
          <h3>황패 · 유국</h3>
          <p>패산이 모두 소진되어 점수 변동 없이 다음 국으로 넘어가요.</p>
        </div>
      `;
    }

    const rows = snap.seats
      .map((st) => ({
        st,
        delta: s.scoreDeltas[st.playerIdx],
        after: s.scoresAfter[st.playerIdx],
      }))
      .sort((a, b) => (isMatchEnd ? b.after - a.after : a.st.seat - b.st.seat));

    const scoreRowsHtml = rows
      .map(
        (r, i) => `
      <div class="settle-score-row ${r.st.isHuman ? 'is-human' : ''}">
        <span>${isMatchEnd ? `${i + 1}위 · ` : `${WIND_CHARS[r.st.seat]} · `}<b>${esc(r.st.name)}</b></span>
        <span class="ss-delta ${r.delta > 0 ? 'pos' : r.delta < 0 ? 'neg' : ''}">${r.delta > 0 ? `+${r.delta}` : r.delta}</span>
        <span class="ss-after">${r.after > 0 ? `+${r.after}` : r.after}점</span>
      </div>`,
      )
      .join('');

    return `
      <div class="mp-modal-overlay settle-overlay">
        <div class="mp-modal settle-modal">
          <div class="mp-modal-head">
            <h3>${isMatchEnd ? '대국 종료 · 최종 순위' : `${WIND_CHARS[snap.roundWind]}${snap.roundNumber}局 결과 · ${snap.roundIndex + 1}/${snap.totalRounds}국`}</h3>
          </div>
          ${bodyHtml}
          <div class="settle-scores">${scoreRowsHtml}</div>
          <div class="settle-foot">
            ${
              isMatchEnd
                ? `<button class="mp-btn mp-btn-primary" id="settle-paipu-btn">패보 보기 · AI 복기</button>
                   <button class="mp-btn" id="settle-exit-btn">로비로</button>`
                : `<button class="mp-btn" id="settle-paipu-btn">지금까지 패보 보기</button>
                   <button class="mp-btn mp-btn-primary" id="settle-next-btn">다음 국 진행 ▶</button>`
            }
          </div>
        </div>
      </div>
    `;
  }

  private position3DPlates(): void {
    if (!this.renderer3d) return;
    const anchors = this.renderer3d.getSeatPlateAnchors();
    const topEl = this.container.querySelector<HTMLElement>('.mcr-3d-plate.hud-top');
    const leftEl = this.container.querySelector<HTMLElement>('.mcr-3d-plate.hud-left');
    const rightEl = this.container.querySelector<HTMLElement>('.mcr-3d-plate.hud-right');
    const selfEl = this.container.querySelector<HTMLElement>('.mcr-3d-plate.hud-self');
    if (topEl) {
      topEl.style.left = `${anchors.top.x}px`;
      topEl.style.top = `${anchors.top.y}px`;
      topEl.style.transform = 'translate(-50%, -50%)';
    }
    if (leftEl) {
      leftEl.style.left = `${anchors.left.x}px`;
      leftEl.style.top = `${anchors.left.y}px`;
      leftEl.style.transform = 'translate(-100%, -50%)';
    }
    if (rightEl) {
      rightEl.style.left = `${anchors.right.x}px`;
      rightEl.style.top = `${anchors.right.y}px`;
      rightEl.style.transform = 'translate(0, -50%)';
    }
    if (selfEl) {
      selfEl.style.left = `${anchors.self.x}px`;
      selfEl.style.top = `${anchors.self.y}px`;
      selfEl.style.transform = 'translate(-50%, -50%)';
    }
  }

  private render(): void {
    const snap = this.lastSnap;
    if (!snap) return;

    const selfSeat = snap.seats[snap.viewerSeat];
    const hand = this.syncManualHand(selfSeat.hand ?? [], selfSeat.drawnTile, selfSeat.hasDrawn);
    const canDiscard =
      snap.phase === 'turn' &&
      snap.currentSeat === snap.viewerSeat &&
      snap.viewerLegalActions.some((a) => a.type === 'discard');

    const audioPrefs = playAudio.getPrefs();
    const is3d = this.appearancePrefs.mode === '3d';
    const darkTheme = document.documentElement.dataset.theme !== 'light';
    const stageLook = computeStageAppearanceStyling(this.appearancePrefs, is3d, darkTheme);
    const aiMode = this.lobbyPrefs.aiCoachMode;

    // Build per-tile AI probability map for hand-top vertical bars (`paipu-review` style!)
    const probByTile = new Map<number, number>();
    let bestDiscardTile: number | null = null;
    if (aiMode === 'always' && snap.coachHints) {
      for (const c of snap.coachHints) {
        if (c.action.type === 'discard' && c.action.tile !== undefined) {
          probByTile.set(c.action.tile, (probByTile.get(c.action.tile) ?? 0) + c.prob);
          if (bestDiscardTile === null) bestDiscardTile = c.action.tile;
        }
      }
    }

    const handDealIn = this.lobbyPrefs.showDealInBar ? snap.coachEval?.handDealIn : undefined;
    const hasDealInRow = Boolean(handDealIn && Object.keys(handDealIn).length > 0 && canDiscard);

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
            const isThink = snap.aiThinkingSeat === abs;
            return `<div class="mcr-3d-plate ${cls} ${isTurn ? 'is-turn' : ''}">
              <span class="mcr-wind-chip">${WIND_CHARS[abs]}</span>
              <span class="p-name">${esc(st.name)}</span>
              <span class="p-score ${st.score > 0 ? 'pos' : st.score < 0 ? 'neg' : ''}">${st.score > 0 ? `+${st.score}` : st.score}</span>
              ${renderFlowerBadgeHtml(st.flowers.length)}
              ${isThink ? `<span class="mcr-thinking-dot">•••</span>` : ''}
            </div>`;
          })
          .join('')
      : '';

    const themePopoverHtml = this.showThemePopover
      ? `<div class="mcr-theme-pop">
          ${renderAppearanceControlsHtml(this.appearancePrefs)}
          <div class="tp-sec-title" style="margin-top:10px">AI 타패 속도</div>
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
          </div>
          <div class="tp-sec-title" style="margin-top:10px">표시 옵션</div>
          <div class="tp-opt-list">
            <label class="mp-toggle"><input type="checkbox" id="pop-dealin" ${this.lobbyPrefs.showDealInBar ? 'checked' : ''} /><span>방총률 · 위험도</span></label>
            <label class="mp-toggle"><input type="checkbox" id="pop-roadmap" ${this.lobbyPrefs.showYakuRoadmap ? 'checked' : ''} /><span>목표 역 로드맵</span></label>
            <label class="mp-toggle"><input type="checkbox" id="pop-tsumogiri" ${this.lobbyPrefs.showTsumogiri ? 'checked' : ''} /><span>쯔모기리 음영</span></label>
          </div>
          <div class="tp-audio-wrap" style="margin-top:10px">
            ${renderAudioMixerHtml('dock', this.audioMixerOpen)}
          </div>
        </div>`
      : '';

    const handHtml = hand
      .map((t, idx) => {
        const isLastDrawn = idx === hand.length - 1 && selfSeat.hasDrawn;
        const isSelected = this.selectedTileIdx === idx;
        const isTenpaiDiscard = this.lobbyPrefs.showTenpaiAssist && snap.discardTenpaiMap.has(t);
        const has8Fan = isTenpaiDiscard && snap.discardTenpaiMap.get(t)!.hasEligible8FanWait;
        const canReorder = !this.lobbyPrefs.autoSort && !isLastDrawn;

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
          isSelected ? 'is-selected' : '',
          isTenpaiDiscard ? (has8Fan ? 'is-tp-8' : 'is-tp-low') : '',
          isBest ? 'is-ai-rec' : '',
        ]
          .filter(Boolean)
          .join(' ');
        const dot = isTenpaiDiscard
          ? `<span class="tp-dot ${has8Fan ? 'ok' : 'low'}" title="${has8Fan ? '최소 8점 충족 텐파이' : '8점 미만 텐파이'}"></span>`
          : '';
        return `<button class="hand-tile-btn ${cls}" data-hidx="${idx}" data-tid="${t}" ${canReorder ? 'draggable="true"' : ''} type="button">
          ${probBarHtml}
          <span class="hand-tile-wrap">${dot}${renderTileSvg(t, 'hd')}</span>
          ${dealInHtml}
        </button>`;
      })
      .join('');

    const selfMeldsHtml = !is3d
      ? selfSeat.melds
          .map((m) => `<span class="mcr-meld-group">${m.tiles.map((t) => renderTileSvg(t, 'ml')).join('')}</span>`)
          .join('')
      : '';

    const hasWaitsDock = this.lobbyPrefs.showTenpaiAssist && snap.currentTenpaiWaits.length > 0;
    const aiHudLabel = aiMode === 'always' ? 'AI 항상' : aiMode === 'after' ? 'AI 직후' : 'AI OFF';

    this.container.innerHTML = `
      <div class="mcr-play-shell" ${stageLook.dataAttrs}>
        <div class="mcr-hud-bar">
          <div class="hud-left-grp">
            <button class="mp-btn mp-btn-sm" id="tb-exit">← 로비</button>
            <div class="hud-round-pill">
              <b>${WIND_CHARS[snap.roundWind]}${snap.roundNumber}局</b>
              <span>${snap.roundIndex + 1}/${snap.totalRounds}국</span>
              <span>남은 패 <b>${snap.wallRemaining}</b>장</span>
            </div>
          </div>
          <div class="hud-right-grp">
            <button class="mp-btn mp-btn-sm ${is3d ? 'mp-btn-primary' : ''}" id="tb-toggle-3d">${is3d ? '3D 탁자' : '2D 탁자'}</button>
            <button class="mp-btn mp-btn-sm" id="tb-theme-btn">탁자 · 옵션</button>
            <button class="mp-btn mp-btn-sm ${aiMode !== 'off' ? 'is-on' : ''}" id="tb-ai-mode" title="단축키 A">${aiHudLabel}</button>
            <button class="mp-btn mp-btn-sm ${this.lobbyPrefs.showDealInBar ? 'is-on' : ''}" id="tb-dealin">방총률</button>
            <button class="mp-btn mp-btn-sm ${this.lobbyPrefs.showYakuRoadmap ? 'is-on' : ''}" id="tb-roadmap" title="목표 역 어시스트 ON/OFF">목표 역</button>
            <button class="mp-btn mp-btn-sm mp-btn-yaku" id="tb-yaku-guide" title="단축키 Y">역 도감</button>
            <button class="mp-btn mp-btn-sm" id="tb-feedback" title="대국 중 버그 제보 · 기능 건의 (Discord 전달)">피드백</button>
            <button class="mp-btn mp-btn-sm" id="tb-mute" title="마스터 음소거 전환">${playAudio.isAllMuted() ? '음소거' : '소리 켜짐'}</button>
          </div>
          ${themePopoverHtml}
        </div>

        <div class="mcr-stage pr-play-stage ${is3d ? 'is-3d is-tilt-3d' : 'is-2d'}" id="mcr-stage" ${stageLook.dataAttrs} style="${stageLook.stageStyle}">
          ${
            is3d
              ? `<canvas id="mcr-3d-canvas" class="mcr-3d-canvas"></canvas>${oppHudHtml}`
              : renderMcrBoard2DHtml(snap, {
                  showTsumogiri: this.lobbyPrefs.showTsumogiri,
                  highlightTileId: this.lobbyPrefs.showTenpaiAssist ? this.hoveredTileId : null,
                  outerStyleAttr: stageLook.outerStyleAttr,
                })
          }

          <div class="mcr-phase-banner ${this.phaseBanner ? `is-${this.phaseBanner.kind}` : ''}" id="mcr-phase-banner" ${this.phaseBanner ? '' : 'hidden'}>
            ${
              this.phaseBanner
                ? `<img src="${this.phaseBanner.kind === 'flower' ? '/brand/flower-phase.png' : '/brand/round-start.png'}" alt="${this.phaseBanner.kind}" />${this.phaseBanner.sub ? `<div class="pb-sub">${esc(this.phaseBanner.sub)}</div>` : ''}`
                : ''
            }
          </div>

          ${
            this.callShout
              ? `<div class="mcr-call-shout is-kind-${this.callShout.kind} is-pos-${this.callShout.pos}" id="mcr-call-shout"><span>${esc(this.callShout.text)}</span></div>`
              : ''
          }

          ${this.renderLeftAutoDockHtml()}

          ${
            hasWaitsDock
              ? `<button type="button" class="mcr-wait-dock-btn ${this.waitPopPinned ? 'is-open' : ''}" id="mcr-wait-dock-btn" title="현재 텐파이 대기패 보기">
                  <span class="wd-q">?</span><span>대기패 ${snap.currentTenpaiWaits.length}종</span>
                </button>`
              : ''
          }

          ${this.renderTenpaiTooltipHtml(snap)}
          ${this.renderActionDockHtml(snap)}
          ${this.renderCoachBarHtml(snap)}
          ${this.renderAfterDiscardPortalHtml()}
        </div>

        <div class="mcr-self-dock ${hasDealInRow ? 'has-dealin' : ''} ${aiMode === 'always' ? 'has-ai-bars' : ''}">
          ${this.renderYakuRoadmapHtml(snap)}
          <div class="self-hand-row">
            ${
              !is3d
                ? `<div class="self-badge ${snap.currentSeat === snap.viewerSeat && snap.phase === 'turn' ? 'is-turn' : ''}">
                    <span class="mcr-wind-chip">${WIND_CHARS[selfSeat.seat]}</span>
                    <strong>${esc(selfSeat.name)}</strong>
                    <span class="self-score ${selfSeat.score > 0 ? 'pos' : selfSeat.score < 0 ? 'neg' : ''}">${selfSeat.score > 0 ? `+${selfSeat.score}` : selfSeat.score}</span>
                    ${renderFlowerBadgeHtml(selfSeat.flowers.length)}
                  </div>`
                : ''
            }
            <div class="self-hand-strip ${!this.lobbyPrefs.autoSort ? 'is-manual-sort' : ''}" id="self-hand-strip">
              ${handHtml}
            </div>
            ${selfMeldsHtml ? `<div class="self-melds-strip">${selfMeldsHtml}</div>` : ''}
          </div>
        </div>

        ${this.renderSettlementModalHtml(snap)}
      </div>
    `;

    this.cleanup3d();
    const activeImg = getActiveCustomMatItem(this.appearancePrefs);
    if (is3d) {
      const canvas = this.container.querySelector<HTMLCanvasElement>('#mcr-3d-canvas');
      if (canvas) {
        this.renderer3d = new McrTable3DRenderer(canvas);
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
        this.renderer3d.render(snap);
        this.position3DPlates();
        this.resizeObserver = new ResizeObserver(() => {
          if (this.lastSnap) {
            this.renderer3d?.render(this.lastSnap);
            this.position3DPlates();
          }
        });
        this.resizeObserver.observe(canvas);
      }
    } else {
      this.cleanup2dScaler = attachBoard2DScaler(this.container);
    }

    this.bindEvents(snap, canDiscard);
  }

  private cycleAiCoachMode(): void {
    const order: LiveAiCoachMode[] = ['off', 'after', 'always'];
    const curIdx = order.indexOf(this.lobbyPrefs.aiCoachMode);
    const next = order[(curIdx + 1) % order.length];
    this.lobbyPrefs.aiCoachMode = next;
    if (next !== 'off' && !this.lobbyPrefs.coachModelId) {
      this.lobbyPrefs.coachModelId = 'mars-transformer-ppo';
    }
    saveLobbyPrefs(this.lobbyPrefs);
    this.session.setOptions({
      coachModelId: next !== 'off' ? (this.lobbyPrefs.coachModelId || 'mars-transformer-ppo') : null,
    });
    this.render();
  }

  private triggerQuickPassOrTsumogiri(snap: McrTableSnapshot): void {
    const legal = snap.viewerLegalActions;
    if (legal.length === 0) return;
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
    this.container.querySelector('#tb-exit')?.addEventListener('click', () => this.onExitLobby());

    this.container.querySelector('#tb-toggle-3d')?.addEventListener('click', () => {
      this.appearancePrefs.mode = this.appearancePrefs.mode === '3d' ? '2d' : '3d';
      saveTableAppearance(this.appearancePrefs);
      this.render();
    });

    this.container.querySelector('#tb-theme-btn')?.addEventListener('click', () => {
      this.showThemePopover = !this.showThemePopover;
      this.render();
    });

    bindAppearanceControls(this.container, this.appearancePrefs, () => this.render());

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
        const muteBtn = this.container.querySelector<HTMLButtonElement>('#tb-mute');
        if (muteBtn) muteBtn.textContent = playAudio.isAllMuted() ? '음소거' : '소리 켜짐';
      },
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
    this.container.querySelector('#tb-feedback')?.addEventListener('click', () => {
      openFeedbackModal({
        currentView: 'live_match',
        extraMeta: {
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

    // Right-click & Double-tap tsumogiri/pass on empty stage
    const stageEl = this.container.querySelector<HTMLElement>('#mcr-stage');
    if (stageEl) {
      stageEl.addEventListener('contextmenu', (e) => {
        if (!this.lobbyPrefs.rightClickPass) return;
        e.preventDefault();
        this.triggerQuickPassOrTsumogiri(snap);
      });
      stageEl.addEventListener('dblclick', (e) => {
        if (!this.lobbyPrefs.doubleTapPass) return;
        if ((e.target as HTMLElement).closest('button')) return;
        this.triggerQuickPassOrTsumogiri(snap);
      });
    }

    // Exact 6-option left convenience slide-out dock
    this.container.querySelector('#dock-auto-sort')?.addEventListener('click', () => {
      this.lobbyPrefs.autoSort = !this.lobbyPrefs.autoSort;
      saveLobbyPrefs(this.lobbyPrefs);
      this.render();
    });
    this.container.querySelector('#dock-auto-hu')?.addEventListener('click', () => {
      this.lobbyPrefs.autoHuForHuman = !this.lobbyPrefs.autoHuForHuman;
      saveLobbyPrefs(this.lobbyPrefs);
      this.render();
    });
    this.container.querySelector('#dock-no-call')?.addEventListener('click', () => {
      this.lobbyPrefs.noCallForHuman = !this.lobbyPrefs.noCallForHuman;
      saveLobbyPrefs(this.lobbyPrefs);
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
      this.render();
    });

    this.container.querySelector('#mcr-wait-dock-btn')?.addEventListener('click', () => {
      this.waitPopPinned = !this.waitPopPinned;
      this.render();
    });

    // Hand tile interactions (hover same-tile highlight + click/dblclick discard + smooth drag reorder when autoSort OFF)
    this.container.querySelectorAll<HTMLButtonElement>('.hand-tile-btn').forEach((btn) => {
      const hidx = Number(btn.dataset.hidx);
      const tid = Number(btn.dataset.tid);

      btn.addEventListener('mouseenter', () => {
        if (this.hoveredTileId !== tid) {
          this.hoveredTileId = tid;
          if (this.lobbyPrefs.showTenpaiAssist) {
            this.renderer3d?.setVisualOptions({ highlightTileId: tid });
            this.update2DSameTileHighlight(tid);
            if (snap.discardTenpaiMap.has(tid)) this.updateTenpaiBoxInPlace(snap);
          }
        }
      });

      btn.addEventListener('mouseleave', () => {
        if (this.hoveredTileId === tid && this.selectedTileIdx === null) {
          this.hoveredTileId = null;
          this.renderer3d?.setVisualOptions({ highlightTileId: null });
          this.update2DSameTileHighlight(null);
          this.updateTenpaiBoxInPlace(snap);
        }
      });

      // Smooth manual reorder via drag & drop when autoSort is OFF
      if (!this.lobbyPrefs.autoSort) {
        btn.addEventListener('dragstart', (e) => {
          this.dragSrcIdx = hidx;
          this.dragMoved = false;
          btn.classList.add('is-dragging');
          e.dataTransfer?.setData('text/plain', String(hidx));
          if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
        });
        btn.addEventListener('dragover', (e) => {
          if (this.dragSrcIdx === null || this.dragSrcIdx === hidx) return;
          e.preventDefault();
          btn.classList.add('is-drop-target');
        });
        btn.addEventListener('dragleave', () => btn.classList.remove('is-drop-target'));
        btn.addEventListener('drop', (e) => {
          e.preventDefault();
          btn.classList.remove('is-drop-target');
          if (this.dragSrcIdx === null || this.dragSrcIdx === hidx) return;
          const src = this.dragSrcIdx;
          const selfHasDrawn = snap.seats[snap.viewerSeat].hasDrawn;
          const maxReorderIdx = selfHasDrawn ? this.manualHand.length - 2 : this.manualHand.length - 1;
          if (src <= maxReorderIdx && hidx <= maxReorderIdx) {
            const [moved] = this.manualHand.splice(src, 1);
            this.manualHand.splice(hidx, 0, moved);
            this.dragMoved = true;
            this.selectedTileIdx = null;
            playAudio.playDraw();
            this.render();
          }
        });
        btn.addEventListener('dragend', () => {
          this.dragSrcIdx = null;
          btn.classList.remove('is-dragging');
          this.container.querySelectorAll('.is-drop-target').forEach((el) => el.classList.remove('is-drop-target'));
        });
      }

      btn.addEventListener('click', () => {
        if (this.dragMoved) {
          this.dragMoved = false;
          return;
        }
        if (!canDiscard) return;
        if (this.lobbyPrefs.oneClickDiscard || this.selectedTileIdx === hidx) {
          this.selectedTileIdx = null;
          this.hoveredTileId = null;
          void this.dispatchHumanAction({ type: 'discard', tile: tid });
        } else {
          this.selectedTileIdx = hidx;
          this.hoveredTileId = tid;
          playAudio.playDraw();
          this.render();
        }
      });

      btn.addEventListener('dblclick', () => {
        if (!canDiscard) return;
        this.selectedTileIdx = null;
        this.hoveredTileId = null;
        void this.dispatchHumanAction({ type: 'discard', tile: tid });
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

    // Settlement modal buttons
    this.container.querySelector('#settle-next-btn')?.addEventListener('click', () => {
      void this.session.dispatch({ type: 'next_round' });
    });
    this.container.querySelector('#settle-paipu-btn')?.addEventListener('click', () => {
      if (this.lastSnap && this.onOpenPaipu) this.onOpenPaipu(this.lastSnap);
    });
    this.container.querySelector('#settle-exit-btn')?.addEventListener('click', () => {
      this.onExitLobby();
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

  private cleanup3d(): void {
    if (this.cleanup2dScaler) {
      this.cleanup2dScaler();
      this.cleanup2dScaler = null;
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (this.renderer3d) {
      this.renderer3d.dispose();
      this.renderer3d = null;
    }
  }

  dispose(): void {
    window.removeEventListener('keydown', this.keyHandler);
    if (this.callShoutTimer) clearTimeout(this.callShoutTimer);
    if (this.afterFeedbackTimer) clearTimeout(this.afterFeedbackTimer);
    this.afterPortalHost?.remove();
    this.afterPortalHost = null;
    this.clearPhaseTimers();
    if (this.unsub) {
      this.unsub();
      this.unsub = null;
    }
    this.cleanup3d();
  }
}
