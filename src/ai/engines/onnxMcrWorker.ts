/**
 * Unified Web Worker for On-Device MCR Neural Network Inference.
 *
 * Supports:
 *  - ONNX Runtime Web (WebGPU preferred -> WASM SIMD automatic fallback)
 *    for `resfused38` (single or multi-model ensemble), `arthals60`,
 *    `mars_token` (full multi-head: logits, value, outcome, fan_logits,
 *    action_outcome, action_fan_logits, belief_logits),
 *    and `dealin_pc_v2` (batched per-candidate 8-fan Ron deal-in predictor).
 *  - Direct raw `.npz` execution via `ResFusedNpzModel`.
 */

import * as ort from 'onnxruntime-web/wasm';
import { ResFusedNpzModel } from './resFusedNpz.ts';

// Single-threaded SIMD WASM inside dedicated Web Worker: stays well under Cloudflare Pages'
// 25 MiB asset limit and never deadlocks under COOP/COEP headers.
ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
ort.env.wasm.simd = true;

interface LoadedOnnxSlot {
  kind: 'onnx';
  session: ort.InferenceSession;
  inputNames: readonly string[];
  outputNames: readonly string[];
  provider: string;
}

interface LoadedNpzSlot {
  kind: 'npz';
  model: ResFusedNpzModel;
}

type LoadedSlot = LoadedOnnxSlot | LoadedNpzSlot;

const loadedModels = new Map<string, LoadedSlot[]>();

