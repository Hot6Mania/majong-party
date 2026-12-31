/**
 * Step-by-step Replay Reconstructor for Saved MCR Matches (`mcrReplay.ts`).
 * Replays every BotzoneStepEvent in a completed round to produce full snapshots
 * at every move, tracking turn numbers (0순, 1순, ...), concealed hands, melds,
 * flowers, rivers, and remaining tile counts for the Paipu Viewer & AI Review.
 */

import {
  type BotzoneStepEvent,
  type MatchLength,
  type McrLegalAction,
  type McrMeld,
  type McrPlayerConfig,
  type McrRoundHistoryRecord,
  type RiverTile,
  buildScoreHand,
} from '../mcr/mcrGame.ts';
import { calculateMcrScore } from '../mcr/scoreCalculator.ts';
import { MINIMUM_HU_SCORE } from '../mcr/tenpaiCalculator.ts';
import { TileId, isFlowerTile, isNumberTile, sortTileIds, tileNumber } from '../mcr/tiles.ts';
import type { AiDecisionContext, McrTableSnapshot, SeatSnapshot } from '../session/types.ts';

export interface ReplayStepFrame {
  stepIdx: number;
  turnNumber: number; // 0순, 1순, ...
  event: BotzoneStepEvent;
  actorSeat: number;
  /** Non-null when this step represents a human/AI decision that can be evaluated by AI Review */
  decisionCtx: AiDecisionContext | null;
  actualAction: McrLegalAction | null;
  /** Board state right BEFORE executing this decision (so review shows the exact pre-action hand & river!) */
  preState?: ReplayBoardState;
  /** Snapshot builder with configurable viewerSeat & revealAllHands (패산/공개 모드) */
  state: ReplayBoardState;
}

export interface ReplayBoardState {
  roundIndex: number;
  roundWind: number;
  roundNumber: number;
  wallRemaining: number;
  frontDrawsDone: number;
  backDrawsDone: number;
  currentSeat: number;
  lastDiscarder: number | null;
  lastDiscardedTile: number | null;
  lastActionLabel: { seat: number; kind: string; tile?: number } | null;
  hands: [number[], number[], number[], number[]];
  drawnTiles: [number | null, number | null, number | null, number | null];
  melds: [McrMeld[], McrMeld[], McrMeld[], McrMeld[]];
  flowers: [number[], number[], number[], number[]];
  rivers: [RiverTile[], RiverTile[], RiverTile[], RiverTile[]];
  visibleCounts: number[];
  isEnd: boolean;
}

function cloneState(s: ReplayBoardState): ReplayBoardState {
  return {
    roundIndex: s.roundIndex,
    roundWind: s.roundWind,
    roundNumber: s.roundNumber,
    wallRemaining: s.wallRemaining,
    frontDrawsDone: s.frontDrawsDone,
    backDrawsDone: s.backDrawsDone,
    currentSeat: s.currentSeat,
    lastDiscarder: s.lastDiscarder,
    lastDiscardedTile: s.lastDiscardedTile,
    lastActionLabel: s.lastActionLabel ? { ...s.lastActionLabel } : null,
    hands: [[...s.hands[0]], [...s.hands[1]], [...s.hands[2]], [...s.hands[3]]],
    drawnTiles: [...s.drawnTiles] as [number | null, number | null, number | null, number | null],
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
    visibleCounts: [...s.visibleCounts],
    isEnd: s.isEnd,
  };
}

