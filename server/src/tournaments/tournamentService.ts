/**
 * Tournament Service (`대회전`) for 작연(雀宴) Online.
 * Supports tournament creation, 6-char join code registration,
 * Mahjong Soul-style scoring rules (`total`, `best_3_consec`, `best_5_consec`),
 * and real-time standings.
 */

import { randomInt, randomUUID } from 'node:crypto';
import type { MatchLength } from '../../../src/mcr/mcrGame.ts';
import type { TournamentSummary } from '../../../src/online/protocol.ts';
import type { TierCode } from '../../../src/online/tierMeta.ts';
import type { OnlineDatabase } from '../db/database.ts';

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export interface CreateTournamentInput {
  title: string;
  description?: string;
  matchLength?: MatchLength;
  timeBaseSec?: number;
  timeBankSec?: number;
  scoringRule?: 'total' | 'best_3_consec' | 'best_5_consec';
  durationHours?: number;
}

export interface TournamentStandingRow {
  rank: number;
  userId: string;
  nickname: string;
  nicknameTag: string;
  tierCode: TierCode;
  gamesPlayed: number;
  bestScore: number;
  totalScore: number;
}

function computeBestConsecutiveWindow(scores: number[], windowSize: number): number {
  if (scores.length === 0) return 0;
  if (scores.length <= windowSize) return scores.reduce((a, b) => a + b, 0);
  let best = -Infinity;
  let running = 0;
  for (let i = 0; i < scores.length; i++) {
    running += scores[i];
    if (i >= windowSize) running -= scores[i - windowSize];
    if (i >= windowSize - 1 && running > best) best = running;
  }
  return best === -Infinity ? 0 : best;
}

export class TournamentService {
  private readonly store: OnlineDatabase;
  private getQueuedCount?: (tournamentId: string) => number;

  constructor(store: OnlineDatabase, opts?: { getQueuedCount?: (tournamentId: string) => number }) {
    this.store = store;
    this.getQueuedCount = opts?.getQueuedCount;
  }

  setQueueCounter(fn: (tournamentId: string) => number): void {
    this.getQueuedCount = fn;
  }

  private generateJoinCode(): string {
    for (let i = 0; i < 20; i++) {
      let c = 'T';
      for (let k = 0; k < 5; k++) c += CODE_CHARS[randomInt(0, CODE_CHARS.length)];
      const dup = this.store.db.prepare('SELECT 1 FROM tournaments WHERE join_code = ?').get(c);
      if (!dup) return c;
    }
    return `T${Date.now().toString(36).slice(-5).toUpperCase()}`;
  }

  createTournament(hostUserId: string, input: CreateTournamentInput): { ok: true; tournament: TournamentSummary } | { ok: false; error: string } {
    const title = String(input.title || '').trim().slice(0, 40);
    if (title.length < 2) {
      return { ok: false, error: '대회 제목을 2자 이상 입력해 주세요.' };
    }
    const id = randomUUID();
    const joinCode = this.generateJoinCode();
    const now = Date.now();
    const durHrs = Math.max(1, Math.min(24 * 30, Number(input.durationHours) || 24 * 7));
    const endsAt = now + durHrs * 3600_000;
    const matchLength: MatchLength =
      input.matchLength === 'east' || input.matchLength === 'half' || input.matchLength === 'full'
        ? input.matchLength
        : 'full';
    const timeBaseSec = Math.max(3, Math.min(30, Math.floor(Number(input.timeBaseSec) || 5)));
    const timeBankSec = Math.max(5, Math.min(60, Math.floor(Number(input.timeBankSec) || 20)));
    const scoringRule =
      input.scoringRule === 'total' || input.scoringRule === 'best_5_consec'
        ? input.scoringRule
        : 'best_3_consec';

    this.store.transaction(() => {
      this.store.db
        .prepare(`
          INSERT INTO tournaments (
            id, join_code, title, description, host_user_id,
            match_length, time_base_sec, time_bank_sec, scoring_rule,
            starts_at, ends_at, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)
        `)
        .run(
          id,
          joinCode,
          title,
          String(input.description || '').trim().slice(0, 300),
          hostUserId,
          matchLength,
          timeBaseSec,
          timeBankSec,
          scoringRule,
          now,
          endsAt,
          now,
        );
      // Host automatically joins
      this.store.db
        .prepare('INSERT INTO tournament_entries (tournament_id, user_id, joined_at) VALUES (?, ?, ?)')
        .run(id, hostUserId, now);
    });

    return { ok: true, tournament: this.getTournamentSummary(id, hostUserId)! };
  }

