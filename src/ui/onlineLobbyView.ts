/**
 * Dedicated Online Multiplayer Lobby (`온라인 대전 로비`) for 작연(雀宴 · Mahjong Party).
 *
 * Layout inspired by Mahjong Soul (`스크린샷 2027-01-01 020650.png`) adapted to Jakyeon:
 *  - Top-left: Tier crest emblem + Season 0 badge + Nickname + Rating progress
 *  - Top-right: Live server status + Rankings + Notifications + Return to AI Lobby
 *  - Left stage: Character persona showcase (4 voice actors) + interactive dialogue & voice
 *  - Right banners: 3 prominent shrine-style banners (`단위전` · `대회전` · `우인전`)
 *  - Bottom dock: `친구` · `관전 (10분 딜레이)` · `패보` · `순위` · `프로필`
 *  - Floating overlays: Ranked queue bar, 15s Ready Check, 2-min (120s) AI-fill consent, Friend invite toast
 */

import { MATCH_LENGTH_LABELS, type MatchLength } from '../mcr/mcrGame.ts';
import { onlineClient, type OnlineClientState } from '../online/onlineClient.ts';
import type {
  FriendRoomView,
  OnlinePaipuDetailResponse,
  ServerWsMessage,
  SpectateMatchSummary,
  TournamentSummary,
} from '../online/protocol.ts';
import { CURRENT_SEASON, computeTierProgress, getTierByCode, renderTierEmblemSvg } from '../online/tierMeta.ts';
import { CHARACTER_VOICES, playAudio } from '../render/playAudio.ts';
import type { OnlineMatchMode } from '../session/types.ts';
import {
  openOnlineFriendsModal,
  openOnlineLeaderboardModal,
  openOnlinePaipuModal,
  openOnlineProfileModal,
  openOnlineSpectateModal,
} from './onlineSocialModals.ts';

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const CHARACTER_PERSONAS: Record<
  string,
  { name: string; title: string; line: string; accent: string; badge: string }
> = {
  zundamon: {
    name: '즌다몬',
    title: '청풍의 국표 수행자',
    line: '오늘도 국표 마작 수행을 시작하죠! 일장전 한 판 가볼까요?',
    accent: '#22c55e',
    badge: '枝',
  },
  kasukabe_tsumugi: {
    name: '츠무기',
    title: '명랑한 작연의 안내인',
    line: '레이팅도 좋고 친구들과 우인전도 최고예요! 준비되셨나요?',
    accent: '#f59e0b',
    badge: '紬',
  },
  shikoku_metan: {
    name: '메탄',
    title: '홍염의 승부사',
    line: '81역의 정점을 향해— 시즌 0 작성(雀聖)의 자리를 노려 보죠.',
    accent: '#ec4899',
    badge: '紅',
  },
  meimei_himari: {
    name: '히마리',
    title: '침착한 수읽기의 달인',
    line: '5+20초의 긴장감 속에서 냉정한 수읽기를 보여 주세요.',
    accent: '#8b5cf6',
    badge: '陽',
  },
};

export interface OnlineLobbyCallbacks {
  onBackToAiLobby: () => void;
  onEnterOnlineMatch: (info: { matchId: string; mode: OnlineMatchMode; matchLength: MatchLength }) => void;
  onEnterSpectate: (match: SpectateMatchSummary) => void;
  onOpenOnlinePaipu: (detail: OnlinePaipuDetailResponse) => void;
}

export class OnlineLobbyController {
  private container: HTMLElement;
  private cb: OnlineLobbyCallbacks;
  private unsubState: (() => void) | null = null;
  private unsubMsg: (() => void) | null = null;
  private clockTimer: ReturnType<typeof setInterval> | null = null;

