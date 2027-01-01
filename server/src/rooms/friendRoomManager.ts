/**
 * Friend Room Manager (`우인전`).
 * Supports 6-character unambiguous room codes, custom match length & timer,
 * AI seat filling, seat swapping, public room listing, and friend invites.
 */

import { randomInt } from 'node:crypto';
import type { MatchLength } from '../../../src/mcr/mcrGame.ts';
import type {
  FriendRoomSeatView,
  FriendRoomView,
  OnlineUserProfile,
  ServerWsMessage,
} from '../../../src/online/protocol.ts';
import { getCalibratedAiMeta, tierForRatingRaw } from '../../../src/online/tierMeta.ts';

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // excludes 0/O/1/I/L
const AI_VOICES = ['zundamon', 'kasukabe_tsumugi', 'shikoku_metan', 'meimei_himari'];

export interface CreateFriendRoomInput {
  title?: string;
  isPublic?: boolean;
  matchLength?: MatchLength;
  timeBaseSec?: number;
  timeBankSec?: number;
  spectateDelaySec?: number;
  allowSpectators?: boolean;
  shuffleSeats?: boolean;
  allowAiAssist?: boolean;
}

export interface FriendRoomStartRequest {
  room: FriendRoomView;
  humanUsersBySlot: Map<number, OnlineUserProfile>;
}

interface InternalFriendRoom {
  view: FriendRoomView;
  usersBySlot: Map<number, OnlineUserProfile>;
  subscribers: Set<string>;
}

export class FriendRoomManager {
  private rooms = new Map<string, InternalFriendRoom>();
  private userToRoom = new Map<string, string>();
  private disconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly sendToUser: (userId: string, msg: ServerWsMessage) => void;
  private readonly onStartRoomMatch: (req: FriendRoomStartRequest) => string;

  constructor(opts: {
    sendToUser: (userId: string, msg: ServerWsMessage) => void;
    onStartRoomMatch: (req: FriendRoomStartRequest) => string;
  }) {
    this.sendToUser = opts.sendToUser;
    this.onStartRoomMatch = opts.onStartRoomMatch;
  }

  private generateRoomCode(): string {
    for (let attempt = 0; attempt < 30; attempt++) {
      let code = '';
      for (let i = 0; i < 6; i++) {
        code += ROOM_CODE_ALPHABET[randomInt(0, ROOM_CODE_ALPHABET.length)];
      }
      if (!this.rooms.has(code)) return code;
    }
    return `R${Date.now().toString(36).slice(-5).toUpperCase()}`;
  }

  getRoomCodeForUser(userId: string): string | null {
    return this.userToRoom.get(userId) ?? null;
  }

  getRoom(roomCode: string): FriendRoomView | null {
    const r = this.rooms.get(roomCode.toUpperCase());
    return r ? this.cloneView(r.view) : null;
  }

