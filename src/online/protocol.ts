/**
 * Shared Wire Protocol Types between Frontend (`RemoteWsMcrSession` / `onlineClient`)
 * and OCI Authoritative Backend (`server/`).
 */

import type {
  BotzoneStepEvent,
  MatchLength,
  McrLegalAction,
  McrPlayerConfig,
  McrRoundHistoryRecord,
  McrRoundSettlement,
} from '../mcr/mcrGame.ts';
import type {
  McrTableSnapshot,
  OnlineMatchMode,
  OnlineSeatRatingChange,
  OnlineTableStamp,
  OnlineTurnTimerSnapshot,
  SeatConnectionState,
} from '../session/types.ts';
import type { TierCode } from './tierMeta.ts';

export const ONLINE_STAMPS = [
  { id: 'c0_e1', label: '반짝 화이팅', img: '/stamps/c0_e1.png' },
  { id: 'c0_e2', label: '흐엉 울상', img: '/stamps/c0_e2.png' },
  { id: 'c0_e3', label: '멘붕 웃음', img: '/stamps/c0_e3.png' },
  { id: 'c0_e4', label: '장고 고민', img: '/stamps/c0_e4.png' },
  { id: 'c1_e1', label: '쉿 윙크', img: '/stamps/c1_e1.png' },
  { id: 'c1_e2', label: '부들부들', img: '/stamps/c1_e2.png' },
  { id: 'c1_e3', label: '승부 눈빛', img: '/stamps/c1_e3.png' },
  { id: 'c1_e4', label: '어쩔 수 없지', img: '/stamps/c1_e4.png' },
  { id: 'c2_e1', label: '흐물흐물', img: '/stamps/c2_e1.png' },
  { id: 'c2_e2', label: '구름 퐁당', img: '/stamps/c2_e2.png' },
  { id: 'c2_e3', label: '똥패', img: '/stamps/c2_e3.png' },
] as const;

export type OnlineStampId = (typeof ONLINE_STAMPS)[number]['id'];

export const PROFILE_AVATAR_ICONS = ONLINE_STAMPS;
export type ProfileAvatarIconId = OnlineStampId;

export const ALLOWED_AVATAR_ICON_IDS: ReadonlySet<string> = new Set([
  '',
  ...PROFILE_AVATAR_ICONS.map((x) => x.id),
]);

/**
 * Resolve a player's portrait URL from their chosen `avatarIconId` (if set),
 * otherwise falling back cleanly to their character voice default.
 */
export function resolveProfileIconUrl(
  avatarIconId?: string | null,
  voiceId?: string | null,
): string {
  if (avatarIconId) {
    const found = PROFILE_AVATAR_ICONS.find((x) => x.id === avatarIconId);
    if (found) return found.img;
  }
  if (voiceId === 'zundamon') return '/stamps/c0_e1.png';
  if (voiceId === 'kasukabe_tsumugi') return '/stamps/c1_e1.png';
  if (voiceId === 'shikoku_metan') return '/stamps/c2_e1.png';
  if (voiceId === 'meimei_himari') return '/stamps/c0_e4.png';
  return '/stamps/c1_e4.png';
}

export interface ActiveMatchSummaryInfo {
  matchId: string;
  mode: OnlineMatchMode;
  matchLength: MatchLength;
  playerNames: string[];
}

export interface OnlineUserProfile {
  id: string;
  friendCode: string;
  nickname: string;
  nicknameTag: string;
  displayName: string; // e.g. '치즈나베#4821' or '치즈나베'
  avatarVoiceId: string;
  avatarIconId?: string;
  bio?: string;
  titleId: string;
  seasonId?: string;
  seasonLabel?: string;
  isGuest: boolean;
  linkedProviders: string[];
  rating: number;
  peakRating: number;
  tierCode: TierCode;
  rankedGames: number;
  fullGames: number;
  rankCounts: [number, number, number, number];
  /** Cumulative official MCR 4·2·1·0 Table Points across ranked matches */
  totalTablePoints?: number;
  /** Average MCR Table Points per ranked match (official baseline = 1.75) */
  avgTablePoints?: number;
  abandonCount: number;
  matchBanUntil: number;
  nicknameNextChangeAt: number;
  activeMatchId: string | null;
  activeMatchInfo?: ActiveMatchSummaryInfo | null;
}