  private clientState: OnlineClientState = onlineClient.getState();
  private serverReachable: boolean | null = null;
  private activePanel: 'none' | 'ranked' | 'tournament' | 'friend_hub' | 'friend_room' = 'none';
  private authTab: 'guest' | 'login' = 'guest';
  private authError = '';
  private toastText = '';
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  // Ranked multi-length queue options (default: official 16-round Full!)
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
    bestScore: number;
    totalScore: number;
  }> = [];
  private friendInvites: Array<{
    fromNickname: string;
    roomCode: string;
    title: string;
  }> = [];
  private pendingFriendCount = 0;

  constructor(container: HTMLElement, cb: OnlineLobbyCallbacks, opts?: { initialRoomCode?: string }) {
    this.container = container;
    this.cb = cb;

    this.unsubState = onlineClient.subscribeState((st) => {
      this.clientState = st;
      this.render();
    });
    this.unsubMsg = onlineClient.subscribeMessages((msg) => this.handleServerMsg(msg));
    this.clockTimer = setInterval(() => this.tickDynamicTimers(), 500);

    void this.bootstrap(opts?.initialRoomCode);
  }

  private async bootstrap(initialRoomCode?: string): Promise<void> {
    const health = await onlineClient.checkServerHealth();
    this.serverReachable = health.ok;
    if (onlineClient.getToken()) {
      const me = await onlineClient.refreshMe();
      if (me) {
        onlineClient.connect();
        await this.refreshPendingFriendBadge();
        if (initialRoomCode) {
          const joined = await onlineClient.joinFriendRoom(initialRoomCode);
          if (joined.ok && joined.room) {
            this.currentFriendRoom = joined.room;
            this.activePanel = 'friend_room';
            onlineClient.sendWs({ type: 'friend_room_subscribe', roomCode: joined.room.roomCode });
          }
        }
      }
    }
    this.render();
  }

  private async refreshPendingFriendBadge(): Promise<void> {
    try {
      const list = await onlineClient.listFriends();
      this.pendingFriendCount = list.filter((f) => f.status === 'pending_in').length;
    } catch {
      // ignore
    }
  }

  private showToast(text: string): void {
    this.toastText = text;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.toastText = '';
      this.render();
    }, 3600);
    this.render();
  }

  private handleServerMsg(msg: ServerWsMessage): void {
    if (msg.type === 'queue_state') {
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
      this.render();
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
      this.currentFriendRoom = msg.room;
      this.activePanel = 'friend_room';
      this.render();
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
      this.showToast(`${msg.fromUser.nickname} 님이 우인전(${msg.roomCode})에 초대했어요!`);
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
  }

  private renderAuthGateHtml(): string {
    const offlineBanner =
      this.serverReachable === false
        ? `<div class="mp-lobby-notice is-warn" style="margin-bottom:14px">
             <div>
               <strong>온라인 서버에 연결할 수 없어요</strong>
               <p>서버가 점검 중이거나 아직 배포 전이에요. 로컬 테스트 중이라면 <code>server</code>를 실행해 주세요.</p>
             </div>
             <button type="button" class="mp-btn mp-btn-sm" id="ol-retry-health">다시 확인</button>
           </div>`
        : '';

    return `
      <div class="ol-auth-stage">
        <div class="ol-auth-card">
          <div class="ol-auth-head">
            <span class="mp-pill">${esc(CURRENT_SEASON.fullLabelKo)} · 5+20초 단위전</span>
            <h2>작연 온라인 대전 로비</h2>
            <p class="mp-sub">닉네임만으로 바로 시작하고, 원할 때 이메일 계정으로 연동해 PC·모바일에서 레이팅을 이어가세요.</p>
          </div>
          ${offlineBanner}
          <div class="mp-seg-group" style="margin-bottom:14px">
            <button type="button" class="mp-seg-btn ${this.authTab === 'guest' ? 'is-active' : ''}" data-auth-tab="guest">닉네임 즉시 시작</button>
            <button type="button" class="mp-seg-btn ${this.authTab === 'login' ? 'is-active' : ''}" data-auth-tab="login">이메일 로그인</button>
          </div>
          ${
            this.authTab === 'guest'
              ? `<div class="mp-form-stack">
                  <label>사용할 닉네임 (2~12자)
                    <input id="ol-guest-nick" class="mp-input" maxlength="12" placeholder="예: 치즈나베" />
                  </label>
                  <label>대표 캐릭터 · 보이스
                    <select id="ol-guest-voice" class="mp-select">
                      ${CHARACTER_VOICES.map((v) => `<option value="${v.id}">${v.label}</option>`).join('')}
                    </select>
                  </label>
                  <button type="button" class="mp-btn mp-btn-primary mp-btn-xl" id="ol-guest-start">온라인 로비 입장 ▶</button>
                </div>`
              : `<div class="mp-form-stack">
                  <label>이메일
                    <input id="ol-login-email" type="email" class="mp-input" placeholder="you@example.com" />
                  </label>
                  <label>비밀번호
                    <input id="ol-login-pw" type="password" class="mp-input" placeholder="비밀번호 입력" />
                  </label>
                  <button type="button" class="mp-btn mp-btn-primary mp-btn-xl" id="ol-login-submit">로그인 ▶</button>
                </div>`
          }
          ${this.authError ? `<div class="mp-form-msg is-err" style="margin-top:10px">${esc(this.authError)}</div>` : ''}
          <div class="ol-auth-foot">
            <button type="button" class="mp-link-btn" id="ol-back-ai">← 로컬 AI 대국으로 돌아가기</button>
          </div>
        </div>
      </div>
    `;
  }

  private renderSubPanelHtml(): string {
    if (this.activePanel === 'none') return '';
    const user = this.clientState.user!;
    const prog = computeTierProgress(user.rating, user.tierCode);
    const qCounts = this.clientState.queueCounts;

    if (this.activePanel === 'ranked') {
      const lengthDefs: Array<{ id: MatchLength; name: string; sub: string; badge: string }> = [
        { id: 'full', name: '일장전 (16국)', sub: '공식 국표마작 표준 · 레이팅 100% 반영 (K=36)', badge: '★ 원칙 추천' },
        { id: 'half', name: '반장전 (8국)', sub: '25분대 템포 · 레이팅 55% 반영 (K=20)', badge: '55%' },
        { id: 'east', name: '동풍전 (4국)', sub: '빠른 워밍업 · 레이팅 28% 반영 (K=10)', badge: '28%' },
      ];
      return `
        <div class="mp-modal-overlay" id="ol-panel-overlay">
          <div class="mp-modal mp-online-modal is-wide">
            <div class="mp-modal-head">
              <h3>⚔️ 단위전 · ${esc(CURRENT_SEASON.fullLabelKo)} (5+20초)</h3>
              <button type="button" class="mp-icon-btn" id="ol-panel-close">✕</button>
            </div>
            <div class="mp-modal-body">
              <div class="ol-ranked-head">
                ${renderTierEmblemSvg(user.tierCode, 46)}
                <div>
                  <strong>${esc(prog.tier.labelKo)} · ${user.rating} R</strong>
                  <div class="mp-sub">단일 레이팅 통합 매칭 · 복수 길이 동시 대기 가능 (일장전 우선) · 2분 초과 시 동의 하 AI 보충</div>
                </div>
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
                        <div class="olc-q">현재 대기 <b>${qCounts[ld.id] ?? 0}</b>명</div>
                      </div>
                    </label>`;
                  })
                  .join('')}
              </div>
              <div class="mp-modal-foot">
                <button type="button" class="mp-btn" id="ol-panel-close-2">닫기</button>
                <button type="button" class="mp-btn mp-btn-primary" id="ol-start-ranked-queue" ${this.queueState.inQueue ? 'disabled' : ''}>
                  ${this.queueState.inQueue ? '매칭 대기 중…' : '▶ 단위전 매칭 시작'}
                </button>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    if (this.activePanel === 'tournament') {
      const selT = this.tournaments.find((t) => t.id === this.selectedTournamentId) ?? null;
      return `
        <div class="mp-modal-overlay" id="ol-panel-overlay">
          <div class="mp-modal mp-online-modal is-wide">
            <div class="mp-modal-head">
              <h3>🏆 대회전</h3>
              <button type="button" class="mp-icon-btn" id="ol-panel-close">✕</button>
            </div>
            <div class="mp-modal-body">
              <div class="of-add-row" style="margin-bottom:12px">
                <input id="ol-t-code" class="mp-input" placeholder="대회 코드 입력 (예: T8K2Q9)" />
                <button type="button" class="mp-btn mp-btn-primary mp-btn-sm" id="ol-t-join-code">코드로 참가</button>
              </div>

              <details class="ol-create-details">
                <summary>+ 새 대회 개설하기</summary>
                <div class="mp-form-stack" style="margin-top:8px">
                  <input id="ol-tc-title" class="mp-input" maxlength="40" placeholder="대회 제목 (예: 시즌 0 주말 국표 마작 대회)" />
                  <div class="mp-form-row">
                    <label>대국 길이
                      <select id="ol-tc-len" class="mp-select">
                        <option value="full" selected>일장전 (16국)</option>
                        <option value="half">반장전 (8국)</option>
                        <option value="east">동풍전 (4국)</option>
                      </select>
                    </label>
                    <label>순위 집계 방식
                      <select id="ol-tc-rule" class="mp-select">
                        <option value="best_3_consec" selected>연속 3전 최고 합계</option>
                        <option value="best_5_consec">연속 5전 최고 합계</option>
                        <option value="total">전체 누적 점수</option>
                      </select>
                    </label>
                  </div>
                  <button type="button" class="mp-btn mp-btn-primary mp-btn-sm" id="ol-tc-submit">대회 개설</button>
                </div>
              </details>

              <div class="os-list" style="margin-top:12px">
                ${
                  this.tournaments.length === 0
                    ? '<div class="mp-empty-box">개설된 대회가 아직 없어요. 위에서 첫 대회를 열어 보세요!</div>'
                    : this.tournaments
                        .map(
                          (t) => `<div class="os-card">
                            <div class="os-top">
                              <strong>${esc(t.title)}</strong>
                              <span class="mp-pill">${MATCH_LENGTH_LABELS[t.matchLength]} · 코드 ${esc(t.joinCode)}</span>
                            </div>
                            <div class="mp-sub">주최 ${esc(t.hostNickname)} · 참가자 ${t.participantCount}명 · 대기 ${t.queuedCount}명</div>
                            <div class="os-foot">
                              <button type="button" class="mp-btn mp-btn-xs" data-t-standings="${esc(t.id)}">순위표</button>
                              ${
                                t.joined
                                  ? `<button type="button" class="mp-btn mp-btn-primary mp-btn-sm" data-t-queue="${esc(t.id)}">▶ 대회 매칭</button>`
                                  : `<button type="button" class="mp-btn mp-btn-sm" data-t-join-id="${esc(t.joinCode)}">참가 신청</button>`
                              }
                            </div>
                          </div>`,
                        )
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
                              .map(
                                (r) => `<div class="olb-row">
                                  <span class="olb-rank">${r.rank}</span>
                                  <div class="olb-name"><b>${esc(r.nickname)}</b> <small>#${esc(r.nicknameTag)}</small></div>
                                  <b class="olb-rating">${r.bestScore >= 0 ? `+${r.bestScore}` : r.bestScore}점</b>
                                  <small>${r.gamesPlayed}전</small>
                                </div>`,
                              )
                              .join('')
                      }
                    </div>`
                  : ''
              }
            </div>
          </div>
        </div>
      `;
    }

    if (this.activePanel === 'friend_hub') {
      return `
        <div class="mp-modal-overlay" id="ol-panel-overlay">
          <div class="mp-modal mp-online-modal is-wide">
            <div class="mp-modal-head">
              <h3>🏮 우인전 (친구 방 만들기 · 코드 입장)</h3>
              <button type="button" class="mp-icon-btn" id="ol-panel-close">✕</button>
            </div>
            <div class="mp-modal-body">
              <div class="of-add-row" style="margin-bottom:14px">
                <input id="ol-fr-join-code" class="mp-input" maxlength="8" placeholder="6자리 방 코드 입력 (예: A7K9Q2)" />
                <button type="button" class="mp-btn mp-btn-primary mp-btn-sm" id="ol-fr-join-btn">코드 입장</button>
              </div>

              <div class="op-section">
                <h4>새 우인전 방 만들기</h4>
                <div class="mp-form-stack">
                  <input id="ol-fr-title" class="mp-input" maxlength="28" value="${esc(user.nickname)}의 우인전" />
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
                        <option value="5:20" selected>5+20초 (단위전 표준)</option>
                        <option value="10:30">10+30초 (여유)</option>
                        <option value="3:10">3+10초 (스피드)</option>
                        <option value="0:0">무제한</option>
                      </select>
                    </label>
                  </div>
                  <div class="mp-form-row">
                    <label>관전 딜레이
                      <select id="ol-fr-delay" class="mp-select">
                        <option value="600" selected>10분 딜레이 (기본)</option>
                        <option value="180">3분 딜레이</option>
                        <option value="0">실시간 (딜레이 없음)</option>
                      </select>
                    </label>
                    <label class="mp-toggle" style="align-self:end">
                      <input type="checkbox" id="ol-fr-public" checked />
                      <span>공개 방 목록에 표시</span>
                    </label>
                  </div>
                  <button type="button" class="mp-btn mp-btn-primary" id="ol-fr-create-btn">🏮 방 만들기</button>
                </div>
              </div>

              <div class="op-section">
                <h4>열려 있는 공개 우인전 (${this.publicFriendRooms.length})</h4>
                ${
                  this.publicFriendRooms.length === 0
                    ? '<div class="mp-sub">현재 공개 대기 중인 우인전 방이 없어요.</div>'
                    : `<div class="os-list">${this.publicFriendRooms
                        .map((rm) => {
                          const occupied = rm.seats.filter((s) => s.kind !== 'empty').length;
                          return `<div class="os-card">
                            <div class="os-top">
                              <strong>${esc(rm.title)}</strong>
                              <span class="mp-pill">${MATCH_LENGTH_LABELS[rm.matchLength]} · ${occupied}/4명</span>
                            </div>
                            <div class="os-foot">
                              <small>코드 <code>${esc(rm.roomCode)}</code> · ${rm.timeBaseSec > 0 ? `${rm.timeBaseSec}+${rm.timeBankSec}초` : '무제한'}</small>
                              <button type="button" class="mp-btn mp-btn-primary mp-btn-xs" data-fr-quick-join="${esc(rm.roomCode)}">입장</button>
                            </div>
                          </div>`;
                        })
                        .join('')}</div>`
                }
              </div>
            </div>
          </div>
        </div>
      `;
    }

    if (this.activePanel === 'friend_room' && this.currentFriendRoom) {
      const rm = this.currentFriendRoom;
      const isHost = rm.hostUserId === user.id;
      const mySeat = rm.seats.find((s) => s.kind === 'human' && s.userId === user.id);
      return `
        <div class="mp-modal-overlay" id="ol-panel-overlay">
          <div class="mp-modal mp-online-modal is-wide">
            <div class="mp-modal-head">
              <h3>🏮 ${esc(rm.title)} · 방 코드 <code>${esc(rm.roomCode)}</code></h3>
              <button type="button" class="mp-btn mp-btn-xs" id="ol-fr-copy-link">초대 링크 복사</button>
            </div>
            <div class="mp-modal-body">
              <div class="mp-sub" style="margin-bottom:10px">
                ${MATCH_LENGTH_LABELS[rm.matchLength]} · ${rm.timeBaseSec > 0 ? `${rm.timeBaseSec}+${rm.timeBankSec}초` : '무제한'} · 관전 딜레이 ${Math.round(rm.spectateDelaySec / 60)}분
              </div>
              <div class="ol-fr-seats">
                ${rm.seats
                  .map((s) => {
                    if (s.kind === 'empty') {
                      return `<div class="ol-fr-seat is-empty">
                        <span>좌석 ${s.slot + 1} · 빈자리</span>
                        ${
                          isHost
                            ? `<button type="button" class="mp-btn mp-btn-xs" data-fr-add-ai="${s.slot}">+ AI 채우기</button>`
                            : ''
                        }
                      </div>`;
                    }
                    if (s.kind === 'ai') {
                      return `<div class="ol-fr-seat is-ai">
                        <div><strong>${esc(s.nickname)}</strong> <span class="mp-pill">AI</span></div>
                        ${isHost ? `<button type="button" class="mp-btn mp-btn-xs" data-fr-rem-ai="${s.slot}">비우기</button>` : '<span class="mp-pill is-ok">준비 완료</span>'}
                      </div>`;
                    }
                    return `<div class="ol-fr-seat is-human">
                      <div>
                        <strong>${esc(s.nickname)}</strong>
                        ${s.userId === rm.hostUserId ? '<span class="mp-pill">방장</span>' : ''}
                        <small>${s.tierCode ? getTierByCode(s.tierCode).shortKo : ''} ${s.rating ?? 1500}R</small>
                      </div>
                      <div class="of-actions">
                        <span class="mp-pill ${s.ready ? 'is-ok' : ''}">${s.ready ? '준비 완료' : '대기 중'}</span>
                        ${isHost && s.userId !== user.id ? `<button type="button" class="mp-btn mp-btn-xs" data-fr-kick="${s.slot}">내보내기</button>` : ''}
                      </div>
                    </div>`;
                  })
                  .join('')}
              </div>
              <div class="mp-modal-foot">
                <button type="button" class="mp-btn" id="ol-fr-invite-friends">👥 친구 초대</button>
                <button type="button" class="mp-btn" id="ol-fr-leave">방 나가기</button>
                ${
                  isHost
                    ? `<button type="button" class="mp-btn mp-btn-primary" id="ol-fr-start">▶ 대국 시작</button>`
                    : `<button type="button" class="mp-btn mp-btn-primary" id="ol-fr-ready">${mySeat?.ready ? '준비 취소' : '준비 완료'}</button>`
                }
              </div>
            </div>
          </div>
        </div>
      `;
    }

    return '';
  }

  private renderProposalOverlaysHtml(): string {
    const parts: string[] = [];
    if (this.readyCheck) {
      const rc = this.readyCheck;
      const rem = Math.max(0, Math.ceil((rc.expiresAt - onlineClient.getServerNow()) / 1000));
      parts.push(`
        <div class="mp-modal-overlay">
          <div class="mp-modal mp-online-modal">
            <div class="mp-modal-head"><h3>⚔️ 매칭 성사! 대국 수락 확인</h3></div>
            <div class="mp-modal-body" style="text-align:center">
              <p><b>${MATCH_LENGTH_LABELS[rc.matchLength]}</b> (5+20초) 4인 매칭이 잡혔어요!</p>
              <div class="ol-big-clock" id="ol-rc-left">${rem}초</div>
              <div class="mp-sub">수락 인원: <b>${rc.acceptedCount} / ${rc.totalHumans}</b></div>
            </div>
            <div class="mp-modal-foot">
              <button type="button" class="mp-btn" id="ol-rc-decline" ${rc.myAccepted ? 'disabled' : ''}>거절</button>
              <button type="button" class="mp-btn mp-btn-primary" id="ol-rc-accept" ${rc.myAccepted ? 'disabled' : ''}>${rc.myAccepted ? '수락 완료 · 대기 중…' : '✓ 수락하기'}</button>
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
          <div class="mp-modal mp-online-modal">
            <div class="mp-modal-head"><h3>🤖 2분 초과 · AI 보충 동의 확인</h3></div>
            <div class="mp-modal-body" style="text-align:center">
              <p>대기 인원이 부족해 빈자리 <b>${ao.aiCount}석</b>을 서버 AI로 채워 <b>${MATCH_LENGTH_LABELS[ao.matchLength]}</b>을 바로 시작할 수 있어요.</p>
              <p class="mp-sub">인간 ${ao.humanCount}명 + AI ${ao.aiCount}명 · 레이팅 변동폭 <b>${ao.ratingScalePct}%</b> 적용 (2000R 상한)</p>
              <div class="ol-big-clock" id="ol-ai-left">${rem}초</div>
              <div class="mp-sub">동의 인원: <b>${ao.acceptedCount} / ${ao.humanCount}</b> (전원 동의 시 시작)</div>
            </div>
            <div class="mp-modal-foot">
              <button type="button" class="mp-btn" id="ol-ai-decline" ${ao.myAccepted ? 'disabled' : ''}>계속 인간 대기</button>
              <button type="button" class="mp-btn mp-btn-primary" id="ol-ai-accept" ${ao.myAccepted ? 'disabled' : ''}>${ao.myAccepted ? '동의 완료…' : '✓ AI 보충으로 시작'}</button>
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
      this.container.innerHTML = this.renderAuthGateHtml();
      this.bindAuthEvents();
      return;
    }

    const prog = computeTierProgress(user.rating, user.tierCode);
    const persona = CHARACTER_PERSONAS[user.avatarVoiceId] ?? CHARACTER_PERSONAS.zundamon;
    const totalQueued =
      (this.clientState.queueCounts.full ?? 0) +
      (this.clientState.queueCounts.half ?? 0) +
      (this.clientState.queueCounts.east ?? 0);

    const inviteToastHtml =
      this.friendInvites.length > 0
        ? `<div class="ol-invite-banner">
            <span>🏮 <b>${esc(this.friendInvites[0].fromNickname)}</b> 님의 우인전 초대 (${esc(this.friendInvites[0].roomCode)})</span>
            <div class="of-actions">
              <button type="button" class="mp-btn mp-btn-primary mp-btn-xs" id="ol-accept-invite">입장</button>
              <button type="button" class="mp-btn mp-btn-xs" id="ol-dismiss-invite">닫기</button>
            </div>
          </div>`
        : '';

    const activeMatchBanner = user.activeMatchId
      ? `<div class="ol-resume-banner">
          <span>⚡ 진행 중인 온라인 대국(<code>${esc(user.activeMatchId)}</code>)이 있어요!</span>
          <button type="button" class="mp-btn mp-btn-primary mp-btn-sm" id="ol-resume-active-match">▶ 대국 즉시 복귀</button>
        </div>`
      : '';

    const queueFloatingBar = this.queueState.inQueue
      ? `<div class="ol-queue-bar">
          <div class="oqb-left">
            <span class="oqb-spinner"></span>
            <b>${this.queueState.tournamentId ? '대회전' : '단위전'} 매칭 중</b>
            <span>${this.queueState.lengths.map((l) => MATCH_LENGTH_LABELS[l]).join(' · ')}</span>
            <span id="ol-queue-elapsed">00:00</span>
            <small>${this.queueState.currentWindowR ? `±${this.queueState.currentWindowR}R 탐색` : '전체 레이팅 탐색'}</small>
          </div>
          <button type="button" class="mp-btn mp-btn-sm" id="ol-cancel-queue">매칭 취소</button>
        </div>`
      : '';

    this.container.innerHTML = `
      <div class="ol-shell" style="--persona-col:${persona.accent}">
        <div class="ol-bg-backdrop" aria-hidden="true"></div>

        <header class="ol-topbar">
          <button type="button" class="ol-profile-pill" id="ol-open-profile" title="프로필 · 닉네임 · 계정 연동">
            <div class="ol-emblem-wrap">${renderTierEmblemSvg(user.tierCode, 46)}</div>
            <div class="ol-prof-text">
              <div class="ol-prof-top">
                <span class="ol-season-chip">${esc(CURRENT_SEASON.labelKo)}</span>
                <span class="ol-tier-lbl" style="color:${prog.tier.accentColor}">${esc(prog.tier.labelKo)}</span>
                <span class="ol-rating-val">${user.rating} R</span>
              </div>
              <div class="ol-prof-nick">${esc(user.nickname)}<small>#${esc(user.nicknameTag)}</small></div>
            </div>
          </button>

          <div class="ol-top-right">
            <div class="ol-live-chip" title="현재 온라인 접속자 · 대국 중">
              <span class="ol-dot ${this.clientState.connected ? 'is-on' : ''}"></span>
              <span>접속 <b>${this.clientState.onlineCount}</b> · 대국 <b>${this.clientState.playingCount}</b></span>
            </div>
            <button type="button" class="ol-top-ico-btn" id="ol-top-rank">🏅 순위</button>
            <button type="button" class="ol-top-ico-btn" id="ol-top-friends">👥 친구${this.pendingFriendCount > 0 ? `<em class="ol-badge-dot">${this.pendingFriendCount}</em>` : ''}</button>
            <button type="button" class="ol-top-ico-btn is-ai-back" id="ol-top-ai">🤖 AI 연습</button>
          </div>
        </header>

        ${activeMatchBanner}
        ${inviteToastHtml}
        ${queueFloatingBar}
        ${this.toastText ? `<div class="ol-toast">${esc(this.toastText)}</div>` : ''}

        <div class="ol-stage">
          <section class="ol-character-stage">
            <div class="ol-char-halo" aria-hidden="true"></div>
            <div class="ol-char-card" id="ol-char-talk" title="클릭해 캐릭터 보이스 듣기">
              <div class="ol-char-crest">${persona.badge}</div>
              <div class="ol-char-name">${esc(persona.name)}</div>
              <div class="ol-char-title">${esc(persona.title)}</div>
            </div>
            <div class="ol-dialogue-box">
              <p>${esc(persona.line)}</p>
              <div class="ol-dialogue-foot">
                <span class="mp-sub">${esc(CURRENT_SEASON.fullLabelKo)} · 공식 일장전 5+20초</span>
                <button type="button" class="mp-btn mp-btn-xs" id="ol-cycle-char">캐릭터 변경</button>
              </div>
            </div>
          </section>

          <section class="ol-banners-col" aria-label="온라인 대전 모드 선택">
            <button type="button" class="ol-mode-banner is-ranked" id="ol-btn-ranked">
              <div class="omb-ornament">段</div>
              <div class="omb-text">
                <span class="omb-kicker">5+20초 · 레이팅 단일 매칭 · 대기 ${totalQueued}명</span>
                <strong>단위전</strong>
                <small>일장전(원칙) · 반장전 · 동풍전 · 시즌 0 티어 승급</small>
              </div>
              <span class="omb-arrow">▶</span>
            </button>

            <button type="button" class="ol-mode-banner is-tournament" id="ol-btn-tournament">
              <div class="omb-ornament">會</div>
              <div class="omb-text">
                <span class="omb-kicker">공식 · 커스텀 대회 · 코드 참가</span>
                <strong>대회전</strong>
                <small>연속 3전 최고 합계 · 실시간 대회 순위표</small>
              </div>
              <span class="omb-arrow">▶</span>
            </button>

            <button type="button" class="ol-mode-banner is-friend" id="ol-btn-friend">
              <div class="omb-ornament">友</div>
              <div class="omb-text">
                <span class="omb-kicker">6자리 방 코드 · 빈자리 AI 채우기</span>
                <strong>우인전</strong>
                <small>친구와 커스텀 룰 · 시간제 · 관전 딜레이 자유 설정</small>
              </div>
              <span class="omb-arrow">▶</span>
            </button>
          </section>
        </div>

        <nav class="ol-bottom-dock" aria-label="온라인 로비 메뉴">
          <button type="button" class="ol-dock-item" id="ol-dock-friends">
            <span class="odi-ico">👥</span>
            <span class="odi-lbl">친구${this.pendingFriendCount > 0 ? ` (${this.pendingFriendCount})` : ''}</span>
          </button>
          <button type="button" class="ol-dock-item" id="ol-dock-spectate">
            <span class="odi-ico">👁️</span>
            <span class="odi-lbl">관전 <em>10분</em></span>
          </button>
          <button type="button" class="ol-dock-item" id="ol-dock-paipu">
            <span class="odi-ico">📜</span>
            <span class="odi-lbl">패보</span>
          </button>
          <button type="button" class="ol-dock-item" id="ol-dock-rank">
            <span class="odi-ico">🏅</span>
            <span class="odi-lbl">순위</span>
          </button>
          <button type="button" class="ol-dock-item" id="ol-dock-profile">
            <span class="odi-ico">👤</span>
            <span class="odi-lbl">프로필</span>
          </button>
        </nav>

        ${this.renderSubPanelHtml()}
        ${this.renderProposalOverlaysHtml()}
      </div>
    `;

    this.bindLobbyEvents();
    this.tickDynamicTimers();
  }

  private bindAuthEvents(): void {
    this.container.querySelector('#ol-back-ai')?.addEventListener('click', () => this.cb.onBackToAiLobby());
    this.container.querySelector('#ol-retry-health')?.addEventListener('click', () => void this.bootstrap());
    this.container.querySelectorAll<HTMLButtonElement>('[data-auth-tab]').forEach((b) => {
      b.addEventListener('click', () => {
        this.authTab = b.dataset.authTab as 'guest' | 'login';
        this.authError = '';
        this.render();
      });
    });

    this.container.querySelector('#ol-guest-start')?.addEventListener('click', async () => {
      const nick = this.container.querySelector<HTMLInputElement>('#ol-guest-nick')!.value.trim();
      const voice = this.container.querySelector<HTMLSelectElement>('#ol-guest-voice')!.value;
      this.authError = '';
      const r = await onlineClient.createGuest(nick, voice);
      if (!r.ok) {
        this.authError = r.error;
        this.render();
      }
    });

    this.container.querySelector('#ol-login-submit')?.addEventListener('click', async () => {
      const email = this.container.querySelector<HTMLInputElement>('#ol-login-email')!.value.trim();
      const pw = this.container.querySelector<HTMLInputElement>('#ol-login-pw')!.value;
      this.authError = '';
      const r = await onlineClient.loginWithEmail(email, pw);
      if (!r.ok) {
        this.authError = r.error;
        this.render();
      }
    });
  }

  private bindLobbyEvents(): void {
    const user = this.clientState.user;
    if (!user) return;

    const openProfile = () => openOnlineProfileModal(() => this.render());
    const openFriends = () =>
      void openOnlineFriendsModal({
        activeFriendRoomCode: this.currentFriendRoom?.roomCode ?? null,
        onSpectateMatch: async (matchId) => {
          const all = await onlineClient.listSpectateMatches();
          const found = all.find((m) => m.matchId === matchId);
          if (found) this.cb.onEnterSpectate(found);
          else this.showToast('관전 가능한 대국 정보를 찾을 수 없어요.');
        },
      });
    const openRank = () => void openOnlineLeaderboardModal();
    const openSpectate = () => void openOnlineSpectateModal((m) => this.cb.onEnterSpectate(m));
    const openPaipu = () => void openOnlinePaipuModal((d) => this.cb.onOpenOnlinePaipu(d));

    this.container.querySelector('#ol-open-profile')?.addEventListener('click', openProfile);
    this.container.querySelector('#ol-dock-profile')?.addEventListener('click', openProfile);
    this.container.querySelector('#ol-top-friends')?.addEventListener('click', openFriends);
    this.container.querySelector('#ol-dock-friends')?.addEventListener('click', openFriends);
    this.container.querySelector('#ol-top-rank')?.addEventListener('click', openRank);
    this.container.querySelector('#ol-dock-rank')?.addEventListener('click', openRank);
    this.container.querySelector('#ol-dock-spectate')?.addEventListener('click', openSpectate);
    this.container.querySelector('#ol-dock-paipu')?.addEventListener('click', openPaipu);
    this.container.querySelector('#ol-top-ai')?.addEventListener('click', () => this.cb.onBackToAiLobby());

    this.container.querySelector('#ol-char-talk')?.addEventListener('click', () => {
      playAudio.playActionVoice(user.avatarVoiceId, 'hu');
    });
    this.container.querySelector('#ol-cycle-char')?.addEventListener('click', async () => {
      const idx = CHARACTER_VOICES.findIndex((v) => v.id === user.avatarVoiceId);
      const next = CHARACTER_VOICES[(idx + 1) % CHARACTER_VOICES.length];
      playAudio.playActionVoice(next.id, 'pon');
      await onlineClient.updateProfile({ avatarVoiceId: next.id });
    });

    this.container.querySelector('#ol-resume-active-match')?.addEventListener('click', () => {
      if (!user.activeMatchId) return;
      this.cb.onEnterOnlineMatch({
        matchId: user.activeMatchId,
        mode: 'ranked',
        matchLength: 'full',
      });
    });

    this.container.querySelector('#ol-accept-invite')?.addEventListener('click', async () => {
      const inv = this.friendInvites.shift();
      if (!inv) return;
      const r = await onlineClient.joinFriendRoom(inv.roomCode);
      if (r.ok && r.room) {
        this.currentFriendRoom = r.room;
        this.activePanel = 'friend_room';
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

    // Main 3 banners
    this.container.querySelector('#ol-btn-ranked')?.addEventListener('click', () => {
      this.activePanel = 'ranked';
      this.render();
    });
    this.container.querySelector('#ol-btn-tournament')?.addEventListener('click', async () => {
      this.activePanel = 'tournament';
      this.tournaments = await onlineClient.listTournaments();
      this.render();
    });
    this.container.querySelector('#ol-btn-friend')?.addEventListener('click', async () => {
      if (this.currentFriendRoom) {
        this.activePanel = 'friend_room';
      } else {
        this.activePanel = 'friend_hub';
        this.publicFriendRooms = await onlineClient.listPublicFriendRooms();
      }
      this.render();
    });

    // Queue cancel
    this.container.querySelector('#ol-cancel-queue')?.addEventListener('click', () => {
      onlineClient.sendWs({ type: 'queue_leave' });
    });

    // Ready Check / AI Fill consent buttons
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

    // Sub-panel close
    const closePanel = () => {
      this.activePanel = 'none';
      this.render();
    };
    this.container.querySelector('#ol-panel-close')?.addEventListener('click', closePanel);
    this.container.querySelector('#ol-panel-close-2')?.addEventListener('click', closePanel);
    this.container.querySelector('#ol-panel-overlay')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget && this.activePanel !== 'friend_room') closePanel();
    });

    // Ranked sub-panel events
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
        this.activePanel = 'none';
        this.render();
      }
    });

    // Tournament sub-panel events
    this.container.querySelector('#ol-t-join-code')?.addEventListener('click', async () => {
      const code = this.container.querySelector<HTMLInputElement>('#ol-t-code')!.value.trim();
      if (!code) return;
      const r = await onlineClient.joinTournament(code);
      if (r.ok) {
        this.tournaments = await onlineClient.listTournaments();
        this.showToast('✓ 대회 참가 신청이 완료되었어요!');
      } else {
        this.showToast(r.error || '참가 실패');
      }
    });
    this.container.querySelector('#ol-tc-submit')?.addEventListener('click', async () => {
      const title = this.container.querySelector<HTMLInputElement>('#ol-tc-title')!.value.trim();
      const matchLength = this.container.querySelector<HTMLSelectElement>('#ol-tc-len')!.value as MatchLength;
      const scoringRule = this.container.querySelector<HTMLSelectElement>('#ol-tc-rule')!.value as any;
      const r = await onlineClient.createTournament({ title, matchLength, scoringRule });
      if (r.ok) {
        this.tournaments = await onlineClient.listTournaments();
        this.showToast(`✓ 대회 개설 완료! 코드: ${r.tournament?.joinCode}`);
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
        this.activePanel = 'none';
        this.render();
      });
    });

    // Friend Room Hub & Waiting Room events
    this.container.querySelector('#ol-fr-create-btn')?.addEventListener('click', async () => {
      const title = this.container.querySelector<HTMLInputElement>('#ol-fr-title')!.value.trim();
      const matchLength = this.container.querySelector<HTMLSelectElement>('#ol-fr-len')!.value as MatchLength;
      const [bStr, bkStr] = this.container.querySelector<HTMLSelectElement>('#ol-fr-time')!.value.split(':');
      const spectateDelaySec = Number(this.container.querySelector<HTMLSelectElement>('#ol-fr-delay')!.value);
      const isPublic = this.container.querySelector<HTMLInputElement>('#ol-fr-public')!.checked;
      const r = await onlineClient.createFriendRoom({
        title,
        matchLength,
        timeBaseSec: Number(bStr),
        timeBankSec: Number(bkStr),
        spectateDelaySec,
        isPublic,
      });
      if (r.ok && r.room) {
        this.currentFriendRoom = r.room;
        this.activePanel = 'friend_room';
        onlineClient.sendWs({ type: 'friend_room_subscribe', roomCode: r.room.roomCode });
        this.render();
      } else {
        this.showToast(r.error || '방 생성 실패');
      }
    });

    const joinByCode = async (code: string) => {
      if (!code.trim()) return;
      const r = await onlineClient.joinFriendRoom(code);
      if (r.ok && r.room) {
        this.currentFriendRoom = r.room;
        this.activePanel = 'friend_room';
        onlineClient.sendWs({ type: 'friend_room_subscribe', roomCode: r.room.roomCode });
        this.render();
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

    this.container.querySelector('#ol-fr-copy-link')?.addEventListener('click', async () => {
      if (!this.currentFriendRoom) return;
      const url = `${window.location.origin}/online/room/${this.currentFriendRoom.roomCode}`;
      try {
        await navigator.clipboard.writeText(url);
        this.showToast(`초대 링크 복사됨: ${this.currentFriendRoom.roomCode}`);
      } catch {
        this.showToast(`방 코드: ${this.currentFriendRoom.roomCode}`);
      }
    });
    this.container.querySelector('#ol-fr-invite-friends')?.addEventListener('click', openFriends);
    this.container.querySelector('#ol-fr-leave')?.addEventListener('click', async () => {
      if (this.currentFriendRoom) {
        onlineClient.sendWs({ type: 'friend_room_unsubscribe', roomCode: this.currentFriendRoom.roomCode });
      }
      await onlineClient.leaveFriendRoom();
      this.currentFriendRoom = null;
      this.activePanel = 'none';
      this.render();
    });
    this.container.querySelector('#ol-fr-ready')?.addEventListener('click', async () => {
      const r = await onlineClient.toggleFriendRoomReady();
      if (r.ok && r.room) {
        this.currentFriendRoom = r.room;
        this.render();
      }
    });
    this.container.querySelector('#ol-fr-start')?.addEventListener('click', async () => {
      const r = await onlineClient.startFriendRoom();
      if (!r.ok) this.showToast(r.error || '대국을 시작할 수 없어요.');
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-fr-add-ai]').forEach((b) => {
      b.addEventListener('click', async () => {
        const r = await onlineClient.setFriendRoomAi(Number(b.dataset.frAddAi), 'builtin-tactical');
        if (r.ok && r.room) {
          this.currentFriendRoom = r.room;
          this.render();
        }
      });
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-fr-rem-ai]').forEach((b) => {
      b.addEventListener('click', async () => {
        const r = await onlineClient.setFriendRoomAi(Number(b.dataset.frRemAi), null);
        if (r.ok && r.room) {
          this.currentFriendRoom = r.room;
          this.render();
        }
      });
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-fr-kick]').forEach((b) => {
      b.addEventListener('click', async () => {
        const r = await onlineClient.kickFriendRoomSlot(Number(b.dataset.frKick));
        if (r.ok && r.room) {
          this.currentFriendRoom = r.room;
          this.render();
        }
      });
    });
  }

  dispose(): void {
    this.unsubState?.();
    this.unsubMsg?.();
    if (this.clockTimer) clearInterval(this.clockTimer);
    if (this.toastTimer) clearTimeout(this.toastTimer);
  }
}
