/**
 * Web Worker ONNX/NPZ Inference Backend (default on Web & PWA, fallback for `.npz` custom models).
 */

import type { BackendModelFile, MarsInferResult, McrInferenceBackend } from './types.ts';

interface PendingRpc {
  resolve: (val: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class WebWorkerOnnxBackend implements McrInferenceBackend {
  readonly kind = 'web-worker' as const;
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(new URL('../engines/onnxMcrWorker.ts', import.meta.url), {
      type: 'module',
    });
    w.onmessage = (ev: MessageEvent<Record<string, unknown>>) => {
      const msg = ev.data;
      const id = Number(msg.id);
      const p = this.pending.get(id);
      if (!p) return;
      clearTimeout(p.timer);
      this.pending.delete(id);
      if (msg.ok) p.resolve(msg);
      else p.reject(new Error(String(msg.error || 'Worker inference error')));
    };
    w.onerror = (ev) => {
      const err = new Error(ev.message || 'ONNX worker crashed');
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(err);
      }
      this.pending.clear();
      this.worker = null;
    };
    this.worker = w;
    return w;
  }

  private rpc(
    payload: Record<string, unknown>,
    transfer: Transferable[] = [],
    timeoutMs = 30_000,
  ): Promise<Record<string, unknown>> {
    const w = this.ensureWorker();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          reject(new Error(`AI worker timeout (${timeoutMs}ms)`));
        }
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      w.postMessage({ ...payload, id }, transfer);
    });
  }

  async loadModel(modelKey: string, files: BackendModelFile[]): Promise<string[]> {
    const resolvedFiles: Array<{ bytes: ArrayBuffer; format: 'onnx' | 'npz' }> = [];
    for (const f of files) {
      if (!f.bytes) {
        throw new Error(`웹 워커에 전달할 모델 바이트가 없습니다: ${f.fileName}`);
      }
      const copy = new Uint8Array(f.bytes.byteLength);
      copy.set(f.bytes);
      resolvedFiles.push({ bytes: copy.buffer, format: f.format });
    }
    const transfers = resolvedFiles.map((f) => f.bytes);
    const res = await this.rpc(
      { kind: 'load', modelKey, files: resolvedFiles },
      transfers,
      60_000,
    );
    return (res.providers as string[]) ?? ['wasm'];
  }

  async inferResfused38(
    modelKey: string,
    obs: Float32Array,
    mask: Float32Array,
  ): Promise<Float32Array> {
    const obsCopy = new Float32Array(obs);
    const maskCopy = new Float32Array(mask);
    const res = await this.rpc(
      {
        kind: 'infer_resfused38',
        modelKey,
        obs: obsCopy.buffer,
        mask: maskCopy.buffer,
      },
      [obsCopy.buffer, maskCopy.buffer],
    );
    return new Float32Array(res.logits as ArrayBuffer);
  }

  async inferArthals60(
    modelKey: string,
    obs: Float32Array,
    vec: Float32Array,
    mask: Float32Array,
  ): Promise<Float32Array> {
    const obsCopy = new Float32Array(obs);
    const vecCopy = new Float32Array(vec);
    const maskCopy = new Float32Array(mask);
    const res = await this.rpc(
      {
        kind: 'infer_arthals60',
        modelKey,
        obs: obsCopy.buffer,
        vec: vecCopy.buffer,
        mask: maskCopy.buffer,
      },
      [obsCopy.buffer, vecCopy.buffer, maskCopy.buffer],
    );
    return new Float32Array(res.logits as ArrayBuffer);
  }

  async inferHzl96(
    modelKey: string,
    obs: Float32Array,
    vec: Float32Array,
    mask: Float32Array,
  ): Promise<Float32Array> {
    const obsCopy = new Float32Array(obs);
    const vecCopy = new Float32Array(vec);
    const maskCopy = new Float32Array(mask);
    const res = await this.rpc(
      {
        kind: 'infer_hzl96',
        modelKey,
        obs: obsCopy.buffer,
        vec: vecCopy.buffer,
        mask: maskCopy.buffer,
      },
      [obsCopy.buffer, vecCopy.buffer, maskCopy.buffer],
      45_000,
    );
    return new Float32Array(res.logits as ArrayBuffer);
  }

  async inferMarsToken(
    modelKey: string,
    features: Float32Array,
    featureMask: Float32Array,
    actions: Float32Array,
    actionMask: Float32Array,
    actionTokenMask: Float32Array,
    numActions: number,
  ): Promise<MarsInferResult> {
    const fCopy = new Float32Array(features);
    const fmCopy = new Float32Array(featureMask);
    const aCopy = new Float32Array(actions);
    const amCopy = new Float32Array(actionMask);
    const atmCopy = new Float32Array(actionTokenMask);
    const res = await this.rpc(
      {
        kind: 'infer_mars_token',
        modelKey,
        features: fCopy.buffer,
        featureMask: fmCopy.buffer,
        actions: aCopy.buffer,
        actionMask: amCopy.buffer,
        actionTokenMask: atmCopy.buffer,
        numActions,
      },
      [fCopy.buffer, fmCopy.buffer, aCopy.buffer, amCopy.buffer, atmCopy.buffer],
    );
    return {
      logits: new Float32Array(res.logits as ArrayBuffer),
      value: res.value ? new Float32Array(res.value as ArrayBuffer) : undefined,
      outcome: res.outcome ? new Float32Array(res.outcome as ArrayBuffer) : undefined,
      fanLogits: res.fanLogits ? new Float32Array(res.fanLogits as ArrayBuffer) : undefined,
      actionOutcome: res.actionOutcome ? new Float32Array(res.actionOutcome as ArrayBuffer) : undefined,
      actionFanLogits: res.actionFanLogits ? new Float32Array(res.actionFanLogits as ArrayBuffer) : undefined,
    };
  }

  async inferDealInBatch(
    modelKey: string,
    obsBatch: Float32Array,
    batchSize: number,
  ): Promise<Float32Array> {
    const copy = new Float32Array(obsBatch);
    const res = await this.rpc(
      {
        kind: 'infer_dealin_pc_v2',
        modelKey,
        obsBatch: copy.buffer,
        batchSize,
      },
      [copy.buffer],
    );
    return new Float32Array(res.probs as ArrayBuffer);
  }

  async unloadModel(modelKey: string): Promise<void> {
    if (!this.worker) return;
    await this.rpc({ kind: 'unload', modelKey }, [], 5_000).catch(() => {});
  }

  dispose(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('Backend disposed'));
    }
    this.pending.clear();
  }
}
