/**
 * Dedicated Full-Viewport 4-Seat 입체 나니키루 Scenario Editor (`fullTableEditorModal.ts`),
 * modeled faithfully on paipu-review's interactive `/editor` (`scenarioEditorView.ts`) UX
 * and adapted natively for MCR (국표마작):
 *  - Direct `+` empty slots on all 4 rivers, all 4 meld zones, all 4 flower pockets, and self hand
 *  - Click center compass core (round/wind/turn/wall) or any of the 4 score bars / seat plates
 *    to open anchored inline popovers for instant score, nickname, flower, wind, & wall editing
 *  - Undo / Redo stack (`Ctrl+Z` / `Ctrl+Y`), 2D interactive edit + 3D live preview toggle
 *  - Docked right tile/flower palette + multi-model deep learning AI evaluation & 8-fan Tenpai assist
 */

import { formatActionLabelKo } from '../ai/features/action235.ts';
import {
  type BotzoneStepEvent,
  type McrLegalAction,
  type McrMeld,
  type RiverTile,
  buildScoreHand,
} from '../mcr/mcrGame.ts';
import {
  evaluateDiscardTenpaiOptions,
  evaluateTenpaiWaits,
} from '../mcr/tenpaiCalculator.ts';
import { TileId, WIND_CHARS, WIND_NAMES_KO, sortTileIds, tileNameKo } from '../mcr/tiles.ts';
import { analyzeHandYakuPotential } from '../mcr/yakuPotential.ts';
import {
  type Board2DEditorOptions,
  attachBoard2DScaler,
  computeStageAppearanceStyling,
  renderMcrBoard2DHtml,
  renderMeldBlockHtml,
  renderTileSvg,
} from '../render/mcrTable2d.ts';
import { McrTable3DRenderer } from '../render/mcrTable3dCanvas.ts';
import type {
  AiDecisionContext,
  AiDecisionOutput,
  McrAiDecisionProvider,
  McrTableSnapshot,
  SeatSnapshot,
} from '../session/types.ts';
import { getActiveCustomMatItem, loadTableAppearance } from '../storage/tableAppearance.ts';
import {
  type McrNanikiruModelRec,
  type McrNanikiruSnapshot,
  openMcrNanikiruModal,
} from './nanikiruShare.ts';
import {
  type ScenarioStudioSeed,
  createRandomFullTableSeed,
  listInstalledNeuralModels,
  synthesizeStudioRoundEvents,
} from './scenarioStudioModal.ts';
import {
  autoFixMcrScenario,
  validateMcrScenario,
  type McrValidationFocusZone,
} from '../mcr/scenarioValidator.ts';
import type { PhotoRefContext } from '../vision/mahjongYoloTypes.ts';
import { openPhotoImportModal, type PhotoImportApplyPayload } from './photoImportModal.ts';
import { mountPhotoRefViewer, type PhotoRefViewerHandle } from './photoRefViewer.ts';
import { bindMcrValidationBarEvents, renderMcrValidationBarHtml } from './scenarioValidationBar.ts';

const FTE_ICO_CAMERA = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><path d="M23 19H1V8h5l2-3h8l2 3h5z"/><circle cx="12" cy="13" r="4"/></svg>`;
const FTE_ICO_IMG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><rect x="3" y="3" width="18" height="18"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`;

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

type EditorAddZone =
  | 'hand'
  | 'river'
  | 'chi'
  | 'pon'
  | 'daiminkan'
  | 'shominkan'
  | 'ankan'
  | 'flower';

type ActivePopover = { kind: 'round' } | { kind: 'seat'; seat: number } | null;

interface EditorState {
  roundWind: number;
  roundNumber: number;
  viewerSeat: number;
  turnNumber: number;
  wallRemaining: number;
  hand: number[];
  drawnTile: number | null;
  melds: [McrMeld[], McrMeld[], McrMeld[], McrMeld[]];
  flowers: [number[], number[], number[], number[]];
  rivers: [RiverTile[], RiverTile[], RiverTile[], RiverTile[]];
  scores: [number, number, number, number];
  seatNames: [string, string, string, string];
  roundEvents: BotzoneStepEvent[];
}

const FLOWER_IDS: readonly number[] = [
  TileId.F0,
  TileId.F1,
  TileId.F2,
  TileId.F3,
  TileId.F4,
  TileId.F5,
  TileId.F6,
  TileId.F7,
];

const ZONE_LABELS: Record<EditorAddZone, string> = {
  hand: '내 손패',
  river: '버림패',
  chi: '치 후로',
  pon: '퐁 후로',
  daiminkan: '대명공',
  shominkan: '가깡',
  ankan: '암공',
  flower: '화패',
};

function cloneState(s: ScenarioStudioSeed | EditorState): EditorState {
  return {
    roundWind: s.roundWind,
    roundNumber: s.roundNumber,
    viewerSeat: s.viewerSeat,
    turnNumber: s.turnNumber,
    wallRemaining: s.wallRemaining,
    hand: [...s.hand],
    drawnTile: s.drawnTile,
    melds: [
      s.melds[0].map((m) => ({ ...m, tiles: [...m.tiles] })),
      s.melds[1].map((m) => ({ ...m, tiles: [...m.tiles] })),
      s.melds[2].map((m) => ({ ...m, tiles: [...m.tiles] })),
      s.melds[3].map((m) => ({ ...m, tiles: [...m.tiles] })),
    ],
    flowers: [[...s.flowers[0]], [...s.flowers[1]], [...s.flowers[2]], [...s.flowers[3]]],
    rivers: [
      s.rivers[0].map((r) => ({ ...r })),
      s.rivers[1].map((r) => ({ ...r })),
      s.rivers[2].map((r) => ({ ...r })),
      s.rivers[3].map((r) => ({ ...r })),
    ],
    scores: [...s.scores] as [number, number, number, number],
    seatNames: [...s.seatNames] as [string, string, string, string],
    roundEvents: [...(s.roundEvents ?? [])],
  };
}

function createEmptyState(viewerSeat = 0, roundWind = 0): EditorState {
  return {
    roundWind,
    roundNumber: 1,
    viewerSeat,
    turnNumber: 1,
    wallRemaining: 92,
    hand: [],
    drawnTile: null,
    melds: [[], [], [], []],
    flowers: [[], [], [], []],
    rivers: [[], [], [], []],
    scores: [0, 0, 0, 0],
    seatNames: ['나', '하가 AI', '대면 AI', '상가 AI'],
    roundEvents: [],
  };
}

function computeUsedCounts(st: EditorState): number[] {
  const used = new Array<number>(34).fill(0);
  for (const t of st.hand) if (t >= 0 && t < 34) used[t]++;
  for (let s = 0; s < 4; s++) {
    for (const m of st.melds[s]) {
      for (const t of m.tiles) if (t >= 0 && t < 34) used[t]++;
    }
    for (const rv of st.rivers[s]) {
      if (!rv.claimed && rv.tile >= 0 && rv.tile < 34) used[rv.tile]++;
    }
  }
  return used;
}

function computePublicVisibleCounts(st: EditorState): number[] {
  const vis = new Array<number>(34).fill(0);
  for (let s = 0; s < 4; s++) {
    for (const m of st.melds[s]) {
      if (m.type === 'ankan') continue;
      for (const t of m.tiles) if (t >= 0 && t < 34) vis[t]++;
    }
    for (const rv of st.rivers[s]) {
      if (!rv.claimed && rv.tile >= 0 && rv.tile < 34) vis[rv.tile]++;
    }
  }
  return vis;
}

function computeAutoWallRemaining(st: EditorState): number {
  let riverCount = 0;
  let flowerCount = 0;
  let kongCount = 0;
  for (let s = 0; s < 4; s++) {
    riverCount += st.rivers[s].filter((r) => !r.claimed).length;
    flowerCount += st.flowers[s].length;
    for (const m of st.melds[s]) {
      if (m.type === 'ankan' || m.type === 'daiminkan' || m.type === 'shominkan') kongCount++;
    }
  }
  // 144 total - 53 dealt (13*3 + 14) = 91 initial wall; each discard/flower/kong consumes ~1 draw
  return Math.max(0, Math.min(92, 91 - riverCount - flowerCount - kongCount));
}

function buildTableSnapshot(st: EditorState): McrTableSnapshot {
  const selfMelds = st.melds[st.viewerSeat] ?? [];
  const expected14 = 14 - selfMelds.length * 3;
  const isFull14 = st.hand.length === expected14;
  const seats = [0, 1, 2, 3].map((s): SeatSnapshot => {
    const isSelf = s === st.viewerSeat;
    const melds = st.melds[s] ?? [];
    return {
      seat: s,
      playerIdx: s,
      name: st.seatNames[s] || `${WIND_NAMES_KO[s]}가`,
      voiceId: '',
      isHuman: isSelf,
      score: st.scores[s],
      concealedCount: isSelf ? st.hand.length : Math.max(1, 13 - melds.length * 3),
      hand: isSelf ? [...st.hand] : null,
      hasDrawn: isSelf && isFull14,
      drawnTile: isSelf && isFull14 ? st.drawnTile : null,
      melds,
      flowers: [...st.flowers[s]],
      river: [...st.rivers[s]],
    };
  }) as [SeatSnapshot, SeatSnapshot, SeatSnapshot, SeatSnapshot];

  return {
    sessionKind: 'local',
    matchLength: 'one_round',
    roundIndex: 0,
    totalRounds: 1,
    roundWind: st.roundWind,
    roundNumber: st.roundNumber,
    phase: 'turn',
    currentSeat: st.viewerSeat,
    viewerSeat: st.viewerSeat,
    viewerPlayerIdx: st.viewerSeat,
    wallRemaining: st.wallRemaining,
    lastDiscarder: null,
    lastDiscardedTile: null,
    lastActionLabel: null,
    seats,
    viewerLegalActions: [],
    discardTenpaiMap: new Map(),
    currentTenpaiWaits: [],
    initFlowerSteps: [],
    recentFlowerStep: null,
    settlement: null,
    completedRounds: [],
    aiThinkingSeat: null,
    coachHints: null,
    coachEval: null,
    version: 1,
  };
}