function computeLegalTurnActionsForReplay(
  st: ReplayBoardState,
  seat: number,
  isAfterMeld: boolean,
): McrLegalAction[] {
  const hand = st.hands[seat];
  const melds = st.melds[seat];
  const acts: McrLegalAction[] = [];

  if (!isAfterMeld && st.drawnTiles[seat] !== null) {
    const sh = buildScoreHand(hand, melds);
    const sr = calculateMcrScore(sh, {
      winningTile: st.drawnTiles[seat]!,
      isDiscarded: false,
      isLastTileInGame: st.wallRemaining === 0,
      isLastTileOfItsKind: (st.visibleCounts[st.drawnTiles[seat]!] ?? 0) >= 3,
      isReplacementTile: false,
      isRobbingTheKong: false,
      seatWind: TileId.E + seat,
      roundWind: TileId.E + st.roundWind,
    });
    if (sr.isComplete && sr.totalScore >= MINIMUM_HU_SCORE) {
      acts.push({ type: 'hu', tile: st.drawnTiles[seat]!, huScore: sr });
    }
    if (st.wallRemaining > 0) {
      const cnt = new Map<number, number>();
      for (const t of hand) cnt.set(t, (cnt.get(t) ?? 0) + 1);
      for (const [t, n] of cnt.entries()) {
        if (n === 4) acts.push({ type: 'ankan', tile: t });
      }
      for (const m of melds) {
        if (m.type === 'pon' && cnt.get(m.firstTile)) {
          acts.push({ type: 'shominkan', tile: m.firstTile });
        }
      }
    }
  }

  const seen = new Set<number>();
  for (const t of hand) {
    if (isFlowerTile(t) || seen.has(t)) continue;
    seen.add(t);
    acts.push({ type: 'discard', tile: t });
  }
  return acts;
}

function computeLegalClaimActionsForReplay(
  st: ReplayBoardState,
  seat: number,
  discarder: number,
  tile: number,
): McrLegalAction[] {
  const hand = st.hands[seat];
  const melds = st.melds[seat];
  const acts: McrLegalAction[] = [];

  const testHand = [...hand, tile];
  const sh = buildScoreHand(testHand, melds);
  const sr = calculateMcrScore(sh, {
    winningTile: tile,
    isDiscarded: true,
    isLastTileInGame: st.wallRemaining === 0,
    isLastTileOfItsKind: (st.visibleCounts[tile] ?? 0) >= 4,
    isReplacementTile: false,
    isRobbingTheKong: false,
    seatWind: TileId.E + seat,
    roundWind: TileId.E + st.roundWind,
  });
  if (sr.isComplete && sr.totalScore >= MINIMUM_HU_SCORE) {
    acts.push({ type: 'hu', tile, huScore: sr });
  }

  if (st.wallRemaining > 0) {
    const cnt = hand.filter((t) => t === tile).length;
    if (cnt >= 2) acts.push({ type: 'pon', tile });
    if (cnt === 3) acts.push({ type: 'daiminkan', tile });
    const d = (seat - discarder + 4) % 4;
    if (d === 1 && isNumberTile(tile)) {
      const num = tileNumber(tile);
      const has = (x: number) => hand.includes(x);
      if (num >= 3 && has(tile - 2) && has(tile - 1)) {
        acts.push({ type: 'chi', tile, consume: [tile - 2, tile - 1], chiMidTile: tile - 1 });
      }
      if (num >= 2 && num <= 8 && has(tile - 1) && has(tile + 1)) {
        acts.push({ type: 'chi', tile, consume: [tile - 1, tile + 1], chiMidTile: tile });
      }
      if (num <= 7 && has(tile + 1) && has(tile + 2)) {
        acts.push({ type: 'chi', tile, consume: [tile + 1, tile + 2], chiMidTile: tile + 1 });
      }
    }
  }
  if (acts.length > 0) acts.push({ type: 'skip' });
  return acts;
}

