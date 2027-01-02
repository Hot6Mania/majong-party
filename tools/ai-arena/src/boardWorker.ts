/**
 * Worker Thread for Executing Duplicate Mahjong Boards (`boardWorker.ts`).
 *
 * Receives `DuplicateBoardTask` messages from `runArena.ts`, plays all rotations
 * on the exact same 144-tile wall via `McrGameEngine`, and returns compact
 * round-by-round telemetry + optional highlight paipu records.
 */

import { performance } from 'node:perf_hooks';
import { parentPort, workerData } from 'node:worker_threads';

import {
  DEAL_TABLE,
  McrGameEngine,
  type McrPlayerConfig,
  createFullMcrDeck,
} from '../../../src/mcr/mcrGame.ts';
import type { AiDecisionContext } from '../../../src/session/types.ts';
import {
  GpuOnnxClient,
  createRoundPolicyState,
  type RoundPolicyState,
} from './gpuOnnxClient.ts';
import { NodeOnnxPool, type NodeDecisionResult } from './nodeOnnxPool.ts';
import {
  ARENA_MODEL_MAP,
  type DuplicateBoardResult,
  type DuplicateBoardTask,
  type HighlightCandidate,
  type RoundResultRecord,
  type RoundSeatMetrics,
} from './types.ts';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildAiContext(engine: McrGameEngine, seat: number): AiDecisionContext {
  const st = engine.seats[seat];
  return {
    seat,
    roundWind: engine.roundWind,
    hand: [...st.hand],
    drawnTile: st.drawnTile,
    melds: [
      engine.seats[0].melds.map((m) =>
        m.type === 'ankan' && seat !== 0
          ? { ...m, tiles: [-1, -1, -1, -1], firstTile: -1 }
          : { ...m, tiles: [...m.tiles] },
      ),
      engine.seats[1].melds.map((m) =>
        m.type === 'ankan' && seat !== 1
          ? { ...m, tiles: [-1, -1, -1, -1], firstTile: -1 }
          : { ...m, tiles: [...m.tiles] },
      ),
      engine.seats[2].melds.map((m) =>
        m.type === 'ankan' && seat !== 2
          ? { ...m, tiles: [-1, -1, -1, -1], firstTile: -1 }
          : { ...m, tiles: [...m.tiles] },
      ),
      engine.seats[3].melds.map((m) =>
        m.type === 'ankan' && seat !== 3
          ? { ...m, tiles: [-1, -1, -1, -1], firstTile: -1 }
          : { ...m, tiles: [...m.tiles] },
      ),
    ],
    flowers: [
      [...engine.seats[0].flowers],
      [...engine.seats[1].flowers],
      [...engine.seats[2].flowers],
      [...engine.seats[3].flowers],
    ],
    rivers: [
      engine.seats[0].river.map((r) => ({ ...r })),
      engine.seats[1].river.map((r) => ({ ...r })),
      engine.seats[2].river.map((r) => ({ ...r })),
      engine.seats[3].river.map((r) => ({ ...r })),
    ],
    wallRemaining: engine.wallRemaining,
    visibleCounts: [...engine.visibleCounts],
    lastDiscarder: engine.lastDiscarder,
    lastDiscardedTile: engine.lastDiscardedTile,
    phase: engine.phase,
    legalActions: [...(engine.pendingActions.get(seat) ?? [])],
    roundEvents: [...engine.roundEvents],
  };
}

/** Fractional average ranks (1..4) for 4 deltas (ties receive average of shared positions). */
function computeFractionalRanks(deltas: readonly [number, number, number, number]): [number, number, number, number] {
  const ranks: [number, number, number, number] = [1, 1, 1, 1];
  for (let i = 0; i < 4; i++) {
    let greater = 0;
    let equal = 0;
    for (let j = 0; j < 4; j++) {
      if (deltas[j] > deltas[i]) greater++;
      else if (deltas[j] === deltas[i]) equal++;
    }
    ranks[i] = greater + 1 + (equal - 1) / 2;
  }
  return ranks;
}

