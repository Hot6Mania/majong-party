/**
 * Complete Authoritative Online Multiplayer Server (`OnlinePartyServer`) for 작연(雀宴).
 *
 * Integrates:
 *  - REST API (Auth, Profile, Leaderboard, Friends, Friend Rooms, Spectate, Tournaments, Paipu, Reports)
 *  - WebSocket Gateway (`/ws`) with 15s heartbeat, 5s auth timeout, token-bucket rate limiting,
 *    automatic ⚡ 번개맨 disconnect detection, instant reconnect (`match_resume`),
 *    single-pool rating matchmaker (2-min consent AI fill), and 10-minute delayed spectating
 *  - Season 0 (`S0 · 프리시즌`) rating/stats atomic settlement & gzipped paipu persistence
 */

import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { MatchLength, McrLegalAction } from '../../src/mcr/mcrGame.ts';
import type {
  ClientWsMessage,
  OnlineUserProfile,
  PresenceStatus,
  SealedCryptoEnvelope,
  ServerWsMessage,
} from '../../src/online/protocol.ts';
import {
  CURRENT_SEASON,
  INITIAL_RATING,
  INITIAL_TIER_CODE,
  getCalibratedAiRating,
  pickRankedAiModelsForRating,
  tierForRatingRaw,
} from '../../src/online/tierMeta.ts';
import type { AiDecisionContext, OnlineMatchMode } from '../../src/session/types.ts';
import { AuthService } from './auth/authService.ts';
import { ServerAiCryptoBox } from './crypto/aiEnvelope.ts';
import { OnlineDatabase } from './db/database.ts';
import { AiComputeRouter } from './game/aiComputeRouter.ts';
import { OnlineMatchmaker, type MatchmakerConfig } from './game/matchmaker.ts';
import {
  OnlineMatchRoom,
  type OnlineMatchFinalizedPayload,
  type OnlineRoomPlayerMeta,
  type OnlineRoomTimingConfig,
  type SerializedOnlineRoomCheckpoint,
  computeAbandonCooldownMs,
} from './game/onlineMatchRoom.ts';
import { SpectatorRelay } from './game/spectatorRelay.ts';
import { ReportService } from './moderation/reportService.ts';
import { FriendRoomManager } from './rooms/friendRoomManager.ts';
import { SocialService } from './social/socialService.ts';
import { TournamentService } from './tournaments/tournamentService.ts';
import { attachWebSocketUpgrade, type ManagedWsSocket } from './ws/rfc6455.ts';

const DEFAULT_ALLOWED_ORIGINS = new Set([
  'https://mahjong-party.cnabe.stream',
  'https://majong-party.pages.dev',
  'https://appassets.androidplatform.net',
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
  'http://localhost:5178',
  'http://127.0.0.1:5178',
  'http://localhost:4178',
]);

const AI_VOICES = ['zundamon', 'kasukabe_tsumugi', 'shikoku_metan', 'meimei_himari'];

class TokenBucketLimiter {
  private buckets = new Map<string, { tokens: number; lastRefill: number }>();
  private readonly capacity: number;
  private readonly refillPerSec: number;

  constructor(capacity: number, refillPerSec: number) {
    this.capacity = capacity;
    this.refillPerSec = refillPerSec;
  }

  consume(key: string, cost = 1): boolean {
    const now = Date.now();
    const cur = this.buckets.get(key) ?? { tokens: this.capacity, lastRefill: now };
    const elapsedSec = Math.max(0, (now - cur.lastRefill) / 1000);
    cur.tokens = Math.min(this.capacity, cur.tokens + elapsedSec * this.refillPerSec);
    cur.lastRefill = now;
    if (cur.tokens < cost) {
      this.buckets.set(key, cur);
      return false;
    }
    cur.tokens -= cost;
    this.buckets.set(key, cur);
    return true;
  }
}

export interface OnlineServerOptions {
  dbPath?: string;
  adminApiKey?: string;
  discordReportWebhookUrl?: string;
  discordClientId?: string;
  discordClientSecret?: string;
  discordRedirectUri?: string;
  googleClientId?: string;
  googleClientSecret?: string;
  googleRedirectUri?: string;
  frontendOrigin?: string;
  matchmakerConfig?: Partial<MatchmakerConfig>;
  roomTimingOverride?: Partial<OnlineRoomTimingConfig>;
  allowedOrigins?: string[];
  heartbeatIntervalMs?: number;
}

interface AuthedSocketState {
  ws: ManagedWsSocket;
  userId: string | null;
  authTimer: ReturnType<typeof setTimeout> | null;
  kicked?: boolean;
}

export class OnlinePartyServer {
  readonly db: OnlineDatabase;
  readonly auth: AuthService;
  readonly social: SocialService;
  readonly tournaments: TournamentService;
  readonly reports: ReportService;
  readonly matchmaker: OnlineMatchmaker;
  readonly friendRooms: FriendRoomManager;
  readonly spectators: SpectatorRelay;
  readonly aiCrypto: ServerAiCryptoBox;
  readonly httpServer: HttpServer;

  private readonly allowedOrigins: Set<string>;
  private readonly adminApiKey: string;
  private readonly discordClientId: string;
  private readonly discordClientSecret: string;
  private readonly discordRedirectUri: string;
  private readonly googleClientId: string;
  private readonly googleClientSecret: string;
  private readonly googleRedirectUri: string;
  private readonly frontendOrigin: string;
  private readonly roomTimingOverride?: Partial<OnlineRoomTimingConfig>;
  private oauthStates = new Map<
    string,
    {
      linkUserId?: string;
      returnOrigin: string;
      returnPath: string;
      handoffId?: string;
      clientKind: 'web' | 'android' | 'desktop';
      expiresAt: number;
    }
  >();
  private oauthHandoffs = new Map<
    string,
    {
      token?: string;
      linked?: boolean;
      error?: string;
      returnPath: string;
      expiresAt: number;
    }
  >();

  private socketsById = new Map<string, AuthedSocketState>();
  /** Single-session socket registry: new login or second tab cleanly replaces the previous connection. */
  private userToSockets = new Map<string, Set<ManagedWsSocket>>();
  private readonly aiRouter: AiComputeRouter;
  private activeMatches = new Map<string, OnlineMatchRoom>();
  private userToActiveMatch = new Map<string, string>();
  private startedAt = Date.now();

  private httpLimiter = new TokenBucketLimiter(90, 2);
  private wsMsgLimiter = new TokenBucketLimiter(24, 10);
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private statsTimer: ReturnType<typeof setInterval> | null = null;

