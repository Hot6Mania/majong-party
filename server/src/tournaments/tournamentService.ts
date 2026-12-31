/**
 * Tournament Service (`대회전`) for 작연(雀宴) Online.
 * Supports tournament creation, 6-char join code registration,
 * Mahjong Soul-style scoring rules (`total`, `best_3_consec`, `best_5_consec`),
 * and real-time standings.
 */

import { randomInt, randomUUID } from 'node:crypto';
import type { MatchLength } from '../../../src/mcr/mcrGame.ts';
import type { TournamentScoringRule, TournamentSummary } from '../../../src/online/protocol.ts';
import type { TierCode } from '../../../src/online/tierMeta.ts';
import { getTierByCode } from '../../../src/online/tierMeta.ts';
import type { OnlineDatabase } from '../db/database.ts';

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export interface CreateTournamentInput {
  title: string;
  description?: string;
  matchLength?: MatchLength;
  timeBaseSec?: number;
  timeBankSec?: number;
  scoringRule?: TournamentScoringRule;
  isPublic?: boolean;
  autoMatch?: boolean;
  allowStamps?: boolean;
  spectateDelaySec?: number;
  minTierCode?: string;
  maxTierCode?: string;
  maxGamesPerPlayer?: number;
  durationHours?: number;
  startsAt?: number;
  endsAt?: number;
}

export interface TournamentStandingRow {
  rank: number;
  userId: string;
  nickname: string;
  nicknameTag: string;
  tierCode: TierCode;
  gamesPlayed: number;
  bestMp: number;
  totalMp: number;
  bestScore: number;
  totalScore: number;
}

const VALID_SCORING_RULES: ReadonlySet<TournamentScoringRule> = new Set([
  'mcr_official',
  'mcr_best_3_consec',
  'mcr_best_5_consec',
  'total',
  'best_3_consec',
  'best_5_consec',
  'none',
]);

