/**
 * Persistent Heterogeneous Local MCR AI Pool (`LiveMcrAiPool`).
 *
 * Allows mixing completely different MCR AI architectures at the same table:
 *  - Zero-download Built-in Heuristics (3 personalities)
 *  - IJCAI-2026 ResFused 38x4x9 (kdens3 3x ensemble, kdens-s0, aug-bc-s0, fieldclone-def)
 *  - MCR-Masters Arthals ResNet20 (60x4x9 + 117-vec)
 *  - Mars-Dingdang Token Transformer (BC & PPO)
 *  - Custom user-uploaded `.onnx` / `.npz` models in OPFS Model Vault
 *  - Optional local Python Botzone HTTP Bridge (http://localhost:8765/act)
 */

import { tileIdToBotzone, tileIdToBotzoneIdx } from '../mcr/tiles.ts';
import type {
  AiCandidateHint,
  AiDecisionContext,
  AiDecisionOutput,
  AiStateEvaluation,
  McrAiDecisionProvider,
} from '../session/types.ts';
import {
  MCR_MODEL_MAP,
  type McrAiEngineKind,
  type McrModelCatalogEntry,
  isCoachAndReviewAllowedModelId,
  isHeuristicModelId,
} from '../storage/mcrModelCatalog.ts';
import {
  getNativeAppInfo,
  hasNativeModelFile,
  isNativeApp,
  isNativeOnnxAvailable,
} from '../native/androidBridge.ts';
import {
  listVaultModels,
  loadModelBytesFromVault,
  resolveModelFileBytes,
} from '../storage/mcrModelVault.ts';
import { NativeOnnxBackend } from './backends/nativeOnnxBackend.ts';
import type { BackendModelFile, McrInferenceBackend } from './backends/types.ts';
import { WebWorkerOnnxBackend } from './backends/webWorkerBackend.ts';
import { formatActionLabelKo, logitsToRankedCandidates } from './features/action235.ts';
import { encodeArthals60 } from './features/arthals60.ts';
import { encodeCaiest38 } from './features/caiest38.ts';
import { encodeHzl96 } from './features/hzl96.ts';
import { evaluateKdensFoldPolicy } from './features/kdensFold.ts';
import { encodeMarsTokenV2 } from './features/marsTokenV2.ts';
import { runHeuristicBot } from './engines/heuristicBot.ts';

const BRIDGE_URL_STORAGE_KEY = 'mahjong_party_bridge_url';
const DEFAULT_BRIDGE_URL = 'http://localhost:8765';

export function getBotzoneBridgeUrl(): string {
  try {
    return localStorage.getItem(BRIDGE_URL_STORAGE_KEY) || DEFAULT_BRIDGE_URL;
  } catch {
    return DEFAULT_BRIDGE_URL;
  }
}

export function setBotzoneBridgeUrl(url: string): void {
  try {
    localStorage.setItem(BRIDGE_URL_STORAGE_KEY, url.trim() || DEFAULT_BRIDGE_URL);
  } catch {
    // ignore
  }
}

function sigmoid(x: number): number {
  if (x >= 0) {
    const z = Math.exp(-x);
    return 1 / (1 + z);
  }
  const z = Math.exp(x);
  return z / (1 + z);
}

function softmax5(arr: Float32Array, offset: number): [number, number, number, number, number] {
  let m = -Infinity;
  for (let i = 0; i < 5; i++) if (arr[offset + i] > m) m = arr[offset + i];
  const ex = [0, 0, 0, 0, 0];
  let sum = 0;
  for (let i = 0; i < 5; i++) {
    ex[i] = Math.exp(Math.max(-50, arr[offset + i] - m));
    sum += ex[i];
  }
  return [
    ex[0] / (sum || 1),
    ex[1] / (sum || 1),
    ex[2] / (sum || 1),
    ex[3] / (sum || 1),
    ex[4] / (sum || 1),
  ];
}

const DEALIN_MODEL_KEY = '__aux_dealin_pc_v2__';

/** Map retired / deprecated catalog model IDs cleanly to their active replacement. */
export function normalizeMcrModelId(modelId: string): string {
  if (modelId === 'mars-transformer-ppo') return 'mars-transformer-bc';
  return modelId;
}