  listPublicRooms(): FriendRoomView[] {
    const out: FriendRoomView[] = [];
    for (const r of this.rooms.values()) {
      if (r.view.isPublic && r.view.status === 'waiting') {
        out.push(this.cloneView(r.view));
      }
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }

  createRoom(host: OnlineUserProfile, input: CreateFriendRoomInput): { ok: true; room: FriendRoomView } | { ok: false; error: string } {
    this.cancelDisconnectLeave(host.id);
    const existing = this.userToRoom.get(host.id);
    if (existing) this.leaveRoom(host.id);

    const code = this.generateRoomCode();
    const matchLength: MatchLength =
      input.matchLength === 'one_round' ||
      input.matchLength === 'east' ||
      input.matchLength === 'half' ||
      input.matchLength === 'full'
        ? input.matchLength
        : 'full';
    const timeBaseSec =
      typeof input.timeBaseSec === 'number' && input.timeBaseSec >= 0 && input.timeBaseSec <= 60
        ? Math.floor(input.timeBaseSec)
        : 5;
    const timeBankSec =
      typeof input.timeBankSec === 'number' && input.timeBankSec >= 0 && input.timeBankSec <= 120
        ? Math.floor(input.timeBankSec)
        : 20;
    const spectateDelaySec =
      input.spectateDelaySec === 0 ||
      input.spectateDelaySec === 180 ||
      input.spectateDelaySec === 300 ||
      input.spectateDelaySec === 420 ||
      input.spectateDelaySec === 600
        ? input.spectateDelaySec
        : 420;

    const emptySeat = (slot: number): FriendRoomSeatView => ({
      slot,
      kind: 'empty',
      voiceId: AI_VOICES[slot % 4],
      ready: false,
    });

    const seats: [FriendRoomSeatView, FriendRoomSeatView, FriendRoomSeatView, FriendRoomSeatView] = [
      {
        slot: 0,
        kind: 'human',
        userId: host.id,
        nickname: host.nickname,
        tierCode: host.tierCode,
        rating: host.rating,
        voiceId: host.avatarVoiceId,
        ready: true,
      },
      emptySeat(1),
      emptySeat(2),
      emptySeat(3),
    ];

    const view: FriendRoomView = {
      roomCode: code,
      hostUserId: host.id,
      title: String(input.title || `${host.nickname}의 우인전`).trim().slice(0, 28) || '우인전',
      isPublic: Boolean(input.isPublic),
      matchLength,
      timeBaseSec,
      timeBankSec,
      spectateDelaySec,
      allowSpectators: input.allowSpectators !== false,
      shuffleSeats: input.shuffleSeats !== false,
      allowAiAssist: Boolean(input.allowAiAssist),
      status: 'waiting',
      seats,
      createdAt: Date.now(),
    };

    const internal: InternalFriendRoom = {
      view,
      usersBySlot: new Map([[0, host]]),
      subscribers: new Set([host.id]),
    };
    this.rooms.set(code, internal);
    this.userToRoom.set(host.id, code);
    this.broadcastRoom(internal);
    return { ok: true, room: this.cloneView(view) };
  }

  joinRoom(user: OnlineUserProfile, rawCode: string): { ok: true; room: FriendRoomView } | { ok: false; error: string } {
    const code = String(rawCode || '').trim().toUpperCase();
    const internal = this.rooms.get(code);
    if (!internal || internal.view.status === 'closed') {
      return { ok: false, error: '존재하지 않거나 이미 닫힌 우인전 방이에요.' };
    }
    if (internal.view.status === 'playing') {
      return { ok: false, error: '이미 대국이 시작된 방이에요.' };
    }
    // Already in this room
    if (internal.view.seats.some((s) => s.kind === 'human' && s.userId === user.id)) {
      internal.subscribers.add(user.id);
      this.broadcastRoom(internal);
      return { ok: true, room: this.cloneView(internal.view) };
    }

    const emptyIdx = internal.view.seats.findIndex((s) => s.kind === 'empty');
    if (emptyIdx < 0) {
      return { ok: false, error: '방 자리가 모두 찼어요.' };
    }

    const prevCode = this.userToRoom.get(user.id);
    if (prevCode && prevCode !== code) this.leaveRoom(user.id);
    this.cancelDisconnectLeave(user.id);

    internal.view.seats[emptyIdx] = {
      slot: emptyIdx,
      kind: 'human',
      userId: user.id,
      nickname: user.nickname,
      tierCode: user.tierCode,
      rating: user.rating,
      voiceId: user.avatarVoiceId,
      ready: false,
    };
    internal.usersBySlot.set(emptyIdx, user);
    internal.subscribers.add(user.id);
    this.userToRoom.set(user.id, code);
    this.broadcastRoom(internal);
    return { ok: true, room: this.cloneView(internal.view) };
  }

  leaveRoom(userId: string): void {
    this.cancelDisconnectLeave(userId);
    const code = this.userToRoom.get(userId);
    if (!code) return;
    this.userToRoom.delete(userId);

    const internal = this.rooms.get(code);
    if (!internal) return;
    internal.subscribers.delete(userId);

    const slot = internal.view.seats.findIndex((s) => s.kind === 'human' && s.userId === userId);
    if (slot >= 0) {
      internal.view.seats[slot] = {
        slot,
        kind: 'empty',
        voiceId: AI_VOICES[slot % 4],
        ready: false,
      };
      internal.usersBySlot.delete(slot);
    }

    // Transfer host or close empty room
    const remainingHuman = internal.view.seats.find((s) => s.kind === 'human' && s.userId);
    if (!remainingHuman) {
      internal.view.status = 'closed';
      if (code) this.rooms.delete(code);
      return;
    }
    if (internal.view.hostUserId === userId) {
      internal.view.hostUserId = remainingHuman.userId!;
      remainingHuman.ready = true;
    }
    this.broadcastRoom(internal);
  }

  toggleReady(userId: string, ready?: boolean): { ok: true; room: FriendRoomView } | { ok: false; error: string } {
    const code = this.userToRoom.get(userId);
    const internal = code ? this.rooms.get(code) : undefined;
    if (!internal) return { ok: false, error: '우인전 방에 참여 중이 아니에요.' };
    const seat = internal.view.seats.find((s) => s.kind === 'human' && s.userId === userId);
    if (!seat) return { ok: false, error: '좌석 정보를 찾을 수 없어요.' };
    seat.ready = ready !== undefined ? ready : !seat.ready;
    this.broadcastRoom(internal);
    return { ok: true, room: this.cloneView(internal.view) };
  }

  setSlotAi(
    hostUserId: string,
    slot: number,
    aiModelId: string | null,
  ): { ok: true; room: FriendRoomView } | { ok: false; error: string } {
    const code = this.userToRoom.get(hostUserId);
    const internal = code ? this.rooms.get(code) : undefined;
    if (!internal) return { ok: false, error: '방 정보를 찾을 수 없어요.' };
    if (internal.view.hostUserId !== hostUserId) {
      return { ok: false, error: '방장만 빈자리에 AI를 배치할 수 있어요.' };
    }
    if (slot < 0 || slot > 3) return { ok: false, error: '잘못된 좌석 번호예요.' };
    const cur = internal.view.seats[slot];
    if (cur.kind === 'human') {
      return { ok: false, error: '이미 플레이어가 앉아 있는 자리예요.' };
    }

    if (aiModelId) {
      const meta = getCalibratedAiMeta(aiModelId) ?? getCalibratedAiMeta('aug-bc-s0')!;
      internal.view.seats[slot] = {
        slot,
        kind: 'ai',
        nickname: meta.roomLabel,
        aiModelId: meta.modelId,
        rating: meta.calibratedRating,
        tierCode: tierForRatingRaw(meta.calibratedRating).code,
        voiceId: AI_VOICES[slot % 4],
        ready: true,
      };
    } else {
      internal.view.seats[slot] = {
        slot,
        kind: 'empty',
        voiceId: AI_VOICES[slot % 4],
        ready: false,
      };
    }
    this.broadcastRoom(internal);
    return { ok: true, room: this.cloneView(internal.view) };
  }

  kickSlot(hostUserId: string, slot: number): { ok: true; room: FriendRoomView } | { ok: false; error: string } {
    const code = this.userToRoom.get(hostUserId);
    const internal = code ? this.rooms.get(code) : undefined;
    if (!internal || internal.view.hostUserId !== hostUserId) {
      return { ok: false, error: '방장 권한이 필요해요.' };
    }
    const target = internal.view.seats[slot];
    if (!target || target.kind !== 'human' || !target.userId || target.userId === hostUserId) {
      return { ok: false, error: '내보낼 수 없는 자리예요.' };
    }
    const kickedUid = target.userId;
    this.leaveRoom(kickedUid);
    // Explicitly notify the kicked client so their UI leaves the waiting room instead of freezing
    this.sendToUser(kickedUid, {
      type: 'friend_room_update',
      room: { ...this.cloneView(internal.view), status: 'closed' },
    });
    return { ok: true, room: this.cloneView(internal.view) };
  }

  startMatch(hostUserId: string): { ok: true; matchId: string } | { ok: false; error: string } {
    const code = this.userToRoom.get(hostUserId);
    const internal = code ? this.rooms.get(code) : undefined;
    if (!internal) return { ok: false, error: '방 정보를 찾을 수 없어요.' };
    if (internal.view.hostUserId !== hostUserId) {
      return { ok: false, error: '방장만 대국을 시작할 수 있어요.' };
    }
    if (internal.view.status !== 'waiting') {
      return { ok: false, error: '이미 대국이 시작되었어요.' };
    }
    if (internal.view.seats.some((s) => s.kind === 'empty')) {
      return { ok: false, error: '4자리가 모두 채워져야 시작할 수 있어요. 빈자리는 AI로 채울 수 있어요.' };
    }
    const unready = internal.view.seats.find(
      (s) => s.kind === 'human' && s.userId !== hostUserId && !s.ready,
    );
    if (unready) {
      return { ok: false, error: `${unready.nickname} 님이 아직 준비 완료 전이에요.` };
    }

    internal.view.status = 'playing';
    const matchId = this.onStartRoomMatch({
      room: this.cloneView(internal.view),
      humanUsersBySlot: new Map(internal.usersBySlot),
    });
    internal.view.matchId = matchId;
    this.broadcastRoom(internal);

    // Clear user-to-room mapping once match is live (players are now tracked by activeMatch)
    for (const u of internal.usersBySlot.values()) {
      this.cancelDisconnectLeave(u.id);
      this.userToRoom.delete(u.id);
    }
    if (code) this.rooms.delete(code);
    return { ok: true, matchId };
  }

  /** Schedule automatic leave if a waiting-room user disconnects and does not reconnect within `graceMs` */
  scheduleDisconnectLeave(userId: string, graceMs = 15_000): void {
    if (!this.userToRoom.has(userId)) return;
    this.cancelDisconnectLeave(userId);
    const t = setTimeout(() => {
      this.disconnectTimers.delete(userId);
      this.leaveRoom(userId);
    }, graceMs);
    this.disconnectTimers.set(userId, t);
  }

  cancelDisconnectLeave(userId: string): void {
    const prev = this.disconnectTimers.get(userId);
    if (prev) {
      clearTimeout(prev);
      this.disconnectTimers.delete(userId);
    }
  }

  /** Re-sync a reconnecting user with their current waiting room so stale client UIs never freeze */
  syncUserRoom(userId: string): void {
    this.cancelDisconnectLeave(userId);
    const code = this.userToRoom.get(userId);
    if (!code) return;
    const internal = this.rooms.get(code);
    if (!internal || internal.view.status !== 'waiting') {
      this.userToRoom.delete(userId);
      return;
    }
    internal.subscribers.add(userId);
    this.sendToUser(userId, { type: 'friend_room_update', room: this.cloneView(internal.view) });
  }

  dispose(): void {
    for (const t of this.disconnectTimers.values()) clearTimeout(t);
    this.disconnectTimers.clear();
  }

  subscribe(userId: string, roomCode: string): void {
    const internal = this.rooms.get(roomCode.toUpperCase());
    if (!internal) {
      this.sendToUser(userId, {
        type: 'error',
        code: 'FRIEND_ROOM_CLOSED',
        message: '우인전 방이 닫혔거나 만료되었어요. 방을 다시 만들어 주세요.',
      });
      return;
    }
    internal.subscribers.add(userId);
    this.sendToUser(userId, { type: 'friend_room_update', room: this.cloneView(internal.view) });
  }

  unsubscribe(userId: string, roomCode: string): void {
    const internal = this.rooms.get(roomCode.toUpperCase());
    if (!internal) return;
    internal.subscribers.delete(userId);
  }

  private broadcastRoom(internal: InternalFriendRoom): void {
    const cloned = this.cloneView(internal.view);
    for (const uid of internal.subscribers) {
      this.sendToUser(uid, { type: 'friend_room_update', room: cloned });
    }
  }

  private cloneView(v: FriendRoomView): FriendRoomView {
    return {
      ...v,
      seats: v.seats.map((s) => ({ ...s })) as FriendRoomView['seats'],
    };
  }
}