export type PresenceStatus = 'offline' | 'lobby' | 'queue' | 'friend_room' | 'in_match' | 'spectating';

export interface FriendActiveMatchSummary {
  matchId: string;
  mode: OnlineMatchMode;
  matchLength: MatchLength;
  roundIndex: number;
  totalRounds: number;
  playerNames: string[];
  spectatable: boolean;
  availableAt?: number;
  spectateDelaySec?: number;
}

export interface FriendSummary {
  userId: string;
  friendCode: string;
  nickname: string;
  nicknameTag: string;
  avatarVoiceId: string;
  avatarIconId?: string;
  rating: number;
  tierCode: TierCode;
  status: 'accepted' | 'pending_out' | 'pending_in' | 'blocked';
  presence: PresenceStatus;
  activeMatchId?: string | null;
  activeMatchSummary?: FriendActiveMatchSummary | null;
  friendRoomCode?: string | null;
}

export interface GuestbookEntry {
  id: number;
  ownerUserId: string;
  authorUserId: string;
  authorNickname: string;
  authorNicknameTag: string;
  authorTierCode: TierCode;
  authorAvatarIconId?: string;
  authorAvatarVoiceId?: string;
  message: string;
  stampId?: string;
  createdAt: number;
}

export interface FriendProfileDetailResponse {
  userId: string;
  friendCode: string;
  nickname: string;
  nicknameTag: string;
  avatarVoiceId: string;
  avatarIconId?: string;
  bio?: string;
  rating: number;
  peakRating: number;
  tierCode: TierCode;
  rankedGames: number;
  fullGames: number;
  rankCounts: [number, number, number, number];
  avgTablePoints: number;
  friendshipStatus: 'self' | 'accepted' | 'pending_in' | 'pending_out' | 'none';
  presence: PresenceStatus;
  activeMatch: FriendActiveMatchSummary | null;
  friendRoomCode: string | null;
  guestbook: GuestbookEntry[];
}

export interface FriendRoomSeatView {
  slot: number; // 0..3
  kind: 'empty' | 'human' | 'ai';
  userId?: string;
  nickname?: string;
  tierCode?: TierCode;
  rating?: number;
  voiceId: string;
  avatarIconId?: string;
  aiModelId?: string;
  ready: boolean;
}

export interface FriendRoomView {
  roomCode: string;
  hostUserId: string;
  title: string;
  isPublic: boolean;
  matchLength: MatchLength;
  timeBaseSec: number;
  timeBankSec: number;
  spectateDelaySec: number; // 600 | 180 | 0
  allowSpectators: boolean;
  shuffleSeats: boolean;
  /** Optional Friend-Room-only practice toggle enabling local on-device neural AI coaching (NEVER allowed in Ranked/Tournament) */
  allowAiAssist?: boolean;
  status: 'waiting' | 'playing' | 'closed';
  matchId?: string;
  seats: [FriendRoomSeatView, FriendRoomSeatView, FriendRoomSeatView, FriendRoomSeatView];
  createdAt: number;
}

export interface SpectateMatchSummary {
  matchId: string;
  mode: OnlineMatchMode;
  matchLength: MatchLength;
  roundIndex: number;
  totalRounds: number;
  avgRating: number;
  players: Array<{
    playerIdx: number;
    name: string;
    tierCode?: string;
    rating?: number;
    isAi: boolean;
    score: number;
  }>;
  startedAt: number;
  spectateDelaySec: number;
  availableAt: number; // startedAt + spectateDelaySec * 1000
  spectatorCount: number;
}

export type TournamentScoringRule =
  | 'mcr_official'
  | 'mcr_best_3_consec'
  | 'mcr_best_5_consec'
  | 'total'
  | 'best_3_consec'
  | 'best_5_consec'
  | 'none';