export class LiveMcrAiPool implements McrAiDecisionProvider {
  private webBackend: WebWorkerOnnxBackend | null = null;
  private nativeBackend: NativeOnnxBackend | null = null;
  private modelBackends = new Map<string, McrInferenceBackend>();
  private modelProviders = new Map<string, string[]>();
  private loadedKeys = new Set<string>();
  private loadingPromises = new Map<string, Promise<string[]>>();
  private customMetaCache = new Map<string, { engine: McrAiEngineKind; vaultKey: string; fileName: string }>();
  private marsPlannedDiscard = new Map<string, { tile: number; eventsLen: number }>();
  private kdensFoldLatch = new Map<string, { folded: boolean; lastEventsLen: number }>();
  private dealInLoadTried = false;
  private dealInAvailable = false;

  private getWebBackend(): WebWorkerOnnxBackend {
    if (!this.webBackend) this.webBackend = new WebWorkerOnnxBackend();
    return this.webBackend;
  }

  private getNativeBackend(): NativeOnnxBackend | null {
    if (!isNativeOnnxAvailable()) return null;
    if (!this.nativeBackend) this.nativeBackend = new NativeOnnxBackend();
    return this.nativeBackend;
  }

  private getBackendForModel(modelKey: string): McrInferenceBackend {
    return this.modelBackends.get(modelKey) ?? this.getWebBackend();
  }

  getActiveProviderLabel(): string {
    for (const provs of this.modelProviders.values()) {
      if (provs.length > 0 && provs[0] !== 'wasm') return provs[0];
    }
    const nativeInfo = getNativeAppInfo();
    if (nativeInfo?.providerLabel) return nativeInfo.providerLabel;
    return 'WASM SIMD';
  }