type InferenceBackend =
  | { kind: 'cpu'; pool: NodeOnnxPool }
  | { kind: 'gpu'; client: GpuOnnxClient };

async function runSingleRotation(
  backend: InferenceBackend,
  task: DuplicateBoardTask,
  deck: readonly number[],
  targetRoundIdx: number,
  dealRow: readonly number[],
  rotIdx: number,
): Promise<{ round: RoundResultRecord; highlight?: HighlightCandidate }> {
  const roundState: RoundPolicyState = createRoundPolicyState();
  if (backend.kind === 'cpu') {
    backend.pool.resetRoundState();
  }
  const seatModels = task.rotations[rotIdx];
  const players: McrPlayerConfig[] = [0, 1, 2, 3].map((p) => {
    const s = dealRow[p];
    const mid = seatModels[s];
    const spec = ARENA_MODEL_MAP.get(mid);
    return {
      playerIdx: p,
      name: spec?.shortName ?? mid,
      isHuman: false,
      aiModelId: mid,
      voiceId: 'zundamon',
    };
  });

  const engine = new McrGameEngine({
    matchLength: 'full',
    players,
    seed: task.deckSeed,
    _skipInitialStart: true,
  });
  engine.startRound(targetRoundIdx, deck, true);

  const decide = (modelId: string, ctx: AiDecisionContext): Promise<NodeDecisionResult> =>
    backend.kind === 'gpu'
      ? backend.client.chooseAction(modelId, ctx, roundState)
      : backend.pool.chooseAction(modelId, ctx);

  const decisionsBySeat = [0, 0, 0, 0];
  const inferMsBySeat = [0, 0, 0, 0];

  let guard = 0;
  while (engine.phase !== 'round_end' && engine.phase !== 'match_end' && guard < 900) {
    guard++;
    const pendingSeats = Array.from(engine.pendingActions.keys());
    if (pendingSeats.length === 0) break;

    if (engine.phase === 'turn') {
      const s = engine.currentSeat;
      const ctx = buildAiContext(engine, s);
      const res = await decide(seatModels[s], ctx);
      if (res.usedModel) {
        decisionsBySeat[s]++;
        inferMsBySeat[s] += res.inferMs;
      }
      const ok = engine.submitAction(s, res.chosen);
      if (!ok) {
        const fallback = engine.pendingActions.get(s)?.[0];
        if (!fallback || !engine.submitAction(s, fallback)) break;
      }
    } else {
      // Claim or robbing-kong phase: in GPU mode evaluate all pending seats in parallel
      const chosenEntries: Array<[number, ReturnType<typeof buildAiContext>['legalActions'][number]]> = [];
      if (backend.kind === 'gpu' && pendingSeats.length > 1) {
        const results = await Promise.all(
          pendingSeats.map(async (s) => {
            const ctx = buildAiContext(engine, s);
            const res = await decide(seatModels[s], ctx);
            return { s, res };
          }),
        );
        for (const { s, res } of results) {
          if (res.usedModel) {
            decisionsBySeat[s]++;
            inferMsBySeat[s] += res.inferMs;
          }
          chosenEntries.push([s, res.chosen]);
        }
      } else {
        for (const s of pendingSeats) {
          const ctx = buildAiContext(engine, s);
          const res = await decide(seatModels[s], ctx);
          if (res.usedModel) {
            decisionsBySeat[s]++;
            inferMsBySeat[s] += res.inferMs;
          }
          chosenEntries.push([s, res.chosen]);
        }
      }
      for (const [s, act] of chosenEntries) {
        if (engine.phase === 'round_end' || engine.phase === 'match_end') break;
        const ok = engine.submitAction(s, act);
        if (!ok) {
          const fallback = engine.pendingActions.get(s)?.[0];
          if (fallback) engine.submitAction(s, fallback);
        }
      }
    }
  }

  const st = engine.settlement;
  if (!st) {
    throw new Error(`Board ${task.boardId} rot ${rotIdx} ended without settlement (guard=${guard})`);
  }

  const seatDeltas: [number, number, number, number] = [0, 0, 0, 0];
  for (let s = 0; s < 4; s++) {
    const pIdx = engine.seatToPlayer[s];
    seatDeltas[s] = st.scoreDeltas[pIdx];
  }
  const seatRanks = computeFractionalRanks(seatDeltas);

  const discardCount = engine.roundEvents.reduce((acc, ev) => acc + (ev.type === 'play' ? 1 : 0), 0);
  const winTurn = Math.max(1, Math.ceil(discardCount / 4));
  const pureFan = st.kind === 'hu' ? (st.scoreResult?.totalScore ?? 0) : 0;
  const totalFanWithFlowers = st.kind === 'hu' ? (st.totalPointsWithFlowers ?? pureFan) : 0;
  const winnerModelId = st.winnerSeat !== undefined ? seatModels[st.winnerSeat] : undefined;
  const loserModelId = st.loserSeat !== undefined ? seatModels[st.loserSeat] : undefined;

  const seatsMetrics = [0, 1, 2, 3].map((s): RoundSeatMetrics => {
    const melds = engine.seats[s].melds;
    const openMelds = melds.filter((m) => m.type !== 'ankan').length;
    const won = st.kind === 'hu' && st.winnerSeat === s;
    return {
      seat: s,
      modelId: seatModels[s],
      delta: seatDeltas[s],
      rank: seatRanks[s],
      won,
      wonTsumo: won && Boolean(st.isTsumo),
      wonRon: won && !st.isTsumo,
      dealtIn: st.kind === 'hu' && !st.isTsumo && st.loserSeat === s,
      pureFan: won ? pureFan : 0,
      totalFanWithFlowers: won ? totalFanWithFlowers : 0,
      meldsCount: melds.length,
      openMeldsCount: openMelds,
      decisions: decisionsBySeat[s],
      inferMsSum: Math.round(inferMsBySeat[s] * 100) / 100,
    };
  }) as [RoundSeatMetrics, RoundSeatMetrics, RoundSeatMetrics, RoundSeatMetrics];

  const round: RoundResultRecord = {
    rotationIdx: rotIdx,
    seatModels,
    kind: st.kind,
    isTsumo: Boolean(st.isTsumo),
    winnerSeat: st.winnerSeat,
    winnerModelId,
    loserSeat: st.loserSeat,
    loserModelId,
    pureFan,
    totalPointsWithFlowers: totalFanWithFlowers,
    discardCount,
    winTurn,
    seats: seatsMetrics,
  };

  let highlight: HighlightCandidate | undefined;
  const isHighFan = st.kind === 'hu' && pureFan >= 24;
  const isBigUpset =
    st.kind === 'hu' &&
    !st.isTsumo &&
    (loserModelId === 'hzl-rlv6-m250' || loserModelId === 'kdens3-master') &&
    winnerModelId !== loserModelId &&
    totalFanWithFlowers >= 20;
  if ((isHighFan || isBigUpset) && winnerModelId) {
    const roundRec = engine.completedRounds[engine.completedRounds.length - 1];
    if (roundRec) {
      const wName = ARENA_MODEL_MAP.get(winnerModelId)?.shortName ?? winnerModelId;
      const lName = loserModelId
        ? (ARENA_MODEL_MAP.get(loserModelId)?.shortName ?? loserModelId)
        : '';
      highlight = {
        tag: isBigUpset ? 'upset' : pureFan >= 24 ? 'high_fan' : 'big_ron',
        title: isBigUpset
          ? `${wName} → ${lName} 직격 ${totalFanWithFlowers}점 (역 ${pureFan}점)`
          : `${wName} ${st.isTsumo ? '쯔모' : `${lName} 론`} ${totalFanWithFlowers}점 (역 ${pureFan}점)`,
        boardId: task.boardId,
        rotationIdx: rotIdx,
        stage: task.stage,
        winnerModelId,
        loserModelId,
        pureFan,
        totalPointsWithFlowers: totalFanWithFlowers,
        seatModels,
        roundRecord: roundRec,
        botzoneEvents: [...engine.roundEvents],
      };
    }
  }

  return { round, highlight };
}

