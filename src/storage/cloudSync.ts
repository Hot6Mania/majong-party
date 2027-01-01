/**
 * Cross-Device Extreme-Compressed Cloud Sync Engine (`cloudSync.ts`) for 작연(雀宴).
 *
 * Modeled on `paipu-review`'s Local-First Cloud Sync (`cloudSync.ts`):
 *  - Encodes every SavedMatchRecord (all MCR rounds, walls, settlements, AND all AI reviews)
 *    with `MCRZ1` bit-level range coding + browser Gzip upload, and stores Brotli-11 on the OCI server.
 *  - Typical size reduction: **96–99%** (e.g., 450 KB JSON -> ~5–12 KB on server!).
 *  - Bidirectional reconciliation merges AI reviews performed on different devices (PC + Mobile)
 *    without losing either device's analysis, honors delete tombstones, and syncs user preferences.
 */

import { onlineClient, resolveOnlineApiBaseUrl } from '../online/onlineClient.ts';
import { diagLog } from './diagLogger.ts';
import {
  type SavedMatchRecord,
  deleteMatchRecord,
  getSavedMatchReviews,
  listMatchRecords,
  makeReviewCacheKey,
  saveMatchRecord,
  upsertSavedMatchReview,
} from './matchHistory.ts';
import { decodeSavedMatchBitPacked, encodeSavedMatchBitPacked } from './mcrSyncCodec.ts';
import { isDesktopNativeApp } from '../native/androidBridge.ts';
import { loadTableAppearance, saveTableAppearance } from './tableAppearance.ts';
import { type ThemePref, applyThemePref, getThemePref } from './theme.ts';

const LAST_SYNC_KEY = 'mp_cloud_last_sync_at_v1';
const AUTO_SYNC_KEY = 'mp_cloud_auto_sync_v1';
const STATS_CACHE_KEY = 'mp_cloud_sync_stats_v1';
const LOBBY_PREFS_KEY = 'mahjong_party_lobby_prefs_v1';

export interface CloudSyncStats {
  totalMatches: number;
  totalReviews: number;
  totalRawBytes: number;
  totalCompressedBytes: number;
  stateRawBytes?: number;
  stateCompressedBytes?: number;
}

export interface CloudSyncManifestItem {
  matchId: string;
  matchLength: SavedMatchRecord['matchLength'];
  savedAt: number;
  updatedAt: number;
  finalScores: [number, number, number, number];
  reviewCount: number;
  reviewKeys: string[];
  rawBytes: number;
  compressedBytes: number;
  deleted: boolean;
}

export interface CloudSyncReport {
  uploaded: number;
  downloaded: number;
  mergedReviews: number;
  deletedLocal: number;
  stateMerged: boolean;
  stats: CloudSyncStats;
  syncedAt: number;
}

export function getLastCloudSyncAt(): number {
  try {
    return Number(localStorage.getItem(LAST_SYNC_KEY) || '0') || 0;
  } catch {
    return 0;
  }
}

