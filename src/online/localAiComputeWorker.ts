/**
 * Client-Side Public-Key Encrypted Local ONNX Neural AI Compute Worker.
 *
 * Why this exists:
 *  - OCI server CPU/RAM is intentionally kept ultra-lean for fast low-latency WebSocket routing.
 *  - Ranked (2-min consent AI fill) & high-tier Friend Room neural seats NEVER use weak
 *    heuristic bots (`builtin-*`). They strictly require 고급/최상급 neural ONNX models.
 *  - When the server delegates an AI turn via `ai_compute_req`, this worker:
 *      1. Decrypts the sealed AI decision context using its ephemeral in-memory RSA-OAEP private key.
 *      2. Runs the installed 고급/최상급 ONNX model locally via `LiveMcrAiPool` (WebGPU/WASM/Native).
 *      3. Encrypts `{ jobId, chosen, modelId, latencyMs }` with the server's RSA-OAEP-256 public key
 *         (`AES-256-GCM` hybrid envelope) and returns `ai_compute_res`.
 */

import type { AiDecisionContext, McrAiDecisionProvider } from '../session/types.ts';
import { diagLog } from '../storage/diagLogger.ts';
import {
  DEFAULT_COACH_MODEL_ID,
  type McrModelCatalogEntry,
  isHeuristicModelId,
  isNeuralCatalogEntry,
} from '../storage/mcrModelCatalog.ts';
import { listVaultModels } from '../storage/mcrModelVault.ts';
import { inspectAllModelStatuses } from '../ui/modelsView.ts';
import type { OnlineClient } from './onlineClient.ts';
import type { SealedCryptoEnvelope, ServerWsMessage } from './protocol.ts';

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export interface RankedNeuralReadiness {
  allReady: boolean;
  readyIds: string[];
  missingEntries: McrModelCatalogEntry[];
  totalRequired: number;
  totalMissingBytes: number;
}

/**
 * Inspect whether ALL catalog 고급/최상급 deep-learning neural models are installed locally.
 * Ranked (`단위전`) STRICTLY requires ALL 고급/최상급 neural models to be installed so
 * any delegated encrypted local AI compute job can run the exact model requested by the server.
 */
export async function inspectRankedNeuralReadiness(): Promise<RankedNeuralReadiness> {
  const [statuses, vaultFiles] = await Promise.all([
    inspectAllModelStatuses(),
    listVaultModels(),
  ]);
  const required = statuses.filter(
    (s) => isNeuralCatalogEntry(s.entry) && (s.entry.tier === '최상급' || s.entry.tier === '고급'),
  );
  const readyIds: string[] = [];
  const missingEntries: McrModelCatalogEntry[] = [];
  let totalMissingBytes = 0;

  for (const s of required) {
    if (s.ready) {
      readyIds.push(s.entry.id);
    } else {
      missingEntries.push(s.entry);
      totalMissingBytes += s.entry.sizeBytes;
    }
  }
  for (const v of vaultFiles) {
    if (v.customModelId && !isHeuristicModelId(v.customModelId) && !readyIds.includes(v.customModelId)) {
      readyIds.push(v.customModelId);
    }
  }

  return {
    allReady: required.length > 0 && missingEntries.length === 0,
    readyIds,
    missingEntries,
    totalRequired: required.length,
    totalMissingBytes,
  };
}

/** Returns all installed 고급/최상급 deep-learning neural model IDs (strictly excludes heuristic bots). */
export async function listInstalledHighTierNeuralIds(): Promise<string[]> {
  const r = await inspectRankedNeuralReadiness();
  return r.readyIds;
}

export class LocalEncryptedAiComputeBridge {
  private readonly client: OnlineClient;
  private readonly aiPool: McrAiDecisionProvider;
  private keyPair: CryptoKeyPair | null = null;
  private clientPublicKeySpkiB64 = '';
  private serverPublicKey: CryptoKey | null = null;
  private installedIds: string[] = [];
  private unsubMsg: (() => void) | null = null;
  private onVisibilityChange: (() => void) | null = null;
  private onNetworkOnline: (() => void) | null = null;
  private started = false;

