/**
 * Dedicated Full-Viewport 4-Seat 입체 나니키루 Scenario Editor (`fullTableEditorModal.ts`),
 * inspired directly by paipu-review's `/editor` (`scenarioEditorView.ts`).
 *
 * Layout:
 *  - Full-viewport 100vw × 100dvh studio workspace (separate window from 평면 나니키루)
 *  - Slim top editor toolbar: `← 평면으로` · Round/Seat/Turn/Wall · `2D/3D` · `랜덤 입체` · `입체 PNG` · `✕`
 *  - Left column (~62%): Full-size live 2D/3D 4-seat tabletop + Viewer hand with AI probability bars
 *  - Right docked inspector (~38%): 3 tabs (`배치 · 팔레트` / `국면 · 점수 · 화패` / `AI 분석 · 어시스트`)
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
} from './scenarioStudioModal.ts';

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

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

function cloneState(s: ScenarioStudioSeed): EditorState {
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
    roundEvents: st.roundEvents,
  };
}

export function openFullTableEditorModal(options: {
  aiProvider: McrAiDecisionProvider;
  seed?: ScenarioStudioSeed;
  onSwitchToFlat?: (currentSeed: ScenarioStudioSeed) => void;
  onClose?: () => void;
}): void {
  document.getElementById('mp-fulltable-editor')?.remove();

  const initialSeed = options.seed ?? createRandomFullTableSeed(0, 0);
  let state: EditorState = cloneState(initialSeed);
  let dockTab: 'place' | 'round' | 'ai' = 'place';
  let editSeatIdx: number = state.viewerSeat;
  let addMode: 'hand' | 'river' | 'chi' | 'pon' | 'ankan' = 'river';
  let riverTsumogiri = false;
  let viewKind: '2d' | '3d' = '2d';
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
  root.setAttribute('aria-label', '입체 나니키루 국면 제작기');

  const close = () => {
    window.removeEventListener('keydown', onKey);
    disposeRenderers();
    root.remove();
    options.onClose?.();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };
  window.addEventListener('keydown', onKey);

  const invalidateEval = () => {
    evalResults = [];
    evalStatus = '';
  };

  const runEval = async (allModels: boolean) => {
    if (evaluating) return;
    const expected14 = 14 - state.melds[state.viewerSeat].length * 3;
    if (state.hand.length !== expected14) {
      evalStatus = `타패 분석을 위해 내 손패를 ${expected14}장으로 맞춰 주세요 (현재 ${state.hand.length}장).`;
      dockTab = 'ai';
      render();
      return;
    }
    const targets = allModels
      ? neuralModels
      : neuralModels.filter((m) => m.id === activeModelId).slice(0, 1);
    if (targets.length === 0) {
      evalStatus = '설치된 딥러닝 AI 모델이 없어요. 모델 보관함에서 먼저 받아 주세요.';
      dockTab = 'ai';
      render();
      return;
    }
    evaluating = true;
    evalResults = [];
    dockTab = 'ai';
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
                <button type="button" class="mp-btn mp-btn-sm" id="fte-eval-one" ${evaluating ? 'disabled' : ''}>단일 분석</button>
                <button type="button" class="mp-btn mp-btn-sm mp-btn-primary" id="fte-eval-all" ${evaluating ? 'disabled' : ''}>전체 비교 (${neuralModels.length})</button>
              `
                  : `<span class="mp-sub">설치된 딥러닝 AI가 없어요.</span>`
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

  const render = () => {
    const usedCounts = computeUsedCounts(state);
    const selfMelds = state.melds[state.viewerSeat];
    const expected14 = 14 - selfMelds.length * 3;
    const isFull14 = state.hand.length === expected14;
    const targetSeat = editSeatIdx;
    const targetIsSelf = targetSeat === state.viewerSeat;
    const targetMelds = state.melds[targetSeat];
    if (!targetIsSelf && addMode === 'hand') addMode = 'river';

    const tableSnap = buildTableSnapshot(state);
    const prefs = loadTableAppearance();
    const darkTheme = document.documentElement.dataset.theme !== 'light';
    const stageLook = computeStageAppearanceStyling(prefs, viewKind === '3d', darkTheme);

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

    const handHtml = state.hand
      .map((tid, idx) => {
        const isGap = isFull14 && idx === state.hand.length - 1;
        const prob = tileProbMap.get(tid) ?? 0;
        const isBest = bestTile !== undefined && tid === bestTile;
        const barH = prob >= 0.01 ? Math.max(4, Math.round(prob * 40)) : 0;
        const barHtml =
          activeEval && prob >= 0.01
            ? `<span class="rv-hand-prob-col ${isBest ? 'is-best' : ''}"><span class="rv-hp-pct">${Math.round(prob * 100)}%</span><span class="rv-hp-bar" style="height:${barH}px"></span></span>`
            : activeEval
              ? `<span class="rv-hand-prob-col is-empty"></span>`
              : '';
        return `
          <button type="button" class="st-hand-tile-btn ${isGap ? 'is-drawn-gap' : ''} ${isBest ? 'is-ai-best' : ''}" data-fte-rm-hand="${idx}" title="클릭하면 ${tileNameKo(tid)} 제거">
            ${barHtml}
            ${renderTileSvg(tid, 'hd')}
          </button>
        `;
      })
      .join('');

    const selfMeldsHtml = selfMelds
      .map(
        (m, idx) => `
        <button type="button" class="st-meld-btn" data-fte-rm-self-meld="${idx}" title="클릭하면 후로 블럭 제거">
          ${renderMeldBlockHtml(m, state.viewerSeat, 'ml', { revealed: true, isOwner: true })}
        </button>
      `,
      )
      .join('');

    const relSeats = [
      { rel: 0, role: '나' },
      { rel: 1, role: '하가' },
      { rel: 2, role: '대면' },
      { rel: 3, role: '상가' },
    ];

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
            <button type="button" class="st-pal-btn ${disabled ? 'is-disabled' : ''}" data-fte-pal="${t}" ${disabled ? 'disabled' : ''} title="${tileNameKo(t)} (남은 ${rem}장)">
              ${renderTileSvg(t, 'sm')}
              <span class="st-pal-rem">${rem}</span>
            </button>
          `);
        }
        return `<div class="st-pal-row"><span class="st-pal-lbl">${g.label}</span><div class="st-pal-tiles">${btns.join('')}</div></div>`;
      })
      .join('');

    const targetRiverHtml = state.rivers[targetSeat]
      .filter((r) => !r.claimed)
      .map(
        (r, i) => `
          <button type="button" class="st-river-edit-btn" data-fte-rm-river="${i}" title="클릭하면 ${tileNameKo(r.tile)} 제거">
            ${renderTileSvg(r.tile, 'sm', r.tsumogiri ? 'is-tsumogiri' : '')}
          </button>
        `,
      )
      .join('');

    const targetMeldsHtml = targetMelds
      .map(
        (m, i) => `
          <button type="button" class="st-meld-btn" data-fte-rm-meld="${i}" title="클릭하면 후로 제거">
            ${renderMeldBlockHtml(m, targetSeat, 'ml', { revealed: true, isOwner: targetIsSelf })}
          </button>
        `,
      )
      .join('');

    const placeTabHtml = `
      <div class="fte-dock-stack">
        <div class="st-seat-tabs" role="tablist" aria-label="편집 좌석 선택">
          ${relSeats
            .map(({ rel, role }) => {
              const abs = (state.viewerSeat + rel) % 4;
              return `<button type="button" class="st-seat-tab ${abs === targetSeat ? 'is-active' : ''}" data-fte-seat="${abs}">
                <b>${role}</b>
                <span>${WIND_NAMES_KO[abs]}가</span>
                <small>버림 ${state.rivers[abs].length} · 후로 ${state.melds[abs].length}</small>
              </button>`;
            })
            .join('')}
        </div>

        <div class="st-palette-card">
          <div class="st-pal-head">
            <div class="mp-seg-group">
              ${targetIsSelf ? `<button type="button" class="mp-seg-btn ${addMode === 'hand' ? 'is-active' : ''}" data-fte-add="hand">내 손패</button>` : ''}
              <button type="button" class="mp-seg-btn ${addMode === 'river' ? 'is-active' : ''}" data-fte-add="river">${WIND_NAMES_KO[targetSeat]} 버림패</button>
              <button type="button" class="mp-seg-btn ${addMode === 'chi' ? 'is-active' : ''}" data-fte-add="chi">치</button>
              <button type="button" class="mp-seg-btn ${addMode === 'pon' ? 'is-active' : ''}" data-fte-add="pon">퐁</button>
              <button type="button" class="mp-seg-btn ${addMode === 'ankan' ? 'is-active' : ''}" data-fte-add="ankan">암공</button>
            </div>
            ${
              addMode === 'river'
                ? `<label class="st-tsumo-chk"><input type="checkbox" id="fte-tsumo" ${riverTsumogiri ? 'checked' : ''} /><span>쯔모기리</span></label>`
                : ''
            }
          </div>
          <div class="st-pal-grid">${paletteHtml}</div>
          <div style="display:flex;gap:6px;justify-content:flex-end">
            <button type="button" class="mp-btn mp-btn-xs" id="fte-sort-hand">손패 정렬</button>
            <button type="button" class="mp-btn mp-btn-xs" id="fte-clear-river">${WIND_NAMES_KO[targetSeat]} 버림패 비우기</button>
            ${targetIsSelf ? `<button type="button" class="mp-btn mp-btn-xs" id="fte-clear-hand">손패 비우기</button>` : ''}
          </div>
        </div>

        <div class="st-si-block">
          <div class="st-si-lbl"><span>${WIND_NAMES_KO[targetSeat]}가 버림패 (${state.rivers[targetSeat].length}/24) · 클릭 시 삭제</span></div>
          <div class="st-si-river-tiles">${targetRiverHtml || '<span class="mp-sub">버림패 없음</span>'}</div>
        </div>

        <div class="st-si-block">
          <div class="st-si-lbl"><span>${WIND_NAMES_KO[targetSeat]}가 후로 (${targetMelds.length}/4) · 클릭 시 삭제</span></div>
          <div class="st-si-melds">${targetMeldsHtml || '<span class="mp-sub">후로 없음</span>'}</div>
        </div>
      </div>
    `;

    const roundTabHtml = `
      <div class="fte-dock-stack">
        <div class="st-si-block">
          <div class="st-si-lbl"><span>국면 기본 정보</span></div>
          <div class="st-si-row">
            <label class="st-mini-sel">장풍
              <select id="fte-rwind">
                ${[0, 1, 2, 3].map((w) => `<option value="${w}" ${w === state.roundWind ? 'selected' : ''}>${WIND_NAMES_KO[w]}장</option>`).join('')}
              </select>
            </label>
            <label class="st-mini-sel">국 번호
              <input type="number" id="fte-rnum" min="1" max="4" value="${state.roundNumber}" />
            </label>
            <label class="st-mini-sel">자풍
              <select id="fte-swind">
                ${[0, 1, 2, 3].map((w) => `<option value="${w}" ${w === state.viewerSeat ? 'selected' : ''}>${WIND_NAMES_KO[w]}가</option>`).join('')}
              </select>
            </label>
            <label class="st-mini-sel">순목
              <input type="number" id="fte-turn" min="1" max="30" value="${state.turnNumber}" />
            </label>
            <label class="st-mini-sel">남은 패
              <input type="number" id="fte-wall" min="0" max="92" value="${state.wallRemaining}" />
            </label>
          </div>
        </div>

        <div class="st-si-block">
          <div class="st-si-lbl"><span>4좌석 점수 · 화패 · 닉네임</span></div>
          <div class="fte-seats-form">
            ${relSeats
              .map(({ rel, role }) => {
                const abs = (state.viewerSeat + rel) % 4;
                return `
                  <div class="fte-seat-form-row">
                    <span class="fte-sf-tag">${role} · ${WIND_NAMES_KO[abs]}가</span>
                    <input type="text" class="mp-input fte-sf-name" data-fte-name="${abs}" value="${esc(state.seatNames[abs])}" />
                    <input type="number" class="mp-input fte-sf-score" data-fte-score="${abs}" value="${state.scores[abs]}" title="점수" />
                    <div class="fte-sf-fl">
                      <button type="button" class="mp-btn mp-btn-xs" data-fte-fl-dec="${abs}">−</button>
                      <span>화${state.flowers[abs].length}</span>
                      <button type="button" class="mp-btn mp-btn-xs" data-fte-fl-inc="${abs}">+</button>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>

        <div class="st-si-row">
          <button type="button" class="mp-btn mp-btn-sm mp-btn-primary" id="fte-rand-full-2">랜덤 입체 국면 생성</button>
          <button type="button" class="mp-btn mp-btn-sm" id="fte-reset-all">초기 국면 복원</button>
        </div>
      </div>
    `;

    root.innerHTML = `
      <header class="fte-topbar">
        <div class="fte-tb-left">
          ${options.onSwitchToFlat ? `<button type="button" class="mp-btn mp-btn-sm" id="fte-to-flat">← 평면 나니키루</button>` : ''}
          <strong class="fte-title">입체 나니키루 국면 제작기</strong>
          <span class="fte-pill">${WIND_CHARS[state.roundWind]}${state.roundNumber}국 · ${state.turnNumber}순 · 남은 ${state.wallRemaining}장</span>
        </div>
        <div class="fte-tb-right">
          <div class="mp-seg-group">
            <button type="button" class="mp-seg-btn ${viewKind === '2d' ? 'is-active' : ''}" data-fte-view="2d">2D 탁자</button>
            <button type="button" class="mp-seg-btn ${viewKind === '3d' ? 'is-active' : ''}" data-fte-view="3d">3D 입체</button>
          </div>
          <button type="button" class="mp-btn mp-btn-sm" id="fte-rand-full">랜덤 입체</button>
          <button type="button" class="mp-btn mp-btn-sm mp-btn-primary" id="fte-png-btn">입체 나니키루 PNG</button>
          <button type="button" class="mp-btn mp-btn-sm" id="fte-close">닫기</button>
        </div>
      </header>

      <div class="fte-body">
        <div class="fte-board-col">
          <div class="fte-stage pr-play-stage ${viewKind === '3d' ? 'is-3d is-tilt-3d' : 'is-2d'}" id="fte-stage" ${stageLook.dataAttrs} style="${stageLook.stageStyle}">
            ${
              viewKind === '3d'
                ? `<canvas id="fte-3d-canvas" class="mcr-3d-canvas"></canvas>`
                : renderMcrBoard2DHtml(tableSnap, {
                    showTsumogiri: true,
                    revealAllHands: false,
                    showNicknames: true,
                    clickableSeatPlates: true,
                    outerStyleAttr: stageLook.outerStyleAttr,
                  })
            }
          </div>

          <div class="fte-hand-dock">
            <div class="fte-hand-meta">
              <span><b>내 손패</b> (${state.hand.length}/${expected14}장) · 자풍 ${WIND_NAMES_KO[state.viewerSeat]}가</span>
              <span class="mp-sub">손패 클릭 시 제거 · 우측 팔레트에서 추가</span>
            </div>
            <div class="st-hand-wrap">
              <div class="st-hand-strip">${handHtml || '<span class="mp-sub">손패가 비어 있어요.</span>'}</div>
              ${selfMeldsHtml ? `<div class="st-melds-strip">${selfMeldsHtml}</div>` : ''}
            </div>
          </div>
        </div>

        <aside class="fte-side-col" aria-label="입체 나니키루 편집 패널">
          <div class="fte-dock-tabs" role="tablist">
            <button type="button" class="fte-dock-tab ${dockTab === 'place' ? 'is-active' : ''}" data-fte-tab="place">배치 · 팔레트</button>
            <button type="button" class="fte-dock-tab ${dockTab === 'round' ? 'is-active' : ''}" data-fte-tab="round">국면 · 점수 · 화패</button>
            <button type="button" class="fte-dock-tab ${dockTab === 'ai' ? 'is-active' : ''}" data-fte-tab="ai">AI 분석 · 어시스트</button>
          </div>
          <div class="fte-dock-body">
            ${dockTab === 'place' ? placeTabHtml : dockTab === 'round' ? roundTabHtml : renderAssistAndAiHtml(usedCounts)}
          </div>
        </aside>
      </div>
    `;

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

    // Bind events
    root.querySelector('#fte-close')?.addEventListener('click', close);
    root.querySelector('#fte-to-flat')?.addEventListener('click', () => {
      const cur = cloneState(state);
      close();
      options.onSwitchToFlat?.(cur);
    });
    root.querySelectorAll<HTMLButtonElement>('[data-fte-view]').forEach((b) => {
      b.addEventListener('click', () => {
        viewKind = b.dataset.fteView === '3d' ? '3d' : '2d';
        render();
      });
    });
    root.querySelectorAll<HTMLButtonElement>('[data-fte-tab]').forEach((b) => {
      b.addEventListener('click', () => {
        dockTab = b.dataset.fteTab as 'place' | 'round' | 'ai';
        render();
      });
    });
    root.querySelectorAll<HTMLButtonElement>('[data-fte-seat]').forEach((b) => {
      b.addEventListener('click', () => {
        editSeatIdx = Number(b.dataset.fteSeat);
        if (editSeatIdx !== state.viewerSeat && addMode === 'hand') addMode = 'river';
        render();
      });
    });
    // Clicking any 2D seat plate selects that seat for instant editing!
    root.querySelectorAll<HTMLElement>('[data-switch-player-idx]').forEach((el) => {
      el.addEventListener('click', () => {
        const s = Number(el.dataset.switchPlayerIdx);
        if (!Number.isNaN(s)) {
          editSeatIdx = s;
          if (editSeatIdx !== state.viewerSeat && addMode === 'hand') addMode = 'river';
          dockTab = 'place';
          render();
        }
      });
    });
    root.querySelectorAll<HTMLButtonElement>('[data-fte-add]').forEach((b) => {
      b.addEventListener('click', () => {
        addMode = b.dataset.fteAdd as 'hand' | 'river' | 'chi' | 'pon' | 'ankan';
        render();
      });
    });
    root.querySelector<HTMLInputElement>('#fte-tsumo')?.addEventListener('change', (e) => {
      riverTsumogiri = (e.target as HTMLInputElement).checked;
    });
    root.querySelectorAll<HTMLButtonElement>('[data-fte-pal]').forEach((b) => {
      b.addEventListener('click', () => {
        const t = Number(b.dataset.ftePal);
        if (Number.isNaN(t)) return;
        const fromSeat = (targetSeat + 3) % 4;
        if (addMode === 'hand') {
          state.hand.push(t);
          state.hand = sortTileIds(state.hand);
          state.drawnTile = state.hand[state.hand.length - 1] ?? null;
        } else if (addMode === 'river') {
          state.rivers[targetSeat].push({ tile: t, tsumogiri: riverTsumogiri });
        } else if (addMode === 'chi') {
          state.melds[targetSeat].push({ type: 'chi', tiles: [t, t + 1, t + 2], firstTile: t, calledTile: t, fromSeat });
        } else if (addMode === 'pon') {
          state.melds[targetSeat].push({ type: 'pon', tiles: [t, t, t], firstTile: t, calledTile: t, fromSeat });
        } else if (addMode === 'ankan') {
          state.melds[targetSeat].push({ type: 'ankan', tiles: [t, t, t, t], firstTile: t, calledTile: t, fromSeat: targetSeat });
        }
        invalidateEval();
        render();
      });
    });
    root.querySelectorAll<HTMLButtonElement>('[data-fte-rm-hand]').forEach((b) => {
      b.addEventListener('click', () => {
        state.hand.splice(Number(b.dataset.fteRmHand), 1);
        state.drawnTile = state.hand[state.hand.length - 1] ?? null;
        invalidateEval();
        render();
      });
    });
    root.querySelectorAll<HTMLButtonElement>('[data-fte-rm-self-meld]').forEach((b) => {
      b.addEventListener('click', () => {
        state.melds[state.viewerSeat].splice(Number(b.dataset.fteRmSelfMeld), 1);
        invalidateEval();
        render();
      });
    });
    root.querySelectorAll<HTMLButtonElement>('[data-fte-rm-river]').forEach((b) => {
      b.addEventListener('click', () => {
        state.rivers[targetSeat].splice(Number(b.dataset.fteRmRiver), 1);
        invalidateEval();
        render();
      });
    });
    root.querySelectorAll<HTMLButtonElement>('[data-fte-rm-meld]').forEach((b) => {
      b.addEventListener('click', () => {
        state.melds[targetSeat].splice(Number(b.dataset.fteRmMeld), 1);
        invalidateEval();
        render();
      });
    });
    root.querySelector('#fte-sort-hand')?.addEventListener('click', () => {
      state.hand = sortTileIds(state.hand);
      state.drawnTile = state.hand[state.hand.length - 1] ?? null;
      render();
    });
    root.querySelector('#fte-clear-hand')?.addEventListener('click', () => {
      state.hand = [];
      state.drawnTile = null;
      invalidateEval();
      render();
    });
    root.querySelector('#fte-clear-river')?.addEventListener('click', () => {
      state.rivers[targetSeat] = [];
      invalidateEval();
      render();
    });

    const randomizeFull = () => {
      state = cloneState(createRandomFullTableSeed(state.roundWind, state.viewerSeat));
      editSeatIdx = state.viewerSeat;
      invalidateEval();
      render();
    };
    root.querySelector('#fte-rand-full')?.addEventListener('click', randomizeFull);
    root.querySelector('#fte-rand-full-2')?.addEventListener('click', randomizeFull);
    root.querySelector('#fte-reset-all')?.addEventListener('click', () => {
      state = cloneState(initialSeed);
      editSeatIdx = state.viewerSeat;
      invalidateEval();
      render();
    });

    // Round tab controls
    root.querySelector<HTMLSelectElement>('#fte-rwind')?.addEventListener('change', (e) => {
      state.roundWind = Number((e.target as HTMLSelectElement).value);
      invalidateEval();
      render();
    });
    root.querySelector<HTMLInputElement>('#fte-rnum')?.addEventListener('change', (e) => {
      state.roundNumber = Math.max(1, Math.min(4, Number((e.target as HTMLInputElement).value) || 1));
      render();
    });
    root.querySelector<HTMLSelectElement>('#fte-swind')?.addEventListener('change', (e) => {
      state.viewerSeat = Number((e.target as HTMLSelectElement).value);
      editSeatIdx = state.viewerSeat;
      invalidateEval();
      render();
    });
    root.querySelector<HTMLInputElement>('#fte-turn')?.addEventListener('change', (e) => {
      state.turnNumber = Math.max(1, Math.min(30, Number((e.target as HTMLInputElement).value) || 1));
      render();
    });
    root.querySelector<HTMLInputElement>('#fte-wall')?.addEventListener('change', (e) => {
      state.wallRemaining = Math.max(0, Math.min(92, Number((e.target as HTMLInputElement).value) || 0));
      invalidateEval();
      render();
    });
    root.querySelectorAll<HTMLInputElement>('[data-fte-name]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const s = Number(inp.dataset.fteName);
        if (!Number.isNaN(s)) {
          state.seatNames[s] = inp.value.trim() || `${WIND_NAMES_KO[s]}가`;
          render();
        }
      });
    });
    root.querySelectorAll<HTMLInputElement>('[data-fte-score]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const s = Number(inp.dataset.fteScore);
        if (!Number.isNaN(s)) {
          state.scores[s] = Number(inp.value) || 0;
          render();
        }
      });
    });
    root.querySelectorAll<HTMLButtonElement>('[data-fte-fl-dec]').forEach((b) => {
      b.addEventListener('click', () => {
        const s = Number(b.dataset.fteFlDec);
        if (state.flowers[s]?.length > 0) {
          state.flowers[s].pop();
          invalidateEval();
          render();
        }
      });
    });
    root.querySelectorAll<HTMLButtonElement>('[data-fte-fl-inc]').forEach((b) => {
      b.addEventListener('click', () => {
        const s = Number(b.dataset.fteFlInc);
        if (state.flowers[s]?.length < 8) {
          const usedFl = new Set(state.flowers.flat());
          let nextFl = TileId.F0;
          for (let i = 0; i < 8; i++) {
            if (!usedFl.has(TileId.F0 + i)) {
              nextFl = TileId.F0 + i;
              break;
            }
          }
          state.flowers[s].push(nextFl);
          invalidateEval();
          render();
        }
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