export interface TournamentSummary {
  id: string;
  joinCode: string;
  title: string;
  description: string;
  hostNickname: string;
  matchLength: MatchLength;
  timeBaseSec: number;
  timeBankSec: number;
  scoringRule: TournamentScoringRule;
  isPublic: boolean;
  autoMatch: boolean;
  allowStamps: boolean;
  spectateDelaySec: number;
  minTierCode: string;
  maxTierCode: string;
  maxGamesPerPlayer: number;
  startsAt: number;
  endsAt: number;
  status: 'upcoming' | 'open' | 'ended';
  participantCount: number;
  joined: boolean;
  myGamesPlayed?: number;
  queuedCount: number;
}

export interface OnlinePaipuSummary {
  matchId: string;
  mode: OnlineMatchMode;
  matchLength: MatchLength;
  startedAt: number;
  finishedAt: number;
  players: Array<{
    playerIdx: number;
    userId?: string;
    name: string;
    isAi: boolean;
    score: number;
    placement: number;
    tablePoints?: number;
    ratingDelta: number;
  }>;
}

export interface CanonicalMatchEvent {
  seq: number;
  serverTs: number;
  roundIndex: number;
  kind:
    | 'match_init'
    | 'round_start'
    | 'step'
    | 'round_end'
    | 'match_end';
  /** match_init */
  matchLength?: MatchLength;
  players?: McrPlayerConfig[];
  /** round_start */
  roundWind?: number;
  roundNumber?: number;
  seatToPlayer?: [number, number, number, number];
  initialWall?: number[];
  /** step */
  stepEvent?: BotzoneStepEvent;
  /** round_end */
  settlement?: McrRoundSettlement;
  /** match_end */
  finalScores?: [number, number, number, number];
  ratingChanges?: OnlineSeatRatingChange[];
}

/** Serialized snapshot sent over WebSocket (Map converted to plain array entries) */
export interface WireMcrTableSnapshot extends Omit<McrTableSnapshot, 'discardTenpaiMap'> {
  discardTenpaiEntries: Array<[number, McrTableSnapshot['discardTenpaiMap'] extends Map<number, infer V> ? V : never]>;
}

export interface SealedCryptoEnvelope {
  /** Base64 RSA-OAEP-256 encrypted 32-byte AES-GCM key */
  encKey: string;
  /** Base64 12-byte AES-GCM IV */
  iv: string;
  /** Base64 AES-256-GCM ciphertext + 16-byte auth tag */
  ciphertext: string;
}

/** Client -> Server WebSocket Messages */
export type ClientWsMessage =
  | { type: 'auth'; token: string }
  | { type: 'ping'; clientTs: number }
  | { type: 'ai_worker_register'; publicKeySpki: string; installedNeuralModels: string[]; paused?: boolean }
  | { type: 'ai_compute_res'; matchId: string; jobId: string; envelope: SealedCryptoEnvelope }
  | { type: 'ai_compute_err'; matchId: string; jobId: string; reason?: string }
  | { type: 'queue_join'; lengths: MatchLength[]; tournamentId?: string; installedNeuralModels?: string[] }
  | { type: 'queue_leave' }
  | { type: 'ready_check_reply'; proposalId: string; accept: boolean }
  | { type: 'ai_fill_reply'; proposalId: string; accept: boolean }
  | { type: 'match_resume'; matchId: string }
  | { type: 'match_action'; matchId: string; roundIndex: number; actionSeq: number; action: McrLegalAction }
  | { type: 'match_next_round'; matchId: string; roundIndex: number }
  | { type: 'match_stamp'; matchId: string; stampId: string }
  | { type: 'match_cancel_afk'; matchId: string }
  | { type: 'match_end_vote'; matchId: string; vote: 'propose' | 'accept' | 'decline' }
  | { type: 'friend_room_subscribe'; roomCode: string }
  | { type: 'friend_room_unsubscribe'; roomCode: string }
  | { type: 'spectate_subscribe'; matchId: string }
  | { type: 'spectate_unsubscribe'; matchId: string };

