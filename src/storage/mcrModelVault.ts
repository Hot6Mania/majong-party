/**
 * Local-First Model Vault (OPFS primary + IndexedDB fallback).
 * Stores downloaded or user-uploaded `.onnx` / `.npz` MCR model weights persistently
 * inside the browser, plus checks pre-prepared `/models/<filename>` static files.
 */

import {
  deleteNativeModelFile,
  downloadOfficialModelToNativeDisk,
  isNativeApp,
  listNativeModelFiles,
  syncCustomModelToNativeDisk,
} from '../native/androidBridge.ts';
import type { McrAiEngineKind, McrModelCatalogEntry } from './mcrModelCatalog.ts';

const IDB_NAME = 'mahjong-party-model-vault';
const IDB_VERSION = 1;
const META_STORE = 'model_meta';
const BLOB_STORE = 'model_blobs';
const OPFS_DIR = 'mahjong-party-models';

export interface StoredModelFileMeta {
  key: string; // e.g. 'kdens_s0.fp16.onnx' or 'custom:<id>'
  fileName: string;
  sizeBytes: number;
  sha256: string;
  storedIn: 'opfs' | 'idb' | 'native';
  savedAt: number;
  customModelId?: string;
  customName?: string;
  customEngine?: McrAiEngineKind;
}

function openVaultDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(BLOB_STORE)) {
        db.createObjectStore(BLOB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getOpfsDir(): Promise<FileSystemDirectoryHandle | null> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return null;
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(OPFS_DIR, { create: true });
  } catch {
    return null;
  }
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  try {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const hash = await crypto.subtle.digest('SHA-256', copy.buffer);
    return Array.from(new Uint8Array(hash))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return `len:${bytes.byteLength}`;
  }
}

