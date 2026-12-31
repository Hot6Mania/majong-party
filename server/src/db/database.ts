/**
 * SQLite WAL Database Manager powered by Node 24 built-in `node:sqlite` (`DatabaseSync`).
 * Zero native C++ build dependencies across Linux x86_64, ARM64 (OCI Ampere), and WSL.
 */

import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { MatchLength, McrPlayerConfig, McrRoundHistoryRecord } from '../../../src/mcr/mcrGame.ts';
import type { OnlinePaipuDetailResponse, OnlinePaipuSummary } from '../../../src/online/protocol.ts';
import { CURRENT_SEASON } from '../../../src/online/tierMeta.ts';
import type { OnlineMatchMode, OnlineSeatRatingChange } from '../../../src/session/types.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = resolve(__dirname, 'schema.sql');

export class OnlineDatabase {
  readonly db: DatabaseSync;
  readonly dbPath: string;

  constructor(dbPath = ':memory:') {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(resolve(dbPath)), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    const sql = readFileSync(SCHEMA_PATH, 'utf8');
    this.db.exec(sql);
    // Ensure Season 0 ('S0' · 프리시즌) exists as active season
    this.db
      .prepare(`
        INSERT OR IGNORE INTO seasons (id, season_number, label_ko, sub_label_ko, starts_at, is_active)
        VALUES (?, ?, ?, ?, ?, 1)
      `)
      .run(
        CURRENT_SEASON.id,
        CURRENT_SEASON.number,
        CURRENT_SEASON.labelKo,
        CURRENT_SEASON.subLabelKo,
        Date.now(),
      );
  }