function makeDecisionCtx(
  st: ReplayBoardState,
  seat: number,
  phase: 'turn' | 'claim',
  legalActions: McrLegalAction[],
  eventsSoFar: BotzoneStepEvent[],
): AiDecisionContext {
  return {
    seat,
    roundWind: st.roundWind,
    hand: [...st.hands[seat]],
    drawnTile: st.drawnTiles[seat],
    melds: [
      st.melds[0].map((m) => (m.type === 'ankan' && seat !== 0 ? { ...m, tiles: [-1, -1, -1, -1], firstTile: -1 } : { ...m, tiles: [...m.tiles] })),
      st.melds[1].map((m) => (m.type === 'ankan' && seat !== 1 ? { ...m, tiles: [-1, -1, -1, -1], firstTile: -1 } : { ...m, tiles: [...m.tiles] })),
      st.melds[2].map((m) => (m.type === 'ankan' && seat !== 2 ? { ...m, tiles: [-1, -1, -1, -1], firstTile: -1 } : { ...m, tiles: [...m.tiles] })),
      st.melds[3].map((m) => (m.type === 'ankan' && seat !== 3 ? { ...m, tiles: [-1, -1, -1, -1], firstTile: -1 } : { ...m, tiles: [...m.tiles] })),
    ],
    flowers: [[...st.flowers[0]], [...st.flowers[1]], [...st.flowers[2]], [...st.flowers[3]]],
    rivers: [
      st.rivers[0].map((r) => ({ ...r })),
      st.rivers[1].map((r) => ({ ...r })),
      st.rivers[2].map((r) => ({ ...r })),
      st.rivers[3].map((r) => ({ ...r })),
    ],
    wallRemaining: st.wallRemaining,
    visibleCounts: [...st.visibleCounts],
    lastDiscarder: st.lastDiscarder,
    lastDiscardedTile: st.lastDiscardedTile,
    phase,
    legalActions,
    roundEvents: [...eventsSoFar],
  };
}

