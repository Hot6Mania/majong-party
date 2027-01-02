/**
 * Native Node.js ONNX Runtime Pool (`onnxruntime-node`) for Local MCR AI Arena.
 *
 * Uses the EXACT same pure-TS feature encoders (`caiest38`, `arthals60`, `marsTokenV2`,
 * `action235`) and `.fp16.onnx` weights in `public/models/` as 작연's live app.
 *
 * Designed to run 1 instance per `worker_threads` worker with `intraOpNumThreads = 1`
 * so 8~10 physical CPU cores scale cleanly with zero thread oversubscription.
 */

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import { logitsToRankedCandidates } from '../../../src/ai/features/action235.ts';
import { encodeArthals60 } from '../../../src/ai/features/arthals60.ts';
import { encodeCaiest38 } from '../../../src/ai/features/caiest38.ts';
import { encodeHzl96 } from '../../../src/ai/features/hzl96.ts';
import { evaluateKdensFoldPolicy } from '../../../src/ai/features/kdensFold.ts';
import { encodeMarsTokenV2 } from '../../../src/ai/features/marsTokenV2.ts';
import type { McrLegalAction } from '../../../src/mcr/mcrGame.ts';
import type { AiDecisionContext } from '../../../src/session/types.ts';
import { ARENA_MODEL_MAP, type ArenaModelSpec } from './types.ts';

interface OrtTensorLike {
  data: Float32Array | ArrayLike<number>;
  dims: readonly number[];
}

interface OrtSessionLike {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(feeds: Record<string, OrtTensorLike>): Promise<Record<string, OrtTensorLike>>;
}

interface OrtModuleLike {
  Tensor: new (type: 'float32', data: Float32Array, dims: readonly number[]) => OrtTensorLike;
  InferenceSession: {
    create(
      modelPath: string,
      options?: {
        executionProviders?: string[];
        graphOptimizationLevel?: string;
        intraOpNumThreads?: number;
        interOpNumThreads?: number;
        logSeverityLevel?: number;
      },
    ): Promise<OrtSessionLike>;
  };
}

let cachedOrt: OrtModuleLike | null = null;

