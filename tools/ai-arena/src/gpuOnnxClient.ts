/**
 * High-Throughput Binary Unix-Socket Client for `gpuBatchServer.py`.
 *
 * Uses the EXACT same pure-TS feature encoders (`caiest38`, `arthals60`, `hzl96`,
 * `kdensFold`, `action235`) as `NodeOnnxPool`, while delegating batched ONNX forward
 * passes over a persistent Unix domain socket to the RTX GPU batch server.
 *
 * Supports concurrent in-flight games via per-game isolated round state (`RoundPolicyState`).
 */

import net from 'node:net';
import { performance } from 'node:perf_hooks';

import { logitsToRankedCandidates } from '../../../src/ai/features/action235.ts';
import { encodeArthals60 } from '../../../src/ai/features/arthals60.ts';
import { encodeCaiest38 } from '../../../src/ai/features/caiest38.ts';
import { encodeHzl96 } from '../../../src/ai/features/hzl96.ts';
import { evaluateKdensFoldPolicy } from '../../../src/ai/features/kdensFold.ts';
import type { McrLegalAction } from '../../../src/mcr/mcrGame.ts';
import type { AiDecisionContext } from '../../../src/session/types.ts';
import type { NodeDecisionResult } from './nodeOnnxPool.ts';
import { ARENA_MODEL_MAP, type ArenaModelSpec } from './types.ts';

/** Must match MODEL_ID_TABLE in gpuBatchServer.py 1:1. */
export const GPU_MODEL_IDX: Record<string, number> = {
  'kdens-s0': 0,
  'kd10-s8': 3,
  'hzl-rlv6-m250': 4,
  'arthals-resnet20': 5,
  'aug-bc-s0': 6,
  'rl-league-l7b': 7,
  'kdens3-master': 8,
  'kdens3-fold': 8,
};

const REQ_META_BYTES = 20;
const RESP_BYTES = 8 + 235 * 4; // 948 bytes

export interface RoundPolicyState {
  kdensFoldLatch: Map<string, { folded: boolean; lastEventsLen: number }>;
}

export function createRoundPolicyState(): RoundPolicyState {
  return { kdensFoldLatch: new Map() };
}

interface PendingRpc {
  resolve: (logits: Float32Array) => void;
  reject: (err: Error) => void;
}

export class GpuOnnxClient {
  private readonly socketPath: string;
  private socket: net.Socket | null = null;
  private nextReqId = 1;
  private readonly pending = new Map<number, PendingRpc>();
  private readBuf: Buffer = Buffer.alloc(0);

  constructor(socketPath: string) {
    this.socketPath = socketPath;
  }

  async connect(): Promise<void> {
    if (this.socket && !this.socket.destroyed) return;
    await new Promise<void>((resolve, reject) => {
      const sock = net.createConnection(this.socketPath);
      sock.setNoDelay(true);

      const onErr = (err: Error) => {
        sock.off('connect', onConn);
        reject(err);
      };
      const onConn = () => {
        sock.off('error', onErr);
        this.socket = sock;
        this.attachListeners(sock);
        resolve();
      };
      sock.once('error', onErr);
      sock.once('connect', onConn);
    });
  }

  private attachListeners(sock: net.Socket): void {
    sock.on('data', (chunk: Buffer) => {
      this.readBuf = this.readBuf.length === 0 ? chunk : Buffer.concat([this.readBuf, chunk]);
      while (this.readBuf.length >= RESP_BYTES) {
        const reqId = this.readBuf.readUInt32LE(0);
        const status = this.readBuf.readUInt32LE(4);
        const logits = new Float32Array(235);
        for (let i = 0; i < 235; i++) {
          logits[i] = this.readBuf.readFloatLE(8 + i * 4);
        }
        this.readBuf = this.readBuf.subarray(RESP_BYTES);
        const p = this.pending.get(reqId);
        if (p) {
          this.pending.delete(reqId);
          if (status === 0) p.resolve(logits);
          else p.reject(new Error(`GPU server inference error (status=${status}, reqId=${reqId})`));
        }
      }
    });

    sock.on('error', (err) => {
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    });

    sock.on('close', () => {
      for (const p of this.pending.values()) p.reject(new Error('GPU server socket closed'));
      this.pending.clear();
    });
  }

  close(): void {
    if (this.socket && !this.socket.destroyed) {
      this.socket.destroy();
    }
    this.socket = null;
  }