/** Reconstruct all replay frames for a completed round record. */
export function buildRoundReplayFrames(round: McrRoundHistoryRecord): ReplayStepFrame[] {
  const frames: ReplayStepFrame[] = [];
  const state: ReplayBoardState = {
    roundIndex: round.roundIndex,
    roundWind: round.roundWind,
    roundNumber: round.roundNumber,
    wallRemaining: 144 - 52,
    frontDrawsDone: 0,
    backDrawsDone: 0,
    currentSeat: 0,
    lastDiscarder: null,
    lastDiscardedTile: null,
    lastActionLabel: null,
    hands: [[], [], [], []],
    drawnTiles: [null, null, null, null],
    melds: [[], [], [], []],
    flowers: [[], [], [], []],
    rivers: [[], [], [], []],
    visibleCounts: new Array<number>(34).fill(0),
    isEnd: false,
  };

  let discardCount = 0;
  let afterMeld = false;
  let dealSeen = false;
  let expectBackDraw = false;
  const eventsSoFar: BotzoneStepEvent[] = [];

  for (const ev of round.events) {
    if (ev.type === 'wind') {
      eventsSoFar.push(ev);
      continue;
    }

    if (ev.type === 'deal' && ev.hands) {
      dealSeen = true;
      for (let s = 0; s < 4; s++) {
        state.hands[s] = sortTileIds(ev.hands[s] ?? []);
      }
      eventsSoFar.push(ev);
      frames.push({
        stepIdx: frames.length,
        turnNumber: 0,
        event: ev,
        actorSeat: 0,
        decisionCtx: null,
        actualAction: null,
        state: cloneState(state),
      });
      continue;
    }

    if (ev.type === 'flower' && ev.tile !== undefined) {
      state.flowers[ev.seat].push(ev.tile);
      state.wallRemaining = Math.max(0, state.wallRemaining - 1);
      state.lastActionLabel = { seat: ev.seat, kind: 'flower', tile: ev.tile };
      const isInitPhase = dealSeen && frames.length === 1 && state.drawnTiles[0] === null;
      if (isInitPhase) {
        // Initial flower replaced from back wall
        state.backDrawsDone++;
      } else {
        // Mid-round flower was drawn from front (normal turn) or back (after kong/flower),
        // and its upcoming replacement draw comes from the back wall.
        if (expectBackDraw) state.backDrawsDone++;
        else state.frontDrawsDone++;
        expectBackDraw = true;
      }
      eventsSoFar.push(ev);
      // Fold initial flowers into the deal frame if before first draw; show mid-round flowers as steps
      if (isInitPhase) {
        frames[0].state = cloneState(state);
      } else {
        frames.push({
          stepIdx: frames.length,
          turnNumber: Math.floor(discardCount / 4),
          event: ev,
          actorSeat: ev.seat,
          decisionCtx: null,
          actualAction: null,
          state: cloneState(state),
        });
      }
      continue;
    }

    if (ev.type === 'draw' && ev.tile !== undefined) {
      state.currentSeat = ev.seat;
      state.hands[ev.seat].push(ev.tile);
      state.drawnTiles[ev.seat] = ev.tile;
      state.wallRemaining = Math.max(0, state.wallRemaining - 1);
      if (expectBackDraw) {
        state.backDrawsDone++;
        expectBackDraw = false;
      } else {
        state.frontDrawsDone++;
      }
      state.lastActionLabel = null;
      afterMeld = false;
      eventsSoFar.push(ev);
      frames.push({
        stepIdx: frames.length,
        turnNumber: Math.floor(discardCount / 4),
        event: ev,
        actorSeat: ev.seat,
        decisionCtx: null,
        actualAction: null,
        state: cloneState(state),
      });
      continue;
    }

    if (ev.type === 'play' && ev.tile !== undefined) {
      const seat = ev.seat;
      const legal = computeLegalTurnActionsForReplay(state, seat, afterMeld);
      const decisionCtx = legal.length > 1 ? makeDecisionCtx(state, seat, 'turn', legal, eventsSoFar) : null;
      const preState = decisionCtx ? cloneState(state) : undefined;
      const actualAction: McrLegalAction = { type: 'discard', tile: ev.tile };

      const tsumogiri = state.drawnTiles[seat] === ev.tile;
      const idx = state.hands[seat].lastIndexOf(ev.tile);
      if (idx >= 0) state.hands[seat].splice(idx, 1);
      state.hands[seat] = sortTileIds(state.hands[seat]);
      state.drawnTiles[seat] = null;
      state.rivers[seat].push({ tile: ev.tile, tsumogiri });
      state.visibleCounts[ev.tile] = (state.visibleCounts[ev.tile] ?? 0) + 1;
      state.lastDiscarder = seat;
      state.lastDiscardedTile = ev.tile;
      state.lastActionLabel = { seat, kind: 'discard', tile: ev.tile };
      discardCount++;
      afterMeld = false;
      eventsSoFar.push(ev);

      frames.push({
        stepIdx: frames.length,
        turnNumber: Math.floor(discardCount / 4),
        event: ev,
        actorSeat: seat,
        decisionCtx,
        actualAction,
        preState,
        state: cloneState(state),
      });
      continue;
    }

    if ((ev.type === 'chi' || ev.type === 'pon' || ev.type === 'daiminkan') && ev.tile !== undefined) {
      const seat = ev.seat;
      const discarder = state.lastDiscarder ?? (seat + 3) % 4;
      const legal = computeLegalClaimActionsForReplay(state, seat, discarder, ev.tile);
      let actualAction: McrLegalAction;
      if (ev.type === 'chi') {
        const mid = ev.midTile ?? ev.tile;
        const seq = [mid - 1, mid, mid + 1];
        const consume = seq.filter((x) => x !== ev.tile) as [number, number];
        actualAction = { type: 'chi', tile: ev.tile, consume, chiMidTile: mid };
      } else {
        actualAction = { type: ev.type, tile: ev.tile };
      }
      const decisionCtx = legal.length > 1 ? makeDecisionCtx(state, seat, 'claim', legal, eventsSoFar) : null;
      const preState = decisionCtx ? cloneState(state) : undefined;

      // Mark river tile claimed
      const rv = state.rivers[discarder];
      if (rv.length > 0) rv[rv.length - 1].claimed = true;

      if (ev.type === 'pon') {
        for (let k = 0; k < 2; k++) {
          const i = state.hands[seat].indexOf(ev.tile);
          if (i >= 0) state.hands[seat].splice(i, 1);
        }
        state.visibleCounts[ev.tile] += 2;
        state.melds[seat].push({
          type: 'pon',
          tiles: [ev.tile, ev.tile, ev.tile],
          firstTile: ev.tile,
          fromSeat: discarder,
          calledTile: ev.tile,
        });
        afterMeld = true;
      } else if (ev.type === 'daiminkan') {
        for (let k = 0; k < 3; k++) {
          const i = state.hands[seat].indexOf(ev.tile);
          if (i >= 0) state.hands[seat].splice(i, 1);
        }
        state.visibleCounts[ev.tile] += 3;
        state.melds[seat].push({
          type: 'daiminkan',
          tiles: [ev.tile, ev.tile, ev.tile, ev.tile],
          firstTile: ev.tile,
          fromSeat: discarder,
          calledTile: ev.tile,
        });
        afterMeld = false;
        expectBackDraw = true;
      } else if (ev.type === 'chi') {
        const [c1, c2] = actualAction.consume!;
        for (const c of [c1, c2]) {
          const i = state.hands[seat].indexOf(c);
          if (i >= 0) state.hands[seat].splice(i, 1);
          state.visibleCounts[c] += 1;
        }
        const seq = sortTileIds([c1, c2, ev.tile]);
        state.melds[seat].push({
          type: 'chi',
          tiles: seq,
          firstTile: seq[0],
          fromSeat: discarder,
          calledTile: ev.tile,
        });
        afterMeld = true;
      }

      state.hands[seat] = sortTileIds(state.hands[seat]);
      state.currentSeat = seat;
      state.lastActionLabel = { seat, kind: ev.type, tile: ev.tile };
      eventsSoFar.push(ev);

      frames.push({
        stepIdx: frames.length,
        turnNumber: Math.floor(discardCount / 4),
        event: ev,
        actorSeat: seat,
        decisionCtx,
        actualAction,
        preState,
        state: cloneState(state),
      });
      continue;
    }

    if ((ev.type === 'ankan' || ev.type === 'shominkan') && ev.tile !== undefined) {
      const seat = ev.seat;
      const legal = computeLegalTurnActionsForReplay(state, seat, false);
      const actualAction: McrLegalAction = { type: ev.type, tile: ev.tile };
      const decisionCtx = legal.length > 1 ? makeDecisionCtx(state, seat, 'turn', legal, eventsSoFar) : null;
      const preState = decisionCtx ? cloneState(state) : undefined;

      if (ev.type === 'ankan') {
        for (let k = 0; k < 4; k++) {
          const i = state.hands[seat].indexOf(ev.tile);
          if (i >= 0) state.hands[seat].splice(i, 1);
        }
        state.melds[seat].push({
          type: 'ankan',
          tiles: [ev.tile, ev.tile, ev.tile, ev.tile],
          firstTile: ev.tile,
          fromSeat: seat,
          calledTile: ev.tile,
        });
      } else {
        const i = state.hands[seat].indexOf(ev.tile);
        if (i >= 0) state.hands[seat].splice(i, 1);
        const pm = state.melds[seat].find((m) => m.type === 'pon' && m.firstTile === ev.tile);
        if (pm) {
          pm.type = 'shominkan';
          pm.tiles = [ev.tile, ev.tile, ev.tile, ev.tile];
        }
        state.visibleCounts[ev.tile] += 1;
      }
      state.hands[seat] = sortTileIds(state.hands[seat]);
      state.drawnTiles[seat] = null;
      state.lastActionLabel = { seat, kind: ev.type, tile: ev.tile };
      expectBackDraw = true;
      eventsSoFar.push(ev);

      frames.push({
        stepIdx: frames.length,
        turnNumber: Math.floor(discardCount / 4),
        event: ev,
        actorSeat: seat,
        decisionCtx,
        actualAction,
        preState,
        state: cloneState(state),
      });
      continue;
    }

    if (ev.type === 'hu' || ev.type === 'huang') {
      state.isEnd = true;
      state.lastActionLabel = {
        seat: ev.seat,
        kind: ev.type === 'hu' ? (round.settlement.isTsumo ? 'tsumo' : 'ron') : 'draw',
        tile: ev.tile,
      };
      eventsSoFar.push(ev);
      frames.push({
        stepIdx: frames.length,
        turnNumber: Math.floor(discardCount / 4),
        event: ev,
        actorSeat: ev.seat,
        decisionCtx: null,
        actualAction: null,
        state: cloneState(state),
      });
    }
  }

  return frames;
}

