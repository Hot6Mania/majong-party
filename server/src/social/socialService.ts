/**
 * Social & Friends Service for 작연(雀宴) Online.
 * Handles friend code / nickname lookup, friend requests, accept/reject/remove/block,
 * leaderboard queries (Season 0 overall & Full-Match specialist), and live presence projection.
 */

import {
  ALLOWED_AVATAR_ICON_IDS,
  type FriendActiveMatchSummary,
  type FriendProfileDetailResponse,
  type FriendSummary,
  type GuestbookEntry,
  type PresenceStatus,
} from '../../../src/online/protocol.ts';
import { CURRENT_SEASON, type TierCode } from '../../../src/online/tierMeta.ts';
import type { OnlineDatabase } from '../db/database.ts';

export interface PresenceResolver {
  getPresence(userId: string): {
    status: PresenceStatus;
    activeMatchId?: string | null;
    activeMatchSummary?: FriendActiveMatchSummary | null;
    friendRoomCode?: string | null;
  };
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  friendCode: string;
  nickname: string;
  nicknameTag: string;
  avatarVoiceId: string;
  rating: number;
  peakRating: number;
  tierCode: TierCode;
  rankedGames: number;
  fullGames: number;
  avgPlacement: number;
}

export class SocialService {
  private readonly store: OnlineDatabase;
  private presence?: PresenceResolver;

  constructor(store: OnlineDatabase, presence?: PresenceResolver) {
    this.store = store;
    this.presence = presence;
  }

  setPresenceResolver(res: PresenceResolver): void {
    this.presence = res;
  }

  searchUsers(query: string, viewerId: string, limit = 15): Array<{
    userId: string;
    friendCode: string;
    nickname: string;
    nicknameTag: string;
    avatarVoiceId: string;
    rating: number;
    tierCode: TierCode;
  }> {
    const q = String(query || '').trim();
    if (q.length < 2) return [];
    const upper = q.toUpperCase();
    const norm = q.toLowerCase();

    const rows = this.store.db
      .prepare(`
        SELECT id, friend_code, nickname, nickname_tag, avatar_voice_id, rating, tier_code
        FROM users
        WHERE id != ? AND account_status = 'active'
          AND (UPPER(friend_code) = ? OR nickname_norm LIKE ? OR (nickname || '#' || nickname_tag) LIKE ?)
        ORDER BY rating DESC
        LIMIT ?
      `)
      .all(viewerId, upper, `%${norm}%`, `%${q}%`, Math.max(1, Math.min(30, limit))) as Array<{
      id: string;
      friend_code: string;
      nickname: string;
      nickname_tag: string;
      avatar_voice_id: string;
      rating: number;
      tier_code: string;
    }>;

    return rows.map((r) => ({
      userId: r.id,
      friendCode: r.friend_code,
      nickname: r.nickname,
      nicknameTag: r.nickname_tag,
      avatarVoiceId: r.avatar_voice_id,
      rating: r.rating,
      tierCode: r.tier_code as TierCode,
    }));
  }