  /** Resolve catalog or custom model files and load into native ORT or Web Worker backend */
  async ensureModelLoaded(rawModelId: string): Promise<{ loaded: boolean; engine: McrAiEngineKind; providers: string[] }> {
    const modelId = normalizeMcrModelId(rawModelId);
    const cat = MCR_MODEL_MAP.get(modelId);
    if (cat?.engine === 'heuristic') {
      return { loaded: true, engine: 'heuristic', providers: ['ts-heuristic'] };
    }
    if (cat?.engine === 'botzone_bridge') {
      return { loaded: true, engine: 'botzone_bridge', providers: ['http-bridge'] };
    }

    if (this.loadedKeys.has(modelId)) {
      const eng = cat?.engine ?? this.customMetaCache.get(modelId)?.engine ?? 'resfused38';
      return { loaded: true, engine: eng, providers: this.modelProviders.get(modelId) ?? ['cached'] };
    }

    const existingPromise = this.loadingPromises.get(modelId);
    if (existingPromise) {
      const providers = await existingPromise;
      const eng = cat?.engine ?? this.customMetaCache.get(modelId)?.engine ?? 'resfused38';
      return { loaded: true, engine: eng, providers };
    }

    const loadTask = (async (): Promise<string[]> => {
      const nativeBe = this.getNativeBackend();
      const files: BackendModelFile[] = [];
      let allOnnx = true;

      if (cat) {
        for (let i = 0; i < cat.localFiles.length; i++) {
          const localName = cat.localFiles[i];
          // Fast zero-copy path on Native App: file already resides on OS disk (`models/<fileName>`)
          if (nativeBe && localName.endsWith('.onnx') && (await hasNativeModelFile(localName))) {
            files.push({ fileName: localName, format: 'onnx' });
            continue;
          }
          let found = await resolveModelFileBytes(localName);
          if (!found && cat.remoteUrls?.[i]) {
            const fallbackName = cat.remoteUrls[i].split('/').pop()!;
            found = await resolveModelFileBytes(fallbackName);
          }
          if (!found) {
            throw new Error(`모델 파일이 준비되지 않았습니다: ${localName}`);
          }
          if (found.format !== 'onnx') allOnnx = false;
          files.push({ fileName: localName, format: found.format, bytes: found.bytes });
        }
      } else {
        const all = await listVaultModels();
        const foundMeta = all.find((m) => m.customModelId === modelId || m.key === modelId);
        if (!foundMeta) throw new Error(`등록되지 않은 모델: ${modelId}`);
        this.customMetaCache.set(modelId, {
          engine: foundMeta.customEngine ?? 'resfused38',
          vaultKey: foundMeta.key,
          fileName: foundMeta.fileName,
        });
        const fmt = foundMeta.fileName.endsWith('.npz') ? 'npz' : 'onnx';
        if (fmt !== 'onnx') allOnnx = false;
        const diskFileName = foundMeta.key.replace(/[^a-zA-Z0-9._-]/g, '_');
        if (nativeBe && fmt === 'onnx' && (await hasNativeModelFile(diskFileName))) {
          files.push({ fileName: diskFileName, format: 'onnx' });
        } else {
          const bytes = await loadModelBytesFromVault(foundMeta.key);
          if (!bytes) throw new Error(`모델 바이트 로드 실패: ${foundMeta.fileName}`);
          files.push({ fileName: diskFileName, format: fmt, bytes });
        }
      }

      // Prefer Native ONNX Runtime (DirectML / CoreML / NNAPI / XNNPACK / Multi-thread CPU)
      // On older Android OTA APKs without native inferHzl96, skip native load for hzl96 -> Web Worker.
      const nativeSupportsThisEngine =
        !(cat?.engine === 'hzl96' && nativeBe?.kind === 'android-ort' && typeof window.JakyeonAndroid?.inferHzl96 !== 'function');
      if (nativeBe && allOnnx && nativeSupportsThisEngine) {
        try {
          const providers = await nativeBe.loadModel(modelId, files);
          this.modelBackends.set(modelId, nativeBe);
          this.modelProviders.set(modelId, providers);
          this.loadedKeys.add(modelId);
          return providers;
        } catch (nativeErr) {
          console.warn(
            `[LiveMcrAiPool] Native ONNX load failed for ${modelId}, falling back to Web Worker ONNX:`,
            nativeErr,
          );
          // Populate missing bytes before Web Worker fallback (never fall back to heuristic!)
          for (const f of files) {
            if (!f.bytes) {
              const loaded = await resolveModelFileBytes(f.fileName);
              if (!loaded) throw nativeErr;
              f.bytes = loaded.bytes;
            }
          }
        }
      }

      const webBe = this.getWebBackend();
      const providers = await webBe.loadModel(modelId, files);
      this.modelBackends.set(modelId, webBe);
      this.modelProviders.set(modelId, providers);
      this.loadedKeys.add(modelId);
      return providers;
    })();

    this.loadingPromises.set(modelId, loadTask);
    try {
      const providers = await loadTask;
      const eng = cat?.engine ?? this.customMetaCache.get(modelId)?.engine ?? 'resfused38';
      return { loaded: true, engine: eng, providers };
    } finally {
      this.loadingPromises.delete(modelId);
    }
  }