/** Convert a ReplayStepFrame into a McrTableSnapshot compatible with BOTH 2D & 3D renderers! */
export function replayFrameToTableSnapshot(
  frame: ReplayStepFrame,
  round: McrRoundHistoryRecord,
  players: readonly McrPlayerConfig[],
  matchLength: MatchLength,
  totalRounds: number,
  scoresBeforeRound: readonly [number, number, number, number],
  viewerSeat: number,
  revealAllHands: boolean,
  usePreDecisionState = false,
): McrTableSnapshot {
  const s = usePreDecisionState && frame.preState ? frame.preState : frame.state;
  const scoresNow = s.isEnd ? round.settlement.scoresAfter : scoresBeforeRound;

  const seats = [0, 1, 2, 3].map((absSeat) => {
    const pIdx = round.seatToPlayer[absSeat];
    const p = players[pIdx];
    const show = absSeat === viewerSeat || revealAllHands || s.isEnd;
    return {
      seat: absSeat,
      playerIdx: pIdx,
      name: p?.name ?? `좌석${absSeat + 1}`,
      isHuman: p?.isHuman ?? false,
      aiModelId: p?.aiModelId,
      voiceId: p?.voiceId ?? 'zundamon',
      score: scoresNow[pIdx] ?? 0,
      hand: show ? [...s.hands[absSeat]] : null,
      concealedCount: s.hands[absSeat].length,
      drawnTile: show ? s.drawnTiles[absSeat] : null,
      hasDrawn: s.drawnTiles[absSeat] !== null,
      melds: s.melds[absSeat].map((m) =>
        m.type === 'ankan' && !show
          ? { ...m, tiles: [-1, -1, -1, -1], firstTile: -1, calledTile: -1 }
          : { ...m, tiles: [...m.tiles] },
      ),
      flowers: [...s.flowers[absSeat]],
      river: s.rivers[absSeat].map((r) => ({ ...r })),
    } satisfies SeatSnapshot;
  }) as [SeatSnapshot, SeatSnapshot, SeatSnapshot, SeatSnapshot];

  return {
    sessionKind: 'local',
    matchLength,
    totalRounds,
    roundIndex: round.roundIndex,
    roundWind: round.roundWind,
    roundNumber: round.roundNumber,
    phase: s.isEnd ? 'round_end' : 'turn',
    viewerSeat,
    viewerPlayerIdx: round.seatToPlayer[viewerSeat],
    currentSeat: s.currentSeat,
    wallRemaining: s.wallRemaining,
    lastDiscarder: s.lastDiscarder,
    lastDiscardedTile: s.lastDiscardedTile,
    lastActionLabel: s.lastActionLabel,
    seats,
    viewerLegalActions: [],
    discardTenpaiMap: new Map(),
    currentTenpaiWaits: [],
    initFlowerSteps: [],
    recentFlowerStep: null,
    settlement: s.isEnd ? round.settlement : null,
    completedRounds: [],
    aiThinkingSeat: null,
    coachHints: null,
    coachEval: null,
    version: frame.stepIdx,
  };
}