async function runDuplicateBoard(
  backend: InferenceBackend,
  task: DuplicateBoardTask,
): Promise<DuplicateBoardResult> {
  const t0 = performance.now();
  const deck = createFullMcrDeck(mulberry32(task.deckSeed));
  const targetRoundIdx = (task.roundWind % 4) * 4; // 0=E, 4=S, 8=W, 12=N
  const dealRow = DEAL_TABLE[targetRoundIdx];

  const rotResults =
    backend.kind === 'gpu'
      ? await Promise.all(
          task.rotations.map((_, rotIdx) =>
            runSingleRotation(backend, task, deck, targetRoundIdx, dealRow, rotIdx),
          ),
        )
      : await (async () => {
          const arr: Array<{ round: RoundResultRecord; highlight?: HighlightCandidate }> = [];
          for (let rotIdx = 0; rotIdx < task.rotations.length; rotIdx++) {
            arr.push(await runSingleRotation(backend, task, deck, targetRoundIdx, dealRow, rotIdx));
          }
          return arr;
        })();

  const rounds: RoundResultRecord[] = [];
  let bestHighlight: HighlightCandidate | undefined;
  for (const r of rotResults) {
    rounds.push(r.round);
    if (
      r.highlight &&
      (!bestHighlight || r.highlight.totalPointsWithFlowers > bestHighlight.totalPointsWithFlowers)
    ) {
      bestHighlight = r.highlight;
    }
  }

  return {
    boardId: task.boardId,
    stage: task.stage,
    deckSeed: task.deckSeed,
    roundWind: task.roundWind,
    baseLineup: task.baseLineup,
    focalModelId: task.focalModelId,
    opponentModelId: task.opponentModelId,
    rounds,
    elapsedMs: Math.round(performance.now() - t0),
    highlight: bestHighlight,
  };
}

