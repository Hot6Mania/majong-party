import { describe, expect, it } from 'vitest';
import { runHeuristicBot } from '../src/ai/engines/heuristicBot.ts';
import { McrGameEngine } from '../src/mcr/mcrGame.ts';
import { runMatchAiReview } from '../src/replay/mcrAiReview.ts';
import { buildRoundReplayFrames, replayFrameToTableSnapshot } from '../src/replay/mcrReplay.ts';
import { LocalMcrSession } from '../src/session/localMcrSession.ts';
import type { McrAiDecisionProvider } from '../src/session/types.ts';
import type { SavedMatchRecord } from '../src/storage/matchHistory.ts';
import {
  isCoachAndReviewAllowedModelId,
  isHeuristicModelId,
} from '../src/storage/mcrModelCatalog.ts';

const mockNeuralProvider: McrAiDecisionProvider = {
  async chooseAction(_modelId, ctx) {
    return runHeuristicBot('builtin-tactical', ctx);
  },
  dispose() {},
};

describe('Paipu Replay & On-Device MCR AI Review', () => {
  it('reconstructs every move of a completed round and runs full AI review cleanly with a neural model id', async () => {
    const game = new McrGameEngine({ matchLength: 'one_round', seed: 202601 });
    while (game.phase !== 'match_end') {
      const entries = Array.from(game.pendingActions.entries());
      for (const [seat, acts] of entries) {
        if (!game.pendingActions.has(seat)) continue;
        const pick =
          acts.find((a) => a.type === 'hu') ??
          acts.find((a) => a.type === 'flower') ??
          acts.find((a) => a.type === 'skip') ??
          acts.find((a) => a.type === 'discard') ??
          acts[0];
        game.submitAction(seat, pick);
        const curPhase: string = game.phase;
        if (curPhase === 'round_end' || curPhase === 'match_end') break;
      }
    }

    expect(game.completedRounds.length).toBe(1);
    const round = game.completedRounds[0];
    const frames = buildRoundReplayFrames(round);
    expect(frames.length).toBeGreaterThan(5);
    expect(frames[frames.length - 1].state.isEnd).toBe(true);

    // Verify snapshot generation in both hidden and wall-open (패산) modes
    const snapHidden = replayFrameToTableSnapshot(
      frames[0],
      round,
      game.players,
      'one_round',
      1,
      [0, 0, 0, 0],
      0,
      false,
    );
    expect(snapHidden.seats[0].hand).not.toBeNull();
    expect(snapHidden.seats[1].hand).toBeNull();

    const snapOpen = replayFrameToTableSnapshot(
      frames[0],
      round,
      game.players,
      'one_round',
      1,
      [0, 0, 0, 0],
      0,
      true,
    );
    expect(snapOpen.seats[1].hand).not.toBeNull();

    // Verify pre-decision state captures the exact hand BEFORE discarding so review bars match the chosen tile
    const firstPlayDecision = frames.find((f) => f.event.type === 'play' && f.decisionCtx !== null);
    expect(firstPlayDecision?.preState).toBeDefined();
    if (firstPlayDecision) {
      const s = firstPlayDecision.actorSeat;
      const preSnap = replayFrameToTableSnapshot(
        firstPlayDecision,
        round,
        game.players,
        'one_round',
        1,
        [0, 0, 0, 0],
        s,
        false,
        true,
      );
      const postSnap = replayFrameToTableSnapshot(
        firstPlayDecision,
        round,
        game.players,
        'one_round',
        1,
        [0, 0, 0, 0],
        s,
        false,
        false,
      );
      expect(preSnap.seats[s].hand!.length).toBe(postSnap.seats[s].hand!.length + 1);
      expect(preSnap.seats[s].hand).toContain(firstPlayDecision.event.tile);
    }

    const savedMatch: SavedMatchRecord = {
      id: 'test-match-1',
      savedAt: Date.now(),
      matchLength: 'one_round',
      players: game.players,
      finalScores: [...game.scores] as [number, number, number, number],
      rounds: game.completedRounds,
      botzoneJsonl: game.exportBotzoneJsonl(),
    };

    // Blocks all beginner/intermediate heuristic bots from AI review
    for (const badId of ['builtin-beginner', 'builtin-tactical', 'builtin-aggressive']) {
      expect(isHeuristicModelId(badId)).toBe(true);
      expect(isCoachAndReviewAllowedModelId(badId)).toBe(false);
      await expect(
        runMatchAiReview(savedMatch, mockNeuralProvider, badId, '기초 봇', 0),
      ).rejects.toThrow();
    }

    // Allows neural AI models (and custom uploaded neural models)
    expect(isCoachAndReviewAllowedModelId('mars-transformer-ppo')).toBe(true);
    expect(isCoachAndReviewAllowedModelId('kdens-s0')).toBe(true);
    expect(isCoachAndReviewAllowedModelId('custom:12345')).toBe(true);

    const review = await runMatchAiReview(
      savedMatch,
      mockNeuralProvider,
      'mars-transformer-ppo',
      'Mars Transformer PPO',
      0,
    );
    expect(review.totalDecisions).toBeGreaterThan(0);
    expect(review.top1Rate).toBeGreaterThanOrEqual(0);
    expect(review.top1Rate).toBeLessThanOrEqual(100);
    expect(review.avgProbGap).toBeDefined();
    expect(review.avgEvLoss).toBeUndefined();
    expect(['S+', 'S', 'A', 'B', 'C', 'D']).toContain(review.grade);

    // Ensure flat/zero-spread EV values never produce misleading "-0.00점" EV loss
    const flatEvProvider: McrAiDecisionProvider = {
      async chooseAction(_modelId, ctx) {
        const res = runHeuristicBot('builtin-tactical', ctx);
        return {
          ...res,
          candidates: res.candidates.map((c) => ({ ...c, ev: 1.5 })),
        };
      },
      dispose() {},
    };
    const flatReview = await runMatchAiReview(
      savedMatch,
      flatEvProvider,
      'mars-transformer-ppo',
      'Mars Transformer PPO',
      0,
    );
    expect(flatReview.avgEvLoss).toBeUndefined();
    expect(flatReview.decisions.every((d) => d.evLoss === undefined)).toBe(true);
  });

  it('refuses heuristic models as real-time AI coach in LocalMcrSession', async () => {
    const calledModels: string[] = [];
    const spyProvider: McrAiDecisionProvider = {
      async chooseAction(modelId, ctx) {
        calledModels.push(modelId);
        return runHeuristicBot('builtin-tactical', ctx);
      },
      dispose() {},
    };

    const session = new LocalMcrSession(
      {
        matchLength: 'one_round',
        players: [
          { playerIdx: 0, name: '나', isHuman: true, voiceId: 'zundamon' },
          { playerIdx: 1, name: 'AI1', isHuman: false, aiModelId: 'builtin-beginner', voiceId: 'kasukabe_tsumugi' },
          { playerIdx: 2, name: 'AI2', isHuman: false, aiModelId: 'builtin-tactical', voiceId: 'shikoku_metan' },
          { playerIdx: 3, name: 'AI3', isHuman: false, aiModelId: 'builtin-aggressive', voiceId: 'meimei_himari' },
        ],
        seed: 202602,
        autoFlowerForHuman: true,
        aiDelayMs: 0,
        aiPace: 'instant',
        coachModelId: 'builtin-tactical',
        showDealIn: false,
      },
      spyProvider,
    );

    await session.dispatch({ type: 'request_coach' });
    expect(session.getSnapshot().coachHints).toBeNull();
    session.setOptions({ coachModelId: 'builtin-beginner' });
    await session.dispatch({ type: 'request_coach' });
    expect(session.getSnapshot().coachHints).toBeNull();
    session.dispose();
  });

  it('auto-replaces mid-round flower tiles drawn for human after AI discards', async () => {
    const aiProvider: McrAiDecisionProvider = {
      async chooseAction(_modelId, ctx) {
        // Always discard or skip cleanly
        const pick =
          ctx.legalActions.find((a) => a.type === 'skip') ??
          ctx.legalActions.find((a) => a.type === 'discard') ??
          ctx.legalActions[0];
        return {
          chosen: pick,
          candidates: [{ action: pick, label: pick.type, prob: 1 }],
          latencyMs: 0,
          engineLabel: 'test',
        };
      },
      dispose() {},
    };

    // Build a deterministic 144-tile deck where:
    // - first 53 dealt tiles contain NO flowers (all standard tiles)
    // - wall[53..55] are S/W/N draws (standard), wall[56] is Flower F0 (34) drawn by human on turn 2!
    const deck: number[] = [];
    for (let t = 0; t < 34; t++) {
      for (let k = 0; k < 4; k++) deck.push(t);
    }
    // Insert flowers at wall[56] and wall[57] and remaining 6 at the tail
    const flowers = [34, 35, 36, 37, 38, 39, 40, 41];
    const customWall = [...deck.slice(0, 56), flowers[0], ...deck.slice(56), ...flowers.slice(1)];

    const players = [
      { playerIdx: 0, name: '나', isHuman: true, voiceId: 'zundamon' },
      { playerIdx: 1, name: 'AI1', isHuman: false, aiModelId: 'builtin-beginner', voiceId: 'kasukabe_tsumugi' },
      { playerIdx: 2, name: 'AI2', isHuman: false, aiModelId: 'builtin-tactical', voiceId: 'shikoku_metan' },
      { playerIdx: 3, name: 'AI3', isHuman: false, aiModelId: 'builtin-aggressive', voiceId: 'meimei_himari' },
    ];
    const engine = new McrGameEngine({ matchLength: 'one_round', players, seed: 101 });
    engine.startRound(0, customWall);

    const session = new LocalMcrSession(
      {
        matchLength: 'one_round',
        players,
        autoFlowerForHuman: true,
        aiDelayMs: 0,
        aiPace: 'instant',
        coachModelId: null,
        showDealIn: false,
      },
      aiProvider,
      { initialEngine: engine },
    );

    // Human discards first tile -> S, W, N play -> human draws F0 -> MUST auto-replace flower!
    const firstDiscard = session.getSnapshot().viewerLegalActions.find((a) => a.type === 'discard')!;
    await session.dispatch({ type: 'action', action: firstDiscard });

    // Wait one microtask/tick for async pump
    await new Promise((r) => setTimeout(r, 20));
    const snap = session.getSnapshot();
    expect(snap.seats[snap.viewerSeat].flowers.length).toBeGreaterThanOrEqual(1);
    expect(snap.viewerLegalActions.some((a) => a.type === 'flower')).toBe(false);
    expect(snap.viewerLegalActions.some((a) => a.type === 'discard')).toBe(true);
    session.dispose();
  });

  it('serializes and restores mid-match McrGameEngine on the exact same turn and scores', () => {
    const engine = new McrGameEngine({ matchLength: 'east', seed: 202609 });
    // Advance 12 actions into the round
    let steps = 0;
    while (steps < 12 && engine.phase !== 'round_end' && engine.phase !== 'match_end') {
      for (const [seat, acts] of Array.from(engine.pendingActions.entries())) {
        if (!engine.pendingActions.has(seat)) continue;
        const pick =
          acts.find((a) => a.type === 'flower') ??
          acts.find((a) => a.type === 'skip') ??
          acts.find((a) => a.type === 'discard') ??
          acts[0];
        engine.submitAction(seat, pick);
        steps++;
        break;
      }
    }

    const serialized = engine.serializeState();
    const restored = McrGameEngine.fromSerialized(JSON.parse(JSON.stringify(serialized)));

    expect(restored.roundIndex).toBe(engine.roundIndex);
    expect(restored.phase).toBe(engine.phase);
    expect(restored.currentSeat).toBe(engine.currentSeat);
    expect(restored.wallRemaining).toBe(engine.wallRemaining);
    expect(restored.scores).toEqual(engine.scores);
    expect(restored.seats.map((s) => s.hand)).toEqual(engine.seats.map((s) => s.hand));
    expect(restored.seats.map((s) => s.river)).toEqual(engine.seats.map((s) => s.river));
    expect(restored.pendingActions.size).toBe(engine.pendingActions.size);
  });
});
