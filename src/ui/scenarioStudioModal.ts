/**
 * MCR Scenario Studio Modal (`scenarioStudioModal.ts`):
 * Ported & upgraded from paipu-review's What-If / Free Edit / Playthrough Studio,
 * enhanced with作연's MCR-native Tenpai 8-fan analyzer, Target Yaku Roadmap,
 * Multi-Model Deep Learning AI Comparison, and Nanikiru PNG Export.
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
  MINIMUM_HU_SCORE,
  evaluateDiscardTenpaiOptions,
  evaluateTenpaiWaits,
} from '../mcr/tenpaiCalculator.ts';
import { calculateMcrScore } from '../mcr/scoreCalculator.ts';
import { YAKU_INFO_MAP } from '../mcr/yakuCatalog.ts';
import { TileId, WIND_CHARS, WIND_NAMES_KO, sortTileIds, tileNameKo } from '../mcr/tiles.ts';
import { analyzeHandYakuPotential } from '../mcr/yakuPotential.ts';
import {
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
import {
  DEFAULT_COACH_MODEL_ID,
  MCR_MODEL_MAP,
  isNeuralCatalogEntry,
} from '../storage/mcrModelCatalog.ts';
import { listVaultModels } from '../storage/mcrModelVault.ts';
import { getActiveCustomMatItem, loadTableAppearance } from '../storage/tableAppearance.ts';
import { inspectAllModelStatuses } from './modelsView.ts';
import {
  type McrNanikiruLayout,
  type McrNanikiruModelRec,
  type McrNanikiruSnapshot,
  openMcrNanikiruModal,
} from './nanikiruShare.ts';
import { openFullTableEditorModal } from './fullTableEditorModal.ts';
import {
  autoFixMcrScenario,
  validateMcrScenario,
  type McrValidationFocusZone,
} from '../mcr/scenarioValidator.ts';
import type { PhotoRefContext } from '../vision/mahjongYoloTypes.ts';
import { openPhotoImportModal, type PhotoImportApplyPayload } from './photoImportModal.ts';
import { mountPhotoRefViewer, type PhotoRefViewerHandle } from './photoRefViewer.ts';
import { bindMcrValidationBarEvents, renderMcrValidationBarHtml } from './scenarioValidationBar.ts';

const ICO_CAMERA_SM = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><path d="M23 19H1V8h5l2-3h8l2 3h5z"/><circle cx="12" cy="13" r="4"/></svg>`;
const ICO_EXPORT_IMG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><rect x="3" y="3" width="18" height="18"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`;

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export interface ScenarioStudioSeed {
  roundWind: number; // 0..3
  roundNumber: number; // 1..4
  viewerSeat: number; // 0..3
  turnNumber: number;
  wallRemaining: number;
  hand: number[]; // concealed tiles (typically 13 or 14)
  drawnTile: number | null;
  melds: [McrMeld[], McrMeld[], McrMeld[], McrMeld[]];
  flowers: [number[], number[], number[], number[]];
  rivers: [RiverTile[], RiverTile[], RiverTile[], RiverTile[]];
  scores: [number, number, number, number];
  seatNames: [string, string, string, string];
  roundEvents?: BotzoneStepEvent[];
}

interface StudioState {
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

interface NeuralModelOption {
  id: string;
  name: string;
  shortName: string;
  color: string;
}

interface ModelEvalEntry {
  model: NeuralModelOption;
  output: AiDecisionOutput;
}

function cloneStudioState(s: StudioState): StudioState {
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
    roundEvents: [...s.roundEvents],
  };
}

function dealRandom14Tiles(): { hand: number[]; drawnTile: number } {
  const deck: number[] = [];
  for (let t = 0; t < 34; t++) {
    for (let k = 0; k < 4; k++) deck.push(t);
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  const dealt = deck.slice(0, 14);
  const drawnTile = dealt[13];
  const base = sortTileIds(dealt.slice(0, 13));
  return { hand: [...base, drawnTile], drawnTile };
}

export function createBlankStudioSeed(): ScenarioStudioSeed {
  const { hand, drawnTile } = dealRandom14Tiles();
  return {
    roundWind: 0,
    roundNumber: 1,
    viewerSeat: 0,
    turnNumber: 1,
    wallRemaining: 76,
    hand,
    drawnTile,
    melds: [[], [], [], []],
    flowers: [[], [], [], []],
    rivers: [[], [], [], []],
    scores: [0, 0, 0, 0],
    seatNames: ['나', '하가 AI', '대면 AI', '상가 AI'],
    roundEvents: [],
  };
}

/**
 * Generates a realistic mid-game 4-seat MCR 입체 나니키루 situation:
 * legal 136-tile pool, 6~10 discards per seat, occasional opponent melds & flowers,
 * zero-sum scores, and a legal 14-tile hand for the viewer.
 */
export function createRandomFullTableSeed(roundWind = 0, viewerSeat = 0): ScenarioStudioSeed {
  const deck: number[] = [];
  for (let t = 0; t < 34; t++) {
    for (let k = 0; k < 4; k++) deck.push(t);
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  let ptr = 0;
  const drawN = (n: number): number[] => {
    const res = deck.slice(ptr, ptr + n);
    ptr += n;
    return res;
  };

  const handRaw = drawN(14);
  const drawnTile = handRaw[13];
  const hand = [...sortTileIds(handRaw.slice(0, 13)), drawnTile];

  const turnNumber = 6 + Math.floor(Math.random() * 5); // 6~10순
  const rivers: [RiverTile[], RiverTile[], RiverTile[], RiverTile[]] = [[], [], [], []];
  const melds: [McrMeld[], McrMeld[], McrMeld[], McrMeld[]] = [[], [], [], []];

  for (let s = 0; s < 4; s++) {
    const cnt = s === viewerSeat ? turnNumber - 1 : turnNumber;
    for (let i = 0; i < cnt && ptr < deck.length; i++) {
      rivers[s].push({ tile: deck[ptr++], tsumogiri: Math.random() < 0.35 });
    }
  }

  // Give 1~2 opponents a realistic open Pon or Chi meld using remaining deck tiles
  const used = new Array<number>(34).fill(0);
  for (const t of hand) used[t]++;
  for (let s = 0; s < 4; s++) for (const r of rivers[s]) used[r.tile]++;
  for (let rel = 1; rel <= 3; rel++) {
    if (Math.random() > 0.55) continue;
    const s = (viewerSeat + rel) % 4;
    const fromSeat = (s + 3) % 4;
    // Try a Chi first, fallback to Pon
    let added = false;
    for (let attempt = 0; attempt < 12 && !added; attempt++) {
      const suit = Math.floor(Math.random() * 3);
      const base = suit * 9 + Math.floor(Math.random() * 7);
      if (used[base] < 4 && used[base + 1] < 4 && used[base + 2] < 4) {
        used[base]++;
        used[base + 1]++;
        used[base + 2]++;
        melds[s].push({
          type: 'chi',
          tiles: [base, base + 1, base + 2],
          firstTile: base,
          calledTile: base,
          fromSeat,
        });
        added = true;
      }
    }
  }

  // Assign 0~3 distinct flowers per seat from F0..F7
  const allFlowers = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => TileId.F0 + i);
  for (let i = allFlowers.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [allFlowers[i], allFlowers[j]] = [allFlowers[j], allFlowers[i]];
  }
  const flowers: [number[], number[], number[], number[]] = [[], [], [], []];
  let fPtr = 0;
  for (let s = 0; s < 4; s++) {
    const fCnt = Math.min(2, Math.floor(Math.random() * 3));
    for (let k = 0; k < fCnt && fPtr < allFlowers.length; k++) {
      flowers[s].push(allFlowers[fPtr++]);
    }
  }

  // Zero-sum realistic MCR scores
  const d0 = (Math.floor(Math.random() * 7) - 3) * 8;
  const d1 = (Math.floor(Math.random() * 7) - 3) * 8;
  const d2 = (Math.floor(Math.random() * 7) - 3) * 8;
  const scores: [number, number, number, number] = [d0, d1, d2, -(d0 + d1 + d2)];

  const wallRemaining = Math.max(8, 92 - turnNumber * 4 - fPtr);
  return {
    roundWind,
    roundNumber: 1 + Math.floor(Math.random() * 4),
    viewerSeat,
    turnNumber,
    wallRemaining,
    hand,
    drawnTile,
    melds,
    flowers,
    rivers,
    scores,
    seatNames: ['나', '하가 AI', '대면 AI', '상가 AI'],
    roundEvents: [],
  };
}

