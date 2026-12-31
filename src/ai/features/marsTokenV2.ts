/**
 * TypeScript port of `Mars-Dingdang/Botzone-Chinese-Standard-Mahjong/mahjong_agent/features/token_encoder.py`.
 *
 * Produces Feature V2 public tokens + candidate action tokens for the ONNX-exported
 * `TokenTransformer` (both BC and PPO checkpoints):
 *   features          : Float32Array [1, 256, 12]
 *   feature_mask      : Float32Array [1, 256]
 *   actions           : Float32Array [1, A, 4, 12]
 *   action_mask       : Float32Array [1, A]
 *   action_token_mask : Float32Array [1, A, 4]
 */

import type { McrLegalAction, MeldType } from '../../mcr/mcrGame.ts';
import { isFlowerTile, tileIdToBotzoneIdx } from '../../mcr/tiles.ts';
import type { AiDecisionContext } from '../../session/types.ts';

export const MARS_TOKEN_SIZE = 12;
export const MARS_MAX_STATE_TOKENS = 256;
export const MARS_MAX_ACTION_TOKENS = 4;

// Token kind IDs matching Mars-Dingdang token_encoder.py
const TOKEN_GLOBAL = 1;
const TOKEN_HAND = 2;
const TOKEN_DISCARD = 3;
const TOKEN_MELD = 4;
const TOKEN_EVENT = 5;
const TOKEN_UNSEEN = 6;
const TOKEN_ACTION = 7;

const EVENT_IDS: Record<string, number> = {
  draw: 1,
  play: 2,
  chi: 3,
  pon: 4,
  daiminkan: 5,
  ankan: 6,
  shominkan: 7,
  hu: 8,
  flower: 9,
};

const MELD_KIND_ID: Record<MeldType, number> = {
  chi: 1,
  pon: 2,
  daiminkan: 3,
  ankan: 4,
  shominkan: 5,
};

const ACTION_FAMILY_ID: Record<string, number> = {
  skip: 0,
  hu: 1,
  discard: 2,
  chi: 3,
  pon: 4,
  daiminkan: 5,
  ankan: 6,
  shominkan: 6,
};

function makeToken(
  kind: number,
  tile = -1,
  player = 0,
  action = 0,
  order = 0,
  flags = 0,
  value = 0,
  extra = 0,
): number[] {
  return [
    kind,
    tile >= 0 ? tile + 1 : 0, // shifted by +1 so 0 = none, 1..34 = tile
    player,
    action,
    order / 128.0,
    flags,
    value,
    extra,
    0,
    0,
    0,
    0,
  ];
}

function relativeSeat(target: number, observer: number): number {
  return (target - observer + 4) % 4;
}

export interface MarsTokenV2Encoded {
  features: Float32Array;       // [1, 256, 12]
  featureMask: Float32Array;    // [1, 256]
  actions: Float32Array;        // [1, A, 4, 12]
  actionMask: Float32Array;     // [1, A]
  actionTokenMask: Float32Array;// [1, A, 4]
  legalActions: McrLegalAction[];
}

