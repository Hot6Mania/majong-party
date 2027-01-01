/**
 * Unified Online REST + WebSocket Client (`onlineClient`) for 작연(雀宴 · Mahjong Party).
 *
 * Works seamlessly across:
 *  - Web (Cloudflare Pages `https://mahjong-party.cnabe.stream`)
 *  - Windows Desktop (Tauri v2)
 *  - Android App (WebView APK/OTA)
 *  - Local dev (`http://localhost:5178` -> `http://localhost:8780`)
 */

import type { MatchLength } from '../mcr/mcrGame.ts';
import { isDesktopNativeApp, isNativeApp } from '../native/androidBridge.ts';
import { openDesktopExternalUrl } from '../native/desktopBridge.ts';
import { diagLog } from '../storage/diagLogger.ts';
import type {
  ClientWsMessage,
  FriendProfileDetailResponse,
  FriendRoomView,
  FriendSummary,
  GuestbookEntry,
  OnlinePaipuDetailResponse,
  OnlinePaipuSummary,
  OnlineUserProfile,
  ServerWsMessage,
  SpectateMatchSummary,
  TournamentSummary,
} from './protocol.ts';
import type { OnlinePlayerStatsResponse } from './statsTypes.ts';
import type { TierCode } from './tierMeta.ts';

const TOKEN_STORAGE_KEY = 'mahjong_party_online_token_v1';
const API_URL_OVERRIDE_KEY = 'mahjong_party_online_api_url';
const PROD_ONLINE_API_URL = 'https://mp-api.cnabe.stream';

export function resolveOnlineApiBaseUrl(): string {
  try {
    const override = localStorage.getItem(API_URL_OVERRIDE_KEY)?.trim();
    if (override && /^https?:\/\//i.test(override)) {
      return override.replace(/\/+$/, '');
    }
  } catch {
    // ignore
  }
  const envUrl = (import.meta as any)?.env?.VITE_ONLINE_API_URL as string | undefined;
  if (envUrl && /^https?:\/\//i.test(envUrl)) {
    return envUrl.replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined' && !isNativeApp()) {
    const host = window.location.hostname;
    if (host === 'localhost' || host === '127.0.0.1') {
      return 'http://localhost:8780';
    }
  }
  return PROD_ONLINE_API_URL;
}

export function resolveOnlineWsUrl(): string {
  const base = resolveOnlineApiBaseUrl();
  const wsBase = base.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
  return `${wsBase}/ws`;
}

export interface OnlineLeaderboardItem {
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

export interface OnlineClientState {
  connected: boolean;
  wsState: 'connected' | 'reconnecting' | 'disconnected';
  user: OnlineUserProfile | null;
  onlineCount: number;
  playingCount: number;
  queueCounts: Record<MatchLength, number>;
  clockOffsetMs: number;
  pingMs: number | null;
}

type MsgListener = (msg: ServerWsMessage) => void;
type StateListener = (st: OnlineClientState) => void;

export class OnlineClient {
  private ws: WebSocket | null = null;
  private token: string | null = null;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private shouldMaintainConnection = false;

  private msgListeners = new Set<MsgListener>();
  private statsCache = new Map<string, { data: OnlinePlayerStatsResponse; fetchedAt: number }>();
  private stateListeners = new Set<StateListener>();

  private state: OnlineClientState = {
    connected: false,
    wsState: 'disconnected',
    user: null,
    onlineCount: 0,
    playingCount: 0,
    queueCounts: { one_round: 0, east: 0, half: 0, full: 0 },
    clockOffsetMs: 0,
    pingMs: null,
  };