function loadOrtNode(): OrtModuleLike {
  if (cachedOrt) return cachedOrt;
  const req = createRequire(import.meta.url);
  const arenaDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const osDepsDir = path.join(arenaDir, process.platform === 'win32' ? '.deps-win32' : '.deps-linux');
  const candidates = [
    path.join(osDepsDir, 'node_modules', 'onnxruntime-node'),
    path.join(arenaDir, 'node_modules', 'onnxruntime-node'),
    'onnxruntime-node',
  ];

  let lastErr: unknown = null;
  for (const cand of candidates) {
    try {
      cachedOrt = req(cand) as OrtModuleLike;
      return cachedOrt;
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(
    `onnxruntime-node 로드 실패. run-deep.sh (WSL) 또는 run-deep.cmd (CMD)로 실행해 자동 설치해 주세요.\n원인: ${
      lastErr instanceof Error ? lastErr.message : String(lastErr)
    }`,
  );
}

function softmax235(logits: Float32Array, mask: Float32Array): Float32Array {
  let maxV = -Infinity;
  for (let i = 0; i < 235; i++) {
    if (mask[i] > 0 && logits[i] > maxV) maxV = logits[i];
  }
  const out = new Float32Array(235);
  let sum = 0;
  for (let i = 0; i < 235; i++) {
    if (mask[i] > 0) {
      const e = Math.exp(Math.max(-60, logits[i] - maxV));
      out[i] = e;
      sum += e;
    }
  }
  if (sum > 0) {
    for (let i = 0; i < 235; i++) out[i] /= sum;
  }
  return out;
}

export interface NodeDecisionResult {
  chosen: McrLegalAction;
  inferMs: number;
  usedModel: boolean;
}

export class NodeOnnxPool {
  private readonly modelsDir: string;
  private readonly intraThreads: number;
  private readonly ort: OrtModuleLike;
  private readonly sessionsByFile = new Map<string, Promise<OrtSessionLike>>();
  private readonly marsPlannedDiscard = new Map<string, { tile: number; eventsLen: number }>();
  private readonly kdensFoldLatch = new Map<string, { folded: boolean; lastEventsLen: number }>();

  constructor(modelsDir: string, intraThreads = 1) {
    this.modelsDir = modelsDir;
    this.intraThreads = Math.max(1, intraThreads);
    this.ort = loadOrtNode();
  }

  private getSessionForFile(fileName: string): Promise<OrtSessionLike> {
    let p = this.sessionsByFile.get(fileName);
    if (!p) {
      const fullPath = path.join(this.modelsDir, fileName);
      if (!fs.existsSync(fullPath)) {
        throw new Error(`모델 가중치 파일을 찾을 수 없습니다: ${fullPath}`);
      }
      p = this.ort.InferenceSession.create(fullPath, {
        executionProviders: ['cpu'],
        graphOptimizationLevel: 'all',
        intraOpNumThreads: this.intraThreads,
        interOpNumThreads: 1,
        logSeverityLevel: 3, // error only
      });
      this.sessionsByFile.set(fileName, p);
    }
    return p;
  }

  async preloadModels(modelIds: readonly string[]): Promise<void> {
    const files = new Set<string>();
    for (const id of modelIds) {
      const spec = ARENA_MODEL_MAP.get(id);
      if (!spec) throw new Error(`알 수 없는 아레나 모델 ID: ${id}`);
      for (const f of spec.localFiles) files.add(f);
    }
    for (const f of files) {
      await this.getSessionForFile(f);
    }
  }

  private async runResfusedSlot(
    session: OrtSessionLike,
    obs: Float32Array,
    mask: Float32Array,
  ): Promise<Float32Array> {
    const feeds: Record<string, OrtTensorLike> = {};
    const inNames = session.inputNames;
    feeds[inNames[0]] = new this.ort.Tensor('float32', obs, [1, 38, 4, 9]);
    if (inNames.length >= 2) {
      feeds[inNames[1]] = new this.ort.Tensor('float32', mask, [1, 235]);
    }
    const res = await session.run(feeds);
    const raw = res[session.outputNames[0]].data;
    const logits = new Float32Array(235);
    for (let i = 0; i < 235; i++) {
      logits[i] = mask[i] > 0 ? Number(raw[i]) : -1e9;
    }
    return logits;
  }

  private async runResfused38(
    spec: ArenaModelSpec,
    ctx: AiDecisionContext,
  ): Promise<McrLegalAction> {
    const enc = encodeCaiest38(ctx);
    const sessions = await Promise.all(spec.localFiles.map((f) => this.getSessionForFile(f)));

    let finalLogits: Float32Array;
    if (sessions.length === 1) {
      finalLogits = await this.runResfusedSlot(sessions[0], enc.obs, enc.mask);
    } else {
      const meanProb = new Float32Array(235);
      for (const s of sessions) {
        const l = await this.runResfusedSlot(s, enc.obs, enc.mask);
        const p = softmax235(l, enc.mask);
        for (let i = 0; i < 235; i++) meanProb[i] += p[i] / sessions.length;
      }
      finalLogits = new Float32Array(235);
      for (let i = 0; i < 235; i++) {
        finalLogits[i] = enc.mask[i] > 0 ? Math.log(Math.max(1e-12, meanProb[i])) : -1e9;
      }
    }
    const candidates = logitsToRankedCandidates(finalLogits, enc.idxToAction);
    return candidates[0]?.action ?? ctx.legalActions[0];
  }

  private async runArthals60(
    spec: ArenaModelSpec,
    ctx: AiDecisionContext,
  ): Promise<McrLegalAction> {
    const enc = encodeArthals60(ctx);
    const session = await this.getSessionForFile(spec.localFiles[0]);
    const feeds: Record<string, OrtTensorLike> = {};
    const inNames = session.inputNames;
    feeds[inNames[0]] = new this.ort.Tensor('float32', enc.obs, [1, 60, 4, 9]);
    feeds[inNames[1]] = new this.ort.Tensor('float32', enc.vec, [1, 117]);
    if (inNames.length >= 3) {
      feeds[inNames[2]] = new this.ort.Tensor('float32', enc.mask, [1, 235]);
    }
    const res = await session.run(feeds);
    const raw = res[session.outputNames[0]].data;
    const logits = new Float32Array(235);
    for (let i = 0; i < 235; i++) {
      logits[i] = enc.mask[i] > 0 ? Number(raw[i]) : -1e9;
    }
    const candidates = logitsToRankedCandidates(logits, enc.idxToAction);
    return candidates[0]?.action ?? ctx.legalActions[0];
  }

  private async runHzl96(
    spec: ArenaModelSpec,
    ctx: AiDecisionContext,
  ): Promise<McrLegalAction> {
    const enc = encodeHzl96(ctx);
    const session = await this.getSessionForFile(spec.localFiles[0]);
    const feeds: Record<string, OrtTensorLike> = {};
    const inNames = session.inputNames;
    feeds[inNames[0]] = new this.ort.Tensor('float32', enc.obs, [1, 96, 4, 9]);
    feeds[inNames[1]] = new this.ort.Tensor('float32', enc.vec, [1, 196]);
    if (inNames.length >= 3) {
      feeds[inNames[2]] = new this.ort.Tensor('float32', enc.mask, [1, 235]);
    }
    const res = await session.run(feeds);
    const raw = res[session.outputNames[0]].data;
    const logits = new Float32Array(235);
    for (let i = 0; i < 235; i++) {
      logits[i] = enc.mask[i] > 0 ? Number(raw[i]) : -1e9;
    }
    const candidates = logitsToRankedCandidates(logits, enc.idxToAction);
    return candidates[0]?.action ?? ctx.legalActions[0];
  }

  private async runMarsToken(
    spec: ArenaModelSpec,
    ctx: AiDecisionContext,
  ): Promise<McrLegalAction> {
    const planKey = `${spec.id}::${ctx.seat}`;
    if (ctx.phase === 'turn' && ctx.drawnTile === null) {
      const planned = this.marsPlannedDiscard.get(planKey);
      this.marsPlannedDiscard.delete(planKey);
      if (planned && Math.abs(ctx.roundEvents.length - planned.eventsLen) <= 2) {
        const match = ctx.legalActions.find(
          (a) => a.type === 'discard' && a.tile === planned.tile,
        );
        if (match) return match;
      }
    } else if (ctx.phase === 'turn') {
      this.marsPlannedDiscard.delete(planKey);
    }

    const enc = encodeMarsTokenV2(ctx);
    const numActions = enc.expandedActions.length;
    if (numActions === 0) return ctx.legalActions[0];
    const session = await this.getSessionForFile(spec.localFiles[0]);
    const feeds: Record<string, OrtTensorLike> = {};
    const names = session.inputNames;
    const mapByName = (key: string, fallbackIdx: number, tensor: OrtTensorLike) => {
      const name = names.includes(key) ? key : names[fallbackIdx];
      if (name) feeds[name] = tensor;
    };
    mapByName('features', 0, new this.ort.Tensor('float32', enc.features, [1, 256, 12]));
    mapByName('actions', 1, new this.ort.Tensor('float32', enc.actions, [1, numActions, 4, 12]));
    mapByName('action_mask', 2, new this.ort.Tensor('float32', enc.actionMask, [1, numActions]));
    mapByName('feature_mask', 3, new this.ort.Tensor('float32', enc.featureMask, [1, 256]));
    mapByName(
      'action_token_mask',
      4,
      new this.ort.Tensor('float32', enc.actionTokenMask, [1, numActions, 4]),
    );

    const res = await session.run(feeds);
    const raw = (res['logits'] ?? res[session.outputNames[0]]).data;
    let bestIdx = 0;
    let bestVal = -Infinity;
    for (let i = 0; i < numActions; i++) {
      const v = Number(raw[i]);
      if (v > bestVal) {
        bestVal = v;
        bestIdx = i;
      }
    }
    const chosenExp = enc.expandedActions[bestIdx];
    if (chosenExp?.followUpDiscardTile !== undefined) {
      this.marsPlannedDiscard.set(planKey, {
        tile: chosenExp.followUpDiscardTile,
        eventsLen: ctx.roundEvents.length,
      });
    } else {
      this.marsPlannedDiscard.delete(planKey);
    }
    return chosenExp?.legalAction ?? ctx.legalActions[0];
  }

  resetRoundState(): void {
    this.marsPlannedDiscard.clear();
    this.kdensFoldLatch.clear();
  }

  async chooseAction(modelId: string, ctx: AiDecisionContext): Promise<NodeDecisionResult> {
    if (ctx.legalActions.length === 1) {
      return { chosen: ctx.legalActions[0], inferMs: 0, usedModel: false };
    }
    const flowerAct = ctx.legalActions.find((a) => a.type === 'flower');
    if (flowerAct) {
      return { chosen: flowerAct, inferMs: 0, usedModel: false };
    }
    // Official Botzone MCR wrapper parity: always take a legal 8+ fan Hu immediately
    const huAct = ctx.legalActions.find((a) => a.type === 'hu');
    if (huAct) {
      return { chosen: huAct, inferMs: 0, usedModel: false };
    }

    const spec = ARENA_MODEL_MAP.get(modelId);
    if (!spec) throw new Error(`알 수 없는 아레나 모델: ${modelId}`);

    const t0 = performance.now();
    let chosen: McrLegalAction;
    if (spec.engine === 'resfused38' || spec.engine === 'resfused38_fold') {
      if (spec.engine === 'resfused38_fold') {
        const foldKey = `${spec.id}::${ctx.seat}`;
        const prev = this.kdensFoldLatch.get(foldKey);
        const curEvents = ctx.roundEvents.length;
        const wasFolded = prev && curEvents >= prev.lastEventsLen ? prev.folded : false;
        const foldRes = evaluateKdensFoldPolicy(ctx, wasFolded);
        this.kdensFoldLatch.set(foldKey, { folded: foldRes.folded, lastEventsLen: curEvents });
        if (foldRes.action) {
          return { chosen: foldRes.action, inferMs: performance.now() - t0, usedModel: false };
        }
      }
      chosen = await this.runResfused38(spec, ctx);
    } else if (spec.engine === 'arthals60') {
      chosen = await this.runArthals60(spec, ctx);
    } else if (spec.engine === 'hzl96') {
      chosen = await this.runHzl96(spec, ctx);
    } else {
      chosen = await this.runMarsToken(spec, ctx);
    }
    return {
      chosen,
      inferMs: performance.now() - t0,
      usedModel: true,
    };
  }
}
