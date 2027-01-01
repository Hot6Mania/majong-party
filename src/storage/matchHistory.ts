/**
 * Local IndexedDB Match History & Replay storage for 작연(雀宴 · Mahjong Party).
 */

import type { MatchLength, McrPlayerConfig, McrRoundHistoryRecord } from '../mcr/mcrGame.ts';
import type { MatchAiReviewResult } from '../replay/mcrAiReview.ts';

const DB_NAME = 'mahjong-party-history';
const DB_VERSION = 1;
const STORE = 'matches';

export interface SavedMatchRecord {
  id: string;
  savedAt: number;
  matchLength: MatchLength;
  players: McrPlayerConfig[];
  finalScores: [number, number, number, number];
  rounds: McrRoundHistoryRecord[];
  botzoneJsonl: string;
  /** Legacy primary review (kept in sync with human player's most recent review) */
  aiReview?: MatchAiReviewResult;
  /** Per-player & per-model full-match AI reviews, keyed by `${playerIdx}::${modelId}` */
  aiReviewsByKey?: Record<string, MatchAiReviewResult>;
}

export function makeReviewCacheKey(playerIdx: number, modelId: string): string {
  return `${playerIdx}::${modelId}`;
}

export function getSavedMatchReviews(
  rec: SavedMatchRecord,
  playerIdx?: number,
): MatchAiReviewResult[] {
  const byKey = new Map<string, MatchAiReviewResult>();
  if (rec.aiReview) {
    byKey.set(makeReviewCacheKey(rec.aiReview.focusPlayerIdx, rec.aiReview.modelId), rec.aiReview);
  }
  if (rec.aiReviewsByKey) {
    for (const [k, v] of Object.entries(rec.aiReviewsByKey)) {
      if (v) byKey.set(k, v);
    }
  }
  const all = Array.from(byKey.values());
  if (playerIdx === undefined) return all;
  return all.filter((r) => r.focusPlayerIdx === playerIdx);
}

export function getSavedMatchReview(
  rec: SavedMatchRecord,
  playerIdx: number,
  modelId: string,
): MatchAiReviewResult | null {
  const key = makeReviewCacheKey(playerIdx, modelId);
  if (rec.aiReviewsByKey?.[key]) return rec.aiReviewsByKey[key];
  if (
    rec.aiReview &&
    rec.aiReview.focusPlayerIdx === playerIdx &&
    rec.aiReview.modelId === modelId
  ) {
    return rec.aiReview;
  }
  return null;
}

export function upsertSavedMatchReview(
  rec: SavedMatchRecord,
  result: MatchAiReviewResult,
): void {
  if (!rec.aiReviewsByKey) rec.aiReviewsByKey = {};
  const key = makeReviewCacheKey(result.focusPlayerIdx, result.modelId);
  rec.aiReviewsByKey[key] = result;
  const humanIdx = rec.players.find((p) => p.isHuman)?.playerIdx ?? 0;
  if (result.focusPlayerIdx === humanIdx || !rec.aiReview) {
    rec.aiReview = result;
  }
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveMatchRecord(
  rec: SavedMatchRecord,
  opts?: { fromSync?: boolean },
): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(rec);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  if (!opts?.fromSync && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('mp-match-saved', { detail: rec }));
  }
}

export async function listMatchRecords(): Promise<SavedMatchRecord[]> {
  if (typeof indexedDB === 'undefined') return [];
  const db = await openDb();
  const rows = await new Promise<SavedMatchRecord[]>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => resolve((req.result as SavedMatchRecord[]) ?? []);
    req.onerror = () => reject(req.error);
  });
  return rows.sort((a, b) => b.savedAt - a.savedAt);
}

export async function deleteMatchRecord(
  id: string,
  opts?: { fromSync?: boolean },
): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  if (!opts?.fromSync && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('mp-match-deleted', { detail: id }));
  }
}

export async function clearAllMatchRecords(): Promise<number> {
  if (typeof indexedDB === 'undefined') return 0;
  const existing = await listMatchRecords();
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  return existing.length;
}
