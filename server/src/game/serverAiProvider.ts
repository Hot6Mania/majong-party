/**
 * Server-Side AI Provider for 작연(雀宴) Online Matches.
 * Used ONLY for:
 *  - Friend rooms where the host fills empty seats with AI
 *  - Ranked matches where queued players unanimously consent to AI fill after 2 minutes (120s)
 *
 * Uses pure-TS `chooseHeuristicAction` with zero-latency fallback so rooms never stall.
 * Optionally supports server-side `onnxruntime-node` if installed in production.
 */

import { runHeuristicBot } from '../../../src/ai/engines/heuristicBot.ts';
import type { McrGameEngine, McrLegalAction } from '../../../src/mcr/mcrGame.ts';
import type { AiDecisionContext } from '../../../src/session/types.ts';

export interface ServerAiChooser {
  chooseAction(modelId: string, engine: McrGameEngine, seat: number): Promise<McrLegalAction>;
}

export function buildServerAiContext(engine: McrGameEngine, seat: number): AiDecisionContext {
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

export class DefaultServerAiProvider implements ServerAiChooser {
  async chooseAction(modelId: string, engine: McrGameEngine, seat: number): Promise<McrLegalAction> {
    const legal = engine.pendingActions.get(seat) ?? [];
    if (legal.length === 0) {
      throw new Error(`No legal actions for AI seat ${seat}`);
    }
    if (legal.length === 1) return legal[0];

    const ctx = buildServerAiContext(engine, seat);
    const normalizedModel =
      modelId === 'builtin-beginner' || modelId === 'builtin-aggressive' || modelId === 'builtin-tactical'
        ? modelId
        : 'builtin-tactical';
    const out = runHeuristicBot(normalizedModel, ctx);
    return out.chosen;
  }
}