  constructor(client: OnlineClient, aiPool: McrAiDecisionProvider) {
    this.client = client;
    this.aiPool = aiPool;
  }

  private isTouchMobileDevice(): boolean {
    if (typeof window === 'undefined') return false;
    try {
      return Boolean(window.matchMedia?.('(pointer: coarse)').matches);
    } catch {
      return false;
    }
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.unsubMsg = this.client.subscribeMessages((msg) => {
      void this.handleMessage(msg);
    });
    if (typeof document !== 'undefined') {
      this.onVisibilityChange = () => {
        // Mobile browsers suspend JS/WASM when backgrounded; tell server to seamlessly route AI compute elsewhere!
        if (!this.isTouchMobileDevice()) return;
        const paused = document.visibilityState === 'hidden';
        void this.refreshAndRegisterWorker(paused);
      };
      document.addEventListener('visibilitychange', this.onVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      this.onNetworkOnline = () => {
        void this.refreshAndRegisterWorker(false);
      };
      window.addEventListener('online', this.onNetworkOnline);
    }
  }

  private async ensureClientKeyPair(): Promise<void> {
    if (this.keyPair || typeof crypto === 'undefined' || !crypto.subtle) return;
    this.keyPair = await crypto.subtle.generateKey(
      {
        name: 'RSA-OAEP',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      false, // privateKey is non-extractable in browser memory!
      ['encrypt', 'decrypt'],
    );
    const spki = await crypto.subtle.exportKey('spki', this.keyPair.publicKey);
    this.clientPublicKeySpkiB64 = bytesToBase64(new Uint8Array(spki));
  }

  private async importServerPublicKey(spkiB64: string): Promise<void> {
    if (typeof crypto === 'undefined' || !crypto.subtle) return;
    const raw = base64ToBytes(spkiB64);
    this.serverPublicKey = await crypto.subtle.importKey(
      'spki',
      raw.buffer as ArrayBuffer,
      { name: 'RSA-OAEP', hash: 'SHA-256' },
      false,
      ['encrypt'],
    );
  }

  private async unsealRequest<T>(env: SealedCryptoEnvelope): Promise<T> {
    if (!this.keyPair) throw new Error('Client keypair missing');
    const encKeyBytes = base64ToBytes(env.encKey);
    const ivBytes = base64ToBytes(env.iv);
    const ctBytes = base64ToBytes(env.ciphertext);

    const rawAes = await crypto.subtle.decrypt(
      { name: 'RSA-OAEP' },
      this.keyPair.privateKey,
      encKeyBytes.buffer as ArrayBuffer,
    );
    const aesKey = await crypto.subtle.importKey('raw', rawAes, { name: 'AES-GCM' }, false, ['decrypt']);
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: ivBytes.buffer as ArrayBuffer },
      aesKey,
      ctBytes.buffer as ArrayBuffer,
    );
    return JSON.parse(new TextDecoder().decode(plainBuf)) as T;
  }

