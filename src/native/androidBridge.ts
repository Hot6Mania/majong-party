/**
 * Unified Native App Bridge (Android Kotlin WebView `window.JakyeonAndroid` + Desktop Tauri v2).
 *
 * Completely no-op on normal web/PWA browsers.
 * Faithfully implements paipu-review's update, OTA, native storage, & native inference bridge contract:
 *  - Android: `WebViewAssetLoader` + zero-prompt `WebBundleManager` OTA + ForegroundService APK self-updater
 *             + `onnxruntime-android` (NNAPI / XNNPACK multi-threaded ARM64)
 *  - Desktop: Tauri v2 + Rust `ort` (DirectML / CoreML / Multi-threaded CPU) + NSIS `/S /R` auto-updater
 */

import { sha256Hex } from '../storage/mcrModelVault.ts';
import type { NativeUpdateReleaseEntry } from './updateNotes.ts';
import {
  desktopInvoke,
  getDesktopAppInfo,
  getDesktopPlatform,
  getDesktopPlatformLabel,
  isDesktopTauriEnv,
  type DesktopPlatform,
} from './desktopBridge.ts';

export type { NativeUpdateReleaseEntry } from './updateNotes.ts';
export { getDesktopPlatform, getDesktopPlatformLabel, type DesktopPlatform };

export interface NativeModelFileEntry {
  fileName: string;
  sizeBytes: number;
  modifiedAt: number;
}

export interface JakyeonAndroidBridge {
  getAppInfo(): string;
  setPlayFullscreen?(enabled: boolean): void;
  setOrientationMode?(mode: 'landscape' | 'portrait' | 'auto'): void;
  saveDownloadFile?(filename: string, content: string): string;
  // Native Model Filesystem Vault
  listNativeModels?(): string;
  hasNativeModel?(fileName: string): boolean;
  verifyNativeModel?(fileName: string, expectedSize: number, expectedSha256: string): boolean;
  writeModelChunk?(fileName: string, base64Chunk: string, append: boolean): boolean;
  deleteNativeModel?(fileName: string): boolean;
  downloadOfficialModel?(callbackId: string, fileName: string): void;
  // Native ONNX Runtime Inference
  loadOnnxModel?(callbackId: string, modelKey: string, fileNamesJson: string): void;
  inferResfused38?(callbackId: string, modelKey: string, obsB64: string, maskB64: string): void;
  inferArthals60?(
    callbackId: string,
    modelKey: string,
    obsB64: string,
    vecB64: string,
    maskB64: string,
  ): void;
  inferHzl96?(
    callbackId: string,
    modelKey: string,
    obsB64: string,
    vecB64: string,
    maskB64: string,
  ): void;
  inferMarsToken?(
    callbackId: string,
    modelKey: string,
    featuresB64: string,
    featureMaskB64: string,
    actionsB64: string,
    actionMaskB64: string,
    actionTokenMaskB64: string,
    numActions: number,
  ): void;
  inferDealInBatch?(
    callbackId: string,
    modelKey: string,
    obsBatchB64: string,
    batchSize: number,
  ): void;
  unloadOnnxModel?(modelKey: string): void;
  // Self-Updater & Web OTA (paipu-review spec)
  checkForUpdate(callbackId: string): void;
  downloadAndInstallUpdate(callbackId: string, apkUrl: string, version: string): void;
  downloadAndApplyOtaUpdate?(callbackId: string, otaUrl: string, version: string): void;
  markWebBootHealthy?(): void;
  getUpdateDownloadState?(): string;
  launchPendingUpdateInstall?(callbackId: string): void;
}

declare global {
  interface Window {
    JakyeonAndroid?: JakyeonAndroidBridge;
    __jakyeonNativeResolve?: (cbId: string, jsonStr: string) => void;
    __jakyeonNativeProgress?: (cbId: string, jsonStr: string) => void;
    __jakyeonOnAndroidBack?: () => 'handled' | 'root';
    __jakyeonNativeUpdateState?: (jsonStr: string) => void;
  }
}

