/**
 * Exact 1:1 TypeScript port of `Mars-Dingdang/Botzone-Chinese-Standard-Mahjong`
 * (`mahjong_agent/features/token_encoder.py` + `mahjong_agent/engine/actions.py`).
 *
 * Produces Feature V2 public tokens + candidate action tokens for the ONNX-exported
 * `TokenTransformer` (both BC and PPO checkpoints):
 *   features          : Float32Array [1, 256, 12]
 *   feature_mask      : Float32Array [1, 256]
 *   actions           : Float32Array [1, A, 4, 12]
 *   action_mask       : Float32Array [1, A]
 *   action_token_mask : Float32Array [1, A, 4]
 *
 * CRITICAL UPSTREAM INVARIANT (`token_encoder.py::_token`):
 *   Every discrete categorical field (`tile`, `player`, `action`) is shifted by `+1`
 *   so that `0` is strictly reserved for padding / unknown (`-1 + 1 = 0`).
 *   `TokenTransformer.forward` specifically runs `actions[:, :, 0, 3].long().sub(1).clamp(0, 6)`.
 */

import type { McrLegalAction, MeldType } from '../../mcr/mcrGame.ts';
import { isFlowerTile, tileIdToBotzoneIdx } from '../../mcr/tiles.ts';
import type { AiDecisionContext } from '../../session/types.ts';

export const MARS_TOKEN_SIZE = 12;
export const MARS_MAX_STATE_TOKENS = 256;
export const MARS_MAX_ACTION_TOKENS = 4;

// Token kind IDs matching Mars-Dingdang token_encoder.py (0 = padding)
const TOKEN_GLOBAL = 1;
const TOKEN_HAND = 2;
const TOKEN_DISCARD = 3;
const TOKEN_MELD = 4;
const TOKEN_EVENT = 5;
const TOKEN_UNSEEN = 6;
const TOKEN_ACTION = 7;

// Exact ActionType IntEnum from mahjong_agent/engine/actions.py
const MARS_ACTION_TYPE = {
  PASS: 0,
  PLAY: 1,
  CHI: 2,
  PENG: 3,
  GANG: 4,
  BUGANG: 5,
  HU: 6,
} as const;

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

// Meld.kind in upstream actions.py / protocol.py / env.py uses ActionType directly
// (BUGANG upgrades an existing PENG meld to ActionType.GANG).
const MELD_KIND_ID: Record<MeldType, number> = {
  chi: MARS_ACTION_TYPE.CHI,
  pon: MARS_ACTION_TYPE.PENG,
  daiminkan: MARS_ACTION_TYPE.GANG,
  ankan: MARS_ACTION_TYPE.GANG,
  shominkan: MARS_ACTION_TYPE.GANG,
};

const ACTION_KIND_MAP: Record<string, number> = {
  skip: MARS_ACTION_TYPE.PASS,
  discard: MARS_ACTION_TYPE.PLAY,
  chi: MARS_ACTION_TYPE.CHI,
  pon: MARS_ACTION_TYPE.PENG,
  daiminkan: MARS_ACTION_TYPE.GANG,
  ankan: MARS_ACTION_TYPE.GANG,
  shominkan: MARS_ACTION_TYPE.BUGANG,
  hu: MARS_ACTION_TYPE.HU,
};