  private async sealResponse(payload: unknown): Promise<SealedCryptoEnvelope> {
    if (!this.serverPublicKey) throw new Error('Server public key missing');
    const aesKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plaintext = new TextEncoder().encode(JSON.stringify(payload));
    const ctBuf = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv.buffer as ArrayBuffer },
      aesKey,
      plaintext,
    );
    const rawAes = await crypto.subtle.exportKey('raw', aesKey);
    const encKeyBuf = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, this.serverPublicKey, rawAes);
    return {
      encKey: bytesToBase64(new Uint8Array(encKeyBuf)),
      iv: bytesToBase64(iv),
      ciphertext: bytesToBase64(new Uint8Array(ctBuf)),
    };
  }

  async refreshAndRegisterWorker(paused = false): Promise<string[]> {
    try {
      await this.ensureClientKeyPair();
      this.installedIds = await listInstalledHighTierNeuralIds();
      if (this.clientPublicKeySpkiB64) {
        this.client.sendWs({
          type: 'ai_worker_register',
          publicKeySpki: this.clientPublicKeySpkiB64,
          installedNeuralModels: this.installedIds,
          paused,
        });
      }
    } catch {
      // ignore on unsupported environments
    }
    return this.installedIds;
  }

  private pickNeuralModel(preferredModelId: string): string | null {
    if (this.installedIds.length === 0) return null;
    if (preferredModelId && !isHeuristicModelId(preferredModelId) && this.installedIds.includes(preferredModelId)) {
      return preferredModelId;
    }
    for (const pref of [
      'hzl-rlv6-m250',
      'kd10-s8',
      'rl-league-l7b',
      'kdens-s0',
      DEFAULT_COACH_MODEL_ID,
      'kdens3-master',
      'kdens3-fold',
      'mars-transformer-bc',
      'arthals-resnet20',
      'aug-bc-s0',
      'fieldclone-def',
    ]) {
      if (this.installedIds.includes(pref)) return pref;
    }
    return this.installedIds[0] ?? null;
  }

  private async handleMessage(msg: ServerWsMessage): Promise<void> {
    if (msg.type === 'auth_ok') {
      if (msg.serverPublicKeySpki) {
        await this.importServerPublicKey(msg.serverPublicKeySpki);
      }
      await this.refreshAndRegisterWorker();
      return;
    }

    if (msg.type === 'ai_compute_req') {
      try {
        if (this.installedIds.length === 0) {
          this.installedIds = await listInstalledHighTierNeuralIds();
        }
        const modelId = this.pickNeuralModel(msg.preferredModelId);
        if (!modelId || isHeuristicModelId(modelId)) {
          // Immediately notify server so it fails over to another peer in <20ms instead of waiting for timeout!
          this.client.sendWs({
            type: 'ai_compute_err',
            matchId: msg.matchId,
            jobId: msg.jobId,
            reason: 'no_neural_model',
          });
          return;
        }

        const reqData = await this.unsealRequest<{ jobId: string; ctx: AiDecisionContext }>(msg.envelope);
        if (reqData.jobId !== msg.jobId) {
          this.client.sendWs({
            type: 'ai_compute_err',
            matchId: msg.matchId,
            jobId: msg.jobId,
            reason: 'job_id_mismatch',
          });
          return;
        }

        const out = await this.aiPool.chooseAction(modelId, reqData.ctx);
        const envelope = await this.sealResponse({
          jobId: msg.jobId,
          chosen: out.chosen,
          modelId,
          latencyMs: out.latencyMs,
        });
        this.client.sendWs({
          type: 'ai_compute_res',
          matchId: msg.matchId,
          jobId: msg.jobId,
          envelope,
        });
        // Anti-cheat: record ONLY aggregate worker health (NEVER seat ID or per-turn timestamp!)
        diagLog.recordAiComputeHealth(true, out.latencyMs);
      } catch (err) {
        const rawReason = err instanceof Error ? err.message : 'failed';
        const safeErrCode = /decrypt|unseal|OperationError/i.test(rawReason)
          ? 'crypto_error'
          : /model|onnx|session|wasm/i.test(rawReason)
            ? 'model_error'
            : 'compute_failed';
        this.client.sendWs({
          type: 'ai_compute_err',
          matchId: msg.matchId,
          jobId: msg.jobId,
          reason: safeErrCode,
        });
        diagLog.recordAiComputeHealth(false);
        diagLog.warn('online:ai_worker_err', safeErrCode);
      }
    }
  }

  dispose(): void {
    this.unsubMsg?.();
    this.unsubMsg = null;
    if (this.onVisibilityChange && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
      this.onVisibilityChange = null;
    }
    if (this.onNetworkOnline && typeof window !== 'undefined') {
      window.removeEventListener('online', this.onNetworkOnline);
      this.onNetworkOnline = null;
    }
    this.started = false;
  }
}