  joinByCode(userId: string, joinCode: string): { ok: true; tournament: TournamentSummary } | { ok: false; error: string } {
    const code = String(joinCode || '').trim().toUpperCase();
    const row = this.store.db
      .prepare('SELECT id, ends_at, status FROM tournaments WHERE UPPER(join_code) = ? OR id = ?')
      .get(code, joinCode) as { id: string; ends_at: number; status: string } | undefined;
    if (!row) return { ok: false, error: '해당 대회 코드를 찾을 수 없어요.' };
    if (row.status === 'ended' || row.ends_at < Date.now()) {
      return { ok: false, error: '이미 종료된 대회예요.' };
    }
    this.store.db
      .prepare('INSERT OR IGNORE INTO tournament_entries (tournament_id, user_id, joined_at) VALUES (?, ?, ?)')
      .run(row.id, userId, Date.now());
    return { ok: true, tournament: this.getTournamentSummary(row.id, userId)! };
  }

  isUserJoined(tournamentId: string, userId: string): boolean {
    const row = this.store.db
      .prepare('SELECT 1 FROM tournament_entries WHERE tournament_id = ? AND user_id = ?')
      .get(tournamentId, userId);
    return Boolean(row);
  }

  getTournamentSummary(tournamentId: string, viewerId?: string): TournamentSummary | null {
    const now = Date.now();
    const row = this.store.db
      .prepare(`
        SELECT t.*, u.nickname AS host_nickname,
               (SELECT COUNT(*) FROM tournament_entries e WHERE e.tournament_id = t.id) AS participant_count
        FROM tournaments t
        JOIN users u ON u.id = t.host_user_id
        WHERE t.id = ?
      `)
      .get(tournamentId) as any;
    if (!row) return null;
    const status = row.ends_at < now ? 'ended' : row.status;
    return {
      id: row.id,
      joinCode: row.join_code,
      title: row.title,
      description: row.description,
      hostNickname: row.host_nickname,
      matchLength: row.match_length as MatchLength,
      timeBaseSec: row.time_base_sec,
      timeBankSec: row.time_bank_sec,
      scoringRule: row.scoring_rule,
      startsAt: row.starts_at,
      endsAt: row.ends_at,
      status,
      participantCount: row.participant_count,
      joined: viewerId ? this.isUserJoined(row.id, viewerId) : false,
      queuedCount: this.getQueuedCount?.(row.id) ?? 0,
    };
  }

  listTournaments(viewerId?: string): TournamentSummary[] {
    const rows = this.store.db
      .prepare('SELECT id FROM tournaments ORDER BY created_at DESC LIMIT 30')
      .all() as Array<{ id: string }>;
    return rows
      .map((r) => this.getTournamentSummary(r.id, viewerId))
      .filter((t): t is TournamentSummary => t !== null);
  }

  recordTournamentMatchScores(
    tournamentId: string,
    results: Array<{ userId: string; score: number }>,
  ): void {
    const t = this.store.db
      .prepare('SELECT scoring_rule FROM tournaments WHERE id = ?')
      .get(tournamentId) as { scoring_rule: string } | undefined;
    if (!t) return;

    this.store.transaction(() => {
      for (const r of results) {
        const ent = this.store.db
          .prepare('SELECT games_played, total_score, recent_scores_json FROM tournament_entries WHERE tournament_id = ? AND user_id = ?')
          .get(tournamentId, r.userId) as
          | { games_played: number; total_score: number; recent_scores_json: string }
          | undefined;
        if (!ent) continue;
        const arr = JSON.parse(ent.recent_scores_json || '[]') as number[];
        arr.push(r.score);
        const totalScore = ent.total_score + r.score;
        const bestScore =
          t.scoring_rule === 'total'
            ? totalScore
            : computeBestConsecutiveWindow(arr, t.scoring_rule === 'best_5_consec' ? 5 : 3);
        this.store.db
          .prepare(`
            UPDATE tournament_entries
            SET games_played = ?, total_score = ?, best_score = ?, recent_scores_json = ?
            WHERE tournament_id = ? AND user_id = ?
          `)
          .run(ent.games_played + 1, totalScore, bestScore, JSON.stringify(arr), tournamentId, r.userId);
      }
    });
  }

  getStandings(tournamentId: string, limit = 50): TournamentStandingRow[] {
    const rows = this.store.db
      .prepare(`
        SELECT e.user_id, e.games_played, e.best_score, e.total_score,
               u.nickname, u.nickname_tag, u.tier_code
        FROM tournament_entries e
        JOIN users u ON u.id = e.user_id
        WHERE e.tournament_id = ?
        ORDER BY e.best_score DESC, e.total_score DESC, e.games_played DESC
        LIMIT ?
      `)
      .all(tournamentId, Math.max(1, Math.min(100, limit))) as Array<{
      user_id: string;
      games_played: number;
      best_score: number;
      total_score: number;
      nickname: string;
      nickname_tag: string;
      tier_code: string;
    }>;

    return rows.map((r, i) => ({
      rank: i + 1,
      userId: r.user_id,
      nickname: r.nickname,
      nicknameTag: r.nickname_tag,
      tierCode: r.tier_code as TierCode,
      gamesPlayed: r.games_played,
      bestScore: r.best_score,
      totalScore: r.total_score,
    }));
  }
}