  constructor(opts: OnlineServerOptions = {}) {
    this.allowedOrigins = new Set([...DEFAULT_ALLOWED_ORIGINS, ...(opts.allowedOrigins ?? [])]);
    this.adminApiKey = (opts.adminApiKey ?? process.env.ADMIN_API_KEY ?? '').trim();
    this.discordClientId = (opts.discordClientId ?? process.env.DISCORD_CLIENT_ID ?? '').trim();
    this.discordClientSecret = (opts.discordClientSecret ?? process.env.DISCORD_CLIENT_SECRET ?? '').trim();
    this.discordRedirectUri = (
      opts.discordRedirectUri ??
      process.env.DISCORD_REDIRECT_URI ??
      'https://mp-api.cnabe.stream/api/auth/discord/callback'
    ).trim();
    this.googleClientId = (opts.googleClientId ?? process.env.GOOGLE_CLIENT_ID ?? '').trim();
    this.googleClientSecret = (opts.googleClientSecret ?? process.env.GOOGLE_CLIENT_SECRET ?? '').trim();
    this.googleRedirectUri = (
      opts.googleRedirectUri ??
      process.env.GOOGLE_REDIRECT_URI ??
      'https://mp-api.cnabe.stream/api/auth/google/callback'
    ).trim();
    this.frontendOrigin = (
      opts.frontendOrigin ??
      process.env.FRONTEND_ORIGIN ??
      'https://mahjong-party.cnabe.stream'
    )
      .trim()
      .replace(/\/+$/, '');
    this.roomTimingOverride = opts.roomTimingOverride;

    this.db = new OnlineDatabase(opts.dbPath ?? ':memory:');
    this.aiCrypto = new ServerAiCryptoBox();
    this.aiRouter = new AiComputeRouter({
      crypto: this.aiCrypto,
      sendToSocket: (socketId, msg) => this.sendToSocket(socketId, msg),
      isUserInActiveMatch: (uid) => this.userToActiveMatch.has(uid),
    });
    this.auth = new AuthService(this.db, {
      getActiveMatchIdForUser: (uid) => this.userToActiveMatch.get(uid) ?? null,
      getActiveMatchInfoForUser: (uid) => {
        const mid = this.userToActiveMatch.get(uid);
        if (!mid) return null;
        const room = this.activeMatches.get(mid);
        if (!room) return null;
        return {
          matchId: room.matchId,
          mode: room.mode,
          matchLength: room.matchLength,
          playerNames: room.players.map((p) => p.name),
        };
      },
    });
    this.social = new SocialService(this.db, {
      getPresence: (uid) => this.getUserPresence(uid),
    });
    this.tournaments = new TournamentService(this.db);
    this.reports = new ReportService(this.db, {
      discordWebhookUrl: opts.discordReportWebhookUrl,
    });

    this.spectators = new SpectatorRelay((uid, msg) => this.sendToUser(uid, msg));
    this.matchmaker = new OnlineMatchmaker(
      {
        sendToUser: (uid, msg) => this.sendToUser(uid, msg),
        onStartMatch: (req) => {
          const tInfo = req.tournamentId ? this.tournaments.getTournamentSummary(req.tournamentId) : null;
          this.launchMatchedGame({
            mode: req.mode,
            tournamentId: req.tournamentId,
            matchLength: req.matchLength,
            humans: req.humans,
            aiCount: req.aiCount,
            timeBaseSec: tInfo ? tInfo.timeBaseSec : 5,
            timeBankSec: tInfo ? tInfo.timeBankSec : 20,
            spectateDelaySec: tInfo ? tInfo.spectateDelaySec : 420,
          });
        },
        isUserInActiveMatch: (uid) => this.userToActiveMatch.has(uid),
      },
      opts.matchmakerConfig,
    );
    this.tournaments.setQueueCounter((tid) => this.matchmaker.getTournamentQueueCount(tid));

    this.friendRooms = new FriendRoomManager({
      sendToUser: (uid, msg) => this.sendToUser(uid, msg),
      onStartRoomMatch: ({ room, humanUsersBySlot }) => {
        const humans: OnlineUserProfile[] = [];
        const seatOrder = [0, 1, 2, 3];
        if (room.shuffleSeats) {
          for (let i = seatOrder.length - 1; i > 0; i--) {
            const j = randomInt(0, i + 1);
            [seatOrder[i], seatOrder[j]] = [seatOrder[j], seatOrder[i]];
          }
        }
        const players: OnlineRoomPlayerMeta[] = seatOrder.map((origSlot, playerIdx) => {
          const s = room.seats[origSlot];
          if (s.kind === 'human' && s.userId) {
            const u = humanUsersBySlot.get(origSlot)!;
            humans.push(u);
            return {
              playerIdx,
              userId: u.id,
              friendCode: u.friendCode,
              name: u.nickname,
              voiceId: u.avatarVoiceId,
              avatarIconId: u.avatarIconId || '',
              isHuman: true,
              rating: u.rating,
              tierCode: u.tierCode,
              rankedGames: u.rankedGames,
            };
          }
          const aiModelId = s.aiModelId || 'builtin-tactical';
          const aiRating = getCalibratedAiRating(aiModelId, INITIAL_RATING);
          return {
            playerIdx,
            name: s.nickname || `AI ${playerIdx + 1}`,
            voiceId: s.voiceId || AI_VOICES[playerIdx % 4],
            isHuman: false,
            aiModelId,
            rating: aiRating,
            tierCode: tierForRatingRaw(aiRating).code,
            rankedGames: 0,
          };
        });
        return this.launchCustomRoom({
          mode: 'friend',
          tournamentId: null,
          matchLength: room.matchLength,
          players: players as [
            OnlineRoomPlayerMeta,
            OnlineRoomPlayerMeta,
            OnlineRoomPlayerMeta,
            OnlineRoomPlayerMeta,
          ],
          timeBaseSec: room.timeBaseSec,
          timeBankSec: room.timeBankSec,
          spectateDelaySec: room.allowSpectators ? room.spectateDelaySec : -1,
          allowAiAssist: Boolean(room.allowAiAssist),
        });
      },
    });

    this.httpServer = createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });

    attachWebSocketUpgrade(this.httpServer, {
      path: '/ws',
      isOriginAllowed: (origin) => this.isOriginAllowed(origin),
      onConnection: (ws) => this.handleWsConnection(ws),
    });

    // Heartbeat sweep every 15s (terminates silent zombies -> triggers ⚡ 번개맨!)
    const hbMs = opts.heartbeatIntervalMs ?? 15_000;
    this.heartbeatTimer = setInterval(() => {
      for (const st of this.socketsById.values()) {
        if (!st.ws.isAlive) {
          st.ws.terminate();
          continue;
        }
        st.ws.isAlive = false;
        st.ws.ping();
      }
    }, hbMs);

    // Lobby live stats broadcast every 5s
    this.statsTimer = setInterval(() => this.broadcastLobbyStats(), 5_000);

    // Automatically restore any in-progress matches from SQLite checkpoints so server restarts never drop live games!
    this.restoreActiveMatchesFromDb();
  }

  private restoreActiveMatchesFromDb(): void {
    const MAX_RESTORE_AGE_MS = 2 * 60 * 60 * 1000; // 2 hours
    const now = Date.now();
    const rows = this.db.listActiveCheckpoints();
    let restored = 0;

    for (const row of rows) {
      if (now - row.updatedAt > MAX_RESTORE_AGE_MS) {
        this.db.deleteActiveCheckpoint(row.matchId);
        continue;
      }
      const meta = this.db.getPlayingMatchMeta(row.matchId);
      if (!meta) {
        this.db.deleteActiveCheckpoint(row.matchId);
        continue;
      }

      try {
        const parsed = JSON.parse(row.stateJson) as
          | SerializedOnlineRoomCheckpoint
          | import('../../src/mcr/mcrGame.ts').SerializedMcrGameState;
        const isV2 =
          typeof parsed === 'object' &&
          parsed !== null &&
          'v' in parsed &&
          parsed.v === 2 &&
          'engine' in parsed;

        const players = meta.players.map((p) => ({
          playerIdx: p.playerIdx,
          userId: p.userId,
          friendCode: p.friendCode,
          name: p.displayName,
          voiceId: p.voiceId,
          avatarIconId: p.avatarIconId,
          isHuman: !p.isAi,
          aiModelId: p.aiModelId,
          rating: p.rating,
          tierCode: p.tierCode,
          rankedGames: p.rankedGames,
        })) as [
          OnlineRoomPlayerMeta,
          OnlineRoomPlayerMeta,
          OnlineRoomPlayerMeta,
          OnlineRoomPlayerMeta,
        ];

        const room = new OnlineMatchRoom({
          matchId: meta.matchId,
          mode: meta.mode,
          tournamentId: meta.tournamentId,
          matchLength: meta.matchLength,
          spectateDelaySec: meta.spectateDelaySec,
          players,
          timing: {
            timeBaseSec: meta.timeBaseSec,
            timeBankSec: meta.timeBankSec,
            ...this.roomTimingOverride,
          },
          restoredCheckpoint: isV2 ? (parsed as SerializedOnlineRoomCheckpoint) : undefined,
          restoredEngineState: isV2
            ? undefined
            : (parsed as import('../../src/mcr/mcrGame.ts').SerializedMcrGameState),
          callbacks: {
            sendToUser: (uid, msg) => this.sendToUser(uid, msg),
            onCheckpoint: (mid, stateJson) => this.db.saveActiveCheckpoint(mid, stateJson),
            getSpectatorCount: (mid) => this.spectators.getSpectatorCount(mid),
            onMatchFinished: (payload) => this.handleMatchFinalized(payload),
            onMatchAborted: (mid) => this.handleMatchAborted(mid),
            requestDelegatedNeuralMove: (req) => this.delegateNeuralAiCompute(req),
          },
        });

        this.activeMatches.set(meta.matchId, room);
        if (meta.spectateDelaySec >= 0) {
          this.spectators.registerMatch(room);
        }
        for (const p of players) {
          if (p.isHuman && p.userId) {
            this.userToActiveMatch.set(p.userId, meta.matchId);
          }
        }
        room.startRestored(20_000);
        restored++;
      } catch (err) {
        console.warn(`[mahjong-party-online] failed to restore checkpoint ${row.matchId}:`, err);
        this.db.deleteActiveCheckpoint(row.matchId);
      }
    }

    if (restored > 0) {
      console.log(`[mahjong-party-online] restored ${restored} active match(es) from SQLite checkpoints`);
    }
  }

  private isOriginAllowed(origin: string): boolean {
    if (!origin) return true;
    if (this.allowedOrigins.has(origin)) return true;
    if (/^https?:\/\/localhost(:\d+)?$/i.test(origin)) return true;
    if (/^https?:\/\/127\.0\.0\.1(:\d+)?$/i.test(origin)) return true;
    return false;
  }

  getUserPresence(userId: string): {
    status: PresenceStatus;
    activeMatchId?: string | null;
    activeMatchSummary?: import('../../src/online/protocol.ts').FriendActiveMatchSummary | null;
    friendRoomCode?: string | null;
  } {
    const activeMatchId = this.userToActiveMatch.get(userId) ?? null;
    if (activeMatchId) {
      const room = this.activeMatches.get(activeMatchId);
      let activeMatchSummary: import('../../src/online/protocol.ts').FriendActiveMatchSummary | null = null;
      if (room && !room.isFinished()) {
        const s = room.getSummaryForSpectatorList();
        activeMatchSummary = {
          matchId: s.matchId,
          mode: s.mode,
          matchLength: s.matchLength,
          roundIndex: s.roundIndex,
          totalRounds: s.totalRounds,
          playerNames: s.players.map((p) => p.name),
          spectatable: s.spectateDelaySec >= 0,
          availableAt: s.availableAt,
          spectateDelaySec: s.spectateDelaySec,
        };
      }
      return { status: 'in_match', activeMatchId, activeMatchSummary };
    }
    if (!this.userToSockets.has(userId)) return { status: 'offline' };
    if (this.matchmaker.isUserQueued(userId)) return { status: 'queue' };
    const roomCode = this.friendRooms.getRoomCodeForUser(userId);
    if (roomCode) return { status: 'friend_room', friendRoomCode: roomCode };
    return { status: 'lobby' };
  }

  private notifyFriendsPresence(userId: string): void {
    const pres = this.getUserPresence(userId);
    const friendIds = this.social.getAcceptedFriendIds(userId);
    for (const fid of friendIds) {
      this.sendToUser(fid, {
        type: 'friend_presence',
        userId,
        presence: pres.status,
        activeMatchId: pres.activeMatchId ?? null,
        activeMatchSummary: pres.activeMatchSummary ?? null,
      });
    }
  }

  sendToSocket(socketId: string, msg: ServerWsMessage): boolean {
    const st = this.socketsById.get(socketId);
    if (!st) return false;
    try {
      st.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  sendToUser(userId: string, msg: ServerWsMessage): void {
    const sockets = this.userToSockets.get(userId);
    if (!sockets || sockets.size === 0) return;
    const serialized = JSON.stringify(msg);
    for (const ws of sockets) {
      ws.send(serialized);
    }
  }

  /**
   * Enforce strict single-session policy: kick all existing live WebSocket connections
   * for `userId` (optionally excluding the newly authenticated socket) so older tabs/devices
   * are immediately notified and exited from Online Lobby / Online Match cleanly.
   */
  private kickUserSockets(
    userId: string,
    reason: string,
    opts?: { excludeSocketId?: string; revokeLocalToken?: boolean },
  ): void {
    const sockSet = this.userToSockets.get(userId);
    if (!sockSet || sockSet.size === 0) return;
    const toKick: ManagedWsSocket[] = [];
    for (const s of sockSet) {
      if (opts?.excludeSocketId && s.id === opts.excludeSocketId) continue;
      toKick.push(s);
    }
    if (toKick.length === 0) return;

    const payload = JSON.stringify({
      type: 'session_kicked',
      reason,
      revokeLocalToken: opts?.revokeLocalToken,
    } satisfies ServerWsMessage);

    for (const oldWs of toKick) {
      const oldSt = this.socketsById.get(oldWs.id);
      if (oldSt) oldSt.kicked = true;
      sockSet.delete(oldWs);
      this.aiRouter.unregisterSocket(oldWs.id);
      try {
        oldWs.send(payload);
      } catch {
        // ignore
      }
      try {
        oldWs.close(4009, 'SESSION_REPLACED');
      } catch {
        // ignore
      }
    }

    if (sockSet.size === 0) {
      this.userToSockets.delete(userId);
      this.matchmaker.dequeue(userId);
      this.spectators.unsubscribe(userId);
      this.notifyFriendsPresence(userId);
      this.broadcastLobbyStats();
    }
  }

  private broadcastLobbyStats(): void {
    const payload: ServerWsMessage = {
      type: 'lobby_stats',
      onlineCount: this.userToSockets.size,
      playingCount: this.userToActiveMatch.size,
      queueCounts: this.matchmaker.getQueueCounts(),
    };
    const serialized = JSON.stringify(payload);
    for (const [uid, sockets] of this.userToSockets.entries()) {
      if (!this.userToActiveMatch.has(uid)) {
        for (const ws of sockets) ws.send(serialized);
      }
    }
  }

  private generateMatchId(mode: OnlineMatchMode): string {
    const prefix = mode === 'ranked' ? 'R' : mode === 'tournament' ? 'T' : 'F';
    const d = new Date();
    const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    const rand = randomInt(100000, 999999);
    return `${prefix}${ymd}-${rand}`;
  }

  private launchMatchedGame(params: {
    mode: OnlineMatchMode;
    tournamentId: string | null;
    matchLength: MatchLength;
    humans: OnlineUserProfile[];
    aiCount: number;
    timeBaseSec: number;
    timeBankSec: number;
    spectateDelaySec: number;
    allowAiAssist?: boolean;
  }): string {
    // Shuffle 4 seats so initial East wind is completely fair
    const avgRating =
      params.humans.length > 0
        ? Math.round(params.humans.reduce((s, h) => s + h.rating, 0) / params.humans.length)
        : INITIAL_RATING;

    const rawSlots: Array<{ isHuman: boolean; user?: OnlineUserProfile; aiIdx?: number }> = [
      ...params.humans.map((u) => ({ isHuman: true, user: u })),
      ...Array.from({ length: params.aiCount }, (_, idx) => ({ isHuman: false, aiIdx: idx })),
    ];
    for (let i = rawSlots.length - 1; i > 0; i--) {
      const j = randomInt(0, i + 1);
      [rawSlots[i], rawSlots[j]] = [rawSlots[j], rawSlots[i]];
    }

    // Ranked AI fill STRICTLY uses tier-matched 고급/최상급 deep-learning neural models (NEVER heuristic bots!)
    const chosenRankedAis = pickRankedAiModelsForRating(avgRating, params.aiCount);

    const players = rawSlots.map((slot, playerIdx): OnlineRoomPlayerMeta => {
      if (slot.isHuman && slot.user) {
        return {
          playerIdx,
          userId: slot.user.id,
          friendCode: slot.user.friendCode,
          name: slot.user.nickname,
          voiceId: slot.user.avatarVoiceId,
          avatarIconId: slot.user.avatarIconId || '',
          isHuman: true,
          rating: slot.user.rating,
          tierCode: slot.user.tierCode,
          rankedGames: slot.user.rankedGames,
        };
      }
      const aiIdx = slot.aiIdx ?? 0;
      const chosenNeural = chosenRankedAis[aiIdx % chosenRankedAis.length];
      return {
        playerIdx,
        name: chosenNeural.roomLabel,
        voiceId: AI_VOICES[(playerIdx + 1) % 4],
        isHuman: false,
        aiModelId: chosenNeural.modelId,
        rating: chosenNeural.calibratedRating,
        tierCode: tierForRatingRaw(chosenNeural.calibratedRating).code,
        rankedGames: 0,
      };
    }) as [OnlineRoomPlayerMeta, OnlineRoomPlayerMeta, OnlineRoomPlayerMeta, OnlineRoomPlayerMeta];

    return this.launchCustomRoom({
      mode: params.mode,
      tournamentId: params.tournamentId,
      matchLength: params.matchLength,
      players,
      timeBaseSec: params.timeBaseSec,
      timeBankSec: params.timeBankSec,
      spectateDelaySec: params.spectateDelaySec,
    });
  }

  private launchCustomRoom(params: {
    mode: OnlineMatchMode;
    tournamentId: string | null;
    matchLength: MatchLength;
    players: [
      OnlineRoomPlayerMeta,
      OnlineRoomPlayerMeta,
      OnlineRoomPlayerMeta,
      OnlineRoomPlayerMeta,
    ];
    timeBaseSec: number;
    timeBankSec: number;
    spectateDelaySec: number;
    allowAiAssist?: boolean;
  }): string {
    const matchId = this.generateMatchId(params.mode);
    const humanCount = params.players.filter((p) => p.isHuman).length;
    const allowSpectate = params.spectateDelaySec >= 0;
    const spectateDelaySec = allowSpectate ? params.spectateDelaySec : 420;

    this.db.createMatchRecord({
      matchId,
      mode: params.mode,
      tournamentId: params.tournamentId,
      matchLength: params.matchLength,
      timeBaseSec: params.timeBaseSec,
      timeBankSec: params.timeBankSec,
      humanCount,
      spectateDelaySec,
      startedAt: Date.now(),
      players: params.players.map((p) => ({
        playerIdx: p.playerIdx,
        userId: p.userId ?? null,
        displayName: p.name,
        voiceId: p.voiceId,
        isAi: !p.isHuman,
        aiModelId: p.aiModelId ?? null,
        ratingBefore: p.rating,
      })),
    });

    const room = new OnlineMatchRoom({
      matchId,
      mode: params.mode,
      tournamentId: params.tournamentId,
      matchLength: params.matchLength,
      spectateDelaySec,
      allowAiAssist: params.mode === 'friend' && Boolean(params.allowAiAssist),
      players: params.players,
      timing: {
        timeBaseSec: params.timeBaseSec,
        timeBankSec: params.timeBankSec,
        ...this.roomTimingOverride,
      },
      callbacks: {
        sendToUser: (uid, msg) => this.sendToUser(uid, msg),
        onCheckpoint: (mid, stateJson) => this.db.saveActiveCheckpoint(mid, stateJson),
        getSpectatorCount: (mid) => this.spectators.getSpectatorCount(mid),
        onMatchFinished: (payload) => this.handleMatchFinalized(payload),
        onMatchAborted: (mid) => this.handleMatchAborted(mid),
        requestDelegatedNeuralMove: (req) => this.delegateNeuralAiCompute(req),
      },
    });

    this.activeMatches.set(matchId, room);
    if (allowSpectate) {
      this.spectators.registerMatch(room);
    }

    for (const p of params.players) {
      if (p.isHuman && p.userId) {
        this.userToActiveMatch.set(p.userId, matchId);
        this.sendToUser(p.userId, {
          type: 'match_found',
          matchId,
          mode: params.mode,
          matchLength: params.matchLength,
        });
        // If user happens to be disconnected right at launch, immediately mark disconnected
        if (!this.userToSockets.has(p.userId)) {
          void room.handlePlayerConnectionChange(p.userId, false);
        }
        this.notifyFriendsPresence(p.userId);
      }
    }

    room.start();
    return matchId;
  }

  /**
   * Distribute a high-tier neural AI inference job via `AiComputeRouter`:
   * per-socket RSA-OAEP-256 + AES-256-GCM encryption, health/EMA latency ranking,
   * instant disconnect/error failover, 1.1s hedged parallel backup, and Tier-2 idle pool backup.
   */
  private delegateNeuralAiCompute(params: {
    matchId: string;
    aiSeat: number;
    preferredModelId: string;
    ctx: AiDecisionContext;
    candidateUserIds: string[];
  }): Promise<McrLegalAction | null> {
    return this.aiRouter.delegateCompute(params);
  }

  private handleMatchAborted(matchId: string): void {
    const room = this.activeMatches.get(matchId);
    if (!room) return;
    this.activeMatches.delete(matchId);
    this.spectators.unregisterMatch(matchId);
    this.db.deleteActiveCheckpoint(matchId);
    this.db.db
      .prepare('UPDATE matches SET status = ?, finished_at = ? WHERE id = ?')
      .run('aborted', Date.now(), matchId);
    for (const p of room.players) {
      if (p.isHuman && p.userId) {
        if (this.userToActiveMatch.get(p.userId) === matchId) {
          this.userToActiveMatch.delete(p.userId);
        }
        this.notifyFriendsPresence(p.userId);
      }
    }
    room.dispose();
  }

  private handleMatchFinalized(payload: OnlineMatchFinalizedPayload): void {
    const now = Date.now();
    this.db.transaction(() => {
      // Update user ratings, tiers, placements & abandonment cooldowns
      for (const rc of payload.ratingChanges) {
        if (rc.isAi || !rc.userId) continue;
        const placement = payload.placements[rc.playerIdx] ?? 4;
        const rankCol =
          placement === 1
            ? 'rank1_count'
            : placement === 2
              ? 'rank2_count'
              : placement === 3
                ? 'rank3_count'
                : 'rank4_count';

        if (payload.mode === 'ranked') {
          const cur = this.db.db
            .prepare('SELECT peak_rating, abandon_count FROM users WHERE id = ?')
            .get(rc.userId) as { peak_rating: number; abandon_count: number } | undefined;
          const nextPeak = Math.max(cur?.peak_rating ?? rc.after, rc.after);
          const nextAbandon = (cur?.abandon_count ?? 0) + (rc.abandoned ? 1 : 0);
          const banDelta = rc.abandoned ? computeAbandonCooldownMs(nextAbandon) : 0;
          const nextBanUntil = banDelta > 0 ? now + banDelta : 0;

          this.db.db
            .prepare(`
              UPDATE users
              SET rating = ?, peak_rating = ?, tier_code = ?,
                  ranked_games = ranked_games + 1,
                  full_games = full_games + ?,
                  ${rankCol} = ${rankCol} + 1,
                  total_table_points = total_table_points + ?,
                  abandon_count = ?,
                  match_ban_until = MAX(match_ban_until, ?)
              WHERE id = ?
            `)
            .run(
              rc.after,
              nextPeak,
              rc.tierAfter,
              payload.matchLength === 'full' ? 1 : 0,
              rc.tablePoints ?? 0,
              nextAbandon,
              nextBanUntil,
              rc.userId,
            );
        } else if (rc.abandoned) {
          this.db.db
            .prepare('UPDATE users SET abandon_count = abandon_count + 1 WHERE id = ?')
            .run(rc.userId);
        }
      }
    });

    this.db.finalizeMatchRecord({
      matchId: payload.matchId,
      status: 'finished',
      finishedAt: payload.finishedAt,
      rounds: payload.rounds,
      botzoneJsonl: payload.botzoneJsonl,
      finalScores: payload.finalScores,
      placements: payload.placements,
      ratingChanges: payload.ratingChanges,
      telemetryByPlayerIdx: payload.telemetryByPlayerIdx,
    });

    // Aggregate per-mode (단위전/우인전/대회전) & per-length (동풍/반장/일장) MCR statistics + 81-yaku counts
    this.db.recordMatchPlayerStats({
      mode: payload.mode,
      matchLength: payload.matchLength,
      rounds: payload.rounds,
      players: payload.players.map((p) => {
        const rc = payload.ratingChanges.find((r) => r.playerIdx === p.playerIdx);
        return {
          playerIdx: p.playerIdx,
          userId: p.userId,
          isAi: !p.isHuman,
          finalScore: payload.finalScores[p.playerIdx] ?? 0,
          placement: payload.placements[p.playerIdx] ?? p.playerIdx + 1,
          tablePoints: rc?.tablePoints ?? 0,
        };
      }),
      updatedAt: payload.finishedAt,
    });

    if (payload.mode === 'tournament' && payload.tournamentId) {
      const results = payload.players
        .filter((p) => p.isHuman && p.userId)
        .map((p) => {
          const rc = payload.ratingChanges.find((r) => r.playerIdx === p.playerIdx);
          return {
            userId: p.userId!,
            score: payload.finalScores[p.playerIdx],
            tablePoints: rc?.tablePoints ?? 0,
          };
        });
      this.tournaments.recordTournamentMatchScores(payload.tournamentId, results);
    }

    this.spectators.markMatchFinished(payload.matchId);
    for (const p of payload.players) {
      if (p.isHuman && p.userId) {
        if (this.userToActiveMatch.get(p.userId) === payload.matchId) {
          this.userToActiveMatch.delete(p.userId);
        }
        this.notifyFriendsPresence(p.userId);
      }
    }
    // Keep finished room in activeMatches briefly for late-reconnecting result reads, then clean up
    setTimeout(() => {
      const r = this.activeMatches.get(payload.matchId);
      if (r && r.isFinished()) {
        r.dispose();
        this.activeMatches.delete(payload.matchId);
      }
    }, 60_000);
  }

  private handleWsConnection(ws: ManagedWsSocket): void {
    const state: AuthedSocketState = {
      ws,
      userId: null,
      authTimer: setTimeout(() => {
        if (!state.userId) {
          ws.send(JSON.stringify({ type: 'auth_error', error: '인증 시간 초과' } satisfies ServerWsMessage));
          ws.close(4001, 'Auth timeout');
        }
      }, 5_000),
    };
    this.socketsById.set(ws.id, state);

    ws.onMessage((text) => {
      if (!this.wsMsgLimiter.consume(state.userId ?? ws.remoteIp, 1)) {
        ws.send(JSON.stringify({ type: 'error', code: 'RATE_LIMIT', message: '요청이 너무 빨라요.' } satisfies ServerWsMessage));
        return;
      }
      let msg: ClientWsMessage;
      try {
        msg = JSON.parse(text) as ClientWsMessage;
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      if (msg.type === 'ping') {
        ws.isAlive = true;
        ws.send(JSON.stringify({ type: 'pong', clientTs: msg.clientTs, serverNow: Date.now() } satisfies ServerWsMessage));
        return;
      }

      if (msg.type === 'auth') {
        const res = this.auth.authenticateToken(msg.token);
        if (!res.ok) {
          ws.send(JSON.stringify({ type: 'auth_error', error: res.error } satisfies ServerWsMessage));
          ws.close(4003, 'Unauthorized');
          return;
        }
        if (state.authTimer) {
          clearTimeout(state.authTimer);
          state.authTimer = null;
        }
        state.userId = res.user.id;
        let sockSet = this.userToSockets.get(res.user.id);
        if (!sockSet) {
          sockSet = new Set();
          this.userToSockets.set(res.user.id, sockSet);
        }
        // Add new socket FIRST, then kick any older duplicate socket(s) of the same account
        // so active online matches seamlessly hand over control without triggering a false disconnect.
        sockSet.add(ws);
        this.kickUserSockets(
          res.user.id,
          '다른 기기 또는 새 창에서 접속하여 기존 온라인 접속이 종료되었습니다.',
          { excludeSocketId: ws.id, revokeLocalToken: false },
        );
        ws.send(
          JSON.stringify({
            type: 'auth_ok',
            user: res.user,
            serverNow: Date.now(),
            onlineCount: this.userToSockets.size,
            playingCount: this.userToActiveMatch.size,
            serverPublicKeySpki: this.aiCrypto.publicKeySpkiBase64,
          } satisfies ServerWsMessage),
        );

        // If user has an active match, immediately resume connection & send reload_data!
        const activeMid = this.userToActiveMatch.get(res.user.id);
        if (activeMid) {
          const room = this.activeMatches.get(activeMid);
          if (room) void room.handlePlayerConnectionChange(res.user.id, true);
        } else {
          // If user is seated in a waiting Friend Room, cancel disconnect grace & push fresh room state
          this.friendRooms.syncUserRoom(res.user.id);
        }
        this.notifyFriendsPresence(res.user.id);
        this.broadcastLobbyStats();
        return;
      }

      if (!state.userId) {
        ws.send(JSON.stringify({ type: 'auth_error', error: '먼저 인증이 필요해요.' } satisfies ServerWsMessage));
        return;
      }

      this.handleAuthedWsMessage(state.userId, ws.id, msg);
    });

    ws.onClose(() => {
      if (state.authTimer) clearTimeout(state.authTimer);
      this.socketsById.delete(ws.id);
      // Always unregister THIS specific socket's AI worker & immediately fail over its in-flight jobs
      this.aiRouter.unregisterSocket(ws.id);
      if (!state.userId) return;
      if (state.kicked) {
        // Socket was already cleanly detached by `kickUserSockets` (replaced by another tab/login)
        return;
      }
      const sockSet = this.userToSockets.get(state.userId);
      if (sockSet) {
        sockSet.delete(ws);
        if (sockSet.size > 0) {
          // User still has another live session open — do NOT trigger disconnect!
          return;
        }
        this.userToSockets.delete(state.userId);
      }
      this.matchmaker.dequeue(state.userId);
      this.spectators.unsubscribe(state.userId);
      this.friendRooms.scheduleDisconnectLeave(state.userId, 15_000);

      // Trigger ⚡ 번개맨 grace -> disconnect transition if in active match!
      const activeMid = this.userToActiveMatch.get(state.userId);
      if (activeMid) {
        const room = this.activeMatches.get(activeMid);
        if (room) void room.handlePlayerConnectionChange(state.userId, false);
      }
      this.notifyFriendsPresence(state.userId);
      this.broadcastLobbyStats();
    });
  }

  private handleAuthedWsMessage(userId: string, socketId: string, msg: ClientWsMessage): void {
    switch (msg.type) {
      case 'ai_worker_register': {
        this.aiRouter.registerWorker({
          socketId,
          userId,
          publicKeySpki: msg.publicKeySpki,
          installedNeuralModels: msg.installedNeuralModels,
          paused: msg.paused,
        });
        return;
      }
      case 'ai_compute_res': {
        this.aiRouter.handleWorkerResponse({
          socketId,
          userId,
          matchId: msg.matchId,
          jobId: msg.jobId,
          envelope: msg.envelope,
        });
        return;
      }
      case 'ai_compute_err': {
        this.aiRouter.handleWorkerError({
          socketId,
          userId,
          matchId: msg.matchId,
          jobId: msg.jobId,
          reason: msg.reason,
        });
        return;
      }
      case 'queue_join': {
        const user = this.auth.getProfileById(userId);
        if (!user) return;
        let lengths = msg.lengths;
        if (msg.tournamentId) {
          const check = this.tournaments.canUserQueue(msg.tournamentId, userId, user.tierCode);
          if (!check.ok) {
            this.sendToUser(userId, { type: 'error', code: 'TOURNAMENT_INVALID', message: check.error });
            return;
          }
          lengths = [check.tournament.matchLength];
        }
        const res = this.matchmaker.enqueue(user, lengths, msg.tournamentId ?? null);
        if (!res.ok) {
          this.sendToUser(userId, { type: 'error', code: 'QUEUE_ERROR', message: res.error });
        } else {
          this.notifyFriendsPresence(userId);
        }
        return;
      }
      case 'queue_leave': {
        this.matchmaker.dequeue(userId);
        this.notifyFriendsPresence(userId);
        return;
      }
      case 'ready_check_reply':
      case 'ai_fill_reply': {
        this.matchmaker.handleProposalReply(userId, msg.proposalId, Boolean(msg.accept));
        return;
      }
      case 'match_resume': {
        const room = this.activeMatches.get(msg.matchId);
        if (!room) {
          this.sendToUser(userId, { type: 'error', code: 'MATCH_NOT_FOUND', message: '해당 대국이 이미 종료되었어요.' });
          return;
        }
        void room.handlePlayerConnectionChange(userId, true);
        return;
      }
      case 'match_action': {
        const room = this.activeMatches.get(msg.matchId);
        if (!room) return;
        void room.handlePlayerAction(userId, msg.roundIndex, msg.actionSeq, msg.action);
        return;
      }
      case 'match_next_round': {
        const room = this.activeMatches.get(msg.matchId);
        if (!room) return;
        void room.handlePlayerNextRound(userId, msg.roundIndex);
        return;
      }
      case 'match_stamp': {
        const room = this.activeMatches.get(msg.matchId);
        if (!room) return;
        void room.handleSendStamp(userId, msg.stampId);
        return;
      }
      case 'match_end_vote': {
        const room = this.activeMatches.get(msg.matchId);
        if (!room) return;
        void room.handleEndVote(userId, msg.vote);
        return;
      }
      case 'match_cancel_afk': {
        const room = this.activeMatches.get(msg.matchId);
        if (!room) return;
        void room.handleCancelAfk(userId);
        return;
      }
      case 'friend_room_subscribe': {
        this.friendRooms.subscribe(userId, msg.roomCode);
        return;
      }
      case 'friend_room_unsubscribe': {
        this.friendRooms.unsubscribe(userId, msg.roomCode);
        return;
      }
      case 'spectate_subscribe': {
        const res = this.spectators.subscribe(userId, msg.matchId);
        if (!res.ok) {
          this.sendToUser(userId, { type: 'error', code: 'SPECTATE_ERROR', message: res.error });
        }
        return;
      }
      case 'spectate_unsubscribe': {
        this.spectators.unsubscribe(userId);
        return;
      }
    }
  }

  private async readRawBody(req: IncomingMessage, maxBytes = 2 * 1024 * 1024): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const ch of req) {
      const buf = Buffer.isBuffer(ch) ? ch : Buffer.from(ch);
      total += buf.length;
      if (total > maxBytes) throw new Error('Payload too large');
      chunks.push(buf);
    }
    const raw = Buffer.concat(chunks);
    const enc = String(req.headers['content-encoding'] || '').toLowerCase().trim();
    if (enc === 'gzip' && raw.length > 0) {
      return gunzipSync(raw, { maxOutputLength: 4 * 1024 * 1024 });
    }
    return raw;
  }

  private async readJsonBody(req: IncomingMessage, maxBytes = 64 * 1024): Promise<any> {
    const raw = await this.readRawBody(req, maxBytes);
    if (raw.length === 0) return {};
    return JSON.parse(raw.toString('utf8'));
  }

  private corsHeaders(req: IncomingMessage): Record<string, string> {
    const origin = String(req.headers.origin || '');
    if (origin && this.isOriginAllowed(origin)) {
      return {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers':
          'Content-Type, Content-Encoding, Authorization, X-Admin-Key, X-Raw-Bytes, X-Match-Length, X-Saved-At, X-Review-Keys, X-Final-Scores',
        'Access-Control-Expose-Headers': 'X-Raw-Bytes, X-Compressed-Bytes, X-Updated-At',
        Vary: 'Origin',
      };
    }
    return {};
  }

  private sendJson(req: IncomingMessage, res: ServerResponse, status: number, body: unknown): void {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...this.corsHeaders(req),
    };
    res.writeHead(status, headers);
    res.end(JSON.stringify(body));
  }

  private sendBinary(
    req: IncomingMessage,
    res: ServerResponse,
    status: number,
    payload: Buffer,
    extraHeaders: Record<string, string> = {},
  ): void {
    const acceptEnc = String(req.headers['accept-encoding'] || '').toLowerCase();
    const useGzip = payload.length >= 256 && acceptEnc.includes('gzip');
    const body = useGzip ? gzipSync(payload) : payload;
    const headers: Record<string, string> = {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'no-store',
      ...(useGzip ? { 'Content-Encoding': 'gzip' } : {}),
      ...this.corsHeaders(req),
      ...extraHeaders,
    };
    res.writeHead(status, headers);
    res.end(body);
  }

  private requireAuth(req: IncomingMessage): OnlineUserProfile | null {
    const authHdr = String(req.headers.authorization || '');
    const token = authHdr.startsWith('Bearer ') ? authHdr.slice(7).trim() : '';
    const res = this.auth.authenticateToken(token);
    return res.ok ? res.user : null;
  }

  private async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url || '/', 'http://localhost');
    const method = (req.method || 'GET').toUpperCase();
    const ip = String(req.headers['x-real-ip'] || req.socket.remoteAddress || 'unknown');

    if (method === 'OPTIONS') {
      this.sendJson(req, res, 204, {});
      return;
    }

    if (!this.httpLimiter.consume(ip, 1)) {
      this.sendJson(req, res, 429, { ok: false, error: '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' });
      return;
    }

    try {
      // Health check
      if (method === 'GET' && url.pathname === '/api/health') {
        this.sendJson(req, res, 200, {
          ok: true,
          service: 'mahjong-party-online',
          season: CURRENT_SEASON,
          onlineCount: this.userToSockets.size,
          activeMatchCount: this.activeMatches.size,
          aiWorkerStats: this.aiRouter.getStats(),
          queueCounts: this.matchmaker.getQueueCounts(),
          uptimeSec: Math.floor((Date.now() - this.startedAt) / 1000),
        });
        return;
      }

      // Auth providers availability
      if (method === 'GET' && url.pathname === '/api/auth/providers') {
        this.sendJson(req, res, 200, {
          ok: true,
          discordEnabled: Boolean(this.discordClientId && this.discordClientSecret),
          googleEnabled: Boolean(this.googleClientId && this.googleClientSecret),
        });
        return;
      }

      // Auth routes (Guest instant start + Discord OAuth2 Login / Account Link)
      if (method === 'POST' && url.pathname === '/api/auth/guest') {
        const body = await this.readJsonBody(req);
        const r = this.auth.createGuestAccount({
          nickname: body.nickname,
          avatarVoiceId: body.avatarVoiceId,
          avatarIconId: body.avatarIconId,
          deviceLabel: body.deviceLabel,
        });
        this.sendJson(req, res, r.ok ? 200 : 400, r);
        return;
      }

      if (
        method === 'GET' &&
        (url.pathname === '/api/auth/discord/handoff' || url.pathname === '/api/auth/google/handoff')
      ) {
        const handoffId = (url.searchParams.get('id') || '').trim();
        if (!/^[A-Za-z0-9_-]{16,96}$/.test(handoffId)) {
          this.sendJson(req, res, 400, { ok: false, error: '유효하지 않은 인증 세션입니다.' });
          return;
        }
        const now = Date.now();
        for (const [k, v] of this.oauthHandoffs.entries()) {
          if (v.expiresAt < now) this.oauthHandoffs.delete(k);
        }
        const entry = this.oauthHandoffs.get(handoffId);
        if (!entry) {
          this.sendJson(req, res, 200, { ok: true, status: 'pending' });
          return;
        }
        this.oauthHandoffs.delete(handoffId);
        this.sendJson(req, res, 200, {
          ok: true,
          status: 'done',
          token: entry.token,
          linked: entry.linked,
          error: entry.error,
          returnPath: entry.returnPath,
        });
        return;
      }

      if (method === 'GET' && url.pathname === '/api/auth/discord/start') {
        const rawReturn = (url.searchParams.get('return_origin') || '').trim().replace(/\/+$/, '');
        const safeReturn =
          rawReturn && this.isOriginAllowed(rawReturn) ? rawReturn : this.frontendOrigin;
        const rawPath = (url.searchParams.get('return_path') || '/online').trim();
        const safePath = rawPath === '/settings' ? '/settings' : '/online';
        const rawClient = (url.searchParams.get('client') || '').trim().toLowerCase();
        const clientKind: 'web' | 'android' | 'desktop' =
          rawClient === 'android' || rawReturn === 'https://appassets.androidplatform.net'
            ? 'android'
            : rawClient === 'desktop' ||
                rawReturn.includes('tauri.localhost') ||
                rawReturn.startsWith('tauri://')
              ? 'desktop'
              : 'web';
        const rawHandoff = (url.searchParams.get('handoff_id') || '').trim();
        const handoffId = /^[A-Za-z0-9_-]{16,96}$/.test(rawHandoff) ? rawHandoff : undefined;

        if (!this.discordClientId || !this.discordClientSecret) {
          const errMsg = 'Discord 로그인이 아직 서버에 설정되지 않았어요. (DISCORD_CLIENT_ID 필요)';
          if (handoffId) {
            this.oauthHandoffs.set(handoffId, {
              error: errMsg,
              returnPath: safePath,
              expiresAt: Date.now() + 5 * 60_000,
            });
          }
          if (clientKind !== 'web') {
            this.sendOAuthBridgeHtml(res, {
              clientKind,
              returnPath: safePath,
              error: errMsg,
            });
          } else {
            res.writeHead(302, {
              Location: `${safeReturn}${safePath}#discord_error=${encodeURIComponent(errMsg)}`,
            });
            res.end();
          }
          return;
        }
        let linkUserId: string | undefined;
        const linkToken = url.searchParams.get('link_token') || '';
        if (linkToken) {
          const verified = this.auth.authenticateToken(linkToken);
          if (verified.ok) linkUserId = verified.user.id;
        }
        const state = randomBytes(20).toString('base64url');
        const now = Date.now();
        // Prune expired OAuth states
        for (const [k, v] of this.oauthStates.entries()) {
          if (v.expiresAt < now) this.oauthStates.delete(k);
        }
        this.oauthStates.set(state, {
          linkUserId,
          returnOrigin: safeReturn,
          returnPath: safePath,
          handoffId,
          clientKind,
          expiresAt: now + 10 * 60_000,
        });
        const authUrl = new URL('https://discord.com/api/oauth2/authorize');
        authUrl.searchParams.set('client_id', this.discordClientId);
        authUrl.searchParams.set('redirect_uri', this.discordRedirectUri);
        authUrl.searchParams.set('response_type', 'code');
        authUrl.searchParams.set('scope', 'identify');
        authUrl.searchParams.set('state', state);
        res.writeHead(302, { Location: authUrl.toString() });
        res.end();
        return;
      }

      if (method === 'GET' && url.pathname === '/api/auth/discord/callback') {
        const stateKey = url.searchParams.get('state') || '';
        const st = this.oauthStates.get(stateKey);
        this.oauthStates.delete(stateKey);
        const returnOrigin = st?.returnOrigin || this.frontendOrigin;
        const returnPath = st?.returnPath || '/online';
        const clientKind: 'web' | 'android' | 'desktop' =
          st?.clientKind ??
          (returnOrigin === 'https://appassets.androidplatform.net'
            ? 'android'
            : returnOrigin.includes('tauri.localhost') || returnOrigin.startsWith('tauri://')
              ? 'desktop'
              : 'web');

        const finishOAuth = (result: { token?: string; linked?: boolean; error?: string }) => {
          if (st?.handoffId) {
            this.oauthHandoffs.set(st.handoffId, {
              ...result,
              returnPath,
              expiresAt: Date.now() + 5 * 60_000,
            });
          }
          if (clientKind !== 'web') {
            this.sendOAuthBridgeHtml(res, {
              clientKind,
              returnPath,
              token: result.token,
              linked: result.linked,
              error: result.error,
            });
            return;
          }
          const hashParams = new URLSearchParams();
          if (result.token) hashParams.set('discord_token', result.token);
          if (result.linked) hashParams.set('discord_linked', '1');
          if (result.error) hashParams.set('discord_error', result.error);
          res.writeHead(302, {
            Location: `${returnOrigin}${returnPath}#${hashParams.toString()}`,
          });
          res.end();
        };

        const redirectErr = (message: string) => finishOAuth({ error: message });

        if (!st || st.expiresAt < Date.now()) {
          redirectErr('Discord 인증 세션이 만료되었어요. 다시 시도해 주세요.');
          return;
        }
        const code = url.searchParams.get('code') || '';
        if (!code) {
          redirectErr('Discord 로그인이 취소되었어요.');
          return;
        }
        try {
          const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
              client_id: this.discordClientId,
              client_secret: this.discordClientSecret,
              grant_type: 'authorization_code',
              code,
              redirect_uri: this.discordRedirectUri,
            }),
          });
          if (!tokenRes.ok) {
            redirectErr('Discord 토큰 교환에 실패했어요.');
            return;
          }
          const tokenJson = (await tokenRes.json()) as { access_token?: string };
          if (!tokenJson.access_token) {
            redirectErr('Discord 액세스 토큰을 받지 못했어요.');
            return;
          }
          const meRes = await fetch('https://discord.com/api/users/@me', {
            headers: { Authorization: `Bearer ${tokenJson.access_token}` },
          });
          if (!meRes.ok) {
            redirectErr('Discord 프로필 조회에 실패했어요.');
            return;
          }
          const meJson = (await meRes.json()) as {
            id?: string;
            global_name?: string;
            username?: string;
          };
          if (!meJson.id) {
            redirectErr('Discord 사용자 ID를 확인할 수 없어요.');
            return;
          }
          const upsert = this.auth.upsertOAuthIdentity({
            provider: 'discord',
            providerSubject: meJson.id,
            linkToUserId: st.linkUserId,
            fallbackNickname: meJson.global_name || meJson.username || '작연유저',
            deviceLabel: clientKind === 'android' ? 'android_discord' : clientKind === 'desktop' ? 'desktop_discord' : 'discord',
          });
          if (!upsert.ok) {
            redirectErr(upsert.error);
            return;
          }
          if (!st.linkUserId) {
            // New login on another device/session -> immediately kick any previously open online session!
            this.kickUserSockets(
              upsert.user.id,
              '다른 기기에서 로그인되어 기존 온라인 접속이 종료되었습니다.',
              { revokeLocalToken: true },
            );
          }
          finishOAuth({ token: upsert.token, linked: Boolean(st.linkUserId) });
        } catch {
          redirectErr('Discord 인증 처리 중 오류가 발생했어요.');
        }
        return;
      }

      if (method === 'GET' && url.pathname === '/api/auth/google/start') {
        const rawReturn = (url.searchParams.get('return_origin') || '').trim().replace(/\/+$/, '');
        const safeReturn =
          rawReturn && this.isOriginAllowed(rawReturn) ? rawReturn : this.frontendOrigin;
        const rawPath = (url.searchParams.get('return_path') || '/online').trim();
        const safePath = rawPath === '/settings' ? '/settings' : '/online';
        const rawClient = (url.searchParams.get('client') || '').trim().toLowerCase();
        const clientKind: 'web' | 'android' | 'desktop' =
          rawClient === 'android' || rawReturn === 'https://appassets.androidplatform.net'
            ? 'android'
            : rawClient === 'desktop' ||
                rawReturn.includes('tauri.localhost') ||
                rawReturn.startsWith('tauri://')
              ? 'desktop'
              : 'web';
        const rawHandoff = (url.searchParams.get('handoff_id') || '').trim();
        const handoffId = /^[A-Za-z0-9_-]{16,96}$/.test(rawHandoff) ? rawHandoff : undefined;

        if (!this.googleClientId || !this.googleClientSecret) {
          const errMsg = 'Google 로그인이 아직 서버에 설정되지 않았어요. (GOOGLE_CLIENT_ID 필요)';
          if (handoffId) {
            this.oauthHandoffs.set(handoffId, {
              error: errMsg,
              returnPath: safePath,
              expiresAt: Date.now() + 5 * 60_000,
            });
          }
          if (clientKind !== 'web') {
            this.sendOAuthBridgeHtml(res, {
              providerLabel: 'Google',
              clientKind,
              returnPath: safePath,
              error: errMsg,
            });
          } else {
            res.writeHead(302, {
              Location: `${safeReturn}${safePath}#google_error=${encodeURIComponent(errMsg)}`,
            });
            res.end();
          }
          return;
        }
        let linkUserId: string | undefined;
        const linkToken = url.searchParams.get('link_token') || '';
        if (linkToken) {
          const verified = this.auth.authenticateToken(linkToken);
          if (verified.ok) linkUserId = verified.user.id;
        }
        const state = randomBytes(20).toString('base64url');
        const now = Date.now();
        for (const [k, v] of this.oauthStates.entries()) {
          if (v.expiresAt < now) this.oauthStates.delete(k);
        }
        this.oauthStates.set(state, {
          linkUserId,
          returnOrigin: safeReturn,
          returnPath: safePath,
          handoffId,
          clientKind,
          expiresAt: now + 10 * 60_000,
        });
        const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
        authUrl.searchParams.set('client_id', this.googleClientId);
        authUrl.searchParams.set('redirect_uri', this.googleRedirectUri);
        authUrl.searchParams.set('response_type', 'code');
        authUrl.searchParams.set('scope', 'openid profile email');
        authUrl.searchParams.set('prompt', 'select_account');
        authUrl.searchParams.set('state', state);
        res.writeHead(302, { Location: authUrl.toString() });
        res.end();
        return;
      }

      if (method === 'GET' && url.pathname === '/api/auth/google/callback') {
        const stateKey = url.searchParams.get('state') || '';
        const st = this.oauthStates.get(stateKey);
        this.oauthStates.delete(stateKey);
        const returnOrigin = st?.returnOrigin || this.frontendOrigin;
        const returnPath = st?.returnPath || '/online';
        const clientKind: 'web' | 'android' | 'desktop' =
          st?.clientKind ??
          (returnOrigin === 'https://appassets.androidplatform.net'
            ? 'android'
            : returnOrigin.includes('tauri.localhost') || returnOrigin.startsWith('tauri://')
              ? 'desktop'
              : 'web');

        const finishOAuth = (result: { token?: string; linked?: boolean; error?: string }) => {
          if (st?.handoffId) {
            this.oauthHandoffs.set(st.handoffId, {
              ...result,
              returnPath,
              expiresAt: Date.now() + 5 * 60_000,
            });
          }
          if (clientKind !== 'web') {
            this.sendOAuthBridgeHtml(res, {
              providerLabel: 'Google',
              clientKind,
              returnPath,
              token: result.token,
              linked: result.linked,
              error: result.error,
            });
            return;
          }
          const hashParams = new URLSearchParams();
          if (result.token) hashParams.set('google_token', result.token);
          if (result.linked) hashParams.set('google_linked', '1');
          if (result.error) hashParams.set('google_error', result.error);
          res.writeHead(302, {
            Location: `${returnOrigin}${returnPath}#${hashParams.toString()}`,
          });
          res.end();
        };

        const redirectErr = (message: string) => finishOAuth({ error: message });

        if (!st || st.expiresAt < Date.now()) {
          redirectErr('Google 인증 세션이 만료되었어요. 다시 시도해 주세요.');
          return;
        }
        const code = url.searchParams.get('code') || '';
        if (!code) {
          redirectErr('Google 로그인이 취소되었어요.');
          return;
        }
        try {
          const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
              client_id: this.googleClientId,
              client_secret: this.googleClientSecret,
              grant_type: 'authorization_code',
              code,
              redirect_uri: this.googleRedirectUri,
            }),
          });
          if (!tokenRes.ok) {
            redirectErr('Google 토큰 교환에 실패했어요.');
            return;
          }
          const tokenJson = (await tokenRes.json()) as { access_token?: string };
          if (!tokenJson.access_token) {
            redirectErr('Google 액세스 토큰을 받지 못했어요.');
            return;
          }
          const meRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
            headers: { Authorization: `Bearer ${tokenJson.access_token}` },
          });
          if (!meRes.ok) {
            redirectErr('Google 프로필 조회에 실패했어요.');
            return;
          }
          const meJson = (await meRes.json()) as {
            sub?: string;
            name?: string;
            given_name?: string;
            email?: string;
          };
          if (!meJson.sub) {
            redirectErr('Google 사용자 ID를 확인할 수 없어요.');
            return;
          }
          const emailPrefix = meJson.email ? meJson.email.split('@')[0] : '';
          const upsert = this.auth.upsertOAuthIdentity({
            provider: 'google',
            providerSubject: meJson.sub,
            linkToUserId: st.linkUserId,
            fallbackNickname: meJson.name || meJson.given_name || emailPrefix || '작연유저',
            deviceLabel:
              clientKind === 'android'
                ? 'android_google'
                : clientKind === 'desktop'
                  ? 'desktop_google'
                  : 'google',
          });
          if (!upsert.ok) {
            redirectErr(upsert.error);
            return;
          }
          if (!st.linkUserId) {
            this.kickUserSockets(
              upsert.user.id,
              '다른 기기에서 로그인되어 기존 온라인 접속이 종료되었습니다.',
              { revokeLocalToken: true },
            );
          }
          finishOAuth({ token: upsert.token, linked: Boolean(st.linkUserId) });
        } catch {
          redirectErr('Google 인증 처리 중 오류가 발생했어요.');
        }
        return;
      }

      // Public leaderboard & spectate list & paipu share detail
      if (method === 'GET' && url.pathname === '/api/leaderboard') {
        const mode = url.searchParams.get('mode') === 'full_only' ? 'full_only' : 'overall';
        const limit = Number(url.searchParams.get('limit')) || 50;
        this.sendJson(req, res, 200, { ok: true, ...this.social.getLeaderboard({ mode, limit }) });
        return;
      }

      if (method === 'GET' && url.pathname === '/api/spectate') {
        this.sendJson(req, res, 200, { ok: true, matches: this.spectators.listSpectatableMatches() });
        return;
      }

      if (method === 'GET' && url.pathname.startsWith('/api/paipu/') && url.pathname.length > '/api/paipu/'.length) {
        const matchId = decodeURIComponent(url.pathname.slice('/api/paipu/'.length));
        const detail = this.db.getPaipuDetail(matchId);
        if (!detail) {
          this.sendJson(req, res, 404, { ok: false, error: '패보를 찾을 수 없어요.' });
          return;
        }
        this.sendJson(req, res, 200, { ok: true, paipu: detail });
        return;
      }

      // Public Extreme-Compressed Paipu + AI Review Sharing (`MCRZ1` + Brotli-11)
      if (method === 'POST' && url.pathname === '/api/shares') {
        const bin = await this.readRawBody(req, 2 * 1024 * 1024);
        if (
          bin.length < 6 ||
          bin[0] !== 0x4d ||
          bin[1] !== 0x43 ||
          bin[2] !== 0x52 ||
          bin[3] !== 0x5a ||
          bin[4] !== 0x01
        ) {
          this.sendJson(req, res, 400, { ok: false, error: '올바른 MCRZ1 압축 패보가 아니에요.' });
          return;
        }
        let createdByUserId: string | null = null;
        const authHdr = req.headers.authorization || '';
        const bearer = authHdr.startsWith('Bearer ') ? authHdr.slice(7).trim() : '';
        if (bearer) {
          const authRes = this.auth.authenticateToken(bearer);
          if (authRes.ok) createdByUserId = authRes.user.id;
        }
        const rawLenHdr = Number(req.headers['x-raw-bytes'] || 0) || bin.length;
        const mlHdr = String(req.headers['x-match-length'] || 'full');
        const matchLength: MatchLength =
          mlHdr === 'one_round' || mlHdr === 'east' || mlHdr === 'half' || mlHdr === 'full'
            ? mlHdr
            : 'full';
        const roundCount = Number(req.headers['x-round-count'] || 0) || 0;
        const reviewCount = Number(req.headers['x-review-count'] || 0) || 0;
        const saved = this.db.putSharedPaipu({
          createdByUserId,
          matchLength,
          roundCount,
          reviewCount,
          rawJsonBytes: rawLenHdr,
          mcrz1Bytes: bin,
        });
        this.sendJson(req, res, 200, { ok: true, ...saved });
        return;
      }

      if (method === 'GET' && url.pathname.startsWith('/api/shares/') && url.pathname.length > '/api/shares/'.length) {
        const shareId = decodeURIComponent(url.pathname.slice('/api/shares/'.length)).trim();
        if (!/^[A-Za-z0-9_-]{4,32}$/.test(shareId)) {
          this.sendJson(req, res, 400, { ok: false, error: '잘못된 공유 링크 ID입니다.' });
          return;
        }
        const item = this.db.getSharedPaipu(shareId);
        if (!item) {
          this.sendJson(req, res, 404, { ok: false, error: '공유된 패보를 찾을 수 없어요.' });
          return;
        }
        this.sendBinary(req, res, 200, item.mcrz1Bytes, {
          'X-Raw-Bytes': String(item.rawBytes),
          'X-Compressed-Bytes': String(item.compressedBytes),
          'X-Review-Count': String(item.reviewCount),
          'X-Round-Count': String(item.roundCount),
        });
        return;
      }

      if (
        method === 'GET' &&
        url.pathname.startsWith('/api/stats/') &&
        url.pathname.length > '/api/stats/'.length &&
        url.pathname !== '/api/stats/me'
      ) {
        const targetUid = decodeURIComponent(url.pathname.slice('/api/stats/'.length));
        const stats = this.db.getUserStatsResponse(targetUid);
        if (!stats) {
          this.sendJson(req, res, 404, { ok: false, error: '플레이어 스탯을 찾을 수 없어요.' });
          return;
        }
        this.sendJson(req, res, 200, { ok: true, stats });
        return;
      }

      // Admin moderation routes
      if (url.pathname.startsWith('/api/admin/')) {
        const key = String(req.headers['x-admin-key'] || '');
        if (!this.adminApiKey || key !== this.adminApiKey) {
          this.sendJson(req, res, 403, { ok: false, error: 'Admin key required' });
          return;
        }
        if (method === 'GET' && url.pathname === '/api/admin/reports') {
          this.sendJson(req, res, 200, { ok: true, reports: this.reports.listOpenReports() });
          return;
        }
        if (method === 'POST' && url.pathname === '/api/admin/sanctions') {
          const body = await this.readJsonBody(req);
          const r = this.reports.applyAdminSanction(body);
          this.sendJson(req, res, r.ok ? 200 : 400, r);
          return;
        }
      }

      // Authenticated routes below
      const user = this.requireAuth(req);
      if (!user) {
        this.sendJson(req, res, 401, { ok: false, error: '로그인이 필요해요.' });
        return;
      }

      if (method === 'GET' && url.pathname === '/api/auth/me') {
        this.sendJson(req, res, 200, { ok: true, user });
        return;
      }

      if (method === 'POST' && url.pathname === '/api/auth/logout') {
        const authHdr = String(req.headers.authorization || '');
        const rawTok = authHdr.startsWith('Bearer ') ? authHdr.slice(7).trim() : '';
        this.auth.logoutSession(rawTok);
        this.sendJson(req, res, 200, { ok: true });
        return;
      }

      if (method === 'POST' && url.pathname === '/api/auth/logout-all') {
        this.auth.logoutAllSessions(user.id);
        this.kickUserSockets(
          user.id,
          '모든 기기에서 로그아웃되어 온라인 접속이 종료되었습니다.',
          { revokeLocalToken: true },
        );
        this.sendJson(req, res, 200, { ok: true });
        return;
      }

      // ---------------------------------------------------------------------
      // Cross-Device Extreme-Compressed Cloud Sync (`/api/sync/*`)
      // ---------------------------------------------------------------------
      if (method === 'GET' && url.pathname === '/api/sync/manifest') {
        const stateInfo = this.db.getCloudState(user.id);
        const manifest = this.db.listCloudMatchManifest(user.id);
        this.sendJson(req, res, 200, {
          ok: true,
          state: stateInfo.state,
          stateUpdatedAt: stateInfo.updatedAt,
          matches: manifest.matches,
          stats: {
            ...manifest.stats,
            stateRawBytes: stateInfo.rawBytes,
            stateCompressedBytes: stateInfo.compressedBytes,
          },
        });
        return;
      }

      if (method === 'PUT' && url.pathname === '/api/sync/state') {
        const body = await this.readJsonBody(req, 512 * 1024);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          this.sendJson(req, res, 400, { ok: false, error: '잘못된 설정 동기화 형식이에요.' });
          return;
        }
        const saved = this.db.saveCloudState(user.id, body as Record<string, unknown>);
        this.sendJson(req, res, 200, { ok: true, ...saved });
        return;
      }

      if (url.pathname.startsWith('/api/sync/matches/') && url.pathname.length > '/api/sync/matches/'.length) {
        const matchId = decodeURIComponent(url.pathname.slice('/api/sync/matches/'.length)).trim();
        if (!matchId || matchId.length > 128) {
          this.sendJson(req, res, 400, { ok: false, error: '잘못된 대국 ID입니다.' });
          return;
        }

        if (method === 'PUT') {
          const bin = await this.readRawBody(req, 2 * 1024 * 1024);
          if (
            bin.length < 6 ||
            bin[0] !== 0x4d ||
            bin[1] !== 0x43 ||
            bin[2] !== 0x52 ||
            bin[3] !== 0x5a ||
            bin[4] !== 0x01
          ) {
            this.sendJson(req, res, 400, { ok: false, error: '올바른 MCRZ1 압축 패보가 아니에요.' });
            return;
          }
          const rawLenHdr = Number(req.headers['x-raw-bytes'] || 0) || bin.length;
          const mlHdr = String(req.headers['x-match-length'] || 'full');
          const matchLength: MatchLength =
            mlHdr === 'one_round' || mlHdr === 'east' || mlHdr === 'half' || mlHdr === 'full'
              ? mlHdr
              : 'full';
          const savedAt = Number(req.headers['x-saved-at'] || 0) || Date.now();
          let reviewKeys: string[] = [];
          try {
            const rkHdr = String(req.headers['x-review-keys'] || '[]');
            const parsed = JSON.parse(decodeURIComponent(rkHdr));
            if (Array.isArray(parsed)) reviewKeys = parsed.map(String).slice(0, 32);
          } catch {
            // ignore
          }
          let finalScores: [number, number, number, number] = [0, 0, 0, 0];
          try {
            const fsHdr = String(req.headers['x-final-scores'] || '[0,0,0,0]');
            const parsed = JSON.parse(fsHdr);
            if (Array.isArray(parsed) && parsed.length === 4) {
              finalScores = [
                Number(parsed[0]) || 0,
                Number(parsed[1]) || 0,
                Number(parsed[2]) || 0,
                Number(parsed[3]) || 0,
              ];
            }
          } catch {
            // ignore
          }
          const saved = this.db.putCloudMatch({
            userId: user.id,
            matchId,
            matchLength,
            savedAt,
            finalScores,
            reviewKeys,
            rawJsonBytes: rawLenHdr,
            mcrz1Bytes: bin,
          });
          this.sendJson(req, res, 200, { ok: true, matchId, ...saved });
          return;
        }

        if (method === 'GET') {
          const item = this.db.getCloudMatchBlob(user.id, matchId);
          if (!item) {
            this.sendJson(req, res, 404, { ok: false, error: '동기화된 패보를 찾을 수 없어요.' });
            return;
          }
          this.sendBinary(req, res, 200, item.mcrz1Bytes, {
            'X-Raw-Bytes': String(item.rawBytes),
            'X-Compressed-Bytes': String(item.compressedBytes),
            'X-Updated-At': String(item.updatedAt),
          });
          return;
        }

        if (method === 'DELETE') {
          this.db.deleteCloudMatch(user.id, matchId);
          this.sendJson(req, res, 200, { ok: true, matchId });
          return;
        }
      }

      if (method === 'GET' && url.pathname === '/api/stats/me') {
        const stats = this.db.getUserStatsResponse(user.id);
        this.sendJson(req, res, stats ? 200 : 404, stats ? { ok: true, stats } : { ok: false, error: '스탯을 불러올 수 없어요.' });
        return;
      }

      if (method === 'PATCH' && url.pathname === '/api/profile') {
        const body = await this.readJsonBody(req);
        const r = this.auth.updateProfile({
          userId: user.id,
          nickname: body.nickname,
          avatarVoiceId: body.avatarVoiceId,
          avatarIconId: body.avatarIconId,
          bio: body.bio,
          titleId: body.titleId,
        });
        this.sendJson(req, res, r.ok ? 200 : 400, r);
        return;
      }

      // My online paipu list
      if (method === 'GET' && url.pathname === '/api/paipu') {
        this.sendJson(req, res, 200, { ok: true, items: this.db.listPaipuForUser(user.id, 40) });
        return;
      }

      // Friends & User search
      if (method === 'GET' && url.pathname === '/api/users/search') {
        const q = url.searchParams.get('q') || '';
        this.sendJson(req, res, 200, { ok: true, users: this.social.searchUsers(q, user.id) });
        return;
      }
      if (method === 'GET' && url.pathname === '/api/friends') {
        this.sendJson(req, res, 200, { ok: true, friends: this.social.listFriends(user.id) });
        return;
      }
      if (method === 'POST' && url.pathname === '/api/friends/request') {
        const body = await this.readJsonBody(req);
        const r = this.social.sendFriendRequest(user.id, body.target);
        if (r.ok) {
          // Zero-load instant WS sync strictly to the 2 involved users!
          this.sendToUser(r.peerId, { type: 'friends_updated', reason: 'request', fromNickname: user.nickname });
          this.sendToUser(user.id, { type: 'friends_updated', reason: 'request' });
        }
        this.sendJson(req, res, r.ok ? 200 : 400, r);
        return;
      }
      if (method === 'POST' && url.pathname === '/api/friends/respond') {
        const body = await this.readJsonBody(req);
        const accept = Boolean(body.accept);
        const peerId = String(body.peerId || '');
        const r = this.social.respondFriendRequest(user.id, peerId, accept);
        if (r.ok) {
          const reason = accept ? 'accepted' : 'declined';
          this.sendToUser(peerId, { type: 'friends_updated', reason, fromNickname: user.nickname });
          this.sendToUser(user.id, { type: 'friends_updated', reason });
        }
        this.sendJson(req, res, r.ok ? 200 : 400, r);
        return;
      }
      if (method === 'DELETE' && url.pathname.startsWith('/api/friends/')) {
        const peerId = decodeURIComponent(url.pathname.slice('/api/friends/'.length));
        this.social.removeFriend(user.id, peerId);
        this.sendToUser(peerId, { type: 'friends_updated', reason: 'removed' });
        this.sendToUser(user.id, { type: 'friends_updated', reason: 'removed' });
        this.sendJson(req, res, 200, { ok: true });
        return;
      }
      if (method === 'GET' && url.pathname.startsWith('/api/users/') && url.pathname.endsWith('/profile')) {
        const targetId = decodeURIComponent(
          url.pathname.slice('/api/users/'.length, -'/profile'.length),
        );
        const profile = this.social.getFriendProfileDetail(user.id, targetId);
        this.sendJson(
          req,
          res,
          profile ? 200 : 404,
          profile ? { ok: true, profile } : { ok: false, error: '프로필을 찾을 수 없어요.' },
        );
        return;
      }
      if (method === 'POST' && url.pathname.startsWith('/api/users/') && url.pathname.endsWith('/guestbook')) {
        const ownerId = decodeURIComponent(
          url.pathname.slice('/api/users/'.length, -'/guestbook'.length),
        );
        const body = await this.readJsonBody(req);
        const r = this.social.postGuestbookMessage(ownerId, user.id, body.message, body.stampId);
        if (r.ok && ownerId !== user.id) {
          this.sendToUser(ownerId, {
            type: 'friends_updated',
            reason: 'guestbook',
            fromNickname: user.nickname,
            ownerUserId: ownerId,
          });
        }
        this.sendJson(req, res, r.ok ? 200 : 400, r);
        return;
      }
      if (method === 'DELETE' && url.pathname.startsWith('/api/guestbook/')) {
        const entryId = Number(url.pathname.slice('/api/guestbook/'.length));
        const r = this.social.deleteGuestbookMessage(user.id, entryId);
        this.sendJson(req, res, r.ok ? 200 : 400, r);
        return;
      }
      if (method === 'POST' && url.pathname === '/api/friends/block') {
        const body = await this.readJsonBody(req);
        this.social.blockUser(user.id, body.peerId);
        this.sendJson(req, res, 200, { ok: true });
        return;
      }
      if (method === 'POST' && url.pathname === '/api/friends/invite') {
        const body = await this.readJsonBody(req);
        const room = this.friendRooms.getRoom(body.roomCode);
        if (!room) {
          this.sendJson(req, res, 404, { ok: false, error: '우인전 방을 찾을 수 없어요.' });
          return;
        }
        this.sendToUser(String(body.peerId), {
          type: 'friend_invite',
          fromUser: { id: user.id, nickname: user.nickname, tierCode: user.tierCode },
          roomCode: room.roomCode,
          title: room.title,
        });
        this.sendJson(req, res, 200, { ok: true });
        return;
      }

      // Friend rooms (`우인전`)
      if (method === 'GET' && url.pathname === '/api/friend-rooms') {
        this.sendJson(req, res, 200, { ok: true, rooms: this.friendRooms.listPublicRooms() });
        return;
      }
      if (method === 'POST' && url.pathname === '/api/friend-rooms') {
        const body = await this.readJsonBody(req);
        const r = this.friendRooms.createRoom(user, body);
        if (r.ok) this.notifyFriendsPresence(user.id);
        this.sendJson(req, res, r.ok ? 200 : 400, r);
        return;
      }
      if (method === 'POST' && url.pathname === '/api/friend-rooms/leave') {
        this.friendRooms.leaveRoom(user.id);
        this.notifyFriendsPresence(user.id);
        this.sendJson(req, res, 200, { ok: true });
        return;
      }
      if (method === 'POST' && url.pathname === '/api/friend-rooms/ready') {
        const body = await this.readJsonBody(req);
        const r = this.friendRooms.toggleReady(user.id, body.ready);
        this.sendJson(req, res, r.ok ? 200 : 400, r);
        return;
      }
      if (method === 'POST' && url.pathname === '/api/friend-rooms/ai') {
        const body = await this.readJsonBody(req);
        const r = this.friendRooms.setSlotAi(user.id, Number(body.slot), body.aiModelId ?? null);
        this.sendJson(req, res, r.ok ? 200 : 400, r);
        return;
      }
      if (method === 'POST' && url.pathname === '/api/friend-rooms/kick') {
        const body = await this.readJsonBody(req);
        const r = this.friendRooms.kickSlot(user.id, Number(body.slot));
        this.sendJson(req, res, r.ok ? 200 : 400, r);
        return;
      }
      if (method === 'POST' && url.pathname === '/api/friend-rooms/start') {
        const r = this.friendRooms.startMatch(user.id);
        this.sendJson(req, res, r.ok ? 200 : 400, r);
        return;
      }
      if (method === 'POST' && url.pathname.startsWith('/api/friend-rooms/') && url.pathname.endsWith('/join')) {
        const code = url.pathname.slice('/api/friend-rooms/'.length, -'/join'.length);
        const r = this.friendRooms.joinRoom(user, code);
        if (r.ok) this.notifyFriendsPresence(user.id);
        this.sendJson(req, res, r.ok ? 200 : 400, r);
        return;
      }

      // Tournaments (`대회전`)
      if (method === 'GET' && url.pathname === '/api/tournaments') {
        this.sendJson(req, res, 200, { ok: true, tournaments: this.tournaments.listTournaments(user.id) });
        return;
      }
      if (method === 'POST' && url.pathname === '/api/tournaments') {
        const body = await this.readJsonBody(req);
        const r = this.tournaments.createTournament(user.id, body);
        this.sendJson(req, res, r.ok ? 200 : 400, r);
        return;
      }
      if (method === 'POST' && url.pathname === '/api/tournaments/join') {
        const body = await this.readJsonBody(req);
        const r = this.tournaments.joinByCode(user.id, body.joinCode);
        this.sendJson(req, res, r.ok ? 200 : 400, r);
        return;
      }
      if (method === 'GET' && url.pathname.startsWith('/api/tournaments/') && url.pathname.endsWith('/standings')) {
        const tid = url.pathname.slice('/api/tournaments/'.length, -'/standings'.length);
        this.sendJson(req, res, 200, { ok: true, standings: this.tournaments.getStandings(tid) });
        return;
      }

      // Reports (`신고`)
      if (method === 'POST' && url.pathname === '/api/reports') {
        const body = await this.readJsonBody(req);
        let liveTelemetry: Record<string, unknown> = {};
        if (body.matchId && this.activeMatches.has(body.matchId)) {
          const room = this.activeMatches.get(body.matchId)!;
          const pIdx = room.getPlayerIdxByUserId(String(body.targetUserId || ''));
          if (pIdx >= 0) {
            liveTelemetry = { liveMatchTelemetry: room.getTelemetry()[pIdx] };
          }
        }
        const r = await this.reports.submitReport({
          reporterId: user.id,
          targetUserId: String(body.targetUserId || ''),
          matchId: body.matchId ?? null,
          roundIndex: typeof body.roundIndex === 'number' ? body.roundIndex : null,
          category: String(body.category || 'other'),
          detail: String(body.detail || ''),
          telemetry: liveTelemetry,
        });
        this.sendJson(req, res, r.ok ? 200 : 400, r);
        return;
      }

      this.sendJson(req, res, 404, { ok: false, error: 'Not Found' });
    } catch (err) {
      this.sendJson(req, res, 500, {
        ok: false,
        error: err instanceof Error ? err.message : 'Internal server error',
      });
    }
  }

  private sendOAuthBridgeHtml(
    res: ServerResponse,
    opts: {
      providerLabel?: 'Discord' | 'Google';
      clientKind: 'android' | 'desktop';
      returnPath: string;
      token?: string;
      linked?: boolean;
      error?: string;
    },
  ): void {
    const provider = opts.providerLabel ?? 'Discord';
    const escHtml = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const isErr = Boolean(opts.error);
    const params = new URLSearchParams();
    params.set('provider', provider === 'Google' ? 'google' : 'discord');
    params.set('path', opts.returnPath === '/settings' ? '/settings' : '/online');
    if (opts.token) params.set('token', opts.token);
    if (opts.linked) params.set('linked', '1');
    if (opts.error) params.set('error', opts.error);
    const deepLink = `jakyeon://auth/callback?${params.toString()}`;
    const title = isErr
      ? `${provider} 로그인 오류`
      : opts.linked
        ? `${provider} 계정 연동 완료`
        : `${provider} 로그인 완료`;
    const desc = isErr
      ? escHtml(opts.error || '인증 처리 중 오류가 발생했어요.')
      : opts.clientKind === 'android'
        ? '아래 버튼을 누르거나 작연 앱으로 돌아가면 자동으로 로그인돼요.'
        : '이 브라우저 탭을 닫고 작연 PC 앱으로 돌아가면 자동으로 로그인돼요.';
    const autoScript =
      opts.clientKind === 'android'
        ? `<script>setTimeout(function(){try{window.location.href=${JSON.stringify(deepLink)};}catch(e){}},120);</script>`
        : `<script>setTimeout(function(){try{window.close();}catch(e){}},1400);</script>`;
    const actionHtml =
      opts.clientKind === 'android'
        ? `<a class="btn" href="${escHtml(deepLink)}">작연 앱으로 돌아가기</a>
           <p class="sub">앱이 자동으로 열리지 않으면 최근 앱 전환으로 작연 앱에 돌아와 주세요.</p>`
        : `<p class="sub">작연 PC 앱에 자동으로 로그인됩니다. 이 브라우저 탭은 닫으셔도 돼요.</p>`;

    const html = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${title} · 작연</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:24px;background:linear-gradient(155deg,#f5f9ff 0%,#eaf3fe 52%,#dcebfb 100%);color:#182742;font-family:'Noto Serif KR','Malgun Gothic',serif}
  .card{width:min(420px,100%);padding:28px 24px;border-radius:4px;background:#ffffff;border:2px solid #182742;border-left:7px solid ${isErr ? '#dc2626' : '#128afa'};box-shadow:0 6px 0 #c5d6ea,0 20px 50px rgba(24,39,66,.16);text-align:center}
  .badge{display:inline-flex;align-items:center;justify-content:center;width:54px;height:54px;border-radius:4px;transform:skewX(-10deg);font-size:26px;font-weight:900;margin-bottom:14px;background:${isErr ? '#fee2e2' : '#dcf8ef'};color:${isErr ? '#b91c1c' : '#065f46'};border:2px solid #182742}
  h1{margin:0 0 8px;font-size:20px;font-weight:900;color:#182742}
  p{margin:0 0 18px;font-size:14px;line-height:1.55;color:#364b68}
  .btn{display:inline-flex;align-items:center;justify-content:center;width:100%;padding:13px 18px;border-radius:3px;background:linear-gradient(180deg,#ffec68 0%,#ffe249 52%,#f2be1a 100%);color:#182742;border:2px solid #182742;font-size:15px;font-weight:900;text-decoration:none;box-shadow:0 4px 0 #b58506}
  .sub{margin:14px 0 0;font-size:12.5px;color:#526785;font-weight:600}
</style>
</head>
<body>
  <div class="card">
    <div class="badge">${isErr ? '!' : '✓'}</div>
    <h1>${title}</h1>
    <p>${desc}</p>
    ${actionHtml}
  </div>
  ${autoScript}
</body>
</html>`;
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(html);
  }

  listen(port = 8780, host = '0.0.0.0'): Promise<number> {
    return new Promise((resolve, reject) => {
      this.httpServer.once('error', reject);
      this.httpServer.listen(port, host, () => {
        const addr = this.httpServer.address();
        const actualPort = typeof addr === 'object' && addr ? addr.port : port;
        resolve(actualPort);
      });
    });
  }

  async close(): Promise<void> {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.statsTimer) clearInterval(this.statsTimer);
    this.matchmaker.dispose();
    this.friendRooms.dispose();
    this.spectators.dispose();
    this.aiRouter.dispose();
    for (const room of this.activeMatches.values()) {
      room.saveCheckpointNow();
      room.dispose();
    }
    this.activeMatches.clear();
    for (const st of this.socketsById.values()) {
      if (st.authTimer) clearTimeout(st.authTimer);
      st.ws.terminate();
    }
    this.socketsById.clear();
    this.userToSockets.clear();
    await new Promise<void>((resolve) => this.httpServer.close(() => resolve()));
    this.db.close();
  }
}