// Worker thread bootstrap
if (parentPort) {
  const cfg = workerData as {
    modelsDir: string;
    modelIds: string[];
    intraThreads?: number;
    gpuSocketPath?: string;
  };

  let backend: InferenceBackend;
  let readyPromise: Promise<void>;

  if (cfg.gpuSocketPath) {
    const client = new GpuOnnxClient(cfg.gpuSocketPath);
    backend = { kind: 'gpu', client };
    readyPromise = client.connect();
  } else {
    const pool = new NodeOnnxPool(cfg.modelsDir, cfg.intraThreads ?? 1);
    backend = { kind: 'cpu', pool };
    readyPromise = pool.preloadModels(cfg.modelIds);
  }

  void readyPromise
    .then(() => {
      parentPort!.postMessage({ type: 'ready' });
    })
    .catch((err) => {
      parentPort!.postMessage({
        type: 'fatal',
        error: err instanceof Error ? err.stack || err.message : String(err),
      });
    });

  parentPort.on('message', async (msg: { type: string; task?: DuplicateBoardTask }) => {
    if (msg.type === 'shutdown') {
      if (backend.kind === 'gpu') backend.client.close();
      process.exit(0);
    }
    if (msg.type === 'run' && msg.task) {
      try {
        const result = await runDuplicateBoard(backend, msg.task);
        parentPort!.postMessage({ type: 'result', result });
      } catch (err) {
        parentPort!.postMessage({
          type: 'error',
          boardId: msg.task.boardId,
          error: err instanceof Error ? err.stack || err.message : String(err),
        });
      }
    }
  });
}
