/**
 * SQLite WAL Database Manager powered by Node 24 built-in `node:sqlite` (`DatabaseSync`).
 * Zero native C++ build dependencies across Linux x86_64, ARM64 (OCI Ampere), and WSL.
 */

import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  brotliCompressSync,
  brotliDecompressSync,
  constants as zlibConstants,
  gunzipSync,
  gzipSync,
} from 'node:zlib';
import type { MatchLength, McrPlayerConfig, McrRoundHistoryRecord } from '../../../src/mcr/mcrGame.ts';
import type { OnlinePaipuDetailResponse, OnlinePaipuSummary } from '../../../src/online/protocol.ts';
import {
  createEmptyStatsBucket,
  createEmptyStatsMatrix,
  extractPerPlayerMatchStats,
  toStatsMatchLength,
  type OnlinePlayerStatsResponse,
  type StatsMatchLength,
  type UserModeStatsBucket,
} from '../../../src/online/statsTypes.ts';
import { CURRENT_SEASON, INITIAL_RATING, type TierCode, tierForRatingRaw } from '../../../src/online/tierMeta.ts';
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
    // Safe idempotent column migrations for existing live SQLite databases
    const safeAlter = (stmt: string) => {
      try {
        this.db.exec(stmt);
      } catch {
        // Column already exists
      }
    };
    safeAlter('ALTER TABLE users ADD COLUMN total_table_points REAL NOT NULL DEFAULT 0');
    safeAlter("ALTER TABLE users ADD COLUMN avatar_icon_id TEXT NOT NULL DEFAULT ''");
    safeAlter("ALTER TABLE users ADD COLUMN bio TEXT NOT NULL DEFAULT ''");
    safeAlter('ALTER TABLE match_players ADD COLUMN table_points REAL NOT NULL DEFAULT 0');
    safeAlter('ALTER TABLE tournament_entries ADD COLUMN best_mp REAL NOT NULL DEFAULT 0');
    safeAlter('ALTER TABLE tournament_entries ADD COLUMN total_mp REAL NOT NULL DEFAULT 0');
    safeAlter("ALTER TABLE tournament_entries ADD COLUMN recent_mps_json TEXT NOT NULL DEFAULT '[]'");
    safeAlter('ALTER TABLE tournaments ADD COLUMN is_public INTEGER NOT NULL DEFAULT 1');
    safeAlter('ALTER TABLE tournaments ADD COLUMN auto_match INTEGER NOT NULL DEFAULT 1');
    safeAlter('ALTER TABLE tournaments ADD COLUMN allow_stamps INTEGER NOT NULL DEFAULT 1');
    safeAlter('ALTER TABLE tournaments ADD COLUMN spectate_delay_sec INTEGER NOT NULL DEFAULT 420');
    safeAlter("ALTER TABLE tournaments ADD COLUMN min_tier_code TEXT NOT NULL DEFAULT 'bronze_3'");
    safeAlter("ALTER TABLE tournaments ADD COLUMN max_tier_code TEXT NOT NULL DEFAULT 'grandmaster'");
    safeAlter('ALTER TABLE tournaments ADD COLUMN max_games_per_player INTEGER NOT NULL DEFAULT 0');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS guestbook_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        author_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        message TEXT NOT NULL,
        stamp_id TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_guestbook_owner_ts
        ON guestbook_entries(owner_user_id, created_at DESC);
    `);
    safeAlter("ALTER TABLE guestbook_entries ADD COLUMN stamp_id TEXT NOT NULL DEFAULT ''");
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

    // One-time backfill of `user_mode_stats` from existing finished match paipu blobs
    this.backfillMissingUserModeStats();
  }

  private backfillMissingUserModeStats(): void {
    try {
      const existing = this.db
        .prepare('SELECT COUNT(*) AS cnt FROM user_mode_stats')
        .get() as { cnt: number };
      if ((existing?.cnt ?? 0) > 0) return;

      const finishedMatches = this.db
        .prepare(`
          SELECT m.id, m.mode, m.match_length, m.finished_at, b.rounds_gzip
          FROM matches m
          JOIN match_paipu_blobs b ON b.match_id = m.id
          WHERE m.status = 'finished'
          ORDER BY COALESCE(m.finished_at, m.started_at) ASC
        `)
        .all() as Array<{
        id: string;
        mode: OnlineMatchMode;
        match_length: MatchLength;
        finished_at: number | null;
        rounds_gzip: Uint8Array;
      }>;
      if (finishedMatches.length === 0) return;

      const getPlayers = this.db.prepare(`
        SELECT player_idx, user_id, is_ai, final_score, placement, table_points
        FROM match_players
        WHERE match_id = ?
        ORDER BY player_idx ASC
      `);

      this.transaction(() => {
        for (const m of finishedMatches) {
          let rounds: McrRoundHistoryRecord[] = [];
          try {
            rounds = JSON.parse(gunzipSync(Buffer.from(m.rounds_gzip)).toString('utf8')) as McrRoundHistoryRecord[];
          } catch {
            continue;
          }
          const pRows = getPlayers.all(m.id) as Array<{
            player_idx: number;
            user_id: string | null;
            is_ai: number;
            final_score: number;
            placement: number | null;
            table_points: number | null;
          }>;
          const players = pRows.map((p) => ({
            playerIdx: p.player_idx,
            userId: p.user_id ?? undefined,
            isAi: Boolean(p.is_ai),
            finalScore: p.final_score ?? 0,
            placement: p.placement ?? p.player_idx + 1,
            tablePoints: p.table_points ?? 0,
          }));
          this.recordMatchPlayerStatsInternal({
            mode: m.mode,
            matchLength: m.match_length,
            rounds,
            players,
            updatedAt: m.finished_at ?? Date.now(),
          });
        }
      });
    } catch {
      // Never block DB startup on backfill errors
    }
  }

  /** Atomically fold a finished online match into `user_mode_stats` for every participating human player */
  recordMatchPlayerStats(params: {
    mode: OnlineMatchMode;
    matchLength: MatchLength;
    rounds: McrRoundHistoryRecord[];
    players: Array<{
      playerIdx: number;
      userId?: string;
      isAi: boolean;
      finalScore: number;
      placement: number;
      tablePoints: number;
    }>;
    updatedAt?: number;
  }): void {
    this.transaction(() => {
      this.recordMatchPlayerStatsInternal(params);
    });
  }

  private recordMatchPlayerStatsInternal(params: {
    mode: OnlineMatchMode;
    matchLength: MatchLength;
    rounds: McrRoundHistoryRecord[];
    players: Array<{
      playerIdx: number;
      userId?: string;
      isAi: boolean;
      finalScore: number;
      placement: number;
      tablePoints: number;
    }>;
    updatedAt?: number;
  }): void {
    const mode: OnlineMatchMode =
      params.mode === 'friend' || params.mode === 'tournament' ? params.mode : 'ranked';
    const matchLength: StatsMatchLength = toStatsMatchLength(params.matchLength);
    const perPlayer = extractPerPlayerMatchStats(params.rounds);
    const now = params.updatedAt ?? Date.now();

    const getExisting = this.db.prepare(`
      SELECT games, max_match_score, max_hu_fan, max_hu_total_pts, max_hu_streak, cur_hu_streak, yaku_counts_json
      FROM user_mode_stats
      WHERE user_id = ? AND mode = ? AND match_length = ?
    `);
    const upsert = this.db.prepare(`
      INSERT INTO user_mode_stats (
        user_id, mode, match_length,
        games, rank1, rank2, rank3, rank4, total_table_points, total_final_score, max_match_score,
        rounds, hu_count, tsumo_count, ron_count, menzen_hu_count, deal_in_count, draw_count,
        call_rounds, hu_after_call, deal_in_after_call, draw_after_call,
        hu_fan_sum, hu_total_pts_sum, hu_gain_sum, deal_in_fan_sum, deal_in_loss_sum,
        round_delta_sum, hu_turn_sum, flower_sum,
        high_fan_16, high_fan_24, high_fan_32, high_fan_64, high_fan_88,
        max_hu_fan, max_hu_total_pts, max_hu_streak, cur_hu_streak, yaku_counts_json, updated_at
      ) VALUES (
        ?, ?, ?,
        1, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?
      )
      ON CONFLICT(user_id, mode, match_length) DO UPDATE SET
        games = user_mode_stats.games + 1,
        rank1 = user_mode_stats.rank1 + excluded.rank1,
        rank2 = user_mode_stats.rank2 + excluded.rank2,
        rank3 = user_mode_stats.rank3 + excluded.rank3,
        rank4 = user_mode_stats.rank4 + excluded.rank4,
        total_table_points = user_mode_stats.total_table_points + excluded.total_table_points,
        total_final_score = user_mode_stats.total_final_score + excluded.total_final_score,
        max_match_score = excluded.max_match_score,
        rounds = user_mode_stats.rounds + excluded.rounds,
        hu_count = user_mode_stats.hu_count + excluded.hu_count,
        tsumo_count = user_mode_stats.tsumo_count + excluded.tsumo_count,
        ron_count = user_mode_stats.ron_count + excluded.ron_count,
        menzen_hu_count = user_mode_stats.menzen_hu_count + excluded.menzen_hu_count,
        deal_in_count = user_mode_stats.deal_in_count + excluded.deal_in_count,
        draw_count = user_mode_stats.draw_count + excluded.draw_count,
        call_rounds = user_mode_stats.call_rounds + excluded.call_rounds,
        hu_after_call = user_mode_stats.hu_after_call + excluded.hu_after_call,
        deal_in_after_call = user_mode_stats.deal_in_after_call + excluded.deal_in_after_call,
        draw_after_call = user_mode_stats.draw_after_call + excluded.draw_after_call,
        hu_fan_sum = user_mode_stats.hu_fan_sum + excluded.hu_fan_sum,
        hu_total_pts_sum = user_mode_stats.hu_total_pts_sum + excluded.hu_total_pts_sum,
        hu_gain_sum = user_mode_stats.hu_gain_sum + excluded.hu_gain_sum,
        deal_in_fan_sum = user_mode_stats.deal_in_fan_sum + excluded.deal_in_fan_sum,
        deal_in_loss_sum = user_mode_stats.deal_in_loss_sum + excluded.deal_in_loss_sum,
        round_delta_sum = user_mode_stats.round_delta_sum + excluded.round_delta_sum,
        hu_turn_sum = user_mode_stats.hu_turn_sum + excluded.hu_turn_sum,
        flower_sum = user_mode_stats.flower_sum + excluded.flower_sum,
        high_fan_16 = user_mode_stats.high_fan_16 + excluded.high_fan_16,
        high_fan_24 = user_mode_stats.high_fan_24 + excluded.high_fan_24,
        high_fan_32 = user_mode_stats.high_fan_32 + excluded.high_fan_32,
        high_fan_64 = user_mode_stats.high_fan_64 + excluded.high_fan_64,
        high_fan_88 = user_mode_stats.high_fan_88 + excluded.high_fan_88,
        max_hu_fan = excluded.max_hu_fan,
        max_hu_total_pts = excluded.max_hu_total_pts,
        max_hu_streak = excluded.max_hu_streak,
        cur_hu_streak = excluded.cur_hu_streak,
        yaku_counts_json = excluded.yaku_counts_json,
        updated_at = excluded.updated_at
    `);

    for (const p of params.players) {
      if (p.isAi || !p.userId) continue;
      const d = perPlayer[p.playerIdx];
      if (!d) continue;

      const prev = getExisting.get(p.userId, mode, matchLength) as
        | {
            games: number;
            max_match_score: number;
            max_hu_fan: number;
            max_hu_total_pts: number;
            max_hu_streak: number;
            cur_hu_streak: number;
            yaku_counts_json: string;
          }
        | undefined;

      let curStreak = prev?.cur_hu_streak ?? 0;
      let maxStreak = prev?.max_hu_streak ?? 0;
      for (const won of d.roundHuSequence) {
        if (won) {
          curStreak++;
          if (curStreak > maxStreak) maxStreak = curStreak;
        } else {
          curStreak = 0;
        }
      }

      const mergedYaku: Record<string, number> = {};
      if (prev?.yaku_counts_json) {
        try {
          const parsed = JSON.parse(prev.yaku_counts_json) as Record<string, number>;
          for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === 'number' && v > 0) mergedYaku[k] = v;
          }
        } catch {
          // ignore
        }
      }
      for (const [k, v] of Object.entries(d.yakuCounts)) {
        if (v > 0) mergedYaku[k] = (mergedYaku[k] ?? 0) + v;
      }

      const nextMaxMatchScore = prev && prev.games > 0 ? Math.max(prev.max_match_score, p.finalScore) : p.finalScore;
      const nextMaxHuFan = Math.max(prev?.max_hu_fan ?? 0, d.maxHuFan);
      const nextMaxHuTotalPts = Math.max(prev?.max_hu_total_pts ?? 0, d.maxHuTotalPts);

      const r1 = p.placement === 1 ? 1 : 0;
      const r2 = p.placement === 2 ? 1 : 0;
      const r3 = p.placement === 3 ? 1 : 0;
      const r4 = p.placement === 4 ? 1 : 0;

      upsert.run(
        p.userId,
        mode,
        matchLength,
        r1,
        r2,
        r3,
        r4,
        p.tablePoints,
        p.finalScore,
        nextMaxMatchScore,
        d.rounds,
        d.huCount,
        d.tsumoCount,
        d.ronCount,
        d.menzenHuCount,
        d.dealInCount,
        d.drawCount,
        d.callRounds,
        d.huAfterCall,
        d.dealInAfterCall,
        d.drawAfterCall,
        d.huFanSum,
        d.huTotalPtsSum,
        d.huGainSum,
        d.dealInFanSum,
        d.dealInLossSum,
        d.roundDeltaSum,
        d.huTurnSum,
        d.flowerSum,
        d.highFan16,
        d.highFan24,
        d.highFan32,
        d.highFan64,
        d.highFan88,
        nextMaxHuFan,
        nextMaxHuTotalPts,
        maxStreak,
        curStreak,
        JSON.stringify(mergedYaku),
        now,
      );
    }
  }

  getUserStatsResponse(userId: string): OnlinePlayerStatsResponse | null {
    const u = this.db
      .prepare(`
        SELECT id, nickname, nickname_tag, tier_code, rating, peak_rating, friend_code, avatar_icon_id, avatar_voice_id
        FROM users
        WHERE id = ?
      `)
      .get(userId) as
      | {
          id: string;
          nickname: string;
          nickname_tag: string;
          tier_code: string;
          rating: number;
          peak_rating: number;
          friend_code: string;
          avatar_icon_id?: string;
          avatar_voice_id?: string;
        }
      | undefined;
    if (!u) return null;

    const buckets = createEmptyStatsMatrix();
    const rows = this.db
      .prepare('SELECT * FROM user_mode_stats WHERE user_id = ?')
      .all(userId) as Array<Record<string, unknown>>;

    for (const r of rows) {
      const mode = String(r.mode) as OnlineMatchMode;
      const len = toStatsMatchLength(String(r.match_length));
      if (!buckets[mode] || !buckets[mode][len]) continue;
      let yakuCounts: Record<string, number> = {};
      try {
        const parsed = JSON.parse(String(r.yaku_counts_json || '{}'));
        if (parsed && typeof parsed === 'object') yakuCounts = parsed as Record<string, number>;
      } catch {
        // ignore
      }
      const b: UserModeStatsBucket = {
        ...createEmptyStatsBucket(),
        games: Number(r.games) || 0,
        rank1: Number(r.rank1) || 0,
        rank2: Number(r.rank2) || 0,
        rank3: Number(r.rank3) || 0,
        rank4: Number(r.rank4) || 0,
        totalTablePoints: Number(r.total_table_points) || 0,
        totalFinalScore: Number(r.total_final_score) || 0,
        maxMatchScore: Number(r.max_match_score) || 0,
        rounds: Number(r.rounds) || 0,
        huCount: Number(r.hu_count) || 0,
        tsumoCount: Number(r.tsumo_count) || 0,
        ronCount: Number(r.ron_count) || 0,
        menzenHuCount: Number(r.menzen_hu_count) || 0,
        dealInCount: Number(r.deal_in_count) || 0,
        drawCount: Number(r.draw_count) || 0,
        callRounds: Number(r.call_rounds) || 0,
        huAfterCall: Number(r.hu_after_call) || 0,
        dealInAfterCall: Number(r.deal_in_after_call) || 0,
        drawAfterCall: Number(r.draw_after_call) || 0,
        huFanSum: Number(r.hu_fan_sum) || 0,
        huTotalPtsSum: Number(r.hu_total_pts_sum) || 0,
        huGainSum: Number(r.hu_gain_sum) || 0,
        dealInFanSum: Number(r.deal_in_fan_sum) || 0,
        dealInLossSum: Number(r.deal_in_loss_sum) || 0,
        roundDeltaSum: Number(r.round_delta_sum) || 0,
        huTurnSum: Number(r.hu_turn_sum) || 0,
        flowerSum: Number(r.flower_sum) || 0,
        highFan16: Number(r.high_fan_16) || 0,
        highFan24: Number(r.high_fan_24) || 0,
        highFan32: Number(r.high_fan_32) || 0,
        highFan64: Number(r.high_fan_64) || 0,
        highFan88: Number(r.high_fan_88) || 0,
        maxHuFan: Number(r.max_hu_fan) || 0,
        maxHuTotalPts: Number(r.max_hu_total_pts) || 0,
        maxHuStreak: Number(r.max_hu_streak) || 0,
        curHuStreak: Number(r.cur_hu_streak) || 0,
        yakuCounts,
      };
      buckets[mode][len] = b;
    }

    const histRows = this.db
      .prepare(`
        SELECT mp.match_id, m.match_length, mp.rating_before, mp.rating_after, mp.rating_delta, mp.placement, COALESCE(m.finished_at, m.started_at) AS finished_at
        FROM match_players mp
        JOIN matches m ON m.id = mp.match_id
        WHERE mp.user_id = ? AND m.mode = 'ranked' AND m.status = 'finished' AND mp.rating_after IS NOT NULL
        ORDER BY COALESCE(m.finished_at, m.started_at) DESC
        LIMIT 40
      `)
      .all(userId) as Array<{
      match_id: string;
      match_length: string;
      rating_before: number | null;
      rating_after: number;
      rating_delta: number | null;
      placement: number | null;
      finished_at: number | null;
    }>;

    const ratingHistory = histRows
      .slice()
      .reverse()
      .map((hr) => ({
        matchId: hr.match_id,
        matchLength: toStatsMatchLength(hr.match_length),
        ratingBefore: Number(hr.rating_before ?? hr.rating_after),
        ratingAfter: Number(hr.rating_after),
        delta: Number(hr.rating_delta ?? 0),
        placement: Math.max(1, Math.min(4, Number(hr.placement ?? 2))),
        finishedAt: Number(hr.finished_at ?? 0),
      }));

    return {
      profile: {
        userId: u.id,
        nickname: u.nickname,
        nicknameTag: u.nickname_tag,
        tierCode: u.tier_code,
        rating: u.rating,
        peakRating: u.peak_rating,
        friendCode: u.friend_code,
        seasonLabel: CURRENT_SEASON.labelKo,
        avatarIconId: u.avatar_icon_id || '',
        avatarVoiceId: u.avatar_voice_id || 'zundamon',
      },
      buckets,
      ratingHistory,
    };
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

  getPlayingMatchMeta(matchId: string): {
    matchId: string;
    mode: OnlineMatchMode;
    tournamentId: string | null;
    matchLength: MatchLength;
    timeBaseSec: number;
    timeBankSec: number;
    spectateDelaySec: number;
    startedAt: number;
    players: Array<{
      playerIdx: number;
      userId?: string;
      friendCode?: string;
      displayName: string;
      voiceId: string;
      avatarIconId?: string;
      isAi: boolean;
      aiModelId?: string;
      rating: number;
      tierCode: TierCode;
      rankedGames: number;
    }>;
  } | null {
    const m = this.db
      .prepare(`
        SELECT id, mode, tournament_id, match_length, time_base_sec, time_bank_sec,
               spectate_delay_sec, started_at, status
        FROM matches
        WHERE id = ?
      `)
      .get(matchId) as
      | {
          id: string;
          mode: OnlineMatchMode;
          tournament_id: string | null;
          match_length: MatchLength;
          time_base_sec: number;
          time_bank_sec: number;
          spectate_delay_sec: number;
          started_at: number;
          status: string;
        }
      | undefined;
    if (!m || m.status !== 'playing') return null;

    const pRows = this.db
      .prepare(`
        SELECT mp.player_idx, mp.user_id, mp.display_name, mp.voice_id, mp.is_ai, mp.ai_model_id,
               mp.rating_before, u.friend_code, u.tier_code, u.rating AS user_rating,
               u.ranked_games, u.avatar_icon_id
        FROM match_players mp
        LEFT JOIN users u ON u.id = mp.user_id
        WHERE mp.match_id = ?
        ORDER BY mp.player_idx ASC
      `)
      .all(matchId) as Array<{
      player_idx: number;
      user_id: string | null;
      display_name: string;
      voice_id: string;
      is_ai: number;
      ai_model_id: string | null;
      rating_before: number | null;
      friend_code: string | null;
      tier_code: string | null;
      user_rating: number | null;
      ranked_games: number | null;
      avatar_icon_id: string | null;
    }>;
    if (pRows.length !== 4) return null;

    return {
      matchId: m.id,
      mode: m.mode,
      tournamentId: m.tournament_id,
      matchLength: m.match_length,
      timeBaseSec: Number(m.time_base_sec ?? 5),
      timeBankSec: Number(m.time_bank_sec ?? 20),
      spectateDelaySec: Number(m.spectate_delay_sec ?? 420),
      startedAt: Number(m.started_at ?? Date.now()),
      players: pRows.map((p) => {
        const rating = Number(p.user_rating ?? p.rating_before ?? INITIAL_RATING);
        return {
          playerIdx: p.player_idx,
          userId: p.user_id ?? undefined,
          friendCode: p.friend_code ?? undefined,
          displayName: p.display_name,
          voiceId: p.voice_id || 'zundamon',
          avatarIconId: p.avatar_icon_id ?? undefined,
          isAi: Boolean(p.is_ai),
          aiModelId: p.ai_model_id ?? undefined,
          rating,
          tierCode: (p.tier_code as TierCode) || tierForRatingRaw(rating).code,
          rankedGames: Number(p.ranked_games ?? 0),
        };
      }),
    };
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
        SET final_score = ?, placement = ?, table_points = ?, rating_before = ?, rating_after = ?, rating_delta = ?,
            disconnect_turns = ?, total_turns = ?, abandoned = ?
        WHERE match_id = ? AND player_idx = ?
      `);
      for (let i = 0; i < 4; i++) {
        const rc = params.ratingChanges.find((r) => r.playerIdx === i);
        const tel = params.telemetryByPlayerIdx[i] ?? { disconnectTurns: 0, totalTurns: 0, abandoned: false };
        updPlayer.run(
          params.finalScores[i] ?? 0,
          params.placements[i] ?? i + 1,
          rc?.tablePoints ?? 0,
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
      SELECT player_idx, user_id, display_name, is_ai, final_score, placement, table_points, rating_delta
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
        table_points: number | null;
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
          tablePoints: p.table_points ?? undefined,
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

  // ---------------------------------------------------------------------------
  // Cross-Device Extreme-Compressed Cloud Sync (MCRZ1 + Brotli-11)
  // ---------------------------------------------------------------------------

  getCloudState(userId: string): {
    state: Record<string, unknown> | null;
    updatedAt: number;
    rawBytes: number;
    compressedBytes: number;
  } {
    const row = this.db
      .prepare(
        'SELECT state_brotli, raw_bytes, compressed_bytes, updated_at FROM user_cloud_state WHERE user_id = ?',
      )
      .get(userId) as
      | {
          state_brotli: Uint8Array;
          raw_bytes: number;
          compressed_bytes: number;
          updated_at: number;
        }
      | undefined;
    if (!row) return { state: null, updatedAt: 0, rawBytes: 0, compressedBytes: 0 };
    try {
      const json = brotliDecompressSync(Buffer.from(row.state_brotli)).toString('utf8');
      return {
        state: JSON.parse(json) as Record<string, unknown>,
        updatedAt: row.updated_at,
        rawBytes: row.raw_bytes,
        compressedBytes: row.compressed_bytes,
      };
    } catch {
      return { state: null, updatedAt: 0, rawBytes: 0, compressedBytes: 0 };
    }
  }

  saveCloudState(
    userId: string,
    stateObj: Record<string, unknown>,
    updatedAt = Date.now(),
  ): { rawBytes: number; compressedBytes: number; updatedAt: number } {
    const rawBuf = Buffer.from(JSON.stringify(stateObj), 'utf8');
    const brBuf = brotliCompressSync(rawBuf, {
      params: {
        [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
        [zlibConstants.BROTLI_PARAM_QUALITY]: 11,
      },
    });
    this.db
      .prepare(`
        INSERT INTO user_cloud_state (user_id, state_brotli, raw_bytes, compressed_bytes, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          state_brotli = excluded.state_brotli,
          raw_bytes = excluded.raw_bytes,
          compressed_bytes = excluded.compressed_bytes,
          updated_at = excluded.updated_at
      `)
      .run(userId, brBuf, rawBuf.length, brBuf.length, updatedAt);
    return { rawBytes: rawBuf.length, compressedBytes: brBuf.length, updatedAt };
  }

  listCloudMatchManifest(userId: string): {
    matches: Array<{
      matchId: string;
      matchLength: MatchLength;
      savedAt: number;
      updatedAt: number;
      finalScores: [number, number, number, number];
      reviewCount: number;
      reviewKeys: string[];
      rawBytes: number;
      compressedBytes: number;
      deleted: boolean;
    }>;
    stats: {
      totalMatches: number;
      totalReviews: number;
      totalRawBytes: number;
      totalCompressedBytes: number;
    };
  } {
    const rows = this.db
      .prepare(`
        SELECT match_id, match_length, saved_at, updated_at, final_scores_json,
               review_count, review_keys_json, raw_bytes, compressed_bytes, deleted
        FROM user_cloud_matches
        WHERE user_id = ?
        ORDER BY saved_at DESC
        LIMIT 500
      `)
      .all(userId) as Array<{
      match_id: string;
      match_length: MatchLength;
      saved_at: number;
      updated_at: number;
      final_scores_json: string;
      review_count: number;
      review_keys_json: string;
      raw_bytes: number;
      compressed_bytes: number;
      deleted: number;
    }>;

    let totalMatches = 0;
    let totalReviews = 0;
    let totalRawBytes = 0;
    let totalCompressedBytes = 0;

    const matches = rows.map((r) => {
      const deleted = Boolean(r.deleted);
      let finalScores: [number, number, number, number] = [0, 0, 0, 0];
      let reviewKeys: string[] = [];
      try {
        const fs = JSON.parse(r.final_scores_json);
        if (Array.isArray(fs) && fs.length === 4) {
          finalScores = [Number(fs[0]) || 0, Number(fs[1]) || 0, Number(fs[2]) || 0, Number(fs[3]) || 0];
        }
      } catch {
        // ignore
      }
      try {
        const rk = JSON.parse(r.review_keys_json);
        if (Array.isArray(rk)) reviewKeys = rk.map(String);
      } catch {
        // ignore
      }
      if (!deleted) {
        totalMatches++;
        totalReviews += r.review_count || reviewKeys.length;
        totalRawBytes += r.raw_bytes || 0;
        totalCompressedBytes += r.compressed_bytes || 0;
      }
      return {
        matchId: r.match_id,
        matchLength: r.match_length,
        savedAt: r.saved_at,
        updatedAt: r.updated_at,
        finalScores,
        reviewCount: r.review_count,
        reviewKeys,
        rawBytes: r.raw_bytes,
        compressedBytes: r.compressed_bytes,
        deleted,
      };
    });

    return {
      matches,
      stats: { totalMatches, totalReviews, totalRawBytes, totalCompressedBytes },
    };
  }

  putCloudMatch(params: {
    userId: string;
    matchId: string;
    matchLength: MatchLength;
    savedAt: number;
    finalScores: [number, number, number, number];
    reviewKeys: string[];
    rawJsonBytes: number;
    mcrz1Bytes: Uint8Array;
  }): { rawBytes: number; compressedBytes: number; updatedAt: number } {
    const brBuf = brotliCompressSync(Buffer.from(params.mcrz1Bytes), {
      params: {
        [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_GENERIC,
        [zlibConstants.BROTLI_PARAM_QUALITY]: 11,
      },
    });
    const now = Date.now();
    const rawBytes = Math.max(params.rawJsonBytes, params.mcrz1Bytes.length);
    this.db
      .prepare(`
        INSERT INTO user_cloud_matches (
          user_id, match_id, match_length, saved_at, updated_at, final_scores_json,
          review_count, review_keys_json, codec, raw_bytes, compressed_bytes, payload_brotli, deleted
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'mcrz1+br11', ?, ?, ?, 0)
        ON CONFLICT(user_id, match_id) DO UPDATE SET
          match_length = excluded.match_length,
          saved_at = excluded.saved_at,
          updated_at = excluded.updated_at,
          final_scores_json = excluded.final_scores_json,
          review_count = excluded.review_count,
          review_keys_json = excluded.review_keys_json,
          codec = excluded.codec,
          raw_bytes = excluded.raw_bytes,
          compressed_bytes = excluded.compressed_bytes,
          payload_brotli = excluded.payload_brotli,
          deleted = 0
      `)
      .run(
        params.userId,
        params.matchId,
        params.matchLength,
        params.savedAt,
        now,
        JSON.stringify(params.finalScores),
        params.reviewKeys.length,
        JSON.stringify(params.reviewKeys),
        rawBytes,
        brBuf.length,
        brBuf,
      );
    return { rawBytes, compressedBytes: brBuf.length, updatedAt: now };
  }

  getCloudMatchBlob(
    userId: string,
    matchId: string,
  ): { mcrz1Bytes: Buffer; rawBytes: number; compressedBytes: number; updatedAt: number } | null {
    const row = this.db
      .prepare(
        'SELECT payload_brotli, raw_bytes, compressed_bytes, updated_at, deleted FROM user_cloud_matches WHERE user_id = ? AND match_id = ?',
      )
      .get(userId, matchId) as
      | {
          payload_brotli: Uint8Array | null;
          raw_bytes: number;
          compressed_bytes: number;
          updated_at: number;
          deleted: number;
        }
      | undefined;
    if (!row || row.deleted || !row.payload_brotli) return null;
    const mcrz1Bytes = brotliDecompressSync(Buffer.from(row.payload_brotli));
    return {
      mcrz1Bytes,
      rawBytes: row.raw_bytes,
      compressedBytes: row.compressed_bytes,
      updatedAt: row.updated_at,
    };
  }

  deleteCloudMatch(userId: string, matchId: string): void {
    const now = Date.now();
    this.db
      .prepare(`
        INSERT INTO user_cloud_matches (
          user_id, match_id, match_length, saved_at, updated_at, final_scores_json,
          review_count, review_keys_json, codec, raw_bytes, compressed_bytes, payload_brotli, deleted
        ) VALUES (?, ?, 'full', ?, ?, '[0,0,0,0]', 0, '[]', 'mcrz1+br11', 0, 0, NULL, 1)
        ON CONFLICT(user_id, match_id) DO UPDATE SET
          updated_at = excluded.updated_at,
          review_count = 0,
          review_keys_json = '[]',
          raw_bytes = 0,
          compressed_bytes = 0,
          payload_brotli = NULL,
          deleted = 1
      `)
      .run(userId, matchId, now, now);
  }

  /** Store deduplicated extreme-compressed (`MCRZ1` + Brotli-11) public shared paipu + AI reviews */
  putSharedPaipu(params: {
    createdByUserId?: string | null;
    matchLength: MatchLength;
    roundCount: number;
    reviewCount: number;
    rawJsonBytes: number;
    mcrz1Bytes: Uint8Array;
  }): { shareId: string; rawBytes: number; compressedBytes: number; deduplicated: boolean } {
    const contentHash = createHash('sha256').update(params.mcrz1Bytes).digest('hex');
    const existing = this.db
      .prepare('SELECT share_id, raw_bytes, compressed_bytes FROM shared_paipus WHERE content_hash = ?')
      .get(contentHash) as
      | { share_id: string; raw_bytes: number; compressed_bytes: number }
      | undefined;
    if (existing) {
      return {
        shareId: existing.share_id,
        rawBytes: existing.raw_bytes,
        compressedBytes: existing.compressed_bytes,
        deduplicated: true,
      };
    }

    const brBuf = brotliCompressSync(Buffer.from(params.mcrz1Bytes), {
      params: {
        [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_GENERIC,
        [zlibConstants.BROTLI_PARAM_QUALITY]: 11,
      },
    });
    const rawBytes = Math.max(params.rawJsonBytes, params.mcrz1Bytes.length);
    const now = Date.now();
    let shareId = randomBytes(7).toString('base64url').slice(0, 10);
    for (let attempt = 0; attempt < 8; attempt++) {
      const clash = this.db.prepare('SELECT 1 FROM shared_paipus WHERE share_id = ?').get(shareId);
      if (!clash) break;
      shareId = randomBytes(8).toString('base64url').slice(0, 10);
    }

    this.db
      .prepare(`
        INSERT INTO shared_paipus (
          share_id, content_hash, created_by_user_id, match_length, round_count,
          review_count, codec, raw_bytes, compressed_bytes, payload_brotli, views, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'mcrz1+br11', ?, ?, ?, 0, ?)
      `)
      .run(
        shareId,
        contentHash,
        params.createdByUserId ?? null,
        params.matchLength,
        Math.max(0, Math.min(64, Math.round(params.roundCount || 0))),
        Math.max(0, Math.min(64, Math.round(params.reviewCount || 0))),
        rawBytes,
        brBuf.length,
        brBuf,
        now,
      );

    return { shareId, rawBytes, compressedBytes: brBuf.length, deduplicated: false };
  }

  getSharedPaipu(shareId: string): {
    shareId: string;
    mcrz1Bytes: Buffer;
    rawBytes: number;
    compressedBytes: number;
    reviewCount: number;
    roundCount: number;
    views: number;
    createdAt: number;
  } | null {
    const row = this.db
      .prepare(
        'SELECT share_id, payload_brotli, raw_bytes, compressed_bytes, review_count, round_count, views, created_at FROM shared_paipus WHERE share_id = ?',
      )
      .get(shareId) as
      | {
          share_id: string;
          payload_brotli: Uint8Array;
          raw_bytes: number;
          compressed_bytes: number;
          review_count: number;
          round_count: number;
          views: number;
          created_at: number;
        }
      | undefined;
    if (!row || !row.payload_brotli) return null;
    this.db.prepare('UPDATE shared_paipus SET views = views + 1 WHERE share_id = ?').run(shareId);
    const mcrz1Bytes = brotliDecompressSync(Buffer.from(row.payload_brotli));
    return {
      shareId: row.share_id,
      mcrz1Bytes,
      rawBytes: row.raw_bytes,
      compressedBytes: row.compressed_bytes,
      reviewCount: row.review_count,
      roundCount: row.round_count,
      views: row.views + 1,
      createdAt: row.created_at,
    };
  }

  close(): void {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {
      // ignore checkpoint error on in-memory DB
    }
    this.db.close();
  }
}