function buildStudioTableSnapshot(st: StudioState): McrTableSnapshot {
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

function computeUsedCounts(st: StudioState): number[] {
  const used = new Array<number>(34).fill(0);
  for (const t of st.hand) {
    if (t >= 0 && t < 34) used[t]++;
  }
  for (let s = 0; s < 4; s++) {
    for (const m of st.melds[s]) {
      for (const t of m.tiles) {
        if (t >= 0 && t < 34) used[t]++;
      }
    }
    for (const rv of st.rivers[s]) {
      if (!rv.claimed && rv.tile >= 0 && rv.tile < 34) used[rv.tile]++;
    }
  }
  return used;
}

function computePublicVisibleCounts(st: StudioState): number[] {
  const vis = new Array<number>(34).fill(0);
  for (let s = 0; s < 4; s++) {
    for (const m of st.melds[s]) {
      if (m.type === 'ankan') continue;
      for (const t of m.tiles) {
        if (t >= 0 && t < 34) vis[t]++;
      }
    }
    for (const rv of st.rivers[s]) {
      if (!rv.claimed && rv.tile >= 0 && rv.tile < 34) vis[rv.tile]++;
    }
  }
  return vis;
}

export function synthesizeStudioRoundEvents(st: Pick<
  ScenarioStudioSeed,
  'viewerSeat' | 'drawnTile' | 'flowers' | 'rivers' | 'melds'
>): BotzoneStepEvent[] {
  const events: BotzoneStepEvent[] = [];
  let seq = 1;
  for (let s = 0; s < 4; s++) {
    for (const fl of st.flowers[s]) {
      events.push({ seq: seq++, type: 'flower', seat: s, tile: fl });
    }
  }
  const maxRiver = Math.max(
    st.rivers[0].length,
    st.rivers[1].length,
    st.rivers[2].length,
    st.rivers[3].length,
  );
  for (let turn = 0; turn < maxRiver; turn++) {
    for (let s = 0; s < 4; s++) {
      const rv = st.rivers[s][turn];
      if (!rv) continue;
      events.push({ seq: seq++, type: 'draw', seat: s });
      events.push({ seq: seq++, type: 'play', seat: s, tile: rv.tile });
    }
  }
  for (let s = 0; s < 4; s++) {
    for (const m of st.melds[s]) {
      events.push({
        seq: seq++,
        type: m.type,
        seat: s,
        tile: m.calledTile ?? m.tiles[0],
        midTile: m.type === 'chi' ? m.tiles[1] : undefined,
      });
    }
  }
  events.push({ seq: seq++, type: 'draw', seat: st.viewerSeat, tile: st.drawnTile ?? undefined });
  return events;
}

function buildStudioDecisionContext(st: StudioState): AiDecisionContext {
  const uniqueTiles = Array.from(new Set(st.hand.filter((t) => t >= 0 && t < 34)));
  const legalActions: McrLegalAction[] = uniqueTiles.map((tile) => ({ type: 'discard', tile }));
  const roundEvents =
    st.roundEvents.length > 0 ? st.roundEvents : synthesizeStudioRoundEvents(st);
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
    roundEvents,
  };
}