  sendFriendRequest(userId: string, targetCodeOrId: string): { ok: true; peerId: string } | { ok: false; error: string } {
    const raw = String(targetCodeOrId || '').trim();
    const target = this.store.db
      .prepare('SELECT id, account_status FROM users WHERE id = ? OR UPPER(friend_code) = ?')
      .get(raw, raw.toUpperCase()) as { id: string; account_status: string } | undefined;
    if (!target || target.account_status === 'banned') {
      return { ok: false, error: '해당 유저를 찾을 수 없어요.' };
    }
    if (target.id === userId) {
      return { ok: false, error: '자기 자신은 친구로 추가할 수 없어요.' };
    }

    const existing = this.store.db
      .prepare('SELECT status FROM friendships WHERE user_id = ? AND peer_id = ?')
      .get(userId, target.id) as { status: string } | undefined;
    const reverse = this.store.db
      .prepare('SELECT status FROM friendships WHERE user_id = ? AND peer_id = ?')
      .get(target.id, userId) as { status: string } | undefined;

    if (reverse?.status === 'blocked') {
      return { ok: false, error: '친구 요청을 보낼 수 없는 대상이에요.' };
    }
    if (existing?.status === 'accepted') {
      return { ok: false, error: '이미 친구로 등록되어 있어요.' };
    }

    const now = Date.now();
    this.store.transaction(() => {
      if (existing?.status === 'pending_in') {
        // Mutual request -> auto accept!
        this.store.db
          .prepare(`INSERT OR REPLACE INTO friendships (user_id, peer_id, status, updated_at) VALUES (?, ?, 'accepted', ?)`)
          .run(userId, target.id, now);
        this.store.db
          .prepare(`INSERT OR REPLACE INTO friendships (user_id, peer_id, status, updated_at) VALUES (?, ?, 'accepted', ?)`)
          .run(target.id, userId, now);
      } else {
        this.store.db
          .prepare(`INSERT OR REPLACE INTO friendships (user_id, peer_id, status, updated_at) VALUES (?, ?, 'pending_out', ?)`)
          .run(userId, target.id, now);
        this.store.db
          .prepare(`INSERT OR REPLACE INTO friendships (user_id, peer_id, status, updated_at) VALUES (?, ?, 'pending_in', ?)`)
          .run(target.id, userId, now);
      }
    });
    return { ok: true, peerId: target.id };
  }

  respondFriendRequest(userId: string, peerId: string, accept: boolean): { ok: true } | { ok: false; error: string } {
    const existing = this.store.db
      .prepare('SELECT status FROM friendships WHERE user_id = ? AND peer_id = ?')
      .get(userId, peerId) as { status: string } | undefined;
    if (!existing || existing.status !== 'pending_in') {
      return { ok: false, error: '대기 중인 친구 요청이 없어요.' };
    }
    const now = Date.now();
    this.store.transaction(() => {
      if (accept) {
        this.store.db
          .prepare(`UPDATE friendships SET status = 'accepted', updated_at = ? WHERE user_id = ? AND peer_id = ?`)
          .run(now, userId, peerId);
        this.store.db
          .prepare(`UPDATE friendships SET status = 'accepted', updated_at = ? WHERE user_id = ? AND peer_id = ?`)
          .run(now, peerId, userId);
      } else {
        this.store.db.prepare('DELETE FROM friendships WHERE user_id = ? AND peer_id = ?').run(userId, peerId);
        this.store.db.prepare('DELETE FROM friendships WHERE user_id = ? AND peer_id = ?').run(peerId, userId);
      }
    });
    return { ok: true };
  }

  removeFriend(userId: string, peerId: string): void {
    this.store.transaction(() => {
      this.store.db.prepare('DELETE FROM friendships WHERE user_id = ? AND peer_id = ?').run(userId, peerId);
      this.store.db.prepare('DELETE FROM friendships WHERE user_id = ? AND peer_id = ?').run(peerId, userId);
    });
  }

  blockUser(userId: string, peerId: string): void {
    if (userId === peerId) return;
    const now = Date.now();
    this.store.transaction(() => {
      this.store.db
        .prepare(`INSERT OR REPLACE INTO friendships (user_id, peer_id, status, updated_at) VALUES (?, ?, 'blocked', ?)`)
        .run(userId, peerId, now);
      this.store.db
        .prepare(`DELETE FROM friendships WHERE user_id = ? AND peer_id = ? AND status != 'blocked'`)
        .run(peerId, userId);
    });
  }

