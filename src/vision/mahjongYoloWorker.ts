/**
 * Dedicated Web Worker running `onnxruntime-web/wasm` for Mahjong-YOLO26n ONNX inference.
 * Keeps the compiled InferenceSession warm in worker memory and runs single-threaded SIMD WASM.
 */

import * as ort from 'onnxruntime-web/wasm';
import { decodeYolo26Output, YOLO_INPUT_SIZE } from './mahjongYoloPostprocess.ts';
import type {
  CropRotationDeg,
  DetectionSource,
  LetterboxMeta,
  NormalizedRect,
  TileDetection,
} from './mahjongYoloTypes.ts';

export interface WorkerCropTask {
  pixels: Float32Array;
  letterbox: LetterboxMeta;
  cropRect: NormalizedRect;
  source: DetectionSource;
  confThreshold: number;
  rotationDeg?: CropRotationDeg;
}

export type VisionWorkerRequest =
  | {
      type: 'init';
      id: number;
      modelBytes: ArrayBuffer;
      modelKey: string;
    }
  | {
      type: 'infer';
      id: number;
      crops: WorkerCropTask[];
    }
  | {
      type: 'dispose';
      id: number;
    };

export type VisionWorkerResponse =
  | {
      type: 'ok';
      id: number;
      elapsedMs: number;
      passes?: TileDetection[][];
    }
  | {
      type: 'error';
      id: number;
      error: string;
    };

let cachedSession: ort.InferenceSession | null = null;
let cachedModelKey = '';

function configureOrtEnv(): void {
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.simd = true;
}

async function ensureSession(
  modelBytes: ArrayBuffer,
  modelKey: string,
): Promise<ort.InferenceSession> {
  if (cachedSession && cachedModelKey === modelKey) {
    return cachedSession;
  }
  if (cachedSession) {
    try {
      await cachedSession.release();
    } catch {
      // ignore
    }
    cachedSession = null;
    cachedModelKey = '';
  }
  configureOrtEnv();
  const sess = await ort.InferenceSession.create(new Uint8Array(modelBytes), {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  cachedSession = sess;
  cachedModelKey = modelKey;
  return sess;
}

self.onmessage = async (ev: MessageEvent<VisionWorkerRequest>) => {
  const msg = ev.data;
  const t0 = performance.now();
  try {
    if (msg.type === 'init') {
      await ensureSession(msg.modelBytes, msg.modelKey);
      self.postMessage({
        type: 'ok',
        id: msg.id,
        elapsedMs: Math.round(performance.now() - t0),
      } satisfies VisionWorkerResponse);
      return;
    }

    if (msg.type === 'dispose') {
      if (cachedSession) {
        try {
          await cachedSession.release();
        } catch {
          // ignore
        }
        cachedSession = null;
        cachedModelKey = '';
      }
      self.postMessage({
        type: 'ok',
        id: msg.id,
        elapsedMs: Math.round(performance.now() - t0),
      } satisfies VisionWorkerResponse);
      return;
    }

    if (msg.type === 'infer') {
      if (!cachedSession) {
        throw new Error('비전 모델 세션이 초기화되지 않았습니다.');
      }
      const inputName = cachedSession.inputNames[0] || 'images';
      const outputName = cachedSession.outputNames[0] || 'output0';
      const passes: TileDetection[][] = [];

      for (const crop of msg.crops) {
        const tensor = new ort.Tensor('float32', crop.pixels, [1, 3, YOLO_INPUT_SIZE, YOLO_INPUT_SIZE]);
        const outputs = await cachedSession.run({ [inputName]: tensor });
        const outTensor = outputs[outputName];
        const dims = outTensor.dims;
        const numAnchors = dims.length >= 3 ? Number(dims[2]) : 8400;
        const raw = outTensor.data as Float32Array;
        const dets = decodeYolo26Output(raw, numAnchors, crop.letterbox, crop.cropRect, {
          source: crop.source,
          confThreshold: crop.confThreshold,
          rotationDeg: crop.rotationDeg ?? 0,
        });
        passes.push(dets);
      }

      self.postMessage({
        type: 'ok',
        id: msg.id,
        elapsedMs: Math.round(performance.now() - t0),
        passes,
      } satisfies VisionWorkerResponse);
      return;
    }
  } catch (err) {
    self.postMessage({
      type: 'error',
      id: msg.id,
      error: err instanceof Error ? err.message : String(err),
    } satisfies VisionWorkerResponse);
  }
};
