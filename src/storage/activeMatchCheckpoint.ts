/**
 * Persistent Active Match Checkpoint (`localStorage`).
 * Automatically saves the exact mid-match engine state (round, turn/순, hands, rivers,
 * melds, flowers, scores, pending actions) so leaving and returning or refreshing the page
 * seamlessly resumes on the exact same turn.
 */

import type { MatchLength, McrPlayerConfig, SerializedMcrGameState } from '../mcr/mcrGame.ts';
import type { LobbyMatchPrefs } from '../ui/lobbyView.ts';

const ACTIVE_MATCH_KEY = 'mahjong_party_active_match_v1';
const PAIPU_CURSOR_KEY = 'mahjong_party_paipu_cursor_v1';

export interface ActiveMatchCheckpoint {
  version: 1;
  savedAt: number;
  /** True if the user was actively on the tabletop (for seamless auto-restore on reload) */
  inTable: boolean;
  matchRecordId: string | null;
  matchLength: MatchLength;
  players: McrPlayerConfig[];
  prefs: LobbyMatchPrefs;
  engineState: SerializedMcrGameState;
}

export function saveActiveMatchCheckpoint(cp: ActiveMatchCheckpoint): void {
  try {
    localStorage.setItem(ACTIVE_MATCH_KEY, JSON.stringify(cp));
  } catch {
    // Ignore storage quota issues gracefully
  }
}

export function loadActiveMatchCheckpoint(): ActiveMatchCheckpoint | null {
  try {
    const raw = localStorage.getItem(ACTIVE_MATCH_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ActiveMatchCheckpoint>;
    if (
      parsed.version !== 1 ||
      !parsed.engineState ||
      parsed.engineState.version !== 1 ||
      !Array.isArray(parsed.players) ||
      parsed.players.length !== 4
    ) {
      return null;
    }
    // Never treat an already-finished match as an active resumable match
    if (parsed.engineState.phase === 'match_end') {
      clearActiveMatchCheckpoint();
      return null;
    }
    return parsed as ActiveMatchCheckpoint;
  } catch {
    return null;
  }
}

export function markActiveMatchInTable(inTable: boolean): void {
  const existing = loadActiveMatchCheckpoint();
  if (!existing) return;
  existing.inTable = inTable;
  existing.savedAt = Date.now();
  saveActiveMatchCheckpoint(existing);
}

export function clearActiveMatchCheckpoint(): void {
  try {
    localStorage.removeItem(ACTIVE_MATCH_KEY);
  } catch {
    // ignore
  }
}

export interface PaipuCursorState {
  roundIdx: number;
  stepIdx: number;
  focusPlayerIdx: number;
  updatedAt: number;
}

type PaipuCursorMap = Record<string, PaipuCursorState>;

export function savePaipuCursor(matchId: string, cursor: Omit<PaipuCursorState, 'updatedAt'>): void {
  try {
    const raw = localStorage.getItem(PAIPU_CURSOR_KEY);
    const map: PaipuCursorMap = raw ? (JSON.parse(raw) as PaipuCursorMap) : {};
    map[matchId] = { ...cursor, updatedAt: Date.now() };
    // Keep only the most recent 40 match cursors
    const entries = Object.entries(map).sort((a, b) => (b[1].updatedAt ?? 0) - (a[1].updatedAt ?? 0));
    const trimmed = Object.fromEntries(entries.slice(0, 40));
    localStorage.setItem(PAIPU_CURSOR_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore
  }
}

export function loadPaipuCursor(matchId: string): PaipuCursorState | null {
  try {
    const raw = localStorage.getItem(PAIPU_CURSOR_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as PaipuCursorMap;
    return map[matchId] ?? null;
  } catch {
    return null;
  }
}