export function getCachedCloudSyncStats(): CloudSyncStats | null {
  try {
    const raw = localStorage.getItem(STATS_CACHE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as CloudSyncStats;
  } catch {
    return null;
  }
}

export function isAutoCloudSyncEnabled(): boolean {
  try {
    return localStorage.getItem(AUTO_SYNC_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setAutoCloudSyncEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(AUTO_SYNC_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
}

function getReviewKeysForRecord(rec: SavedMatchRecord): string[] {
  return getSavedMatchReviews(rec)
    .map((r) => makeReviewCacheKey(r.focusPlayerIdx, r.modelId))
    .sort();
}

async function gzipBytesIfSupported(bytes: Uint8Array): Promise<{ body: ArrayBuffer; isGzip: boolean }> {
  if (bytes.length >= 256 && typeof CompressionStream !== 'undefined') {
    try {
      const cs = new CompressionStream('gzip');
      const writer = cs.writable.getWriter();
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const writeP = writer.write(copy).then(() => writer.close());
      const out = await new Response(cs.readable).arrayBuffer();
      await writeP;
      return { body: out, isGzip: true };
    } catch {
      // fallback uncompressed MCRZ1 binary
    }
  }
  const plain = new Uint8Array(bytes.byteLength);
  plain.set(bytes);
  return { body: plain.buffer, isGzip: false };
}

function readSyncableLocalState(): Record<string, unknown> {
  const appearance = loadTableAppearance();
  // Exclude large custom base64 mat images from lightweight cloud state sync
  const compactAppearance = {
    mode: appearance.mode,
    matTheme: appearance.matTheme,
    customMatColor: appearance.customMatColor,
    customSurroundColor: appearance.customSurroundColor,
    backTheme: appearance.backTheme,
    customBackColor: appearance.customBackColor,
  };
  let lobbyPrefs: Record<string, unknown> | null = null;
  try {
    const raw = localStorage.getItem(LOBBY_PREFS_KEY);
    if (raw) lobbyPrefs = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    // ignore
  }
  return {
    theme: getThemePref(),
    appearance: compactAppearance,
    lobbyPrefs,
    updatedAt: Date.now(),
  };
}

function applyMergedRemoteState(remote: Record<string, unknown> | null): boolean {
  if (!remote || typeof remote !== 'object') return false;
  let changed = false;
  if (remote.theme === 'light' || remote.theme === 'dark' || remote.theme === 'system') {
    if (localStorage.getItem('mahjong_party_theme') === null) {
      applyThemePref(remote.theme as ThemePref, true);
      changed = true;
    }
  }
  if (remote.appearance && typeof remote.appearance === 'object') {
    const cur = loadTableAppearance();
    const rApp = remote.appearance as Record<string, unknown>;
    if (!localStorage.getItem('mahjong_party_table_appearance_v1')) {
      saveTableAppearance({
        ...cur,
        mode: isDesktopNativeApp() ? '3d' : rApp.mode === '2d' ? '2d' : '3d',
        matTheme: typeof rApp.matTheme === 'string' ? (rApp.matTheme as typeof cur.matTheme) : cur.matTheme,
        customMatColor: typeof rApp.customMatColor === 'string' ? rApp.customMatColor : '',
        customSurroundColor: typeof rApp.customSurroundColor === 'string' ? rApp.customSurroundColor : '',
        backTheme: typeof rApp.backTheme === 'string' ? (rApp.backTheme as typeof cur.backTheme) : cur.backTheme,
        customBackColor: typeof rApp.customBackColor === 'string' ? rApp.customBackColor : '',
      });
      changed = true;
    }
  }
  if (remote.lobbyPrefs && typeof remote.lobbyPrefs === 'object') {
    if (!localStorage.getItem(LOBBY_PREFS_KEY)) {
      try {
        localStorage.setItem(LOBBY_PREFS_KEY, JSON.stringify(remote.lobbyPrefs));
        changed = true;
      } catch {
        // ignore
      }
    }
  }
  return changed;
}

async function authFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = onlineClient.getToken();
  if (!token) throw new Error('로그인이 필요합니다.');
  const base = resolveOnlineApiBaseUrl();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  const resp = await fetch(`${base}${path}`, {
    ...init,
    headers,
    cache: 'no-store',
  });
  if (resp.status === 401) {
    throw new Error('로그인 세션이 만료되었어요. 다시 로그인해 주세요.');
  }
  return resp;
}

export async function pushStateToCloud(): Promise<void> {
  if (!onlineClient.getToken()) return;
  const payload = readSyncableLocalState();
  const rawBytes = new TextEncoder().encode(JSON.stringify(payload));
  const { body, isGzip } = await gzipBytesIfSupported(rawBytes);
  const resp = await authFetch('/api/sync/state', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      ...(isGzip ? { 'Content-Encoding': 'gzip' } : {}),
    },
    body,
  });
  if (!resp.ok) throw new Error(`설정 동기화 실패 (HTTP ${resp.status})`);
}

export async function pushMatchToCloud(
  rec: SavedMatchRecord,
): Promise<{ rawBytes: number; compressedBytes: number }> {
  if (!onlineClient.getToken()) {
    throw new Error('로그인이 필요합니다.');
  }
  const rawJsonBytes = new TextEncoder().encode(JSON.stringify(rec)).length;
  const mcrz1 = encodeSavedMatchBitPacked(rec);
  const { body, isGzip } = await gzipBytesIfSupported(mcrz1);
  const reviewKeys = getReviewKeysForRecord(rec);

  const resp = await authFetch(`/api/sync/matches/${encodeURIComponent(rec.id)}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/octet-stream',
      ...(isGzip ? { 'Content-Encoding': 'gzip' } : {}),
      'X-Raw-Bytes': String(rawJsonBytes),
      'X-Match-Length': rec.matchLength,
      'X-Saved-At': String(rec.savedAt),
      'X-Review-Keys': encodeURIComponent(JSON.stringify(reviewKeys)),
      'X-Final-Scores': JSON.stringify(rec.finalScores),
    },
    body,
  });
  const data = (await resp.json().catch(() => ({}))) as {
    ok?: boolean;
    rawBytes?: number;
    compressedBytes?: number;
    error?: string;
  };
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || `패보 업로드 실패 (HTTP ${resp.status})`);
  }
  return {
    rawBytes: data.rawBytes ?? rawJsonBytes,
    compressedBytes: data.compressedBytes ?? mcrz1.length,
  };
}

export async function pullMatchFromCloud(matchId: string): Promise<SavedMatchRecord> {
  const resp = await authFetch(`/api/sync/matches/${encodeURIComponent(matchId)}`);
  if (!resp.ok) throw new Error(`패보 다운로드 실패 (HTTP ${resp.status})`);
  const buf = new Uint8Array(await resp.arrayBuffer());
  return decodeSavedMatchBitPacked(buf);
}

export async function deleteMatchFromCloud(matchId: string): Promise<void> {
  if (!onlineClient.getToken()) return;
  const resp = await authFetch(`/api/sync/matches/${encodeURIComponent(matchId)}`, {
    method: 'DELETE',
  });
  if (!resp.ok) throw new Error(`클라우드 패보 삭제 실패 (HTTP ${resp.status})`);
}

let inflightSync: Promise<CloudSyncReport> | null = null;

/**
 * Full bidirectional extreme-compressed sync between local IndexedDB and OCI SQLite.
 */
export async function syncAllWithCloud(): Promise<CloudSyncReport> {
  if (inflightSync) return inflightSync;
  inflightSync = doSyncAllWithCloud().finally(() => {
    inflightSync = null;
  });
  return inflightSync;
}

async function doSyncAllWithCloud(): Promise<CloudSyncReport> {
  const resp = await authFetch('/api/sync/manifest');
  if (!resp.ok) throw new Error(`동기화 목록 조회 실패 (HTTP ${resp.status})`);
  const manifest = (await resp.json()) as {
    ok: boolean;
    state: Record<string, unknown> | null;
    stateUpdatedAt: number;
    matches: CloudSyncManifestItem[];
    stats: CloudSyncStats;
  };
  if (!manifest.ok) throw new Error('동기화 목록 응답 오류');

  const stateMerged = applyMergedRemoteState(manifest.state);
  if (!manifest.stateUpdatedAt || stateMerged) {
    await pushStateToCloud().catch(() => {});
  }

  const localList = await listMatchRecords();
  const localById = new Map(localList.map((r) => [r.id, r]));
  const remoteById = new Map(manifest.matches.map((m) => [m.matchId, m]));

  let uploaded = 0;
  let downloaded = 0;
  let mergedReviews = 0;
  let deletedLocal = 0;

  // 1. Apply remote deletions & pull missing or review-enriched remote matches
  for (const rem of manifest.matches) {
    const loc = localById.get(rem.matchId);
    if (rem.deleted) {
      if (loc && rem.updatedAt > loc.savedAt) {
        await deleteMatchRecord(loc.id, { fromSync: true });
        localById.delete(loc.id);
        deletedLocal++;
      }
      continue;
    }

    if (!loc) {
      const pulled = await pullMatchFromCloud(rem.matchId);
      await saveMatchRecord(pulled, { fromSync: true });
      localById.set(pulled.id, pulled);
      downloaded++;
      continue;
    }

    // Check if remote has AI reviews that local does not yet have
    const localKeys = new Set(getReviewKeysForRecord(loc));
    const missingOnLocal = rem.reviewKeys.filter((k) => !localKeys.has(k));
    const missingOnRemote = Array.from(localKeys).filter((k) => !rem.reviewKeys.includes(k));
    if (missingOnLocal.length > 0) {
      const pulled = await pullMatchFromCloud(rem.matchId);
      for (const rev of getSavedMatchReviews(pulled)) {
        const rk = makeReviewCacheKey(rev.focusPlayerIdx, rev.modelId);
        if (!localKeys.has(rk)) {
          upsertSavedMatchReview(loc, rev);
          localKeys.add(rk);
          mergedReviews++;
        }
      }
      await saveMatchRecord(loc, { fromSync: true });
      if (missingOnRemote.length > 0) {
        await pushMatchToCloud(loc);
        uploaded++;
      }
    } else if (missingOnRemote.length > 0) {
      await pushMatchToCloud(loc);
      uploaded++;
    }
  }

  // 2. Upload local matches missing from server
  for (const loc of localById.values()) {
    const rem = remoteById.get(loc.id);
    if (!rem || (rem.deleted && loc.savedAt > rem.updatedAt)) {
      await pushMatchToCloud(loc);
      uploaded++;
    }
  }

  // Refresh server compression stats
  let stats = manifest.stats;
  if (uploaded > 0) {
    try {
      const refreshed = await authFetch('/api/sync/manifest');
      if (refreshed.ok) {
        const rj = (await refreshed.json()) as { stats?: CloudSyncStats };
        if (rj.stats) stats = rj.stats;
      }
    } catch {
      // ignore
    }
  }

  const syncedAt = Date.now();
  try {
    localStorage.setItem(LAST_SYNC_KEY, String(syncedAt));
    localStorage.setItem(STATS_CACHE_KEY, JSON.stringify(stats));
  } catch {
    // ignore
  }

  diagLog.info(
    'sync:complete',
    `up=${uploaded} down=${downloaded} mergedRev=${mergedReviews} del=${deletedLocal} raw=${stats.totalRawBytes}B compressed=${stats.totalCompressedBytes}B`,
  );

  const report: CloudSyncReport = {
    uploaded,
    downloaded,
    mergedReviews,
    deletedLocal,
    stateMerged,
    stats,
    syncedAt,
  };
  if (typeof window !== 'undefined' && (downloaded > 0 || mergedReviews > 0 || deletedLocal > 0)) {
    window.dispatchEvent(new CustomEvent('mp-cloud-synced', { detail: report }));
  }
  return report;
}

/**
 * Publish any match + all its AI reviews in extreme-compressed `MCRZ1` + Brotli-11 format
 * to obtain a short cross-account share URL (`https://mahjong-party.cnabe.stream/share/<id>`).
 */
export async function publishSharedMatch(rec: SavedMatchRecord): Promise<{
  shareId: string;
  shareUrl: string;
  rawBytes: number;
  compressedBytes: number;
  reviewCount: number;
  deduplicated: boolean;
}> {
  const rawJsonBytes = new TextEncoder().encode(JSON.stringify(rec)).length;
  const mcrz1 = encodeSavedMatchBitPacked(rec);
  const { body, isGzip } = await gzipBytesIfSupported(mcrz1);
  const reviewCount = getSavedMatchReviews(rec).length;
  const base = resolveOnlineApiBaseUrl();
  const token = onlineClient.getToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
    'X-Raw-Bytes': String(rawJsonBytes),
    'X-Match-Length': rec.matchLength,
    'X-Round-Count': String(rec.rounds.length),
    'X-Review-Count': String(reviewCount),
  };
  if (isGzip) headers['Content-Encoding'] = 'gzip';
  if (token) headers.Authorization = `Bearer ${token}`;

  const resp = await fetch(`${base}/api/shares`, {
    method: 'POST',
    headers,
    body,
    cache: 'no-store',
  });
  const data = (await resp.json().catch(() => ({}))) as {
    ok?: boolean;
    shareId?: string;
    rawBytes?: number;
    compressedBytes?: number;
    deduplicated?: boolean;
    error?: string;
  };
  if (!resp.ok || !data.ok || !data.shareId) {
    throw new Error(data.error || `패보 공유 링크 생성에 실패했어요 (HTTP ${resp.status})`);
  }
  const origin =
    typeof window !== 'undefined' &&
    window.location.origin.startsWith('http') &&
    !window.location.origin.includes('appassets.androidplatform.net') &&
    !window.location.origin.includes('tauri.localhost')
      ? window.location.origin
      : 'https://mahjong-party.cnabe.stream';
  return {
    shareId: data.shareId,
    shareUrl: `${origin}/share/${encodeURIComponent(data.shareId)}`,
    rawBytes: data.rawBytes ?? rawJsonBytes,
    compressedBytes: data.compressedBytes ?? mcrz1.length,
    reviewCount,
    deduplicated: Boolean(data.deduplicated),
  };
}

/** Fetch & decode a shared `MCRZ1` + Brotli-11 paipu + AI reviews bundle by short share ID. */
export async function fetchSharedMatch(shareId: string): Promise<{
  record: SavedMatchRecord;
  rawBytes: number;
  compressedBytes: number;
}> {
  const base = resolveOnlineApiBaseUrl();
  const resp = await fetch(`${base}/api/shares/${encodeURIComponent(shareId.trim())}`, {
    cache: 'no-store',
  });
  if (!resp.ok) {
    throw new Error(resp.status === 404 ? '공유된 패보를 찾을 수 없어요.' : `패보 불러오기 실패 (HTTP ${resp.status})`);
  }
  const buf = new Uint8Array(await resp.arrayBuffer());
  const record = decodeSavedMatchBitPacked(buf);
  const rawBytes = Number(resp.headers.get('X-Raw-Bytes') || 0) || buf.length;
  const compressedBytes = Number(resp.headers.get('X-Compressed-Bytes') || 0) || buf.length;
  return { record, rawBytes, compressedBytes };
}

let autoSyncInstalled = false;
let statePushTimer: ReturnType<typeof setTimeout> | null = null;

export function installAutoCloudSyncListeners(onSynced?: () => void): void {
  if (autoSyncInstalled || typeof window === 'undefined') return;
  autoSyncInstalled = true;

  window.addEventListener('mp-match-saved', (ev) => {
    if (!isAutoCloudSyncEnabled() || !onlineClient.getToken()) return;
    const rec = (ev as CustomEvent<SavedMatchRecord>).detail;
    if (!rec?.id) return;
    void pushMatchToCloud(rec)
      .then(() => onSynced?.())
      .catch(() => {});
  });

  window.addEventListener('mp-match-deleted', (ev) => {
    if (!isAutoCloudSyncEnabled() || !onlineClient.getToken()) return;
    const id = (ev as CustomEvent<string>).detail;
    if (!id) return;
    void deleteMatchFromCloud(id)
      .then(() => onSynced?.())
      .catch(() => {});
  });

  window.addEventListener('mp-state-changed', () => {
    if (!isAutoCloudSyncEnabled() || !onlineClient.getToken()) return;
    if (statePushTimer) clearTimeout(statePushTimer);
    statePushTimer = setTimeout(() => {
      statePushTimer = null;
      void pushStateToCloud()
        .then(() => onSynced?.())
        .catch(() => {});
    }, 900);
  });

  // Immediately pull & merge cloud matches/AI reviews whenever user logs in on any device!
  window.addEventListener('mp-auth-logged-in', () => {
    if (!isAutoCloudSyncEnabled() || !onlineClient.getToken()) return;
    void syncAllWithCloud()
      .then(() => onSynced?.())
      .catch(() => {});
  });
}

// ---------------------------------------------------------------------------
// Local Offline Backup Export / Import
// ---------------------------------------------------------------------------

export async function exportLocalBackupPayload(): Promise<string> {
  const matches = await listMatchRecords();
  return JSON.stringify(
    {
      format: 'jakyeon-backup-v1',
      exportedAt: Date.now(),
      state: readSyncableLocalState(),
      matches,
    },
    null,
    2,
  );
}

export async function importLocalBackupPayload(rawJson: string): Promise<{ importedMatches: number }> {
  const parsed = JSON.parse(rawJson) as {
    format?: string;
    state?: Record<string, unknown>;
    matches?: SavedMatchRecord[];
  };
  if (!parsed || parsed.format !== 'jakyeon-backup-v1' || !Array.isArray(parsed.matches)) {
    throw new Error('올바른 작연 백업 파일이 아니에요.');
  }
  if (parsed.state) applyMergedRemoteState(parsed.state);
  let importedMatches = 0;
  for (const m of parsed.matches) {
    if (!m?.id || !Array.isArray(m.rounds)) continue;
    await saveMatchRecord(m);
    importedMatches++;
  }
  return { importedMatches };
}