  listFriends(userId: string): FriendSummary[] {
    const rows = this.store.db
      .prepare(`
        SELECT f.peer_id, f.status, u.friend_code, u.nickname, u.nickname_tag,
               u.avatar_voice_id, u.avatar_icon_id, u.rating, u.tier_code
        FROM friendships f
        JOIN users u ON u.id = f.peer_id
        WHERE f.user_id = ? AND f.status != 'blocked'
        ORDER BY f.status ASC, u.rating DESC
      `)
      .all(userId) as Array<{
      peer_id: string;
      status: FriendSummary['status'];
      friend_code: string;
      nickname: string;
      nickname_tag: string;
      avatar_voice_id: string;
      avatar_icon_id?: string;
      rating: number;
      tier_code: string;
    }>;

    return rows.map((r) => {
      const p = this.presence?.getPresence(r.peer_id) ?? { status: 'offline' as const };
      return {
        userId: r.peer_id,
        friendCode: r.friend_code,
        nickname: r.nickname,
        nicknameTag: r.nickname_tag,
        avatarVoiceId: r.avatar_voice_id,
        avatarIconId: r.avatar_icon_id || '',
        rating: r.rating,
        tierCode: r.tier_code as TierCode,
        status: r.status,
        presence: r.status === 'accepted' ? p.status : 'offline',
        activeMatchId: r.status === 'accepted' ? p.activeMatchId : null,
        activeMatchSummary: r.status === 'accepted' ? (p.activeMatchSummary ?? null) : null,
        friendRoomCode: r.status === 'accepted' ? p.friendRoomCode : null,
      };
    });
  }

  listGuestbookEntries(ownerUserId: string, limit = 30): GuestbookEntry[] {
    const rows = this.store.db
      .prepare(`
        SELECT g.id, g.owner_user_id, g.author_user_id, g.message, g.stamp_id, g.created_at,
               u.nickname, u.nickname_tag, u.tier_code, u.avatar_icon_id, u.avatar_voice_id
        FROM guestbook_entries g
        JOIN users u ON u.id = g.author_user_id
        WHERE g.owner_user_id = ?
        ORDER BY g.created_at DESC, g.id DESC
        LIMIT ?
      `)
      .all(ownerUserId, Math.max(1, Math.min(50, limit))) as Array<{
      id: number;
      owner_user_id: string;
      author_user_id: string;
      message: string;
      stamp_id?: string;
      created_at: number;
      nickname: string;
      nickname_tag: string;
      tier_code: string;
      avatar_icon_id?: string;
      avatar_voice_id?: string;
    }>;

    return rows.map((r) => ({
      id: Number(r.id),
      ownerUserId: r.owner_user_id,
      authorUserId: r.author_user_id,
      authorNickname: r.nickname,
      authorNicknameTag: r.nickname_tag,
      authorTierCode: r.tier_code as TierCode,
      authorAvatarIconId: r.avatar_icon_id || '',
      authorAvatarVoiceId: r.avatar_voice_id || 'zundamon',
      message: r.message,
      stampId: r.stamp_id || '',
      createdAt: Number(r.created_at),
    }));
  }