async function createOrtSession(bytes: Uint8Array): Promise<LoadedOnnxSlot> {
  const session = await ort.InferenceSession.create(bytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  return {
    kind: 'onnx',
    session,
    inputNames: session.inputNames,
    outputNames: session.outputNames,
    provider: 'wasm',
  };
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

async function runSlotResfused38(slot: LoadedSlot, obs: Float32Array, mask: Float32Array): Promise<Float32Array> {
  if (slot.kind === 'npz') {
    return slot.model.forward(obs, mask);
  }
  const feeds: Record<string, ort.Tensor> = {};
  const inNames = slot.inputNames;
  feeds[inNames[0]] = new ort.Tensor('float32', obs, [1, 38, 4, 9]);
  if (inNames.length >= 2) {
    feeds[inNames[1]] = new ort.Tensor('float32', mask, [1, 235]);
  }
  const res = await slot.session.run(feeds);
  const outTensor = res[slot.outputNames[0]];
  const raw = outTensor.data as Float32Array;
  const logits = new Float32Array(235);
  for (let i = 0; i < 235; i++) {
    logits[i] = mask[i] > 0 ? raw[i] : -1e9;
  }
  return logits;
}

async function runSlotArthals60(
  slot: LoadedOnnxSlot,
  obs: Float32Array,
  vec: Float32Array,
  mask: Float32Array,
): Promise<Float32Array> {
  const feeds: Record<string, ort.Tensor> = {};
  const inNames = slot.inputNames;
  feeds[inNames[0]] = new ort.Tensor('float32', obs, [1, 60, 4, 9]);
  feeds[inNames[1]] = new ort.Tensor('float32', vec, [1, 117]);
  if (inNames.length >= 3) {
    feeds[inNames[2]] = new ort.Tensor('float32', mask, [1, 235]);
  }
  const res = await slot.session.run(feeds);
  const raw = res[slot.outputNames[0]].data as Float32Array;
  const logits = new Float32Array(235);
  for (let i = 0; i < 235; i++) {
    logits[i] = mask[i] > 0 ? raw[i] : -1e9;
  }
  return logits;
}

async function runSlotHzl96(
  slot: LoadedOnnxSlot,
  obs: Float32Array,
  vec: Float32Array,
  mask: Float32Array,
): Promise<Float32Array> {
  const feeds: Record<string, ort.Tensor> = {};
  const inNames = slot.inputNames;
  feeds[inNames[0]] = new ort.Tensor('float32', obs, [1, 96, 4, 9]);
  feeds[inNames[1]] = new ort.Tensor('float32', vec, [1, 196]);
  if (inNames.length >= 3) {
    feeds[inNames[2]] = new ort.Tensor('float32', mask, [1, 235]);
  }
  const res = await slot.session.run(feeds);
  const raw = res[slot.outputNames[0]].data as Float32Array;
  const logits = new Float32Array(235);
  for (let i = 0; i < 235; i++) {
    logits[i] = mask[i] > 0 ? raw[i] : -1e9;
  }
  return logits;
}

interface MarsMultiHeadOut {
  logits: Float32Array;
  value?: Float32Array;
  outcome?: Float32Array;
  fanLogits?: Float32Array;
  actionOutcome?: Float32Array;
  actionFanLogits?: Float32Array;
}

function copyFloat32(t: ort.Tensor | undefined): Float32Array | undefined {
  if (!t) return undefined;
  const src = t.data as Float32Array;
  const cp = new Float32Array(src.length);
  cp.set(src);
  return cp;
}

async function runSlotMarsToken(
  slot: LoadedOnnxSlot,
  features: Float32Array,
  featureMask: Float32Array,
  actions: Float32Array,
  actionMask: Float32Array,
  actionTokenMask: Float32Array,
  numActions: number,
): Promise<MarsMultiHeadOut> {
  const feeds: Record<string, ort.Tensor> = {};
  const names = slot.inputNames;
  const mapByName = (key: string, fallbackIdx: number, tensor: ort.Tensor) => {
    const name = names.includes(key) ? key : names[fallbackIdx];
    if (name) feeds[name] = tensor;
  };
  mapByName('features', 0, new ort.Tensor('float32', features, [1, 256, 12]));
  mapByName('actions', 1, new ort.Tensor('float32', actions, [1, numActions, 4, 12]));
  mapByName('action_mask', 2, new ort.Tensor('float32', actionMask, [1, numActions]));
  mapByName('feature_mask', 3, new ort.Tensor('float32', featureMask, [1, 256]));
  mapByName('action_token_mask', 4, new ort.Tensor('float32', actionTokenMask, [1, numActions, 4]));

  const res = await slot.session.run(feeds);
  const raw = (res['logits'] ?? res[slot.outputNames[0]]).data as Float32Array;
  const logits = new Float32Array(numActions);
  for (let i = 0; i < numActions; i++) logits[i] = raw[i];

  return {
    logits,
    value: copyFloat32(res['value']),
    outcome: copyFloat32(res['outcome']),
    fanLogits: copyFloat32(res['fan_logits']),
    actionOutcome: copyFloat32(res['action_outcome']),
    actionFanLogits: copyFloat32(res['action_fan_logits']),
  };
}

async function runSlotDealInPcV2(
  slot: LoadedOnnxSlot,
  obsBatch: Float32Array,
  batchSize: number,
): Promise<Float32Array> {
  const feeds: Record<string, ort.Tensor> = {};
  feeds[slot.inputNames[0]] = new ort.Tensor('float32', obsBatch, [batchSize, 39, 4, 9]);
  const res = await slot.session.run(feeds);
  const raw = res[slot.outputNames[0]].data as Float32Array;
  const out = new Float32Array(batchSize);
  for (let i = 0; i < batchSize; i++) out[i] = raw[i];
  return out;
}

self.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data;
  const id = msg.id;
  try {
    if (msg.kind === 'load') {
      const { modelKey, files } = msg as {
        modelKey: string;
        files: Array<{ bytes: ArrayBuffer; format: 'onnx' | 'npz' }>;
      };
      if (!loadedModels.has(modelKey)) {
        const slots: LoadedSlot[] = [];
        for (const f of files) {
          const u8 = new Uint8Array(f.bytes);
          if (f.format === 'npz') {
            slots.push({ kind: 'npz', model: new ResFusedNpzModel(u8) });
          } else {
            slots.push(await createOrtSession(u8));
          }
        }
        loadedModels.set(modelKey, slots);
      }
      const slots = loadedModels.get(modelKey)!;
      const providers = slots.map((s) => (s.kind === 'onnx' ? s.provider : 'npz-fp32'));
      self.postMessage({ id, ok: true, providers });
      return;
    }

    if (msg.kind === 'infer_resfused38') {
      const slots = loadedModels.get(msg.modelKey);
      if (!slots || slots.length === 0) throw new Error(`Model not loaded: ${msg.modelKey}`);
      const obs = new Float32Array(msg.obs);
      const mask = new Float32Array(msg.mask);

      if (slots.length === 1) {
        const logits = await runSlotResfused38(slots[0], obs, mask);
        self.postMessage({ id, ok: true, logits: logits.buffer }, { transfer: [logits.buffer] });
        return;
      }

      const meanProb = new Float32Array(235);
      for (const s of slots) {
        const l = await runSlotResfused38(s, obs, mask);
        const p = softmax235(l, mask);
        for (let i = 0; i < 235; i++) meanProb[i] += p[i] / slots.length;
      }
      const ensLogits = new Float32Array(235);
      for (let i = 0; i < 235; i++) {
        ensLogits[i] = mask[i] > 0 ? Math.log(Math.max(1e-12, meanProb[i])) : -1e9;
      }
      self.postMessage({ id, ok: true, logits: ensLogits.buffer }, { transfer: [ensLogits.buffer] });
      return;
    }

    if (msg.kind === 'infer_arthals60') {
      const slots = loadedModels.get(msg.modelKey);
      if (!slots || slots.length === 0 || slots[0].kind !== 'onnx') {
        throw new Error(`Arthals ONNX model not loaded: ${msg.modelKey}`);
      }
      const logits = await runSlotArthals60(
        slots[0],
        new Float32Array(msg.obs),
        new Float32Array(msg.vec),
        new Float32Array(msg.mask),
      );
      self.postMessage({ id, ok: true, logits: logits.buffer }, { transfer: [logits.buffer] });
      return;
    }

    if (msg.kind === 'infer_hzl96') {
      const slots = loadedModels.get(msg.modelKey);
      if (!slots || slots.length === 0 || slots[0].kind !== 'onnx') {
        throw new Error(`HZL96 ONNX model not loaded: ${msg.modelKey}`);
      }
      const logits = await runSlotHzl96(
        slots[0],
        new Float32Array(msg.obs),
        new Float32Array(msg.vec),
        new Float32Array(msg.mask),
      );
      self.postMessage({ id, ok: true, logits: logits.buffer }, { transfer: [logits.buffer] });
      return;
    }

    if (msg.kind === 'infer_mars_token') {
      const slots = loadedModels.get(msg.modelKey);
      if (!slots || slots.length === 0 || slots[0].kind !== 'onnx') {
        throw new Error(`Mars Transformer ONNX model not loaded: ${msg.modelKey}`);
      }
      const out = await runSlotMarsToken(
        slots[0],
        new Float32Array(msg.features),
        new Float32Array(msg.featureMask),
        new Float32Array(msg.actions),
        new Float32Array(msg.actionMask),
        new Float32Array(msg.actionTokenMask),
        msg.numActions,
      );
      const transfers: Transferable[] = [out.logits.buffer];
      if (out.value) transfers.push(out.value.buffer);
      if (out.outcome) transfers.push(out.outcome.buffer);
      if (out.fanLogits) transfers.push(out.fanLogits.buffer);
      if (out.actionOutcome) transfers.push(out.actionOutcome.buffer);
      if (out.actionFanLogits) transfers.push(out.actionFanLogits.buffer);

      self.postMessage(
        {
          id,
          ok: true,
          logits: out.logits.buffer,
          value: out.value?.buffer,
          outcome: out.outcome?.buffer,
          fanLogits: out.fanLogits?.buffer,
          actionOutcome: out.actionOutcome?.buffer,
          actionFanLogits: out.actionFanLogits?.buffer,
        },
        { transfer: transfers },
      );
      return;
    }

    if (msg.kind === 'infer_dealin_pc_v2') {
      const slots = loadedModels.get(msg.modelKey);
      if (!slots || slots.length === 0 || slots[0].kind !== 'onnx') {
        throw new Error(`DealIn-PC-V2 model not loaded: ${msg.modelKey}`);
      }
      const probs = await runSlotDealInPcV2(
        slots[0],
        new Float32Array(msg.obsBatch),
        msg.batchSize,
      );
      self.postMessage({ id, ok: true, probs: probs.buffer }, { transfer: [probs.buffer] });
      return;
    }

    if (msg.kind === 'unload') {
      loadedModels.delete(msg.modelKey);
      self.postMessage({ id, ok: true });
      return;
    }

    throw new Error(`Unknown worker message kind: ${msg.kind}`);
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
