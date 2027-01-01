/**
 * Unified ONNX Inference Backend Interface for 작연(雀宴 · Mahjong Party).
 *
 * Implementations:
 *  - WebWorkerOnnxBackend (`onnxruntime-web/wasm` inside Web Worker — web & PWA)
 *  - NativeOnnxBackend (Tauri v2 Rust `ort` DirectML/CoreML/CPU or Android `onnxruntime-android` NNAPI/XNNPACK)
 */

export interface BackendModelFile {
  fileName: string;
  format: 'onnx' | 'npz';
  /** Present on Web or when passing raw bytes; omitted when native disk already stores the file */
  bytes?: Uint8Array;
}

export interface MarsInferResult {
  logits: Float32Array;
  value?: Float32Array;
  outcome?: Float32Array;
  fanLogits?: Float32Array;
  actionOutcome?: Float32Array;
  actionFanLogits?: Float32Array;
}

export interface McrInferenceBackend {
  readonly kind: 'web-worker' | 'tauri-ort' | 'android-ort';

  loadModel(modelKey: string, files: BackendModelFile[]): Promise<string[]>;

  inferResfused38(
    modelKey: string,
    obs: Float32Array,
    mask: Float32Array,
  ): Promise<Float32Array>;

  inferArthals60(
    modelKey: string,
    obs: Float32Array,
    vec: Float32Array,
    mask: Float32Array,
  ): Promise<Float32Array>;

  inferHzl96(
    modelKey: string,
    obs: Float32Array,
    vec: Float32Array,
    mask: Float32Array,
  ): Promise<Float32Array>;

  inferMarsToken(
    modelKey: string,
    features: Float32Array,
    featureMask: Float32Array,
    actions: Float32Array,
    actionMask: Float32Array,
    actionTokenMask: Float32Array,
    numActions: number,
  ): Promise<MarsInferResult>;

  inferDealInBatch(
    modelKey: string,
    obsBatch: Float32Array,
    batchSize: number,
  ): Promise<Float32Array>;

  unloadModel(modelKey: string): Promise<void>;
  dispose(): void;
}