  /** Run a callback inside an atomic SQLite transaction */
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const res = fn();
      this.db.exec('COMMIT');
      return res;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback failure
      }
      throw err;
    }
  }

  saveActiveCheckpoint(matchId: string, stateJson: string): void {
    const stmt = this.db.prepare(`
      INSERT INTO active_match_checkpoints (match_id, state_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(match_id) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at
    `);
    stmt.run(matchId, stateJson, Date.now());
  }

  deleteActiveCheckpoint(matchId: string): void {
    this.db.prepare('DELETE FROM active_match_checkpoints WHERE match_id = ?').run(matchId);
  }

  listActiveCheckpoints(): Array<{ matchId: string; stateJson: string; updatedAt: number }> {
    const rows = this.db
      .prepare('SELECT match_id, state_json, updated_at FROM active_match_checkpoints ORDER BY updated_at DESC')
      .all() as Array<{ match_id: string; state_json: string; updated_at: number }>;
    return rows.map((r) => ({ matchId: r.match_id, stateJson: r.state_json, updatedAt: r.updated_at }));
  }

  createMatchRecord(params: {
    matchId: string;
    mode: OnlineMatchMode;
    tournamentId?: string | null;
    matchLength: MatchLength;
    timeBaseSec: number;
    timeBankSec: number;
    humanCount: number;
    spectateDelaySec: number;
    startedAt: number;
    players: Array<{
      playerIdx: number;
      userId?: string | null;
      displayName: string;
      voiceId: string;
      isAi: boolean;
      aiModelId?: string | null;
      ratingBefore?: number | null;
    }>;
  }): void {
    this.transaction(() => {
      this.db
        .prepare(`
          INSERT INTO matches (
            id, season_id, mode, tournament_id, match_length, time_base_sec, time_bank_sec,
            human_count, spectate_delay_sec, status, started_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'playing', ?)
        `)
        .run(
          params.matchId,
          CURRENT_SEASON.id,
          params.mode,
          params.tournamentId ?? null,
          params.matchLength,
          params.timeBaseSec,
          params.timeBankSec,
          params.humanCount,
          params.spectateDelaySec,
          params.startedAt,
        );

      const insPlayer = this.db.prepare(`
        INSERT INTO match_players (
          match_id, player_idx, user_id, display_name, voice_id, is_ai, ai_model_id, rating_before
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const p of params.players) {
        insPlayer.run(
          params.matchId,
          p.playerIdx,
          p.userId ?? null,
          p.displayName,
          p.voiceId,
          p.isAi ? 1 : 0,
          p.aiModelId ?? null,
          p.ratingBefore ?? null,
        );
      }
    });
  }

  finalizeMatchRecord(params: {
    matchId: string;
    status: 'finished' | 'aborted';
    finishedAt: number;
    rounds: McrRoundHistoryRecord[];
    botzoneJsonl: string;
    finalScores: [number, number, number, number];
    placements: [number, number, number, number];
    ratingChanges: OnlineSeatRatingChange[];
    telemetryByPlayerIdx: Array<{ disconnectTurns: number; totalTurns: number; abandoned: boolean }>;
  }): void {
    const roundsGzip = gzipSync(Buffer.from(JSON.stringify(params.rounds), 'utf8'));
    const jsonlGzip = gzipSync(Buffer.from(params.botzoneJsonl, 'utf8'));

    this.transaction(() => {
      this.db
        .prepare('UPDATE matches SET status = ?, finished_at = ? WHERE id = ?')
        .run(params.status, params.finishedAt, params.matchId);

      const updPlayer = this.db.prepare(`
        UPDATE match_players
        SET final_score = ?, placement = ?, rating_before = ?, rating_after = ?, rating_delta = ?,
            disconnect_turns = ?, total_turns = ?, abandoned = ?
        WHERE match_id = ? AND player_idx = ?
      `);
      for (let i = 0; i < 4; i++) {
        const rc = params.ratingChanges.find((r) => r.playerIdx === i);
        const tel = params.telemetryByPlayerIdx[i] ?? { disconnectTurns: 0, totalTurns: 0, abandoned: false };
        updPlayer.run(
          params.finalScores[i] ?? 0,
          params.placements[i] ?? i + 1,
          rc?.before ?? null,
          rc?.after ?? null,
          rc?.delta ?? 0,
          tel.disconnectTurns,
          tel.totalTurns,
          tel.abandoned ? 1 : 0,
          params.matchId,
          i,
        );
      }

      this.db
        .prepare(`
          INSERT INTO match_paipu_blobs (match_id, rounds_gzip, botzone_jsonl_gzip, created_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(match_id) DO UPDATE SET
            rounds_gzip = excluded.rounds_gzip,
            botzone_jsonl_gzip = excluded.botzone_jsonl_gzip
        `)
        .run(params.matchId, roundsGzip, jsonlGzip, params.finishedAt);

      this.db.prepare('DELETE FROM active_match_checkpoints WHERE match_id = ?').run(params.matchId);
    });
  }

  listPaipuForUser(userId: string, limit = 30): OnlinePaipuSummary[] {
    const matchRows = this.db
      .prepare(`
        SELECT DISTINCT m.id, m.mode, m.match_length, m.started_at, m.finished_at
        FROM matches m
        JOIN match_players mp ON mp.match_id = m.id
        WHERE mp.user_id = ? AND m.status = 'finished'
        ORDER BY m.finished_at DESC
        LIMIT ?
      `)
      .all(userId, Math.max(1, Math.min(100, limit))) as Array<{
      id: string;
      mode: OnlineMatchMode;
      match_length: MatchLength;
      started_at: number;
      finished_at: number;
    }>;

    const getPlayers = this.db.prepare(`
      SELECT player_idx, user_id, display_name, is_ai, final_score, placement, rating_delta
      FROM match_players
      WHERE match_id = ?
      ORDER BY player_idx ASC
    `);

    return matchRows.map((m) => {
      const pRows = getPlayers.all(m.id) as Array<{
        player_idx: number;
        user_id: string | null;
        display_name: string;
        is_ai: number;
        final_score: number;
        placement: number | null;
        rating_delta: number;
      }>;
      return {
        matchId: m.id,
        mode: m.mode,
        matchLength: m.match_length,
        startedAt: m.started_at,
        finishedAt: m.finished_at ?? m.started_at,
        players: pRows.map((p) => ({
          playerIdx: p.player_idx,
          userId: p.user_id ?? undefined,
          name: p.display_name,
          isAi: Boolean(p.is_ai),
          score: p.final_score,
          placement: p.placement ?? p.player_idx + 1,
          ratingDelta: p.rating_delta,
        })),
      };
    });
  }

  getPaipuDetail(matchId: string): OnlinePaipuDetailResponse | null {
    const m = this.db
      .prepare('SELECT id, mode, match_length, started_at, finished_at FROM matches WHERE id = ? AND status = ?')
      .get(matchId, 'finished') as
      | { id: string; mode: OnlineMatchMode; match_length: MatchLength; started_at: number; finished_at: number }
      | undefined;
    if (!m) return null;

    const blob = this.db
      .prepare('SELECT rounds_gzip, botzone_jsonl_gzip FROM match_paipu_blobs WHERE match_id = ?')
      .get(matchId) as { rounds_gzip: Uint8Array; botzone_jsonl_gzip: Uint8Array } | undefined;
    if (!blob) return null;

    const pRows = this.db
      .prepare(`
        SELECT player_idx, user_id, display_name, voice_id, is_ai, ai_model_id,
               final_score, rating_before, rating_after, rating_delta, abandoned
        FROM match_players
        WHERE match_id = ?
        ORDER BY player_idx ASC
      `)
      .all(matchId) as Array<{
      player_idx: number;
      user_id: string | null;
      display_name: string;
      voice_id: string;
      is_ai: number;
      ai_model_id: string | null;
      final_score: number;
      rating_before: number | null;
      rating_after: number | null;
      rating_delta: number;
      abandoned: number;
    }>;

    const players: McrPlayerConfig[] = pRows.map((p) => ({
      playerIdx: p.player_idx,
      name: p.display_name,
      isHuman: !p.is_ai,
      aiModelId: p.ai_model_id ?? undefined,
      voiceId: p.voice_id || 'zundamon',
    }));
    const finalScores: [number, number, number, number] = [
      pRows[0]?.final_score ?? 0,
      pRows[1]?.final_score ?? 0,
      pRows[2]?.final_score ?? 0,
      pRows[3]?.final_score ?? 0,
    ];
    const ratingChanges: OnlineSeatRatingChange[] = pRows.map((p) => ({
      playerIdx: p.player_idx,
      userId: p.user_id ?? undefined,
      name: p.display_name,
      isAi: Boolean(p.is_ai),
      before: p.rating_before ?? 1500,
      after: p.rating_after ?? p.rating_before ?? 1500,
      delta: p.rating_delta,
      tierBefore: 'silver_2',
      tierAfter: 'silver_2',
      promoted: false,
      demoted: false,
      abandoned: Boolean(p.abandoned),
    }));

    const rounds = JSON.parse(gunzipSync(Buffer.from(blob.rounds_gzip)).toString('utf8')) as McrRoundHistoryRecord[];
    const botzoneJsonl = gunzipSync(Buffer.from(blob.botzone_jsonl_gzip)).toString('utf8');

    return {
      matchId: m.id,
      mode: m.mode,
      matchLength: m.match_length,
      startedAt: m.started_at,
      finishedAt: m.finished_at ?? m.started_at,
      players,
      finalScores,
      rounds,
      botzoneJsonl,
      ratingChanges,
    };
  }

  close(): void {
    this.db.close();
  }
}