function buildDecisionCtx(st: EditorState): AiDecisionContext {
  const uniqueTiles = Array.from(new Set(st.hand.filter((t) => t >= 0 && t < 34)));
  const legalActions: McrLegalAction[] = uniqueTiles.map((tile) => ({ type: 'discard', tile }));
  return {
    seat: st.viewerSeat,
    roundWind: st.roundWind,
    hand: [...st.hand],
    drawnTile: st.drawnTile,
    melds: st.melds,
    flowers: st.flowers,
    rivers: st.rivers,
    wallRemaining: st.wallRemaining,
    visibleCounts: computePublicVisibleCounts(st),
    lastDiscarder: null,
    lastDiscardedTile: null,
    phase: 'turn',
    legalActions,
    roundEvents: st.roundEvents.length > 0 ? st.roundEvents : synthesizeStudioRoundEvents(st),
  };
}

function relRoleKo(viewerSeat: number, absSeat: number): string {
  const rel = ((absSeat - viewerSeat) % 4 + 4) % 4;
  return rel === 0 ? '나' : rel === 1 ? '하가' : rel === 2 ? '대면' : '상가';
}

export function openFullTableEditorModal(options: {
  aiProvider: McrAiDecisionProvider;
  seed?: ScenarioStudioSeed;
  initialPhotoRef?: PhotoRefContext | null;
  onSwitchToFlat?: (currentSeed: ScenarioStudioSeed, photoRef?: PhotoRefContext | null) => void;
  onClose?: () => void;
}): void {
  document.getElementById('mp-fulltable-editor')?.remove();

  const initialSeed = options.seed ?? createRandomFullTableSeed(0, 0);
  let state: EditorState = cloneState(initialSeed);
  let undoStack: EditorState[] = [];
  let redoStack: EditorState[] = [];

  let dockTab: 'place' | 'ai' = 'place';
  let editSeatIdx: number = state.viewerSeat;
  let addMode: EditorAddZone = 'hand';
  let meldFromRel: 3 | 2 | 1 = 3; // 3=상가, 2=대면, 1=하가
  let riverTsumogiri = false;
  let viewKind: '2d' | '3d' = '2d';
  let activePopover: ActivePopover = null;
  let valBarExpanded = false;
  let fteNotice = '';
  let photoRef: PhotoRefContext | null = options.initialPhotoRef ?? null;
  let photoRefHandle: PhotoRefViewerHandle | null = null;

  let neuralModels: Array<{ id: string; name: string; shortName: string; color: string }> = [];
  let activeModelId = '';
  let evalResults: Array<{
    model: { id: string; name: string; shortName: string; color: string };
    output: AiDecisionOutput;
  }> = [];
  let evaluating = false;
  let evalStatus = '';

  let cleanup2d: (() => void) | null = null;
  let renderer3d: McrTable3DRenderer | null = null;
  let ro3d: ResizeObserver | null = null;

  const disposeRenderers = () => {
    cleanup2d?.();
    cleanup2d = null;
    ro3d?.disconnect();
    ro3d = null;
    renderer3d?.dispose();
    renderer3d = null;
  };

  const root = document.createElement('div');
  root.id = 'mp-fulltable-editor';
  root.className = 'mp-editor-fullscreen';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', '전체 화면 국면 편집기');

  const invalidateEval = () => {
    evalResults = [];
    evalStatus = '';
  };

  const pushHistory = () => {
    undoStack.push(cloneState(state));
    if (undoStack.length > 60) undoStack.shift();
    redoStack = [];
    invalidateEval();
  };

  const doUndo = () => {
    const prev = undoStack.pop();
    if (!prev) return;
    redoStack.push(cloneState(state));
    state = prev;
    invalidateEval();
    render();
  };

  const doRedo = () => {
    const next = redoStack.pop();
    if (!next) return;
    undoStack.push(cloneState(state));
    state = next;
    invalidateEval();
    render();
  };

  const close = () => {
    window.removeEventListener('keydown', onKey);
    disposeRenderers();
    photoRefHandle?.destroy();
    photoRefHandle = null;
    root.remove();
    options.onClose?.();
  };

  const openPhotoImport = (initialPhotoFile?: File) => {
    openPhotoImportModal({
      initialMode: 'table',
      initialRoundWind: state.roundWind,
      initialRoundNumber: state.roundNumber,
      initialViewerSeat: state.viewerSeat,
      initialPhotoFile,
      onApply: (payload: PhotoImportApplyPayload) => {
        pushHistory();
        state = cloneState(payload.result.seed);
        editSeatIdx = state.viewerSeat;
        addMode = 'hand';
        activePopover = null;
        valBarExpanded = false;
        photoRefHandle?.destroy();
        photoRefHandle = null;
        photoRef = payload.refContext;
        const lowN = payload.result.lowConfSlots.length;
        const oppUnkN = payload.result.lowConfSlots.filter(
          (x) => x.area === 'river' && x.isUnknown,
        ).length;
        fteNotice =
          lowN > 0
            ? oppUnkN === lowN
              ? `사진 인식을 적용했습니다. 타가 버림패의 ? ${oppUnkN}장은 그대로 두고 AI 분석을 실행할 수 있습니다.`
              : `사진 인식을 적용했습니다. ? 표시된 패 ${lowN}장을 원본 사진과 비교해 확인해 보세요.`
            : '사진 인식을 국면에 적용했습니다.';
        render();
      },
    });
  };

  const onKey = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    const isInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    if (e.key === 'Escape') {
      if (activePopover) {
        activePopover = null;
        render();
      } else {
        close();
      }
      return;
    }
    if (!isInput && (e.ctrlKey || e.metaKey)) {
      if (e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        doUndo();
      } else if (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey)) {
        e.preventDefault();
        doRedo();
      }
    }
  };
  window.addEventListener('keydown', onKey);

  const toggleFlowerForSeat = (seat: number, flowerId: number) => {
    pushHistory();
    const curIdx = state.flowers[seat].indexOf(flowerId);
    if (curIdx >= 0) {
      state.flowers[seat].splice(curIdx, 1);
    } else {
      // Remove from any other seat first (each of the 8 MCR flowers is unique)
      for (let s = 0; s < 4; s++) {
        const oi = state.flowers[s].indexOf(flowerId);
        if (oi >= 0) state.flowers[s].splice(oi, 1);
      }
      state.flowers[seat].push(flowerId);
      state.flowers[seat].sort((a, b) => a - b);
    }
    render();
  };

  const runEval = async (allModels: boolean) => {
    if (evaluating) return;
    const val = validateMcrScenario(state, { strictTimeline: true });
    if (!val.ok) {
      valBarExpanded = true;
      evalStatus =
        val.issues.find((i) => i.severity === 'error')?.message ??
        '국면 규칙이 충족되지 않았습니다. 하단 오류를 먼저 수정하거나 자동 보정을 눌러 주세요.';
      dockTab = 'ai';
      render();
      return;
    }
    const targets = allModels
      ? neuralModels
      : neuralModels.filter((m) => m.id === activeModelId).slice(0, 1);
    if (targets.length === 0) {
      evalStatus = '설치된 딥러닝 AI 모델이 없어요. 설정 → 모델 보관함에서 먼저 받아 주세요.';
      dockTab = 'ai';
      render();
      return;
    }
    evaluating = true;
    evalResults = [];
    dockTab = 'ai';
    activePopover = null;
    evalStatus = `${targets.length}개 AI 모델 추론 준비 중…`;
    render();

    const ctx = buildDecisionCtx(state);
    try {
      for (let i = 0; i < targets.length; i++) {
        const m = targets[i];
        evalStatus = `${m.shortName} 분석 중 (${i + 1}/${targets.length})…`;
        const stEl = root.querySelector<HTMLElement>('#fte-eval-status');
        if (stEl) stEl.textContent = evalStatus;
        const out = options.aiProvider.evaluateForAssist
          ? (await options.aiProvider.evaluateForAssist(m.id, ctx, true)) ??
            (await options.aiProvider.chooseAction(m.id, ctx))
          : await options.aiProvider.chooseAction(m.id, ctx);
        evalResults.push({ model: m, output: out });
      }
      evalStatus = `✓ ${evalResults.length}개 딥러닝 AI 분석 완료`;
      if (evalResults.length > 0 && !evalResults.some((e) => e.model.id === activeModelId)) {
        activeModelId = evalResults[0].model.id;
      }
    } catch (err) {
      evalStatus = `분석 실패: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      evaluating = false;
      render();
    }
  };

  const renderPopoverHtml = (): string => {
    if (!activePopover) return '';

    if (activePopover.kind === 'round') {
      return `
        <div class="fte-pop-backdrop" id="fte-pop-backdrop">
          <div class="fte-pop-card" role="dialog" aria-label="국면 정보 변경">
            <div class="fte-pop-head">
              <strong>국면 · 장풍 · 남은 패 설정</strong>
              <button type="button" class="mp-icon-btn" id="fte-pop-close" aria-label="닫기">✕</button>
            </div>
            <div class="fte-pop-body">
              <div class="fte-pop-field">
                <span class="fte-pop-lbl">장풍</span>
                <div class="mp-seg-group">
                  ${[0, 1, 2, 3]
                    .map(
                      (w) =>
                        `<button type="button" class="mp-seg-btn ${state.roundWind === w ? 'is-active' : ''}" data-pop-rwind="${w}">${WIND_NAMES_KO[w]}장</button>`,
                    )
                    .join('')}
                </div>
              </div>
              <div class="fte-pop-field">
                <span class="fte-pop-lbl">국 번호</span>
                <div class="mp-seg-group">
                  ${[1, 2, 3, 4]
                    .map(
                      (n) =>
                        `<button type="button" class="mp-seg-btn ${state.roundNumber === n ? 'is-active' : ''}" data-pop-rnum="${n}">${n}국</button>`,
                    )
                    .join('')}
                </div>
              </div>
              <div class="fte-pop-field">
                <span class="fte-pop-lbl">내 자풍 (시점)</span>
                <div class="mp-seg-group">
                  ${[0, 1, 2, 3]
                    .map(
                      (w) =>
                        `<button type="button" class="mp-seg-btn ${state.viewerSeat === w ? 'is-active' : ''}" data-pop-swind="${w}">${WIND_NAMES_KO[w]}가</button>`,
                    )
                    .join('')}
                </div>
              </div>
              <div class="fte-pop-grid2">
                <div class="fte-pop-field">
                  <span class="fte-pop-lbl">순목</span>
                  <div class="fte-stepper">
                    <button type="button" class="mp-btn mp-btn-xs" id="pop-turn-dec">−</button>
                    <input type="number" class="mp-input fte-step-inp" id="pop-turn-inp" min="1" max="30" value="${state.turnNumber}" />
                    <button type="button" class="mp-btn mp-btn-xs" id="pop-turn-inc">+</button>
                  </div>
                </div>
                <div class="fte-pop-field">
                  <span class="fte-pop-lbl">남은 패</span>
                  <div class="fte-stepper">
                    <button type="button" class="mp-btn mp-btn-xs" id="pop-wall-dec">−</button>
                    <input type="number" class="mp-input fte-step-inp" id="pop-wall-inp" min="0" max="92" value="${state.wallRemaining}" />
                    <button type="button" class="mp-btn mp-btn-xs" id="pop-wall-inc">+</button>
                  </div>
                </div>
              </div>
            </div>
            <div class="fte-pop-foot">
              <button type="button" class="mp-btn mp-btn-xs" id="pop-wall-auto">남은 패 자동 계산</button>
              <button type="button" class="mp-btn mp-btn-xs mp-btn-primary" id="fte-pop-done">완료</button>
            </div>
          </div>
        </div>
      `;
    }

    const s = activePopover.seat;
    const role = relRoleKo(state.viewerSeat, s);
    const isSelf = s === state.viewerSeat;
    const otherSum = [0, 1, 2, 3].reduce((acc, idx) => (idx === s ? acc : acc + state.scores[idx]), 0);
    const zeroSumTarget = -otherSum;
    const flowerOwner = new Map<number, number>();
    for (let seat = 0; seat < 4; seat++) {
      for (const fl of state.flowers[seat]) flowerOwner.set(fl, seat);
    }

    return `
      <div class="fte-pop-backdrop" id="fte-pop-backdrop">
        <div class="fte-pop-card" role="dialog" aria-label="좌석 점수 · 화패 변경">
          <div class="fte-pop-head">
            <div style="display:flex;align-items:center;gap:6px">
              <span class="fte-pill">${role} · ${WIND_NAMES_KO[s]}가</span>
              <strong>좌석 정보 변경</strong>
            </div>
            <button type="button" class="mp-icon-btn" id="fte-pop-close" aria-label="닫기">✕</button>
          </div>
          <div class="fte-pop-body">
            <div class="fte-pop-field">
              <span class="fte-pop-lbl">닉네임</span>
              <input type="text" class="mp-input" id="pop-seat-name" maxlength="18" value="${esc(state.seatNames[s])}" />
            </div>

            <div class="fte-pop-field">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
                <span class="fte-pop-lbl">점수 (국표 기준점 ±)</span>
                <button type="button" class="mp-btn mp-btn-xs" id="pop-score-balance" title="4좌석 합계가 0이 되도록 맞춤">합계 0 맞춤 (${zeroSumTarget > 0 ? `+${zeroSumTarget}` : zeroSumTarget})</button>
              </div>
              <div class="fte-stepper">
                <button type="button" class="mp-btn mp-btn-xs" data-pop-score-delta="-8">−8</button>
                <input type="number" class="mp-input fte-step-inp" id="pop-seat-score" value="${state.scores[s]}" />
                <button type="button" class="mp-btn mp-btn-xs" data-pop-score-delta="8">+8</button>
              </div>
              <div class="fte-quick-chips">
                ${[-64, -32, -16, 0, 16, 32, 64]
                  .map((val) =>
                    val === 0
                      ? `<button type="button" class="mp-btn mp-btn-xs" id="pop-score-zero">0점</button>`
                      : `<button type="button" class="mp-btn mp-btn-xs" data-pop-score-delta="${val}">${val > 0 ? `+${val}` : val}</button>`,
                  )
                  .join('')}
              </div>
            </div>

            <div class="fte-pop-field">
              <span class="fte-pop-lbl">화패 선택 (${state.flowers[s].length}장 · 클릭하여 추가/제거)</span>
              <div class="fte-flower-pick-grid">
                ${FLOWER_IDS.map((fl) => {
                  const owner = flowerOwner.get(fl);
                  const ownedHere = owner === s;
                  const ownedOther = owner !== undefined && owner !== s;
                  return `
                    <button type="button" class="fte-fl-pick-btn ${ownedHere ? 'is-owned' : ''} ${ownedOther ? 'is-other' : ''}" data-pop-fl="${fl}" title="${tileNameKo(fl)}${ownedOther ? ` (${WIND_NAMES_KO[owner!]}가 보유 — 클릭 시 이동)` : ''}">
                      ${renderTileSvg(fl, 'sm')}
                      <span>${ownedHere ? '보유' : ownedOther ? WIND_NAMES_KO[owner!] : tileNameKo(fl).slice(0, 1)}</span>
                    </button>
                  `;
                }).join('')}
              </div>
            </div>
          </div>
          <div class="fte-pop-foot">
            <div style="display:flex;gap:5px;flex-wrap:wrap">
              <button type="button" class="mp-btn mp-btn-xs" id="pop-arm-river">버림패 +</button>
              <button type="button" class="mp-btn mp-btn-xs" id="pop-arm-meld">후로 +</button>
              ${!isSelf ? `<button type="button" class="mp-btn mp-btn-xs" id="pop-make-self">내 시점으로</button>` : ''}
            </div>
            <button type="button" class="mp-btn mp-btn-xs mp-btn-primary" id="fte-pop-done">완료</button>
          </div>
        </div>
      </div>
    `;
  };

  const renderAssistAndAiHtml = (usedCounts: number[]): string => {
    const selfMelds = state.melds[state.viewerSeat];
    const cleanHand = state.hand.filter((t) => t >= 0 && t < 34);
    const expected13 = 13 - selfMelds.length * 3;
    const expected14 = 14 - selfMelds.length * 3;
    const vis = computePublicVisibleCounts(state);
    const pot = analyzeHandYakuPotential(
      cleanHand,
      selfMelds,
      state.roundWind,
      state.viewerSeat,
      vis,
    );

    let tenpaiHtml = '';
    if (cleanHand.length === expected14) {
      const sh = buildScoreHand(cleanHand, selfMelds);
      const opts = evaluateDiscardTenpaiOptions(
        cleanHand,
        sh.callBlocks,
        vis,
        TileId.E + state.viewerSeat,
        TileId.E + state.roundWind,
      );
      if (opts.size > 0) {
        const sorted = Array.from(opts.values()).sort(
          (a, b) =>
            Number(b.hasEligible8FanWait) - Number(a.hasEligible8FanWait) ||
            b.totalRemaining - a.totalRemaining ||
            b.maxFan - a.maxFan,
        );
        tenpaiHtml = `
          <div class="st-assist-sub">
            <div class="st-sub-title">타패 시 즉시 텐파이 (${sorted.length}종)</div>
            <div class="st-tenpai-list">
              ${sorted
                .slice(0, 5)
                .map(
                  (o) => `
                <div class="st-tenpai-row">
                  <span class="st-disc-tag">${renderTileSvg(o.discardTile, 'sm')}<b>${tileNameKo(o.discardTile)}</b></span>
                  <div class="st-wait-chips">${o.waits
                    .slice(0, 4)
                    .map(
                      (w) =>
                        `<span class="st-wait-chip ${w.canTsumoHu || w.canRonHu ? 'is-8fan' : 'is-low'}">${renderTileSvg(w.tile, 'sm')}<b>${w.remaining}매</b><small>${Math.max(w.tsumoScore.totalScore, w.ronScore.totalScore)}점</small></span>`,
                    )
                    .join('')}</div>
                </div>`,
                )
                .join('')}
            </div>
          </div>
        `;
      }
    } else if (cleanHand.length === expected13) {
      const sh = buildScoreHand(cleanHand, selfMelds);
      const waits = evaluateTenpaiWaits(
        sh,
        vis,
        TileId.E + state.viewerSeat,
        TileId.E + state.roundWind,
      );
      if (waits.length > 0) {
        tenpaiHtml = `
          <div class="st-assist-sub">
            <div class="st-sub-title">현재 텐파이 대기패</div>
            <div class="st-wait-chips">
              ${waits
                .map((w) => {
                  const ok = w.canTsumoHu || w.canRonHu;
                  const pts = Math.max(w.tsumoScore.totalScore, w.ronScore.totalScore);
                  return `<span class="st-wait-chip ${ok ? 'is-8fan' : 'is-low'}">${renderTileSvg(w.tile, 'sm')}<b>${w.remaining}매</b><small>${pts}점</small></span>`;
                })
                .join('')}
            </div>
          </div>
        `;
      }
    }

    const shLabel =
      pot.bestShanten < 0 ? '화료형' : pot.bestShanten === 0 ? '텐파이' : `${pot.bestShanten}샹텐`;
    const remUnseen = Math.max(0, 136 - usedCounts.reduce((s, v) => s + v, 0));

    const cmpHtml =
      evalResults.length === 0
        ? `<div class="st-compare-empty">버튼을 눌러 현재 4인 입체 국면에 대한 딥러닝 AI 추천을 비교해 보세요.</div>`
        : `<div class="st-cmp-list">${evalResults
            .map((e) => {
              const isAct = e.model.id === activeModelId;
              return `
                <div class="st-cmp-row ${isAct ? 'is-active' : ''}" data-fte-pick-model="${esc(e.model.id)}">
                  <div class="st-cmp-model">
                    <span class="st-cmp-dot" style="background:${esc(e.model.color)}"></span>
                    <b>${esc(e.model.shortName)}</b>
                    <small>${Math.round(e.output.latencyMs)}ms</small>
                  </div>
                  <div class="st-cmp-cands">
                    ${e.output.candidates
                      .slice(0, 3)
                      .map(
                        (c, idx) =>
                          `<span class="st-cmp-chip ${idx === 0 ? 'is-best' : ''}"><b>${esc(c.label)}</b> <em>${Math.round(c.prob * 100)}%</em></span>`,
                      )
                      .join('')}
                  </div>
                </div>`;
            })
            .join('')}</div>`;

    return `
      <div class="fte-dock-stack">
        <div class="st-ai-card">
          <div class="st-ai-head">
            <b>딥러닝 AI 입체 국면 분석</b>
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
              ${
                neuralModels.length > 0
                  ? `
                <select id="fte-model-sel" class="mp-select rv-sel">
                  ${neuralModels.map((m) => `<option value="${esc(m.id)}" ${m.id === activeModelId ? 'selected' : ''}>${esc(m.shortName)}</option>`).join('')}
                </select>
                <button type="button" class="mp-btn mp-btn-sm" id="fte-eval-one" ${evaluating || !currentValOk ? 'disabled' : ''}>단일 분석</button>
                <button type="button" class="mp-btn mp-btn-sm mp-btn-primary" id="fte-eval-all" ${evaluating || !currentValOk ? 'disabled' : ''}>전체 비교 (${neuralModels.length})</button>
              `
                  : `<span class="mp-sub">설치된 딥러닝 AI가 없어요. 설정 → 모델 보관함에서 내려받아 주세요.</span>`
              }
            </div>
          </div>
          <div class="rv-prog-txt" id="fte-eval-status">${esc(evalStatus)}</div>
          ${cmpHtml}
        </div>

        <div class="st-assist-box">
          <div class="st-assist-head">
            <span class="st-shanten-chip ${pot.bestShanten <= 0 ? 'is-tenpai' : ''}">${shLabel}</span>
            ${pot.ukeireCount > 0 ? `<span class="st-meta-pill">유효 ${pot.ukeireCount}장</span>` : ''}
            ${pot.currentMinGuaranteedPts > 0 ? `<span class="st-meta-pill is-ok">확보 ${pot.currentMinGuaranteedPts}점+</span>` : ''}
            <span class="st-meta-pill">미공개 ${remUnseen}장</span>
          </div>
          ${
            pot.routes.length > 0
              ? `<div class="st-route-list">${pot.routes
                  .slice(0, 3)
                  .map(
                    (r) =>
                      `<div class="st-route-pill tone-${r.tone}"><b>${esc(r.nameKo)}</b><span>${esc(r.summary)}</span></div>`,
                  )
                  .join('')}</div>`
              : ''
          }
          ${tenpaiHtml}
        </div>
      </div>
    `;
  };

  let currentValOk = true;

  const render = () => {
    const val = validateMcrScenario(state, { strictTimeline: true });
    currentValOk = val.ok;
    if (val.ok) valBarExpanded = false;
    const usedCounts = val.usedCounts;
    const lowHandIdxSet = new Set(
      (photoRef?.lowConfSlots ?? [])
        .filter((s) => s.area === 'hand' || s.area === 'drawn')
        .map((s) => s.index),
    );
    const selfMelds = state.melds[state.viewerSeat];
    const expected14 = 14 - selfMelds.length * 3;
    const isFull14 = state.hand.length === expected14;
    const targetSeat = editSeatIdx;
    const targetIsSelf = targetSeat === state.viewerSeat;
    const targetMelds = state.melds[targetSeat];
    if (!targetIsSelf && addMode === 'hand') addMode = 'river';

    const totalFlowersCount =
      state.flowers[0].length +
      state.flowers[1].length +
      state.flowers[2].length +
      state.flowers[3].length;

    const tableSnap = buildTableSnapshot(state);
    const prefs = loadTableAppearance();
    const darkTheme = document.documentElement.dataset.theme !== 'light';
    const stageLook = computeStageAppearanceStyling(prefs, viewKind === '3d', darkTheme);

    const editorOpts: Board2DEditorOptions = {
      activeSeat: targetSeat,
      activeZone: addMode,
      totalFlowersCount,
      activePopoverKind: activePopover?.kind ?? null,
      activePopoverSeat: activePopover?.kind === 'seat' ? activePopover.seat : null,
    };

    // Active AI probability bars above viewer hand
    const activeEval =
      evalResults.find((e) => e.model.id === activeModelId) ?? evalResults[0] ?? null;
    const tileProbMap = new Map<number, number>();
    let bestTile: number | undefined;
    if (activeEval) {
      const top = activeEval.output.candidates[0];
      if (top?.action.type === 'discard' && top.action.tile !== undefined) bestTile = top.action.tile;
      for (const c of activeEval.output.candidates) {
        if (c.action.type === 'discard' && c.action.tile !== undefined) {
          tileProbMap.set(c.action.tile, Math.max(tileProbMap.get(c.action.tile) ?? 0, c.prob));
        }
      }
    }

    // Self hand tiles + paipu-review style empty `+` slots filling up to expected14!
    const handSlotsParts: string[] = [];
    for (let idx = 0; idx < expected14; idx++) {
      const isTsumoGap = idx === expected14 - 1 && expected14 > 1;
      if (idx < state.hand.length) {
        const tid = state.hand[idx];
        const prob = tileProbMap.get(tid) ?? 0;
        const isBest = bestTile !== undefined && tid === bestTile;
        const barH = prob >= 0.01 ? Math.max(4, Math.round(prob * 40)) : 0;
        const barHtml =
          activeEval && prob >= 0.01
            ? `<span class="rv-hand-prob-col ${isBest ? 'is-best' : ''}"><span class="rv-hp-pct">${Math.round(prob * 100)}%</span><span class="rv-hp-bar" style="height:${barH}px"></span></span>`
            : activeEval
              ? `<span class="rv-hand-prob-col is-empty"></span>`
              : '';
        const isLowConf = lowHandIdxSet.has(idx);
        handSlotsParts.push(`
          <button type="button" class="st-hand-tile-btn ${isTsumoGap ? 'is-drawn-gap' : ''} ${isBest ? 'is-ai-best' : ''} ${isLowConf ? 'is-photo-low' : ''}" data-fte-rm-hand="${idx}" title="클릭하면 ${tileNameKo(tid)} 제거${isLowConf ? ' · 사진 인식 저신뢰' : ''}">
            ${barHtml}
            ${renderTileSvg(tid, 'hd')}
            ${isLowConf ? '<i class="mui-low-q" aria-hidden="true">?</i>' : ''}
          </button>
        `);
      } else {
        const isFirstEmpty = idx === state.hand.length;
        const isActiveHandSlot = targetIsSelf && addMode === 'hand' && isFirstEmpty;
        handSlotsParts.push(`
          <button type="button" class="ed-hand-plus-slot ${isTsumoGap ? 'is-drawn-gap' : ''} ${isActiveHandSlot ? 'is-active-slot' : ''}" data-fte-arm-hand="1" title="클릭 후 우측 팔레트에서 패를 선택해 손패에 추가">
            <span>+</span>
          </button>
        `);
      }
    }

    const isSelfMeldArmed =
      targetIsSelf &&
      (addMode === 'chi' ||
        addMode === 'pon' ||
        addMode === 'daiminkan' ||
        addMode === 'shominkan' ||
        addMode === 'ankan');

    const selfMeldsHtml = [
      ...selfMelds.map(
        (m, idx) => `
          <button type="button" class="st-meld-btn" data-fte-rm-self-meld="${idx}" title="클릭하면 후로 제거">
            ${renderMeldBlockHtml(m, state.viewerSeat, 'ml', { revealed: true, isOwner: true })}
          </button>
        `,
      ),
      selfMelds.length < 4
        ? `<button type="button" class="ed-hand-meld-plus ${isSelfMeldArmed ? 'is-active-slot' : ''}" data-fte-arm-self-meld="1" title="내 후로(치·퐁·공) 추가">+ 후로</button>`
        : '',
    ].join('');

    const relSeats = [
      { rel: 0, role: '나' },
      { rel: 1, role: '하가' },
      { rel: 2, role: '대면' },
      { rel: 3, role: '상가' },
    ];

    const isMeldZone =
      addMode === 'chi' ||
      addMode === 'pon' ||
      addMode === 'daiminkan' ||
      addMode === 'shominkan' ||
      addMode === 'ankan';

    const flowerOwnerMap = new Map<number, number>();
    for (let s = 0; s < 4; s++) {
      for (const fl of state.flowers[s]) flowerOwnerMap.set(fl, s);
    }

    const paletteGroups = [
      { label: '만수', start: 0, end: 8 },
      { label: '통수', start: 9, end: 17 },
      { label: '삭수', start: 18, end: 26 },
      { label: '자패', start: 27, end: 33 },
    ];

    const tilePaletteHtml =
      addMode === 'flower'
        ? `
          <div class="fte-flower-pal-note">화패 8종 중 클릭하면 <b>${relRoleKo(state.viewerSeat, targetSeat)} (${WIND_NAMES_KO[targetSeat]}가)</b>에 추가/제거돼요.</div>
          <div class="fte-flower-pick-grid is-panel">
            ${FLOWER_IDS.map((fl) => {
              const owner = flowerOwnerMap.get(fl);
              const ownedHere = owner === targetSeat;
              const ownedOther = owner !== undefined && owner !== targetSeat;
              return `
                <button type="button" class="fte-fl-pick-btn ${ownedHere ? 'is-owned' : ''} ${ownedOther ? 'is-other' : ''}" data-fte-pal-fl="${fl}" title="${tileNameKo(fl)}">
                  ${renderTileSvg(fl, 'sm')}
                  <span>${ownedHere ? '✓ 보유' : ownedOther ? `${WIND_NAMES_KO[owner!]}가` : tileNameKo(fl)}</span>
                </button>
              `;
            }).join('')}
          </div>
        `
        : paletteGroups
            .map((g) => {
              const btns: string[] = [];
              for (let t = g.start; t <= g.end; t++) {
                const rem = Math.max(0, 4 - usedCounts[t]);
                const disabled =
                  (addMode === 'hand' && (!targetIsSelf || rem <= 0 || state.hand.length >= expected14)) ||
                  (addMode === 'river' && (rem <= 0 || state.rivers[targetSeat].length >= 24)) ||
                  (addMode === 'pon' &&
                    (rem < 3 ||
                      targetMelds.length >= 4 ||
                      (targetIsSelf && state.hand.length > expected14 - 3))) ||
                  ((addMode === 'ankan' || addMode === 'daiminkan' || addMode === 'shominkan') &&
                    (rem < 4 ||
                      targetMelds.length >= 4 ||
                      (targetIsSelf && state.hand.length > expected14 - 3))) ||
                  (addMode === 'chi' &&
                    (t >= 27 ||
                      t % 9 > 6 ||
                      targetMelds.length >= 4 ||
                      (targetIsSelf && state.hand.length > expected14 - 3) ||
                      usedCounts[t] >= 4 ||
                      usedCounts[t + 1] >= 4 ||
                      usedCounts[t + 2] >= 4));
                btns.push(`
                  <button type="button" class="st-pal-btn ${disabled ? 'is-disabled' : ''}" data-fte-pal="${t}" ${disabled ? 'disabled' : ''} title="${tileNameKo(t)} (남은 ${rem}장)">
                    ${renderTileSvg(t, 'sm')}
                    <span class="st-pal-rem">${rem}</span>
                  </button>
                `);
              }
              return `<div class="st-pal-row"><span class="st-pal-lbl">${g.label}</span><div class="st-pal-tiles">${btns.join('')}</div></div>`;
            })
            .join('');

    const placeTabHtml = `
      <div class="fte-dock-stack">
        <div class="fte-target-banner">
          <div class="fte-tb-copy">
            <span class="fte-tb-kicker">현재 입력 대상</span>
            <strong>${relRoleKo(state.viewerSeat, targetSeat)} (${WIND_NAMES_KO[targetSeat]}가) · ${ZONE_LABELS[addMode]}</strong>
          </div>
          <button type="button" class="mp-btn mp-btn-xs" id="fte-open-seat-pop">점수·화패 변경 ✎</button>
        </div>

        <div class="st-seat-tabs" role="tablist" aria-label="편집 좌석 선택">
          ${relSeats
            .map(({ rel, role }) => {
              const abs = (state.viewerSeat + rel) % 4;
              const sc = state.scores[abs];
              return `<button type="button" class="st-seat-tab ${abs === targetSeat ? 'is-active' : ''}" data-fte-seat="${abs}">
                <b>${role} · ${WIND_NAMES_KO[abs]}</b>
                <span class="fte-st-score">${sc > 0 ? `+${sc}` : sc}점 · 화${state.flowers[abs].length}</span>
                <small>강 ${state.rivers[abs].length} · 후로 ${state.melds[abs].length}</small>
              </button>`;
            })
            .join('')}
        </div>

        <div class="st-palette-card">
          <div class="st-pal-head">
            <div class="mp-seg-group fte-zone-seg">
              ${targetIsSelf ? `<button type="button" class="mp-seg-btn ${addMode === 'hand' ? 'is-active' : ''}" data-fte-add="hand">손패</button>` : ''}
              <button type="button" class="mp-seg-btn ${addMode === 'river' ? 'is-active' : ''}" data-fte-add="river">버림패</button>
              <button type="button" class="mp-seg-btn ${addMode === 'chi' ? 'is-active' : ''}" data-fte-add="chi">치</button>
              <button type="button" class="mp-seg-btn ${addMode === 'pon' ? 'is-active' : ''}" data-fte-add="pon">퐁</button>
              <button type="button" class="mp-seg-btn ${addMode === 'daiminkan' ? 'is-active' : ''}" data-fte-add="daiminkan">명공</button>
              <button type="button" class="mp-seg-btn ${addMode === 'shominkan' ? 'is-active' : ''}" data-fte-add="shominkan">가깡</button>
              <button type="button" class="mp-seg-btn ${addMode === 'ankan' ? 'is-active' : ''}" data-fte-add="ankan">암공</button>
              <button type="button" class="mp-seg-btn ${addMode === 'flower' ? 'is-active' : ''}" data-fte-add="flower">화패</button>
            </div>
          </div>

          ${
            addMode === 'river'
              ? `<div class="fte-sub-opt-row">
                  <label class="st-tsumo-chk"><input type="checkbox" id="fte-tsumo" ${riverTsumogiri ? 'checked' : ''} /><span>쯔모기리 음영으로 추가</span></label>
                  <button type="button" class="mp-btn mp-btn-xs" id="fte-clear-river">${WIND_NAMES_KO[targetSeat]} 버림패 비우기</button>
                </div>`
              : isMeldZone && addMode !== 'ankan'
                ? `<div class="fte-sub-opt-row">
                    <span class="mp-sub">후로 출처</span>
                    <div class="mp-seg-group">
                      <button type="button" class="mp-seg-btn ${meldFromRel === 3 ? 'is-active' : ''}" data-fte-from="3">상가</button>
                      <button type="button" class="mp-seg-btn ${meldFromRel === 2 ? 'is-active' : ''}" data-fte-from="2">대면</button>
                      <button type="button" class="mp-seg-btn ${meldFromRel === 1 ? 'is-active' : ''}" data-fte-from="1">하가</button>
                    </div>
                  </div>`
                : ''
          }

          <div class="st-pal-grid">${tilePaletteHtml}</div>
        </div>

        <div class="fte-tip-card">
          <b>빠른 편집 팁</b>
          <ul>
            <li>탁자 위 빈 <b>+</b> 칸을 누르면 해당 위치로 바로 입력 대상이 전환돼요.</li>
            <li>중앙 패널의 <b>국(東1局 · 남은 패)</b>이나 각 <b>점수칸·명패</b>를 누르면 점수·닉네임·화패·장풍 변경 옵션이 열려요.</li>
            <li>배치된 손패·버림패·후로·화패를 클릭하면 즉시 삭제돼요.</li>
          </ul>
        </div>
      </div>
    `;

    const existingFtePhotoHost = root.querySelector<HTMLElement>('#fte-photo-ref-host');
    if (existingFtePhotoHost) existingFtePhotoHost.remove();

    root.innerHTML = `
      <header class="fte-topbar">
        <div class="fte-tb-left">
          ${options.onSwitchToFlat ? `<button type="button" class="mp-btn mp-btn-sm" id="fte-to-flat">← 돌아가기</button>` : ''}
          <strong class="fte-title">국면 편집 (전체 화면)</strong>
          <button type="button" class="fte-pill is-clickable" id="fte-round-pill" title="클릭하면 장풍·국·순목·남은 패를 변경해요">
            ${WIND_CHARS[state.roundWind]}${state.roundNumber}국 · ${WIND_NAMES_KO[state.viewerSeat]}가 · ${state.turnNumber}순 · 남은 ${state.wallRemaining}장 ✎
          </button>
          <div class="fte-undo-grp">
            <button type="button" class="mp-btn mp-btn-xs" id="fte-undo" ${undoStack.length === 0 ? 'disabled' : ''} title="실행 취소 (Ctrl+Z)">↩</button>
            <button type="button" class="mp-btn mp-btn-xs" id="fte-redo" ${redoStack.length === 0 ? 'disabled' : ''} title="다시 실행 (Ctrl+Y)">↪</button>
          </div>
        </div>
        <div class="fte-tb-right">
          <button type="button" class="mp-btn mp-btn-sm st-photo-cta-btn" id="fte-photo-btn" title="오프라인 마작 사진으로 손패·4가 국면 자동 인식">${FTE_ICO_CAMERA}<span>사진 인식</span></button>
          <div class="mp-seg-group">
            <button type="button" class="mp-seg-btn ${viewKind === '2d' ? 'is-active' : ''}" data-fte-view="2d">2D 편집</button>
            <button type="button" class="mp-seg-btn ${viewKind === '3d' ? 'is-active' : ''}" data-fte-view="3d">3D 미리보기</button>
          </div>
          <button type="button" class="mp-btn mp-btn-sm" id="fte-rand-full">랜덤 국면</button>
          <button type="button" class="mp-btn mp-btn-sm" id="fte-clear-all">전체 비우기</button>
          <button type="button" class="mp-btn mp-btn-sm mp-btn-primary st-export-img-btn" id="fte-png-btn" title="현재 국면을 고해상도 이미지(PNG)로 저장·복사">${FTE_ICO_IMG}<span>이미지로 저장</span></button>
          <button type="button" class="mp-btn mp-btn-sm" id="fte-close">닫기</button>
        </div>
      </header>

      ${
        fteNotice
          ? `<div class="mui-studio-notice is-fte" id="fte-notice-bar">
              <span>${esc(fteNotice)}</span>
              <button type="button" class="mui-notice-close" id="fte-notice-close" aria-label="알림 닫기">✕</button>
            </div>`
          : ''
      }

      <div class="fte-body${photoRef ? ' has-photo-ref' : ''}">
        <div id="fte-photo-ref-slot"></div>
        <div class="fte-board-col">
          <div class="fte-stage pr-play-stage ${viewKind === '3d' ? 'is-3d is-tilt-3d' : 'is-2d'} is-editor-stage" id="fte-stage" ${stageLook.dataAttrs} style="${stageLook.stageStyle}">
            ${
              viewKind === '3d'
                ? `<canvas id="fte-3d-canvas" class="mcr-3d-canvas"></canvas>
                   <div class="fte-3d-hint">3D 미리보기 · 탁자 위 + 칸/점수 직접 편집은 <b>2D 편집</b>에서 가능해요</div>`
                : renderMcrBoard2DHtml(tableSnap, {
                    showTsumogiri: true,
                    revealAllHands: false,
                    showNicknames: true,
                    clickableSeatPlates: true,
                    outerStyleAttr: stageLook.outerStyleAttr,
                    editor: editorOpts,
                  })
            }
            ${renderPopoverHtml()}
          </div>

          <div class="fte-hand-dock">
            <div class="fte-hand-meta">
              <span><b>내 손패</b> (${state.hand.length}/${expected14}장) · 자풍 ${WIND_NAMES_KO[state.viewerSeat]}가</span>
              <div style="display:flex;gap:5px;flex-wrap:wrap">
                <button type="button" class="mp-btn mp-btn-xs" id="fte-fill-hand" ${state.hand.length >= expected14 ? 'disabled' : ''}>빈칸 채우기</button>
                <button type="button" class="mp-btn mp-btn-xs" id="fte-sort-hand" ${state.hand.length === 0 ? 'disabled' : ''}>정렬</button>
                <button type="button" class="mp-btn mp-btn-xs" id="fte-clear-hand" ${state.hand.length === 0 ? 'disabled' : ''}>손패 비우기</button>
              </div>
            </div>
            <div class="st-hand-wrap fte-hand-wrap">
              <div class="st-hand-strip">${handSlotsParts.join('')}</div>
              <div class="st-melds-strip">${selfMeldsHtml}</div>
            </div>
          </div>
        </div>

        <aside class="fte-side-col" aria-label="국면 편집 패널">
          <div class="fte-dock-tabs is-2col" role="tablist">
            <button type="button" class="fte-dock-tab ${dockTab === 'place' ? 'is-active' : ''}" data-fte-tab="place">패 팔레트 · 배치</button>
            <button type="button" class="fte-dock-tab ${dockTab === 'ai' ? 'is-active' : ''}" data-fte-tab="ai">AI 분석 · 텐파이</button>
          </div>
          <div class="fte-dock-body">
            ${dockTab === 'place' ? placeTabHtml : renderAssistAndAiHtml(usedCounts)}
          </div>
          <div class="fte-dock-foot">
            ${renderMcrValidationBarHtml(val, valBarExpanded, 'fte')}
          </div>
        </aside>
      </div>
    `;

    // Re-attach or mount persistent Photo Reference Viewer host
    const ftePhotoSlot = root.querySelector<HTMLElement>('#fte-photo-ref-slot');
    if (ftePhotoSlot) {
      if (photoRef) {
        const hostEl = existingFtePhotoHost ?? document.createElement('div');
        hostEl.id = 'fte-photo-ref-host';
        ftePhotoSlot.replaceWith(hostEl);
        if (!photoRefHandle) {
          photoRefHandle = mountPhotoRefViewer(hostEl, photoRef, {
            onReopenModal: () => openPhotoImport(),
            onClose: () => {
              photoRef = null;
              photoRefHandle = null;
              render();
            },
          });
        }
      } else {
        ftePhotoSlot.remove();
      }
    }

    // Mount live 2D / 3D renderer
    disposeRenderers();
    if (viewKind === '3d') {
      const cv = root.querySelector<HTMLCanvasElement>('#fte-3d-canvas');
      if (cv) {
        renderer3d = new McrTable3DRenderer(cv);
        const activeImg = getActiveCustomMatItem(prefs);
        renderer3d.setThemes(
          prefs.matTheme,
          prefs.backTheme,
          activeImg ? '' : prefs.customMatColor,
          prefs.customBackColor,
          activeImg?.dataUrl || '',
          prefs.customSurroundColor,
          activeImg?.avgColor || '',
          darkTheme,
        );
        renderer3d.render(tableSnap);
        ro3d = new ResizeObserver(() => renderer3d?.render(tableSnap));
        ro3d.observe(cv);
      }
    } else {
      const stEl = root.querySelector<HTMLElement>('#fte-stage');
      if (stEl) cleanup2d = attachBoard2DScaler(stEl);
    }

    // Topbar events
    root.querySelector('#fte-close')?.addEventListener('click', close);
    root.querySelector('#fte-photo-btn')?.addEventListener('click', () => openPhotoImport());
    root.querySelector('#fte-notice-close')?.addEventListener('click', () => {
      fteNotice = '';
      render();
    });
    bindMcrValidationBarEvents(root, 'fte', {
      onToggleExpand: () => {
        valBarExpanded = !valBarExpanded;
        render();
      },
      onAutoFix: () => {
        pushHistory();
        const res = autoFixMcrScenario(state);
        if (res.changed) {
          fteNotice = `자동 보정 완료: ${res.summary.slice(0, 3).join(', ') || '국면 정합성 정리'}`;
          render();
        }
      },
      onFocusIssue: (zone: McrValidationFocusZone, seat: number | undefined) => {
        dockTab = 'place';
        activePopover = null;
        if (zone === 'river') {
          editSeatIdx = seat ?? state.viewerSeat;
          addMode = 'river';
        } else if (zone === 'meld') {
          editSeatIdx = seat ?? state.viewerSeat;
          addMode = 'pon';
        } else if (zone === 'flower') {
          editSeatIdx = seat ?? state.viewerSeat;
          addMode = 'flower';
        } else if (zone === 'hand') {
          editSeatIdx = state.viewerSeat;
          addMode = 'hand';
        } else {
          activePopover = { kind: 'round' };
        }
        render();
      },
    });
    root.querySelector('#fte-to-flat')?.addEventListener('click', () => {
      const cur = cloneState(state);
      const curRef = photoRef;
      close();
      options.onSwitchToFlat?.(cur, curRef);
    });
    root.querySelector('#fte-round-pill')?.addEventListener('click', () => {
      activePopover = activePopover?.kind === 'round' ? null : { kind: 'round' };
      render();
    });
    root.querySelector('#fte-undo')?.addEventListener('click', doUndo);
    root.querySelector('#fte-redo')?.addEventListener('click', doRedo);
    root.querySelectorAll<HTMLButtonElement>('[data-fte-view]').forEach((b) => {
      b.addEventListener('click', () => {
        viewKind = b.dataset.fteView === '3d' ? '3d' : '2d';
        activePopover = null;
        render();
      });
    });
    root.querySelector('#fte-rand-full')?.addEventListener('click', () => {
      pushHistory();
      state = cloneState(createRandomFullTableSeed(state.roundWind, state.viewerSeat));
      editSeatIdx = state.viewerSeat;
      activePopover = null;
      render();
    });
    root.querySelector('#fte-clear-all')?.addEventListener('click', () => {
      pushHistory();
      state = createEmptyState(state.viewerSeat, state.roundWind);
      editSeatIdx = state.viewerSeat;
      addMode = 'hand';
      activePopover = null;
      render();
    });

    // Direct 2D board interactive `+` slots & click-to-delete bindings!
    root.querySelectorAll<HTMLElement>('[data-ed-slot]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const seat = Number(el.dataset.edSeat);
        const slot = el.dataset.edSlot;
        if (Number.isNaN(seat)) return;
        editSeatIdx = seat;
        if (slot === 'river') {
          addMode = 'river';
        } else if (slot === 'meld') {
          if (
            addMode !== 'chi' &&
            addMode !== 'pon' &&
            addMode !== 'daiminkan' &&
            addMode !== 'shominkan' &&
            addMode !== 'ankan'
          ) {
            addMode = 'pon';
          }
        } else if (slot === 'flower') {
          addMode = 'flower';
        }
        dockTab = 'place';
        activePopover = null;
        render();
      });
    });

    root.querySelectorAll<HTMLElement>('[data-ed-rm-river]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const [sStr, iStr] = (el.dataset.edRmRiver || '').split(':');
        const seat = Number(sStr);
        const idx = Number(iStr);
        if (!Number.isNaN(seat) && !Number.isNaN(idx) && state.rivers[seat]?.[idx]) {
          pushHistory();
          state.rivers[seat].splice(idx, 1);
          render();
        }
      });
    });

    root.querySelectorAll<HTMLElement>('[data-ed-rm-meld]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const [sStr, iStr] = (el.dataset.edRmMeld || '').split(':');
        const seat = Number(sStr);
        const idx = Number(iStr);
        if (!Number.isNaN(seat) && !Number.isNaN(idx) && state.melds[seat]?.[idx]) {
          pushHistory();
          state.melds[seat].splice(idx, 1);
          render();
        }
      });
    });

    root.querySelectorAll<HTMLElement>('[data-ed-rm-flower]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const [sStr, iStr] = (el.dataset.edRmFlower || '').split(':');
        const seat = Number(sStr);
        const idx = Number(iStr);
        if (!Number.isNaN(seat) && !Number.isNaN(idx) && state.flowers[seat]?.[idx] !== undefined) {
          pushHistory();
          state.flowers[seat].splice(idx, 1);
          render();
        }
      });
    });

    // Clickable center compass & score bars & seat plates -> inline popovers!
    root.querySelectorAll<HTMLElement>('[data-ed-pop]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const kind = el.dataset.edPop;
        if (kind === 'round') {
          activePopover = activePopover?.kind === 'round' ? null : { kind: 'round' };
          render();
        } else if (kind === 'seat') {
          const seat = Number(el.dataset.edSeat);
          if (!Number.isNaN(seat)) {
            editSeatIdx = seat;
            if (seat !== state.viewerSeat && addMode === 'hand') addMode = 'river';
            activePopover =
              activePopover?.kind === 'seat' && activePopover.seat === seat
                ? null
                : { kind: 'seat', seat };
            render();
          }
        }
      });
    });

    // Popover event bindings
    const backdrop = root.querySelector<HTMLElement>('#fte-pop-backdrop');
    backdrop?.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        activePopover = null;
        render();
      }
    });
    root.querySelector('#fte-pop-close')?.addEventListener('click', () => {
      activePopover = null;
      render();
    });
    root.querySelector('#fte-pop-done')?.addEventListener('click', () => {
      activePopover = null;
      render();
    });

    // Round popover controls
    root.querySelectorAll<HTMLButtonElement>('[data-pop-rwind]').forEach((b) => {
      b.addEventListener('click', () => {
        pushHistory();
        state.roundWind = Number(b.dataset.popRwind) || 0;
        render();
      });
    });
    root.querySelectorAll<HTMLButtonElement>('[data-pop-rnum]').forEach((b) => {
      b.addEventListener('click', () => {
        pushHistory();
        state.roundNumber = Number(b.dataset.popRnum) || 1;
        render();
      });
    });
    root.querySelectorAll<HTMLButtonElement>('[data-pop-swind]').forEach((b) => {
      b.addEventListener('click', () => {
        pushHistory();
        state.viewerSeat = Number(b.dataset.popSwind) || 0;
        editSeatIdx = state.viewerSeat;
        render();
      });
    });
    root.querySelector('#pop-turn-dec')?.addEventListener('click', () => {
      pushHistory();
      state.turnNumber = Math.max(1, state.turnNumber - 1);
      render();
    });
    root.querySelector('#pop-turn-inc')?.addEventListener('click', () => {
      pushHistory();
      state.turnNumber = Math.min(30, state.turnNumber + 1);
      render();
    });
    root.querySelector<HTMLInputElement>('#pop-turn-inp')?.addEventListener('change', (e) => {
      pushHistory();
      state.turnNumber = Math.max(1, Math.min(30, Number((e.target as HTMLInputElement).value) || 1));
      render();
    });
    root.querySelector('#pop-wall-dec')?.addEventListener('click', () => {
      pushHistory();
      state.wallRemaining = Math.max(0, state.wallRemaining - 1);
      render();
    });
    root.querySelector('#pop-wall-inc')?.addEventListener('click', () => {
      pushHistory();
      state.wallRemaining = Math.min(92, state.wallRemaining + 1);
      render();
    });
    root.querySelector<HTMLInputElement>('#pop-wall-inp')?.addEventListener('change', (e) => {
      pushHistory();
      state.wallRemaining = Math.max(0, Math.min(92, Number((e.target as HTMLInputElement).value) || 0));
      render();
    });
    root.querySelector('#pop-wall-auto')?.addEventListener('click', () => {
      pushHistory();
      state.wallRemaining = computeAutoWallRemaining(state);
      render();
    });

    // Seat popover controls
    if (activePopover?.kind === 'seat') {
      const seat = activePopover.seat;
      root.querySelector<HTMLInputElement>('#pop-seat-name')?.addEventListener('change', (e) => {
        pushHistory();
        state.seatNames[seat] = (e.target as HTMLInputElement).value.trim() || `${WIND_NAMES_KO[seat]}가`;
        render();
      });
      root.querySelector<HTMLInputElement>('#pop-seat-score')?.addEventListener('change', (e) => {
        pushHistory();
        state.scores[seat] = Number((e.target as HTMLInputElement).value) || 0;
        render();
      });
      root.querySelectorAll<HTMLButtonElement>('[data-pop-score-delta]').forEach((b) => {
        b.addEventListener('click', () => {
          pushHistory();
          state.scores[seat] += Number(b.dataset.popScoreDelta) || 0;
          render();
        });
      });
      root.querySelector('#pop-score-zero')?.addEventListener('click', () => {
        pushHistory();
        state.scores[seat] = 0;
        render();
      });
      root.querySelector('#pop-score-balance')?.addEventListener('click', () => {
        pushHistory();
        const otherSum = [0, 1, 2, 3].reduce((acc, idx) => (idx === seat ? acc : acc + state.scores[idx]), 0);
        state.scores[seat] = -otherSum;
        render();
      });
      root.querySelectorAll<HTMLButtonElement>('[data-pop-fl]').forEach((b) => {
        b.addEventListener('click', () => {
          const fl = Number(b.dataset.popFl);
          if (!Number.isNaN(fl)) toggleFlowerForSeat(seat, fl);
        });
      });
      root.querySelector('#pop-arm-river')?.addEventListener('click', () => {
        editSeatIdx = seat;
        addMode = 'river';
        dockTab = 'place';
        activePopover = null;
        render();
      });
      root.querySelector('#pop-arm-meld')?.addEventListener('click', () => {
        editSeatIdx = seat;
        addMode = 'pon';
        dockTab = 'place';
        activePopover = null;
        render();
      });
      root.querySelector('#pop-make-self')?.addEventListener('click', () => {
        pushHistory();
        state.viewerSeat = seat;
        editSeatIdx = seat;
        activePopover = null;
        render();
      });
    }

    // Hand dock bindings
    root.querySelectorAll<HTMLButtonElement>('[data-fte-rm-hand]').forEach((b) => {
      b.addEventListener('click', () => {
        pushHistory();
        state.hand.splice(Number(b.dataset.fteRmHand), 1);
        state.drawnTile = state.hand[state.hand.length - 1] ?? null;
        render();
      });
    });
    root.querySelectorAll<HTMLButtonElement>('[data-fte-arm-hand]').forEach((b) => {
      b.addEventListener('click', () => {
        editSeatIdx = state.viewerSeat;
        addMode = 'hand';
        dockTab = 'place';
        activePopover = null;
        render();
      });
    });
    root.querySelector('#fte-arm-self-meld, [data-fte-arm-self-meld]')?.addEventListener('click', () => {
      editSeatIdx = state.viewerSeat;
      if (!isMeldZone) addMode = 'pon';
      dockTab = 'place';
      activePopover = null;
      render();
    });
    root.querySelectorAll<HTMLButtonElement>('[data-fte-rm-self-meld]').forEach((b) => {
      b.addEventListener('click', () => {
        pushHistory();
        state.melds[state.viewerSeat].splice(Number(b.dataset.fteRmSelfMeld), 1);
        render();
      });
    });
    root.querySelector('#fte-sort-hand')?.addEventListener('click', () => {
      pushHistory();
      state.hand = sortTileIds(state.hand);
      state.drawnTile = state.hand[state.hand.length - 1] ?? null;
      render();
    });
    root.querySelector('#fte-clear-hand')?.addEventListener('click', () => {
      pushHistory();
      state.hand = [];
      state.drawnTile = null;
      render();
    });
    root.querySelector('#fte-fill-hand')?.addEventListener('click', () => {
      const need = expected14 - state.hand.length;
      if (need <= 0) return;
      const used = computeUsedCounts(state);
      const pool: number[] = [];
      for (let t = 0; t < 34; t++) {
        const rem = Math.max(0, 4 - used[t]);
        for (let k = 0; k < rem; k++) pool.push(t);
      }
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      pushHistory();
      const added = pool.slice(0, need);
      const combined = [...state.hand, ...added];
      const last = combined.pop();
      const sorted = sortTileIds(combined);
      if (last !== undefined) sorted.push(last);
      state.hand = sorted;
      state.drawnTile = state.hand[state.hand.length - 1] ?? null;
      render();
    });

    // Right inspector bindings
    root.querySelectorAll<HTMLButtonElement>('[data-fte-tab]').forEach((b) => {
      b.addEventListener('click', () => {
        dockTab = b.dataset.fteTab === 'ai' ? 'ai' : 'place';
        render();
      });
    });
    root.querySelector('#fte-open-seat-pop')?.addEventListener('click', () => {
      viewKind = '2d';
      activePopover = { kind: 'seat', seat: targetSeat };
      render();
    });
    root.querySelectorAll<HTMLButtonElement>('[data-fte-seat]').forEach((b) => {
      b.addEventListener('click', () => {
        editSeatIdx = Number(b.dataset.fteSeat);
        if (editSeatIdx !== state.viewerSeat && addMode === 'hand') addMode = 'river';
        render();
      });
    });
    root.querySelectorAll<HTMLButtonElement>('[data-fte-add]').forEach((b) => {
      b.addEventListener('click', () => {
        addMode = b.dataset.fteAdd as EditorAddZone;
        render();
      });
    });
    root.querySelectorAll<HTMLButtonElement>('[data-fte-from]').forEach((b) => {
      b.addEventListener('click', () => {
        const v = Number(b.dataset.fteFrom);
        if (v === 1 || v === 2 || v === 3) {
          meldFromRel = v;
          render();
        }
      });
    });
    root.querySelector<HTMLInputElement>('#fte-tsumo')?.addEventListener('change', (e) => {
      riverTsumogiri = (e.target as HTMLInputElement).checked;
    });
    root.querySelector('#fte-clear-river')?.addEventListener('click', () => {
      pushHistory();
      state.rivers[targetSeat] = [];
      render();
    });
    root.querySelectorAll<HTMLButtonElement>('[data-fte-pal-fl]').forEach((b) => {
      b.addEventListener('click', () => {
        const fl = Number(b.dataset.ftePalFl);
        if (!Number.isNaN(fl)) toggleFlowerForSeat(targetSeat, fl);
      });
    });
    root.querySelectorAll<HTMLButtonElement>('[data-fte-pal]').forEach((b) => {
      b.addEventListener('click', () => {
        const t = Number(b.dataset.ftePal);
        if (Number.isNaN(t)) return;
        const fromSeat = (targetSeat + meldFromRel) % 4;
        pushHistory();
        if (addMode === 'hand') {
          state.hand.push(t);
          if (state.hand.length < expected14) {
            state.hand = sortTileIds(state.hand);
          } else {
            const drawn = state.hand[state.hand.length - 1];
            state.hand = [...sortTileIds(state.hand.slice(0, -1)), drawn];
          }
          state.drawnTile = state.hand[state.hand.length - 1] ?? null;
        } else if (addMode === 'river') {
          state.rivers[targetSeat].push({ tile: t, tsumogiri: riverTsumogiri });
          state.wallRemaining = computeAutoWallRemaining(state);
        } else if (addMode === 'chi') {
          state.melds[targetSeat].push({
            type: 'chi',
            tiles: [t, t + 1, t + 2],
            firstTile: t,
            calledTile: t,
            fromSeat: (targetSeat + 3) % 4,
          });
        } else if (addMode === 'pon') {
          state.melds[targetSeat].push({
            type: 'pon',
            tiles: [t, t, t],
            firstTile: t,
            calledTile: t,
            fromSeat,
          });
        } else if (addMode === 'daiminkan') {
          state.melds[targetSeat].push({
            type: 'daiminkan',
            tiles: [t, t, t, t],
            firstTile: t,
            calledTile: t,
            fromSeat,
          });
        } else if (addMode === 'shominkan') {
          state.melds[targetSeat].push({
            type: 'shominkan',
            tiles: [t, t, t, t],
            firstTile: t,
            calledTile: t,
            fromSeat,
          });
        } else if (addMode === 'ankan') {
          state.melds[targetSeat].push({
            type: 'ankan',
            tiles: [t, t, t, t],
            firstTile: t,
            calledTile: t,
            fromSeat: targetSeat,
          });
        }
        render();
      });
    });

    // AI tab controls
    root.querySelector<HTMLSelectElement>('#fte-model-sel')?.addEventListener('change', (e) => {
      activeModelId = (e.target as HTMLSelectElement).value;
      render();
    });
    root.querySelector('#fte-eval-one')?.addEventListener('click', () => void runEval(false));
    root.querySelector('#fte-eval-all')?.addEventListener('click', () => void runEval(true));
    root.querySelectorAll<HTMLElement>('[data-fte-pick-model]').forEach((el) => {
      el.addEventListener('click', () => {
        if (el.dataset.ftePickModel) {
          activeModelId = el.dataset.ftePickModel;
          render();
        }
      });
    });

    // 입체 나니키루 PNG export
    root.querySelector('#fte-png-btn')?.addEventListener('click', () => {
      const modelsForImg: McrNanikiruModelRec[] = evalResults.map((e) => {
        const top = e.output.candidates[0];
        return {
          id: e.model.id,
          name: e.model.name,
          shortName: e.model.shortName,
          color: e.model.color,
          bestLabel: top?.label ?? formatActionLabelKo(e.output.chosen),
          bestTile: top?.action.type === 'discard' ? top.action.tile : undefined,
          bestProb: top?.prob ?? 1,
          candidates: e.output.candidates.slice(0, 4).map((c) => ({
            label: c.label,
            tile: c.action.type === 'discard' ? c.action.tile : undefined,
            prob: c.prob,
            ev: c.ev,
            dealInProb: c.dealInProb,
            eightFanProb: c.eightFanProb,
          })),
        };
      });
      const snapForImg: McrNanikiruSnapshot = {
        roundWind: state.roundWind,
        roundNumber: state.roundNumber,
        turnNumber: state.turnNumber,
        wallRemaining: state.wallRemaining,
        viewerSeat: state.viewerSeat,
        seatNames: state.seatNames,
        scores: state.scores,
        flowers: [
          state.flowers[0].length,
          state.flowers[1].length,
          state.flowers[2].length,
          state.flowers[3].length,
        ],
        rivers: state.rivers,
        melds: state.melds,
        hand: state.hand,
        hasDrawn: isFull14,
        models: modelsForImg,
      };
      openMcrNanikiruModal(snapForImg, undefined, viewKind === '3d' ? 'table3d' : 'table2d');
    });
  };

  document.body.appendChild(root);
  render();

  void listInstalledNeuralModels().then((list) => {
    neuralModels = list;
    activeModelId = list[0]?.id ?? '';
    render();
  });
}
