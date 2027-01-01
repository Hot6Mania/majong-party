/**
 * Native ONNX Runtime Inference Backend:
 *  - PC Desktop (Tauri v2): Rust `ort` v2 (DirectML GPU / CoreML / Multi-threaded CPU)
 *  - Android (Pure Kotlin): `onnxruntime-android` (NNAPI / XNNPACK / ARM64 Multi-threaded CPU)
 *
 * Uses compact little-endian Float32 base64 wire transfer (~10 KB per inference, <0.1 ms overhead)
 * so both Tauri IPC and Android `@JavascriptInterface` share identical lossless binary packing.
 */

import {
  invokeAndroidCallback,
  isAndroidNativeApp,
  isDesktopNativeApp,
  syncCustomModelToNativeDisk,
} from '../../native/androidBridge.ts';
import { desktopInvoke } from '../../native/desktopBridge.ts';
import type { BackendModelFile, MarsInferResult, McrInferenceBackend } from './types.ts';

export function float32ToBase64(arr: Float32Array): string {
  const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + step));
    for (let j = 0; j < sub.length; j++) {
      bin += String.fromCharCode(sub[j]);
    }
  }
  return btoa(bin);
}

export function base64ToFloat32(b64: string): Float32Array {
  if (!b64) return new Float32Array(0);
  const bin = atob(b64);
  const buf = new ArrayBuffer(bin.length);
  const u8 = new Uint8Array(buf);
  for (let i = 0; i < bin.length; i++) {
    u8[i] = bin.charCodeAt(i);
  }
  return new Float32Array(buf);
}

interface MarsWireResponse {
  logitsB64: string;
  valueB64?: string;
  outcomeB64?: string;
  fanLogitsB64?: string;
  actionOutcomeB64?: string;
  actionFanLogitsB64?: string;
}

export class NativeOnnxBackend implements McrInferenceBackend {
  readonly kind: 'tauri-ort' | 'android-ort';

  constructor() {
    this.kind = isDesktopNativeApp() ? 'tauri-ort' : 'android-ort';
  }

  async loadModel(modelKey: string, files: BackendModelFile[]): Promise<string[]> {
    const fileNames: string[] = [];
    for (const f of files) {
      if (f.format !== 'onnx') {
        throw new Error(`네이티브 ONNX 엔진은 .onnx 파일만 지원합니다: ${f.fileName}`);
      }
      if (f.bytes && f.bytes.byteLength > 0) {
        const synced = await syncCustomModelToNativeDisk(f.fileName, f.bytes);
        if (!synced) {
          throw new Error(`네이티브 저장소에 모델 파일을 준비하지 못했어요: ${f.fileName}`);
        }
      }
      fileNames.push(f.fileName);
    }

    if (isDesktopNativeApp()) {
      const res = await desktopInvoke<{ providers: string[] }>('desktop_onnx_load', {
        modelKey,
        fileNames,
      });
      return res.providers?.length ? res.providers : ['CPU'];
    }

    if (isAndroidNativeApp() && typeof window.JakyeonAndroid?.loadOnnxModel === 'function') {
      const res = await invokeAndroidCallback<{ providers?: string[] }>(
        'onnx',
        (cbId) => window.JakyeonAndroid!.loadOnnxModel!(cbId, modelKey, JSON.stringify(fileNames)),
        undefined,
        90_000,
      );
      return Array.isArray(res.providers) && res.providers.length ? res.providers : ['Android-ORT'];
    }

    throw new Error('네이티브 ONNX 브릿지를 사용할 수 없어요.');
  }

  async inferResfused38(
    modelKey: string,
    obs: Float32Array,
    mask: Float32Array,
  ): Promise<Float32Array> {
    const obsB64 = float32ToBase64(obs);
    const maskB64 = float32ToBase64(mask);

    if (isDesktopNativeApp()) {
      const logitsB64 = await desktopInvoke<string>('desktop_onnx_infer_resfused38', {
        modelKey,
        obsB64,
        maskB64,
      });
      return base64ToFloat32(logitsB64);
    }

    const res = await invokeAndroidCallback<{ logitsB64: string }>(
      'onnx',
      (cbId) => window.JakyeonAndroid!.inferResfused38!(cbId, modelKey, obsB64, maskB64),
      undefined,
      30_000,
    );
    return base64ToFloat32(res.logitsB64);
  }