export function encodeMarsTokenV2(ctx: AiDecisionContext): MarsTokenV2Encoded {
  const observer = ctx.seat;
  const tokens: number[][] = [];

  const phaseId = ctx.phase === 'turn' ? 2 : ctx.phase === 'claim' || ctx.phase === 'robbing_kong' ? 3 : 0;
  const flags =
    (ctx.wallRemaining === 0 ? 1 : 0) |
    (ctx.phase === 'robbing_kong' ? 4 : 0);

  const lastBz =
    ctx.lastDiscardedTile !== null && !isFlowerTile(ctx.lastDiscardedTile)
      ? tileIdToBotzoneIdx(ctx.lastDiscardedTile)
      : -1;

  // 1. Global token
  tokens.push(
    makeToken(
      TOKEN_GLOBAL,
      lastBz,
      relativeSeat(ctx.lastDiscarder ?? observer, observer),
      phaseId,
      0,
      flags,
      ctx.wallRemaining / 84.0,
      relativeSeat(ctx.roundWind, observer) / 3.0,
    ),
  );

  // 2. Concealed hand tokens
  const handBz = ctx.hand
    .filter((t) => !isFlowerTile(t))
    .map((t) => tileIdToBotzoneIdx(t))
    .sort((a, b) => a - b);
  handBz.forEach((bz, order) => {
    tokens.push(makeToken(TOKEN_HAND, bz, 0, 0, order));
  });

  // 3. Discards per relative seat
  for (let rel = 0; rel < 4; rel++) {
    const abs = (observer + rel) % 4;
    ctx.rivers[abs].forEach((r, order) => {
      if (isFlowerTile(r.tile)) return;
      tokens.push(
        makeToken(TOKEN_DISCARD, tileIdToBotzoneIdx(r.tile), rel, 0, order, r.claimed ? 1 : 0),
      );
    });
  }

  // 4. Melds per relative seat
  for (let rel = 0; rel < 4; rel++) {
    const abs = (observer + rel) % 4;
    ctx.melds[abs].forEach((m, order) => {
      m.tiles.forEach((t, tOrder) => {
        const bz = t >= 0 && !isFlowerTile(t) ? tileIdToBotzoneIdx(t) : -1;
        tokens.push(
          makeToken(
            TOKEN_MELD,
            bz,
            rel,
            MELD_KIND_ID[m.type] ?? 0,
            order,
            relativeSeat(m.fromSeat, observer),
            0,
            tOrder / 4.0,
          ),
        );
      });
    });
  }

  // 5. Recent 64 public events
  const recent = ctx.roundEvents.slice(-64);
  recent.forEach((ev, order) => {
    const bz = ev.tile !== undefined && !isFlowerTile(ev.tile) ? tileIdToBotzoneIdx(ev.tile) : -1;
    tokens.push(
      makeToken(
        TOKEN_EVENT,
        bz,
        relativeSeat(ev.seat, observer),
        EVENT_IDS[ev.type] ?? 0,
        order,
      ),
    );
  });

  // 6. Unseen tile counts (34)
  const visBz = new Int8Array(34);
  for (const bz of handBz) visBz[bz]++;
  for (let s = 0; s < 4; s++) {
    for (const r of ctx.rivers[s]) {
      if (!r.claimed && !isFlowerTile(r.tile)) visBz[tileIdToBotzoneIdx(r.tile)]++;
    }
    for (const m of ctx.melds[s]) {
      for (const t of m.tiles) {
        if (t >= 0 && !isFlowerTile(t)) visBz[tileIdToBotzoneIdx(t)]++;
      }
    }
  }
  for (let bz = 0; bz < 34; bz++) {
    tokens.push(makeToken(TOKEN_UNSEEN, bz, 0, 0, 0, 0, Math.max(0, 4 - visBz[bz]) / 4.0));
  }

  // Pad/truncate state tokens to [1, 256, 12]
  const features = new Float32Array(MARS_MAX_STATE_TOKENS * MARS_TOKEN_SIZE);
  const featureMask = new Float32Array(MARS_MAX_STATE_TOKENS);
  const count = Math.min(tokens.length, MARS_MAX_STATE_TOKENS);
  for (let i = 0; i < count; i++) {
    featureMask[i] = 1;
    const tok = tokens[i];
    const base = i * MARS_TOKEN_SIZE;
    for (let j = 0; j < MARS_TOKEN_SIZE; j++) features[base + j] = tok[j];
  }

  // Encode candidate actions [1, A, 4, 12]
  const legal = ctx.legalActions.filter((a) => a.type !== 'flower');
  const A = Math.max(1, legal.length);
  const actions = new Float32Array(A * MARS_MAX_ACTION_TOKENS * MARS_TOKEN_SIZE);
  const actionMask = new Float32Array(A);
  const actionTokenMask = new Float32Array(A * MARS_MAX_ACTION_TOKENS);

  legal.forEach((act, aIdx) => {
    actionMask[aIdx] = 1;
    const fam = ACTION_FAMILY_ID[act.type] ?? 0;
    const actTiles: number[] = [];
    if (act.type === 'chi' && act.consume && act.tile !== undefined) {
      actTiles.push(act.tile, act.consume[0], act.consume[1]);
    } else if (act.tile !== undefined && !isFlowerTile(act.tile)) {
      actTiles.push(act.tile);
    }

    const tokList: number[][] = [];
    if (actTiles.length === 0) {
      tokList.push(makeToken(TOKEN_ACTION, -1, 0, fam, 0));
    } else {
      actTiles.forEach((t, ord) => {
        tokList.push(makeToken(TOKEN_ACTION, tileIdToBotzoneIdx(t), 0, fam, ord));
      });
    }

    const tc = Math.min(tokList.length, MARS_MAX_ACTION_TOKENS);
    for (let ti = 0; ti < tc; ti++) {
      actionTokenMask[aIdx * MARS_MAX_ACTION_TOKENS + ti] = 1;
      const base = (aIdx * MARS_MAX_ACTION_TOKENS + ti) * MARS_TOKEN_SIZE;
      for (let j = 0; j < MARS_TOKEN_SIZE; j++) actions[base + j] = tokList[ti][j];
    }
  });

  return {
    features,
    featureMask,
    actions,
    actionMask,
    actionTokenMask,
    legalActions: legal,
  };
}