  getFriendProfileDetail(viewerId: string, targetUserId: string): FriendProfileDetailResponse | null {
    const u = this.store.db
      .prepare(`
        SELECT id, friend_code, nickname, nickname_tag, avatar_voice_id, avatar_icon_id, bio,
               rating, peak_rating, tier_code, ranked_games, full_games,
               rank1_count, rank2_count, rank3_count, rank4_count, total_table_points, account_status
        FROM users
        WHERE id = ?
      `)
      .get(targetUserId) as
      | {
          id: string;
          friend_code: string;
          nickname: string;
          nickname_tag: string;
          avatar_voice_id: string;
          avatar_icon_id?: string;
          bio?: string;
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
          account_status: string;
        }
      | undefined;
    if (!u || u.account_status === 'banned') return null;

    let friendshipStatus: FriendProfileDetailResponse['friendshipStatus'] = 'none';
    if (viewerId === targetUserId) {
      friendshipStatus = 'self';
    } else {
      const f = this.store.db
        .prepare('SELECT status FROM friendships WHERE user_id = ? AND peer_id = ?')
        .get(viewerId, targetUserId) as { status: string } | undefined;
      if (f?.status === 'accepted' || f?.status === 'pending_in' || f?.status === 'pending_out') {
        friendshipStatus = f.status;
      }
    }

    const canSeePresence = friendshipStatus === 'self' || friendshipStatus === 'accepted';
    const pres = canSeePresence
      ? this.presence?.getPresence(targetUserId) ?? { status: 'offline' as const }
      : { status: 'offline' as const };

    const avgTablePoints =
      u.ranked_games > 0
        ? Math.round((Number(u.total_table_points ?? 0) / u.ranked_games) * 100) / 100
        : 0;

    return {
      userId: u.id,
      friendCode: u.friend_code,
      nickname: u.nickname,
      nicknameTag: u.nickname_tag,
      avatarVoiceId: u.avatar_voice_id,
      avatarIconId: u.avatar_icon_id || '',
      bio: u.bio || '',
      rating: u.rating,
      peakRating: u.peak_rating,
      tierCode: u.tier_code as TierCode,
      rankedGames: u.ranked_games,
      fullGames: u.full_games,
      rankCounts: [u.rank1_count, u.rank2_count, u.rank3_count, u.rank4_count],
      avgTablePoints,
      friendshipStatus,
      presence: pres.status,
      activeMatch: pres.activeMatchSummary ?? null,
      friendRoomCode: pres.friendRoomCode ?? null,
      guestbook: this.listGuestbookEntries(targetUserId, 30),
    };
  }