export interface NativeAppInfo {
  versionName: string;
  versionCode: number;
  platform: 'android' | 'windows' | 'macos' | 'linux';
  arch?: string;
  nativeOnnx: boolean;
  providerLabel: string;
  storeBuild?: boolean;
  selfUpdateEnabled?: boolean;
  otaActive?: boolean;
  logicalCores?: number;
}

export interface NativeUpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  apkUrl: string;
  updateKind?: 'ota' | 'apk';
  otaUrl?: string;
  releaseNotes: string;
  releases?: NativeUpdateReleaseEntry[];
}

export interface NativeUpdateDownloadState {
  state: 'idle' | 'downloading' | 'applying' | 'ready' | 'error';
  version: string;
  progress: number;
  error: string;
  ready: boolean;
  kind?: 'ota' | 'apk';
}

const updateStateListeners = new Set<(state: NativeUpdateDownloadState) => void>();

let nextCbId = 1;
const pendingCbs = new Map<
  string,
  {
    resolve: (v: Record<string, unknown>) => void;
    reject: (e: Error) => void;
    onProgress?: (p: { completed: number; total: number; detail: string }) => void;
  }
>();

export function registerNativeProgressSlot(
  cbId: string,
  onProgress?: (p: { completed: number; total: number; detail: string }) => void,
): () => void {
  ensureNativeGlobals();
  pendingCbs.set(cbId, {
    resolve: () => {},
    reject: () => {},
    onProgress,
  });
  return () => {
    pendingCbs.delete(cbId);
  };
}

export function nextNativeCallbackId(prefix: string): string {
  return `${prefix}_${nextCbId++}`;
}

function parseUpdateDownloadState(raw: string): NativeUpdateDownloadState | null {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    const st = String(obj.state || 'idle');
    const state: NativeUpdateDownloadState['state'] =
      st === 'downloading' || st === 'applying' || st === 'ready' || st === 'error' ? st : 'idle';
    const rawKind = String(obj.kind || '');
    return {
      state,
      version: String(obj.version || ''),
      progress: Math.max(0, Math.min(100, Number(obj.progress || 0))),
      error: String(obj.error || ''),
      ready: Boolean(obj.ready),
      kind: rawKind === 'ota' ? 'ota' : rawKind === 'apk' ? 'apk' : undefined,
    };
  } catch {
    return null;
  }
}

export function ensureNativeGlobals(): void {
  if (typeof window === 'undefined') return;
  if (!window.__jakyeonNativeResolve) {
    window.__jakyeonNativeResolve = (cbId: string, jsonStr: string) => {
      const entry = pendingCbs.get(cbId);
      if (!entry) return;
      pendingCbs.delete(cbId);
      try {
        const parsed = JSON.parse(jsonStr) as Record<string, unknown>;
        if (parsed.ok) entry.resolve(parsed);
        else entry.reject(new Error(String(parsed.error || '네이티브 실행 오류')));
      } catch (err) {
        entry.reject(err instanceof Error ? err : new Error(String(err)));
      }
    };
  }
  if (!window.__jakyeonNativeProgress) {
    window.__jakyeonNativeProgress = (cbId: string, jsonStr: string) => {
      const entry = pendingCbs.get(cbId);
      if (!entry?.onProgress) return;
      try {
        const p = JSON.parse(jsonStr) as { completed: number; total: number; detail: string };
        entry.onProgress(p);
      } catch {
        // ignore
      }
    };
  }
  if (!window.__jakyeonNativeUpdateState) {
    window.__jakyeonNativeUpdateState = (jsonStr: string) => {
      const parsed = parseUpdateDownloadState(jsonStr);
      if (!parsed) return;
      for (const listener of updateStateListeners) {
        try {
          listener(parsed);
        } catch {
          // ignore
        }
      }
    };
  }
}