  private async runBotzoneBridge(ctx: AiDecisionContext): Promise<AiDecisionOutput> {
    const start = performance.now();
    const base = getBotzoneBridgeUrl().replace(/\/+$/, '');
    const resp = await fetch(`${base}/act`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        seat: ctx.seat,
        roundWind: ctx.roundWind,
        hand: ctx.hand.map(tileIdToBotzone),
        phase: ctx.phase,
        wallRemaining: ctx.wallRemaining,
        events: ctx.roundEvents,
        legalActions: ctx.legalActions,
      }),
    });
    if (!resp.ok) throw new Error(`Bridge HTTP ${resp.status}`);
    const data = (await resp.json()) as { actionIndex?: number };
    const idx = Math.max(0, Math.min(ctx.legalActions.length - 1, Number(data.actionIndex ?? 0)));
    const chosen = ctx.legalActions[idx];
    return {
      chosen,
      candidates: [{ action: chosen, label: formatActionLabelKo(chosen), prob: 1 }],
      latencyMs: performance.now() - start,
      engineLabel: 'local-botzone-bridge',
    };
  }

  async chooseAction(rawModelId: string, ctx: AiDecisionContext, allowPlannedFollowUp = true): Promise<AiDecisionOutput> {
    const modelId = normalizeMcrModelId(rawModelId);
    // Forced single action or Flower/Hu check
    if (ctx.legalActions.length === 1) {
      const act = ctx.legalActions[0];
      return {
        chosen: act,
        candidates: [{ action: act, label: formatActionLabelKo(act), prob: 1 }],
        latencyMs: 0,
        engineLabel: modelId,
      };
    }
    const flowerAct = ctx.legalActions.find((a) => a.type === 'flower');
    if (flowerAct) {
      return {
        chosen: flowerAct,
        candidates: [{ action: flowerAct, label: formatActionLabelKo(flowerAct), prob: 1 }],
        latencyMs: 0,
        engineLabel: modelId,
      };
    }
    // Official Botzone MCR wrapper parity: always take a legal 8+ fan Hu immediately
    // (danger-specialist checkpoints like FieldClone are fine-tuned on non-Hu decisions only).
    const huAct = ctx.legalActions.find((a) => a.type === 'hu');
    if (huAct) {
      return {
        chosen: huAct,
        candidates: [{ action: huAct, label: formatActionLabelKo(huAct), prob: 1 }],
        latencyMs: 0,
        engineLabel: modelId,
      };
    }

    const cat: McrModelCatalogEntry | undefined = MCR_MODEL_MAP.get(modelId);
    if (cat?.engine === 'heuristic') {
      return runHeuristicBot(modelId, ctx);
    }

    if (cat?.engine === 'botzone_bridge') {
      try {
        return await this.runBotzoneBridge(ctx);
      } catch {
        // Clean fallback to tactical heuristic if bridge isn't running
        const fb = runHeuristicBot('builtin-tactical', ctx);
        return { ...fb, engineLabel: `${modelId} (브리지 미연결→전술봇 폴백)` };
      }
    }

    // Neural model inference via active backend (Native ORT or Web Worker)
    const start = performance.now();
    try {
      const { engine } = await this.ensureModelLoaded(modelId);
      const backend = this.getBackendForModel(modelId);

      if (engine === 'resfused38' || engine === 'resfused38_fold') {
        if (engine === 'resfused38_fold' && allowPlannedFollowUp) {
          const foldKey = `${modelId}::${ctx.seat}`;
          const prev = this.kdensFoldLatch.get(foldKey);
          const curEvents = ctx.roundEvents.length;
          // Reset fold latch cleanly whenever a new round starts (event sequence resets)
          const wasFolded = prev && curEvents >= prev.lastEventsLen ? prev.folded : false;
          const foldRes = evaluateKdensFoldPolicy(ctx, wasFolded);
          this.kdensFoldLatch.set(foldKey, { folded: foldRes.folded, lastEventsLen: curEvents });
          if (foldRes.action) {
            return {
              chosen: foldRes.action,
              candidates: [{ action: foldRes.action, label: formatActionLabelKo(foldRes.action), prob: 1 }],
              latencyMs: performance.now() - start,
              engineLabel: `${modelId} (철벽 하차)`,
            };
          }
        }
        const enc = encodeCaiest38(ctx);
        const logits = await backend.inferResfused38(modelId, enc.obs, enc.mask);
        const candidates = logitsToRankedCandidates(logits, enc.idxToAction);
        return {
          chosen: candidates[0]?.action ?? ctx.legalActions[0],
          candidates,
          latencyMs: performance.now() - start,
          engineLabel: modelId,
        };
      }

      if (engine === 'arthals60') {
        const enc = encodeArthals60(ctx);
        const logits = await backend.inferArthals60(modelId, enc.obs, enc.vec, enc.mask);
        const candidates = logitsToRankedCandidates(logits, enc.idxToAction);
        return {
          chosen: candidates[0]?.action ?? ctx.legalActions[0],
          candidates,
          latencyMs: performance.now() - start,
          engineLabel: modelId,
        };
      }

      if (engine === 'hzl96') {
        const enc = encodeHzl96(ctx);
        const logits = await backend.inferHzl96(modelId, enc.obs, enc.vec, enc.mask);
        const candidates = logitsToRankedCandidates(logits, enc.idxToAction);
        return {
          chosen: candidates[0]?.action ?? ctx.legalActions[0],
          candidates,
          latencyMs: performance.now() - start,
          engineLabel: modelId,
        };
      }

      if (engine === 'mars_token') {
        const planKey = `${modelId}::${ctx.seat}`;
        // If Mars just selected a joint (CHI/PON + follow-up discard) on the previous claim step,
        // execute its exact planned follow-up discard immediately on the post-claim turn.
        if (allowPlannedFollowUp && ctx.phase === 'turn' && ctx.drawnTile === null) {
          const planned = this.marsPlannedDiscard.get(planKey);
          this.marsPlannedDiscard.delete(planKey);
          if (planned && Math.abs(ctx.roundEvents.length - planned.eventsLen) <= 2) {
            const match = ctx.legalActions.find(
              (a) => a.type === 'discard' && a.tile === planned.tile,
            );
            if (match) {
              return {
                chosen: match,
                candidates: [{ action: match, label: formatActionLabelKo(match), prob: 1 }],
                latencyMs: performance.now() - start,
                engineLabel: modelId,
              };
            }
          }
        } else if (allowPlannedFollowUp && ctx.phase === 'turn') {
          this.marsPlannedDiscard.delete(planKey);
        }

        const enc = encodeMarsTokenV2(ctx);
        const numExpanded = enc.expandedActions.length;
        if (numExpanded === 0) {
          const act = ctx.legalActions[0];
          return {
            chosen: act,
            candidates: [{ action: act, label: formatActionLabelKo(act), prob: 1 }],
            latencyMs: performance.now() - start,
            engineLabel: modelId,
          };
        }
        const res = await backend.inferMarsToken(
          modelId,
          enc.features,
          enc.featureMask,
          enc.actions,
          enc.actionMask,
          enc.actionTokenMask,
          numExpanded,
        );
        const logits = res.logits;
        const valueArr = res.value ?? null;
        const outcomeArr = res.outcome ?? null;
        const fanArr = res.fanLogits ?? null;
        const actOutArr = res.actionOutcome ?? null;
        const actFanArr = res.actionFanLogits ?? null;

        // Track best expanded variant per unique McrLegalAction (1:1 parity with upstream argmax)
        const numLegal = enc.legalActions.length;
        const bestExpIdxByLegal = new Int32Array(numLegal).fill(-1);
        const bestLogitByLegal = new Float32Array(numLegal).fill(-Infinity);
        let globalBestExpIdx = 0;
        let globalBestLogit = -Infinity;

        for (let ei = 0; ei < numExpanded; ei++) {
          const l = logits[ei];
          if (l > globalBestLogit) {
            globalBestLogit = l;
            globalBestExpIdx = ei;
          }
          const li = enc.expandedActions[ei].legalActionIndex;
          if (l > bestLogitByLegal[li]) {
            bestLogitByLegal[li] = l;
            bestExpIdxByLegal[li] = ei;
          }
        }

        if (allowPlannedFollowUp) {
          const winningExp = enc.expandedActions[globalBestExpIdx];
          if (winningExp?.followUpDiscardTile !== undefined) {
            this.marsPlannedDiscard.set(planKey, {
              tile: winningExp.followUpDiscardTile,
              eventsLen: ctx.roundEvents.length,
            });
          } else {
            this.marsPlannedDiscard.delete(planKey);
          }
        }

        // Compute softmax over each unique legal action's best variant logit so candidates[0]
        // always matches exact upstream argmax while keeping clean deduplicated probabilities.
        let maxL = -Infinity;
        for (let li = 0; li < numLegal; li++) {
          if (bestLogitByLegal[li] > maxL) maxL = bestLogitByLegal[li];
        }
        let sumExp = 0;
        const exps = new Float32Array(numLegal);
        for (let li = 0; li < numLegal; li++) {
          exps[li] = Math.exp(Math.max(-60, bestLogitByLegal[li] - maxL));
          sumExp += exps[li];
        }

        const handDealIn: Record<number, number> = {};
        const candidates: AiCandidateHint[] = enc.legalActions.map((act, li) => {
          const ei = bestExpIdxByLegal[li] >= 0 ? bestExpIdxByLegal[li] : 0;
          const hint: AiCandidateHint = {
            action: act,
            label: formatActionLabelKo(act),
            prob: sumExp > 0 ? exps[li] / sumExp : 1 / Math.max(1, numLegal),
          };
          if (actOutArr && ei * 4 + 3 < actOutArr.length) {
            hint.winProb = sigmoid(actOutArr[ei * 4 + 0]);
            hint.dealInProb = sigmoid(actOutArr[ei * 4 + 1]);
            hint.ev = actOutArr[ei * 4 + 2] * 64.0;
            hint.eightFanProb = sigmoid(actOutArr[ei * 4 + 3]);
            if (act.type === 'discard' && act.tile !== undefined && act.tile < 34) {
              handDealIn[act.tile] = hint.dealInProb;
            }
          }
          if (actFanArr && ei * 5 + 4 < actFanArr.length) {
            hint.fanBuckets = softmax5(actFanArr, ei * 5);
          }
          return hint;
        });
        candidates.sort((a, b) => b.prob - a.prob);

        const stateEval: AiStateEvaluation = {};
        if (valueArr && valueArr.length > 0) stateEval.valueEv = valueArr[0] * 64.0;
        if (outcomeArr && outcomeArr.length >= 4) {
          stateEval.winProb = sigmoid(outcomeArr[0]);
          stateEval.dealInProb = sigmoid(outcomeArr[1]);
          if (stateEval.valueEv === undefined) stateEval.valueEv = outcomeArr[2] * 64.0;
          stateEval.eightFanProb = sigmoid(outcomeArr[3]);
        }
        if (fanArr && fanArr.length >= 5) stateEval.fanBuckets = softmax5(fanArr, 0);
        if (Object.keys(handDealIn).length > 0) {
          stateEval.handDealIn = handDealIn;
          stateEval.dealInSource = 'mars_aux';
        }

        const chosen = enc.expandedActions[globalBestExpIdx]?.legalAction ?? candidates[0]?.action ?? ctx.legalActions[0];
        return {
          chosen,
          candidates,
          stateEval,
          latencyMs: performance.now() - start,
          engineLabel: modelId,
        };
      }
    } catch (err) {
      const name = cat?.name ?? modelId;
      console.error(`[LiveMcrAiPool] Neural model inference failed for ${modelId}:`, err);
      throw new Error(
        `딥러닝 AI 모델(${name})을 불러오지 못했습니다. 모델 보관함에서 설치 상태를 확인해 주세요. (${err instanceof Error ? err.message : String(err)})`,
      );
    }

    throw new Error(`지원하지 않는 딥러닝 AI 모델입니다: ${modelId}`);
  }

  /** Lazily load Dannibal DealIn-PC-V2 (12.3M-pair calibrated 8-fan Ron deal-in predictor) */
  async ensureDealInModelLoaded(): Promise<boolean> {
    if (this.dealInAvailable) return true;
    if (this.dealInLoadTried) return false;
    this.dealInLoadTried = true;
    try {
      const fileName = 'dealin_pc_v2.fp16.onnx';
      const nativeBe = this.getNativeBackend();
      if (nativeBe && (await hasNativeModelFile(fileName))) {
        const providers = await nativeBe.loadModel(DEALIN_MODEL_KEY, [
          { fileName, format: 'onnx' },
        ]);
        this.modelBackends.set(DEALIN_MODEL_KEY, nativeBe);
        this.modelProviders.set(DEALIN_MODEL_KEY, providers);
        this.loadedKeys.add(DEALIN_MODEL_KEY);
        this.dealInAvailable = true;
        return true;
      }

      const found = await resolveModelFileBytes(fileName);
      if (!found) return false;
      const targetBe = nativeBe ?? this.getWebBackend();
      const providers = await targetBe.loadModel(DEALIN_MODEL_KEY, [
        { fileName, format: 'onnx', bytes: found.bytes },
      ]);
      this.modelBackends.set(DEALIN_MODEL_KEY, targetBe);
      this.modelProviders.set(DEALIN_MODEL_KEY, providers);
      this.loadedKeys.add(DEALIN_MODEL_KEY);
      this.dealInAvailable = true;
      return true;
    } catch (err) {
      if (isNativeApp()) {
        console.warn('[LiveMcrAiPool] Native DealIn-PC-V2 load skipped:', err);
      } else {
        console.warn('[LiveMcrAiPool] DealIn-PC-V2 load skipped:', err);
      }
      return false;
    }
  }

  /** Predict exact 8-fan Ron deal-in probability for every unique discardable tile in hand */
  async predictHandDealIn(ctx: AiDecisionContext): Promise<Record<number, number> | null> {
    const discardTiles = Array.from(
      new Set(
        ctx.legalActions
          .filter((a) => a.type === 'discard' && a.tile !== undefined && a.tile < 34)
          .map((a) => a.tile!),
      ),
    );
    if (discardTiles.length === 0) return null;
    const ready = await this.ensureDealInModelLoaded();
    if (!ready) return null;

    const enc38 = encodeCaiest38(ctx);
    const B = discardTiles.length;
    const planeStride = 36; // 4 * 9
    const sampleStride = 39 * planeStride;
    const obsBatch = new Float32Array(B * sampleStride);

    for (let bi = 0; bi < B; bi++) {
      const base = bi * sampleStride;
      obsBatch.set(enc38.obs, base);
      const bzIdx = tileIdToBotzoneIdx(discardTiles[bi]);
      const row = Math.floor(bzIdx / 9);
      const col = bzIdx % 9;
      if (row >= 0 && row < 4 && col >= 0 && col < 9) {
        obsBatch[base + 38 * planeStride + row * 9 + col] = 1.0;
      }
    }

    const backend = this.getBackendForModel(DEALIN_MODEL_KEY);
    const probs = await backend.inferDealInBatch(DEALIN_MODEL_KEY, obsBatch, B);
    const out: Record<number, number> = {};
    for (let bi = 0; bi < B; bi++) {
      out[discardTiles[bi]] = Math.max(0, Math.min(1, probs[bi]));
    }
    return out;
  }

  /** Combined live assist & review evaluator: runs neural coach model + overlays calibrated DealIn-PC-V2! */
  async evaluateForAssist(
    modelId: string | null,
    ctx: AiDecisionContext,
    wantDealIn: boolean,
  ): Promise<AiDecisionOutput | null> {
    if (modelId && (isHeuristicModelId(modelId) || !isCoachAndReviewAllowedModelId(modelId))) {
      throw new Error(
        '초급·중급 휴리스틱 봇으로는 실시간 AI 코칭 및 패보 복기를 실행할 수 없습니다. 딥러닝 AI 모델을 사용해 주세요.',
      );
    }
    let out: AiDecisionOutput | null = null;
    if (modelId) {
      out = await this.chooseAction(modelId, ctx, false);
    }
    if (wantDealIn && ctx.phase === 'turn') {
      try {
        const pcDealIn = await this.predictHandDealIn(ctx);
        if (pcDealIn) {
          if (!out) {
            out = {
              chosen: ctx.legalActions[0],
              candidates: [],
              stateEval: { handDealIn: pcDealIn, dealInSource: 'dealin_pc_v2' },
              latencyMs: 0,
              engineLabel: 'dealin-pc-v2',
            };
          } else {
            out.stateEval = {
              ...(out.stateEval ?? {}),
              handDealIn: pcDealIn,
              dealInSource: 'dealin_pc_v2',
            };
            for (const c of out.candidates) {
              if (c.action.type === 'discard' && c.action.tile !== undefined && pcDealIn[c.action.tile] !== undefined) {
                c.dealInProb = pcDealIn[c.action.tile];
              }
            }
          }
        }
      } catch {
        // Keep Mars aux deal-in if DealIn-PC-V2 fails
      }
    }
    return out;
  }

  dispose(): void {
    this.webBackend?.dispose();
    this.webBackend = null;
    this.nativeBackend?.dispose();
    this.nativeBackend = null;
    this.modelBackends.clear();
    this.modelProviders.clear();
    this.loadedKeys.clear();
    this.loadingPromises.clear();
    this.marsPlannedDiscard.clear();
    this.kdensFoldLatch.clear();
  }
}
