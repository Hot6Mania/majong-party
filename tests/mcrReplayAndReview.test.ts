import { describe, expect, it } from 'vitest';
import { runHeuristicBot } from '../src/ai/engines/heuristicBot.ts';
import { McrGameEngine } from '../src/mcr/mcrGame.ts';
import { runMatchAiReview } from '../src/replay/mcrAiReview.ts';
import { buildRoundReplayFrames, replayFrameToTableSnapshot } from '../src/replay/mcrReplay.ts';
import type { McrAiDecisionProvider } from '../src/session/types.ts';
import type { SavedMatchRecord } from '../src/storage/matchHistory.ts';

const heuristicProvider: McrAiDecisionProvider = {
  async chooseAction(modelId, ctx) {
    return runHeuristicBot(modelId, ctx);
  },
  dispose() {},
};

describe('Paipu Replay & On-Device MCR AI Review', () => {
  it('reconstructs every move of a completed round and runs full AI review cleanly', async () => {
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

    const savedMatch: SavedMatchRecord = {
      id: 'test-match-1',
      savedAt: Date.now(),
      matchLength: 'one_round',
      players: game.players,
      finalScores: [...game.scores] as [number, number, number, number],
      rounds: game.completedRounds,
      botzoneJsonl: game.exportBotzoneJsonl(),
    };

    const review = await runMatchAiReview(
      savedMatch,
      heuristicProvider,
      'builtin-tactical',
      '연회 전술 봇',
      0,
    );
    expect(review.totalDecisions).toBeGreaterThan(0);
    expect(review.top1Rate).toBeGreaterThanOrEqual(0);
    expect(review.top1Rate).toBeLessThanOrEqual(100);
    expect(['S+', 'S', 'A', 'B', 'C', 'D']).toContain(review.grade);
  });
});