  postGuestbookMessage(
    ownerUserId: string,
    authorUserId: string,
    rawMessage: string,
    rawStampId?: string,
  ): { ok: true; entry: GuestbookEntry } | { ok: false; error: string } {
    const msg = String(rawMessage || '').trim().replace(/\s+/g, ' ');
    const safeStamp =
      typeof rawStampId === 'string' && rawStampId && ALLOWED_AVATAR_ICON_IDS.has(rawStampId)
        ? rawStampId
        : '';
    if (!safeStamp && (msg.length < 1 || msg.length > 160)) {
      return { ok: false, error: '방명록은 1~160자 사이로 작성하거나 이모티콘을 선택해 주세요.' };
    }
    if (msg.length > 160) {
      return { ok: false, error: '방명록은 최대 160자까지 작성할 수 있어요.' };
    }
    const owner = this.store.db
      .prepare('SELECT id, account_status FROM users WHERE id = ?')
      .get(ownerUserId) as { id: string; account_status: string } | undefined;
    if (!owner || owner.account_status === 'banned') {
      return { ok: false, error: '대상 유저를 찾을 수 없어요.' };
    }
    if (ownerUserId !== authorUserId) {
      const f = this.store.db
        .prepare('SELECT status FROM friendships WHERE user_id = ? AND peer_id = ?')
        .get(ownerUserId, authorUserId) as { status: string } | undefined;
      if (f?.status === 'blocked') {
        return { ok: false, error: '방명록을 작성할 수 없는 대상이에요.' };
      }
      if (f?.status !== 'accepted') {
        return { ok: false, error: '등록된 친구의 방명록에만 글을 남길 수 있어요.' };
      }
    }
    // Lightweight anti-spam: max 1 post per 3 seconds by same author
    const recent = this.store.db
      .prepare('SELECT created_at FROM guestbook_entries WHERE author_user_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(authorUserId) as { created_at: number } | undefined;
    const now = Date.now();
    if (recent && now - Number(recent.created_at) < 3_000) {
      return { ok: false, error: '잠시 후 다시 작성해 주세요.' };
    }

    const res = this.store.db
      .prepare('INSERT INTO guestbook_entries (owner_user_id, author_user_id, message, stamp_id, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(ownerUserId, authorUserId, msg, safeStamp, now);
    // Keep table lean: retain newest 80 entries per owner
    this.store.db
      .prepare(`
        DELETE FROM guestbook_entries
        WHERE owner_user_id = ? AND id NOT IN (
          SELECT id FROM guestbook_entries WHERE owner_user_id = ? ORDER BY created_at DESC, id DESC LIMIT 80
        )
      `)
      .run(ownerUserId, ownerUserId);

    const insertedId = Number(res.lastInsertRowid);
    const list = this.listGuestbookEntries(ownerUserId, 5);
    const entry = list.find((e) => e.id === insertedId) ?? list[0];
    return { ok: true, entry };
  }

  deleteGuestbookMessage(requesterId: string, entryId: number): { ok: true } | { ok: false; error: string } {
    const row = this.store.db
      .prepare('SELECT id, owner_user_id, author_user_id FROM guestbook_entries WHERE id = ?')
      .get(entryId) as { id: number; owner_user_id: string; author_user_id: string } | undefined;
    if (!row) return { ok: false, error: '방명록 글을 찾을 수 없어요.' };
    if (row.owner_user_id !== requesterId && row.author_user_id !== requesterId) {
      return { ok: false, error: '삭제 권한이 없어요.' };
    }
    this.store.db.prepare('DELETE FROM guestbook_entries WHERE id = ?').run(entryId);
    return { ok: true };
  }

  getAcceptedFriendIds(userId: string): string[] {
    const rows = this.store.db
      .prepare(`SELECT peer_id FROM friendships WHERE user_id = ? AND status = 'accepted'`)
      .all(userId) as Array<{ peer_id: string }>;
    return rows.map((r) => r.peer_id);
  }

  getLeaderboard(opts?: { mode?: 'overall' | 'full_only'; limit?: number }): {
    seasonId: string;
    seasonLabel: string;
    entries: LeaderboardEntry[];
  } {
    const limit = Math.max(1, Math.min(100, opts?.limit ?? 50));
    const whereClause =
      opts?.mode === 'full_only'
        ? `account_status = 'active' AND full_games >= 1`
        : `account_status = 'active' AND ranked_games >= 1`;

    const rows = this.store.db
      .prepare(`
        SELECT id, friend_code, nickname, nickname_tag, avatar_voice_id,
               rating, peak_rating, tier_code, ranked_games, full_games,
               rank1_count, rank2_count, rank3_count, rank4_count
        FROM users
        WHERE ${whereClause}
        ORDER BY rating DESC, full_games DESC, ranked_games DESC
        LIMIT ?
      `)
      .all(limit) as Array<{
      id: string;
      friend_code: string;
      nickname: string;
      nickname_tag: string;
      avatar_voice_id: string;
      rating: number;
      peak_rating: number;
      tier_code: string;
      ranked_games: number;
      full_games: number;
      rank1_count: number;
      rank2_count: number;
      rank3_count: number;
      rank4_count: number;
    }>;

    return {
      seasonId: CURRENT_SEASON.id,
      seasonLabel: CURRENT_SEASON.fullLabelKo,
      entries: rows.map((r, idx) => {
        const total = Math.max(1, r.rank1_count + r.rank2_count + r.rank3_count + r.rank4_count);
        const avgPlace =
          (r.rank1_count * 1 + r.rank2_count * 2 + r.rank3_count * 3 + r.rank4_count * 4) / total;
        return {
          rank: idx + 1,
          userId: r.id,
          friendCode: r.friend_code,
          nickname: r.nickname,
          nicknameTag: r.nickname_tag,
          avatarVoiceId: r.avatar_voice_id,
          rating: r.rating,
          peakRating: r.peak_rating,
          tierCode: r.tier_code as TierCode,
          rankedGames: r.ranked_games,
          fullGames: r.full_games,
          avgPlacement: Math.round(avgPlace * 100) / 100,
        };
      }),
    };
  }
}