function isMcrMpRule(rule: string): boolean {
  return rule === 'mcr_official' || rule === 'mcr_best_3_consec' || rule === 'mcr_best_5_consec';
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

/** Official MCR 3.10.1 consecutive window: maximize MP sum first, raw score sum second. */
function computeBestConsecutiveMcrWindow(
  mps: number[],
  scores: number[],
  windowSize: number,
): { bestMp: number; bestScore: number } {
  const n = Math.min(mps.length, scores.length);
  if (n === 0) return { bestMp: 0, bestScore: 0 };
  if (n <= windowSize) {
    return {
      bestMp: Math.round(mps.slice(0, n).reduce((a, b) => a + b, 0) * 100) / 100,
      bestScore: scores.slice(0, n).reduce((a, b) => a + b, 0),
    };
  }
  let bestMp = -Infinity;
  let bestScore = -Infinity;
  let runMp = 0;
  let runScore = 0;
  for (let i = 0; i < n; i++) {
    runMp += mps[i];
    runScore += scores[i];
    if (i >= windowSize) {
      runMp -= mps[i - windowSize];
      runScore -= scores[i - windowSize];
    }
    if (i >= windowSize - 1) {
      if (runMp > bestMp + 1e-6 || (Math.abs(runMp - bestMp) <= 1e-6 && runScore > bestScore)) {
        bestMp = runMp;
        bestScore = runScore;
      }
    }
  }
  return {
    bestMp: bestMp === -Infinity ? 0 : Math.round(bestMp * 100) / 100,
    bestScore: bestScore === -Infinity ? 0 : bestScore,
  };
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
    let startsAt = now;
    let endsAt = now + Math.max(1, Math.min(24 * 30, Number(input.durationHours) || 24 * 7)) * 3600_000;
    if (typeof input.startsAt === 'number' && Number.isFinite(input.startsAt) && input.startsAt > 0) {
      startsAt = Math.round(input.startsAt);
    }
    if (typeof input.endsAt === 'number' && Number.isFinite(input.endsAt) && input.endsAt > 0) {
      endsAt = Math.round(input.endsAt);
      if (endsAt - startsAt < 15 * 60_000) {
        return { ok: false, error: '종료 일시는 시작 일시보다 최소 15분 이상 뒤여야 해요.' };
      }
      if (endsAt - startsAt > 90 * 24 * 3600_000) {
        return { ok: false, error: '대회 기간은 최대 90일까지 설정할 수 있어요.' };
      }
      if (endsAt <= now + 5 * 60_000) {
        return { ok: false, error: '종료 일시는 현재 시각 이후로 설정해 주세요.' };
      }
    }
    const matchLength: MatchLength =
      input.matchLength === 'one_round' ||
      input.matchLength === 'east' ||
      input.matchLength === 'half' ||
      input.matchLength === 'full'
        ? input.matchLength
        : 'full';
    const timeBaseSec = Math.max(0, Math.min(60, Math.floor(Number(input.timeBaseSec ?? 5))));
    const timeBankSec = Math.max(0, Math.min(120, Math.floor(Number(input.timeBankSec ?? 20))));
    const scoringRule: TournamentScoringRule =
      input.scoringRule && VALID_SCORING_RULES.has(input.scoringRule)
        ? input.scoringRule
        : 'mcr_official';
    const isPublic = input.isPublic !== false ? 1 : 0;
    const autoMatch = input.autoMatch !== false ? 1 : 0;
    const allowStamps = input.allowStamps !== false ? 1 : 0;
    const spectateDelaySec =
      input.spectateDelaySec === 0 ||
      input.spectateDelaySec === 180 ||
      input.spectateDelaySec === 420 ||
      input.spectateDelaySec === 600
        ? input.spectateDelaySec
        : 420;
    const minTier = getTierByCode(input.minTierCode || 'bronze_3');
    const maxTier = getTierByCode(input.maxTierCode || 'grandmaster');
    const orderedMin = minTier.index <= maxTier.index ? minTier.code : maxTier.code;
    const orderedMax = minTier.index <= maxTier.index ? maxTier.code : minTier.code;
    const maxGamesPerPlayer = Math.max(0, Math.min(200, Math.floor(Number(input.maxGamesPerPlayer) || 0)));

    this.store.transaction(() => {
      this.store.db
        .prepare(`
          INSERT INTO tournaments (
            id, join_code, title, description, host_user_id,
            match_length, time_base_sec, time_bank_sec, scoring_rule,
            is_public, auto_match, allow_stamps, spectate_delay_sec,
            min_tier_code, max_tier_code, max_games_per_player,
            starts_at, ends_at, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)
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
          isPublic,
          autoMatch,
          allowStamps,
          spectateDelaySec,
          orderedMin,
          orderedMax,
          maxGamesPerPlayer,
          startsAt,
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
      .prepare(
        'SELECT id, ends_at, status, min_tier_code, max_tier_code FROM tournaments WHERE UPPER(join_code) = ? OR id = ?',
      )
      .get(code, joinCode) as
      | { id: string; ends_at: number; status: string; min_tier_code?: string; max_tier_code?: string }
      | undefined;
    if (!row) return { ok: false, error: '해당 대회 코드를 찾을 수 없어요.' };
    if (row.status === 'ended' || row.ends_at < Date.now()) {
      return { ok: false, error: '이미 종료된 대회예요.' };
    }
    const userRow = this.store.db.prepare('SELECT tier_code FROM users WHERE id = ?').get(userId) as
      | { tier_code: string }
      | undefined;
    if (userRow) {
      const uTier = getTierByCode(userRow.tier_code);
      const minT = getTierByCode(row.min_tier_code || 'bronze_3');
      const maxT = getTierByCode(row.max_tier_code || 'grandmaster');
      if (uTier.index < minT.index || uTier.index > maxT.index) {
        return {
          ok: false,
          error: `이 대회는 ${minT.labelKo} ~ ${maxT.labelKo} 등급만 참가할 수 있어요.`,
        };
      }
    }
    this.store.db
      .prepare('INSERT OR IGNORE INTO tournament_entries (tournament_id, user_id, joined_at) VALUES (?, ?, ?)')
      .run(row.id, userId, Date.now());
    return { ok: true, tournament: this.getTournamentSummary(row.id, userId)! };
  }

  getUserGamesPlayed(tournamentId: string, userId: string): number {
    const row = this.store.db
      .prepare('SELECT games_played FROM tournament_entries WHERE tournament_id = ? AND user_id = ?')
      .get(tournamentId, userId) as { games_played: number } | undefined;
    return row ? Number(row.games_played || 0) : 0;
  }

  canUserQueue(
    tournamentId: string,
    userId: string,
    userTierCode: string,
  ): { ok: true; tournament: TournamentSummary } | { ok: false; error: string } {
    const t = this.getTournamentSummary(tournamentId, userId);
    if (!t || !t.joined) return { ok: false, error: '참가 신청된 대회가 아니에요.' };
    if (t.status === 'upcoming') {
      return { ok: false, error: '아직 대회 시작 전이에요. 시작 일시 이후에 매칭할 수 있어요.' };
    }
    if (t.status !== 'open') return { ok: false, error: '이미 종료된 대회예요.' };
    if (!t.autoMatch) {
      return { ok: false, error: '이 대회는 자동 매칭이 꺼져 있어요. 주최자 안내에 따라 진행해 주세요.' };
    }
    const uTier = getTierByCode(userTierCode);
    const minT = getTierByCode(t.minTierCode);
    const maxT = getTierByCode(t.maxTierCode);
    if (uTier.index < minT.index || uTier.index > maxT.index) {
      return { ok: false, error: `이 대회는 ${minT.labelKo} ~ ${maxT.labelKo} 등급만 참가할 수 있어요.` };
    }
    if (t.maxGamesPerPlayer > 0) {
      const played = this.getUserGamesPlayed(tournamentId, userId);
      if (played >= t.maxGamesPerPlayer) {
        return {
          ok: false,
          error: `최대 대국 수 제한(${t.maxGamesPerPlayer}전)에 도달해 더 이상 매칭할 수 없어요.`,
        };
      }
    }
    return { ok: true, tournament: t };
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
    const status = row.ends_at < now ? 'ended' : row.starts_at > now ? 'upcoming' : row.status;
    const joined = viewerId ? this.isUserJoined(row.id, viewerId) : false;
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
      isPublic: row.is_public !== 0,
      autoMatch: row.auto_match !== 0,
      allowStamps: row.allow_stamps !== 0,
      spectateDelaySec: Number(row.spectate_delay_sec ?? 420),
      minTierCode: String(row.min_tier_code || 'bronze_3'),
      maxTierCode: String(row.max_tier_code || 'grandmaster'),
      maxGamesPerPlayer: Number(row.max_games_per_player || 0),
      startsAt: row.starts_at,
      endsAt: row.ends_at,
      status,
      participantCount: row.participant_count,
      joined,
      myGamesPlayed: viewerId && joined ? this.getUserGamesPlayed(row.id, viewerId) : undefined,
      queuedCount: this.getQueuedCount?.(row.id) ?? 0,
    };
  }

  listTournaments(viewerId?: string): TournamentSummary[] {
    const rows = viewerId
      ? (this.store.db
          .prepare(`
            SELECT t.id FROM tournaments t
            WHERE t.is_public = 1
               OR t.host_user_id = ?
               OR EXISTS (SELECT 1 FROM tournament_entries e WHERE e.tournament_id = t.id AND e.user_id = ?)
            ORDER BY t.created_at DESC LIMIT 30
          `)
          .all(viewerId, viewerId) as Array<{ id: string }>)
      : (this.store.db
          .prepare('SELECT id FROM tournaments WHERE is_public = 1 ORDER BY created_at DESC LIMIT 30')
          .all() as Array<{ id: string }>);
    return rows
      .map((r) => this.getTournamentSummary(r.id, viewerId))
      .filter((t): t is TournamentSummary => t !== null);
  }

  recordTournamentMatchScores(
    tournamentId: string,
    results: Array<{ userId: string; score: number; tablePoints?: number }>,
  ): void {
    const t = this.store.db
      .prepare('SELECT scoring_rule FROM tournaments WHERE id = ?')
      .get(tournamentId) as { scoring_rule: string } | undefined;
    if (!t) return;

    this.store.transaction(() => {
      for (const r of results) {
        const ent = this.store.db
          .prepare(
            'SELECT games_played, total_score, total_mp, recent_scores_json, recent_mps_json FROM tournament_entries WHERE tournament_id = ? AND user_id = ?',
          )
          .get(tournamentId, r.userId) as
          | {
              games_played: number;
              total_score: number;
              total_mp: number | null;
              recent_scores_json: string;
              recent_mps_json: string | null;
            }
          | undefined;
        if (!ent) continue;
        const scoreArr = JSON.parse(ent.recent_scores_json || '[]') as number[];
        const mpArr = JSON.parse(ent.recent_mps_json || '[]') as number[];
        const mpVal = Number(r.tablePoints ?? 0);
        scoreArr.push(r.score);
        mpArr.push(mpVal);

        const totalScore = ent.total_score + r.score;
        const totalMp = Math.round((Number(ent.total_mp ?? 0) + mpVal) * 100) / 100;

        let bestScore = totalScore;
        let bestMp = totalMp;
        if (t.scoring_rule === 'mcr_official') {
          bestMp = totalMp;
          bestScore = totalScore;
        } else if (t.scoring_rule === 'mcr_best_3_consec' || t.scoring_rule === 'mcr_best_5_consec') {
          const win = computeBestConsecutiveMcrWindow(
            mpArr,
            scoreArr,
            t.scoring_rule === 'mcr_best_5_consec' ? 5 : 3,
          );
          bestMp = win.bestMp;
          bestScore = win.bestScore;
        } else if (t.scoring_rule === 'total') {
          bestScore = totalScore;
          bestMp = totalMp;
        } else {
          const w = t.scoring_rule === 'best_5_consec' ? 5 : 3;
          bestScore = computeBestConsecutiveWindow(scoreArr, w);
          bestMp = Math.round(computeBestConsecutiveWindow(mpArr, w) * 100) / 100;
        }

        this.store.db
          .prepare(`
            UPDATE tournament_entries
            SET games_played = ?, total_score = ?, best_score = ?, total_mp = ?, best_mp = ?,
                recent_scores_json = ?, recent_mps_json = ?
            WHERE tournament_id = ? AND user_id = ?
          `)
          .run(
            ent.games_played + 1,
            totalScore,
            bestScore,
            totalMp,
            bestMp,
            JSON.stringify(scoreArr),
            JSON.stringify(mpArr),
            tournamentId,
            r.userId,
          );
      }
    });
  }

  getStandings(tournamentId: string, limit = 50): TournamentStandingRow[] {
    const t = this.store.db
      .prepare('SELECT scoring_rule FROM tournaments WHERE id = ?')
      .get(tournamentId) as { scoring_rule: string } | undefined;
    const mpFirst = isMcrMpRule(t?.scoring_rule ?? 'mcr_official');
    const orderSql = mpFirst
      ? 'ORDER BY e.best_mp DESC, e.best_score DESC, e.total_mp DESC, e.total_score DESC, e.games_played DESC'
      : 'ORDER BY e.best_score DESC, e.total_score DESC, e.best_mp DESC, e.games_played DESC';

    const rows = this.store.db
      .prepare(`
        SELECT e.user_id, e.games_played, e.best_mp, e.total_mp, e.best_score, e.total_score,
               u.nickname, u.nickname_tag, u.tier_code
        FROM tournament_entries e
        JOIN users u ON u.id = e.user_id
        WHERE e.tournament_id = ?
        ${orderSql}
        LIMIT ?
      `)
      .all(tournamentId, Math.max(1, Math.min(100, limit))) as Array<{
      user_id: string;
      games_played: number;
      best_mp: number | null;
      total_mp: number | null;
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
      bestMp: Math.round(Number(r.best_mp ?? 0) * 100) / 100,
      totalMp: Math.round(Number(r.total_mp ?? 0) * 100) / 100,
      bestScore: r.best_score,
      totalScore: r.total_score,
    }));
  }
}
