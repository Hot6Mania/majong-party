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
import { TileId, WIND_CHARS, WIND_NAMES_KO, sortTileIds, tileNameKo } from '../mcr/tiles.ts';
import { analyzeHandYakuPotential } from '../mcr/yakuPotential.ts';
import { renderMeldBlockHtml, renderTileSvg } from '../render/mcrTable2d.ts';
import type { AiDecisionContext, AiDecisionOutput, McrAiDecisionProvider } from '../session/types.ts';
import {
  DEFAULT_COACH_MODEL_ID,
  MCR_MODEL_MAP,
  isNeuralCatalogEntry,
} from '../storage/mcrModelCatalog.ts';
import { listVaultModels } from '../storage/mcrModelVault.ts';
import { inspectAllModelStatuses } from './modelsView.ts';
import {
  type McrNanikiruModelRec,
  type McrNanikiruSnapshot,
  openMcrNanikiruModal,
} from './nanikiruShare.ts';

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

function buildStudioDecisionContext(st: StudioState): AiDecisionContext {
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
    'kdens-s0',
    'kdens3-master',
    'arthals-resnet20',
    'aug-bc-s0',
    'fieldclone',
    'mars-transformer-bc',
  ];
  out.sort((a, b) => {
    const ia = order.indexOf(a.id);
    const ib = order.indexOf(b.id);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  return out;
}

export function openScenarioStudioModal(options: {
  aiProvider: McrAiDecisionProvider;
  seed?: ScenarioStudioSeed;
  onClose?: () => void;
}): void {
  document.getElementById('mp-studio-modal')?.remove();

  const initialSeed: StudioState = cloneStudioState({
    ...(options.seed ?? createBlankStudioSeed()),
    roundEvents: options.seed?.roundEvents ?? [],
  });

  let state: StudioState = cloneStudioState(initialSeed);
  let mode: 'edit' | 'playthrough' = 'edit';
  let addMode: 'hand' | 'chi' | 'pon' | 'ankan' = 'hand';
  let undoStack: StudioState[] = [];
  let neuralModels: NeuralModelOption[] = [];
  let activeModelId = '';
  let evalResults: ModelEvalEntry[] = [];
  let evaluating = false;
  let evalStatus = '';

  const overlay = document.createElement('div');
  overlay.id = 'mp-studio-modal';
  overlay.className = 'mp-modal-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', '국면 편집 · 이어치기 · 나니키루 스튜디오');

  const close = () => {
    overlay.remove();
    options.onClose?.();
  };

  const invalidateEval = () => {
    evalResults = [];
    evalStatus = '';
  };

  const runEvaluation = async (allModels: boolean) => {
    if (evaluating) return;
    const expectedHandLen = 14 - state.melds[state.viewerSeat].length * 3;
    if (state.hand.length !== expectedHandLen) {
      evalStatus = `타패 분석을 위해 손패를 ${expectedHandLen}장으로 맞춰 주세요 (현재 ${state.hand.length}장).`;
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
    state.wallRemaining = Math.max(0, state.wallRemaining - 4);

    // Draw a random remaining tile from unseen tiles
    const used = computeUsedCounts({ ...state, hand: nextHand });
    const pool: number[] = [];
    for (let t = 0; t < 34; t++) {
      const rem = Math.max(0, 4 - used[t]);
      for (let k = 0; k < rem; k++) pool.push(t);
    }
    const sorted = sortTileIds(nextHand);
    if (pool.length > 0) {
      const drawn = pool[Math.floor(Math.random() * pool.length)];
      state.hand = [...sorted, drawn];
      state.drawnTile = drawn;
    } else {
      state.hand = sorted;
      state.drawnTile = null;
    }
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

    let tenpaiHtml = '';
    if (cleanHand.length === expected14) {
      const scoreHand = buildScoreHand(cleanHand, selfMelds);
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
            <div class="st-sub-title">🎯 타패 시 즉시 텐파이 (${sortedOpts.length}종)</div>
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
            <div class="st-sub-title">🎯 현재 텐파이 대기패 (총 ${totalRem}매)</div>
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
    const usedCounts = computeUsedCounts(state);
    const selfMelds = state.melds[state.viewerSeat];
    const expected14 = 14 - selfMelds.length * 3;
    const isFull14 = state.hand.length === expected14;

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
        return `
          <button type="button" class="st-hand-tile-btn ${isDrawnGap ? 'is-drawn-gap' : ''} ${isBest ? 'is-ai-best' : ''}" data-st-hand-idx="${idx}" title="${mode === 'playthrough' ? `${tileNameKo(tid)} 버리고 다음 순 진행` : `${tileNameKo(tid)} 제거`}">
            ${barHtml}
            ${renderTileSvg(tid, 'hd')}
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
            (addMode === 'hand' && (rem <= 0 || state.hand.length >= expected14)) ||
            (addMode === 'pon' && (rem < 3 || selfMelds.length >= 4 || state.hand.length > expected14 - 3)) ||
            (addMode === 'ankan' && (rem < 4 || selfMelds.length >= 4 || state.hand.length > expected14 - 3)) ||
            (addMode === 'chi' &&
              (t >= 27 ||
                t % 9 > 6 ||
                selfMelds.length >= 4 ||
                state.hand.length > expected14 - 3 ||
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

    overlay.innerHTML = `
      <div class="mp-modal mp-studio-dialog">
        <div class="mp-modal-head">
          <div>
            <h3>국면 스튜디오 · 자유 편집 · 이어치기</h3>
            <p class="mp-sub" style="margin:3px 0 0">손패를 자유롭게 구성하거나 한 수씩 이어치며 MCR 8점 어시스트와 다중 딥러닝 AI 추천을 비교해 보세요.</p>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <button type="button" class="mp-btn mp-btn-sm" id="st-nanikiru-btn">나니키루 PNG</button>
            <button type="button" class="mp-btn mp-btn-sm" id="st-close-btn">닫기</button>
          </div>
        </div>

        <div class="st-top-bar">
          <div class="mp-seg-group">
            <button type="button" class="mp-seg-btn ${mode === 'edit' ? 'is-active' : ''}" data-st-mode="edit">자유 편집 · 국면 생성</button>
            <button type="button" class="mp-seg-btn ${mode === 'playthrough' ? 'is-active' : ''}" data-st-mode="playthrough">이어치기 (What-If)</button>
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
            <button type="button" class="mp-btn mp-btn-sm" id="st-random-btn">랜덤 14장</button>
            <button type="button" class="mp-btn mp-btn-sm" id="st-reset-btn">초기 복원</button>
          </div>
        </div>

        <div class="st-hand-stage">
          <div class="st-hand-meta">
            <span><b>${WIND_CHARS[state.roundWind]}${state.roundNumber}국 ${state.turnNumber}순</b> · 자풍 ${WIND_NAMES_KO[state.viewerSeat]}가 · 손패 <b>${state.hand.length}/${expected14}장</b></span>
            <span class="mp-sub">${
              mode === 'playthrough'
                ? '손패의 패를 클릭하면 타패하고 다음 순을 이어서 칩니다.'
                : '손패를 클릭하면 제거되고, 아래 패 팔레트에서 클릭해 추가할 수 있어요.'
            }</span>
          </div>

          <div class="st-hand-wrap">
            <div class="st-hand-strip">${handHtml || '<span class="mp-sub">아래 팔레트에서 패를 눌러 손패를 채워 주세요.</span>'}</div>
            ${meldsHtml ? `<div class="st-melds-strip">${meldsHtml}</div>` : ''}
          </div>

          ${
            selfRiverHtml
              ? `<div class="st-river-strip"><span class="st-river-lbl">내 버림패</span><div class="st-river-tiles">${selfRiverHtml}</div></div>`
              : ''
          }
        </div>

        ${
          mode === 'edit'
            ? `
          <div class="st-palette-card">
            <div class="st-pal-head">
              <div class="mp-seg-group">
                <button type="button" class="mp-seg-btn ${addMode === 'hand' ? 'is-active' : ''}" data-st-add="hand">손패 추가</button>
                <button type="button" class="mp-seg-btn ${addMode === 'chi' ? 'is-active' : ''}" data-st-add="chi">치 (3연속)</button>
                <button type="button" class="mp-seg-btn ${addMode === 'pon' ? 'is-active' : ''}" data-st-add="pon">퐁 (3장)</button>
                <button type="button" class="mp-seg-btn ${addMode === 'ankan' ? 'is-active' : ''}" data-st-add="ankan">암공 (4장)</button>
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
            <span class="mp-sub">타패 시 남은 미공개 패산에서 무작위로 다음 패를 쯔모해 What-If 시뮬레이션을 이어갑니다.</span>
          </div>
        `
        }

        ${renderAssistSection(usedCounts)}

        <div class="st-ai-card">
          <div class="st-ai-head">
            <b>딥러닝 AI 분석 · 모델별 비교</b>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
              ${
                neuralModels.length > 0
                  ? `
                <select id="st-model-sel" class="mp-select rv-sel">
                  ${neuralModels.map((m) => `<option value="${esc(m.id)}" ${m.id === activeModelId ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}
                </select>
                <button type="button" class="mp-btn mp-btn-sm" id="st-eval-one" ${evaluating ? 'disabled' : ''}>선택 모델 분석</button>
                <button type="button" class="mp-btn mp-btn-sm mp-btn-primary" id="st-eval-all" ${evaluating ? 'disabled' : ''}>설치된 모든 AI 비교 (${neuralModels.length})</button>
              `
                  : `<span class="mp-sub">모델 보관함에서 딥러닝 AI 모델을 먼저 다운로드해 주세요.</span>`
              }
            </div>
          </div>
          <div class="rv-prog-txt" id="st-eval-status">${esc(evalStatus)}</div>
          ${renderCompareSection()}
        </div>
      </div>
    `;

    // Bind events
    overlay.querySelector('#st-close-btn')?.addEventListener('click', close);
    overlay.querySelectorAll<HTMLButtonElement>('[data-st-mode]').forEach((b) => {
      b.addEventListener('click', () => {
        mode = b.dataset.stMode as 'edit' | 'playthrough';
        render();
      });
    });
    overlay.querySelectorAll<HTMLButtonElement>('[data-st-add]').forEach((b) => {
      b.addEventListener('click', () => {
        addMode = b.dataset.stAdd as 'hand' | 'chi' | 'pon' | 'ankan';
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
      const fresh = createBlankStudioSeed();
      fresh.roundWind = state.roundWind;
      fresh.viewerSeat = state.viewerSeat;
      state = cloneStudioState({ ...fresh, roundEvents: [] });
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
        if (mode === 'playthrough') {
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

    // Palette tile click: add tile or meld
    overlay.querySelectorAll<HTMLButtonElement>('[data-st-pal]').forEach((b) => {
      b.addEventListener('click', () => {
        const t = Number(b.dataset.stPal);
        if (Number.isNaN(t)) return;
        const fromSeat = (state.viewerSeat + 3) % 4;
        if (addMode === 'hand') {
          state.hand.push(t);
          state.hand = sortTileIds(state.hand);
          state.drawnTile = state.hand[state.hand.length - 1] ?? null;
        } else if (addMode === 'chi') {
          state.melds[state.viewerSeat].push({
            type: 'chi',
            tiles: [t, t + 1, t + 2],
            firstTile: t,
            calledTile: t,
            fromSeat,
          });
        } else if (addMode === 'pon') {
          state.melds[state.viewerSeat].push({
            type: 'pon',
            tiles: [t, t, t],
            firstTile: t,
            calledTile: t,
            fromSeat,
          });
        } else if (addMode === 'ankan') {
          state.melds[state.viewerSeat].push({
            type: 'ankan',
            tiles: [t, t, t, t],
            firstTile: t,
            calledTile: t,
            fromSeat: state.viewerSeat,
          });
        }
        invalidateEval();
        render();
      });
    });

    // AI evaluation controls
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
      openMcrNanikiruModal(snapForImg);
    });
  };

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
  document.body.appendChild(overlay);
  render();

  void listInstalledNeuralModels().then((list) => {
    neuralModels = list;
    activeModelId = list[0]?.id ?? '';
    render();
  });
}

export function getModelAccentColor(modelId: string): string {
  return MCR_MODEL_MAP.get(modelId)?.accentColor ?? '#60a5fa';
}
