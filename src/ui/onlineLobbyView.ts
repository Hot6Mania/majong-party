/**
 * Dedicated Online Multiplayer Lobby (`온라인 대전 로비`) for 작연(雀宴 · Mahjong Party).
 *
 * Visual Philosophy (`docs/UI_PHILOSOPHY.md`):
 *  - Still Water Concentric Ripples (`.settle-pond-ripples` physics) + Ivory Calligraphy & Vermilion Hanko Seal
 *  - ZERO Unicode Emojis — bespoke calligraphy-ripple PNGs (`public/online/*.png`), official Jakyeon logo,
 *    and concentric hairline SVGs (`src/online/rippleIcons.ts`)
 *  - Scene-based full-stage navigation (Home -> Ranked / Tournament / Friend Room / Friends / Spectate / Paipu / Rank / Profile)
 *    instead of stacked popups, with in-place DOM stat updates so open forms never reset!
 *  - Guest instant start + Discord OAuth2 login & account linking (no email/password)
 */

import { MATCH_LENGTH_LABELS, type MatchLength } from '../mcr/mcrGame.ts';
import {
  type RankedNeuralReadiness,
  inspectRankedNeuralReadiness,
} from '../online/localAiComputeWorker.ts';
import {
  onlineClient,
  type OnlineClientState,
  type OnlineLeaderboardItem,
} from '../online/onlineClient.ts';
import { PondRippleCanvas } from '../online/pondRippleCanvas.ts';
import { resolveProfileIconUrl } from '../online/protocol.ts';
import { downloadRemoteModelToVault } from '../storage/mcrModelVault.ts';
import { bindProfileIconPicker, renderProfileIconPickerHtml } from './avatarPickerUi.ts';
import {
  type DateTimeRangePickerHandle,
  bindDateTimeRangePicker,
  renderDateTimeRangePickerHtml,
} from './dateTimeRangePicker.ts';
import {
  bindOnlineStatsPanelEvents,
  createDefaultStatsPanelState,
  type OnlineStatsPanelState,
  openOnlineStatsModal,
  renderOnlineStatsPanelHtml,
} from './onlineStatsPanel.ts';
import type { OnlinePlayerStatsResponse } from '../online/statsTypes.ts';
import { renderSettingsView } from './settingsView.ts';
import { setPreferredScreenOrientation } from './mobileViewport.ts';
import { openFeedbackModal } from './feedbackModal.ts';
import type {
  FriendRoomView,
  FriendSummary,
  OnlinePaipuDetailResponse,
  OnlinePaipuSummary,
  ServerWsMessage,
  SpectateMatchSummary,
  TournamentSummary,
} from '../online/protocol.ts';
import { renderRippleIcon } from '../online/rippleIcons.ts';
import {
  AI_FILL_RATING_CAP,
  CALIBRATED_AI_MODELS,
  CURRENT_SEASON,
  INITIAL_RATING,
  TIER_GROUP_LANTERN_COUNTS,
  TIER_LADDER,
  computeTierProgress,
  getCalibratedAiMeta,
  getTierByCode,
  renderTierEmblemSvg,
  tierForRatingRaw,
} from '../online/tierMeta.ts';
import { installTierEmblemClickDelegate, openFriendProfileModal } from './onlineSocialModals.ts';
import { CHARACTER_VOICES, playAudio } from '../render/playAudio.ts';
import type { OnlineMatchMode } from '../session/types.ts';

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtDate(ts: number): string {
  try {
    return new Date(ts).toLocaleString('ko-KR', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export type OnlineLobbyScene =
  | 'home'
  | 'ranked'
  | 'rules'
  | 'tournament'
  | 'tournament_create'
  | 'friend_hub'
  | 'friend_room'
  | 'friends'
  | 'spectate'
  | 'paipu'
  | 'rank'
  | 'profile'
  | 'settings';

function lanternCountForTierCode(tierCode?: string | null): number {
  const t = getTierByCode(tierCode);
  return TIER_GROUP_LANTERN_COUNTS[t.group] ?? 4;
}

const SCENE_TITLES: Record<OnlineLobbyScene, string> = {
  home: '온라인 대전',
  ranked: '단위전 · 5+20초',
  rules: '단위전 규칙 · 레이팅 안내',
  tournament: '대회전',
  tournament_create: '새 대회 개설',
  friend_hub: '우인전',
  friend_room: '우인전 대기실',
  friends: '친구',
  spectate: '실시간 관전 · 7분 딜레이',
  paipu: '온라인 패보 · AI 복기',
  rank: `${CURRENT_SEASON.fullLabelKo} 순위`,
  profile: '내 프로필 · 전적 스탯',
  settings: '환경 설정',
};

export interface OnlineLobbyCallbacks {
  onBackToAiLobby: () => void;
  onGoModels?: () => void;
  onThemeChanged?: () => void;
  onCheckUpdate?: () => void;
  hasAvailableUpdate?: boolean;
  latestUpdateVersion?: string;
  onEnterOnlineMatch: (info: { matchId: string; mode: OnlineMatchMode; matchLength: MatchLength }) => void;
  onEnterSpectate: (match: SpectateMatchSummary) => void;
  onOpenOnlinePaipu: (detail: OnlinePaipuDetailResponse) => void;
}

export class OnlineLobbyController {
  private outerContainer: HTMLElement;
  private container: HTMLElement;
  private rippleCanvas: PondRippleCanvas | null = null;
  private tcRangePicker: DateTimeRangePickerHandle | null = null;
  private cb: OnlineLobbyCallbacks;
  private unsubState: (() => void) | null = null;
  private unsubMsg: (() => void) | null = null;
  private onNativeDiscordAuth: ((ev: Event) => void) | null = null;
  private onOpenRulesEvent: (() => void) | null = null;
  private onKeyDown: ((ev: KeyboardEvent) => void) | null = null;
  private returnScene: OnlineLobbyScene = 'home';
  private clockTimer: ReturnType<typeof setInterval> | null = null;

  private clientState: OnlineClientState = onlineClient.getState();
  private serverReachable: boolean | null = null;
  private discordEnabled = false;
  private rankedReadiness: RankedNeuralReadiness = {
    allReady: false,
    readyIds: [],
    missingEntries: [],
    totalRequired: 0,
    totalMissingBytes: 0,
  };
  private batchDownloading = false;
  private batchDownloadText = '';
  private scene: OnlineLobbyScene = 'home';
  private lastRenderedScene: OnlineLobbyScene | null = null;
  private navSeq = 0;
  private authError = '';
  private toastText = '';
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  // Ranked multi-length queue options (default: official 16-round Full)
  private selectedLengths = new Set<MatchLength>(['full']);
  private queueState: {
    inQueue: boolean;
    lengths: MatchLength[];
    joinedAt?: number;
    currentWindowR?: number | null;
    tournamentId?: string;
  } = { inQueue: false, lengths: [] };

  private readyCheck: {
    proposalId: string;
    matchLength: MatchLength;
    mode: OnlineMatchMode;
    expiresAt: number;
    acceptedCount: number;
    totalHumans: number;
    myAccepted: boolean;
  } | null = null;

  private aiFillOffer: {
    proposalId: string;
    matchLength: MatchLength;
    humanCount: number;
    aiCount: number;
    ratingScalePct: number;
    expiresAt: number;
    acceptedCount: number;
    myAccepted: boolean;
  } | null = null;

  // Scene data caches
  private currentFriendRoom: FriendRoomView | null = null;
  private publicFriendRooms: FriendRoomView[] = [];
  private tournaments: TournamentSummary[] = [];
  private selectedTournamentId: string | null = null;
  private selectedTournamentStandings: Array<{
    rank: number;
    nickname: string;
    nicknameTag: string;
    tierCode: string;
    gamesPlayed: number;
    bestMp?: number;
    totalMp?: number;
    bestScore: number;
    totalScore: number;
  }> = [];
  private friendsList: FriendSummary[] = [];
  private spectateList: SpectateMatchSummary[] = [];
  private paipuList: OnlinePaipuSummary[] = [];
  private leaderboardMode: 'overall' | 'full_only' = 'overall';
  private leaderboardEntries: OnlineLeaderboardItem[] = [];
  private profileStats: OnlinePlayerStatsResponse | null = null;
  private profileStatsLoading = false;
  private profileStatsState: OnlineStatsPanelState = createDefaultStatsPanelState('ranked', 'all');
  private friendInvites: Array<{
    fromNickname: string;
    roomCode: string;
    title: string;
  }> = [];
  private pendingFriendCount = 0;

  constructor(container: HTMLElement, cb: OnlineLobbyCallbacks, opts?: { initialRoomCode?: string }) {
    setPreferredScreenOrientation('landscape');
    this.outerContainer = container;
    this.outerContainer.innerHTML = '';
    const stageRoot = document.createElement('div');
    stageRoot.className = 'ol-persistent-root';
    const waterBackdrop = document.createElement('div');
    waterBackdrop.className = 'ol-water-backdrop';
    waterBackdrop.setAttribute('aria-hidden', 'true');
    waterBackdrop.innerHTML =
      '<span class="ow-ring r1"></span><span class="ow-ring r2"></span><span class="ow-ring r3"></span>';
    const viewLayer = document.createElement('div');
    viewLayer.className = 'ol-view-layer';
    stageRoot.appendChild(waterBackdrop);
    stageRoot.appendChild(viewLayer);
    this.outerContainer.appendChild(stageRoot);
    this.container = viewLayer;
    this.rippleCanvas = new PondRippleCanvas(stageRoot);
    this.cb = cb;

    this.unsubState = onlineClient.subscribeState((next) => {
      const prev = this.clientState;
      this.clientState = next;
      const userChanged =
        (prev.user?.id ?? null) !== (next.user?.id ?? null) ||
        prev.user?.nickname !== next.user?.nickname ||
        prev.user?.rating !== next.user?.rating ||
        prev.user?.avatarVoiceId !== next.user?.avatarVoiceId ||
        prev.user?.avatarIconId !== next.user?.avatarIconId ||
        prev.user?.activeMatchId !== next.user?.activeMatchId ||
        prev.user?.isGuest !== next.user?.isGuest;
      if (userChanged) {
        this.render();
      } else {
        // CRITICAL: Only patch live counters in place so active forms/scenes NEVER reset!
        this.patchLiveStatsDom();
      }
    });

    this.unsubMsg = onlineClient.subscribeMessages((msg) => this.handleServerMsg(msg));
    onlineClient.ensureNativeAuthBridge();
    this.onNativeDiscordAuth = (ev: Event) => {
      const detail = (ev as CustomEvent<{ tokenApplied?: boolean; linked?: boolean; error?: string }>).detail;
      if (detail?.error) {
        this.authError = detail.error;
        this.render();
      } else if (detail?.tokenApplied || detail?.linked) {
        this.authError = '';
        this.showToast(detail.linked ? 'Discord 계정이 연동되었어요!' : 'Discord로 로그인되었어요!');
        void this.refreshFriendsData().finally(() => this.render());
      }
    };
    window.addEventListener('mp-discord-auth-complete', this.onNativeDiscordAuth);
    installTierEmblemClickDelegate();
    this.onOpenRulesEvent = () => {
      void this.navigateScene('rules');
    };
    window.addEventListener('mp-open-online-rules', this.onOpenRulesEvent);
    this.onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      if (document.querySelector('.mp-modal-overlay')) return;
      if (this.scene === 'home' || this.scene === 'friend_room') return;
      const target =
        this.scene === 'profile' || this.scene === 'rules' || this.scene === 'settings'
          ? this.returnScene
          : this.scene === 'tournament_create'
            ? 'tournament'
            : 'home';
      void this.navigateScene(target);
    };
    window.addEventListener('keydown', this.onKeyDown);
    this.clockTimer = setInterval(() => this.tickDynamicTimers(), 500);

    void this.bootstrap(opts?.initialRoomCode);
  }

  private async bootstrap(initialRoomCode?: string): Promise<void> {
    // 1. Handle Discord OAuth2 callback hash (`#discord_token=...` or `#discord_error=...`)
    const cbRes = onlineClient.consumeDiscordAuthCallbackFromHash();
    if (cbRes.error) {
      this.authError = cbRes.error;
    }

    const [health, providers, readiness] = await Promise.all([
      onlineClient.checkServerHealth(),
      onlineClient.getAuthProviders(),
      inspectRankedNeuralReadiness().catch(
        (): RankedNeuralReadiness => ({
          allReady: false,
          readyIds: [],
          missingEntries: [],
          totalRequired: 0,
          totalMissingBytes: 0,
        }),
      ),
    ]);
    this.serverReachable = health.ok;
    this.discordEnabled = providers.discordEnabled;
    this.rankedReadiness = readiness;

    if (onlineClient.getToken()) {
      const me = await onlineClient.refreshMe();
      if (me) {
        onlineClient.connect();
        await this.refreshFriendsData();
        if (initialRoomCode) {
          const joined = await onlineClient.joinFriendRoom(initialRoomCode);
          if (joined.ok && joined.room) {
            this.currentFriendRoom = joined.room;
            this.scene = 'friend_room';
            onlineClient.sendWs({ type: 'friend_room_subscribe', roomCode: joined.room.roomCode });
          }
        }
      }
    }
    this.render();
  }

  private async refreshFriendsData(): Promise<void> {
    try {
      this.friendsList = await onlineClient.listFriends();
      this.pendingFriendCount = this.friendsList.filter((f) => f.status === 'pending_in').length;
    } catch {
      // ignore
    }
  }

  private async navigateScene(next: OnlineLobbyScene): Promise<void> {
    const seq = ++this.navSeq;
    const isStale = () => seq !== this.navSeq || this.scene !== next;
    const isPopupNext = next === 'profile' || next === 'rules' || next === 'settings';
    const isPopupCur = this.scene === 'profile' || this.scene === 'rules' || this.scene === 'settings';
    if (isPopupNext && !isPopupCur) {
      this.returnScene = this.scene;
    } else if (!isPopupNext) {
      this.returnScene = 'home';
    }
    this.scene = next;
    this.render();
    if (next === 'ranked' || next === 'friend_room') {
      const prevSig = `${this.rankedReadiness.allReady}:${this.rankedReadiness.readyIds.join(',')}:${this.rankedReadiness.totalMissingBytes}`;
      const nextReadiness = await inspectRankedNeuralReadiness().catch(() => this.rankedReadiness);
      if (isStale()) return;
      const nextSig = `${nextReadiness.allReady}:${nextReadiness.readyIds.join(',')}:${nextReadiness.totalMissingBytes}`;
      this.rankedReadiness = nextReadiness;
      if (prevSig !== nextSig) this.render();
    } else if (next === 'tournament') {
      const prevSig = JSON.stringify(this.tournaments);
      const nextList = await onlineClient.listTournaments();
      if (isStale()) return;
      this.tournaments = nextList;
      if (prevSig !== JSON.stringify(nextList)) this.render();
    } else if (next === 'friend_hub') {
      const prevSig = JSON.stringify(this.publicFriendRooms);
      const nextList = await onlineClient.listPublicFriendRooms();
      if (isStale()) return;
      this.publicFriendRooms = nextList;
      if (prevSig !== JSON.stringify(nextList)) this.render();
    } else if (next === 'friends') {
      const prevSig = JSON.stringify(this.friendsList);
      await this.refreshFriendsData();
      if (isStale()) return;
      if (prevSig !== JSON.stringify(this.friendsList)) this.render();
    } else if (next === 'spectate') {
      const prevSig = JSON.stringify(this.spectateList);
      const nextList = await onlineClient.listSpectateMatches();
      if (isStale()) return;
      this.spectateList = nextList;
      if (prevSig !== JSON.stringify(nextList)) this.render();
    } else if (next === 'paipu') {
      const prevSig = JSON.stringify(this.paipuList);
      const nextList = await onlineClient.listMyPaipu();
      if (isStale()) return;
      this.paipuList = nextList;
      if (prevSig !== JSON.stringify(nextList)) this.render();
    } else if (next === 'rank') {
      const prevSig = JSON.stringify(this.leaderboardEntries);
      const lb = await onlineClient.getLeaderboard(this.leaderboardMode);
      if (isStale()) return;
      this.leaderboardEntries = lb.entries;
      if (prevSig !== JSON.stringify(lb.entries)) this.render();
    } else if (next === 'profile') {
      const uid = this.clientState.user?.id;
      if (uid) {
        this.profileStatsLoading = !this.profileStats;
        const nextStats = await onlineClient.getPlayerStats(uid, true);
        if (isStale()) return;
        this.profileStatsLoading = false;
        if (nextStats) {
          this.profileStats = nextStats;
          this.render();
        }
      }
    }
  }

  private showToast(text: string): void {
    this.toastText = text;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.toastText = '';
      this.container.querySelector('#ol-toast-bar')?.remove();
    }, 3600);
    const existing = this.container.querySelector<HTMLElement>('#ol-toast-bar');
    if (existing) {
      existing.textContent = text;
    } else {
      const shell = this.container.querySelector('.ol-shell');
      if (shell) {
        const div = document.createElement('div');
        div.id = 'ol-toast-bar';
        div.className = 'ol-toast';
        div.textContent = text;
        shell.appendChild(div);
      } else {
        this.render();
      }
    }
  }

  private patchLiveStatsDom(): void {
    const onlineEl = this.container.querySelector<HTMLElement>('#ol-online-cnt');
    const playEl = this.container.querySelector<HTMLElement>('#ol-playing-cnt');
    const dotEl = this.container.querySelector<HTMLElement>('#ol-conn-dot');
    if (onlineEl) onlineEl.textContent = String(this.clientState.onlineCount);
    if (playEl) playEl.textContent = String(this.clientState.playingCount);
    if (dotEl) dotEl.classList.toggle('is-on', this.clientState.connected);

    const qc = this.clientState.queueCounts;
    const totalQ = (qc.full ?? 0) + (qc.half ?? 0) + (qc.east ?? 0);
    const totalQEl = this.container.querySelector<HTMLElement>('#ol-total-qcnt');
    if (totalQEl) totalQEl.textContent = String(totalQ);
    this.container.querySelectorAll<HTMLElement>('[data-qcnt]').forEach((el) => {
      const len = el.dataset.qcnt as MatchLength;
      el.textContent = String(qc[len] ?? 0);
    });
  }

  private handleServerMsg(msg: ServerWsMessage): void {
    if (msg.type === 'queue_state') {
      const prevInQueue = this.queueState.inQueue;
      this.queueState = {
        inQueue: msg.inQueue,
        lengths: msg.lengths,
        joinedAt: msg.joinedAt,
        currentWindowR: msg.currentWindowR,
        tournamentId: msg.tournamentId,
      };
      if (!msg.inQueue) {
        this.readyCheck = null;
        this.aiFillOffer = null;
      }
      if (prevInQueue !== msg.inQueue) {
        this.render();
      } else {
        const winEl = this.container.querySelector<HTMLElement>('#ol-queue-window');
        if (winEl) {
          winEl.textContent = msg.currentWindowR ? `±${msg.currentWindowR}R 탐색` : '전체 레이팅 탐색';
        }
      }
      return;
    }

    if (msg.type === 'ready_check') {
      const prevAccepted =
        this.readyCheck?.proposalId === msg.proposalId ? this.readyCheck.myAccepted : false;
      if (!this.readyCheck || this.readyCheck.proposalId !== msg.proposalId) {
        playAudio.playCallPrompt(true);
      }
      this.readyCheck = {
        proposalId: msg.proposalId,
        matchLength: msg.matchLength,
        mode: msg.mode,
        expiresAt: msg.expiresAt,
        acceptedCount: msg.acceptedCount,
        totalHumans: msg.totalHumans,
        myAccepted: prevAccepted,
      };
      this.render();
      return;
    }

    if (msg.type === 'ai_fill_offer') {
      const prevAccepted =
        this.aiFillOffer?.proposalId === msg.proposalId ? this.aiFillOffer.myAccepted : false;
      if (!this.aiFillOffer || this.aiFillOffer.proposalId !== msg.proposalId) {
        playAudio.playCallPrompt(false);
      }
      this.aiFillOffer = {
        proposalId: msg.proposalId,
        matchLength: msg.matchLength,
        humanCount: msg.humanCount,
        aiCount: msg.aiCount,
        ratingScalePct: msg.ratingScalePct,
        expiresAt: msg.expiresAt,
        acceptedCount: msg.acceptedCount,
        myAccepted: prevAccepted,
      };
      this.render();
      return;
    }

    if (msg.type === 'match_found') {
      this.readyCheck = null;
      this.aiFillOffer = null;
      this.queueState = { inQueue: false, lengths: [] };
      this.currentFriendRoom = null;
      this.cb.onEnterOnlineMatch({
        matchId: msg.matchId,
        mode: msg.mode,
        matchLength: msg.matchLength,
      });
      return;
    }

    if (msg.type === 'friend_room_update') {
      const sameSceneAndRoom =
        this.scene === 'friend_room' &&
        JSON.stringify(this.currentFriendRoom) === JSON.stringify(msg.room);
      this.currentFriendRoom = msg.room;
      this.scene = 'friend_room';
      if (!sameSceneAndRoom) this.render();
      return;
    }

    if (msg.type === 'friend_invite') {
      this.friendInvites.unshift({
        fromNickname: msg.fromUser.nickname,
        roomCode: msg.roomCode,
        title: msg.title,
      });
      this.friendInvites = this.friendInvites.slice(0, 5);
      playAudio.playCallPrompt(false);
      this.render();
      return;
    }

    if (msg.type === 'friends_updated') {
      // Zero-load instant sync pushed over existing WS strictly when a friendship or guestbook event occurs!
      if (msg.reason === 'accepted' && msg.fromNickname) {
        this.showToast(`${msg.fromNickname}님이 친구 요청을 수락했어요!`);
        playAudio.playCallPrompt(false);
      } else if (msg.reason === 'request' && msg.fromNickname) {
        this.showToast(`${msg.fromNickname}님에게서 친구 요청이 왔어요!`);
        playAudio.playCallPrompt(false);
      } else if (msg.reason === 'guestbook' && msg.fromNickname) {
        this.showToast(`${msg.fromNickname}님이 내 방명록에 글을 남겼어요!`);
      }
      void this.refreshFriendsData().then(() => {
        if (this.scene === 'friends' || this.scene === 'home') {
          this.render();
        }
      });
      return;
    }

    if (msg.type === 'friend_presence') {
      const target = this.friendsList.find((f) => f.userId === msg.userId);
      if (target) {
        target.presence = msg.presence;
        target.activeMatchId = msg.activeMatchId ?? null;
        if (msg.activeMatchSummary !== undefined) {
          target.activeMatchSummary = msg.activeMatchSummary;
        }
        if (this.scene === 'friends') {
          this.render();
        }
      }
      return;
    }

    if (msg.type === 'error') {
      this.readyCheck = null;
      this.aiFillOffer = null;
      this.showToast(msg.message);
    }
  }

  private tickDynamicTimers(): void {
    const now = onlineClient.getServerNow();
    const qEl = this.container.querySelector<HTMLElement>('#ol-queue-elapsed');
    if (qEl && this.queueState.inQueue && this.queueState.joinedAt) {
      const sec = Math.max(0, Math.floor((now - this.queueState.joinedAt) / 1000));
      const mm = String(Math.floor(sec / 60)).padStart(2, '0');
      const ss = String(sec % 60).padStart(2, '0');
      qEl.textContent = `${mm}:${ss}`;
    }
    const rcEl = this.container.querySelector<HTMLElement>('#ol-rc-left');
    if (rcEl && this.readyCheck) {
      rcEl.textContent = `${Math.max(0, Math.ceil((this.readyCheck.expiresAt - now) / 1000))}초`;
    }
    const aiEl = this.container.querySelector<HTMLElement>('#ol-ai-left');
    if (aiEl && this.aiFillOffer) {
      aiEl.textContent = `${Math.max(0, Math.ceil((this.aiFillOffer.expiresAt - now) / 1000))}초`;
    }
    if (this.scene === 'spectate') {
      this.container.querySelectorAll<HTMLElement>('[data-spec-card]').forEach((card) => {
        const availAt = Number(card.dataset.specAvailableAt || 0);
        const startedAt = Number(card.dataset.specStartedAt || 0);
        const remSec = Math.max(0, Math.ceil((availAt - now) / 1000));
        const elapsedSec = Math.max(0, Math.floor((now - startedAt) / 1000));
        const fmtClock = (s: number) =>
          `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

        const elapsedEl = card.querySelector<HTMLElement>('[data-spec-elapsed]');
        if (elapsedEl) elapsedEl.textContent = fmtClock(elapsedSec);

        const pillEl = card.querySelector<HTMLElement>('[data-spec-pill]');
        const btnEl = card.querySelector<HTMLButtonElement>('[data-spec-id]');
        if (remSec > 0) {
          const clk = fmtClock(remSec);
          if (pillEl) {
            pillEl.classList.remove('is-ok');
            pillEl.textContent = `딜레이 대기 · ${clk} 남음`;
          }
          if (btnEl) {
            btnEl.disabled = true;
            btnEl.textContent = `${clk} 후 관전 가능`;
          }
        } else {
          if (pillEl) {
            pillEl.classList.add('is-ok');
            pillEl.textContent = '바로 관전 가능';
          }
          if (btnEl && btnEl.disabled) {
            btnEl.disabled = false;
            btnEl.textContent = '관전 입장';
          }
        }
      });
    }
  }

  private getLogoSrc(): string {
    const isLight = document.documentElement.dataset.theme === 'light';
    return isLight ? '/brand/jakyeon-logo-lightmode.png?v=2' : '/brand/jakyeon-logo-darkmode.png?v=2';
  }

  /** First-time entry gate: Discord OAuth2 Login + Instant Guest Start (NO email/password) */
  private renderAuthGateHtml(): string {
    const offlineBanner =
      this.serverReachable === false
        ? `<div class="mp-lobby-notice is-warn" style="margin-bottom:14px">
             <div>
               <strong>온라인 서버에 연결할 수 없어요</strong>
               <p>잠시 후 다시 확인해 주세요.</p>
             </div>
             <button type="button" class="mp-btn mp-btn-sm" id="ol-retry-health">다시 확인</button>
           </div>`
        : '';

    return `
      <div class="ol-auth-stage">
        <div class="ol-water-rings" aria-hidden="true">
          <span class="ow-ring r1"></span>
          <span class="ow-ring r2"></span>
          <span class="ow-ring r3"></span>
        </div>
        <div class="ol-auth-card">
          <div class="ol-auth-brand">
            <img src="${this.getLogoSrc()}" alt="작연 雀宴" class="ol-auth-logo" />
            <span class="ol-seal-tag">${esc(CURRENT_SEASON.fullLabelKo)} · 5+20초 단위전</span>
          </div>
          ${offlineBanner}

          <button type="button" class="mp-btn mp-btn-discord mp-btn-xl ol-discord-btn" id="ol-discord-login">
            ${renderRippleIcon('discord', 20)}
            <span>Discord로 로그인</span>
          </button>
          <p class="ol-auth-hint">
            ${
              this.discordEnabled
                ? 'PC · 모바일 · 웹 어디서나 Discord 계정으로 레이팅과 패보를 동기화해요.'
                : 'Discord OAuth 서버 키 설정 완료 시 즉시 사용할 수 있어요. 지금은 아래 닉네임으로 바로 시작해 보세요.'
            }
          </p>

          <div class="ol-auth-divider"><span>또는 닉네임으로 바로 시작</span></div>

          <div class="mp-form-stack">
            <label>사용할 닉네임 (2~12자)
              <input id="ol-guest-nick" class="mp-input" maxlength="12" placeholder="예: 치즈나베" />
            </label>
            <label>대국 음성 보이스
              <select id="ol-guest-voice" class="mp-select">
                ${CHARACTER_VOICES.map((v) => `<option value="${v.id}">${v.label}</option>`).join('')}
              </select>
            </label>
            ${renderProfileIconPickerHtml({
              idPrefix: 'ol-guest-avatar',
              selectedIconId: '',
              voiceId: CHARACTER_VOICES[0]?.id ?? 'zundamon',
              compact: true,
            })}
            <button type="button" class="mp-btn mp-btn-primary mp-btn-xl" id="ol-guest-start">
              온라인 로비 입장
            </button>
          </div>
          ${this.authError ? `<div class="mp-form-msg is-err" style="margin-top:10px">${esc(this.authError)}</div>` : ''}
          <div class="ol-auth-foot">
            <button type="button" class="mp-link-btn" id="ol-back-ai">← AI 대국 로비로 돌아가기</button>
          </div>
        </div>
      </div>
    `;
  }

  /** Home Scene: Pond-Ripple Medallion + Official Jakyeon Mark + 3 Calligraphy Ripple Mode Banners */
  private renderHomeSceneHtml(): string {
    const user = this.clientState.user!;
    const prog = computeTierProgress(user.rating, user.tierCode);
    const qc = this.clientState.queueCounts;
    const totalQueued = (qc.full ?? 0) + (qc.half ?? 0) + (qc.east ?? 0);
    const voiceObj = CHARACTER_VOICES.find((v) => v.id === user.avatarVoiceId) ?? CHARACTER_VOICES[0];

    return `
      <div class="ol-home-stage">
        <section class="ol-medallion-col">
          <div class="ol-medallion-stage" id="ol-center-crest" role="button" tabindex="0" title="작연 문장 · 눌러 수면 파동 울리기">
            <div class="ol-pond-ripples is-medallion" aria-hidden="true">
              <span class="opr-ring r1"></span>
              <span class="opr-ring r2"></span>
              <span class="opr-ring r3"></span>
            </div>
            <img src="/online/pond-medallion.png" alt="작연 수면 파동 엠블럼" class="ol-medallion-img" draggable="false" />
            <div class="ol-medallion-brand">
              <img src="${this.getLogoSrc()}" alt="작연 雀宴" class="ol-center-logo" draggable="false" />
            </div>
          </div>

          <div class="ol-season-plaque">
            <span class="osp-corner tl" aria-hidden="true"></span>
            <span class="osp-corner tr" aria-hidden="true"></span>
            <span class="osp-corner bl" aria-hidden="true"></span>
            <span class="osp-corner br" aria-hidden="true"></span>
            <div class="oss-head">
              <span class="ol-seal-tag">${esc(CURRENT_SEASON.fullLabelKo)}</span>
              <span class="oss-tier-badge" data-open-tier-ladder="1" data-tier-code="${esc(user.tierCode)}" title="클릭해 등급 기준표 보기" style="--tier-col:${prog.tier.accentColor}">${esc(prog.tier.labelKo)}</span>
              <b class="oss-rating">${user.rating} <small>R</small></b>
            </div>
            <div class="op-progress-bar is-ink"><span style="width:${prog.progressPct}%;background:linear-gradient(90deg, ${prog.tier.accentColor}, #f3ebd8)"></span></div>
            <div class="oss-meta">
              <span>${prog.nextTier ? `${prog.nextTier.labelKo}까지 <b>${prog.pointsToNext} R</b>` : '최고 경지 도달'}</span>
              <button type="button" class="ol-voice-chip" id="ol-cycle-voice" title="대국 음성 변경">
                ${renderRippleIcon('sound', 13)} 보이스 · ${esc(voiceObj.label)}
              </button>
            </div>
          </div>
        </section>

        <section class="ol-banners-col" aria-label="온라인 대전 모드">
          <button type="button" class="ol-ripple-banner ol-mode-card is-ranked" id="ol-btn-ranked">
            <span class="orb-corner tl" aria-hidden="true"></span>
            <span class="orb-corner br" aria-hidden="true"></span>
            <div class="orb-content">
              <img src="/online/title-ranked.png?v=3" alt="단위전" class="orb-title-img" draggable="false" />
              <div class="orb-meta">
                <span class="orb-kicker">5+20초 · 레이팅 단일 매칭 · 대기 <b id="ol-total-qcnt">${totalQueued}</b>명</span>
                <small>일장전(16국) 원칙 · 반장전 · 동풍전 · 2분 초과 AI 보충 동의</small>
              </div>
            </div>
            <span class="orb-enter">
              <span class="orb-ripples" aria-hidden="true">
                <span class="opr-ring r1"></span>
                <span class="opr-ring r2"></span>
                <span class="opr-ring r3"></span>
              </span>
              ${renderRippleIcon('play', 16)}
            </span>
          </button>

          <button type="button" class="ol-ripple-banner ol-mode-card is-tournament" id="ol-btn-tournament">
            <span class="orb-corner tl" aria-hidden="true"></span>
            <span class="orb-corner br" aria-hidden="true"></span>
            <div class="orb-content">
              <img src="/online/title-tournament.png?v=3" alt="대회전" class="orb-title-img" draggable="false" />
              <div class="orb-meta">
                <span class="orb-kicker">공식 · 커스텀 대회 · 코드 참가</span>
                <small>연속 3전 · 5전 최고 합계 · 실시간 대회 순위표</small>
              </div>
            </div>
            <span class="orb-enter">
              <span class="orb-ripples" aria-hidden="true">
                <span class="opr-ring r1"></span>
                <span class="opr-ring r2"></span>
                <span class="opr-ring r3"></span>
              </span>
              ${renderRippleIcon('play', 16)}
            </span>
          </button>

          <button type="button" class="ol-ripple-banner ol-mode-card is-friend" id="ol-btn-friend">
            <span class="orb-corner tl" aria-hidden="true"></span>
            <span class="orb-corner br" aria-hidden="true"></span>
            <div class="orb-content">
              <img src="/online/title-friend.png?v=3" alt="우인전" class="orb-title-img" draggable="false" />
              <div class="orb-meta">
                <span class="orb-kicker">6자리 방 코드 · 빈자리 AI 채우기</span>
                <small>대국 길이 · 시간제 · 관전 딜레이 자유 설정</small>
              </div>
            </div>
            <span class="orb-enter">
              <span class="orb-ripples" aria-hidden="true">
                <span class="opr-ring r1"></span>
                <span class="opr-ring r2"></span>
                <span class="opr-ring r3"></span>
              </span>
              ${renderRippleIcon('play', 16)}
            </span>
          </button>
        </section>
      </div>
    `;
  }

  /** Sub-Scenes rendered cleanly as full-stage transitions inside `.ol-scene-body` */
  private renderSubSceneHtml(): string {
    const user = this.clientState.user!;
    const prog = computeTierProgress(user.rating, user.tierCode);
    const qc = this.clientState.queueCounts;

    if (this.scene === 'ranked') {
      const lengthDefs: Array<{ id: MatchLength; name: string; sub: string; badge: string }> = [
        { id: 'full', name: '일장전 (16국)', sub: '공식 국표마작 표준 · 레이팅 100% 반영 (K=36)', badge: 'Default' },
        { id: 'half', name: '반장전 (8국)', sub: '25분대 템포 · 레이팅 42% 반영 (K=15 · 일장전 우대)', badge: '42%' },
        { id: 'east', name: '동풍전 (4국)', sub: '빠른 워밍업 · 레이팅 18% 반영 (K=6.5 · 다이아+ 10%)', badge: '18%' },
      ];
      return `
        <div class="ol-scene-card">
          <div class="ol-scene-hero is-ranked">
            <img src="/online/title-ranked.png" alt="단위전" class="osh-title-img" />
            <div class="osh-right">
              <div class="osh-tier-row">
                ${renderTierEmblemSvg(user.tierCode, 44)}
                <div>
                  <strong>${esc(prog.tier.labelKo)} · ${user.rating} R</strong>
                  <small>${esc(CURRENT_SEASON.fullLabelKo)} · 단일 레이팅 통합 매칭 · 5+20초</small>
                </div>
              </div>
            </div>
          </div>

          <p class="mp-sub" style="margin:0 0 12px">복수 길이를 동시에 체크해 대기할 수 있으며, 매칭 시 일장전(16국)이 최우선으로 성사됩니다. 2분 이상 대기 시 전원 동의 하에 고급 이상 딥러닝 AI 보충이 제안됩니다.</p>

          <div class="ol-compute-notice ${!this.rankedReadiness.allReady ? 'is-missing' : ''}">
            <div class="ocn-head">
              ${renderRippleIcon('shield', 16)}
              <strong>고급 AI 전체 설치 필수 · 로컬 분산 연산 안내</strong>
              <span class="mp-pill ${this.rankedReadiness.allReady ? 'is-ok' : ''}">
                ${
                  this.rankedReadiness.allReady
                    ? `고급 이상 ${this.rankedReadiness.totalRequired}/${this.rankedReadiness.totalRequired}종 모두 준비됨`
                    : `고급 이상 ${this.rankedReadiness.totalRequired - this.rankedReadiness.missingEntries.length}/${this.rankedReadiness.totalRequired}종 설치됨 (미설치 ${this.rankedReadiness.missingEntries.length}종)`
                }
              </span>
            </div>
            <p>
              단위전 AI 보충에는 초급·중급·전술형 봇을 절대 사용하지 않으며, <b>고급 이상 딥러닝 AI만 투입</b>됩니다.
              현재 서버 연산 자원 제약으로 인해 고급 AI 추론은 참가자의 기기(로컬 ONNX)에서 분산 수행되며, 추론 요청과 결과는 <b>공개키 암호화(RSA-OAEP · AES-GCM)</b>로 보호됩니다.
              단위전 참가를 위해서는 <b>고급 이상 딥러닝 모델 전부 설치</b>가 필요하며, 기기 연산 부담을 일부 함께 나누게 되는 점 양해 부탁드립니다.
            </p>
            ${
              !this.rankedReadiness.allReady
                ? `<div class="ocn-missing-list">미설치: ${this.rankedReadiness.missingEntries.map((m) => esc(m.shortName)).join(', ')}</div>
                   <div class="ocn-actions">
                    <button type="button" class="mp-btn mp-btn-primary mp-btn-sm" id="ol-batch-dl-models" ${this.batchDownloading ? 'disabled' : ''}>
                      ${this.batchDownloading ? esc(this.batchDownloadText || '다운로드 중…') : `미설치 고급 AI 전부 받기 (${(this.rankedReadiness.totalMissingBytes / 1e6).toFixed(0)} MB)`}
                    </button>
                    <button type="button" class="mp-btn mp-btn-sm" id="ol-go-install-models">모델 보관함</button>
                  </div>`
                : ''
            }
          </div>

          <div class="ol-len-grid">
            ${lengthDefs
              .map((ld) => {
                const checked = this.selectedLengths.has(ld.id);
                return `<label class="ol-len-card ${checked ? 'is-selected' : ''} ${ld.id === 'full' ? 'is-primary' : ''}">
                  <input type="checkbox" data-rank-len="${ld.id}" ${checked ? 'checked' : ''} />
                  <div class="olc-body">
                    <div class="olc-top"><strong>${ld.name}</strong><span class="mp-pill">${ld.badge}</span></div>
                    <small>${ld.sub}</small>
                    <div class="olc-q">현재 대기 <b data-qcnt="${ld.id}">${qc[ld.id] ?? 0}</b>명</div>
                  </div>
                </label>`;
              })
              .join('')}
          </div>

          <div class="ol-scene-actions">
            <button type="button" class="mp-btn" data-go-scene="home">← 로비로</button>
            <button type="button" class="mp-btn" data-go-scene="rules">${renderRippleIcon('shield', 14)} 규칙 · 레이팅 계산 안내</button>
            <button type="button" class="mp-btn mp-btn-primary mp-btn-lg" id="ol-start-ranked-queue" ${this.queueState.inQueue || !this.rankedReadiness.allReady ? 'disabled' : ''}>
              ${this.queueState.inQueue ? '매칭 대기 중…' : !this.rankedReadiness.allReady ? '고급 이상 모델 전부 설치 후 참가 가능' : '단위전 매칭 시작'}
            </button>
          </div>
        </div>
      `;
    }

    if (this.scene === 'rules') {
      const myTierCode = prog.tier.code;
      return `
        <div class="ol-scene-card ol-rules-scene">
          <div class="ol-scene-title-row">
            <div>
              <h3>${renderRippleIcon('shield', 18)} ${esc(CURRENT_SEASON.fullLabelKo)} 단위전 규칙 · 레이팅 상세 안내</h3>
              <p class="mp-sub" style="margin:4px 0 0">작연 온라인 단위전은 중국 국표마작(MCR · 8점 기화) 공식 표준점수(4·2·1·0)와 4인 Plackett-Luce 레이팅 시스템을 기반으로 공정하게 산정됩니다.</p>
            </div>
            <button type="button" class="mp-btn mp-btn-primary mp-btn-sm" data-go-scene="ranked">단위전 매칭하러 가기</button>
          </div>

          <div class="ol-rules-grid">
            <section class="ol-rule-card">
              <h4>1. 대국 기본 규칙 · 5+20초 시간제</h4>
              <ul class="ol-rule-list">
                <li><b>규칙 기준</b>: 중국 국표마작(MCR) 공식 81역 · 최소 8점 기화 · 화패 보너스 적용.</li>
                <li><b>기본 시간제</b>: <b>5초 + 20초 뱅크</b> (매 턴 5초 무료, 초과 시 뱅크 차감 · 매 국 시작 시 20초 전액 리필).</li>
                <li><b>후로 · 화료 판단</b>: 치·퐁·깡·론 응답에도 동일한 5+20초 규칙이 적용되며, 내 차례일 때만 손패 우측 상단에 타이머가 표시됩니다.</li>
                <li><b>온라인 기본 시점</b>: 온라인 대국 및 관전은 <b>3D 탁자</b>가 기본 시점으로 적용됩니다 (설정에서 2D 전환 가능).</li>
                <li><b>관전 고스팅 방지</b>: 단위전·대회전 관전은 <b>7분(420초) 딜레이</b> 송출이 기본 적용됩니다.</li>
              </ul>
            </section>

            <section class="ol-rule-card">
              <h4>2. 번개맨(연결 끊김) 보호 · 이탈 패널티</h4>
              <ul class="ol-rule-list">
                <li><b>8초 재접속 유예</b>: 네트워크가 끊겨도 8초간 턴을 기다린 뒤 보호 모드로 전환됩니다.</li>
                <li><b>번개맨 자동 보호</b>: 끊긴 동안 8점 이상 화료 기회가 오면 <b>자동 화료</b>하고, 그 외에는 <b>1.2초 빠른 쯔모기리</b>로 타가 대기를 최소화합니다.</li>
                <li><b>즉시 복귀</b>: 로비 상단 복귀 배너로 언제든 진행 중인 대국에 바로 돌아올 수 있습니다.</li>
                <li><b>자리비움 대행</b>: 2회 연속 타임아웃 시 자리비움 대행 모드로 전환되며, <b>복귀하기</b> 버튼으로 즉시 해제됩니다.</li>
                <li><b>고의 이탈 패널티</b>: 장시간 미복귀·탈주 확정 시 이탈자 단독 <b>-15 R</b> 차감 및 매칭 쿨다운이 적용됩니다.</li>
              </ul>
            </section>
          </div>

          <section class="ol-rule-card is-wide">
            <h4>3. 공식 4·2·1·0 표준점수(MP) &amp; Plackett-Luce 레이팅 변동 공식</h4>
            <div class="ol-formula-box">
              <div class="ofb-line"><code>ΔR = 반올림( K_길이 × 배치배수 × AI보충배수 × (실제 MP - 기대 MP) / 2.25 + 점수차 보너스 )</code></div>
              <small>시작 레이팅 <b>${INITIAL_RATING} R (실버 II)</b> · 하한 800 R · 첫 10판 배치 부스트 <b>1.4×</b> 적용</small>
            </div>
            <div class="ol-rule-subgrid">
              <div>
                <strong>국표 공식 순위점수 (MP)</strong>
                <p>대국 종료 최종 점수 순위에 따라 <b>1위 4 / 2위 2 / 3위 1 / 4위 0 MP</b>를 부여합니다 (동점 시 해당 순위 MP를 균등 분배, 4인 합계 항상 7.0 · 평균 1.75).</p>
              </div>
              <div>
                <strong>상대 레이팅 보정 (Plackett-Luce)</strong>
                <p>4명의 현재 레이팅 차이를 바탕으로 24가지(4!) 순위 확률을 정밀 계산해 <b>기대 순위점수 E(MP)</b>를 산출합니다. 강한 상대를 이기면 더 크게 오르고, 약한 상대에게 지면 더 크게 내려갑니다.</p>
              </div>
              <div>
                <strong>마작 점수차 보너스 (제로섬)</strong>
                <p>순위 외에도 4인 평균 대비 최종 마작 점수 차이를 <code>±3 R × 길이배율</code> 한도 내에서 추가 반영합니다 (동일 레이팅 4인 일장전 기준: <b>1위 약 +36 R · 2위 +4 R · 3위 -12 R · 4위 -28 R</b>).</p>
              </div>
            </div>
          </section>

          <div class="ol-rules-grid">
            <section class="ol-rule-card">
              <h4>4. 대국 길이별 레이팅 반영률</h4>
              <table class="ol-rule-table">
                <thead>
                  <tr><th>대국 길이</th><th>국수</th><th>비중 (K)</th><th>비고</th></tr>
                </thead>
                <tbody>
                  <tr class="is-highlight">
                    <td><b>일장전</b> <span class="mp-pill">Default</span></td>
                    <td>16국</td>
                    <td><b>100%</b> (K=36)</td>
                    <td>국표 공식 표준 · 최우선 매칭</td>
                  </tr>
                  <tr>
                    <td><b>반장전</b></td>
                    <td>8국</td>
                    <td><b>42%</b> (K=15)</td>
                    <td>일장전 가치 보존 (50% 미만)</td>
                  </tr>
                  <tr>
                    <td><b>동풍전</b></td>
                    <td>4국</td>
                    <td><b>18%</b> (K=6.5)</td>
                    <td>다이아 III 이상 <b>10%</b> (K=3.6)</td>
                  </tr>
                </tbody>
              </table>
            </section>

            <section class="ol-rule-card">
              <h4>5. 2분 초과 고급 AI 보충 규칙</h4>
              <table class="ol-rule-table">
                <thead>
                  <tr><th>구성 (인간 + AI)</th><th>변동폭 배율</th><th>적용 조건</th></tr>
                </thead>
                <tbody>
                  <tr><td>인간 4명</td><td><b>100%</b></td><td>기본 단위전 (제한 없음)</td></tr>
                  <tr><td>인간 3명 + 고급 AI 1</td><td><b>70%</b></td><td rowspan="3">2분 대기 초과 · 전원 동의<br/>고급 이상 딥러닝 AI만 투입<br/><b>${AI_FILL_RATING_CAP} R</b> 이상 상승 상한</td></tr>
                  <tr><td>인간 2명 + 고급 AI 2</td><td><b>45%</b></td></tr>
                  <tr><td>인간 1명 + 고급 AI 3</td><td><b>25%</b></td></tr>
                </tbody>
              </table>
              <p class="mp-sub" style="margin:8px 0 0">초급·중급·전술형 봇은 단위전에 절대 투입되지 않으며, AI 보충 시 테이블 평균 레이팅에 맞춰 <b>9,240국 벤치마크 검증 딥러닝 AI(1420~1970 R)</b>가 자동 배정되고 각 AI의 강함이 레이팅 산정에 반영됩니다. 또한 AI 보충 대국에서는 ${AI_FILL_RATING_CAP} R(플래티넘 III)을 초과하는 레이팅 상승이 제한됩니다.</p>
            </section>
          </div>

          <section class="ol-rule-card is-wide">
            <div class="ol-rule-sec-head">
              <h4>6. 등급 기준표 &amp; 강등 완충 시스템</h4>
              <span class="mp-pill">승급 즉시 반영 · 강등 50R 완충 (마스터 60R · 연주 80R)</span>
            </div>
            <p class="mp-sub" style="margin:0 0 10px">승급 기준 레이팅에 도달하면 즉시 승급하며, 승급 직후 1~2판 패배로 바로 떨어지지 않도록 <b>50 R(마스터 60 R · 연주 80 R) 강등 보호 구간</b>이 적용됩니다. 또한 등급이 오를수록 온라인 로비 연못에 떠다니는 <b>유등(灯籠)</b>이 브론즈 4개에서 연주 10개까지 하나씩 늘어납니다.</p>
            <div class="ol-tier-grid">
              ${TIER_LADDER.slice()
                .reverse()
                .map((t) => {
                  const isMine = t.code === myTierCode;
                  const demoteTxt = t.demoteBelow < 0 ? '강등 없음' : `${t.demoteBelow} R 미만 시 강등`;
                  const lanternCnt = TIER_GROUP_LANTERN_COUNTS[t.group] ?? 4;
                  return `<div class="ol-tier-row-card ${isMine ? 'is-mine' : ''}">
                    <div class="otrc-emblem">${renderTierEmblemSvg(t.code, 34)}</div>
                    <div class="otrc-body">
                      <div class="otrc-top">
                        <strong style="color:${t.accentColor}">${esc(t.labelKo)}</strong>
                        ${isMine ? '<span class="mp-pill is-ok">내 등급</span>' : ''}
                      </div>
                      <div class="otrc-meta">
                        <span>승급 <b>${t.minRating === 0 ? '시작' : `${t.minRating} R+`}</b> · 유등 ${lanternCnt}개</span>
                        <small>${demoteTxt}</small>
                      </div>
                    </div>
                  </div>`;
                })
                .join('')}
            </div>
          </section>

          <div class="ol-scene-actions">
            <button type="button" class="mp-btn" data-go-scene="home">← 온라인 로비로</button>
            <button type="button" class="mp-btn mp-btn-primary" data-go-scene="ranked">단위전 시작하기</button>
          </div>
        </div>
      `;
    }

    if (this.scene === 'tournament') {
      const selT = this.tournaments.find((t) => t.id === this.selectedTournamentId) ?? null;
      return `
        <div class="ol-scene-card">
          <div class="ol-scene-hero is-tournament">
            <img src="/online/title-tournament.png" alt="대회전" class="osh-title-img" />
            <div class="osh-actions">
              <button type="button" class="mp-btn mp-btn-primary" id="ol-go-create-tournament">새 대회 개설하기</button>
            </div>
          </div>

          <div class="of-add-row" style="margin-bottom:14px">
            <input id="ol-t-code" class="mp-input" placeholder="대회 코드 입력 (예: T8K2Q9)" />
            <button type="button" class="mp-btn mp-btn-primary mp-btn-sm" id="ol-t-join-code">코드로 참가</button>
          </div>

          <div class="os-list">
            ${
              this.tournaments.length === 0
                ? '<div class="mp-empty-box">개설된 대회가 아직 없어요. 우측 상단의 <b>새 대회 개설하기</b>로 첫 대회를 열어 보세요.</div>'
                : this.tournaments
                    .map((t) => {
                      const statusPill =
                        t.status === 'upcoming'
                          ? '<span class="mp-pill">시작 예정</span>'
                          : t.status === 'ended'
                            ? '<span class="mp-pill">종료</span>'
                            : '<span class="mp-pill is-ok">진행 중</span>';
                      const timerTxt =
                        t.timeBaseSec > 0 || t.timeBankSec > 0
                          ? `${t.timeBaseSec}+${t.timeBankSec}초`
                          : '무제한';
                      return `<div class="os-card">
                        <div class="os-top">
                          <strong>${esc(t.title)}</strong>
                          <span class="mp-pill">${MATCH_LENGTH_LABELS[t.matchLength]} · ${timerTxt} · 코드 ${esc(t.joinCode)}</span>
                        </div>
                        <div class="mp-sub">주최 ${esc(t.hostNickname)} · 참가자 ${t.participantCount}명 · 대기 ${t.queuedCount}명 ${statusPill}</div>
                        <div class="mp-sub">일정: ${fmtDate(t.startsAt)} ~ ${fmtDate(t.endsAt)}</div>
                        <div class="os-foot">
                          <button type="button" class="mp-btn mp-btn-xs" data-t-standings="${esc(t.id)}">순위표 보기</button>
                          ${
                            t.joined
                              ? `<button type="button" class="mp-btn mp-btn-primary mp-btn-sm" data-t-queue="${esc(t.id)}" ${t.status !== 'open' ? 'disabled' : ''}>${t.status === 'upcoming' ? '시작 대기 중' : t.status === 'ended' ? '대회 종료' : '대회 매칭 시작'}</button>`
                              : `<button type="button" class="mp-btn mp-btn-sm" data-t-join-id="${esc(t.joinCode)}" ${t.status === 'ended' ? 'disabled' : ''}>참가 신청</button>`
                          }
                        </div>
                      </div>`;
                    })
                    .join('')
            }
          </div>

          ${
            selT
              ? `<div class="ol-standings-box">
                  <h4>${esc(selT.title)} 실시간 순위표</h4>
                  ${
                    this.selectedTournamentStandings.length === 0
                      ? '<div class="mp-sub">아직 기록이 없어요.</div>'
                      : this.selectedTournamentStandings
                          .map((r) => {
                            const isMpRule =
                              selT.scoringRule === 'mcr_official' ||
                              selT.scoringRule === 'mcr_best_3_consec' ||
                              selT.scoringRule === 'mcr_best_5_consec';
                            const scoreDisp = isMpRule
                              ? `<b class="olb-rating">${Number(r.bestMp ?? 0).toFixed(1)} MP</b> <small class="olb-meta">(${r.bestScore >= 0 ? `+${r.bestScore}` : r.bestScore}점)</small>`
                              : `<b class="olb-rating">${r.bestScore >= 0 ? `+${r.bestScore}` : r.bestScore}점</b>`;
                            return `<div class="olb-row">
                              <span class="olb-rank">${r.rank}</span>
                              <div class="olb-name"><b>${esc(r.nickname)}</b> <small>#${esc(r.nicknameTag)}</small></div>
                              ${scoreDisp}
                              <small>${r.gamesPlayed}전</small>
                            </div>`;
                          })
                          .join('')
                  }
                </div>`
              : ''
          }
        </div>
      `;
    }

    if (this.scene === 'tournament_create') {
      const nowMs = Date.now();
      const defaultEndMs = nowMs + 7 * 24 * 3600_000;
      const lenOptions: Array<[MatchLength, string]> = [
        ['full', '일장전 (16국)'],
        ['half', '반장전 (8국)'],
        ['east', '동풍전 (4국)'],
        ['one_round', '일국전 (1국)'],
      ];
      const timeOptions: Array<[string, string]> = [
        ['3:5', '3+5초'],
        ['5:10', '5+10초'],
        ['5:20', '5+20초 (단위전 표준)'],
        ['10:20', '10+20초'],
        ['20:0', '20+0초'],
        ['60:0', '60+0초'],
        ['0:60', '0+60초'],
      ];
      return `
        <div class="ol-scene-card ol-tc-scene">
          <div class="ol-scene-title-row">
            <h3>새 대회 개설</h3>
            <span class="mp-pill">국표마작(MCR) · 커스텀 대회</span>
          </div>

          <section class="ol-tc-section">
            <h4 class="ol-tc-sec-title">대회 정보</h4>
            <div class="mp-form-stack">
              <label>대회 이름 (최대 40자)
                <input id="ol-tc-title" class="mp-input" maxlength="40" placeholder="예: 시즌 0 주말 국표 마작 대회" />
              </label>
              <label>대회 설명 (선택)
                <textarea id="ol-tc-desc" class="mp-textarea" rows="2" maxlength="250" placeholder="대회 안내나 규칙 메모를 적어 주세요."></textarea>
              </label>
              ${renderDateTimeRangePickerHtml({
                idPrefix: 'ol-tc-dr',
                initialStartsAt: nowMs,
                initialEndsAt: defaultEndMs,
              })}
              <div class="ol-tc-toggle-row">
                <div class="ott-copy">
                  <b>대회 리스트에 공개</b>
                  <small>끄면 6자리 대회 코드를 아는 참가자만 입장할 수 있는 비공개 대회로 열립니다.</small>
                </div>
                <label class="mta-sw-pill"><input type="checkbox" id="ol-tc-public" checked /><i></i></label>
              </div>
              <div class="ol-tc-toggle-row">
                <div class="ott-copy">
                  <b>자동 매칭</b>
                  <small>켜면 참가자들이 대회 매칭 대기열로 자동 편성돼 바로 대국을 시작할 수 있어요.</small>
                </div>
                <label class="mta-sw-pill"><input type="checkbox" id="ol-tc-automatch" checked /><i></i></label>
              </div>
              <label>순위 방식
                <select id="ol-tc-rule" class="mp-select">
                  <option value="mcr_official" selected>국표 공식 4·2·1·0 순위점 합계 (추천)</option>
                  <option value="mcr_best_3_consec">연속 3전 공식 4·2·1·0 합계</option>
                  <option value="mcr_best_5_consec">연속 5전 공식 4·2·1·0 합계</option>
                  <option value="best_3_consec">연속 3전 원점수 최고 합계</option>
                  <option value="best_5_consec">연속 5전 원점수 최고 합계</option>
                  <option value="total">전체 누적 원점수</option>
                  <option value="none">없음 (순위 미집계)</option>
                </select>
              </label>
            </div>
          </section>

          <section class="ol-tc-section">
            <h4 class="ol-tc-sec-title">대회 규칙</h4>
            <div class="mp-form-stack">
              <div class="ol-tc-tile-field">
                <span class="otc-lbl">대국 수 (대국 길이)</span>
                <input type="hidden" id="ol-tc-len" value="full" />
                <div class="ol-tc-tile-grid" data-tile-target="#ol-tc-len">
                  ${lenOptions
                    .map(
                      ([val, lbl]) =>
                        `<button type="button" class="ol-tc-tile-btn ${val === 'full' ? 'is-active' : ''}" data-tile-val="${val}">${lbl}</button>`,
                    )
                    .join('')}
                </div>
              </div>

              <div class="ol-tc-tile-field">
                <span class="otc-lbl">장고 시간 (시간제)</span>
                <input type="hidden" id="ol-tc-time" value="5:20" />
                <div class="ol-tc-tile-grid is-time" data-tile-target="#ol-tc-time">
                  ${timeOptions
                    .map(
                      ([val, lbl]) =>
                        `<button type="button" class="ol-tc-tile-btn ${val === '5:20' ? 'is-active' : ''}" data-tile-val="${val}">${lbl}</button>`,
                    )
                    .join('')}
                </div>
              </div>

              <div class="mp-form-row">
                <label>관전 딜레이
                  <select id="ol-tc-delay" class="mp-select">
                    <option value="420" selected>7분 딜레이</option>
                    <option value="600">10분 딜레이</option>
                    <option value="180">3분 딜레이</option>
                    <option value="0">실시간</option>
                  </select>
                </label>
                <div class="ol-tc-toggle-row is-compact">
                  <div class="ott-copy">
                    <b>스탬프</b>
                    <small>대국 중 이모티콘 스탬프 허용</small>
                  </div>
                  <label class="mta-sw-pill"><input type="checkbox" id="ol-tc-stamps" checked /><i></i></label>
                </div>
              </div>
            </div>
          </section>

          <section class="ol-tc-section">
            <div class="ol-tc-toggle-row is-head">
              <div class="ott-copy">
                <b>설정 더 보기</b>
                <small>참가자 등급 제한 · 참가자별 최대 대국 수 제한</small>
              </div>
              <label class="mta-sw-pill"><input type="checkbox" id="ol-tc-more-toggle" /><i></i></label>
            </div>
            <div class="ol-tc-more-body hidden" id="ol-tc-more-body">
              <div class="ol-tc-tier-range">
                <span class="otc-lbl">참가자 등급 제한</span>
                <div class="otc-tier-row">
                  <select id="ol-tc-min-tier" class="mp-select">
                    ${TIER_LADDER.map((t) => `<option value="${t.code}" ${t.code === 'bronze_3' ? 'selected' : ''}>${esc(t.labelKo)}</option>`).join('')}
                  </select>
                  <span class="otc-dash">—</span>
                  <select id="ol-tc-max-tier" class="mp-select">
                    ${TIER_LADDER.map((t) => `<option value="${t.code}" ${t.code === 'grandmaster' ? 'selected' : ''}>${esc(t.labelKo)}</option>`).join('')}
                  </select>
                </div>
              </div>
              <label>대국 수 제한 <small class="mp-sub">(0 입력 시 무제한)</small>
                <input id="ol-tc-max-games" type="number" min="0" max="200" step="1" value="0" class="mp-input" style="max-width:160px" />
              </label>
            </div>
          </section>

          <label class="ol-tc-pledge">
            <input type="checkbox" id="ol-tc-pledge" />
            <span>해당 대회를 도박 및 불법적인 행위에 이용하지 않음을 약속합니다.</span>
          </label>

          <div class="ol-scene-actions" style="margin-top:8px">
            <button type="button" class="mp-btn" data-go-scene="tournament">취소 · 대회 목록</button>
            <button type="button" class="mp-btn mp-btn-primary mp-btn-lg" id="ol-tc-submit" disabled>대회 개설 완료</button>
          </div>
        </div>
      `;
    }

    if (this.scene === 'friend_hub') {
      return `
        <div class="ol-scene-card">
          <div class="ol-scene-hero is-friend">
            <img src="/online/title-friend.png" alt="우인전" class="osh-title-img" />
            <div class="of-add-row" style="max-width:340px">
              <input id="ol-fr-join-code" class="mp-input" maxlength="8" placeholder="6자리 방 코드 (예: A7K9Q2)" />
              <button type="button" class="mp-btn mp-btn-primary mp-btn-sm" id="ol-fr-join-btn">입장</button>
            </div>
          </div>

          <div class="ol-two-col">
            <div class="ol-sub-box">
              <h4>새 우인전 방 만들기</h4>
              <div class="mp-form-stack">
                <label>방 제목
                  <input id="ol-fr-title" class="mp-input" maxlength="28" value="${esc(user.nickname)}의 우인전" />
                </label>
                <div class="mp-form-row">
                  <label>대국 길이
                    <select id="ol-fr-len" class="mp-select">
                      <option value="full" selected>일장전 (16국)</option>
                      <option value="half">반장전 (8국)</option>
                      <option value="east">동풍전 (4국)</option>
                      <option value="one_round">일국전 (1국)</option>
                    </select>
                  </label>
                  <label>시간제
                    <select id="ol-fr-time" class="mp-select">
                      <option value="3:5">3+5초</option>
                      <option value="5:10">5+10초</option>
                      <option value="5:20" selected>5+20초 (단위전 표준)</option>
                      <option value="10:20">10+20초</option>
                      <option value="20:0">20+0초</option>
                      <option value="60:0">60+0초</option>
                      <option value="0:60">0+60초</option>
                      <option value="0:0">무제한</option>
                    </select>
                  </label>
                </div>
                <div class="mp-form-row">
                  <label>관전 딜레이
                    <select id="ol-fr-delay" class="mp-select">
                      <option value="420" selected>7분 딜레이 (기본)</option>
                      <option value="600">10분 딜레이</option>
                      <option value="180">3분 딜레이</option>
                      <option value="0">실시간 (딜레이 없음)</option>
                    </select>
                  </label>
                  <div style="display:flex;flex-direction:column;gap:6px;justify-content:flex-end">
                    <label class="mp-toggle">
                      <input type="checkbox" id="ol-fr-shuffle" checked />
                      <span>자리 랜덤 섞기 (기본)</span>
                    </label>
                    <label class="mp-toggle">
                      <input type="checkbox" id="ol-fr-public" checked />
                      <span>공개 방 목록에 표시</span>
                    </label>
                  </div>
                </div>
                <button type="button" class="mp-btn mp-btn-primary" id="ol-fr-create-btn">우인전 방 만들기</button>
              </div>
            </div>

            <div class="ol-sub-box">
              <h4>열려 있는 공개 우인전 (${this.publicFriendRooms.length})</h4>
              ${
                this.publicFriendRooms.length === 0
                  ? '<div class="mp-empty-box">현재 공개 대기 중인 우인전 방이 없어요.</div>'
                  : `<div class="os-list">${this.publicFriendRooms
                      .map((rm) => {
                        const occupied = rm.seats.filter((s) => s.kind !== 'empty').length;
                        return `<div class="os-card">
                          <div class="os-top">
                            <strong>${esc(rm.title)}</strong>
                            <span class="mp-pill">${MATCH_LENGTH_LABELS[rm.matchLength]} · ${occupied}/4명</span>
                          </div>
                          <div class="os-foot">
                            <small>코드 <code>${esc(rm.roomCode)}</code> · ${rm.timeBaseSec > 0 || rm.timeBankSec > 0 ? `${rm.timeBaseSec}+${rm.timeBankSec}초` : '무제한'}</small>
                            <button type="button" class="mp-btn mp-btn-primary mp-btn-xs" data-fr-quick-join="${esc(rm.roomCode)}">입장</button>
                          </div>
                        </div>`;
                      })
                      .join('')}</div>`
              }
            </div>
          </div>
        </div>
      `;
    }

    if (this.scene === 'friend_room' && this.currentFriendRoom) {
      const rm = this.currentFriendRoom;
      const isHost = rm.hostUserId === user.id;
      const mySeat = rm.seats.find((s) => s.kind === 'human' && s.userId === user.id);
      const seatLabels = ['1번 자리', '2번 자리', '3번 자리', '4번 자리'];
      const timerDisp =
        rm.timeBaseSec > 0 || rm.timeBankSec > 0
          ? `${rm.timeBaseSec}+${rm.timeBankSec}초`
          : '무제한';
      const delayDisp =
        rm.spectateDelaySec > 0 ? `${Math.round(rm.spectateDelaySec / 60)}분 딜레이` : '실시간';
      const occupiedCount = rm.seats.filter((s) => s.kind !== 'empty').length;

      return `
        <div class="ol-scene-card ol-fr-room-scene">
          <div class="ofr-stage-grid">
            <section class="ofr-seats-col">
              <div class="ofr-col-head">
                <div>
                  <h3 class="ofr-room-title">${esc(rm.title)}</h3>
                  <small class="mp-sub">참가 좌석 <b>${occupiedCount} / 4</b> · ${rm.shuffleSeats ? '시작 시 자리 랜덤 배정' : '현재 좌석 순서 유지'}</small>
                </div>
                <span class="mp-pill ${occupiedCount === 4 ? 'is-ok' : ''}">${occupiedCount === 4 ? '4인 준비 가능' : `${4 - occupiedCount}석 빈자리`}</span>
              </div>

              <div class="ofr-seat-stack">
                ${(() => {
                  const readySet = new Set(this.rankedReadiness.readyIds);
                  const defaultAiId =
                    CALIBRATED_AI_MODELS.find((m) => m.isNeural && readySet.has(m.modelId))?.modelId ??
                    'builtin-tactical';
                  const renderAiOptionsHtml = (selectedId: string): string => {
                    const groups: Array<{ label: string; tier: '최상급' | '고급' | '연습' }> = [
                      { label: '최상급 딥러닝 AI (1950~1970 R)', tier: '최상급' },
                      { label: '고급 딥러닝 AI (1420~1680 R)', tier: '고급' },
                      { label: '연습 봇 (1050~1180 R)', tier: '연습' },
                    ];
                    return groups
                      .map((g) => {
                        const opts = CALIBRATED_AI_MODELS.filter((m) => m.tierLabel === g.tier)
                          .map((m) => {
                            const installed = !m.isNeural || readySet.has(m.modelId);
                            const sel = m.modelId === selectedId ? ' selected' : '';
                            const dis = !installed ? ' disabled' : '';
                            const suffix = installed ? '' : ' · 미설치';
                            return `<option value="${esc(m.modelId)}"${sel}${dis}>${esc(m.shortName)} (${m.calibratedRating}R${suffix})</option>`;
                          })
                          .join('');
                        return `<optgroup label="${esc(g.label)}">${opts}</optgroup>`;
                      })
                      .join('');
                  };

                  return rm.seats
                    .map((s) => {
                      const numBadge = `<div class="ofr-seat-num"><span>${s.slot + 1}</span><small>${seatLabels[s.slot]}</small></div>`;
                      if (s.kind === 'empty') {
                        return `<div class="ofr-seat-card is-empty">
                          ${numBadge}
                          <div class="ofr-seat-main">
                            <strong class="ofr-empty-lbl">빈 자리</strong>
                            <small class="mp-sub">친구 초대 코드로 입장하거나 원하는 AI 모델을 배치할 수 있어요</small>
                          </div>
                          ${
                            isHost
                              ? `<div class="ofr-seat-actions ofr-ai-picker-row">
                                  <select class="mp-select ofr-ai-select" data-fr-ai-sel="${s.slot}" aria-label="${seatLabels[s.slot]} AI 모델 선택">
                                    ${renderAiOptionsHtml(defaultAiId)}
                                  </select>
                                  <button type="button" class="mp-btn mp-btn-primary mp-btn-sm" data-fr-add-ai="${s.slot}">+ 배치</button>
                                </div>`
                              : `<span class="mp-pill">대기 중</span>`
                          }
                        </div>`;
                      }
                      if (s.kind === 'ai') {
                        const aiMeta = getCalibratedAiMeta(s.aiModelId);
                        const aiRating = s.rating ?? aiMeta?.calibratedRating ?? INITIAL_RATING;
                        const aiTierCode = s.tierCode ?? tierForRatingRaw(aiRating).code;
                        const aiTier = getTierByCode(aiTierCode);
                        return `<div class="ofr-seat-card is-ai">
                          ${numBadge}
                          <div class="ofr-seat-emblem">${renderTierEmblemSvg(aiTierCode, 44)}</div>
                          <div class="ofr-seat-main">
                            <div class="ofr-name-line">
                              <strong>${esc(s.nickname)}</strong>
                              <span class="mp-pill">${esc(aiMeta?.tierLabel ?? 'AI')} · AI</span>
                            </div>
                            <small class="mp-sub">${esc(aiTier.labelKo)} · ${aiRating} R · 자동 준비 완료</small>
                          </div>
                          <div class="ofr-seat-actions ofr-ai-picker-row">
                            ${
                              isHost
                                ? `<select class="mp-select ofr-ai-select" data-fr-swap-ai="${s.slot}" aria-label="${seatLabels[s.slot]} AI 모델 변경">
                                     ${renderAiOptionsHtml(s.aiModelId ?? defaultAiId)}
                                   </select>
                                   <button type="button" class="mp-btn mp-btn-sm" data-fr-rem-ai="${s.slot}">비우기</button>`
                                : '<span class="mp-pill is-ok">준비 완료</span>'
                            }
                          </div>
                        </div>`;
                      }
                      const tierInfo = s.tierCode ? getTierByCode(s.tierCode) : null;
                      return `<div class="ofr-seat-card is-human ${s.userId === user.id ? 'is-self' : ''}">
                        ${numBadge}
                        <div class="ofr-seat-emblem">${renderTierEmblemSvg(s.tierCode, 44)}</div>
                        <div class="ofr-seat-main">
                          <div class="ofr-name-line">
                            <strong>${esc(s.nickname)}</strong>
                            ${s.userId === rm.hostUserId ? '<span class="mp-pill is-host">방장</span>' : ''}
                            ${s.userId === user.id ? '<span class="mp-pill">나</span>' : ''}
                          </div>
                          <small class="mp-sub">${tierInfo ? `${esc(tierInfo.labelKo)} · ` : ''}${s.rating ?? 1500} R</small>
                        </div>
                        <div class="ofr-seat-actions">
                          <span class="ofr-ready-badge ${s.ready ? 'is-ok' : ''}">${s.ready ? '준비 완료' : '대기 중'}</span>
                          ${isHost && s.userId !== user.id ? `<button type="button" class="mp-btn mp-btn-xs" data-fr-kick="${s.slot}">내보내기</button>` : ''}
                        </div>
                      </div>`;
                    })
                    .join('');
                })()}
              </div>
            </section>

            <aside class="ofr-side-col">
              <div class="ofr-code-hero">
                <span class="ofr-code-kicker">방 코드 · ROOM CODE</span>
                <div class="ofr-code-display" id="ol-fr-code-text" title="클릭해 방 코드 복사">${esc(rm.roomCode)}</div>
                <div class="ofr-code-btns">
                  <button type="button" class="mp-btn mp-btn-sm" id="ol-fr-copy-code">${renderRippleIcon('copy', 14)} 코드 복사</button>
                  <button type="button" class="mp-btn mp-btn-primary mp-btn-sm" id="ol-fr-copy-link">${renderRippleIcon('copy', 14)} 초대 링크</button>
                </div>
              </div>

              <div class="ofr-rules-panel">
                <div class="ofr-rules-head">대국 규칙</div>
                <dl class="ofr-rules-dl">
                  <div><dt>대국 길이</dt><dd>${MATCH_LENGTH_LABELS[rm.matchLength]}</dd></div>
                  <div><dt>시간제</dt><dd>${timerDisp}</dd></div>
                  <div><dt>관전 설정</dt><dd>${rm.allowSpectators ? delayDisp : '관전 비허용'}</dd></div>
                  <div><dt>공개 여부</dt><dd>${rm.isPublic ? '공개 방' : '코드 전용 비공개'}</dd></div>
                  <div><dt>자리 배정</dt><dd>${rm.shuffleSeats ? '시작 시 랜덤 섞기' : '좌석 번호 고정'}</dd></div>
                </dl>
              </div>

              <div class="ofr-side-actions">
                ${
                  isHost
                    ? `<button type="button" class="mp-btn mp-btn-primary mp-btn-xl ofr-start-btn" id="ol-fr-start">대국 시작</button>`
                    : `<button type="button" class="mp-btn mp-btn-primary mp-btn-xl ofr-start-btn" id="ol-fr-ready">${mySeat?.ready ? '준비 취소' : '준비 완료'}</button>`
                }
                <div class="ofr-sub-actions">
                  <button type="button" class="mp-btn" data-go-scene="friends">${renderRippleIcon('friends', 15)} 친구 초대</button>
                  <button type="button" class="mp-btn" id="ol-fr-leave">방 나가기</button>
                </div>
              </div>
            </aside>
          </div>
        </div>
      `;
    }

    if (this.scene === 'friends') {
      const incoming = this.friendsList.filter((f) => f.status === 'pending_in');
      const accepted = this.friendsList.filter((f) => f.status === 'accepted');
      const outgoing = this.friendsList.filter((f) => f.status === 'pending_out');
      const presHtml = (p: string) =>
        p === 'in_match'
          ? '<span class="of-dot is-live"></span> 대국 중'
          : p === 'queue'
            ? '<span class="of-dot is-wait"></span> 매칭 중'
            : p === 'friend_room'
              ? '<span class="of-dot is-live"></span> 우인전 대기'
              : p === 'lobby'
                ? '<span class="of-dot is-live"></span> 로비'
                : '<span class="of-dot"></span> 오프라인';

      return `
        <div class="ol-scene-card">
          <div class="ol-scene-title-row">
            <h3>${renderRippleIcon('friends', 18)} 친구 목록</h3>
            <span class="mp-sub of-my-code-row">내 친구 코드 <button type="button" class="mp-friend-code-chip" data-copy-friend-code="${esc(user.friendCode)}" title="클릭해 친구 코드 복사"><span>${esc(user.friendCode)}</span>${renderRippleIcon('copy', 12)}</button></span>
          </div>
          <div class="of-add-row" style="margin-bottom:12px">
            <input id="of-search-input" class="mp-input" placeholder="친구 코드 (예: JK-482910) 또는 닉네임 입력" />
            <button type="button" class="mp-btn mp-btn-primary mp-btn-sm" id="of-add-btn">친구 요청</button>
          </div>
          ${
            incoming.length > 0
              ? `<div class="of-sec"><h4>받은 친구 요청 (${incoming.length})</h4>
                  ${incoming
                    .map(
                      (f) => `<div class="of-row">
                        <div><b>${esc(f.nickname)}</b> <small>#${esc(f.nicknameTag)} · ${getTierByCode(f.tierCode).shortKo} ${f.rating}R</small></div>
                        <div class="of-actions">
                          <button type="button" class="mp-btn mp-btn-primary mp-btn-xs" data-fr-acc="${esc(f.userId)}">수락</button>
                          <button type="button" class="mp-btn mp-btn-xs" data-fr-dec="${esc(f.userId)}">거절</button>
                        </div>
                      </div>`,
                    )
                    .join('')}
                </div>`
              : ''
          }
          <div class="of-sec">
            <h4>등록된 친구 (${accepted.length}) <small class="mp-sub" style="font-weight:500">· 클릭하면 프로필 · 대국 정보 · 방명록 보기</small></h4>
            ${
              accepted.length === 0
                ? '<div class="mp-empty-box">아직 등록된 친구가 없어요. 친구 코드를 교환해 우인전과 관전을 즐겨 보세요.</div>'
                : accepted
                    .map((f) => {
                      const ms = f.activeMatchSummary;
                      const matchDesc = ms
                        ? `${ms.mode === 'ranked' ? '단위전' : ms.mode === 'tournament' ? '대회전' : '우인전'} · ${MATCH_LENGTH_LABELS[ms.matchLength]} (${ms.roundIndex + 1}/${ms.totalRounds}국)`
                        : '';
                      return `<div class="of-row is-clickable" data-open-friend-profile="${esc(f.userId)}" role="button" tabindex="0" title="${esc(f.nickname)} 프로필 · 방명록 열기">
                        <div class="of-row-left">
                          <img src="${esc(resolveProfileIconUrl(f.avatarIconId, f.avatarVoiceId))}" alt="" class="of-row-avatar" draggable="false" />
                          <div class="of-row-info">
                            <div><b>${esc(f.nickname)}</b> <small>#${esc(f.nicknameTag)} · ${getTierByCode(f.tierCode).shortKo} ${f.rating}R</small></div>
                            <div class="of-pres">${presHtml(f.presence)}${matchDesc ? ` <span class="of-match-chip">${esc(matchDesc)}</span>` : ''}</div>
                          </div>
                        </div>
                        <div class="of-actions">
                          ${this.currentFriendRoom && f.presence !== 'offline' ? `<button type="button" class="mp-btn mp-btn-primary mp-btn-xs" data-fr-inv="${esc(f.userId)}">우인전 초대</button>` : ''}
                          ${f.activeMatchId && (!ms || ms.spectatable) ? `<button type="button" class="mp-btn mp-btn-xs" data-fr-spec="${esc(f.activeMatchId)}">${renderRippleIcon('spectate', 13)} 관전</button>` : ''}
                          <button type="button" class="mp-btn mp-btn-xs" data-fr-profile="${esc(f.userId)}">방명록</button>
                          <button type="button" class="mp-btn mp-btn-xs" data-fr-del="${esc(f.userId)}">삭제</button>
                        </div>
                      </div>`;
                    })
                    .join('')
            }
          </div>
          ${
            outgoing.length > 0
              ? `<div class="of-sec"><h4>보낸 요청 (${outgoing.length})</h4>
                  ${outgoing.map((f) => `<div class="of-row"><span>${esc(f.nickname)}#${esc(f.nicknameTag)} (수락 대기 중)</span></div>`).join('')}
                </div>`
              : ''
          }
        </div>
      `;
    }

    if (this.scene === 'spectate') {
      const now = onlineClient.getServerNow();
      const fmtClock = (s: number) =>
        `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
      const fmtStartClock = (ts: number) => {
        try {
          return new Date(ts).toLocaleTimeString('ko-KR', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
          });
        } catch {
          return '';
        }
      };
      return `
        <div class="ol-scene-card">
          <div class="ol-scene-title-row">
            <h3>${renderRippleIcon('spectate', 18)} 실시간 관전 · 7분 딜레이 보호</h3>
            <button type="button" class="mp-btn mp-btn-xs" id="ol-refresh-spectate">새로고침</button>
          </div>
          ${
            this.spectateList.length === 0
              ? '<div class="mp-empty-box">현재 관전 가능한 온라인 대국이 없어요.<br/><small>단위전·대회전·관전 허용 우인전이 시작되면 이곳에 표시돼요.</small></div>'
              : `<div class="os-list">${this.spectateList
                  .map((m) => {
                    const remSec = Math.max(0, Math.ceil((m.availableAt - now) / 1000));
                    const elapsedSec = Math.max(0, Math.floor((now - m.startedAt) / 1000));
                    const modeTxt = m.mode === 'ranked' ? '단위전' : m.mode === 'tournament' ? '대회전' : '우인전';
                    const delayMin = Math.round((m.spectateDelaySec ?? 420) / 60);
                    const statusPill =
                      remSec > 0
                        ? `<span class="mp-pill" data-spec-pill>딜레이 대기 · ${fmtClock(remSec)} 남음</span>`
                        : `<span class="mp-pill is-ok" data-spec-pill>바로 관전 가능</span>`;
                    return `<div class="os-card" data-spec-card="${esc(m.matchId)}" data-spec-available-at="${m.availableAt}" data-spec-started-at="${m.startedAt}">
                      <div class="os-top">
                        <span class="mp-pill">${modeTxt} · ${MATCH_LENGTH_LABELS[m.matchLength]}</span>
                        <span>평균 <b>${m.avgRating} R</b> · ${m.roundIndex + 1}/${m.totalRounds}국</span>
                        ${statusPill}
                      </div>
                      <div class="os-players">
                        ${m.players.map((p) => `<span>${esc(p.name)} <b>${p.score >= 0 ? `+${p.score}` : p.score}</b></span>`).join('')}
                      </div>
                      <div class="os-foot">
                        <small>시작 ${esc(fmtStartClock(m.startedAt))} (경과 <b data-spec-elapsed>${fmtClock(elapsedSec)}</b>) · ${delayMin > 0 ? `${delayMin}분 딜레이` : '실시간'} · 관전 ${m.spectatorCount}명</small>
                        <button type="button" class="mp-btn mp-btn-primary mp-btn-sm" data-spec-id="${esc(m.matchId)}" ${remSec > 0 ? 'disabled' : ''}>${remSec > 0 ? `${fmtClock(remSec)} 후 관전 가능` : '관전 입장'}</button>
                      </div>
                    </div>`;
                  })
                  .join('')}</div>`
          }
        </div>
      `;
    }

    if (this.scene === 'paipu') {
      return `
        <div class="ol-scene-card">
          <div class="ol-scene-title-row">
            <h3>${renderRippleIcon('paipu', 18)} 온라인 패보 · 온디바이스 AI 복기</h3>
          </div>
          <div class="of-add-row" style="margin-bottom:14px">
            <input id="op-id-input" class="mp-input" placeholder="공유받은 패보 ID 입력 (예: R20270101-123456)" />
            <button type="button" class="mp-btn mp-btn-sm" id="op-id-open">패보 열기</button>
          </div>
          ${
            this.paipuList.length === 0
              ? '<div class="mp-empty-box">아직 저장된 온라인 대국 패보가 없어요.<br/><small>온라인 대국을 마치면 자동 저장되며, 기존 온디바이스 딥러닝 AI로 정밀 복기할 수 있어요.</small></div>'
              : `<div class="os-list">${this.paipuList
                  .map((it) => {
                    const modeTxt = it.mode === 'ranked' ? '단위전' : it.mode === 'tournament' ? '대회전' : '우인전';
                    return `<div class="os-card">
                      <div class="os-top">
                        <span class="mp-pill">${modeTxt} · ${MATCH_LENGTH_LABELS[it.matchLength]}</span>
                        <small>${fmtDate(it.finishedAt)} · <code>${esc(it.matchId)}</code></small>
                      </div>
                      <div class="os-players">
                        ${it.players
                          .slice()
                          .sort((a, b) => a.placement - b.placement)
                          .map(
                            (p) =>
                              `<span>${p.placement}위 <b>${esc(p.name)}</b> (${p.score >= 0 ? `+${p.score}` : p.score}${p.ratingDelta ? `, ${p.ratingDelta > 0 ? `+${p.ratingDelta}` : p.ratingDelta}R` : ''})</span>`,
                          )
                          .join('')}
                      </div>
                      <div class="os-foot">
                        <button type="button" class="mp-btn mp-btn-xs" data-copy-paipu="${esc(it.matchId)}">ID 복사</button>
                        <button type="button" class="mp-btn mp-btn-primary mp-btn-sm" data-open-paipu="${esc(it.matchId)}">패보 보기 · AI 복기</button>
                      </div>
                    </div>`;
                  })
                  .join('')}</div>`
          }
        </div>
      `;
    }

    if (this.scene === 'rank') {
      return `
        <div class="ol-scene-card">
          <div class="ol-scene-title-row">
            <h3>${renderRippleIcon('rank', 18)} ${esc(CURRENT_SEASON.fullLabelKo)} 레이팅 순위</h3>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <button type="button" class="mp-btn mp-btn-xs" data-go-scene="rules">${renderRippleIcon('shield', 13)} 등급 · 레이팅 규칙</button>
              <div class="mp-seg-group">
                <button type="button" class="mp-seg-btn ${this.leaderboardMode === 'overall' ? 'is-active' : ''}" data-lb-mode="overall">전체 랭킹</button>
                <button type="button" class="mp-seg-btn ${this.leaderboardMode === 'full_only' ? 'is-active' : ''}" data-lb-mode="full_only">일장전 전문</button>
              </div>
            </div>
          </div>
          ${
            this.leaderboardEntries.length === 0
              ? `<div class="mp-empty-box">아직 ${esc(CURRENT_SEASON.fullLabelKo)} 단위전 기록이 없어요. 첫 랭커가 되어 보세요.</div>`
              : `<div class="olb-table">${this.leaderboardEntries
                  .map((e) => {
                    const t = getTierByCode(e.tierCode);
                    return `<div class="olb-row is-clickable" data-lb-stats-uid="${esc(e.userId)}" data-lb-stats-name="${esc(e.nickname)}" title="클릭해 상세 스탯 · 역 달성 기록 보기">
                      <span class="olb-rank r-${e.rank <= 3 ? e.rank : 'n'}">${e.rank}</span>
                      <span class="olb-emblem">${renderTierEmblemSvg(e.tierCode, 28)}</span>
                      <div class="olb-name"><b>${esc(e.nickname)}</b> <small>#${esc(e.nicknameTag)}</small></div>
                      <span class="mp-pill" style="border-color:${t.color}">${t.shortKo}</span>
                      <b class="olb-rating">${e.rating} R</b>
                      <small class="olb-meta">${e.rankedGames}전 (일장 ${e.fullGames}) · 평순 ${e.avgPlacement}</small>
                      <button type="button" class="mp-btn mp-btn-xs olb-stats-btn" data-lb-stats-uid="${esc(e.userId)}" data-lb-stats-name="${esc(e.nickname)}">스탯</button>
                    </div>`;
                  })
                  .join('')}</div>`
          }
        </div>
      `;
    }

    if (this.scene === 'profile') {
      const totalRankGames = Math.max(1, user.rankCounts.reduce((a, b) => a + b, 0));
      const avgRank =
        user.rankedGames > 0
          ? ((user.rankCounts[0] + user.rankCounts[1] * 2 + user.rankCounts[2] * 3 + user.rankCounts[3] * 4) /
              totalRankGames).toFixed(2)
          : '-';
      const canRenameNow = !user.nicknameNextChangeAt || Date.now() >= user.nicknameNextChangeAt;
      const renameDaysLeft = canRenameNow
        ? 0
        : Math.ceil((user.nicknameNextChangeAt - Date.now()) / (24 * 3600_000));
      const hasDiscord = user.linkedProviders.includes('discord');

      return `
        <div class="ol-scene-card">
          <div class="op-hero-card">
            <div class="op-hero-avatar-box">
              <img src="${esc(resolveProfileIconUrl(user.avatarIconId, user.avatarVoiceId))}" alt="" class="op-hero-avatar-img" id="ol-prof-hero-avatar" draggable="false" />
            </div>
            <div class="op-emblem">${renderTierEmblemSvg(user.tierCode, 64)}</div>
            <div class="op-meta">
              <div class="op-nick-line">
                <strong>${esc(user.nickname)}</strong><span class="op-tag">#${esc(user.nicknameTag)}</span>
                <span class="mp-pill">${esc(prog.tier.labelKo)}</span>
              </div>
              <div class="op-rating-line">
                <b>${user.rating} R</b>
                <small>최고 ${user.peakRating} R · 친구 코드 <button type="button" class="mp-friend-code-chip" data-copy-friend-code="${esc(user.friendCode)}" title="클릭해 친구 코드 복사"><span>${esc(user.friendCode)}</span>${renderRippleIcon('copy', 12)}</button></small>
              </div>
              <div class="op-progress-bar"><span style="width:${prog.progressPct}%;background:${prog.tier.accentColor}"></span></div>
              <small class="mp-sub">${prog.nextTier ? `${prog.nextTier.labelKo} 승급까지 ${prog.pointsToNext} R` : '최고 등급 달성'}</small>
            </div>
          </div>

          <div class="op-stats-grid">
            <div class="op-stat"><span>단위전 총 판수</span><b>${user.rankedGames}전</b></div>
            <div class="op-stat"><span>일장전 (16국)</span><b>${user.fullGames}전</b></div>
            <div class="op-stat" title="국표 공식 표준점수 4·2·1·0 평균 (기준 1.75 MP)"><span>평균 순위점 (MP)</span><b>${user.rankedGames > 0 ? `${(user.avgTablePoints ?? 0).toFixed(2)} MP` : '-'}</b></div>
            <div class="op-stat"><span>평균 순위 · 1~4위</span><b>${avgRank}위 (${user.rankCounts.join('/')})</b></div>
          </div>

          <div class="op-section op-detailed-stats-sec">
            <h4>대전 상세 스탯 · 역 달성 기록</h4>
            <div id="ol-profile-stats-host">
              ${
                this.profileStats
                  ? renderOnlineStatsPanelHtml(this.profileStats, this.profileStatsState, { hideProfileHeader: true })
                  : `<div class="oms-loading">${this.profileStatsLoading ? '대전 상세 스탯을 불러오고 있어요…' : '대전 스탯을 불러오는 중이에요…'}</div>`
              }
            </div>
          </div>

          <div class="op-section">
            <h4>닉네임 · 프로필 아이콘 · 대국 보이스</h4>
            <div class="mp-form-row">
              <label>닉네임 (2~12자${canRenameNow ? '' : `, ${renameDaysLeft}일 후 변경 가능`})
                <input id="prof-nick" class="mp-input" maxlength="12" value="${esc(user.nickname)}" ${canRenameNow ? '' : 'disabled'} />
              </label>
              <label>대국 음성 보이스
                <select id="prof-voice" class="mp-select">
                  ${CHARACTER_VOICES.map((v) => `<option value="${v.id}" ${v.id === user.avatarVoiceId ? 'selected' : ''}>${v.label}</option>`).join('')}
                </select>
              </label>
            </div>
            ${renderProfileIconPickerHtml({
              idPrefix: 'ol-prof-avatar',
              selectedIconId: user.avatarIconId || '',
              voiceId: user.avatarVoiceId,
              compact: true,
            })}
            <div class="op-btn-row">
              <button type="button" class="mp-btn mp-btn-primary mp-btn-sm" id="prof-save-btn">저장하기</button>
              <button type="button" class="mp-btn mp-btn-sm" id="prof-copy-code">${renderRippleIcon('copy', 14)} 친구 코드 복사</button>
              <button type="button" class="mp-btn mp-btn-sm" id="prof-my-guestbook">내 방명록 보기</button>
            </div>
          </div>

          <div class="op-section">
            <h4>Discord 계정 연동 ${hasDiscord ? '<span class="mp-pill is-ok">Discord 연동됨</span>' : '<span class="mp-pill">게스트 계정</span>'}</h4>
            ${
              hasDiscord
                ? `<p class="mp-sub">Discord 계정과 안전하게 연동되어 있어요. 어느 기기에서든 Discord 로그인으로 레이팅과 패보를 이어갈 수 있어요.</p>`
                : `<p class="mp-sub">Discord 계정을 연동하면 PC(.exe) · 모바일(.apk) · 웹 어디서나 현재 시즌 0 레이팅과 친구·패보가 유지됩니다.</p>
                   <div class="op-btn-row">
                     <button type="button" class="mp-btn mp-btn-discord mp-btn-sm" id="prof-link-discord">
                       ${renderRippleIcon('discord', 16)} Discord 계정 연동하기
                     </button>
                   </div>`
            }
            <div class="op-btn-row" style="margin-top:12px">
              <button type="button" class="mp-btn mp-btn-sm" id="prof-logout-btn">로그아웃 · 계정 전환</button>
            </div>
          </div>
        </div>
      `;
    }

    if (this.scene === 'settings') {
      return `
        <div class="ol-scene-card ol-settings-card">
          <div id="ol-embedded-settings-host"></div>
        </div>
      `;
    }

    return '';
  }

  /** Time-critical matching confirmations (Ready Check & 2-min AI Fill Consent) */
  private renderProposalOverlaysHtml(): string {
    const parts: string[] = [];
    if (this.readyCheck) {
      const rc = this.readyCheck;
      const rem = Math.max(0, Math.ceil((rc.expiresAt - onlineClient.getServerNow()) / 1000));
      parts.push(`
        <div class="mp-modal-overlay">
          <div class="mp-modal mp-online-modal is-ripple-modal">
            <div class="mp-modal-head"><h3>매칭 성사 · 대국 수락 확인</h3></div>
            <div class="mp-modal-body" style="text-align:center">
              <p><b>${MATCH_LENGTH_LABELS[rc.matchLength]}</b> (5+20초) 4인 매칭이 잡혔어요.</p>
              <div class="ol-big-clock" id="ol-rc-left">${rem}초</div>
              <div class="mp-sub">수락 인원: <b>${rc.acceptedCount} / ${rc.totalHumans}</b></div>
            </div>
            <div class="mp-modal-foot">
              <button type="button" class="mp-btn" id="ol-rc-decline" ${rc.myAccepted ? 'disabled' : ''}>거절</button>
              <button type="button" class="mp-btn mp-btn-primary" id="ol-rc-accept" ${rc.myAccepted ? 'disabled' : ''}>${rc.myAccepted ? '수락 완료 · 대기 중…' : '수락하기'}</button>
            </div>
          </div>
        </div>
      `);
    }

    if (this.aiFillOffer) {
      const ao = this.aiFillOffer;
      const rem = Math.max(0, Math.ceil((ao.expiresAt - onlineClient.getServerNow()) / 1000));
      parts.push(`
        <div class="mp-modal-overlay">
          <div class="mp-modal mp-online-modal is-ripple-modal">
            <div class="mp-modal-head"><h3>2분 초과 · AI 보충 동의 확인</h3></div>
            <div class="mp-modal-body" style="text-align:center">
              <p>대기 인원이 부족해 빈자리 <b>${ao.aiCount}석</b>을 <b>고급 이상 딥러닝 AI</b>로 채워 <b>${MATCH_LENGTH_LABELS[ao.matchLength]}</b>을 바로 시작할 수 있어요.</p>
              <p class="mp-sub">인간 ${ao.humanCount}명 + 고급 AI ${ao.aiCount}명 · 레이팅 변동폭 <b>${ao.ratingScalePct}%</b> 적용 (2000R 상한 · 로컬 암호화 분산 연산)</p>
              <div class="ol-big-clock" id="ol-ai-left">${rem}초</div>
              <div class="mp-sub">동의 인원: <b>${ao.acceptedCount} / ${ao.humanCount}</b> (전원 동의 시 시작)</div>
            </div>
            <div class="mp-modal-foot">
              <button type="button" class="mp-btn" id="ol-ai-decline" ${ao.myAccepted ? 'disabled' : ''}>계속 인간 대기</button>
              <button type="button" class="mp-btn mp-btn-primary" id="ol-ai-accept" ${ao.myAccepted ? 'disabled' : ''}>${ao.myAccepted ? '동의 완료…' : 'AI 보충으로 시작'}</button>
            </div>
          </div>
        </div>
      `);
    }

    return parts.join('');
  }

  private render(): void {
    const user = this.clientState.user;
    if (!user) {
      this.lastRenderedScene = null;
      this.rippleCanvas?.setCameraTilt(0);
      this.rippleCanvas?.setLanternCount(4);
      this.container.innerHTML = this.renderAuthGateHtml();
      this.bindAuthEvents();
      return;
    }

    const sceneChanged = this.lastRenderedScene !== this.scene;
    const prevScrollTop = !sceneChanged
      ? this.container.querySelector<HTMLElement>('.ol-scene-scroll')?.scrollTop ?? 0
      : 0;
    this.lastRenderedScene = this.scene;

    const prog = computeTierProgress(user.rating, user.tierCode);
    const isHome = this.scene === 'home';
    // Smooth 3D camera transition (90° top-down on Home -> ~52° oblique pond view on Sub-scenes)
    // and tier-scaled floating lantern count (Bronze 4 -> Silver 5 -> Gold 6 -> Plat 7 -> Dia 8 -> Master 9 -> 연주 10)
    this.rippleCanvas?.setCameraTilt(isHome ? 0 : 1);
    this.rippleCanvas?.setLanternCount(lanternCountForTierCode(user.tierCode));

    const inviteBannerHtml =
      this.friendInvites.length > 0
        ? `<div class="ol-invite-banner">
            <span><b>${esc(this.friendInvites[0].fromNickname)}</b> 님의 우인전 초대 (<code>${esc(this.friendInvites[0].roomCode)}</code>)</span>
            <div class="of-actions">
              <button type="button" class="mp-btn mp-btn-primary mp-btn-xs" id="ol-accept-invite">입장</button>
              <button type="button" class="mp-btn mp-btn-xs" id="ol-dismiss-invite">닫기</button>
            </div>
          </div>`
        : '';

    const activeMatchBanner = user.activeMatchId
      ? (() => {
          const info = user.activeMatchInfo;
          const modeKo =
            info?.mode === 'friend'
              ? '우인전'
              : info?.mode === 'tournament'
                ? '대회전'
                : '단위전';
          const lenKo = info?.matchLength ? ` · ${MATCH_LENGTH_LABELS[info.matchLength]}` : '';
          const membersTxt =
            info?.playerNames && info.playerNames.length > 0
              ? ` (${info.playerNames.map((n) => esc(n)).join(', ')})`
              : '';
          return `<div class="ol-resume-banner">
            <span>${renderRippleIcon('bolt', 15)} 진행 중인 <b>${modeKo}${lenKo}</b>${membersTxt}이 있어요.</span>
            <button type="button" class="mp-btn mp-btn-primary mp-btn-sm" id="ol-resume-active-match">대국 즉시 복귀</button>
          </div>`;
        })()
      : '';

    const queueFloatingBar = this.queueState.inQueue
      ? `<div class="ol-queue-bar">
          <div class="oqb-left">
            <span class="oqb-ripple-dot"></span>
            <b>${this.queueState.tournamentId ? '대회전' : '단위전'} 매칭 중</b>
            <span>${this.queueState.lengths.map((l) => MATCH_LENGTH_LABELS[l]).join(' · ')}</span>
            <span id="ol-queue-elapsed">00:00</span>
            <small id="ol-queue-window">${this.queueState.currentWindowR ? `±${this.queueState.currentWindowR}R 탐색` : '전체 레이팅 탐색'}</small>
          </div>
          <button type="button" class="mp-btn mp-btn-sm" id="ol-cancel-queue">매칭 취소</button>
        </div>`
      : '';

    this.container.innerHTML = `
      <div class="ol-shell is-scene-${this.scene}">
        <header class="ol-topbar">
          <div class="ol-top-left">
            ${
              isHome
                ? `<button type="button" class="ol-profile-pill" data-go-scene="profile" title="프로필 · 아이콘 · 닉네임 · Discord 연동">
                    <div class="ol-avatar-thumb-wrap"><img src="${esc(resolveProfileIconUrl(user.avatarIconId, user.avatarVoiceId))}" alt="" class="ol-avatar-thumb" draggable="false" /></div>
                    <div class="ol-emblem-wrap">${renderTierEmblemSvg(user.tierCode, 46)}</div>
                    <div class="ol-prof-text">
                      <div class="ol-prof-top">
                        <span class="ol-season-chip">${esc(CURRENT_SEASON.labelKo)}</span>
                        <span class="ol-tier-pill" data-open-tier-ladder="1" data-tier-code="${esc(user.tierCode)}" title="클릭해 등급 기준표 보기" style="--tier-col:${prog.tier.accentColor}">${esc(prog.tier.labelKo)}</span>
                        <span class="ol-rating-val">${user.rating} R</span>
                      </div>
                      <div class="ol-prof-nick">${esc(user.nickname)}<small>#${esc(user.nicknameTag)}</small></div>
                    </div>
                  </button>`
                : `<div class="ol-scene-nav">
                    <button type="button" class="ol-back-scene-btn" data-go-scene="${
                      this.scene === 'tournament_create'
                        ? 'tournament'
                        : this.scene === 'profile' || this.scene === 'rules' || this.scene === 'settings'
                          ? this.returnScene
                          : 'home'
                    }">← ${
                      (this.scene === 'profile' || this.scene === 'rules' || this.scene === 'settings') &&
                      this.returnScene !== 'home'
                        ? '돌아가기'
                        : '로비'
                    }</button>
                    <img src="${this.getLogoSrc()}" alt="작연" class="ol-mini-logo" />
                    <span class="ol-scene-sep">/</span>
                    <h2 class="ol-scene-heading">${esc(SCENE_TITLES[this.scene])}</h2>
                  </div>`
            }
          </div>

          <div class="ol-top-right">
            <div class="ol-live-chip" title="현재 온라인 접속자 · 대국 중">
              <span class="ol-dot ${this.clientState.connected ? 'is-on' : ''}" id="ol-conn-dot"></span>
              <span>접속 <b id="ol-online-cnt">${this.clientState.onlineCount}</b> · 대국 <b id="ol-playing-cnt">${this.clientState.playingCount}</b></span>
            </div>
            <button type="button" class="ol-top-ico-btn ${this.scene === 'rules' ? 'is-active' : ''}" id="ol-top-rules" title="단위전 규칙 · 레이팅 변동 상세 안내">
              <span>규칙 · 레이팅</span>
            </button>
            <button type="button" class="ol-top-ico-btn" id="ol-top-feedback" title="버그 제보 · 대국 진단 로그 전달">
              <span>피드백</span>
            </button>
            <button type="button" class="ol-top-ico-btn ${this.scene === 'settings' ? 'is-active' : ''}" id="ol-top-settings" title="화면 · 해상도 · 탁자 · 동기화 설정">
              <span>설정</span>
            </button>
            <button type="button" class="ol-top-ico-btn is-ai-back" id="ol-top-ai">
              ${renderRippleIcon('practice', 15)} <span>AI 연습</span>
            </button>
          </div>
        </header>

        ${activeMatchBanner}
        ${inviteBannerHtml}
        ${queueFloatingBar}
        ${this.toastText ? `<div class="ol-toast" id="ol-toast-bar">${esc(this.toastText)}</div>` : ''}

        <main class="ol-scene-stage">
          ${
            isHome
              ? this.renderHomeSceneHtml().replace('class="ol-home-stage"', `class="ol-home-stage${sceneChanged ? ' is-entering' : ''}"`)
              : `<div class="ol-scene-scroll${sceneChanged ? ' is-entering' : ''}${this.scene !== 'friend_room' ? ' is-popup-backdrop' : ''}" id="ol-scene-scroll">${this.renderSubSceneHtml()}</div>`
          }
        </main>

        <nav class="ol-bottom-dock" aria-label="온라인 로비 메뉴">
          <button type="button" class="ol-dock-item ${this.scene === 'friends' ? 'is-active' : ''}" data-go-scene="friends" aria-label="친구">
            <img src="/online/dock-friends.png" alt="친구" class="odi-calli-img" draggable="false" />
            ${this.pendingFriendCount > 0 ? `<span class="odi-badge">${this.pendingFriendCount}</span>` : ''}
          </button>
          <button type="button" class="ol-dock-item ${this.scene === 'spectate' ? 'is-active' : ''}" data-go-scene="spectate" aria-label="관전">
            <img src="/online/dock-spectate.png" alt="관전" class="odi-calli-img" draggable="false" />
          </button>
          <button type="button" class="ol-dock-item ${this.scene === 'paipu' ? 'is-active' : ''}" data-go-scene="paipu" aria-label="패보">
            <img src="/online/dock-paipu.png" alt="패보" class="odi-calli-img" draggable="false" />
          </button>
          <button type="button" class="ol-dock-item ${this.scene === 'rank' ? 'is-active' : ''}" data-go-scene="rank" aria-label="순위">
            <img src="/online/dock-rank.png" alt="순위" class="odi-calli-img" draggable="false" />
          </button>
          <button type="button" class="ol-dock-item ${this.scene === 'profile' ? 'is-active' : ''}" data-go-scene="profile" aria-label="프로필">
            <img src="/online/dock-profile.png" alt="프로필" class="odi-calli-img is-wide" draggable="false" />
          </button>
        </nav>

        ${this.renderProposalOverlaysHtml()}
      </div>
    `;

    if (!sceneChanged && prevScrollTop > 0) {
      const scrollEl = this.container.querySelector<HTMLElement>('.ol-scene-scroll');
      if (scrollEl) scrollEl.scrollTop = prevScrollTop;
    }

    this.bindLobbyEvents();
    this.tickDynamicTimers();
  }

  private bindAuthEvents(): void {
    this.container.querySelector('#ol-back-ai')?.addEventListener('click', () => this.cb.onBackToAiLobby());
    this.container.querySelector('#ol-retry-health')?.addEventListener('click', () => void this.bootstrap());
    this.container.querySelector('#ol-discord-login')?.addEventListener('click', () => {
      onlineClient.startDiscordAuth('login');
    });
    const guestAvatarPicker = bindProfileIconPicker(this.container, 'ol-guest-avatar', {
      getVoiceId: () =>
        this.container.querySelector<HTMLSelectElement>('#ol-guest-voice')?.value ?? 'zundamon',
    });
    this.container.querySelector<HTMLSelectElement>('#ol-guest-voice')?.addEventListener('change', (e) => {
      guestAvatarPicker.syncVoice((e.target as HTMLSelectElement).value);
    });
    this.container.querySelector('#ol-guest-start')?.addEventListener('click', async () => {
      const nick = this.container.querySelector<HTMLInputElement>('#ol-guest-nick')!.value.trim();
      const voice = this.container.querySelector<HTMLSelectElement>('#ol-guest-voice')!.value;
      const avatarIconId = guestAvatarPicker.getValue();
      this.authError = '';
      const r = await onlineClient.createGuest(nick, voice, avatarIconId);
      if (!r.ok) {
        this.authError = r.error;
        this.render();
      }
    });
  }

  private bindLobbyEvents(): void {
    const user = this.clientState.user;
    if (!user) return;

    this.container.querySelector('#ol-top-ai')?.addEventListener('click', () => this.cb.onBackToAiLobby());
    this.container.querySelector('#ol-top-rules')?.addEventListener('click', () => {
      void this.navigateScene(this.scene === 'rules' ? this.returnScene : 'rules');
    });
    this.container.querySelector('#ol-top-settings')?.addEventListener('click', () => {
      void this.navigateScene(this.scene === 'settings' ? this.returnScene : 'settings');
    });
    // Popup-style backdrop dismiss: clicking outside `.ol-scene-card` returns smoothly to the previous screen!
    const sceneScroll = this.container.querySelector<HTMLElement>('#ol-scene-scroll');
    if (sceneScroll && this.scene !== 'friend_room') {
      sceneScroll.addEventListener('click', (ev) => {
        if (ev.target !== sceneScroll) return;
        const backTarget =
          this.scene === 'profile' || this.scene === 'rules' || this.scene === 'settings'
            ? this.returnScene
            : this.scene === 'tournament_create'
              ? 'tournament'
              : 'home';
        void this.navigateScene(backTarget);
      });
    }
    this.container.querySelector('#ol-top-feedback')?.addEventListener('click', () => {
      openFeedbackModal({
        currentView: `online:${this.scene}`,
        extraMeta: {
          시즌: CURRENT_SEASON.id,
          접속상태: this.clientState.wsState,
          레이팅: `${user.rating}R`,
        },
        onToast: (m) => this.showToast(m),
      });
    });

    // Scene navigation buttons
    this.container.querySelectorAll<HTMLElement>('[data-go-scene]').forEach((el) => {
      el.addEventListener('click', () => {
        const target = el.dataset.goScene as OnlineLobbyScene;
        if (target === 'friend_hub' && this.currentFriendRoom) {
          void this.navigateScene('friend_room');
        } else {
          void this.navigateScene(target);
        }
      });
    });

    // Home main 3 banners + medallion + voice cycle
    this.container.querySelector('#ol-btn-ranked')?.addEventListener('click', () => void this.navigateScene('ranked'));
    this.container.querySelector('#ol-btn-tournament')?.addEventListener('click', () => void this.navigateScene('tournament'));
    this.container.querySelector('#ol-btn-friend')?.addEventListener('click', () => {
      void this.navigateScene(this.currentFriendRoom ? 'friend_room' : 'friend_hub');
    });
    const crestEl = this.container.querySelector<HTMLElement>('#ol-center-crest');
    crestEl?.addEventListener('click', (ev) => {
      playAudio.playDraw();
      crestEl.classList.remove('is-pulsing');
      void crestEl.offsetWidth;
      crestEl.classList.add('is-pulsing');
      this.rippleCanvas?.emitCrestBurst(ev.clientX, ev.clientY);
    });
    this.container.querySelector('#ol-cycle-voice')?.addEventListener('click', async () => {
      const idx = CHARACTER_VOICES.findIndex((v) => v.id === user.avatarVoiceId);
      const next = CHARACTER_VOICES[(idx + 1) % CHARACTER_VOICES.length];
      playAudio.playActionVoice(next.id, 'pon');
      await onlineClient.updateProfile({ avatarVoiceId: next.id });
    });

    // Active match resume & invite banners
    this.container.querySelector('#ol-resume-active-match')?.addEventListener('click', () => {
      if (!user.activeMatchId) return;
      this.cb.onEnterOnlineMatch({
        matchId: user.activeMatchId,
        mode: user.activeMatchInfo?.mode ?? 'ranked',
        matchLength: user.activeMatchInfo?.matchLength ?? 'full',
      });
    });
    this.container.querySelector('#ol-accept-invite')?.addEventListener('click', async () => {
      const inv = this.friendInvites.shift();
      if (!inv) return;
      const r = await onlineClient.joinFriendRoom(inv.roomCode);
      if (r.ok && r.room) {
        this.currentFriendRoom = r.room;
        this.scene = 'friend_room';
        onlineClient.sendWs({ type: 'friend_room_subscribe', roomCode: r.room.roomCode });
        this.render();
      } else {
        this.showToast(r.error || '방 입장에 실패했어요.');
      }
    });
    this.container.querySelector('#ol-dismiss-invite')?.addEventListener('click', () => {
      this.friendInvites.shift();
      this.render();
    });

    // Queue & proposal overlays
    this.container.querySelector('#ol-cancel-queue')?.addEventListener('click', () => {
      onlineClient.sendWs({ type: 'queue_leave' });
    });
    this.container.querySelector('#ol-rc-accept')?.addEventListener('click', () => {
      if (!this.readyCheck) return;
      this.readyCheck.myAccepted = true;
      onlineClient.sendWs({ type: 'ready_check_reply', proposalId: this.readyCheck.proposalId, accept: true });
      this.render();
    });
    this.container.querySelector('#ol-rc-decline')?.addEventListener('click', () => {
      if (!this.readyCheck) return;
      onlineClient.sendWs({ type: 'ready_check_reply', proposalId: this.readyCheck.proposalId, accept: false });
      this.readyCheck = null;
      this.render();
    });
    this.container.querySelector('#ol-ai-accept')?.addEventListener('click', () => {
      if (!this.aiFillOffer) return;
      this.aiFillOffer.myAccepted = true;
      onlineClient.sendWs({ type: 'ai_fill_reply', proposalId: this.aiFillOffer.proposalId, accept: true });
      this.render();
    });
    this.container.querySelector('#ol-ai-decline')?.addEventListener('click', () => {
      if (!this.aiFillOffer) return;
      onlineClient.sendWs({ type: 'ai_fill_reply', proposalId: this.aiFillOffer.proposalId, accept: false });
      this.aiFillOffer = null;
      this.render();
    });

    // Ranked Scene
    this.container.querySelector('#ol-go-install-models')?.addEventListener('click', () => {
      this.cb.onGoModels?.();
    });
    this.container.querySelector('#ol-batch-dl-models')?.addEventListener('click', async () => {
      if (this.batchDownloading) return;
      this.batchDownloading = true;
      const missing = [...this.rankedReadiness.missingEntries];
      try {
        for (let i = 0; i < missing.length; i++) {
          const entry = missing[i];
          this.batchDownloadText = `${entry.shortName} (${i + 1}/${missing.length}) 다운로드 중…`;
          this.render();
          await downloadRemoteModelToVault(entry, (loaded, total) => {
            const pct = total > 0 ? Math.round((loaded / total) * 100) : 0;
            const btn = this.container.querySelector<HTMLButtonElement>('#ol-batch-dl-models');
            if (btn) btn.textContent = `${entry.shortName} (${i + 1}/${missing.length}) ${pct}%`;
          });
        }
        this.rankedReadiness = await inspectRankedNeuralReadiness();
        this.showToast('고급 이상 딥러닝 모델 설치가 모두 완료되었어요.');
      } catch (err) {
        this.showToast(err instanceof Error ? err.message : '일부 모델 다운로드에 실패했어요.');
      } finally {
        this.batchDownloading = false;
        this.batchDownloadText = '';
        this.render();
      }
    });
    this.container.querySelectorAll<HTMLInputElement>('[data-rank-len]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const len = cb.dataset.rankLen as MatchLength;
        if (cb.checked) this.selectedLengths.add(len);
        else if (this.selectedLengths.size > 1) this.selectedLengths.delete(len);
        else cb.checked = true;
        this.render();
      });
    });
    this.container.querySelector('#ol-start-ranked-queue')?.addEventListener('click', () => {
      const ok = onlineClient.sendWs({
        type: 'queue_join',
        lengths: Array.from(this.selectedLengths),
      });
      if (!ok) {
        this.showToast('서버 연결을 확인하고 있어요…');
      } else {
        this.scene = 'home';
        this.render();
      }
    });

    // Tournament Scene & Dedicated Tournament Create Scene
    this.container.querySelector('#ol-go-create-tournament')?.addEventListener('click', () => {
      void this.navigateScene('tournament_create');
    });
    this.container.querySelector('#ol-t-join-code')?.addEventListener('click', async () => {
      const code = this.container.querySelector<HTMLInputElement>('#ol-t-code')!.value.trim();
      if (!code) return;
      const r = await onlineClient.joinTournament(code);
      if (r.ok) {
        this.tournaments = await onlineClient.listTournaments();
        this.render();
        this.showToast('대회 참가 신청이 완료되었어요.');
      } else {
        this.showToast(r.error || '참가 실패');
      }
    });
    this.tcRangePicker?.dispose();
    this.tcRangePicker = null;
    if (this.scene === 'tournament_create') {
      this.tcRangePicker = bindDateTimeRangePicker(this.container, { idPrefix: 'ol-tc-dr' });
      // Tile-group selectors (대국 길이 & 장고 시간)
      this.container.querySelectorAll<HTMLElement>('[data-tile-target]').forEach((grp) => {
        const targetSel = grp.dataset.tileTarget!;
        const hiddenInput = this.container.querySelector<HTMLInputElement>(targetSel);
        grp.querySelectorAll<HTMLButtonElement>('[data-tile-val]').forEach((btn) => {
          btn.addEventListener('click', () => {
            grp.querySelectorAll('.ol-tc-tile-btn.is-active').forEach((b) => b.classList.remove('is-active'));
            btn.classList.add('is-active');
            if (hiddenInput) hiddenInput.value = btn.dataset.tileVal || '';
          });
        });
      });
      // 설정 더 보기 toggle
      const moreToggle = this.container.querySelector<HTMLInputElement>('#ol-tc-more-toggle');
      const moreBody = this.container.querySelector<HTMLElement>('#ol-tc-more-body');
      moreToggle?.addEventListener('change', () => {
        moreBody?.classList.toggle('hidden', !moreToggle.checked);
      });
      // 도박·불법행위 금지 동의 체크박스 -> 생성 버튼 활성화
      const pledgeChk = this.container.querySelector<HTMLInputElement>('#ol-tc-pledge');
      const submitBtn = this.container.querySelector<HTMLButtonElement>('#ol-tc-submit');
      pledgeChk?.addEventListener('change', () => {
        if (submitBtn) submitBtn.disabled = !pledgeChk.checked;
      });
    }
    this.container.querySelector('#ol-tc-submit')?.addEventListener('click', async () => {
      const pledgeChk = this.container.querySelector<HTMLInputElement>('#ol-tc-pledge');
      if (pledgeChk && !pledgeChk.checked) {
        this.showToast('도박 및 불법행위 금지 약속에 동의해 주세요.');
        return;
      }
      const title = this.container.querySelector<HTMLInputElement>('#ol-tc-title')!.value.trim();
      const description = this.container.querySelector<HTMLTextAreaElement>('#ol-tc-desc')?.value.trim() || '';
      const matchLength = (this.container.querySelector<HTMLInputElement>('#ol-tc-len')?.value || 'full') as MatchLength;
      const [tbStr, tbkStr] = (
        this.container.querySelector<HTMLInputElement>('#ol-tc-time')?.value || '5:20'
      ).split(':');
      const scoringRule = this.container.querySelector<HTMLSelectElement>('#ol-tc-rule')!.value as any;
      const isPublic = this.container.querySelector<HTMLInputElement>('#ol-tc-public')?.checked !== false;
      const autoMatch = this.container.querySelector<HTMLInputElement>('#ol-tc-automatch')?.checked !== false;
      const allowStamps = this.container.querySelector<HTMLInputElement>('#ol-tc-stamps')?.checked !== false;
      const spectateDelaySec = Number(this.container.querySelector<HTMLSelectElement>('#ol-tc-delay')?.value ?? 420);
      const minTierCode = this.container.querySelector<HTMLSelectElement>('#ol-tc-min-tier')?.value || 'bronze_3';
      const maxTierCode = this.container.querySelector<HTMLSelectElement>('#ol-tc-max-tier')?.value || 'grandmaster';
      const maxGamesPerPlayer = Math.max(
        0,
        Math.min(200, Number(this.container.querySelector<HTMLInputElement>('#ol-tc-max-games')?.value || 0)),
      );
      const range = this.tcRangePicker?.getRange();
      if (!range || !Number.isFinite(range.startsAt) || !Number.isFinite(range.endsAt)) {
        this.showToast('시작 일시와 종료 일시를 정확히 선택해 주세요.');
        return;
      }
      if (range.endsAt - range.startsAt < 15 * 60_000) {
        this.showToast('종료 일시는 시작 일시보다 최소 15분 이상 뒤여야 해요.');
        return;
      }
      const r = await onlineClient.createTournament({
        title,
        description,
        matchLength,
        timeBaseSec: Number(tbStr),
        timeBankSec: Number(tbkStr),
        scoringRule,
        isPublic,
        autoMatch,
        allowStamps,
        spectateDelaySec,
        minTierCode,
        maxTierCode,
        maxGamesPerPlayer,
        startsAt: range.startsAt,
        endsAt: range.endsAt,
      });
      if (r.ok) {
        this.tournaments = await onlineClient.listTournaments();
        this.scene = 'tournament';
        this.render();
        this.showToast(`대회 개설 완료 · 참가 코드 ${r.tournament?.joinCode}`);
      } else {
        this.showToast(r.error || '대회 개설 실패');
      }
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-t-join-id]').forEach((b) => {
      b.addEventListener('click', async () => {
        const r = await onlineClient.joinTournament(b.dataset.tJoinId!);
        if (r.ok) {
          this.tournaments = await onlineClient.listTournaments();
          this.render();
        }
      });
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-t-standings]').forEach((b) => {
      b.addEventListener('click', async () => {
        const tid = b.dataset.tStandings!;
        this.selectedTournamentId = tid;
        this.selectedTournamentStandings = await onlineClient.getTournamentStandings(tid);
        this.render();
      });
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-t-queue]').forEach((b) => {
      b.addEventListener('click', () => {
        const tid = b.dataset.tQueue!;
        const t = this.tournaments.find((x) => x.id === tid);
        onlineClient.sendWs({ type: 'queue_join', lengths: [t?.matchLength ?? 'full'], tournamentId: tid });
        this.scene = 'home';
        this.render();
      });
    });

    // Friend Room Hub & Room Scene
    this.container.querySelector('#ol-fr-create-btn')?.addEventListener('click', async () => {
      const title = this.container.querySelector<HTMLInputElement>('#ol-fr-title')!.value.trim();
      const matchLength = this.container.querySelector<HTMLSelectElement>('#ol-fr-len')!.value as MatchLength;
      const [bStr, bkStr] = this.container.querySelector<HTMLSelectElement>('#ol-fr-time')!.value.split(':');
      const spectateDelaySec = Number(this.container.querySelector<HTMLSelectElement>('#ol-fr-delay')!.value);
      const isPublic = this.container.querySelector<HTMLInputElement>('#ol-fr-public')!.checked;
      const shuffleSeats = this.container.querySelector<HTMLInputElement>('#ol-fr-shuffle')?.checked !== false;
      const r = await onlineClient.createFriendRoom({
        title,
        matchLength,
        timeBaseSec: Number(bStr),
        timeBankSec: Number(bkStr),
        spectateDelaySec,
        isPublic,
        shuffleSeats,
      });
      if (r.ok && r.room) {
        const same =
          this.scene === 'friend_room' &&
          JSON.stringify(this.currentFriendRoom) === JSON.stringify(r.room);
        this.currentFriendRoom = r.room;
        this.scene = 'friend_room';
        onlineClient.sendWs({ type: 'friend_room_subscribe', roomCode: r.room.roomCode });
        if (!same) this.render();
      } else {
        this.showToast(r.error || '방 생성 실패');
      }
    });
    const joinByCode = async (code: string) => {
      if (!code.trim()) return;
      const r = await onlineClient.joinFriendRoom(code);
      if (r.ok && r.room) {
        const same =
          this.scene === 'friend_room' &&
          JSON.stringify(this.currentFriendRoom) === JSON.stringify(r.room);
        this.currentFriendRoom = r.room;
        this.scene = 'friend_room';
        onlineClient.sendWs({ type: 'friend_room_subscribe', roomCode: r.room.roomCode });
        if (!same) this.render();
      } else {
        this.showToast(r.error || '입장 실패');
      }
    };
    this.container.querySelector('#ol-fr-join-btn')?.addEventListener('click', () => {
      void joinByCode(this.container.querySelector<HTMLInputElement>('#ol-fr-join-code')!.value);
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-fr-quick-join]').forEach((b) => {
      b.addEventListener('click', () => void joinByCode(b.dataset.frQuickJoin!));
    });
    const copyRoomCodeOnly = async () => {
      if (!this.currentFriendRoom) return;
      try {
        await navigator.clipboard.writeText(this.currentFriendRoom.roomCode);
        this.showToast(`방 코드 복사됨: ${this.currentFriendRoom.roomCode}`);
      } catch {
        this.showToast(`방 코드: ${this.currentFriendRoom.roomCode}`);
      }
    };
    this.container.querySelector('#ol-fr-copy-code')?.addEventListener('click', () => void copyRoomCodeOnly());
    this.container.querySelector('#ol-fr-code-text')?.addEventListener('click', () => void copyRoomCodeOnly());
    this.container.querySelector('#ol-fr-copy-link')?.addEventListener('click', async () => {
      if (!this.currentFriendRoom) return;
      const url = `${window.location.origin}/online/room/${this.currentFriendRoom.roomCode}`;
      try {
        await navigator.clipboard.writeText(url);
        this.showToast(`초대 링크 복사됨 · 코드 ${this.currentFriendRoom.roomCode}`);
      } catch {
        this.showToast(`방 코드: ${this.currentFriendRoom.roomCode}`);
      }
    });
    this.container.querySelector('#ol-fr-leave')?.addEventListener('click', async () => {
      if (this.currentFriendRoom) {
        onlineClient.sendWs({ type: 'friend_room_unsubscribe', roomCode: this.currentFriendRoom.roomCode });
      }
      await onlineClient.leaveFriendRoom();
      this.currentFriendRoom = null;
      this.scene = 'home';
      this.render();
    });
    const applyFriendRoomIfChanged = (room: FriendRoomView) => {
      const same =
        this.scene === 'friend_room' &&
        JSON.stringify(this.currentFriendRoom) === JSON.stringify(room);
      this.currentFriendRoom = room;
      if (!same) this.render();
    };
    this.container.querySelector('#ol-fr-ready')?.addEventListener('click', async () => {
      const r = await onlineClient.toggleFriendRoomReady();
      if (r.ok && r.room) applyFriendRoomIfChanged(r.room);
    });
    this.container.querySelector('#ol-fr-start')?.addEventListener('click', async () => {
      const r = await onlineClient.startFriendRoom();
      if (!r.ok) this.showToast(r.error || '대국을 시작할 수 없어요.');
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-fr-add-ai]').forEach((b) => {
      b.addEventListener('click', async () => {
        const slot = Number(b.dataset.frAddAi);
        const sel = this.container.querySelector<HTMLSelectElement>(`[data-fr-ai-sel="${slot}"]`);
        const mid = sel?.value || b.dataset.aiMid || 'aug-bc-s0';
        const r = await onlineClient.setFriendRoomAi(slot, mid);
        if (r.ok && r.room) applyFriendRoomIfChanged(r.room);
      });
    });
    this.container.querySelectorAll<HTMLSelectElement>('[data-fr-swap-ai]').forEach((sel) => {
      sel.addEventListener('change', async () => {
        const slot = Number(sel.dataset.frSwapAi);
        const mid = sel.value;
        if (!mid) return;
        const r = await onlineClient.setFriendRoomAi(slot, mid);
        if (r.ok && r.room) applyFriendRoomIfChanged(r.room);
      });
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-fr-rem-ai]').forEach((b) => {
      b.addEventListener('click', async () => {
        const r = await onlineClient.setFriendRoomAi(Number(b.dataset.frRemAi), null);
        if (r.ok && r.room) applyFriendRoomIfChanged(r.room);
      });
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-fr-kick]').forEach((b) => {
      b.addEventListener('click', async () => {
        const r = await onlineClient.kickFriendRoomSlot(Number(b.dataset.frKick));
        if (r.ok && r.room) applyFriendRoomIfChanged(r.room);
      });
    });

    // Friends Scene
    this.container.querySelector('#of-add-btn')?.addEventListener('click', async () => {
      const target = this.container.querySelector<HTMLInputElement>('#of-search-input')!.value.trim();
      if (!target) return;
      if (/^JK-/i.test(target)) {
        const r = await onlineClient.sendFriendRequest(target);
        this.showToast(r.ok ? '친구 요청을 보냈어요.' : r.error || '요청 실패');
        if (r.ok) {
          await this.refreshFriendsData();
          this.render();
        }
      } else {
        const found = await onlineClient.searchUsers(target);
        if (found.length === 0) {
          this.showToast('일치하는 유저를 찾을 수 없어요.');
          return;
        }
        const r = await onlineClient.sendFriendRequest(found[0].userId);
        this.showToast(r.ok ? `${found[0].nickname}#${found[0].nicknameTag} 님께 요청 전송` : r.error || '요청 실패');
        if (r.ok) {
          await this.refreshFriendsData();
          this.render();
        }
      }
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-fr-acc]').forEach((b) => {
      b.addEventListener('click', async () => {
        await onlineClient.respondFriendRequest(b.dataset.frAcc!, true);
        await this.refreshFriendsData();
        this.render();
      });
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-fr-dec]').forEach((b) => {
      b.addEventListener('click', async () => {
        await onlineClient.respondFriendRequest(b.dataset.frDec!, false);
        await this.refreshFriendsData();
        this.render();
      });
    });
    const spectateByMatchId = async (matchId: string) => {
      const all = await onlineClient.listSpectateMatches();
      const found = all.find((m) => m.matchId === matchId);
      if (!found) {
        this.showToast('관전 가능한 대국 정보를 찾을 수 없어요.');
        return;
      }
      const remSec = Math.max(0, Math.ceil((found.availableAt - onlineClient.getServerNow()) / 1000));
      if (remSec > 0) {
        const mm = String(Math.floor(remSec / 60)).padStart(2, '0');
        const ss = String(remSec % 60).padStart(2, '0');
        this.showToast(`${mm}:${ss} 후부터 관전 입장할 수 있어요.`);
        return;
      }
      this.cb.onEnterSpectate(found);
    };

    const openFriendModal = (targetUserId: string) => {
      void openFriendProfileModal({
        userId: targetUserId,
        canInvite: Boolean(this.currentFriendRoom),
        onInviteToRoom: async (uid) => {
          if (!this.currentFriendRoom) return;
          await onlineClient.inviteFriendToRoom(uid, this.currentFriendRoom.roomCode);
          this.showToast('우인전 초대를 보냈어요.');
        },
        onSpectateMatch: (mid) => {
          void spectateByMatchId(mid);
        },
        onUpdated: () => {
          void this.refreshFriendsData().then(() => this.render());
        },
      });
    };

    this.container.querySelectorAll<HTMLElement>('[data-open-friend-profile]').forEach((row) => {
      row.addEventListener('click', (ev) => {
        if ((ev.target as HTMLElement).closest('button')) return;
        const uid = row.dataset.openFriendProfile;
        if (uid) openFriendModal(uid);
      });
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-fr-profile]').forEach((b) => {
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (b.dataset.frProfile) openFriendModal(b.dataset.frProfile);
      });
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-fr-del]').forEach((b) => {
      b.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        await onlineClient.removeFriend(b.dataset.frDel!);
        await this.refreshFriendsData();
        this.render();
      });
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-fr-inv]').forEach((b) => {
      b.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        if (!this.currentFriendRoom) return;
        await onlineClient.inviteFriendToRoom(b.dataset.frInv!, this.currentFriendRoom.roomCode);
        b.textContent = '초대됨';
        b.disabled = true;
      });
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-fr-spec]').forEach((b) => {
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (b.dataset.frSpec) void spectateByMatchId(b.dataset.frSpec);
      });
    });
    this.container.querySelector('#prof-my-guestbook')?.addEventListener('click', () => {
      openFriendModal(user.id);
    });

    // Spectate Scene
    this.container.querySelector('#ol-refresh-spectate')?.addEventListener('click', async () => {
      this.spectateList = await onlineClient.listSpectateMatches();
      this.render();
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-spec-id]').forEach((b) => {
      b.addEventListener('click', () => {
        const target = this.spectateList.find((x) => x.matchId === b.dataset.specId);
        if (!target) return;
        const remSec = Math.max(0, Math.ceil((target.availableAt - onlineClient.getServerNow()) / 1000));
        if (remSec > 0) {
          const mm = String(Math.floor(remSec / 60)).padStart(2, '0');
          const ss = String(remSec % 60).padStart(2, '0');
          this.showToast(`${mm}:${ss} 후부터 관전 입장할 수 있어요.`);
          return;
        }
        this.cb.onEnterSpectate(target);
      });
    });

    // Paipu Scene
    const openOnlinePaipu = async (mid: string) => {
      const detail = await onlineClient.getOnlinePaipu(mid);
      if (!detail) {
        this.showToast('패보를 찾을 수 없어요.');
        return;
      }
      this.cb.onOpenOnlinePaipu(detail);
    };
    this.container.querySelector('#op-id-open')?.addEventListener('click', () => {
      const id = this.container.querySelector<HTMLInputElement>('#op-id-input')!.value.trim();
      if (id) void openOnlinePaipu(id);
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-open-paipu]').forEach((b) => {
      b.addEventListener('click', () => void openOnlinePaipu(b.dataset.openPaipu!));
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-copy-paipu]').forEach((b) => {
      b.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(b.dataset.copyPaipu!);
          this.showToast(`패보 ID 복사됨: ${b.dataset.copyPaipu}`);
        } catch {
          // ignore
        }
      });
    });

    // Rank Scene
    this.container.querySelectorAll<HTMLButtonElement>('[data-lb-mode]').forEach((b) => {
      b.addEventListener('click', async () => {
        this.leaderboardMode = b.dataset.lbMode as 'overall' | 'full_only';
        const lb = await onlineClient.getLeaderboard(this.leaderboardMode);
        this.leaderboardEntries = lb.entries;
        this.render();
      });
    });
    this.container.querySelectorAll<HTMLElement>('[data-lb-stats-uid]').forEach((el) => {
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const uid = el.dataset.lbStatsUid;
        if (!uid) return;
        openOnlineStatsModal({
          userId: uid,
          fallbackName: el.dataset.lbStatsName || undefined,
          initialMode: 'ranked',
          initialLength: this.leaderboardMode === 'full_only' ? 'full' : 'all',
        });
      });
    });

    // Profile Scene — Detailed MCR Stats Panel
    const bindProfileStatsHost = () => {
      const host = this.container.querySelector<HTMLElement>('#ol-profile-stats-host');
      if (!host || !this.profileStats) return;
      bindOnlineStatsPanelEvents(host, this.profileStatsState, () => {
        if (!this.profileStats) return;
        const liveHost = this.container.querySelector<HTMLElement>('#ol-profile-stats-host');
        if (!liveHost) return;
        liveHost.innerHTML = renderOnlineStatsPanelHtml(this.profileStats, this.profileStatsState, {
          hideProfileHeader: true,
        });
        bindProfileStatsHost();
      });
    };
    bindProfileStatsHost();

    // Embedded Online Lobby Settings Scene (stays inside `/online` without leaving to Play settings!)
    if (this.scene === 'settings') {
      const settingsHost = this.container.querySelector<HTMLElement>('#ol-embedded-settings-host');
      if (settingsHost) {
        void renderSettingsView(settingsHost, {
          embeddedInOnline: true,
          onThemeChanged: () => this.cb.onThemeChanged?.(),
          onCheckUpdate: this.cb.onCheckUpdate,
          hasAvailableUpdate: this.cb.hasAvailableUpdate,
          latestUpdateVersion: this.cb.latestUpdateVersion,
        });
      }
    }

    // Profile Scene
    const profAvatarPicker = bindProfileIconPicker(this.container, 'ol-prof-avatar', {
      getVoiceId: () =>
        this.container.querySelector<HTMLSelectElement>('#prof-voice')?.value ?? user.avatarVoiceId,
      onPick: (_iconId, resolvedUrl) => {
        const heroImg = this.container.querySelector<HTMLImageElement>('#ol-prof-hero-avatar');
        if (heroImg) heroImg.src = resolvedUrl;
      },
    });
    this.container.querySelector('#prof-voice')?.addEventListener('change', (e) => {
      const vid = (e.target as HTMLSelectElement).value;
      playAudio.playActionVoice(vid, 'hu');
      profAvatarPicker.syncVoice(vid);
    });
    this.container.querySelector('#prof-copy-code')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(user.friendCode);
        this.showToast(`친구 코드 복사됨: ${user.friendCode}`);
      } catch {
        this.showToast(user.friendCode);
      }
    });
    this.container.querySelector('#prof-save-btn')?.addEventListener('click', async () => {
      const nickInput = this.container.querySelector<HTMLInputElement>('#prof-nick')!;
      const voiceSel = this.container.querySelector<HTMLSelectElement>('#prof-voice')!;
      const r = await onlineClient.updateProfile({
        nickname: nickInput.disabled ? undefined : nickInput.value.trim(),
        avatarVoiceId: voiceSel.value,
        avatarIconId: profAvatarPicker.getValue(),
      });
      this.showToast(r.ok ? '프로필이 저장되었어요.' : r.error);
    });
    this.container.querySelector('#prof-link-discord')?.addEventListener('click', () => {
      onlineClient.startDiscordAuth('link');
    });
    this.container.querySelector('#prof-logout-btn')?.addEventListener('click', () => {
      onlineClient.logout();
      this.scene = 'home';
      this.render();
    });
  }

  dispose(): void {
    this.unsubState?.();
    this.unsubMsg?.();
    if (this.onNativeDiscordAuth) {
      window.removeEventListener('mp-discord-auth-complete', this.onNativeDiscordAuth);
      this.onNativeDiscordAuth = null;
    }
    if (this.onOpenRulesEvent) {
      window.removeEventListener('mp-open-online-rules', this.onOpenRulesEvent);
      this.onOpenRulesEvent = null;
    }
    if (this.onKeyDown) {
      window.removeEventListener('keydown', this.onKeyDown);
      this.onKeyDown = null;
    }
    this.tcRangePicker?.dispose();
    this.tcRangePicker = null;
    this.rippleCanvas?.dispose();
    this.rippleCanvas = null;
    if (this.clockTimer) clearInterval(this.clockTimer);
    if (this.toastTimer) clearTimeout(this.toastTimer);
  }
}
