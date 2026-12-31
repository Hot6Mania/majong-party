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
  aiReview?: MatchAiReviewResult;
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

export async function saveMatchRecord(rec: SavedMatchRecord): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(rec);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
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

export async function deleteMatchRecord(id: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
