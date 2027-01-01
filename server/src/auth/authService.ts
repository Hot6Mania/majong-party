/**
 * Authentication, Account Linking & Nickname Service for 작연(雀宴) Online.
 *
 * Supports:
 *  - Instant Guest onboarding with nickname + `#tag` + Bearer token (Web / Tauri / Android)
 *  - Seamless account upgrade to Email + Password (scrypt salted hash) or OAuth (Google / Discord)
 *  - Nickname validation, profanity filter, 30-day change cooldown, and audit history
 *  - Account ban / matchmaking ban enforcement
 */

import { createHash, randomBytes, randomInt, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import {
  ALLOWED_AVATAR_ICON_IDS,
  type ActiveMatchSummaryInfo,
  type OnlineUserProfile,
} from '../../../src/online/protocol.ts';
import { CURRENT_SEASON, INITIAL_RATING, INITIAL_TIER_CODE, type TierCode } from '../../../src/online/tierMeta.ts';
import type { OnlineDatabase } from '../db/database.ts';

const ALLOWED_VOICES = new Set(['zundamon', 'kasukabe_tsumugi', 'shikoku_metan', 'meimei_himari']);
const NICKNAME_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days

/** Basic profanity / impersonation blocklist (normalized lowercase) */
const BLOCKED_NICK_PATTERNS: readonly RegExp[] = [
  /운영자/i,
  /관리자/i,
  /\badmin\b/i,
  /\bgm\b/i,
  /시발|씨발|병신|개새끼|느금마|존나|좆|보지|자지|창녀/i,
  /\bfuck\b|\bshit\b|\bnigger\b|\bfaggot\b/i,
];

const VALID_NICK_RE = /^[가-힣a-zA-Z0-9 _\-.]{2,12}$/;

export function validateNickname(raw: string): { ok: true; nickname: string; normalized: string } | { ok: false; error: string } {
  const trimmed = String(raw || '').trim().replace(/\s+/g, ' ');
  if (trimmed.length < 2 || trimmed.length > 12) {
    return { ok: false, error: '닉네임은 2~12자로 입력해 주세요.' };
  }
  if (!VALID_NICK_RE.test(trimmed)) {
    return { ok: false, error: '닉네임에는 한글, 영문, 숫자, 공백, _, -, . 만 사용할 수 있어요.' };
  }
  const compact = trimmed.replace(/[\s_.-]/g, '').toLowerCase();
  for (const pat of BLOCKED_NICK_PATTERNS) {
    if (pat.test(trimmed) || pat.test(compact)) {
      return { ok: false, error: '사용할 수 없는 단어가 포함된 닉네임이에요.' };
    }
  }
  return { ok: true, nickname: trimmed, normalized: trimmed.toLowerCase() };
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hex] = parts;
  const derived = scryptSync(password, salt, 64);
  const expected = Buffer.from(hex, 'hex');
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

interface UserRow {
  id: string;
  friend_code: string;
  nickname: string;
  nickname_norm: string;
  nickname_tag: string;
  nickname_changed_at: number;
  avatar_voice_id: string;
  avatar_icon_id?: string;
  bio?: string;
  title_id: string;
  is_guest: number;
  rating: number;
  peak_rating: number;
  tier_code: string;
  ranked_games: number;
  full_games: number;
  rank1_count: number;
  rank2_count: number;
  rank3_count: number;
  rank4_count: number;
  total_table_points?: number;
  abandon_count: number;
  match_ban_until: number;
  account_status: string;
}

export class AuthService {
  private readonly store: OnlineDatabase;
  private getActiveMatchIdForUser?: (userId: string) => string | null;
  private getActiveMatchInfoForUser?: (userId: string) => ActiveMatchSummaryInfo | null;

  constructor(
    store: OnlineDatabase,
    opts?: {
      getActiveMatchIdForUser?: (userId: string) => string | null;
      getActiveMatchInfoForUser?: (userId: string) => ActiveMatchSummaryInfo | null;
    },
  ) {
    this.store = store;
    this.getActiveMatchIdForUser = opts?.getActiveMatchIdForUser;
    this.getActiveMatchInfoForUser = opts?.getActiveMatchInfoForUser;
  }

  setActiveMatchResolver(fn: (userId: string) => string | null): void {
    this.getActiveMatchIdForUser = fn;
  }

  private generateUniqueFriendCode(): string {
    for (let attempt = 0; attempt < 25; attempt++) {
      const num = randomInt(100000, 999999);
      const code = `JK-${num}`;
      const existing = this.store.db.prepare('SELECT 1 FROM users WHERE friend_code = ?').get(code);
      if (!existing) return code;
    }
    return `JK-${randomBytes(4).toString('hex').toUpperCase()}`;
  }

  private generateUniqueNickTag(nickNorm: string): string {
    for (let attempt = 0; attempt < 30; attempt++) {
      const tag = String(randomInt(1000, 9999));
      const existing = this.store.db
        .prepare('SELECT 1 FROM users WHERE nickname_norm = ? AND nickname_tag = ?')
        .get(nickNorm, tag);
      if (!existing) return tag;
    }
    return String(Date.now() % 10000).padStart(4, '0');
  }

  private issueSessionToken(userId: string, deviceLabel = 'web', replaceExisting = false): string {
    const rawToken = `mp_${randomBytes(32).toString('base64url')}`;
    const tokenHash = sha256Hex(rawToken);
    const now = Date.now();
    if (replaceExisting) {
      this.store.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    }
    this.store.db
      .prepare('INSERT INTO sessions (token_hash, user_id, device_label, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(tokenHash, userId, deviceLabel.slice(0, 64), now + SESSION_TTL_MS, now);
    return rawToken;
  }

  private rowToProfile(row: UserRow): OnlineUserProfile {
    const idRows = this.store.db
      .prepare('SELECT provider FROM auth_identities WHERE user_id = ?')
      .all(row.id) as Array<{ provider: string }>;
    const linkedProviders = idRows.map((r) => r.provider).filter((p) => p !== 'guest_device');
    return {
      id: row.id,
      friendCode: row.friend_code,
      nickname: row.nickname,
      nicknameTag: row.nickname_tag,
      displayName: `${row.nickname}#${row.nickname_tag}`,
      avatarVoiceId: row.avatar_voice_id,
      avatarIconId: row.avatar_icon_id || '',
      bio: row.bio || '',
      titleId: row.title_id,
      seasonId: CURRENT_SEASON.id,
      seasonLabel: CURRENT_SEASON.fullLabelKo,
      isGuest: Boolean(row.is_guest),
      linkedProviders,
      rating: row.rating,
      peakRating: row.peak_rating,
      tierCode: row.tier_code as TierCode,
      rankedGames: row.ranked_games,
      fullGames: row.full_games,
      rankCounts: [row.rank1_count, row.rank2_count, row.rank3_count, row.rank4_count],
      totalTablePoints: Number(row.total_table_points ?? 0),
      avgTablePoints:
        row.ranked_games > 0
          ? Math.round((Number(row.total_table_points ?? 0) / row.ranked_games) * 100) / 100
          : 0,
      abandonCount: row.abandon_count,
      matchBanUntil: row.match_ban_until,
      nicknameNextChangeAt: row.nickname_changed_at > 0 ? row.nickname_changed_at + NICKNAME_COOLDOWN_MS : 0,
      activeMatchId: this.getActiveMatchIdForUser?.(row.id) ?? null,
      activeMatchInfo: this.getActiveMatchInfoForUser?.(row.id) ?? null,
    };
  }

  getProfileById(userId: string): OnlineUserProfile | null {
    const row = this.store.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow | undefined;
    return row ? this.rowToProfile(row) : null;
  }

  authenticateToken(rawToken: string): { ok: true; user: OnlineUserProfile } | { ok: false; error: string } {
    const token = String(rawToken || '').trim();
    if (!token) return { ok: false, error: '인증 토큰이 없습니다.' };
    const hash = sha256Hex(token);
    const now = Date.now();
    const sess = this.store.db
      .prepare('SELECT user_id, expires_at FROM sessions WHERE token_hash = ?')
      .get(hash) as { user_id: string; expires_at: number } | undefined;
    if (!sess || sess.expires_at < now) {
      return { ok: false, error: '세션이 만료되었어요. 다시 로그인해 주세요.' };
    }
    const row = this.store.db.prepare('SELECT * FROM users WHERE id = ?').get(sess.user_id) as UserRow | undefined;
    if (!row) return { ok: false, error: '사용자 정보를 찾을 수 없습니다.' };
    if (row.account_status === 'banned') {
      return { ok: false, error: '운영 정책 위반으로 이용이 제한된 계정입니다.' };
    }
    this.store.db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').run(now, row.id);
    return { ok: true, user: this.rowToProfile(row) };
  }

  logoutSession(rawToken: string): void {
    const token = String(rawToken || '').trim();
    if (!token) return;
    this.store.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256Hex(token));
  }

  logoutAllSessions(userId: string): void {
    this.store.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }

  /** Create an instant Guest user with chosen nickname + avatar voice + optional profile icon */
  createGuestAccount(params: {
    nickname: string;
    avatarVoiceId?: string;
    avatarIconId?: string;
    deviceLabel?: string;
  }): { ok: true; token: string; user: OnlineUserProfile } | { ok: false; error: string } {
    const check = validateNickname(params.nickname);
    if (!check.ok) return check;

    const voiceId = ALLOWED_VOICES.has(params.avatarVoiceId || '') ? params.avatarVoiceId! : 'zundamon';
    const iconId = ALLOWED_AVATAR_ICON_IDS.has(params.avatarIconId || '') ? (params.avatarIconId || '') : '';
    const userId = randomUUID();
    const friendCode = this.generateUniqueFriendCode();
    const nickTag = this.generateUniqueNickTag(check.normalized);
    const now = Date.now();

    const token = this.store.transaction(() => {
      this.store.db
        .prepare(`
          INSERT INTO users (
            id, friend_code, nickname, nickname_norm, nickname_tag,
            nickname_changed_at, avatar_voice_id, avatar_icon_id, is_guest,
            rating, peak_rating, tier_code, created_at, last_seen_at
          ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, 1, ?, ?, ?, ?, ?)
        `)
        .run(
          userId,
          friendCode,
          check.nickname,
          check.normalized,
          nickTag,
          voiceId,
          iconId,
          INITIAL_RATING,
          INITIAL_RATING,
          INITIAL_TIER_CODE,
          now,
          now,
        );

      this.store.db
        .prepare('INSERT INTO auth_identities (user_id, provider, provider_subject, created_at) VALUES (?, ?, ?, ?)')
        .run(userId, 'guest_device', userId, now);

      return this.issueSessionToken(userId, params.deviceLabel);
    });

    const user = this.getProfileById(userId)!;
    return { ok: true, token, user };
  }

  /** Upgrade existing Guest account to Email + Password for cross-device sync */
  linkEmailPassword(params: {
    userId: string;
    email: string;
    password: string;
  }): { ok: true; user: OnlineUserProfile } | { ok: false; error: string } {
    const emailNorm = String(params.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailNorm) || emailNorm.length > 120) {
      return { ok: false, error: '올바른 이메일 주소를 입력해 주세요.' };
    }
    if (!params.password || params.password.length < 8 || params.password.length > 128) {
      return { ok: false, error: '비밀번호는 8자 이상으로 설정해 주세요.' };
    }

    const exists = this.store.db
      .prepare('SELECT user_id FROM auth_identities WHERE provider = ? AND provider_subject = ?')
      .get('email', emailNorm) as { user_id: string } | undefined;
    if (exists) {
      return { ok: false, error: '이미 다른 계정에 연동된 이메일입니다.' };
    }

    const pwHash = hashPassword(params.password);
    const now = Date.now();
    this.store.transaction(() => {
      this.store.db
        .prepare('INSERT INTO auth_identities (user_id, provider, provider_subject, password_hash, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(params.userId, 'email', emailNorm, pwHash, now);
      this.store.db.prepare('UPDATE users SET is_guest = 0 WHERE id = ?').run(params.userId);
    });

    return { ok: true, user: this.getProfileById(params.userId)! };
  }

  /** Login with Email + Password on any device */
  loginWithEmail(params: {
    email: string;
    password: string;
    deviceLabel?: string;
  }): { ok: true; token: string; user: OnlineUserProfile } | { ok: false; error: string } {
    const emailNorm = String(params.email || '').trim().toLowerCase();
    const ident = this.store.db
      .prepare('SELECT user_id, password_hash FROM auth_identities WHERE provider = ? AND provider_subject = ?')
      .get('email', emailNorm) as { user_id: string; password_hash: string | null } | undefined;
    if (!ident || !ident.password_hash || !verifyPassword(params.password || '', ident.password_hash)) {
      return { ok: false, error: '이메일 또는 비밀번호가 올바르지 않아요.' };
    }
    const row = this.store.db.prepare('SELECT * FROM users WHERE id = ?').get(ident.user_id) as UserRow | undefined;
    if (!row) return { ok: false, error: '계정 정보를 찾을 수 없습니다.' };
    if (row.account_status === 'banned') {
      return { ok: false, error: '운영 정책 위반으로 이용이 제한된 계정입니다.' };
    }
    const token = this.issueSessionToken(row.id, params.deviceLabel, true);
    return { ok: true, token, user: this.rowToProfile(row) };
  }

  /** Link or login via OAuth provider (Google / Discord) after verified server-side token exchange */
  upsertOAuthIdentity(params: {
    provider: 'google' | 'discord';
    providerSubject: string;
    linkToUserId?: string;
    fallbackNickname?: string;
    deviceLabel?: string;
  }): { ok: true; token: string; user: OnlineUserProfile } | { ok: false; error: string } {
    const existing = this.store.db
      .prepare('SELECT user_id FROM auth_identities WHERE provider = ? AND provider_subject = ?')
      .get(params.provider, params.providerSubject) as { user_id: string } | undefined;

    if (existing) {
      if (params.linkToUserId && existing.user_id !== params.linkToUserId) {
        return { ok: false, error: '이미 다른 작연 계정에 연동된 소셜 계정입니다.' };
      }
      const user = this.getProfileById(existing.user_id);
      if (!user) return { ok: false, error: '계정을 찾을 수 없습니다.' };
      const token = this.issueSessionToken(existing.user_id, params.deviceLabel, !params.linkToUserId);
      return { ok: true, token, user };
    }

    if (params.linkToUserId) {
      this.store.transaction(() => {
        this.store.db
          .prepare('INSERT INTO auth_identities (user_id, provider, provider_subject, created_at) VALUES (?, ?, ?, ?)')
          .run(params.linkToUserId!, params.provider, params.providerSubject, Date.now());
        this.store.db.prepare('UPDATE users SET is_guest = 0 WHERE id = ?').run(params.linkToUserId!);
      });
      const token = this.issueSessionToken(params.linkToUserId, params.deviceLabel);
      return { ok: true, token, user: this.getProfileById(params.linkToUserId)! };
    }

    const baseNick = (params.fallbackNickname || '작연유저').replace(/[^가-힣a-zA-Z0-9 _\-.]/g, '').slice(0, 12);
    const created = this.createGuestAccount({
      nickname: baseNick.length >= 2 ? baseNick : '작연유저',
      deviceLabel: params.deviceLabel,
    });
    if (!created.ok) return created;
    this.store.transaction(() => {
      this.store.db
        .prepare('INSERT INTO auth_identities (user_id, provider, provider_subject, created_at) VALUES (?, ?, ?, ?)')
        .run(created.user.id, params.provider, params.providerSubject, Date.now());
      this.store.db.prepare('UPDATE users SET is_guest = 0 WHERE id = ?').run(created.user.id);
    });
    return { ok: true, token: created.token, user: this.getProfileById(created.user.id)! };
  }

  /** Update nickname (first change free, then 30-day cooldown) and/or avatar voice, icon & title */
  updateProfile(params: {
    userId: string;
    nickname?: string;
    avatarVoiceId?: string;
    avatarIconId?: string;
    bio?: string;
    titleId?: string;
    forceAdminBypass?: boolean;
  }): { ok: true; user: OnlineUserProfile } | { ok: false; error: string } {
    const row = this.store.db.prepare('SELECT * FROM users WHERE id = ?').get(params.userId) as UserRow | undefined;
    if (!row) return { ok: false, error: '사용자를 찾을 수 없습니다.' };

    const now = Date.now();
    if (params.nickname !== undefined && params.nickname.trim() !== row.nickname) {
      const check = validateNickname(params.nickname);
      if (!check.ok) return check;
      if (!params.forceAdminBypass && row.nickname_changed_at > 0 && now < row.nickname_changed_at + NICKNAME_COOLDOWN_MS) {
        const daysLeft = Math.ceil((row.nickname_changed_at + NICKNAME_COOLDOWN_MS - now) / (24 * 60 * 60 * 1000));
        return { ok: false, error: `닉네임은 변경 후 30일마다 바꿀 수 있어요. (${daysLeft}일 남음)` };
      }
      const nextTag = this.generateUniqueNickTag(check.normalized);
      this.store.transaction(() => {
        this.store.db
          .prepare('INSERT INTO nickname_history (user_id, old_nickname, new_nickname, changed_at) VALUES (?, ?, ?, ?)')
          .run(row.id, `${row.nickname}#${row.nickname_tag}`, `${check.nickname}#${nextTag}`, now);
        this.store.db
          .prepare('UPDATE users SET nickname = ?, nickname_norm = ?, nickname_tag = ?, nickname_changed_at = ? WHERE id = ?')
          .run(check.nickname, check.normalized, nextTag, params.forceAdminBypass ? row.nickname_changed_at : now, row.id);
      });
    }

    if (params.avatarVoiceId !== undefined && ALLOWED_VOICES.has(params.avatarVoiceId)) {
      this.store.db.prepare('UPDATE users SET avatar_voice_id = ? WHERE id = ?').run(params.avatarVoiceId, row.id);
    }
    if (params.avatarIconId !== undefined && ALLOWED_AVATAR_ICON_IDS.has(params.avatarIconId)) {
      this.store.db.prepare('UPDATE users SET avatar_icon_id = ? WHERE id = ?').run(params.avatarIconId, row.id);
    }
    if (params.bio !== undefined) {
      const safeBio = String(params.bio).replace(/\r\n/g, ' ').replace(/\n/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
      this.store.db.prepare('UPDATE users SET bio = ? WHERE id = ?').run(safeBio, row.id);
    }
    if (params.titleId !== undefined) {
      const safeTitle = String(params.titleId).slice(0, 32);
      this.store.db.prepare('UPDATE users SET title_id = ? WHERE id = ?').run(safeTitle, row.id);
    }

    return { ok: true, user: this.getProfileById(row.id)! };
  }
}