  constructor() {
    try {
      this.token = localStorage.getItem(TOKEN_STORAGE_KEY);
    } catch {
      this.token = null;
    }
    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      const wakeReconnect = () => {
        if (!this.shouldMaintainConnection || !this.token || this.kickedBySessionReplace) return;
        if (!this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING) {
          this.reconnectAttempt = 0;
          if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
          }
          this.openSocket();
        } else if (this.ws.readyState === WebSocket.OPEN) {
          this.sendWs({ type: 'ping', clientTs: Date.now() });
        }
      };
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') wakeReconnect();
      });
      window.addEventListener('online', wakeReconnect);
    }
  }

  getToken(): string | null {
    return this.token;
  }

  /** Re-sync in-memory token from localStorage when explicitly re-entering Online Lobby. */
  reloadTokenFromStorage(): string | null {
    if (this.token) return this.token;
    try {
      const stored = localStorage.getItem(TOKEN_STORAGE_KEY);
      if (stored) this.token = stored;
    } catch {
      // ignore
    }
    return this.token;
  }

  setToken(token: string | null): void {
    this.token = token;
    try {
      if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token);
      else localStorage.removeItem(TOKEN_STORAGE_KEY);
    } catch {
      // ignore
    }
  }

  getState(): OnlineClientState {
    return {
      ...this.state,
      queueCounts: { ...this.state.queueCounts },
    };
  }

  getServerNow(): number {
    return Date.now() + this.state.clockOffsetMs;
  }

  subscribeMessages(fn: MsgListener): () => void {
    this.msgListeners.add(fn);
    return () => this.msgListeners.delete(fn);
  }

  subscribeState(fn: StateListener): () => void {
    this.stateListeners.add(fn);
    fn(this.getState());
    return () => this.stateListeners.delete(fn);
  }

  private emitState(): void {
    const snap = this.getState();
    for (const fn of this.stateListeners) {
      try {
        fn(snap);
      } catch {
        // ignore
      }
    }
  }

  private updateClockOffset(serverNow: number): void {
    if (!Number.isFinite(serverNow) || serverNow <= 0) return;
    const sample = serverNow - Date.now();
    this.state.clockOffsetMs =
      this.state.clockOffsetMs === 0
        ? sample
        : Math.round(this.state.clockOffsetMs * 0.7 + sample * 0.3);
  }

  private kickedBySessionReplace = false;

  private handleSessionKicked(reason: string, revokeLocalToken: boolean): void {
    if (this.kickedBySessionReplace) return;
    this.kickedBySessionReplace = true;
    this.shouldMaintainConnection = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    const oldWs = this.ws;
    this.ws = null;
    if (oldWs) {
      try {
        oldWs.close(1000, 'Session kicked');
      } catch {
        // ignore
      }
    }
    if (revokeLocalToken) {
      this.setToken(null);
    } else {
      // Same-browser second tab took over: keep localStorage token intact for the new tab,
      // while disconnecting & logging out THIS tab in-memory!
      this.token = null;
    }
    this.state.user = null;
    this.state.connected = false;
    this.state.pingMs = null;
    this.state.wsState = 'disconnected';
    this.emitState();
    diagLog.warn('online:session_kicked', `revokeLocal=${revokeLocalToken} reason=${reason}`);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('mp-session-kicked', {
          detail: { reason, revokeLocalToken },
        }),
      );
    }
  }

  /** Establish persistent auto-reconnecting WebSocket connection */
  connect(): void {
    if (!this.token) return;
    this.kickedBySessionReplace = false;
    this.shouldMaintainConnection = true;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.openSocket();
  }

  disconnect(): void {
    this.shouldMaintainConnection = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close(1000, 'Client disconnect');
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.state.connected = false;
    this.state.wsState = 'disconnected';
    this.emitState();
  }

  logout(): void {
    this.disconnect();
    this.setToken(null);
    this.state.user = null;
    this.emitState();
  }

  sendWs(msg: ClientWsMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  private openSocket(): void {
    if (!this.token || typeof WebSocket === 'undefined') return;
    const wsUrl = resolveOnlineWsUrl();
    try {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      ws.addEventListener('open', () => {
        this.reconnectAttempt = 0;
        this.sendWs({ type: 'auth', token: this.token! });
        if (this.pingTimer) clearInterval(this.pingTimer);
        this.pingTimer = setInterval(() => {
          this.sendWs({ type: 'ping', clientTs: Date.now() });
        }, 5_000);
      });

      ws.addEventListener('message', (ev) => {
        let msg: ServerWsMessage;
        try {
          msg = JSON.parse(String(ev.data)) as ServerWsMessage;
        } catch {
          return;
        }
        if (msg.type === 'pong') {
          const rtt = Math.max(1, Math.min(9999, Math.round(Date.now() - msg.clientTs)));
          this.state.pingMs = rtt;
          this.updateClockOffset(msg.serverNow + Math.round(rtt / 2));
          return;
        }
        if (msg.type === 'auth_ok') {
          this.updateClockOffset(msg.serverNow);
          this.state.connected = true;
          this.state.wsState = 'connected';
          this.state.user = msg.user;
          this.state.onlineCount = msg.onlineCount;
          this.state.playingCount = msg.playingCount;
          this.sendWs({ type: 'ping', clientTs: Date.now() });
          diagLog.info('online:ws_auth', `user=${msg.user.nickname}#${msg.user.nicknameTag} rating=${msg.user.rating}R`);
          this.emitState();
        } else if (msg.type === 'session_kicked') {
          this.handleSessionKicked(
            msg.reason || '다른 기기 또는 새 창에서 로그인되어 온라인 접속이 종료되었습니다.',
            msg.revokeLocalToken !== false,
          );
          return;
        } else if (msg.type === 'auth_error') {
          const hadLiveSession = Boolean(this.state.user || this.state.connected);
          this.shouldMaintainConnection = false;
          this.setToken(null);
          this.state.user = null;
          this.state.connected = false;
          this.state.wsState = 'disconnected';
          this.emitState();
          if (hadLiveSession && typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('mp-session-kicked', {
                detail: {
                  reason: msg.error || '다른 기기에서 로그인되었거나 세션이 만료되어 접속이 종료되었습니다.',
                  revokeLocalToken: true,
                },
              }),
            );
          }
        } else if (msg.type === 'lobby_stats') {
          this.state.onlineCount = msg.onlineCount;
          this.state.playingCount = msg.playingCount;
          this.state.queueCounts = { ...msg.queueCounts };
          this.emitState();
        } else if (msg.type === 'match_timer') {
          this.updateClockOffset(msg.turnTimer.serverNow);
        } else if (msg.type === 'match_snapshot' && msg.snapshot.turnTimer) {
          this.updateClockOffset(msg.snapshot.turnTimer.serverNow);
        } else if (msg.type === 'match_ended') {
          // Refresh profile silently so lobby rating/tier immediately reflects match result
          void this.refreshMe();
        }

        for (const fn of this.msgListeners) {
          try {
            fn(msg);
          } catch {
            // ignore
          }
        }
      });

      ws.addEventListener('close', (ev) => {
        if (this.ws === ws) this.ws = null;
        if (this.pingTimer) {
          clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
        if (ev.code === 4009) {
          this.handleSessionKicked(
            '다른 기기 또는 새 창에서 로그인되어 온라인 접속이 종료되었습니다.',
            false,
          );
          return;
        }
        if (this.kickedBySessionReplace) return;
        diagLog.warn('online:ws_close', `code=${ev.code} reconnect=${this.shouldMaintainConnection}`);
        this.state.connected = false;
        this.state.pingMs = null;
        this.state.wsState = this.shouldMaintainConnection ? 'reconnecting' : 'disconnected';
        this.emitState();

        if (this.shouldMaintainConnection && this.token) {
          const baseDelay = Math.min(5000, 500 * Math.pow(2, this.reconnectAttempt));
          const jitter = Math.round(Math.random() * 250);
          this.reconnectAttempt = Math.min(this.reconnectAttempt + 1, 5);
          if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            if (this.shouldMaintainConnection) this.openSocket();
          }, baseDelay + jitter);
        }
      });

      ws.addEventListener('error', () => {
        // close event follows automatically
      });
    } catch {
      this.state.connected = false;
      this.state.wsState = 'disconnected';
      this.emitState();
    }
  }

  private async apiRequest<T>(
    path: string,
    opts?: { method?: string; body?: unknown; auth?: boolean },
  ): Promise<T> {
    const base = resolveOnlineApiBaseUrl();
    const headers: Record<string, string> = {};
    if (opts?.body !== undefined) headers['Content-Type'] = 'application/json';
    if (opts?.auth !== false && this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    const res = await fetch(`${base}${path}`, {
      method: opts?.method ?? 'GET',
      headers,
      body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const data = (await res.json().catch(() => ({ ok: false, error: '서버 응답 파싱 오류' }))) as T & {
      ok?: boolean;
      error?: string;
    };
    if (!res.ok && data && typeof data === 'object' && !('ok' in data)) {
      throw new Error((data as any).error || `HTTP ${res.status}`);
    }
    return data;
  }

  async checkServerHealth(): Promise<{ ok: boolean; onlineCount?: number; activeMatchCount?: number; season?: { id: string; fullLabelKo: string } }> {
    try {
      const res = await this.apiRequest<{
        ok: boolean;
        onlineCount?: number;
        activeMatchCount?: number;
        season?: { id: string; fullLabelKo: string };
      }>('/api/health', { auth: false });
      if (res.ok && !this.state.connected) {
        let changed = false;
        if (typeof res.onlineCount === 'number' && res.onlineCount !== this.state.onlineCount) {
          this.state.onlineCount = res.onlineCount;
          changed = true;
        }
        if (changed) this.emitState();
      }
      return res;
    } catch {
      return { ok: false };
    }
  }

  async createGuest(
    nickname: string,
    avatarVoiceId: string,
    avatarIconId?: string,
  ): Promise<{ ok: true; user: OnlineUserProfile } | { ok: false; error: string }> {
    const res = await this.apiRequest<{ ok: boolean; token?: string; user?: OnlineUserProfile; error?: string }>(
      '/api/auth/guest',
      { method: 'POST', body: { nickname, avatarVoiceId, avatarIconId }, auth: false },
    );
    if (res.ok && res.token && res.user) {
      this.setToken(res.token);
      this.state.user = res.user;
      this.emitState();
      this.connect();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('mp-auth-logged-in'));
      }
      return { ok: true, user: res.user };
    }
    return { ok: false, error: res.error || '계정 생성에 실패했어요.' };
  }

  async getAuthProviders(): Promise<{ discordEnabled: boolean; googleEnabled: boolean }> {
    try {
      const res = await this.apiRequest<{
        ok?: boolean;
        discordEnabled?: boolean;
        googleEnabled?: boolean;
      }>('/api/auth/providers', {
        auth: false,
      });
      return {
        discordEnabled: Boolean(res.discordEnabled),
        googleEnabled: Boolean(res.googleEnabled),
      };
    } catch {
      return { discordEnabled: false, googleEnabled: false };
    }
  }

  private activeHandoffTimer: ReturnType<typeof setInterval> | null = null;
  private activeHandoffCleanup: (() => void) | null = null;

  private isEmbeddedNativeOrigin(): boolean {
    if (typeof window === 'undefined') return false;
    if (isNativeApp() || isDesktopNativeApp()) return true;
    const orig = window.location.origin || '';
    return (
      orig === 'https://appassets.androidplatform.net' ||
      orig.includes('tauri.localhost') ||
      window.location.protocol === 'tauri:'
    );
  }

  private generateHandoffId(): string {
    const bytes = new Uint8Array(24);
    try {
      crypto.getRandomValues(bytes);
    } catch {
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  private stopHandoffPolling(): void {
    if (this.activeHandoffTimer) {
      clearInterval(this.activeHandoffTimer);
      this.activeHandoffTimer = null;
    }
    this.activeHandoffCleanup?.();
    this.activeHandoffCleanup = null;
  }

  private async finalizeNativeDiscordAuth(payload: {
    provider?: 'discord' | 'google';
    token?: string;
    linked?: boolean;
    error?: string;
    returnPath?: string;
  }): Promise<void> {
    this.stopHandoffPolling();
    if (payload.token) {
      this.setToken(payload.token);
      await this.refreshMe();
      this.connect();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('mp-auth-logged-in'));
      }
    } else if (payload.linked) {
      await this.refreshMe();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('mp-auth-logged-in'));
      }
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('mp-discord-auth-complete', {
          detail: {
            provider: payload.provider ?? 'discord',
            tokenApplied: Boolean(payload.token),
            linked: Boolean(payload.linked),
            error: payload.error,
            returnPath: payload.returnPath || '/online',
          },
        }),
      );
    }
  }

  /** Install global native deep-link receiver (`jakyeon://auth/callback?...`) once. */
  ensureNativeAuthBridge(): void {
    if (typeof window === 'undefined') return;
    const win = window as Window & {
      __jakyeonOnAuthCallback?: (jsonStr: string) => void;
    };
    if (win.__jakyeonOnAuthCallback) return;
    win.__jakyeonOnAuthCallback = (jsonStr: string) => {
      try {
        const parsed = JSON.parse(jsonStr) as {
          provider?: 'discord' | 'google';
          token?: string;
          linked?: boolean;
          error?: string;
          path?: string;
        };
        void this.finalizeNativeDiscordAuth({
          provider: parsed.provider === 'google' ? 'google' : 'discord',
          token: parsed.token,
          linked: parsed.linked,
          error: parsed.error,
          returnPath: parsed.path,
        });
      } catch {
        // ignore malformed bridge payload
      }
    };
  }

  private startNativeHandoffPolling(
    provider: 'discord' | 'google',
    handoffId: string,
    returnPath: '/online' | '/settings',
  ): void {
    this.stopHandoffPolling();
    this.ensureNativeAuthBridge();
    const startedAt = Date.now();
    let inFlight = false;
    let settled = false;

    const checkOnce = async () => {
      if (settled || inFlight) return;
      if (Date.now() - startedAt > 5 * 60_000) {
        this.stopHandoffPolling();
        return;
      }
      inFlight = true;
      try {
        const res = await this.apiRequest<{
          ok?: boolean;
          status?: 'pending' | 'done';
          token?: string;
          linked?: boolean;
          error?: string;
          returnPath?: string;
        }>(`/api/auth/${provider}/handoff?id=${encodeURIComponent(handoffId)}`, { auth: false });
        if (!settled && res.ok && res.status === 'done') {
          settled = true;
          await this.finalizeNativeDiscordAuth({
            provider,
            token: res.token,
            linked: res.linked,
            error: res.error,
            returnPath: res.returnPath || returnPath,
          });
        }
      } catch {
        // transient network error while app is switching foreground — retry on next tick
      } finally {
        inFlight = false;
      }
    };

    const onWake = () => {
      if (document.visibilityState === 'visible') {
        void checkOnce();
      }
    };
    const onFocus = () => void checkOnce();
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onFocus);
    this.activeHandoffCleanup = () => {
      settled = true;
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('focus', onFocus);
    };
    this.activeHandoffTimer = setInterval(() => void checkOnce(), 1000);
  }

  private startOAuthFlow(
    provider: 'discord' | 'google',
    mode: 'login' | 'link',
    returnPath: '/online' | '/settings' = '/online',
  ): void {
    if (typeof window === 'undefined') return;
    const base = resolveOnlineApiBaseUrl();
    const params = new URLSearchParams();
    params.set('return_origin', window.location.origin);
    params.set('return_path', returnPath);
    if (mode === 'link' && this.token) {
      params.set('link_token', this.token);
    }

    if (this.isEmbeddedNativeOrigin()) {
      const isAndroid =
        window.location.origin === 'https://appassets.androidplatform.net' ||
        Boolean((window as any).JakyeonAndroid);
      const handoffId = this.generateHandoffId();
      params.set('client', isAndroid ? 'android' : 'desktop');
      params.set('handoff_id', handoffId);
      this.startNativeHandoffPolling(provider, handoffId, returnPath);
      const authUrl = `${base}/api/auth/${provider}/start?${params.toString()}`;
      if (isAndroid) {
        // Triggers MainActivity.shouldOverrideUrlLoading -> opens external Chrome while WebView stays alive!
        window.location.href = authUrl;
      } else {
        // Desktop Tauri app: open ONLY the user's system browser via Rust shell command
        // and NEVER navigate the Tauri WebView away so handoff polling completes automatically!
        void openDesktopExternalUrl(authUrl).then((ok) => {
          if (!ok) {
            window.open(authUrl, '_blank', 'noopener,noreferrer');
          }
        });
      }
      return;
    }

    window.location.href = `${base}/api/auth/${provider}/start?${params.toString()}`;
  }

  /** Redirect user to OCI Server Discord OAuth2 start endpoint (login or upgrade guest account). */
  startDiscordAuth(mode: 'login' | 'link', returnPath: '/online' | '/settings' = '/online'): void {
    this.startOAuthFlow('discord', mode, returnPath);
  }

  /** Redirect user to OCI Server Google OAuth2 start endpoint (login or upgrade guest account). */
  startGoogleAuth(mode: 'login' | 'link', returnPath: '/online' | '/settings' = '/online'): void {
    this.startOAuthFlow('google', mode, returnPath);
  }

  /** Consume `#discord_*` or `#google_*` OAuth callback params from URL hash. */
  consumeDiscordAuthCallbackFromHash(): {
    tokenApplied?: boolean;
    linked?: boolean;
    error?: string;
    provider?: 'discord' | 'google';
  } {
    if (typeof window === 'undefined') return {};
    const hash = window.location.hash || '';
    const isGoogle =
      hash.includes('google_token=') ||
      hash.includes('google_error=') ||
      hash.includes('google_linked=');
    const isDiscord =
      hash.includes('discord_token=') ||
      hash.includes('discord_error=') ||
      hash.includes('discord_linked=');
    if (!isGoogle && !isDiscord) {
      return {};
    }
    const provider: 'discord' | 'google' = isGoogle ? 'google' : 'discord';
    const params = new URLSearchParams(hash.replace(/^#/, ''));
    const token = params.get(`${provider}_token`);
    const linked = params.get(`${provider}_linked`);
    const error = params.get(`${provider}_error`);
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch {
      // ignore
    }
    if (token) {
      this.setToken(token);
      window.dispatchEvent(new CustomEvent('mp-auth-logged-in'));
      return { tokenApplied: true, provider };
    }
    if (linked === '1') {
      window.dispatchEvent(new CustomEvent('mp-auth-logged-in'));
      return { linked: true, provider };
    }
    if (error) {
      return { error, provider };
    }
    return {};
  }

  async logoutAllDevices(): Promise<void> {
    if (this.token) {
      await this.apiRequest('/api/auth/logout-all', { method: 'POST' }).catch(() => {});
    }
    this.logout();
  }

  async refreshMe(): Promise<OnlineUserProfile | null> {
    if (!this.token) return null;
    try {
      const res = await this.apiRequest<{ ok: boolean; user?: OnlineUserProfile }>('/api/auth/me');
      if (res.ok && res.user) {
        this.state.user = res.user;
        this.emitState();
        return res.user;
      }
      this.setToken(null);
      this.state.user = null;
      this.emitState();
      return null;
    } catch {
      return this.state.user;
    }
  }

  async updateProfile(partial: {
    nickname?: string;
    avatarVoiceId?: string;
    avatarIconId?: string;
    bio?: string;
    titleId?: string;
  }): Promise<{ ok: true; user: OnlineUserProfile } | { ok: false; error: string }> {
    const res = await this.apiRequest<{ ok: boolean; user?: OnlineUserProfile; error?: string }>(
      '/api/profile',
      { method: 'PATCH', body: partial },
    );
    if (res.ok && res.user) {
      this.state.user = res.user;
      this.emitState();
      return { ok: true, user: res.user };
    }
    return { ok: false, error: res.error || '프로필 수정에 실패했어요.' };
  }

  async getLeaderboard(mode: 'overall' | 'full_only' = 'overall'): Promise<{
    seasonId: string;
    seasonLabel: string;
    entries: OnlineLeaderboardItem[];
  }> {
    const res = await this.apiRequest<{
      ok: boolean;
      seasonId?: string;
      seasonLabel?: string;
      entries?: OnlineLeaderboardItem[];
    }>(`/api/leaderboard?mode=${mode}`, { auth: false });
    return {
      seasonId: res.seasonId || 'S0',
      seasonLabel: res.seasonLabel || '시즌 0 · 프리시즌',
      entries: res.entries ?? [],
    };
  }

  async listFriends(): Promise<FriendSummary[]> {
    const res = await this.apiRequest<{ ok: boolean; friends?: FriendSummary[] }>('/api/friends');
    return res.friends ?? [];
  }

  async searchUsers(q: string): Promise<Array<{ userId: string; friendCode: string; nickname: string; nicknameTag: string; rating: number; tierCode: TierCode }>> {
    const res = await this.apiRequest<{ ok: boolean; users?: any[] }>(`/api/users/search?q=${encodeURIComponent(q)}`);
    return res.users ?? [];
  }

  async sendFriendRequest(target: string): Promise<{ ok: boolean; error?: string }> {
    return this.apiRequest('/api/friends/request', { method: 'POST', body: { target } });
  }

  async respondFriendRequest(peerId: string, accept: boolean): Promise<{ ok: boolean; error?: string }> {
    return this.apiRequest('/api/friends/respond', { method: 'POST', body: { peerId, accept } });
  }

  async removeFriend(peerId: string): Promise<{ ok: boolean }> {
    return this.apiRequest(`/api/friends/${encodeURIComponent(peerId)}`, { method: 'DELETE' });
  }

  async inviteFriendToRoom(peerId: string, roomCode: string): Promise<{ ok: boolean; error?: string }> {
    return this.apiRequest('/api/friends/invite', { method: 'POST', body: { peerId, roomCode } });
  }

  async listPublicFriendRooms(): Promise<FriendRoomView[]> {
    const res = await this.apiRequest<{ ok: boolean; rooms?: FriendRoomView[] }>('/api/friend-rooms');
    return res.rooms ?? [];
  }

  async createFriendRoom(body: {
    title?: string;
    isPublic?: boolean;
    matchLength?: MatchLength;
    timeBaseSec?: number;
    timeBankSec?: number;
    spectateDelaySec?: number;
    allowSpectators?: boolean;
    shuffleSeats?: boolean;
    allowAiAssist?: boolean;
  }): Promise<{ ok: boolean; room?: FriendRoomView; error?: string }> {
    return this.apiRequest('/api/friend-rooms', { method: 'POST', body });
  }

  async joinFriendRoom(roomCode: string): Promise<{ ok: boolean; room?: FriendRoomView; error?: string }> {
    return this.apiRequest(`/api/friend-rooms/${encodeURIComponent(roomCode.trim().toUpperCase())}/join`, {
      method: 'POST',
    });
  }

  async leaveFriendRoom(): Promise<{ ok: boolean }> {
    return this.apiRequest('/api/friend-rooms/leave', { method: 'POST' });
  }

  async toggleFriendRoomReady(ready?: boolean): Promise<{ ok: boolean; room?: FriendRoomView; error?: string }> {
    return this.apiRequest('/api/friend-rooms/ready', { method: 'POST', body: { ready } });
  }

  async setFriendRoomAi(slot: number, aiModelId: string | null): Promise<{ ok: boolean; room?: FriendRoomView; error?: string }> {
    return this.apiRequest('/api/friend-rooms/ai', { method: 'POST', body: { slot, aiModelId } });
  }

  async kickFriendRoomSlot(slot: number): Promise<{ ok: boolean; room?: FriendRoomView; error?: string }> {
    return this.apiRequest('/api/friend-rooms/kick', { method: 'POST', body: { slot } });
  }

  async startFriendRoom(): Promise<{ ok: boolean; matchId?: string; error?: string }> {
    return this.apiRequest('/api/friend-rooms/start', { method: 'POST' });
  }

  async listSpectateMatches(): Promise<SpectateMatchSummary[]> {
    const res = await this.apiRequest<{ ok: boolean; matches?: SpectateMatchSummary[] }>('/api/spectate', {
      auth: false,
    });
    return res.matches ?? [];
  }

  async listTournaments(): Promise<TournamentSummary[]> {
    const res = await this.apiRequest<{ ok: boolean; tournaments?: TournamentSummary[] }>('/api/tournaments');
    return res.tournaments ?? [];
  }

  async createTournament(body: {
    title: string;
    description?: string;
    matchLength?: MatchLength;
    timeBaseSec?: number;
    timeBankSec?: number;
    scoringRule?: TournamentSummary['scoringRule'];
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
  }): Promise<{ ok: boolean; tournament?: TournamentSummary; error?: string }> {
    return this.apiRequest('/api/tournaments', { method: 'POST', body });
  }

  async joinTournament(joinCode: string): Promise<{ ok: boolean; tournament?: TournamentSummary; error?: string }> {
    return this.apiRequest('/api/tournaments/join', { method: 'POST', body: { joinCode } });
  }

  async getTournamentStandings(tournamentId: string): Promise<Array<{
    rank: number;
    userId: string;
    nickname: string;
    nicknameTag: string;
    tierCode: TierCode;
    gamesPlayed: number;
    bestMp?: number;
    totalMp?: number;
    bestScore: number;
    totalScore: number;
  }>> {
    const res = await this.apiRequest<{ ok: boolean; standings?: any[] }>(
      `/api/tournaments/${encodeURIComponent(tournamentId)}/standings`,
    );
    return res.standings ?? [];
  }

  async listMyPaipu(): Promise<OnlinePaipuSummary[]> {
    const res = await this.apiRequest<{ ok: boolean; items?: OnlinePaipuSummary[] }>('/api/paipu');
    return res.items ?? [];
  }

  async getOnlinePaipu(matchId: string): Promise<OnlinePaipuDetailResponse | null> {
    const res = await this.apiRequest<{ ok: boolean; paipu?: OnlinePaipuDetailResponse }>(
      `/api/paipu/${encodeURIComponent(matchId)}`,
      { auth: false },
    );
    return res.ok && res.paipu ? res.paipu : null;
  }

  async getPlayerStats(userId: string, force = false): Promise<OnlinePlayerStatsResponse | null> {
    const uid = String(userId || '').trim();
    if (!uid) return null;
    const cached = this.statsCache.get(uid);
    if (!force && cached && Date.now() - cached.fetchedAt < 15_000) {
      return cached.data;
    }
    const res = await this.apiRequest<{ ok: boolean; stats?: OnlinePlayerStatsResponse }>(
      `/api/stats/${encodeURIComponent(uid)}`,
      { auth: false },
    );
    if (res.ok && res.stats) {
      this.statsCache.set(uid, { data: res.stats, fetchedAt: Date.now() });
      return res.stats;
    }
    return cached?.data ?? null;
  }

  invalidateStatsCache(userId?: string): void {
    if (userId) this.statsCache.delete(userId);
    else this.statsCache.clear();
  }

  async getFriendProfile(userId: string): Promise<FriendProfileDetailResponse | null> {
    const res = await this.apiRequest<{ ok: boolean; profile?: FriendProfileDetailResponse }>(
      `/api/users/${encodeURIComponent(userId)}/profile`,
    );
    return res.ok && res.profile ? res.profile : null;
  }

  async postGuestbook(
    ownerUserId: string,
    message: string,
    stampId?: string,
  ): Promise<{ ok: true; entry: GuestbookEntry } | { ok: false; error: string }> {
    const res = await this.apiRequest<{ ok: boolean; entry?: GuestbookEntry; error?: string }>(
      `/api/users/${encodeURIComponent(ownerUserId)}/guestbook`,
      { method: 'POST', body: { message, stampId: stampId || '' } },
    );
    if (res.ok && res.entry) return { ok: true, entry: res.entry };
    return { ok: false, error: res.error || '방명록을 작성하지 못했어요.' };
  }

  async deleteGuestbook(entryId: number): Promise<{ ok: boolean; error?: string }> {
    return this.apiRequest(`/api/guestbook/${encodeURIComponent(String(entryId))}`, {
      method: 'DELETE',
    });
  }

  async submitReport(body: {
    targetUserId: string;
    matchId?: string | null;
    roundIndex?: number | null;
    category: 'stall' | 'cheat' | 'nickname' | 'abandon' | 'other';
    detail: string;
  }): Promise<{ ok: boolean; reportId?: string; error?: string }> {
    return this.apiRequest('/api/reports', { method: 'POST', body });
  }
}

export const onlineClient = new OnlineClient();