  private callRpc(
    modelIdx: number,
    obs: Float32Array,
    vec: Float32Array | null,
    mask: Float32Array,
  ): Promise<Float32Array> {
    if (!this.socket || this.socket.destroyed) {
      return Promise.reject(new Error('GPU socket is not connected'));
    }
    const reqId = this.nextReqId++;
    if (this.nextReqId > 0x7fffffff) this.nextReqId = 1;

    const obsN = obs.length;
    const vecN = vec ? vec.length : 0;
    const maskN = mask.length;
    const payloadBytes = REQ_META_BYTES + (obsN + vecN + maskN) * 4;
    const frame = Buffer.allocUnsafe(4 + payloadBytes);

    frame.writeUInt32LE(payloadBytes, 0);
    frame.writeUInt32LE(reqId, 4);
    frame.writeUInt16LE(modelIdx, 8);
    frame.writeUInt16LE(0, 10);
    frame.writeUInt32LE(obsN, 12);
    frame.writeUInt32LE(vecN, 16);
    frame.writeUInt32LE(maskN, 20);

    let off = 24;
    Buffer.from(obs.buffer, obs.byteOffset, obs.byteLength).copy(frame, off);
    off += obs.byteLength;
    if (vec && vecN > 0) {
      Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength).copy(frame, off);
      off += vec.byteLength;
    }
    Buffer.from(mask.buffer, mask.byteOffset, mask.byteLength).copy(frame, off);

    return new Promise<Float32Array>((resolve, reject) => {
      this.pending.set(reqId, { resolve, reject });
      this.socket!.write(frame);
    });
  }

  async chooseAction(
    modelId: string,
    ctx: AiDecisionContext,
    roundState: RoundPolicyState,
  ): Promise<NodeDecisionResult> {
    const legal = ctx.legalActions;
    if (legal.length === 0) {
      throw new Error(`No legal actions for seat ${ctx.seat}`);
    }
    if (legal.length === 1) return { chosen: legal[0], inferMs: 0, usedModel: false };
    const flowerAct = legal.find((a) => a.type === 'flower');
    if (flowerAct) return { chosen: flowerAct, inferMs: 0, usedModel: false };
    // Always Hu immediately when legal (matches liveMcrAiPool & NodeOnnxPool)
    const hu = legal.find((a) => a.type === 'hu');
    if (hu) return { chosen: hu, inferMs: 0, usedModel: false };

    const spec: ArenaModelSpec | undefined = ARENA_MODEL_MAP.get(modelId);
    if (!spec) throw new Error(`Unknown arena model: ${modelId}`);
    const modelIdx = GPU_MODEL_IDX[modelId];
    if (modelIdx === undefined) {
      throw new Error(`Model ${modelId} is not supported by GPU batch server`);
    }

    const t0 = performance.now();
    let chosen: McrLegalAction;

    if (spec.engine === 'resfused38' || spec.engine === 'resfused38_fold') {
      if (spec.engine === 'resfused38_fold') {
        const foldKey = `${spec.id}::${ctx.seat}`;
        const prev = roundState.kdensFoldLatch.get(foldKey);
        const curEvents = ctx.roundEvents.length;
        const wasFolded = prev && curEvents >= prev.lastEventsLen ? prev.folded : false;
        const foldRes = evaluateKdensFoldPolicy(ctx, wasFolded);
        roundState.kdensFoldLatch.set(foldKey, { folded: foldRes.folded, lastEventsLen: curEvents });
        if (foldRes.action) {
          return { chosen: foldRes.action, inferMs: performance.now() - t0, usedModel: false };
        }
      }
      const enc = encodeCaiest38(ctx);
      const logits = await this.callRpc(modelIdx, enc.obs, null, enc.mask);
      const candidates = logitsToRankedCandidates(logits, enc.idxToAction);
      chosen = candidates[0]?.action ?? legal[0];
    } else if (spec.engine === 'arthals60') {
      const enc = encodeArthals60(ctx);
      const logits = await this.callRpc(modelIdx, enc.obs, enc.vec, enc.mask);
      const candidates = logitsToRankedCandidates(logits, enc.idxToAction);
      chosen = candidates[0]?.action ?? legal[0];
    } else if (spec.engine === 'hzl96') {
      const enc = encodeHzl96(ctx);
      const logits = await this.callRpc(modelIdx, enc.obs, enc.vec, enc.mask);
      const candidates = logitsToRankedCandidates(logits, enc.idxToAction);
      chosen = candidates[0]?.action ?? legal[0];
    } else {
      throw new Error(`GPU client does not support engine: ${spec.engine}`);
    }

    return {
      chosen,
      inferMs: performance.now() - t0,
      usedModel: true,
    };
  }
}