export function invokeAndroidCallback<T = Record<string, unknown>>(
  prefix: string,
  dispatch: (cbId: string) => void,
  onProgress?: (p: { completed: number; total: number; detail: string }) => void,
  timeoutMs = 120_000,
): Promise<T> {
  ensureNativeGlobals();
  const cbId = nextNativeCallbackId(prefix);
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (pendingCbs.delete(cbId)) {
        reject(new Error(`네이티브 요청 시간 초과 (${timeoutMs}ms)`));
      }
    }, timeoutMs);
    pendingCbs.set(cbId, {
      resolve: (v) => {
        clearTimeout(timer);
        resolve(v as T);
      },
      reject: (e) => {
        clearTimeout(timer);
        reject(e);
      },
      onProgress,
    });
    try {
      dispatch(cbId);
    } catch (err) {
      clearTimeout(timer);
      pendingCbs.delete(cbId);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export function isAndroidNativeApp(): boolean {
  return typeof window !== 'undefined' && Boolean(window.JakyeonAndroid);
}

export function isDesktopNativeApp(): boolean {
  return isDesktopTauriEnv();
}

export function isNativeApp(): boolean {
  return isAndroidNativeApp() || isDesktopNativeApp();
}

export function isNativeOnnxAvailable(): boolean {
  if (isDesktopNativeApp()) {
    return Boolean(getDesktopAppInfo()?.nativeOnnx ?? true);
  }
  if (isAndroidNativeApp()) {
    return (
      typeof window.JakyeonAndroid?.loadOnnxModel === 'function' &&
      Boolean(getNativeAppInfo()?.nativeOnnx ?? true)
    );
  }
  return false;
}

export function getNativeAppInfo(): NativeAppInfo | null {
  if (isDesktopNativeApp()) {
    const d = getDesktopAppInfo();
    if (!d) return null;
    return {
      versionName: d.versionName,
      versionCode: d.versionCode,
      platform: d.platform,
      arch: d.arch,
      nativeOnnx: d.nativeOnnx,
      providerLabel: d.providerLabel,
      storeBuild: d.storeBuild,
      selfUpdateEnabled: d.selfUpdateEnabled,
      logicalCores: d.logicalCores,
    };
  }
  if (!isAndroidNativeApp()) return null;
  try {
    const parsed = JSON.parse(window.JakyeonAndroid!.getAppInfo()) as Partial<NativeAppInfo>;
    return {
      versionName: String(parsed.versionName || '1.0.0'),
      versionCode: Number(parsed.versionCode || 0),
      platform: 'android',
      arch: parsed.arch,
      nativeOnnx: parsed.nativeOnnx !== false,
      providerLabel: String(parsed.providerLabel || 'Android ORT'),
      storeBuild: Boolean(parsed.storeBuild),
      selfUpdateEnabled: parsed.selfUpdateEnabled !== false,
      otaActive: Boolean(parsed.otaActive),
      logicalCores: parsed.logicalCores,
    };
  } catch {
    return null;
  }
}

export function isSelfUpdateEnabled(): boolean {
  if (!isNativeApp()) return false;
  const info = getNativeAppInfo();
  if (!info) return true;
  if (info.storeBuild === true || info.selfUpdateEnabled === false) return false;
  return true;
}

export function setNativePlayFullscreen(enabled: boolean): boolean {
  if (!isAndroidNativeApp()) return false;
  try {
    if (typeof window.JakyeonAndroid?.setPlayFullscreen === 'function') {
      window.JakyeonAndroid.setPlayFullscreen(enabled);
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

export function setNativeOrientationMode(mode: 'landscape' | 'portrait' | 'auto'): boolean {
  if (!isAndroidNativeApp()) return false;
  try {
    if (typeof window.JakyeonAndroid?.setOrientationMode === 'function') {
      window.JakyeonAndroid.setOrientationMode(mode);
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

export function registerNativeBackHandler(cb: () => 'handled' | 'root'): void {
  if (typeof window === 'undefined') return;
  window.__jakyeonOnAndroidBack = cb;
}

export function notifyNativeWebBootHealthy(): void {
  if (!isAndroidNativeApp()) return;
  try {
    window.JakyeonAndroid?.markWebBootHealthy?.();
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// Native Model Filesystem Vault Helpers (Zero-copy disk storage)
// ---------------------------------------------------------------------------

export async function listNativeModelFiles(): Promise<NativeModelFileEntry[]> {
  if (isDesktopNativeApp()) {
    try {
      return await desktopInvoke<NativeModelFileEntry[]>('desktop_list_native_models');
    } catch {
      return [];
    }
  }
  if (isAndroidNativeApp() && typeof window.JakyeonAndroid?.listNativeModels === 'function') {
    try {
      const raw = window.JakyeonAndroid.listNativeModels();
      const arr = JSON.parse(raw) as NativeModelFileEntry[];
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }
  return [];
}

export async function hasNativeModelFile(fileName: string): Promise<boolean> {
  if (isDesktopNativeApp()) {
    try {
      return await desktopInvoke<boolean>('desktop_has_native_model', { fileName });
    } catch {
      return false;
    }
  }
  if (isAndroidNativeApp() && typeof window.JakyeonAndroid?.hasNativeModel === 'function') {
    try {
      return Boolean(window.JakyeonAndroid.hasNativeModel(fileName));
    } catch {
      return false;
    }
  }
  return false;
}

export async function deleteNativeModelFile(fileName: string): Promise<boolean> {
  if (isDesktopNativeApp()) {
    try {
      return await desktopInvoke<boolean>('desktop_delete_native_model', { fileName });
    } catch {
      return false;
    }
  }
  if (isAndroidNativeApp() && typeof window.JakyeonAndroid?.deleteNativeModel === 'function') {
    try {
      return Boolean(window.JakyeonAndroid.deleteNativeModel(fileName));
    } catch {
      return false;
    }
  }
  return false;
}

/** Download an official model directly from GitHub Releases `models-v1` straight to native disk */
export async function downloadOfficialModelToNativeDisk(
  fileName: string,
  onProgress?: (loaded: number, total: number) => void,
): Promise<{ fileName: string; sizeBytes: number; sha256: string }> {
  if (isDesktopNativeApp()) {
    const cbId = nextNativeCallbackId('mdl');
    const unregister = registerNativeProgressSlot(cbId, (p) => {
      onProgress?.(p.completed, p.total);
    });
    try {
      return await desktopInvoke<{ fileName: string; sizeBytes: number; sha256: string }>(
        'desktop_download_official_model',
        { cbId, fileName },
      );
    } finally {
      unregister();
    }
  }
  if (isAndroidNativeApp() && typeof window.JakyeonAndroid?.downloadOfficialModel === 'function') {
    const res = await invokeAndroidCallback<{ fileName: string; sizeBytes: number; sha256: string }>(
      'mdl',
      (cbId) => window.JakyeonAndroid!.downloadOfficialModel!(cbId, fileName),
      (p) => onProgress?.(p.completed, p.total),
      300_000,
    );
    return {
      fileName: String(res.fileName || fileName),
      sizeBytes: Number(res.sizeBytes || 0),
      sha256: String(res.sha256 || ''),
    };
  }
  throw new Error('네이티브 모델 다운로드를 지원하지 않는 환경이에요.');
}

/** Write a custom `.onnx` model blob in chunks to native disk with SHA-256 verification */
export async function syncCustomModelToNativeDisk(
  fileName: string,
  bytes: Uint8Array,
): Promise<boolean> {
  if (
    !/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/.test(fileName) ||
    fileName.includes('..') ||
    bytes.byteLength === 0 ||
    bytes.byteLength > 256 * 1024 * 1024
  ) {
    return false;
  }
  const expectedSha256 = await sha256Hex(bytes);

  if (isDesktopNativeApp()) {
    const check = () =>
      desktopInvoke<boolean>('desktop_verify_native_model', {
        fileName,
        expectedSize: bytes.byteLength,
        expectedSha256,
      });
    if (await check()) return true;
    const CHUNK = 768 * 1024;
    for (let off = 0; off < bytes.byteLength; off += CHUNK) {
      const slice = bytes.subarray(off, Math.min(bytes.byteLength, off + CHUNK));
      let bin = '';
      for (let i = 0; i < slice.length; i++) bin += String.fromCharCode(slice[i]);
      const ok = await desktopInvoke<boolean>('desktop_write_model_chunk', {
        fileName,
        base64Chunk: btoa(bin),
        append: off > 0,
      });
      if (!ok) return false;
    }
    return check();
  }

  if (isAndroidNativeApp()) {
    const bridge = window.JakyeonAndroid!;
    if (typeof bridge.verifyNativeModel !== 'function' || typeof bridge.writeModelChunk !== 'function') {
      return false;
    }
    if (bridge.verifyNativeModel(fileName, bytes.byteLength, expectedSha256)) return true;
    const CHUNK = 384 * 1024;
    for (let off = 0; off < bytes.byteLength; off += CHUNK) {
      const slice = bytes.subarray(off, Math.min(bytes.byteLength, off + CHUNK));
      let bin = '';
      for (let i = 0; i < slice.length; i++) bin += String.fromCharCode(slice[i]);
      const ok = bridge.writeModelChunk(fileName, btoa(bin), off > 0);
      if (!ok) return false;
    }
    return bridge.verifyNativeModel(fileName, bytes.byteLength, expectedSha256);
  }

  return false;
}

// ---------------------------------------------------------------------------
// Self-Updater & OTA API (paipu-review exact contract)
// ---------------------------------------------------------------------------

function parseReleaseEntries(raw: unknown): NativeUpdateReleaseEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: NativeUpdateReleaseEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const version = String(obj.version || '').trim();
    if (!version) continue;
    out.push({
      version,
      notes: String(obj.notes || ''),
      publishedAt: obj.publishedAt ? String(obj.publishedAt) : undefined,
    });
  }
  return out;
}

export function getNativeUpdateDownloadState(): NativeUpdateDownloadState | null {
  if (!isAndroidNativeApp()) return null;
  try {
    const raw = window.JakyeonAndroid?.getUpdateDownloadState?.();
    if (!raw) return null;
    return parseUpdateDownloadState(raw);
  } catch {
    return null;
  }
}

export function subscribeNativeUpdateState(
  listener: (state: NativeUpdateDownloadState) => void,
): () => void {
  ensureNativeGlobals();
  updateStateListeners.add(listener);
  return () => updateStateListeners.delete(listener);
}

export async function launchPendingNativeUpdateInstall(): Promise<boolean> {
  if (!isAndroidNativeApp() || typeof window.JakyeonAndroid?.launchPendingUpdateInstall !== 'function') {
    return false;
  }
  const data = await invokeAndroidCallback<{ launched?: boolean }>(
    'inst',
    (cbId) => window.JakyeonAndroid!.launchPendingUpdateInstall!(cbId),
    undefined,
    60_000,
  );
  return data.launched === true;
}

export async function checkNativeUpdate(): Promise<NativeUpdateInfo> {
  ensureNativeGlobals();
  if (isDesktopNativeApp()) {
    const info = await desktopInvoke<NativeUpdateInfo>('desktop_check_update');
    return {
      ...info,
      releases: parseReleaseEntries(info.releases),
    };
  }
  if (!isAndroidNativeApp()) {
    throw new Error('네이티브 앱 환경이 아니에요.');
  }
  const d = await invokeAndroidCallback<Record<string, unknown>>(
    'upd',
    (cbId) => window.JakyeonAndroid!.checkForUpdate(cbId),
    undefined,
    30_000,
  );
  return {
    currentVersion: String(d.currentVersion || '1.0.0'),
    latestVersion: String(d.latestVersion || '1.0.0'),
    hasUpdate: Boolean(d.hasUpdate),
    apkUrl: String(d.apkUrl || ''),
    updateKind: d.updateKind === 'ota' ? 'ota' : 'apk',
    otaUrl: String(d.otaUrl || ''),
    releaseNotes: String(d.releaseNotes || ''),
    releases: parseReleaseEntries(d.releases),
  };
}

export async function installNativeUpdate(
  apkUrl: string,
  version: string,
  onProgress?: (pct: number) => void,
): Promise<{ launched: boolean }> {
  ensureNativeGlobals();
  if (isDesktopNativeApp()) {
    const cbId = nextNativeCallbackId('inst');
    const unregister = registerNativeProgressSlot(cbId, (p) => onProgress?.(p.completed));
    try {
      await desktopInvoke<boolean>('desktop_download_and_install_update', {
        cbId,
        apkUrl,
        version,
      });
    } finally {
      unregister();
    }
    return { launched: true };
  }
  if (!isAndroidNativeApp()) {
    throw new Error('네이티브 앱 환경이 아니에요.');
  }
  const d = await invokeAndroidCallback<{ launched?: boolean }>(
    'inst',
    (cbId) => window.JakyeonAndroid!.downloadAndInstallUpdate(cbId, apkUrl, version),
    (p) => onProgress?.(p.completed),
    300_000,
  );
  return { launched: d.launched === true };
}

export async function applyNativeOtaUpdate(
  otaUrl: string,
  version: string,
  onProgress?: (pct: number) => void,
): Promise<{ applied: boolean }> {
  if (!isAndroidNativeApp() || typeof window.JakyeonAndroid?.downloadAndApplyOtaUpdate !== 'function') {
    throw new Error('웹 업데이트를 지원하지 않는 환경이에요.');
  }
  const d = await invokeAndroidCallback<{ applied?: boolean }>(
    'inst',
    (cbId) => window.JakyeonAndroid!.downloadAndApplyOtaUpdate!(cbId, otaUrl, version),
    (p) => onProgress?.(p.completed),
    180_000,
  );
  return { applied: d.applied === true };
}

export interface TextDownloadResult {
  ok: boolean;
  via: 'android' | 'desktop' | 'web';
  location?: string;
  error?: string;
}

/** Cross-platform paipu/JSON file export (Android MediaStore / Desktop Downloads / Web Blob) */
export async function saveTextDownloadFile(
  filename: string,
  content: string,
  mime = 'application/x-ndjson;charset=utf-8',
): Promise<TextDownloadResult> {
  const safeName =
    String(filename || 'jakyeon-paipu.jsonl')
      .trim()
      .replace(/[\\/:*?"<>|]/g, '_') || 'jakyeon-paipu.jsonl';

  if (isAndroidNativeApp() && typeof window.JakyeonAndroid?.saveDownloadFile === 'function') {
    try {
      const raw = window.JakyeonAndroid.saveDownloadFile(safeName, content);
      const parsed = JSON.parse(raw) as { ok?: boolean; location?: string; error?: string };
      if (parsed.ok) {
        return { ok: true, via: 'android', location: parsed.location || safeName };
      }
      return { ok: false, via: 'android', error: parsed.error || '파일 저장에 실패했어요.' };
    } catch (err) {
      return {
        ok: false,
        via: 'android',
        error: err instanceof Error ? err.message : '파일 저장에 실패했어요.',
      };
    }
  }

  if (isDesktopNativeApp()) {
    try {
      const savedPath = await desktopInvoke<string>('desktop_save_download_file', {
        filename: safeName,
        content,
      });
      return { ok: true, via: 'desktop', location: savedPath || safeName };
    } catch (err) {
      return {
        ok: false,
        via: 'desktop',
        error: err instanceof Error ? err.message : '파일 저장에 실패했어요.',
      };
    }
  }

  try {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = safeName;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    window.setTimeout(() => a.remove(), 150);
    window.setTimeout(() => URL.revokeObjectURL(url), 10000);
    return { ok: true, via: 'web', location: safeName };
  } catch (err) {
    return {
      ok: false,
      via: 'web',
      error: err instanceof Error ? err.message : '파일 다운로드에 실패했어요.',
    };
  }
}