  async inferArthals60(
    modelKey: string,
    obs: Float32Array,
    vec: Float32Array,
    mask: Float32Array,
  ): Promise<Float32Array> {
    const obsB64 = float32ToBase64(obs);
    const vecB64 = float32ToBase64(vec);
    const maskB64 = float32ToBase64(mask);

    if (isDesktopNativeApp()) {
      const logitsB64 = await desktopInvoke<string>('desktop_onnx_infer_arthals60', {
        modelKey,
        obsB64,
        vecB64,
        maskB64,
      });
      return base64ToFloat32(logitsB64);
    }

    const res = await invokeAndroidCallback<{ logitsB64: string }>(
      'onnx',
      (cbId) => window.JakyeonAndroid!.inferArthals60!(cbId, modelKey, obsB64, vecB64, maskB64),
      undefined,
      30_000,
    );
    return base64ToFloat32(res.logitsB64);
  }

  async inferHzl96(
    modelKey: string,
    obs: Float32Array,
    vec: Float32Array,
    mask: Float32Array,
  ): Promise<Float32Array> {
    const obsB64 = float32ToBase64(obs);
    const vecB64 = float32ToBase64(vec);
    const maskB64 = float32ToBase64(mask);

    if (isDesktopNativeApp()) {
      const logitsB64 = await desktopInvoke<string>('desktop_onnx_infer_hzl96', {
        modelKey,
        obsB64,
        vecB64,
        maskB64,
      });
      return base64ToFloat32(logitsB64);
    }

    if (typeof window.JakyeonAndroid?.inferHzl96 !== 'function') {
      throw new Error('NATIVE_HZL96_UNSUPPORTED');
    }
    const res = await invokeAndroidCallback<{ logitsB64: string }>(
      'onnx',
      (cbId) => window.JakyeonAndroid!.inferHzl96!(cbId, modelKey, obsB64, vecB64, maskB64),
      undefined,
      45_000,
    );
    return base64ToFloat32(res.logitsB64);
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
    const featuresB64 = float32ToBase64(features);
    const featureMaskB64 = float32ToBase64(featureMask);
    const actionsB64 = float32ToBase64(actions);
    const actionMaskB64 = float32ToBase64(actionMask);
    const actionTokenMaskB64 = float32ToBase64(actionTokenMask);

    let wire: MarsWireResponse;
    if (isDesktopNativeApp()) {
      wire = await desktopInvoke<MarsWireResponse>('desktop_onnx_infer_mars_token', {
        modelKey,
        featuresB64,
        featureMaskB64,
        actionsB64,
        actionMaskB64,
        actionTokenMaskB64,
        numActions,
      });
    } else {
      wire = await invokeAndroidCallback<MarsWireResponse>(
        'onnx',
        (cbId) =>
          window.JakyeonAndroid!.inferMarsToken!(
            cbId,
            modelKey,
            featuresB64,
            featureMaskB64,
            actionsB64,
            actionMaskB64,
            actionTokenMaskB64,
            numActions,
          ),
        undefined,
        30_000,
      );
    }

    return {
      logits: base64ToFloat32(wire.logitsB64),
      value: wire.valueB64 ? base64ToFloat32(wire.valueB64) : undefined,
      outcome: wire.outcomeB64 ? base64ToFloat32(wire.outcomeB64) : undefined,
      fanLogits: wire.fanLogitsB64 ? base64ToFloat32(wire.fanLogitsB64) : undefined,
      actionOutcome: wire.actionOutcomeB64 ? base64ToFloat32(wire.actionOutcomeB64) : undefined,
      actionFanLogits: wire.actionFanLogitsB64 ? base64ToFloat32(wire.actionFanLogitsB64) : undefined,
    };
  }

  async inferDealInBatch(
    modelKey: string,
    obsBatch: Float32Array,
    batchSize: number,
  ): Promise<Float32Array> {
    const obsBatchB64 = float32ToBase64(obsBatch);

    if (isDesktopNativeApp()) {
      const probsB64 = await desktopInvoke<string>('desktop_onnx_infer_dealin_pc_v2', {
        modelKey,
        obsBatchB64,
        batchSize,
      });
      return base64ToFloat32(probsB64);
    }

    const res = await invokeAndroidCallback<{ probsB64: string }>(
      'onnx',
      (cbId) => window.JakyeonAndroid!.inferDealInBatch!(cbId, modelKey, obsBatchB64, batchSize),
      undefined,
      30_000,
    );
    return base64ToFloat32(res.probsB64);
  }

  async unloadModel(modelKey: string): Promise<void> {
    if (isDesktopNativeApp()) {
      await desktopInvoke('desktop_onnx_unload', { modelKey }).catch(() => {});
    } else if (isAndroidNativeApp()) {
      try {
        window.JakyeonAndroid?.unloadOnnxModel?.(modelKey);
      } catch {
        // ignore
      }
    }
  }

  dispose(): void {
    // Native runtimes manage session caches across pool instances
  }
}