/** Server -> Client WebSocket Messages */
export type ServerWsMessage =
  | {
      type: 'auth_ok';
      user: OnlineUserProfile;
      serverNow: number;
      onlineCount: number;
      playingCount: number;
      serverPublicKeySpki?: string;
    }
  | {
      type: 'ai_compute_req';
      matchId: string;
      jobId: string;
      aiSeat: number;
      preferredModelId: string;
      envelope: SealedCryptoEnvelope;
    }
  | { type: 'auth_error'; error: string }
  | { type: 'session_kicked'; reason: string; revokeLocalToken?: boolean }
  | { type: 'pong'; clientTs: number; serverNow: number }
  | { type: 'error'; code: string; message: string }
  | {
      type: 'lobby_stats';
      onlineCount: number;
      playingCount: number;
      queueCounts: Record<MatchLength, number>;
    }
  | {
      type: 'queue_state';
      inQueue: boolean;
      lengths: MatchLength[];
      joinedAt?: number;
      elapsedSec?: number;
      estimatedWaitSec?: number;
      currentWindowR?: number | null;
      tournamentId?: string;
    }
  | {
      type: 'ready_check';
      proposalId: string;
      matchLength: MatchLength;
      mode: OnlineMatchMode;
      expiresAt: number;
      serverNow: number;
      acceptedCount: number;
      totalHumans: number;
    }
  | {
      type: 'ai_fill_offer';
      proposalId: string;
      matchLength: MatchLength;
      humanCount: number;
      aiCount: number;
      ratingScalePct: number;
      expiresAt: number;
      serverNow: number;
      acceptedCount: number;
    }
  | { type: 'match_found'; matchId: string; mode: OnlineMatchMode; matchLength: MatchLength }
  | { type: 'match_snapshot'; matchId: string; snapshot: WireMcrTableSnapshot; isReload?: boolean }
  | { type: 'match_timer'; matchId: string; turnTimer: OnlineTurnTimerSnapshot }
  | { type: 'match_seat_conn'; matchId: string; seat: number; state: SeatConnectionState }
  | { type: 'match_stamp'; matchId: string; stamp: OnlineTableStamp }
  | {
      type: 'match_ended';
      matchId: string;
      ratingChanges: OnlineSeatRatingChange[];
      paipuMatchId: string;
    }
  | {
      type: 'match_end_vote_state';
      matchId: string;
      proposerUserId: string;
      proposerName: string;
      acceptedUserIds: string[];
      requiredHumans: number;
      expiresAt: number;
    }
  | {
      type: 'match_end_vote_cleared';
      matchId: string;
      reason: 'declined' | 'expired' | 'aborted';
      byName?: string;
    }
  | {
      type: 'match_aborted';
      matchId: string;
      reason: string;
    }
  | { type: 'friend_room_update'; room: FriendRoomView }
  | { type: 'friend_invite'; fromUser: { id: string; nickname: string; tierCode: TierCode }; roomCode: string; title: string }
  | { type: 'friend_presence'; userId: string; presence: PresenceStatus; activeMatchId?: string | null; activeMatchSummary?: FriendActiveMatchSummary | null }
  | {
      type: 'friends_updated';
      reason: 'request' | 'accepted' | 'declined' | 'removed' | 'guestbook';
      fromNickname?: string;
      ownerUserId?: string;
    }
  | {
      type: 'spectate_waiting';
      matchId: string;
      availableAt: number;
      serverNow: number;
      spectateDelaySec: number;
      spectatorCount: number;
    }
  | {
      type: 'spectate_init';
      matchId: string;
      mode: OnlineMatchMode;
      spectateDelaySec: number;
      spectatorCount: number;
      events: CanonicalMatchEvent[];
      serverNow: number;
    }
  | {
      type: 'spectate_events';
      matchId: string;
      events: CanonicalMatchEvent[];
      spectatorCount: number;
      serverNow: number;
    };

export interface OnlinePaipuDetailResponse {
  matchId: string;
  mode: OnlineMatchMode;
  matchLength: MatchLength;
  startedAt: number;
  finishedAt: number;
  players: McrPlayerConfig[];
  finalScores: [number, number, number, number];
  rounds: McrRoundHistoryRecord[];
  botzoneJsonl: string;
  ratingChanges: OnlineSeatRatingChange[];
}