/** Exact port of `token_encoder.py::_token`: shifts tile, player, action by +1 (0 = padding/none). */
function makeToken(
  kind: number,
  tile = -1,
  player = -1,
  action = -1,
  order = 0,
  flags = 0,
  value = 0,
  extra = 0,
): number[] {
  return [
    kind,
    tile + 1,
    player + 1,
    action + 1,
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

export interface MarsExpandedAction {
  /** Index into `legalActions` */
  legalActionIndex: number;
  /** Original McrLegalAction */
  legalAction: McrLegalAction;
  /** Planned follow-up discard TileId (0..33) for expanded joint CHI / PON actions */
  followUpDiscardTile?: number;
}

export interface MarsTokenV2Encoded {
  features: Float32Array;       // [1, 256, 12]
  featureMask: Float32Array;    // [1, 256]
  actions: Float32Array;        // [1, A, 4, 12] where A = expandedActions.length
  actionMask: Float32Array;     // [1, A]
  actionTokenMask: Float32Array;// [1, A, 4]
  legalActions: McrLegalAction[];
  expandedActions: MarsExpandedAction[];
}

export function encodeMarsTokenV2(ctx: AiDecisionContext): MarsTokenV2Encoded {
  const observer = ctx.seat;
  const tokens: number[][] = [];

  const isTurn = ctx.phase === 'turn';
  const isClaim = ctx.phase === 'claim' || ctx.phase === 'robbing_kong';
  const isRobbing = ctx.phase === 'robbing_kong';

  // phase: ack=0, draw=1, discard=2, claim=3, terminal=4
  const phaseId = isTurn ? 2 : isClaim ? 3 : 0;
  // flags bit field: bit0=wall_last, bit1=about_kong, bit2=claim_hu_only
  const flags =
    (ctx.wallRemaining === 0 ? 1 : 0) |
    (isRobbing ? 2 | 4 : 0);

  // Upstream env.py & protocol.py clear last_discard on draw/discard phase!
  const lastBz =
    isClaim && ctx.lastDiscardedTile !== null && !isFlowerTile(ctx.lastDiscardedTile)
      ? tileIdToBotzoneIdx(ctx.lastDiscardedTile)
      : -1;
  // Upstream env.py sets current_player = active decision-maker (observer) in both discard and claim phases.
  const curPlayerAbs = observer;

  // 1. Primary Global token
  tokens.push(
    makeToken(
      TOKEN_GLOBAL,
      lastBz,
      relativeSeat(curPlayerAbs, observer),
      phaseId,
      0,
      flags,
      ctx.wallRemaining / 84.0,
      relativeSeat(ctx.roundWind, observer) / 3.0,
    ),
  );

  // 2. Concealed hand tokens (player=0 -> encoded as 1)
  const handTiles = ctx.hand.filter((t) => !isFlowerTile(t));
  const handBz = handTiles
    .map((t) => tileIdToBotzoneIdx(t))
    .sort((a, b) => a - b);
  handBz.forEach((bz, order) => {
    tokens.push(makeToken(TOKEN_HAND, bz, 0, -1, order));
  });

  // 3. Discards per relative seat (player=rel -> encoded as 1..4)
  for (let rel = 0; rel < 4; rel++) {
    const abs = (observer + rel) % 4;
    ctx.rivers[abs].forEach((r, order) => {
      if (isFlowerTile(r.tile)) return;
      tokens.push(
        makeToken(TOKEN_DISCARD, tileIdToBotzoneIdx(r.tile), rel, -1, order, r.claimed ? 1 : 0),
      );
    });
  }

  // 4. Melds per relative seat (action=ActionType kind -> encoded as kind+1)
  for (let rel = 0; rel < 4; rel++) {
    const abs = (observer + rel) % 4;
    ctx.melds[abs].forEach((m, order) => {
      const mKind = MELD_KIND_ID[m.type] ?? MARS_ACTION_TYPE.PENG;
      m.tiles.forEach((t, tOrder) => {
        const bz = t >= 0 && !isFlowerTile(t) ? tileIdToBotzoneIdx(t) : -1;
        tokens.push(
          makeToken(
            TOKEN_MELD,
            bz,
            rel,
            mKind,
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

  // 6. Unseen tile counts (34) — player=-1 (0), action=-1 (0)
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
    tokens.push(makeToken(TOKEN_UNSEEN, bz, -1, -1, 0, 0, Math.max(0, 4 - visBz[bz]) / 4.0));
  }

  // 7. Four per-player global summary tokens (concealed count / 14 & approx wall share / 21)
  const wallPerPlayer = ctx.wallRemaining / 4.0;
  for (let rel = 0; rel < 4; rel++) {
    const abs = (observer + rel) % 4;
    const meldGroups = ctx.melds[abs].length;
    let concealed = Math.max(0, 13 - meldGroups * 3);
    if (abs === curPlayerAbs && phaseId === 2) concealed += 1;
    tokens.push(
      makeToken(
        TOKEN_GLOBAL,
        -1,
        rel,
        -1,
        0,
        0,
        concealed / 14.0,
        wallPerPlayer / 21.0,
      ),
    );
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

  // Encode candidate actions [1, A, 4, 12] — exact port of upstream `strict_legal_actions` + `encode_action_v2`.
  // CRITICAL: Upstream Mars-Dingdang trains CHI and PENG as joint (claim + follow-up discard) actions
  // with `extra = (discard_bz + 1) / 34.0` (action_encoder col 7 has 15x larger weight norm than other cols).
  const legal = ctx.legalActions.filter((a) => a.type !== 'flower');
  interface InternalExpanded extends MarsExpandedAction {
    kind: number;
    mainTileBz: number;
    seqTilesBz: number[];
    discardBz: number; // -1 if none
  }
  const expandedInternal: InternalExpanded[] = [];

  legal.forEach((act, legalActionIndex) => {
    const kind = ACTION_KIND_MAP[act.type] ?? MARS_ACTION_TYPE.PASS;

    if (act.type === 'pon' && act.tile !== undefined && !isFlowerTile(act.tile)) {
      const rem = [...handTiles];
      let removed = 0;
      for (let k = rem.length - 1; k >= 0 && removed < 2; k--) {
        if (rem[k] === act.tile) {
          rem.splice(k, 1);
          removed++;
        }
      }
      const uniqueRem = Array.from(new Set(rem)).sort(
        (a, b) => tileIdToBotzoneIdx(a) - tileIdToBotzoneIdx(b),
      );
      const mainTileBz = tileIdToBotzoneIdx(act.tile);
      if (uniqueRem.length > 0) {
        for (const dTile of uniqueRem) {
          expandedInternal.push({
            legalActionIndex,
            legalAction: act,
            followUpDiscardTile: dTile,
            kind,
            mainTileBz,
            seqTilesBz: [mainTileBz],
            discardBz: tileIdToBotzoneIdx(dTile),
          });
        }
      } else {
        expandedInternal.push({
          legalActionIndex,
          legalAction: act,
          kind,
          mainTileBz,
          seqTilesBz: [mainTileBz],
          discardBz: -1,
        });
      }
      return;
    }

    if (act.type === 'chi' && act.consume && act.tile !== undefined && !isFlowerTile(act.tile)) {
      const rem = [...handTiles];
      for (const cTile of act.consume) {
        const idx = rem.indexOf(cTile);
        if (idx >= 0) rem.splice(idx, 1);
      }
      const uniqueRem = Array.from(new Set(rem)).sort(
        (a, b) => tileIdToBotzoneIdx(a) - tileIdToBotzoneIdx(b),
      );
      const mainTileBz = tileIdToBotzoneIdx(act.tile);
      const sortedSeq = [act.tile, act.consume[0], act.consume[1]]
        .filter((t) => !isFlowerTile(t))
        .map((t) => tileIdToBotzoneIdx(t))
        .sort((a, b) => a - b);
      if (uniqueRem.length > 0) {
        for (const dTile of uniqueRem) {
          expandedInternal.push({
            legalActionIndex,
            legalAction: act,
            followUpDiscardTile: dTile,
            kind,
            mainTileBz,
            seqTilesBz: sortedSeq,
            discardBz: tileIdToBotzoneIdx(dTile),
          });
        }
      } else {
        expandedInternal.push({
          legalActionIndex,
          legalAction: act,
          kind,
          mainTileBz,
          seqTilesBz: sortedSeq,
          discardBz: -1,
        });
      }
      return;
    }

    let mainTileBz = -1;
    const seqTilesBz: number[] = [];
    if (
      act.type !== 'hu' &&
      act.type !== 'skip' &&
      act.tile !== undefined &&
      !isFlowerTile(act.tile)
    ) {
      mainTileBz = tileIdToBotzoneIdx(act.tile);
      seqTilesBz.push(mainTileBz);
    }
    expandedInternal.push({
      legalActionIndex,
      legalAction: act,
      kind,
      mainTileBz,
      seqTilesBz,
      discardBz: -1,
    });
  });

  const A = Math.max(1, expandedInternal.length);
  const actions = new Float32Array(A * MARS_MAX_ACTION_TOKENS * MARS_TOKEN_SIZE);
  const actionMask = new Float32Array(A);
  const actionTokenMask = new Float32Array(A * MARS_MAX_ACTION_TOKENS);

  expandedInternal.forEach((ea, aIdx) => {
    actionMask[aIdx] = 1;
    const isHu = ea.kind === MARS_ACTION_TYPE.HU ? 1 : 0;
    const extra = (ea.discardBz + 1) / 34.0;

    // Token 0: action summary header (`extra = (discard + 1) / 34.0`, `flags = 1` if HU)
    const tokList: number[][] = [
      makeToken(TOKEN_ACTION, ea.mainTileBz, -1, ea.kind, 0, isHu, 0, extra),
    ];
    // Tokens 1..3: expanded action tiles (order = 1, 2, 3)
    for (let k = 0; k < Math.min(3, ea.seqTilesBz.length); k++) {
      tokList.push(makeToken(TOKEN_ACTION, ea.seqTilesBz[k], -1, ea.kind, k + 1));
    }

    const tc = Math.min(tokList.length, MARS_MAX_ACTION_TOKENS);
    for (let ti = 0; ti < tc; ti++) {
      actionTokenMask[aIdx * MARS_MAX_ACTION_TOKENS + ti] = 1;
      const base = (aIdx * MARS_MAX_ACTION_TOKENS + ti) * MARS_TOKEN_SIZE;
      for (let j = 0; j < MARS_TOKEN_SIZE; j++) actions[base + j] = tokList[ti][j];
    }
  });

  const expandedActions: MarsExpandedAction[] = expandedInternal.map((ea) => ({
    legalActionIndex: ea.legalActionIndex,
    legalAction: ea.legalAction,
    followUpDiscardTile: ea.followUpDiscardTile,
  }));

  return {
    features,
    featureMask,
    actions,
    actionMask,
    actionTokenMask,
    legalActions: legal,
    expandedActions,
  };
}