export async function saveModelBytesToVault(
  key: string,
  fileName: string,
  bytes: Uint8Array,
  extra?: { customModelId?: string; customName?: string; customEngine?: McrAiEngineKind },
): Promise<StoredModelFileMeta> {
  const hash = await sha256Hex(bytes);
  let storedIn: 'opfs' | 'idb' | 'native' = 'idb';

  if (isNativeApp() && fileName.endsWith('.onnx')) {
    const safeDiskName = key.replace(/[^a-zA-Z0-9._-]/g, '_');
    const ok = await syncCustomModelToNativeDisk(safeDiskName, bytes);
    if (ok) storedIn = 'native';
  }

  if (storedIn !== 'native') {
    const opfsDir = await getOpfsDir();
    if (opfsDir) {
      try {
        const safeName = key.replace(/[^a-zA-Z0-9._-]/g, '_');
        const fh = await opfsDir.getFileHandle(safeName, { create: true });
        const writable = await fh.createWritable();
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        await writable.write(copy.buffer);
        await writable.close();
        storedIn = 'opfs';
      } catch {
        storedIn = 'idb';
      }
    }
  }

  const db = await openVaultDb();
  const meta: StoredModelFileMeta = {
    key,
    fileName,
    sizeBytes: bytes.byteLength,
    sha256: hash,
    storedIn,
    savedAt: Date.now(),
    ...extra,
  };

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([META_STORE, BLOB_STORE], 'readwrite');
    tx.objectStore(META_STORE).put(meta);
    if (storedIn === 'idb') {
      tx.objectStore(BLOB_STORE).put(bytes, key);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  return meta;
}

export async function loadModelBytesFromVault(key: string): Promise<Uint8Array | null> {
  if (typeof indexedDB === 'undefined') return null;
  const db = await openVaultDb();
  const meta = await new Promise<StoredModelFileMeta | undefined>((resolve, reject) => {
    const tx = db.transaction(META_STORE, 'readonly');
    const req = tx.objectStore(META_STORE).get(key);
    req.onsuccess = () => resolve(req.result as StoredModelFileMeta | undefined);
    req.onerror = () => reject(req.error);
  });
  if (!meta) return null;

  if (meta.storedIn === 'opfs') {
    const opfsDir = await getOpfsDir();
    if (opfsDir) {
      try {
        const safeName = key.replace(/[^a-zA-Z0-9._-]/g, '_');
        const fh = await opfsDir.getFileHandle(safeName);
        const file = await fh.getFile();
        return new Uint8Array(await file.arrayBuffer());
      } catch {
        // Fallback to IDB below
      }
    }
  }

  return new Promise<Uint8Array | null>((resolve, reject) => {
    const tx = db.transaction(BLOB_STORE, 'readonly');
    const req = tx.objectStore(BLOB_STORE).get(key);
    req.onsuccess = () => {
      const val = req.result;
      if (val instanceof Uint8Array) resolve(val);
      else if (val instanceof ArrayBuffer) resolve(new Uint8Array(val));
      else resolve(null);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function listVaultModels(): Promise<StoredModelFileMeta[]> {
  const idbList: StoredModelFileMeta[] =
    typeof indexedDB === 'undefined'
      ? []
      : await (async () => {
          const db = await openVaultDb();
          return new Promise<StoredModelFileMeta[]>((resolve, reject) => {
            const tx = db.transaction(META_STORE, 'readonly');
            const req = tx.objectStore(META_STORE).getAll();
            req.onsuccess = () => resolve((req.result as StoredModelFileMeta[]) ?? []);
            req.onerror = () => reject(req.error);
          });
        })();

  if (!isNativeApp()) return idbList;

  const nativeFiles = await listNativeModelFiles();
  if (nativeFiles.length === 0) return idbList;

  const byKey = new Map<string, StoredModelFileMeta>();
  for (const item of idbList) byKey.set(item.key, item);
  for (const nf of nativeFiles) {
    if (!byKey.has(nf.fileName)) {
      byKey.set(nf.fileName, {
        key: nf.fileName,
        fileName: nf.fileName,
        sizeBytes: nf.sizeBytes,
        sha256: '',
        storedIn: 'native',
        savedAt: nf.modifiedAt || Date.now(),
      });
    }
  }
  return Array.from(byKey.values());
}

export async function deleteVaultModel(key: string): Promise<void> {
  if (isNativeApp()) {
    const safeDiskName = key.replace(/[^a-zA-Z0-9._-]/g, '_');
    await deleteNativeModelFile(safeDiskName);
  }
  if (typeof indexedDB === 'undefined') return;
  const opfsDir = await getOpfsDir();
  if (opfsDir) {
    try {
      const safeName = key.replace(/[^a-zA-Z0-9._-]/g, '_');
      await opfsDir.removeEntry(safeName);
    } catch {
      // ignore
    }
  }
  const db = await openVaultDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([META_STORE, BLOB_STORE], 'readwrite');
    tx.objectStore(META_STORE).delete(key);
    tx.objectStore(BLOB_STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/** Delete every downloaded / user-uploaded model from Native disk, OPFS, and IndexedDB. */
export async function clearAllVaultModels(): Promise<{ deletedCount: number; freedBytes: number }> {
  const existing = await listVaultModels();
  const deletedCount = existing.length;
  const freedBytes = existing.reduce((sum, item) => sum + (item.sizeBytes || 0), 0);

  // 1. Delete native disk files (Android / Desktop Tauri)
  if (isNativeApp()) {
    const nativeFiles = await listNativeModelFiles();
    const names = new Set<string>([
      ...existing.map((m) => m.key.replace(/[^a-zA-Z0-9._-]/g, '_')),
      ...existing.map((m) => m.fileName.replace(/[^a-zA-Z0-9._-]/g, '_')),
      ...nativeFiles.map((nf) => nf.fileName),
    ]);
    for (const name of names) {
      if (name) {
        try {
          await deleteNativeModelFile(name);
        } catch {
          // continue best-effort
        }
      }
    }
  }

  // 2. Purge OPFS directory completely (catches any orphaned .onnx/.npz blobs too)
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.getDirectory) {
      const root = await navigator.storage.getDirectory();
      await root.removeEntry(OPFS_DIR, { recursive: true });
    }
  } catch {
    // Fallback: remove individual known entries if recursive delete isn't supported
    const opfsDir = await getOpfsDir();
    if (opfsDir) {
      for (const item of existing) {
        try {
          await opfsDir.removeEntry(item.key.replace(/[^a-zA-Z0-9._-]/g, '_'));
        } catch {
          // ignore
        }
      }
    }
  }

  // 3. Clear IndexedDB meta & blob stores
  if (typeof indexedDB !== 'undefined') {
    const db = await openVaultDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([META_STORE, BLOB_STORE], 'readwrite');
      tx.objectStore(META_STORE).clear();
      tx.objectStore(BLOB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  return { deletedCount, freedBytes };
}

const publicModelExistsCache = new Map<string, Promise<{ ok: boolean; sizeBytes: number }>>();

/** Check whether a pre-prepared static file exists under `/models/<fileName>` */
export async function checkPublicModelExists(fileName: string): Promise<{ ok: boolean; sizeBytes: number }> {
  // Native apps store ONNX weights on local OS disk (`listNativeModelFiles`), never in bundled static web assets
  if (isNativeApp()) {
    return { ok: false, sizeBytes: 0 };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ok: false, sizeBytes: 0 };
  }
  const cached = publicModelExistsCache.get(fileName);
  if (cached) return cached;

  const task = (async (): Promise<{ ok: boolean; sizeBytes: number }> => {
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ac ? setTimeout(() => ac.abort(), 1800) : null;
    try {
      const resp = await fetch(`/models/${encodeURIComponent(fileName)}`, {
        method: 'HEAD',
        signal: ac?.signal,
      });
      const ct = (resp.headers.get('content-type') || '').toLowerCase();
      if (!resp.ok || ct.includes('text/html')) return { ok: false, sizeBytes: 0 };
      const len = Number(resp.headers.get('content-length') || 0);
      return { ok: true, sizeBytes: len };
    } catch {
      return { ok: false, sizeBytes: 0 };
    } finally {
      if (timer) clearTimeout(timer);
    }
  })();

  publicModelExistsCache.set(fileName, task);
  return task;
}

/** Fetch bytes from Vault first, then `/models/<fileName>`, returning null if unavailable. */
export async function resolveModelFileBytes(fileName: string): Promise<{ bytes: Uint8Array; format: 'onnx' | 'npz' } | null> {
  const fromVault = await loadModelBytesFromVault(fileName);
  if (fromVault && fromVault.byteLength > 1024) {
    return { bytes: fromVault, format: fileName.endsWith('.npz') ? 'npz' : 'onnx' };
  }
  try {
    const resp = await fetch(`/models/${encodeURIComponent(fileName)}`);
    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    if (resp.ok && !ct.includes('text/html')) {
      const buf = new Uint8Array(await resp.arrayBuffer());
      if (buf.byteLength > 1024) {
        return { bytes: buf, format: fileName.endsWith('.npz') ? 'npz' : 'onnx' };
      }
    }
  } catch {
    // ignore
  }
  return null;
}

export async function downloadRemoteModelToVault(
  entry: McrModelCatalogEntry,
  onProgress?: (loaded: number, total: number, fileIdx: number, fileCount: number) => void,
): Promise<StoredModelFileMeta[]> {
  const urls = entry.remoteUrls ?? [];
  if (urls.length === 0) {
    throw new Error('이 모델은 직접 URL 다운로드 대신 `npm run prepare:models` 또는 수동 업로드를 사용해 주세요.');
  }
  const saved: StoredModelFileMeta[] = [];
  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
    const targetFileName = entry.localFiles[i] || url.split('/').pop() || `${entry.id}_${i}.onnx`;

    // Fast zero-copy direct streaming to native OS filesystem (`models/<fileName>`)
    if (isNativeApp() && targetFileName.endsWith('.onnx')) {
      const dl = await downloadOfficialModelToNativeDisk(targetFileName, (loaded, total) => {
        onProgress?.(loaded, total || entry.sizeBytes, i + 1, urls.length);
      });
      const meta: StoredModelFileMeta = {
        key: targetFileName,
        fileName: targetFileName,
        sizeBytes: dl.sizeBytes,
        sha256: dl.sha256,
        storedIn: 'native',
        savedAt: Date.now(),
      };
      if (typeof indexedDB !== 'undefined') {
        const db = await openVaultDb();
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(META_STORE, 'readwrite');
          tx.objectStore(META_STORE).put(meta);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      }
      saved.push(meta);
      continue;
    }

    const resp = await fetch(url);
    if (!resp.ok || !resp.body) {
      throw new Error(`다운로드 실패 (${resp.status}): ${targetFileName}`);
    }
    const total = Number(resp.headers.get('content-length') || 0);
    const reader = resp.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        loaded += value.byteLength;
        onProgress?.(loaded, total || entry.sizeBytes, i + 1, urls.length);
      }
    }
    const full = new Uint8Array(loaded);
    let offset = 0;
    for (const c of chunks) {
      full.set(c, offset);
      offset += c.byteLength;
    }
    const meta = await saveModelBytesToVault(targetFileName, targetFileName, full);
    saved.push(meta);
  }
  return saved;
}