export async function listInstalledNeuralModels(): Promise<NeuralModelOption[]> {
  const [statuses, vaultFiles] = await Promise.all([
    inspectAllModelStatuses(),
    listVaultModels(),
  ]);
  const out: NeuralModelOption[] = [];
  for (const s of statuses) {
    if (!s.ready || !isNeuralCatalogEntry(s.entry)) continue;
    out.push({
      id: s.entry.id,
      name: s.entry.name,
      shortName: s.entry.shortName || s.entry.name,
      color: s.entry.accentColor || '#60a5fa',
    });
  }
  for (const cm of vaultFiles) {
    if (cm.customModelId) {
      out.push({
        id: cm.customModelId,
        name: `[커스텀] ${cm.customName || cm.fileName}`,
        shortName: cm.customName || cm.fileName,
        color: '#a78bfa',
      });
    }
  }
  // Prefer Mars-PPO, KDens-S0, KDens3 first for crisp display order
  const order = [
    DEFAULT_COACH_MODEL_ID,
    'kdens3-master',
    'hzl-rlv6-m250',
    'kdens3-fold',
    'arthals-resnet20',
    'kdens-s0',
    'rl-league-l7b',
    'aug-bc-s0',
    'mars-transformer-bc',
    'fieldclone-def',
  ];
  out.sort((a, b) => {
    const ia = order.indexOf(a.id);
    const ib = order.indexOf(b.id);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  return out;
}

export interface ScenarioStudioMountHandle {
  dispose: () => void;
}

function mountScenarioStudioInternal(options: {
  aiProvider: McrAiDecisionProvider;
  seed?: ScenarioStudioSeed;
  container?: HTMLElement;
  onClose?: () => void;
}): ScenarioStudioMountHandle {
  const isPage = Boolean(options.container);
  if (!isPage) {
    document.getElementById('mp-studio-modal')?.remove();
  }

  const initialSeed: StudioState = cloneStudioState({
    ...(options.seed ?? createBlankStudioSeed()),
    roundEvents: options.seed?.roundEvents ?? [],
  });

  const hasFullTableData =
    initialSeed.rivers.some((r, idx) => idx !== initialSeed.viewerSeat && r.length > 0) ||
    initialSeed.melds.some((m, idx) => idx !== initialSeed.viewerSeat && m.length > 0) ||
    initialSeed.flowers.some((f) => f.length > 0);

  let state: StudioState = cloneStudioState(initialSeed);
  let workspace: 'hand' | 'table' = hasFullTableData ? 'table' : 'hand';
  let actionMode: 'edit' | 'playthrough' = 'edit';
  let addMode: 'hand' | 'river' | 'chi' | 'pon' | 'ankan' = 'hand';
  let editSeatIdx: number = state.viewerSeat;
  let riverTsumogiri = false;
  let tablePreviewKind: '2d' | '3d' = '2d';
  let cleanup2dScaler: (() => void) | null = null;
  let renderer3d: McrTable3DRenderer | null = null;
  let ro3d: ResizeObserver | null = null;
  let undoStack: StudioState[] = [];
  let neuralModels: NeuralModelOption[] = [];
  let activeModelId = '';
  let evalResults: ModelEvalEntry[] = [];
  let evaluating = false;
  let evalStatus = '';
  let valBarExpanded = false;
  let studioNotice = '';
  let photoRef: PhotoRefContext | null = null;
  let photoRefHandle: PhotoRefViewerHandle | null = null;
  let disposed = false;

  const disposePreviewRenderers = () => {
    cleanup2dScaler?.();
    cleanup2dScaler = null;
    ro3d?.disconnect();
    ro3d = null;
    renderer3d?.dispose();
    renderer3d = null;
  };

  const clearPhotoRef = () => {
    photoRefHandle?.destroy();
    photoRefHandle = null;
    photoRef = null;
  };

  let overlay: HTMLElement;
  if (isPage) {
    overlay = options.container!;
  } else {
    const modalOverlay = document.createElement('div');
    modalOverlay.id = 'mp-studio-modal';
    modalOverlay.className = 'mp-modal-overlay';
    modalOverlay.setAttribute('role', 'dialog');
    modalOverlay.setAttribute('aria-modal', 'true');
    modalOverlay.setAttribute('aria-label', '국면 스튜디오 · 손패 편집 · 국면 편집 · 이어치기');
    overlay = modalOverlay;
  }

  const close = () => {
    if (disposed) return;
    disposed = true;
    disposePreviewRenderers();
    clearPhotoRef();
    if (!isPage) {
      overlay.remove();
      options.onClose?.();
    }
  };

  const openPhotoImport = (initialPhotoFile?: File) => {
    openPhotoImportModal({
      initialMode: workspace === 'table' ? 'table' : 'flat',
      initialRoundWind: state.roundWind,
      initialRoundNumber: state.roundNumber,
      initialViewerSeat: state.viewerSeat,
      initialPhotoFile,
      onApply: (payload: PhotoImportApplyPayload) => {
        if (disposed) return;
        undoStack = [];
        state = cloneStudioState({ ...payload.result.seed, roundEvents: [] });
        workspace = payload.refContext.mode === 'table' ? 'table' : 'hand';
        actionMode = 'edit';
        editSeatIdx = state.viewerSeat;
        addMode = 'hand';
        valBarExpanded = false;
        photoRefHandle?.destroy();
        photoRefHandle = null;
        photoRef = payload.refContext;
        invalidateEval();
        const lowN = payload.result.lowConfSlots.length;
        const oppUnkN = payload.result.lowConfSlots.filter(
          (x) => x.area === 'river' && x.isUnknown,
        ).length;
        studioNotice =
          lowN > 0
            ? oppUnkN === lowN
              ? `사진 인식을 적용했습니다. 타가 버림패의 ? ${oppUnkN}장은 그대로 두고 바로 AI 분석을 실행할 수 있습니다.`
              : `사진 인식을 적용했습니다. ? 표시된 패 ${lowN}장을 원본 사진과 비교해 확인해 보세요.`
            : '사진 인식을 국면에 적용했습니다.';
        render();
      },
    });
  };

  const invalidateEval = () => {
    state.roundEvents = [];
    evalResults = [];
    evalStatus = '';
  };

  const runEvaluation = async (allModels: boolean) => {
    if (evaluating) return;
    const val = validateMcrScenario(state, { strictTimeline: workspace === 'table' });
    if (!val.ok) {
      valBarExpanded = true;
      evalStatus =
        val.issues.find((i) => i.severity === 'error')?.message ??
        '국면 규칙이 충족되지 않았습니다. 위 오류를 먼저 수정하거나 자동 보정을 눌러 주세요.';
      render();
      return;
    }
    const targets = allModels
      ? neuralModels
      : neuralModels.filter((m) => m.id === activeModelId).slice(0, 1);
    if (targets.length === 0) {
      evalStatus = '설치된 딥러닝 AI 모델이 없어요. 모델 보관함에서 먼저 받아 주세요.';
      render();
      return;
    }
    evaluating = true;
    evalResults = [];
    evalStatus = `${targets.length}개 AI 모델 추론 준비 중…`;
    render();

    const ctx = buildStudioDecisionContext(state);
    try {
      for (let i = 0; i < targets.length; i++) {
        const m = targets[i];
        evalStatus = `${m.shortName} 분석 중 (${i + 1}/${targets.length})…`;
        const stEl = overlay.querySelector<HTMLElement>('#st-eval-status');
        if (stEl) stEl.textContent = evalStatus;

        const out = options.aiProvider.evaluateForAssist
          ? (await options.aiProvider.evaluateForAssist(m.id, ctx, true)) ??
            (await options.aiProvider.chooseAction(m.id, ctx))
          : await options.aiProvider.chooseAction(m.id, ctx);
        evalResults.push({ model: m, output: out });
      }
      evalStatus = `✓ ${evalResults.length}개 딥러닝 모델 분석 완료`;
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

  const handlePlaythroughDiscard = (handIdx: number) => {
    const expected14 = 14 - state.melds[state.viewerSeat].length * 3;
    if (state.hand.length !== expected14) return;
    undoStack.push(cloneStudioState(state));
    const discarded = state.hand[handIdx];
    const nextHand = state.hand.filter((_, i) => i !== handIdx);
    const isTsumogiri = state.drawnTile !== null && handIdx === state.hand.length - 1;
    state.rivers[state.viewerSeat].push({ tile: discarded, tsumogiri: isTsumogiri });
    state.turnNumber += 1;

    // Build legal remaining unseen tile pool (strict 4-of-a-kind conservation)
    const used = computeUsedCounts({ ...state, hand: nextHand });
    const pool: number[] = [];
    for (let t = 0; t < 34; t++) {
      const rem = Math.max(0, 4 - used[t]);
      for (let k = 0; k < rem; k++) pool.push(t);
    }
    const takeRandomFromPool = (): number | null => {
      if (pool.length === 0) return null;
      const pick = Math.floor(Math.random() * pool.length);
      const tile = pool[pick];
      pool.splice(pick, 1);
      return tile;
    };

    // In 4-seat table mode (`국면 편집`), also advance the other 3 seats' rivers by 1 discard each
    let drawnCount = 0;
    if (workspace === 'table') {
      for (let offset = 1; offset <= 3; offset++) {
        const oppSeat = (state.viewerSeat + offset) % 4;
        if (state.rivers[oppSeat].length >= 24) continue;
        const oppTile = takeRandomFromPool();
        if (oppTile === null) break;
        state.rivers[oppSeat].push({ tile: oppTile, tsumogiri: Math.random() < 0.45 });
        drawnCount += 1;
      }
    }

    const sorted = sortTileIds(nextHand);
    const drawn = takeRandomFromPool();
    if (drawn !== null) {
      state.hand = [...sorted, drawn];
      state.drawnTile = drawn;
      drawnCount += 1;
    } else {
      state.hand = sorted;
      state.drawnTile = null;
    }
    state.wallRemaining = Math.max(0, state.wallRemaining - (workspace === 'table' ? Math.max(1, drawnCount) : 4));
    invalidateEval();
    render();
  };

  const renderAssistSection = (usedCounts: number[]): string => {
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

    let winScoreHtml = '';
    let tenpaiHtml = '';
    if (cleanHand.length === expected14) {
      const scoreHand = buildScoreHand(cleanHand, selfMelds);
      const winTile =
        state.drawnTile !== null && cleanHand.includes(state.drawnTile)
          ? state.drawnTile
          : cleanHand[cleanHand.length - 1];
      const baseWc = {
        winningTile: winTile,
        isLastTileInGame: state.wallRemaining <= 0,
        isLastTileOfItsKind: (vis[winTile] ?? 0) >= 3,
        isReplacementTile: false,
        isRobbingTheKong: false,
        seatWind: TileId.E + state.viewerSeat,
        roundWind: TileId.E + state.roundWind,
      };
      const tsumoRes = calculateMcrScore(scoreHand, { ...baseWc, isDiscarded: false });
      const ronRes = calculateMcrScore(scoreHand, { ...baseWc, isDiscarded: true });

      if (tsumoRes.isComplete || ronRes.isComplete) {
        const flowerCnt = state.flowers[state.viewerSeat].length;
        const primary = tsumoRes.isComplete ? tsumoRes : ronRes;
        const tsumoOk = tsumoRes.isComplete && tsumoRes.totalScore >= MINIMUM_HU_SCORE;
        const ronOk = ronRes.isComplete && ronRes.totalScore >= MINIMUM_HU_SCORE;
        const yakuChipsHtml = primary.yakus
          .map((y) => {
            const info = YAKU_INFO_MAP.get(y.yaku);
            const nameKo = info?.nameKo ?? `역 #${y.yaku}`;
            const nameZh = info?.nameZh ?? '';
            const pts = y.score * Math.max(1, y.count);
            const mult = y.count > 1 ? ` ×${y.count}` : '';
            const tierCls =
              pts >= 64 ? 't-88' : pts >= 24 ? 't-24' : pts >= 12 ? 't-12' : 't-low';
            return `<span class="st-win-yaku-chip ${tierCls}">
              <b>${esc(nameKo)}${mult}</b>
              ${nameZh ? `<small>${esc(nameZh)}</small>` : ''}
              <em>${pts}점</em>
            </span>`;
          })
          .join('');
        const flowerChipHtml =
          flowerCnt > 0
            ? `<span class="st-win-yaku-chip t-flower"><b>화패 ×${flowerCnt}</b><small>花牌</small><em>+${flowerCnt}점</em></span>`
            : '';

        const ronDiffNote =
          ronRes.isComplete &&
          tsumoRes.isComplete &&
          ronRes.totalScore !== tsumoRes.totalScore
            ? `<div class="st-win-ron-note">론 화료 기준: <b>${ronRes.totalScore}점</b>${flowerCnt > 0 ? ` (+화패 ${flowerCnt}점)` : ''} · ${ronRes.yakus
                .map((y) => {
                  const info = YAKU_INFO_MAP.get(y.yaku);
                  return `${info?.nameKo ?? `#${y.yaku}`}(${y.score * Math.max(1, y.count)}점)`;
                })
                .join(' · ')}</div>`
            : '';

        winScoreHtml = `
          <div class="st-win-panel ${tsumoOk || ronOk ? 'is-eligible' : 'is-short'}">
            <div class="st-win-head">
              <div class="st-win-title">
                <span class="st-win-tile-tag">${renderTileSvg(winTile, 'sm')}<span>화료패 · ${esc(tileNameKo(winTile))}</span></span>
                <span class="st-win-score-badge ${tsumoOk ? 'is-ok' : 'is-warn'}">
                  쯔모 <b>${tsumoRes.totalScore}점</b>${flowerCnt > 0 ? ` <small>(+화패 ${flowerCnt})</small>` : ''}
                </span>
                ${
                  ronRes.isComplete
                    ? `<span class="st-win-score-badge ${ronOk ? 'is-ok' : 'is-warn'}">
                        론 <b>${ronRes.totalScore}점</b>${flowerCnt > 0 ? ` <small>(+화패 ${flowerCnt})</small>` : ''}
                      </span>`
                    : ''
                }
              </div>
              <span class="st-win-elig-tag ${tsumoOk || ronOk ? 'is-ok' : 'is-warn'}">
                ${tsumoOk || ronOk ? '8점 기화 충족 · 화료 가능' : '8점 미만 · 기화 미달'}
              </span>
            </div>
            <div class="st-win-yaku-list">
              ${yakuChipsHtml}${flowerChipHtml}
            </div>
            ${ronDiffNote}
          </div>
        `;
      }

      const opts = evaluateDiscardTenpaiOptions(
        cleanHand,
        scoreHand.callBlocks,
        vis,
        TileId.E + state.viewerSeat,
        TileId.E + state.roundWind,
      );
      if (opts.size > 0) {
        const sortedOpts = Array.from(opts.values()).sort(
          (a, b) =>
            Number(b.hasEligible8FanWait) - Number(a.hasEligible8FanWait) ||
            b.totalRemaining - a.totalRemaining ||
            b.maxFan - a.maxFan,
        );
        tenpaiHtml = `
          <div class="st-assist-sub">
            <div class="st-sub-title">타패 시 즉시 텐파이 (${sortedOpts.length}종)</div>
            <div class="st-tenpai-list">
              ${sortedOpts
                .slice(0, 6)
                .map((opt) => {
                  const waitsStr = opt.waits
                    .slice(0, 5)
                    .map(
                      (w) =>
                        `<span class="st-wait-chip ${w.canTsumoHu || w.canRonHu ? 'is-8fan' : 'is-low'}">${renderTileSvg(w.tile, 'sm')}<b>${w.remaining}매</b><small>${Math.max(w.tsumoScore.totalScore, w.ronScore.totalScore)}점</small></span>`,
                    )
                    .join('');
                  return `
                    <div class="st-tenpai-row">
                      <span class="st-disc-tag">${renderTileSvg(opt.discardTile, 'sm')}<b>${tileNameKo(opt.discardTile)} 타패</b></span>
                      <div class="st-wait-chips">${waitsStr}</div>
                      <span class="st-rem-tot ${opt.hasEligible8FanWait ? 'is-ok' : 'is-warn'}">총 ${opt.totalRemaining}매 · ${opt.hasEligible8FanWait ? `최대 ${opt.maxFan}점` : '8점 미만'}</span>
                    </div>
                  `;
                })
                .join('')}
            </div>
          </div>
        `;
      }
    } else if (cleanHand.length === expected13) {
      const scoreHand = buildScoreHand(cleanHand, selfMelds);
      const waits = evaluateTenpaiWaits(
        scoreHand,
        vis,
        TileId.E + state.viewerSeat,
        TileId.E + state.roundWind,
      );
      if (waits.length > 0) {
        const totalRem = waits.reduce((s, w) => s + w.remaining, 0);
        tenpaiHtml = `
          <div class="st-assist-sub">
            <div class="st-sub-title">현재 텐파이 대기패 (총 ${totalRem}매)</div>
            <div class="st-wait-chips">
              ${waits
                .map((w) => {
                  const ok = w.canTsumoHu || w.canRonHu;
                  const bestPts = Math.max(w.tsumoScore.totalScore, w.ronScore.totalScore);
                  return `<span class="st-wait-chip ${ok ? 'is-8fan' : 'is-low'}">${renderTileSvg(w.tile, 'sm')}<b>${w.remaining}매</b><small>${bestPts}점${ok ? '' : ' (미달)'}</small></span>`;
                })
                .join('')}
            </div>
          </div>
        `;
      }
    }

    const shantenLabel =
      pot.bestShanten < 0
        ? '화료형'
        : pot.bestShanten === 0
          ? '텐파이'
          : `${pot.bestShanten}샹텐`;

    const routesHtml = pot.routes
      .slice(0, 3)
      .map(
        (r) => `
        <div class="st-route-pill tone-${r.tone}">
          <b>${esc(r.nameKo)}</b>
          <span>${esc(r.summary)}</span>
        </div>
      `,
      )
      .join('');

    const remWallCount = 136 - usedCounts.reduce((s, v) => s + v, 0);
    return `
      <div class="st-assist-box">
        <div class="st-assist-head">
          <span class="st-shanten-chip ${pot.bestShanten <= 0 ? 'is-tenpai' : ''}">${shantenLabel}</span>
          ${pot.ukeireCount > 0 ? `<span class="st-meta-pill">유효패 ${pot.ukeireCount}장</span>` : ''}
          ${pot.currentMinGuaranteedPts > 0 ? `<span class="st-meta-pill is-ok">확보 ${pot.currentMinGuaranteedPts}점+</span>` : ''}
          ${pot.specialAlert ? `<span class="st-meta-pill is-special">${esc(pot.specialAlert)}</span>` : ''}
          <span class="st-meta-pill">미공개 풀 ${Math.max(0, remWallCount)}장</span>
        </div>
        ${winScoreHtml}
        ${routesHtml ? `<div class="st-route-list">${routesHtml}</div>` : ''}
        ${tenpaiHtml}
      </div>
    `;
  };

  const renderCompareSection = (): string => {
    if (evalResults.length === 0) {
      return `<div class="st-compare-empty">위 버튼을 누르면 설치된 딥러닝 AI(${neuralModels.length}종)가 현재 국면을 즉시 비교·평가해 드려요.</div>`;
    }

    // Consensus check
    const topLabels = evalResults.map((e) => e.output.candidates[0]?.label ?? '-');
    const counts = new Map<string, number>();
    for (const l of topLabels) counts.set(l, (counts.get(l) ?? 0) + 1);
    const [topConsensus, topVotes] =
      Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0] ?? ['-', 0];
    const consensusText =
      evalResults.length >= 2
        ? topVotes === evalResults.length
          ? `전원 일치 · ${topConsensus} (${topVotes}/${evalResults.length})`
          : `다수 추천 · ${topConsensus} (${topVotes}/${evalResults.length})`
        : `최선 추천 · ${topConsensus}`;

    const rowsHtml = evalResults
      .map((entry) => {
        const isActive = entry.model.id === activeModelId;
        const cands = entry.output.candidates.slice(0, 3);
        return `
          <div class="st-cmp-row ${isActive ? 'is-active' : ''}" data-st-pick-model="${esc(entry.model.id)}" title="클릭하면 손패 위 확률 막대를 이 모델 기준으로 전환해요">
            <div class="st-cmp-model">
              <span class="st-cmp-dot" style="background:${esc(entry.model.color)}"></span>
              <b>${esc(entry.model.shortName)}</b>
              <small>${Math.round(entry.output.latencyMs)}ms</small>
            </div>
            <div class="st-cmp-cands">
              ${cands
                .map((c, idx) => {
                  const sub: string[] = [];
                  if (c.eightFanProb !== undefined) sub.push(`8점 ${Math.round(c.eightFanProb * 100)}%`);
                  if (c.dealInProb !== undefined) sub.push(`방총 ${(c.dealInProb * 100).toFixed(1)}%`);
                  return `<span class="st-cmp-chip ${idx === 0 ? 'is-best' : ''}"><b>${esc(c.label)}</b> <em>${Math.round(c.prob * 100)}%</em>${sub.length ? `<small>${sub.join(' · ')}</small>` : ''}</span>`;
                })
                .join('')}
            </div>
          </div>
        `;
      })
      .join('');

    return `
      <div class="st-cmp-head">
        <span class="st-consensus-pill">${esc(consensusText)}</span>
        <span class="mp-sub">모델 행을 클릭하면 손패 위 확률 막대가 전환돼요</span>
      </div>
      <div class="st-cmp-list">${rowsHtml}</div>
    `;
  };

  const render = () => {
    const val = validateMcrScenario(state, { strictTimeline: workspace === 'table' });
    if (val.ok) valBarExpanded = false;
    const usedCounts = val.usedCounts;
    const selfMelds = state.melds[state.viewerSeat];
    const expected14 = 14 - selfMelds.length * 3;
    const isFull14 = state.hand.length === expected14;
    const lowHandIdxSet = new Set(
      (photoRef?.lowConfSlots ?? [])
        .filter((s) => s.area === 'hand' || s.area === 'drawn')
        .map((s) => s.index),
    );

    // Active model per-tile probability bar lookup
    const activeEval =
      evalResults.find((e) => e.model.id === activeModelId) ?? evalResults[0] ?? null;
    const tileProbMap = new Map<number, number>();
    let bestTile: number | undefined;
    if (activeEval) {
      const top = activeEval.output.candidates[0];
      if (top?.action.type === 'discard' && top.action.tile !== undefined) {
        bestTile = top.action.tile;
      }
      for (const c of activeEval.output.candidates) {
        if (c.action.type === 'discard' && c.action.tile !== undefined) {
          tileProbMap.set(c.action.tile, Math.max(tileProbMap.get(c.action.tile) ?? 0, c.prob));
        }
      }
    }

    const handHtml = state.hand
      .map((tid, idx) => {
        const isDrawnGap = isFull14 && idx === state.hand.length - 1;
        const prob = tileProbMap.get(tid) ?? 0;
        const isBest = bestTile !== undefined && tid === bestTile;
        const barH = prob >= 0.01 ? Math.max(4, Math.round(prob * 44)) : 0;
        const barHtml =
          activeEval && prob >= 0.01
            ? `<span class="rv-hand-prob-col ${isBest ? 'is-best' : ''}"><span class="rv-hp-pct">${Math.round(prob * 100)}%</span><span class="rv-hp-bar" style="height:${barH}px"></span></span>`
            : `<span class="rv-hand-prob-col is-empty"></span>`;
        const isLowConf = lowHandIdxSet.has(idx);
        return `
          <button type="button" class="st-hand-tile-btn ${isDrawnGap ? 'is-drawn-gap' : ''} ${isBest ? 'is-ai-best' : ''} ${isLowConf ? 'is-photo-low' : ''}" data-st-hand-idx="${idx}" title="${actionMode === 'playthrough' ? `${tileNameKo(tid)} 버리고 다음 순 진행` : `${tileNameKo(tid)} 제거${isLowConf ? ' · 사진 인식 저신뢰' : ''}`}">
            ${barHtml}
            ${renderTileSvg(tid, 'hd')}
            ${isLowConf ? '<i class="mui-low-q" aria-hidden="true">?</i>' : ''}
          </button>
        `;
      })
      .join('');

    const meldsHtml = selfMelds
      .map(
        (m, idx) => `
        <button type="button" class="st-meld-btn" data-st-meld-idx="${idx}" title="클릭하면 이 후로 블럭을 제거해요">
          ${renderMeldBlockHtml(m, state.viewerSeat, 'ml', { revealed: true, isOwner: true })}
        </button>
      `,
      )
      .join('');

    const selfRiverHtml = state.rivers[state.viewerSeat]
      .filter((r) => !r.claimed)
      .slice(-18)
      .map((r) => renderTileSvg(r.tile, 'sm', r.tsumogiri ? 'is-tsumogiri' : ''))
      .join('');

    // 4-row MCR tile palette (만 / 통 / 삭 / 자패)
    const isTableMode = workspace === 'table';
    const isPlaythrough = actionMode === 'playthrough';
    const targetSeat = isTableMode ? editSeatIdx : state.viewerSeat;
    const targetMelds = state.melds[targetSeat] ?? [];
    const targetIsSelf = targetSeat === state.viewerSeat;
    if (isTableMode && !targetIsSelf && addMode === 'hand') {
      addMode = 'river';
    }
    const paletteGroups = [
      { label: '만수', start: 0, end: 8 },
      { label: '통수', start: 9, end: 17 },
      { label: '삭수', start: 18, end: 26 },
      { label: '자패', start: 27, end: 33 },
    ];
    const paletteHtml = paletteGroups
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
            (addMode === 'ankan' &&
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
            <button type="button" class="st-pal-btn ${disabled ? 'is-disabled' : ''}" data-st-pal="${t}" ${disabled ? 'disabled' : ''} title="${tileNameKo(t)} (남은 ${rem}장)">
              ${renderTileSvg(t, 'sm')}
              <span class="st-pal-rem">${rem}</span>
            </button>
          `);
        }
        return `<div class="st-pal-row"><span class="st-pal-lbl">${g.label}</span><div class="st-pal-tiles">${btns.join('')}</div></div>`;
      })
      .join('');

    // Build 입체 나니키루 4-seat live board & seat inspector HTML
    const tableSnap = isTableMode ? buildStudioTableSnapshot(state) : null;
    const appPrefs = isTableMode ? loadTableAppearance() : null;
    const darkTheme = document.documentElement.dataset.theme !== 'light';
    const stageLook =
      isTableMode && appPrefs
        ? computeStageAppearanceStyling(appPrefs, tablePreviewKind === '3d', darkTheme)
        : null;

    const relSeats = [
      { rel: 0, role: '나' },
      { rel: 1, role: '하가' },
      { rel: 2, role: '대면' },
      { rel: 3, role: '상가' },
    ];
    const targetRiverHtml = state.rivers[targetSeat]
      .filter((r) => !r.claimed)
      .map(
        (r, rIdx) => `
          <button type="button" class="st-river-edit-btn" data-st-rm-river="${rIdx}" title="클릭하면 ${tileNameKo(r.tile)} 버림패 제거">
            ${renderTileSvg(r.tile, 'sm', r.tsumogiri ? 'is-tsumogiri' : '')}
          </button>
        `,
      )
      .join('');
    const targetMeldsHtml = targetMelds
      .map(
        (m, idx) => `
        <button type="button" class="st-meld-btn" data-st-target-meld-idx="${idx}" title="클릭하면 이 후로 블럭 제거">
          ${renderMeldBlockHtml(m, targetSeat, 'ml', { revealed: true, isOwner: targetIsSelf })}
        </button>
      `,
      )
      .join('');

    const fullTableSectionHtml =
      isTableMode && tableSnap && stageLook
        ? `
        <div class="st-full-table-wrap">
          <div class="st-ft-board-col">
            <div class="st-ft-board-head">
              <b>실시간 4인 탁자 미리보기</b>
              <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                <div class="mp-seg-group">
                  <button type="button" class="mp-seg-btn ${tablePreviewKind === '2d' ? 'is-active' : ''}" data-st-tview="2d">2D 탁자</button>
                  <button type="button" class="mp-seg-btn ${tablePreviewKind === '3d' ? 'is-active' : ''}" data-st-tview="3d">3D 입체</button>
                </div>
                <button type="button" class="mp-btn mp-btn-sm" id="st-open-fulltable-btn" title="전체 화면 국면 편집기 열기">전체 화면 편집 ↗</button>
                <button type="button" class="mp-btn mp-btn-sm" id="st-rand-table-btn">랜덤 국면</button>
              </div>
            </div>
            <div class="st-ft-stage pr-play-stage ${tablePreviewKind === '3d' ? 'is-3d is-tilt-3d' : 'is-2d'}" id="st-ft-stage" ${stageLook.dataAttrs} style="${stageLook.stageStyle}">
              ${
                tablePreviewKind === '3d'
                  ? `<canvas id="st-3d-canvas" class="mcr-3d-canvas"></canvas>`
                  : renderMcrBoard2DHtml(tableSnap, {
                      showTsumogiri: true,
                      revealAllHands: false,
                      showNicknames: true,
                      outerStyleAttr: stageLook.outerStyleAttr,
                    })
              }
            </div>
          </div>

          <div class="st-ft-seat-col">
            <div class="st-seat-tabs" role="tablist" aria-label="편집할 좌석 선택">
              ${relSeats
                .map(({ rel, role }) => {
                  const abs = (state.viewerSeat + rel) % 4;
                  const active = abs === targetSeat;
                  return `<button type="button" class="st-seat-tab ${active ? 'is-active' : ''}" data-st-edit-seat="${abs}">
                    <b>${role}</b>
                    <span>${WIND_NAMES_KO[abs]}가</span>
                    <small>버림 ${state.rivers[abs].length} · 화${state.flowers[abs].length}</small>
                  </button>`;
                })
                .join('')}
            </div>

            <div class="st-seat-inspector">
              <div class="st-si-row">
                <label class="st-mini-sel">점수
                  <input type="number" id="st-seat-score" step="1" value="${state.scores[targetSeat]}" />
                </label>
                <div class="st-mini-sel">
                  <span>화패</span>
                  <button type="button" class="mp-btn mp-btn-xs" id="st-fl-dec">−</button>
                  <b>${state.flowers[targetSeat].length}</b>
                  <button type="button" class="mp-btn mp-btn-xs" id="st-fl-inc">+</button>
                </div>
                <label class="st-mini-sel">순목
                  <input type="number" id="st-turn-num" min="1" max="30" value="${state.turnNumber}" />
                </label>
                <button type="button" class="mp-btn mp-btn-xs" id="st-clear-seat-river" title="이 좌석 버림패 비우기">버림패 비우기</button>
              </div>

              <div class="st-si-block">
                <div class="st-si-lbl">
                  <span>${WIND_NAMES_KO[targetSeat]}가 버림패 (${state.rivers[targetSeat].length}/24) · 클릭 시 삭제</span>
                  <label class="st-tsumo-chk"><input type="checkbox" id="st-river-tsumo" ${riverTsumogiri ? 'checked' : ''} /><span>쯔모기리</span></label>
                </div>
                <div class="st-si-river-tiles">${targetRiverHtml || '<span class="mp-sub">아래 팔레트에서 「버림패 추가」로 버림패를 놓아 보세요.</span>'}</div>
              </div>

              <div class="st-si-block">
                <div class="st-si-lbl"><span>${WIND_NAMES_KO[targetSeat]}가 후로 (${targetMelds.length}/4) · 클릭 시 삭제</span></div>
                <div class="st-si-melds">${targetMeldsHtml || '<span class="mp-sub">후로 없음 (치 · 퐁 · 암공 추가 가능)</span>'}</div>
              </div>
            </div>
          </div>
        </div>
      `
        : '';

    const totalTableDiscards =
      state.rivers[0].length + state.rivers[1].length + state.rivers[2].length + state.rivers[3].length;
    const totalTableMelds =
      state.melds[0].length + state.melds[1].length + state.melds[2].length + state.melds[3].length;
    const aiContextTag = isTableMode
      ? `4인 국면 컨텍스트 반영 · 버림패 ${totalTableDiscards}장 · 후로 ${totalTableMelds}개`
      : `손패 컨텍스트 반영 · ${WIND_NAMES_KO[state.roundWind]}장 ${WIND_NAMES_KO[state.viewerSeat]}가 · 남은 ${state.wallRemaining}장`;

    const headerHtml = isPage
      ? `
        <div class="st-page-head">
          <div class="st-page-head-copy">
            <span class="st-page-kicker">MCR AI SCENARIO ANALYZER</span>
            <h1>국면 분석</h1>
            <p>손패 또는 4인 탁자 국면을 구성해 다중 딥러닝 AI 분석과 이어치기(What-If)를 진행합니다.</p>
          </div>
          <div class="st-page-head-actions">
            <button type="button" class="mp-btn mp-btn-sm st-photo-cta-btn" id="st-photo-btn" title="오프라인 마작 사진으로 손패·4가 국면 자동 인식">${ICO_CAMERA_SM}<span>사진으로 인식</span></button>
            ${
              neuralModels.length > 0
                ? `<button type="button" class="mp-btn mp-btn-sm mp-btn-primary" id="st-head-eval-all" ${evaluating || !val.ok ? 'disabled' : ''}>전체 AI 분석 (${neuralModels.length})</button>`
                : ''
            }
            <button type="button" class="mp-btn mp-btn-sm st-export-img-btn" id="st-nanikiru-btn" title="현재 국면을 고해상도 이미지(PNG)로 저장·복사">${ICO_EXPORT_IMG}<span>이미지로 저장</span></button>
          </div>
        </div>
      `
      : `
        <div class="mp-modal-head">
          <div>
            <h3>국면 분석 · 손패 편집 · 국면 편집 · 이어치기</h3>
            <p class="mp-sub" style="margin:3px 0 0">손패 또는 4인 탁자 국면을 구성해 다중 딥러닝 AI 분석과 이어치기(What-If)를 진행합니다.</p>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <button type="button" class="mp-btn mp-btn-sm st-photo-cta-btn" id="st-photo-btn" title="오프라인 마작 사진으로 손패·4가 국면 자동 인식">${ICO_CAMERA_SM}<span>사진으로 인식</span></button>
            ${
              neuralModels.length > 0
                ? `<button type="button" class="mp-btn mp-btn-sm mp-btn-primary" id="st-head-eval-all" ${evaluating || !val.ok ? 'disabled' : ''}>전체 AI 분석 (${neuralModels.length})</button>`
                : ''
            }
            <button type="button" class="mp-btn mp-btn-sm st-export-img-btn" id="st-nanikiru-btn" title="현재 국면을 고해상도 이미지(PNG)로 저장·복사">${ICO_EXPORT_IMG}<span>이미지로 저장</span></button>
            <button type="button" class="mp-btn mp-btn-sm" id="st-close-btn">닫기</button>
          </div>
        </div>
      `;

    if (disposed) return;

    // Detach persistent photoRef host before innerHTML refresh so zoom/pan/popup state never resets
    const existingPhotoHost = overlay.querySelector<HTMLElement>('#st-photo-ref-host');
    if (existingPhotoHost) existingPhotoHost.remove();

    overlay.innerHTML = `
      <div class="${isPage ? 'mp-studio-page' : 'mp-modal mp-studio-dialog'} ${isTableMode ? 'is-full-table' : ''} ${photoRef ? 'has-photo-ref' : ''}">
        ${headerHtml}

        ${
          studioNotice
            ? `<div class="mui-studio-notice" id="st-notice-bar">
                <span>${esc(studioNotice)}</span>
                <button type="button" class="mui-notice-close" id="st-notice-close" aria-label="알림 닫기">✕</button>
              </div>`
            : ''
        }

        <div class="st-studio-workspace-row">
          <div id="st-photo-ref-slot"></div>
          <div class="st-studio-main-col">

        <div class="st-top-bar">
          <div class="st-mode-groups">
            <div class="mp-seg-group" role="tablist" aria-label="작업 영역 선택">
              <button type="button" class="mp-seg-btn ${workspace === 'hand' ? 'is-active' : ''}" data-st-ws="hand">손패 편집</button>
              <button type="button" class="mp-seg-btn ${workspace === 'table' ? 'is-active' : ''}" data-st-ws="table">국면 편집</button>
            </div>
            <div class="mp-seg-group" role="tablist" aria-label="동작 모드 선택">
              <button type="button" class="mp-seg-btn ${actionMode === 'edit' ? 'is-active' : ''}" data-st-act="edit">편집</button>
              <button type="button" class="mp-seg-btn ${actionMode === 'playthrough' ? 'is-active' : ''}" data-st-act="playthrough">이어치기 (What-If)</button>
            </div>
          </div>

          <div class="st-ctx-pills">
            <label class="st-mini-sel">장풍
              <select id="st-rwind">
                ${[0, 1, 2, 3].map((w) => `<option value="${w}" ${w === state.roundWind ? 'selected' : ''}>${WIND_NAMES_KO[w]}장</option>`).join('')}
              </select>
            </label>
            <label class="st-mini-sel">자풍
              <select id="st-swind">
                ${[0, 1, 2, 3].map((w) => `<option value="${w}" ${w === state.viewerSeat ? 'selected' : ''}>${WIND_NAMES_KO[w]}가</option>`).join('')}
              </select>
            </label>
            <label class="st-mini-sel">남은 패
              <input type="number" id="st-wall-rem" min="0" max="92" value="${state.wallRemaining}" />
            </label>
            <button type="button" class="mp-btn mp-btn-sm" id="st-random-btn">${isTableMode ? '랜덤 국면' : '랜덤 14장'}</button>
            <button type="button" class="mp-btn mp-btn-sm" id="st-reset-btn">초기 복원</button>
          </div>
        </div>

        ${fullTableSectionHtml}

        <div class="st-hand-stage">
          <div class="st-hand-meta">
            <span><b>${WIND_CHARS[state.roundWind]}${state.roundNumber}국 ${state.turnNumber}순</b> · 자풍 ${WIND_NAMES_KO[state.viewerSeat]}가 · 내 손패 <b>${state.hand.length}/${expected14}장</b></span>
            <span class="mp-sub">${
              isPlaythrough
                ? isTableMode
                  ? '손패를 클릭하면 타패 후 4인 탁자 버림패가 함께 진행되며 다음 패를 쯔모합니다.'
                  : '손패를 클릭하면 타패하고 다음 순을 이어서 칩니다.'
                : '손패를 클릭하면 제거되고, 아래 패 팔레트에서 클릭해 추가할 수 있어요.'
            }</span>
          </div>

          <div class="st-hand-wrap">
            <div class="st-hand-strip">${handHtml || '<span class="mp-sub">아래 팔레트에서 패를 눌러 손패를 채워 주세요.</span>'}</div>
            ${meldsHtml ? `<div class="st-melds-strip">${meldsHtml}</div>` : ''}
          </div>

          ${
            !isTableMode && selfRiverHtml
              ? `<div class="st-river-strip"><span class="st-river-lbl">내 버림패</span><div class="st-river-tiles">${selfRiverHtml}</div></div>`
              : ''
          }
        </div>

        ${
          !isPlaythrough
            ? `
          <div class="st-palette-card">
            <div class="st-pal-head">
              <div class="mp-seg-group">
                ${
                  !isTableMode || targetIsSelf
                    ? `<button type="button" class="mp-seg-btn ${addMode === 'hand' ? 'is-active' : ''}" data-st-add="hand">내 손패 추가</button>`
                    : ''
                }
                ${
                  isTableMode
                    ? `<button type="button" class="mp-seg-btn ${addMode === 'river' ? 'is-active' : ''}" data-st-add="river">${WIND_NAMES_KO[targetSeat]}가 버림패 추가</button>`
                    : ''
                }
                <button type="button" class="mp-seg-btn ${addMode === 'chi' ? 'is-active' : ''}" data-st-add="chi">${isTableMode ? `${WIND_NAMES_KO[targetSeat]} ` : ''}치 (3연속)</button>
                <button type="button" class="mp-seg-btn ${addMode === 'pon' ? 'is-active' : ''}" data-st-add="pon">${isTableMode ? `${WIND_NAMES_KO[targetSeat]} ` : ''}퐁 (3장)</button>
                <button type="button" class="mp-seg-btn ${addMode === 'ankan' ? 'is-active' : ''}" data-st-add="ankan">${isTableMode ? `${WIND_NAMES_KO[targetSeat]} ` : ''}암공 (4장)</button>
              </div>
              <div style="display:flex;gap:6px">
                <button type="button" class="mp-btn mp-btn-sm" id="st-sort-btn">정렬</button>
                <button type="button" class="mp-btn mp-btn-sm" id="st-clear-btn">손패 비우기</button>
              </div>
            </div>
            <div class="st-pal-grid">${paletteHtml}</div>
          </div>
        `
            : `
          <div class="st-playthrough-bar">
            <button type="button" class="mp-btn mp-btn-sm" id="st-undo-btn" ${undoStack.length === 0 ? 'disabled' : ''}>◀ 한 수 되돌리기 (${undoStack.length})</button>
            <span class="mp-sub">${
              isTableMode
                ? '입체 이어치기: 자가 타패 시 하가·대면·상가의 버림패와 남은 패가 함께 진행되며, 언제든 「편집」으로 전환해 4좌석을 직접 수정할 수 있습니다.'
                : '평면 이어치기: 타패 시 남은 미공개 패산에서 무작위로 다음 패를 쯔모해 What-If 시뮬레이션을 이어갑니다.'
            }</span>
          </div>
        `
        }

        ${renderMcrValidationBarHtml(val, valBarExpanded, 'st')}

        <div class="st-ai-card" id="st-ai-card">
          <div class="st-ai-head">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <b>딥러닝 AI 국면 분석 · 모델별 비교</b>
              <span class="st-meta-pill">${esc(aiContextTag)}</span>
            </div>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
              ${
                neuralModels.length > 0
                  ? `
                <select id="st-model-sel" class="mp-select rv-sel">
                  ${neuralModels.map((m) => `<option value="${esc(m.id)}" ${m.id === activeModelId ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}
                </select>
                <button type="button" class="mp-btn mp-btn-sm" id="st-eval-one" ${evaluating || !val.ok ? 'disabled' : ''}>선택 모델 분석</button>
                <button type="button" class="mp-btn mp-btn-sm mp-btn-primary" id="st-eval-all" ${evaluating || !val.ok ? 'disabled' : ''}>설치된 모든 AI 비교 (${neuralModels.length})</button>
              `
                  : `<span class="mp-sub">모델 보관함에서 딥러닝 AI 모델을 먼저 다운로드해 주세요.</span>`
              }
            </div>
          </div>
          <div class="rv-prog-txt" id="st-eval-status">${esc(evalStatus)}</div>
          ${renderCompareSection()}
        </div>

        ${renderAssistSection(usedCounts)}
          </div>
        </div>
      </div>
    `;

    // Re-attach or mount persistent Photo Reference Viewer host
    const photoSlot = overlay.querySelector<HTMLElement>('#st-photo-ref-slot');
    if (photoSlot) {
      if (photoRef) {
        const hostEl = existingPhotoHost ?? document.createElement('div');
        hostEl.id = 'st-photo-ref-host';
        photoSlot.replaceWith(hostEl);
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
        photoSlot.remove();
      }
    }

    // Mount live 2D / 3D tabletop renderer in 입체 나니키루 mode
    disposePreviewRenderers();
    if (isTableMode && tableSnap) {
      if (tablePreviewKind === '3d') {
        const cv = overlay.querySelector<HTMLCanvasElement>('#st-3d-canvas');
        if (cv) {
          renderer3d = new McrTable3DRenderer(cv);
          const activeImg = appPrefs ? getActiveCustomMatItem(appPrefs) : null;
          if (appPrefs) {
            renderer3d.setThemes(
              appPrefs.matTheme,
              appPrefs.backTheme,
              activeImg ? '' : appPrefs.customMatColor,
              appPrefs.customBackColor,
              activeImg?.dataUrl || '',
              appPrefs.customSurroundColor,
              activeImg?.avgColor || '',
              darkTheme,
            );
          }
          renderer3d.render(tableSnap);
          ro3d = new ResizeObserver(() => renderer3d?.render(tableSnap));
          ro3d.observe(cv);
        }
      } else {
        const stageEl = overlay.querySelector<HTMLElement>('#st-ft-stage');
        if (stageEl) {
          cleanup2dScaler = attachBoard2DScaler(stageEl);
        }
      }
    }

    // Dedicated full-screen 입체 나니키루 editor window (paipu-review /editor style!)
    overlay.querySelector('#st-open-fulltable-btn')?.addEventListener('click', () => {
      const curSeed = cloneStudioState(state);
      const curPhoto = photoRef;
      disposePreviewRenderers();
      if (isPage) {
        openFullTableEditorModal({
          aiProvider: options.aiProvider,
          seed: curSeed,
          initialPhotoRef: curPhoto,
          onSwitchToFlat: (editedSeed, updatedPhoto) => {
            if (disposed) return;
            state = cloneStudioState({ ...editedSeed, roundEvents: editedSeed.roundEvents ?? [] });
            if (updatedPhoto !== undefined) {
              photoRefHandle?.destroy();
              photoRefHandle = null;
              photoRef = updatedPhoto;
            }
            invalidateEval();
            render();
          },
          onClose: () => {
            if (!disposed) render();
          },
        });
      } else {
        overlay.remove();
        openFullTableEditorModal({
          aiProvider: options.aiProvider,
          seed: curSeed,
          initialPhotoRef: curPhoto,
          onSwitchToFlat: (editedSeed) => {
            openScenarioStudioModal({
              aiProvider: options.aiProvider,
              seed: editedSeed,
              onClose: options.onClose,
            });
          },
          onClose: options.onClose,
        });
      }
    });

    // Photo import & notice bar & real-time validation bar events
    overlay.querySelector('#st-photo-btn')?.addEventListener('click', () => openPhotoImport());
    overlay.querySelector('#st-notice-close')?.addEventListener('click', () => {
      studioNotice = '';
      render();
    });
    bindMcrValidationBarEvents(overlay, 'st', {
      onToggleExpand: () => {
        valBarExpanded = !valBarExpanded;
        render();
      },
      onAutoFix: () => {
        const res = autoFixMcrScenario(state);
        if (res.changed) {
          invalidateEval();
          studioNotice = `자동 보정 완료: ${res.summary.slice(0, 3).join(', ') || '국면 정합성 정리'}`;
          render();
        }
      },
      onFocusIssue: (zone: McrValidationFocusZone, seat: number | undefined) => {
        actionMode = 'edit';
        if (zone === 'river') {
          workspace = 'table';
          editSeatIdx = seat ?? state.viewerSeat;
          addMode = 'river';
        } else if (zone === 'meld') {
          if (seat !== undefined && seat !== state.viewerSeat) workspace = 'table';
          editSeatIdx = seat ?? state.viewerSeat;
          addMode = 'pon';
        } else if (zone === 'flower') {
          workspace = 'table';
          editSeatIdx = seat ?? state.viewerSeat;
        } else if (zone === 'hand') {
          editSeatIdx = state.viewerSeat;
          addMode = 'hand';
        }
        render();
      },
    });

    // Bind events
    overlay.querySelector('#st-close-btn')?.addEventListener('click', close);
    overlay.querySelectorAll<HTMLButtonElement>('[data-st-ws]').forEach((b) => {
      b.addEventListener('click', () => {
        const nextWs = b.dataset.stWs as 'hand' | 'table';
        workspace = nextWs;
        if (workspace === 'table') {
          editSeatIdx = state.viewerSeat;
          if (addMode === 'hand') addMode = 'river';
        } else if (addMode === 'river') {
          addMode = 'hand';
        }
        render();
      });
    });
    overlay.querySelectorAll<HTMLButtonElement>('[data-st-act]').forEach((b) => {
      b.addEventListener('click', () => {
        actionMode = b.dataset.stAct === 'playthrough' ? 'playthrough' : 'edit';
        render();
      });
    });
    overlay.querySelectorAll<HTMLButtonElement>('[data-st-tview]').forEach((b) => {
      b.addEventListener('click', () => {
        tablePreviewKind = b.dataset.stTview === '3d' ? '3d' : '2d';
        render();
      });
    });
    overlay.querySelectorAll<HTMLButtonElement>('[data-st-edit-seat]').forEach((b) => {
      b.addEventListener('click', () => {
        const s = Number(b.dataset.stEditSeat);
        if (!Number.isNaN(s)) {
          editSeatIdx = s;
          if (editSeatIdx !== state.viewerSeat && addMode === 'hand') addMode = 'river';
          render();
        }
      });
    });
    overlay.querySelector<HTMLInputElement>('#st-seat-score')?.addEventListener('change', (e) => {
      state.scores[targetSeat] = Number((e.target as HTMLInputElement).value) || 0;
      render();
    });
    overlay.querySelector('#st-fl-dec')?.addEventListener('click', () => {
      if (state.flowers[targetSeat].length > 0) {
        state.flowers[targetSeat].pop();
        invalidateEval();
        render();
      }
    });
    overlay.querySelector('#st-fl-inc')?.addEventListener('click', () => {
      if (state.flowers[targetSeat].length < 8) {
        const usedFl = new Set(state.flowers.flat());
        let nextFl = TileId.F0;
        for (let i = 0; i < 8; i++) {
          if (!usedFl.has(TileId.F0 + i)) {
            nextFl = TileId.F0 + i;
            break;
          }
        }
        state.flowers[targetSeat].push(nextFl);
        invalidateEval();
        render();
      }
    });
    overlay.querySelector<HTMLInputElement>('#st-turn-num')?.addEventListener('change', (e) => {
      state.turnNumber = Math.max(1, Math.min(30, Number((e.target as HTMLInputElement).value) || 1));
      render();
    });
    overlay.querySelector('#st-clear-seat-river')?.addEventListener('click', () => {
      state.rivers[targetSeat] = [];
      invalidateEval();
      render();
    });
    overlay.querySelector<HTMLInputElement>('#st-river-tsumo')?.addEventListener('change', (e) => {
      riverTsumogiri = (e.target as HTMLInputElement).checked;
    });
    overlay.querySelectorAll<HTMLButtonElement>('[data-st-rm-river]').forEach((b) => {
      b.addEventListener('click', () => {
        const idx = Number(b.dataset.stRmRiver);
        if (!Number.isNaN(idx)) {
          state.rivers[targetSeat].splice(idx, 1);
          invalidateEval();
          render();
        }
      });
    });
    overlay.querySelectorAll<HTMLButtonElement>('[data-st-target-meld-idx]').forEach((b) => {
      b.addEventListener('click', () => {
        const idx = Number(b.dataset.stTargetMeldIdx);
        if (!Number.isNaN(idx)) {
          state.melds[targetSeat].splice(idx, 1);
          invalidateEval();
          render();
        }
      });
    });
    overlay.querySelector('#st-rand-table-btn')?.addEventListener('click', () => {
      undoStack = [];
      const fresh = createRandomFullTableSeed(state.roundWind, state.viewerSeat);
      state = cloneStudioState({ ...fresh, roundEvents: [] });
      editSeatIdx = state.viewerSeat;
      invalidateEval();
      render();
    });
    overlay.querySelectorAll<HTMLButtonElement>('[data-st-add]').forEach((b) => {
      b.addEventListener('click', () => {
        addMode = b.dataset.stAdd as 'hand' | 'river' | 'chi' | 'pon' | 'ankan';
        render();
      });
    });
    overlay.querySelector<HTMLSelectElement>('#st-rwind')?.addEventListener('change', (e) => {
      state.roundWind = Number((e.target as HTMLSelectElement).value);
      invalidateEval();
      render();
    });
    overlay.querySelector<HTMLSelectElement>('#st-swind')?.addEventListener('change', (e) => {
      const nextSeat = Number((e.target as HTMLSelectElement).value);
      const prevSeat = state.viewerSeat;
      if (nextSeat !== prevSeat) {
        // Carry edited hand/melds to the chosen seat wind for smooth analysis
        const tmpMelds = state.melds[prevSeat];
        state.melds[prevSeat] = state.melds[nextSeat];
        state.melds[nextSeat] = tmpMelds;
        state.viewerSeat = nextSeat;
      }
      invalidateEval();
      render();
    });
    overlay.querySelector<HTMLInputElement>('#st-wall-rem')?.addEventListener('change', (e) => {
      state.wallRemaining = Math.max(0, Math.min(92, Number((e.target as HTMLInputElement).value) || 0));
      invalidateEval();
      render();
    });
    overlay.querySelector('#st-random-btn')?.addEventListener('click', () => {
      undoStack = [];
      const fresh =
        workspace === 'table'
          ? createRandomFullTableSeed(state.roundWind, state.viewerSeat)
          : createBlankStudioSeed();
      fresh.roundWind = state.roundWind;
      fresh.viewerSeat = state.viewerSeat;
      state = cloneStudioState({ ...fresh, roundEvents: [] });
      editSeatIdx = state.viewerSeat;
      invalidateEval();
      render();
    });
    overlay.querySelector('#st-reset-btn')?.addEventListener('click', () => {
      undoStack = [];
      state = cloneStudioState(initialSeed);
      invalidateEval();
      render();
    });
    overlay.querySelector('#st-sort-btn')?.addEventListener('click', () => {
      state.hand = sortTileIds(state.hand);
      state.drawnTile = state.hand[state.hand.length - 1] ?? null;
      render();
    });
    overlay.querySelector('#st-clear-btn')?.addEventListener('click', () => {
      state.hand = [];
      state.melds[state.viewerSeat] = [];
      state.drawnTile = null;
      invalidateEval();
      render();
    });
    overlay.querySelector('#st-undo-btn')?.addEventListener('click', () => {
      const prev = undoStack.pop();
      if (prev) {
        state = prev;
        invalidateEval();
        render();
      }
    });

    // Hand tile click: remove in edit mode, discard+draw in playthrough mode
    overlay.querySelectorAll<HTMLButtonElement>('[data-st-hand-idx]').forEach((b) => {
      b.addEventListener('click', () => {
        const idx = Number(b.dataset.stHandIdx);
        if (Number.isNaN(idx)) return;
        if (actionMode === 'playthrough') {
          handlePlaythroughDiscard(idx);
        } else {
          state.hand.splice(idx, 1);
          state.drawnTile = state.hand[state.hand.length - 1] ?? null;
          invalidateEval();
          render();
        }
      });
    });

    // Meld click: remove meld
    overlay.querySelectorAll<HTMLButtonElement>('[data-st-meld-idx]').forEach((b) => {
      b.addEventListener('click', () => {
        const idx = Number(b.dataset.stMeldIdx);
        if (!Number.isNaN(idx)) {
          state.melds[state.viewerSeat].splice(idx, 1);
          invalidateEval();
          render();
        }
      });
    });

    // Palette tile click: add tile to hand / seat river / seat meld
    overlay.querySelectorAll<HTMLButtonElement>('[data-st-pal]').forEach((b) => {
      b.addEventListener('click', () => {
        const t = Number(b.dataset.stPal);
        if (Number.isNaN(t)) return;
        const fromSeat = (targetSeat + 3) % 4;
        if (addMode === 'hand') {
          state.hand.push(t);
          state.hand = sortTileIds(state.hand);
          state.drawnTile = state.hand[state.hand.length - 1] ?? null;
        } else if (addMode === 'river') {
          state.rivers[targetSeat].push({ tile: t, tsumogiri: riverTsumogiri });
        } else if (addMode === 'chi') {
          state.melds[targetSeat].push({
            type: 'chi',
            tiles: [t, t + 1, t + 2],
            firstTile: t,
            calledTile: t,
            fromSeat,
          });
        } else if (addMode === 'pon') {
          state.melds[targetSeat].push({
            type: 'pon',
            tiles: [t, t, t],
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
        invalidateEval();
        render();
      });
    });

    // AI evaluation controls
    overlay.querySelector('#st-head-eval-all')?.addEventListener('click', () => {
      overlay.querySelector('#st-ai-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      void runEvaluation(true);
    });
    overlay.querySelector<HTMLSelectElement>('#st-model-sel')?.addEventListener('change', (e) => {
      activeModelId = (e.target as HTMLSelectElement).value;
      render();
    });
    overlay.querySelector('#st-eval-one')?.addEventListener('click', () => {
      void runEvaluation(false);
    });
    overlay.querySelector('#st-eval-all')?.addEventListener('click', () => {
      void runEvaluation(true);
    });
    overlay.querySelectorAll<HTMLElement>('[data-st-pick-model]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = el.dataset.stPickModel;
        if (id) {
          activeModelId = id;
          render();
        }
      });
    });

    // Nanikiru PNG export
    overlay.querySelector('#st-nanikiru-btn')?.addEventListener('click', () => {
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
      const defaultLayout: McrNanikiruLayout =
        workspace === 'table' ? (tablePreviewKind === '3d' ? 'table3d' : 'table2d') : 'flat';
      openMcrNanikiruModal(snapForImg, undefined, defaultLayout);
    });
  };

  if (!isPage) {
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close();
    });
    document.body.appendChild(overlay);
  }
  render();

  void listInstalledNeuralModels().then((list) => {
    if (disposed) return;
    neuralModels = list;
    activeModelId = list[0]?.id ?? '';
    render();
  });

  return {
    dispose: close,
  };
}

export function mountScenarioStudioPage(
  container: HTMLElement,
  options: {
    aiProvider: McrAiDecisionProvider;
    seed?: ScenarioStudioSeed;
  },
): ScenarioStudioMountHandle {
  return mountScenarioStudioInternal({
    aiProvider: options.aiProvider,
    seed: options.seed,
    container,
  });
}

export function openScenarioStudioModal(options: {
  aiProvider: McrAiDecisionProvider;
  seed?: ScenarioStudioSeed;
  onClose?: () => void;
}): void {
  mountScenarioStudioInternal(options);
}

export function getModelAccentColor(modelId: string): string {
  return MCR_MODEL_MAP.get(modelId)?.accentColor ?? '#60a5fa';
}
