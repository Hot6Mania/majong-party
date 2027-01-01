/**
 * Online Social, Profile, Friends, 10-Min Spectate, Online Paipu, Leaderboard & Report Modals
 * for 작연(雀宴 · Mahjong Party) — Zero Emojis, Concentric Pond-Ripple & Ink Seal UI Philosophy.
 */

import { MATCH_LENGTH_LABELS } from '../mcr/mcrGame.ts';
import { onlineClient } from '../online/onlineClient.ts';
import {
  ONLINE_STAMPS,
  resolveProfileIconUrl,
  type FriendProfileDetailResponse,
  type OnlinePaipuDetailResponse,
  type SpectateMatchSummary,
} from '../online/protocol.ts';
import { renderRippleIcon } from '../online/rippleIcons.ts';
import {
  CURRENT_SEASON,
  TIER_GROUP_LANTERN_COUNTS,
  TIER_LADDER,
  computeTierProgress,
  getTierByCode,
  renderTierEmblemSvg,
} from '../online/tierMeta.ts';
import { CHARACTER_VOICES, playAudio } from '../render/playAudio.ts';
import { bindProfileIconPicker, renderProfileIconPickerHtml } from './avatarPickerUi.ts';
import { openOnlineStatsModal } from './onlineStatsPanel.ts';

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

function mountModal(id: string, html: string): HTMLElement {
  document.getElementById(id)?.remove();
  const wrap = document.createElement('div');
  wrap.id = id;
  wrap.className = 'mp-modal-overlay';
  wrap.innerHTML = html;
  wrap.addEventListener('click', (e) => {
    if (e.target === wrap) wrap.remove();
  });
  document.body.appendChild(wrap);
  wrap.querySelector('[data-close-modal]')?.addEventListener('click', () => wrap.remove());
  return wrap;
}

/**
 * Tier Ladder Modal (`등급 기준표 & 강등 완충 시스템`):
 * Opens immediately when clicking ANY rank emblem (`.mp-tier-emblem`) or rank badge across the app!
 */
export function openTierLadderModal(opts?: {
  highlightTierCode?: string | null;
  myTierCode?: string | null;
  onGoRules?: () => void;
}): void {
  const myTierCode = opts?.myTierCode ?? onlineClient.getState().user?.tierCode ?? null;
  const focusCode = opts?.highlightTierCode ?? null;

  const modal = mountModal(
    'mp-tier-ladder-modal',
    `<div class="mp-modal mui-modal mp-online-modal is-wide is-ripple-modal mp-tier-ladder-modal">
      <div class="mui-modal-head">
        <h2>${renderRippleIcon('shield', 18)} 등급 기준표 &amp; 강등 완충 시스템</h2>
        <button type="button" class="mui-close-btn" data-close-modal aria-label="닫기"><span>✕</span></button>
      </div>
      <div class="mp-modal-body">
        <div class="ol-rule-sec-head" style="margin-bottom:8px">
          <span class="mp-pill">승급 즉시 반영 · 강등 50R 완충 (마스터 60R · 연주 80R)</span>
          <span class="mp-pill">${esc(CURRENT_SEASON.fullLabelKo)}</span>
        </div>
        <p class="mp-sub" style="margin:0 0 12px">승급 기준 레이팅에 도달하면 즉시 승급하며, 승급 직후 1~2판 패배로 바로 떨어지지 않도록 <b>50 R(마스터 60 R · 연주 80 R) 강등 보호 구간</b>이 적용됩니다. 또한 등급이 오를수록 온라인 로비 연못에 떠다니는 <b>유등(灯籠)</b>이 브론즈 4개에서 연주 10개까지 하나씩 늘어납니다.</p>
        <div class="ol-tier-grid">
          ${TIER_LADDER.slice()
            .reverse()
            .map((t) => {
              const isMine = t.code === myTierCode;
              const isClicked = Boolean(focusCode && t.code === focusCode && !isMine);
              const demoteTxt = t.demoteBelow < 0 ? '강등 없음' : `${t.demoteBelow} R 미만 시 강등`;
              const lanternCnt = TIER_GROUP_LANTERN_COUNTS[t.group] ?? 4;
              return `<div class="ol-tier-row-card ${isMine ? 'is-mine' : ''}${isClicked ? ' is-focus-tier' : ''}" data-tier-group="${t.group}">
                <div class="otrc-emblem">${renderTierEmblemSvg(t.code, 34)}</div>
                <div class="otrc-body">
                  <div class="otrc-top">
                    <strong class="otrc-tier-name">${esc(t.labelKo)}</strong>
                    ${isMine ? '<span class="mp-pill is-ok">내 등급</span>' : isClicked ? '<span class="mp-pill">선택 등급</span>' : ''}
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
      </div>
      <div class="mp-modal-foot mui-arch-actions">
        <button type="button" class="mui-arch-btn" id="tl-go-rules-btn"><span>${renderRippleIcon('shield', 13)} 규칙 · 레이팅 전체 안내</span></button>
        <button type="button" class="mui-arch-btn is-primary" data-close-modal><span>닫기</span></button>
      </div>
    </div>`,
  );

  modal.querySelector('#tl-go-rules-btn')?.addEventListener('click', () => {
    modal.remove();
    if (opts?.onGoRules) {
      opts.onGoRules();
    } else if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('mp-open-online-rules'));
    }
  });
}

/**
 * Friend Profile, Live Match Spectate & Guestbook Modal (`친구 프로필 · 방명록`).
 * Opens whenever clicking a friend in the Friends list (or clicking `내 방명록`).
 */
export async function openFriendProfileModal(opts: {
  userId: string;
  canInvite?: boolean;
  onInviteToRoom?: (userId: string) => Promise<void>;
  onSpectateMatch?: (matchId: string) => void;
  onUpdated?: () => void;
}): Promise<void> {
  installTierEmblemClickDelegate();
  const me = onlineClient.getState().user;
  const modal = mountModal(
    'mp-friend-profile-modal',
    `<div class="mp-modal mui-modal mp-online-modal is-wide is-ripple-modal fp-modal">
      <div class="mui-modal-head">
        <h2>${renderRippleIcon('profile', 18)} 프로필 · 방명록</h2>
        <button type="button" class="mui-close-btn" data-close-modal aria-label="닫기"><span>✕</span></button>
      </div>
      <div class="mp-modal-body" id="fp-body">
        <div class="oms-loading">프로필과 방명록을 불러오는 중이에요…</div>
      </div>
    </div>`,
  );

  const body = modal.querySelector<HTMLElement>('#fp-body')!;
  let profile: FriendProfileDetailResponse | null = null;
  let submitting = false;
  let errText = '';
  let pickerOpen = false;
  let draftText = '';

  const presLabel = (p: FriendProfileDetailResponse['presence']): string => {
    if (p === 'in_match') return '<span class="of-dot is-match"></span> 대국 중';
    if (p === 'queue') return '<span class="of-dot is-wait"></span> 매칭 대기';
    if (p === 'friend_room') return '<span class="of-dot is-live"></span> 우인전 대기';
    if (p === 'lobby') return '<span class="of-dot is-live"></span> 온라인 로비';
    return '<span class="of-dot"></span> 오프라인';
  };

  const renderContent = () => {
    if (!profile) {
      body.innerHTML = `<div class="mp-empty-box">프로필 정보를 불러오지 못했어요.</div>`;
      return;
    }
    const p = profile;
    const prog = computeTierProgress(p.rating, p.tierCode);
    const totalRankGames = Math.max(1, p.rankCounts.reduce((a, b) => a + b, 0));
    const avgRank =
      p.rankedGames > 0
        ? (
            (p.rankCounts[0] + p.rankCounts[1] * 2 + p.rankCounts[2] * 3 + p.rankCounts[3] * 4) /
            totalRankGames
          ).toFixed(2)
        : '-';
    const isSelf = p.friendshipStatus === 'self';
    const canWriteGb = isSelf || p.friendshipStatus === 'accepted';
    const now = onlineClient.getServerNow();

    let liveMatchHtml = '';
    if (p.activeMatch) {
      const m = p.activeMatch;
      const modeKo =
        m.mode === 'ranked' ? '단위전' : m.mode === 'tournament' ? '대회전' : '우인전';
      const lenKo = MATCH_LENGTH_LABELS[m.matchLength] || '일장전';
      const remSec =
        m.spectatable && m.availableAt ? Math.max(0, Math.ceil((m.availableAt - now) / 1000)) : 0;
      const mm = String(Math.floor(remSec / 60)).padStart(2, '0');
      const ss = String(remSec % 60).padStart(2, '0');
      const specBtnHtml = m.spectatable
        ? `<button type="button" class="mp-btn mp-btn-primary mp-btn-sm" id="fp-spectate-btn">
            ${renderRippleIcon('spectate', 14)} ${remSec > 0 ? `관전 가능까지 ${mm}:${ss}` : '실시간 관전 입장'}
          </button>`
        : `<span class="mp-pill">관전 비허용 대국</span>`;

      liveMatchHtml = `
        <div class="fp-live-match">
          <div class="fp-lm-head">
            <div class="fp-lm-title">
              <span class="of-dot is-match"></span>
              <strong>현재 대국 중 · ${modeKo} · ${lenKo}</strong>
              <span class="mp-pill">${m.roundIndex + 1}/${m.totalRounds}국 진행</span>
            </div>
            ${specBtnHtml}
          </div>
          <div class="fp-lm-players">
            ${m.playerNames.map((n) => `<span class="fp-lm-seat">${esc(n)}</span>`).join('')}
          </div>
        </div>
      `;
    }

    body.innerHTML = `
      <div class="fp-hero-card">
        <span class="osp-corner tl" aria-hidden="true"></span>
        <span class="osp-corner tr" aria-hidden="true"></span>
        <span class="osp-corner bl" aria-hidden="true"></span>
        <span class="osp-corner br" aria-hidden="true"></span>
        <div class="op-hero-avatar-box">
          <img src="${esc(resolveProfileIconUrl(p.avatarIconId, p.avatarVoiceId))}" alt="" class="op-hero-avatar-img" draggable="false" />
        </div>
        <div class="op-emblem">${renderTierEmblemSvg(p.tierCode, 58)}</div>
        <div class="op-meta">
          <div class="op-nick-line">
            <strong>${esc(p.nickname)}</strong><span class="op-tag">#${esc(p.nicknameTag)}</span>
            <span class="oms-tier-seal" data-open-tier-ladder="1" data-tier-code="${esc(p.tierCode)}" data-tier-group="${prog.tier.group}" title="클릭해 등급 기준표 보기">${esc(prog.tier.labelKo)}</span>
            <span class="fp-pres-badge">${presLabel(p.presence)}</span>
          </div>
          <div class="op-rating-line">
            <b>${p.rating} R</b>
            <small>최고 ${p.peakRating} R · 친구 코드 <button type="button" class="mp-friend-code-chip is-sm" data-copy-friend-code="${esc(p.friendCode)}" title="클릭해 친구 코드 복사"><span>${esc(p.friendCode)}</span>${renderRippleIcon('copy', 11)}</button></small>
          </div>
          <div class="fp-quick-stats">
            <span>단위전 <b>${p.rankedGames}전</b></span>
            <span>평순 <b>${avgRank}위</b></span>
            <span>평균 MP <b>${p.rankedGames > 0 ? p.avgTablePoints.toFixed(2) : '-'}</b></span>
            <span>1·2·3·4위 <b>${p.rankCounts.join('/')}</b></span>
          </div>
          ${p.bio ? `<div class="fp-bio-quote">“${esc(p.bio)}”</div>` : ''}
        </div>
      </div>

      ${liveMatchHtml}

      <div class="fp-actions-row">
        <button type="button" class="mp-btn mp-btn-sm" id="fp-open-stats-btn">대전 상세 스탯 · 레이팅 그래프</button>
        ${
          !isSelf && opts.canInvite && p.presence !== 'offline'
            ? `<button type="button" class="mp-btn mp-btn-primary mp-btn-sm" id="fp-invite-btn">우인전 초대</button>`
            : ''
        }
        ${
          p.friendshipStatus === 'none'
            ? `<button type="button" class="mp-btn mp-btn-primary mp-btn-sm" id="fp-add-friend-btn">친구 요청</button>`
            : ''
        }
      </div>

      <div class="fp-guestbook">
        <div class="fp-gb-head">
          <h4>${isSelf ? '내 방명록' : `${esc(p.nickname)}님의 방명록`} <span class="mp-pill">${p.guestbook.length}</span></h4>
          <small class="mp-sub">${canWriteGb ? '한 줄 인사나 대국 후기를 남겨 보세요 (최대 160자)' : '등록된 친구가 되면 방명록을 남길 수 있어요'}</small>
        </div>
        ${
          canWriteGb
            ? `<div class="fp-gb-form-wrap">
                <div class="fp-gb-form">
                  <input id="fp-gb-input" class="mp-input" maxlength="160" value="${esc(draftText)}" placeholder="방명록 메시지를 입력해 주세요…" />
                  <button type="button" class="mui-gb-act-btn ${pickerOpen ? 'is-on' : ''}" id="fp-gb-emo-toggle" title="스탬프 선택 (누르면 바로 전송)"><span><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg> 스탬프</span></button>
                  <button type="button" class="mui-gb-act-btn is-submit" id="fp-gb-submit" ${submitting ? 'disabled' : ''}><span>남기기</span></button>
                </div>
                <div class="mui-gb-picker ${pickerOpen ? 'is-open' : ''}">
                  <div class="mui-gb-stamp-grid">
                    ${ONLINE_STAMPS.map(
                      (st) => `<button type="button" class="mui-gb-stamp-btn" data-fp-stamp="${st.id}" title="${esc(st.label)} · 누르면 바로 전송" ${submitting ? 'disabled' : ''}>
                        <img src="${st.img}" alt="${esc(st.label)}" draggable="false" />
                      </button>`,
                    ).join('')}
                  </div>
                </div>
              </div>`
            : ''
        }
        ${errText ? `<div class="mp-form-msg is-err" style="margin-bottom:6px">${esc(errText)}</div>` : ''}
        <div class="fp-gb-list">
          ${
            p.guestbook.length === 0
              ? `<div class="mp-empty-box">아직 방명록 글이 없어요. 첫 인사를 남겨 보세요!</div>`
              : p.guestbook
                  .map((g) => {
                    const canDel = Boolean(me && (me.id === g.authorUserId || me.id === p.userId));
                    const authorTier = getTierByCode(g.authorTierCode);
                    return `<div class="fp-gb-row">
                      <img src="${esc(resolveProfileIconUrl(g.authorAvatarIconId, g.authorAvatarVoiceId))}" alt="" class="fp-gb-avatar" draggable="false" />
                      <div class="fp-gb-main">
                        <div class="fp-gb-meta">
                          <strong>${esc(g.authorNickname)}</strong>
                          <small>#${esc(g.authorNicknameTag)}</small>
                          <span class="fp-gb-tier" data-tier-group="${authorTier.group}">${esc(authorTier.shortKo)}</span>
                          <time>${fmtDate(g.createdAt)}</time>
                          ${canDel ? `<button type="button" class="fp-gb-del" data-gb-del="${g.id}" title="삭제">삭제</button>` : ''}
                        </div>
                        ${g.stampId ? `<img src="${esc(resolveProfileIconUrl(g.stampId, ''))}" alt="" class="mui-gb-msg-stamp" draggable="false" />` : ''}
                        ${g.message ? `<div class="fp-gb-msg">${esc(g.message)}</div>` : ''}
                      </div>
                    </div>`;
                  })
                  .join('')
          }
        </div>
      </div>
    `;

    body.querySelector('#fp-open-stats-btn')?.addEventListener('click', () => {
      openOnlineStatsModal({
        userId: p.userId,
        fallbackName: p.nickname,
        initialMode: 'ranked',
        initialLength: 'all',
      });
    });

    body.querySelector('#fp-spectate-btn')?.addEventListener('click', () => {
      if (!p.activeMatch) return;
      if (opts.onSpectateMatch) {
        modal.remove();
        opts.onSpectateMatch(p.activeMatch.matchId);
      }
    });

    body.querySelector('#fp-invite-btn')?.addEventListener('click', async (ev) => {
      if (!opts.onInviteToRoom) return;
      const btn = ev.currentTarget as HTMLButtonElement;
      btn.disabled = true;
      await opts.onInviteToRoom(p.userId);
      btn.textContent = '초대됨';
    });

    body.querySelector('#fp-add-friend-btn')?.addEventListener('click', async (ev) => {
      const btn = ev.currentTarget as HTMLButtonElement;
      btn.disabled = true;
      const r = await onlineClient.sendFriendRequest(p.userId);
      if (r.ok) {
        btn.textContent = '요청 보냄';
        opts.onUpdated?.();
      } else {
        errText = r.error || '요청 실패';
        renderContent();
      }
    });

    const submitGb = async () => {
      const inp = body.querySelector<HTMLInputElement>('#fp-gb-input');
      const txt = inp?.value.trim() || '';
      if (!txt || submitting) return;
      submitting = true;
      errText = '';
      draftText = txt;
      renderContent();
      const r = await onlineClient.postGuestbook(p.userId, txt, '');
      submitting = false;
      if (r.ok) {
        draftText = '';
        pickerOpen = false;
        profile = await onlineClient.getFriendProfile(p.userId);
      } else {
        errText = r.error;
      }
      renderContent();
    };

    const gbInp = body.querySelector<HTMLInputElement>('#fp-gb-input');
    gbInp?.addEventListener('input', () => {
      draftText = gbInp.value;
    });
    body.querySelector('#fp-gb-emo-toggle')?.addEventListener('click', () => {
      draftText = gbInp?.value ?? draftText;
      pickerOpen = !pickerOpen;
      renderContent();
    });
    body.querySelectorAll<HTMLButtonElement>('[data-fp-stamp]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (submitting) return;
        const sid = b.dataset.fpStamp || '';
        if (!sid) return;
        draftText = gbInp?.value ?? draftText;
        submitting = true;
        errText = '';
        pickerOpen = false;
        renderContent();
        const r = await onlineClient.postGuestbook(p.userId, '', sid);
        submitting = false;
        if (r.ok) {
          profile = await onlineClient.getFriendProfile(p.userId);
        } else {
          errText = r.error;
        }
        renderContent();
      });
    });
    body.querySelector('#fp-gb-submit')?.addEventListener('click', () => void submitGb());
    gbInp?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        void submitGb();
      }
    });
    body.querySelectorAll<HTMLButtonElement>('[data-gb-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.gbDel);
        if (!Number.isFinite(id)) return;
        const r = await onlineClient.deleteGuestbook(id);
        if (r.ok) {
          profile = await onlineClient.getFriendProfile(p.userId);
          renderContent();
        }
      });
    });
  };

  profile = await onlineClient.getFriendProfile(opts.userId);
  if (modal.isConnected) renderContent();
}

let tierDelegateInstalled = false;

async function copyTextWithFallback(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function showInlineCopyToast(msg: string): void {
  const existing = document.getElementById('mp-quick-toast');
  existing?.remove();
  const el = document.createElement('div');
  el.id = 'mp-quick-toast';
  el.className = 'mp-quick-toast';
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2200);
}

/**
 * Install one global click delegate so:
 *  - Clicking ANY rank emblem (`.mp-tier-emblem`) or `[data-open-tier-ladder]` opens the 등급 기준표 modal!
 *  - Clicking ANY `[data-copy-friend-code]` chip immediately copies the friend code & shows feedback!
 */
export function installTierEmblemClickDelegate(): void {
  if (tierDelegateInstalled || typeof document === 'undefined') return;
  tierDelegateInstalled = true;
  document.addEventListener(
    'click',
    (ev) => {
      const target = ev.target as Element | null;
      if (!target || typeof target.closest !== 'function') return;

      const copyHit = target.closest('[data-copy-friend-code]') as HTMLElement | null;
      if (copyHit) {
        const code = copyHit.getAttribute('data-copy-friend-code') || '';
        if (code) {
          ev.preventDefault();
          ev.stopPropagation();
          void copyTextWithFallback(code).then((ok) => {
            copyHit.classList.add('is-copied');
            setTimeout(() => copyHit.classList.remove('is-copied'), 1200);
            showInlineCopyToast(ok ? `친구 코드 복사됨: ${code}` : `친구 코드: ${code}`);
          });
        }
        return;
      }

      const hit = target.closest('.mp-tier-emblem, [data-open-tier-ladder]') as HTMLElement | null;
      if (!hit) return;
      // Ignore emblems inside the tier ladder grid itself
      if (hit.closest('.ol-tier-grid')) return;
      ev.preventDefault();
      ev.stopPropagation();
      const tierCode = hit.getAttribute('data-tier-code') || null;
      openTierLadderModal({
        highlightTierCode: tierCode,
        myTierCode: onlineClient.getState().user?.tierCode ?? null,
      });
    },
    true,
  );
}

/** 1. Player Report Modal (`신고하기`) */
export function openOnlineReportModal(opts: {
  targetUserId: string;
  targetName: string;
  matchId?: string;
  roundIndex?: number;
}): void {
  const modal = mountModal(
    'mp-online-report-modal',
    `<div class="mp-modal mp-online-modal is-ripple-modal">
      <div class="mp-modal-head">
        <h3>${renderRippleIcon('report', 18, 'is-danger-ico')} 플레이어 신고 · ${esc(opts.targetName)}</h3>
        <button type="button" class="mp-icon-btn" data-close-modal aria-label="닫기">×</button>
      </div>
      <div class="mp-modal-body">
        <p class="mp-sub">신고 접수 시 해당 대국의 타임아웃·연결 끊김 텔레메트리와 패보 링크가 자동으로 운영진에게 전달돼요.</p>
        <div class="mp-form-stack">
          <label>신고 사유
            <select id="rep-cat" class="mp-select">
              <option value="stall">고의 지연 (시간 끌기 · 트롤링)</option>
              <option value="cheat">부정행위 의심 (고스팅 · 티밍 · AI 대리)</option>
              <option value="abandon">고의 탈주 · 비매너 이탈</option>
              <option value="nickname">부적절한 닉네임</option>
              <option value="other">기타 위반 사항</option>
            </select>
          </label>
          <label>상세 내용 (3~1000자)
            <textarea id="rep-detail" class="mp-textarea" rows="4" maxlength="1000" placeholder="문제가 발생한 국·상황을 구체적으로 적어 주세요."></textarea>
          </label>
          <div class="mp-form-msg" id="rep-msg"></div>
        </div>
      </div>
      <div class="mp-modal-foot">
        <button type="button" class="mp-btn" data-close-modal>취소</button>
        <button type="button" class="mp-btn mp-btn-danger" id="rep-submit">신고 제출</button>
      </div>
    </div>`,
  );

  const btn = modal.querySelector<HTMLButtonElement>('#rep-submit')!;
  const msg = modal.querySelector<HTMLElement>('#rep-msg')!;
  btn.addEventListener('click', async () => {
    const category = (modal.querySelector<HTMLSelectElement>('#rep-cat')!.value || 'other') as any;
    const detail = modal.querySelector<HTMLTextAreaElement>('#rep-detail')!.value.trim();
    if (detail.length < 3) {
      msg.textContent = '신고 사유를 3자 이상 입력해 주세요.';
      return;
    }
    btn.disabled = true;
    msg.textContent = '접수 중…';
    const r = await onlineClient.submitReport({
      targetUserId: opts.targetUserId,
      matchId: opts.matchId,
      roundIndex: opts.roundIndex,
      category,
      detail,
    });
    if (r.ok) {
      msg.textContent = '신고가 정상 접수되었어요. 검토 후 조치하겠습니다.';
      setTimeout(() => modal.remove(), 1100);
    } else {
      btn.disabled = false;
      msg.textContent = r.error || '신고 접수에 실패했어요.';
    }
  });
}

/** 2. Profile, Nickname Change & Discord Account Link Modal */
export async function openOnlineProfileModal(onUpdated?: () => void): Promise<void> {
  const user = onlineClient.getState().user;
  if (!user) return;
  const providers = await onlineClient.getAuthProviders();
  const prog = computeTierProgress(user.rating, user.tierCode);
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
  const hasGoogle = user.linkedProviders.includes('google');

  const modal = mountModal(
    'mp-online-profile-modal',
    `<div class="mp-modal mp-online-modal is-wide is-ripple-modal">
      <div class="mp-modal-head">
        <h3>${renderRippleIcon('profile', 18)} 내 프로필 · ${esc(CURRENT_SEASON.fullLabelKo)}</h3>
        <button type="button" class="mp-icon-btn" data-close-modal aria-label="닫기">×</button>
      </div>
      <div class="mp-modal-body">
        <div class="op-hero-card">
          <div class="op-hero-avatar-box">
            <img src="${esc(resolveProfileIconUrl(user.avatarIconId, user.avatarVoiceId))}" alt="" class="op-hero-avatar-img" id="prof-modal-hero-avatar" draggable="false" />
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
            <div class="op-progress-bar"><span style="width:${prog.progressPct}%;background:${prog.tier.color}"></span></div>
            <small class="mp-sub">${prog.nextTier ? `${prog.nextTier.labelKo} 승급까지 ${prog.pointsToNext} R` : '최고 등급 달성'}</small>
          </div>
        </div>

        <div class="op-stats-grid">
          <div class="op-stat"><span>단위전 총 판수</span><b>${user.rankedGames}전</b></div>
          <div class="op-stat"><span>일장전 (16국)</span><b>${user.fullGames}전</b></div>
          <div class="op-stat"><span>평균 순위</span><b>${avgRank}위</b></div>
          <div class="op-stat"><span>1 · 2 · 3 · 4위</span><b>${user.rankCounts.join(' / ')}</b></div>
        </div>

        <div class="op-section">
          <h4>닉네임 · 프로필 아이콘 · 대국 보이스</h4>
          <div class="mp-form-row">
            <label>닉네임 (2~12자${canRenameNow ? '' : `, ${renameDaysLeft}일 후 변경 가능`})
              <input id="prof-nick" class="mp-input" maxlength="12" value="${esc(user.nickname)}" ${canRenameNow ? '' : 'disabled'} />
            </label>
            <label>대국 음성 보이스
              <div class="mp-voice-preview-row">
                <select id="prof-voice" class="mp-select">
                  ${CHARACTER_VOICES.map((v) => `<option value="${v.id}" ${v.id === user.avatarVoiceId ? 'selected' : ''}>${v.label}</option>`).join('')}
                </select>
                <button type="button" class="mp-btn mp-btn-sm mp-voice-preview-btn" id="prof-voice-preview" title="선택한 보이스 미리 듣기 (누를 때마다 화료·퐁·치·깡·보화 순환)">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>
                  <span>미리 듣기</span>
                </button>
              </div>
            </label>
          </div>
          ${renderProfileIconPickerHtml({
            idPrefix: 'prof-modal-avatar',
            selectedIconId: user.avatarIconId || '',
            voiceId: user.avatarVoiceId,
            compact: true,
          })}
          <div class="op-btn-row">
            <button type="button" class="mp-btn mp-btn-primary mp-btn-sm" id="prof-save-btn">저장하기</button>
            <button type="button" class="mp-btn mp-btn-sm" id="prof-copy-code">${renderRippleIcon('copy', 14)} 친구 코드 복사</button>
            <span class="mp-form-msg" id="prof-msg"></span>
          </div>
        </div>

        <div class="op-section">
          <h4>소셜 계정 연동 ${hasGoogle ? '<span class="mp-pill is-ok">Google 연동됨</span> ' : ''}${hasDiscord ? '<span class="mp-pill is-ok">Discord 연동됨</span>' : !hasGoogle ? '<span class="mp-pill">게스트 계정</span>' : ''}</h4>
          <p class="mp-sub">Google 또는 Discord 계정을 연동하면 기기를 바꾸거나 앱을 재설치해도 현재 시즌 0 레이팅·친구·패보가 안전하게 유지돼요.</p>
          <div class="op-btn-row" style="flex-wrap:wrap;gap:8px">
            ${
              !hasGoogle
                ? `<button type="button" class="mp-btn mp-btn-google mp-btn-sm" id="prof-link-google">
                     ${renderRippleIcon('google', 16)} Google 계정 연동하기
                   </button>`
                : ''
            }
            ${
              !hasDiscord
                ? `<button type="button" class="mp-btn mp-btn-discord mp-btn-sm" id="prof-link-discord">
                     ${renderRippleIcon('discord', 16)} Discord 계정 연동하기
                   </button>`
                : ''
            }
            ${!providers.googleEnabled && !providers.discordEnabled ? '<small class="mp-sub">서버 OAuth 키 설정 후 즉시 활성화됩니다.</small>' : ''}
          </div>
          <div class="op-btn-row" style="margin-top:10px">
            <button type="button" class="mp-btn mp-btn-sm" id="prof-logout-btn">로그아웃 · 계정 전환</button>
          </div>
        </div>
      </div>
    </div>`,
  );

  const modalAvatarPicker = bindProfileIconPicker(modal, 'prof-modal-avatar', {
    getVoiceId: () =>
      modal.querySelector<HTMLSelectElement>('#prof-voice')?.value ?? user.avatarVoiceId,
    onPick: (_iconId, resolvedUrl) => {
      const heroImg = modal.querySelector<HTMLImageElement>('#prof-modal-hero-avatar');
      if (heroImg) heroImg.src = resolvedUrl;
    },
  });

  const triggerModalVoicePreview = (vid: string) => {
    const btn = modal.querySelector<HTMLButtonElement>('#prof-voice-preview');
    const sample = playAudio.playVoicePreview(vid);
    if (!btn) return;
    btn.classList.remove('is-playing');
    void btn.offsetWidth;
    btn.classList.add('is-playing');
    const sp = btn.querySelector('span');
    if (sp) sp.textContent = sample.label;
    const prevT = Number(btn.dataset.pvTimer || '0');
    if (prevT) clearTimeout(prevT);
    btn.dataset.pvTimer = String(
      window.setTimeout(() => {
        btn.classList.remove('is-playing');
        if (sp) sp.textContent = '미리 듣기';
      }, 950),
    );
  };

  modal.querySelector('#prof-voice')?.addEventListener('change', (e) => {
    const vid = (e.target as HTMLSelectElement).value;
    triggerModalVoicePreview(vid);
    modalAvatarPicker.syncVoice(vid);
  });

  modal.querySelector('#prof-voice-preview')?.addEventListener('click', () => {
    const vid = modal.querySelector<HTMLSelectElement>('#prof-voice')?.value ?? user.avatarVoiceId;
    triggerModalVoicePreview(vid);
  });

  modal.querySelector('#prof-copy-code')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(user.friendCode);
      modal.querySelector('#prof-msg')!.textContent = `복사됨: ${user.friendCode}`;
    } catch {
      modal.querySelector('#prof-msg')!.textContent = user.friendCode;
    }
  });

  modal.querySelector('#prof-save-btn')?.addEventListener('click', async () => {
    const nickInput = modal.querySelector<HTMLInputElement>('#prof-nick')!;
    const voiceSel = modal.querySelector<HTMLSelectElement>('#prof-voice')!;
    const msgEl = modal.querySelector<HTMLElement>('#prof-msg')!;
    msgEl.textContent = '저장 중…';
    const r = await onlineClient.updateProfile({
      nickname: canRenameNow ? nickInput.value.trim() : undefined,
      avatarVoiceId: voiceSel.value,
      avatarIconId: modalAvatarPicker.getValue(),
    });
    if (r.ok) {
      msgEl.textContent = '저장되었어요.';
      onUpdated?.();
    } else {
      msgEl.textContent = r.error;
    }
  });

  modal.querySelector('#prof-link-google')?.addEventListener('click', () => {
    onlineClient.startGoogleAuth('link');
  });

  modal.querySelector('#prof-link-discord')?.addEventListener('click', () => {
    onlineClient.startDiscordAuth('link');
  });

  modal.querySelector('#prof-logout-btn')?.addEventListener('click', () => {
    onlineClient.logout();
    modal.remove();
    onUpdated?.();
  });
}

/** 3. Friends Modal (`친구`) */
export async function openOnlineFriendsModal(opts: {
  activeFriendRoomCode?: string | null;
  onSpectateMatch?: (matchId: string) => void;
}): Promise<void> {
  const modal = mountModal(
    'mp-online-friends-modal',
    `<div class="mp-modal mp-online-modal is-wide is-ripple-modal">
      <div class="mp-modal-head">
        <h3>${renderRippleIcon('friends', 18)} 친구</h3>
        <button type="button" class="mp-icon-btn" data-close-modal aria-label="닫기">×</button>
      </div>
      <div class="mp-modal-body" id="friends-modal-body">
        <div class="mp-sub">친구 목록을 불러오는 중…</div>
      </div>
    </div>`,
  );

  const renderBody = async () => {
    const body = modal.querySelector<HTMLElement>('#friends-modal-body');
    if (!body) return;
    const me = onlineClient.getState().user;
    const friends = await onlineClient.listFriends();
    const incoming = friends.filter((f) => f.status === 'pending_in');
    const accepted = friends.filter((f) => f.status === 'accepted');
    const outgoing = friends.filter((f) => f.status === 'pending_out');

    const presHtml = (p: string) => {
      if (p === 'in_match') return `<span class="of-dot is-live"></span> 대국 중`;
      if (p === 'queue') return `<span class="of-dot is-wait"></span> 매칭 중`;
      if (p === 'friend_room') return `<span class="of-dot is-live"></span> 우인전 대기`;
      if (p === 'lobby') return `<span class="of-dot is-live"></span> 로비`;
      return `<span class="of-dot"></span> 오프라인`;
    };

    body.innerHTML = `
      <div class="of-add-row">
        <input id="of-search-input" class="mp-input" placeholder="친구 코드 (예: JK-482910) 또는 닉네임 입력" />
        <button type="button" class="mp-btn mp-btn-primary mp-btn-sm" id="of-add-btn">친구 요청</button>
      </div>
      <div class="mp-sub of-my-code-row" style="margin-bottom:10px">
        <span>내 친구 코드</span>
        <button type="button" class="mp-friend-code-chip" data-copy-friend-code="${esc(me?.friendCode ?? '')}" title="클릭해 친구 코드 복사">
          <span>${esc(me?.friendCode ?? '')}</span>${renderRippleIcon('copy', 12)}
        </button>
        <span id="of-msg" style="margin-left:6px;color:var(--accent)"></span>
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
        <h4>친구 목록 (${accepted.length})</h4>
        ${
          accepted.length === 0
            ? '<div class="mp-empty-box">아직 등록된 친구가 없어요. 친구 코드를 교환해 우인전과 관전을 즐겨 보세요.</div>'
            : accepted
                .map(
                  (f) => `<div class="of-row">
                    <div>
                      <b>${esc(f.nickname)}</b> <small>#${esc(f.nicknameTag)} · ${getTierByCode(f.tierCode).shortKo} ${f.rating}R</small>
                      <div class="of-pres">${presHtml(f.presence)}</div>
                    </div>
                    <div class="of-actions">
                      ${opts.activeFriendRoomCode && f.presence !== 'offline' ? `<button type="button" class="mp-btn mp-btn-primary mp-btn-xs" data-fr-inv="${esc(f.userId)}">우인전 초대</button>` : ''}
                      ${f.activeMatchId && opts.onSpectateMatch ? `<button type="button" class="mp-btn mp-btn-xs" data-fr-spec="${esc(f.activeMatchId)}">${renderRippleIcon('spectate', 13)} 관전</button>` : ''}
                      <button type="button" class="mp-btn mp-btn-xs" data-fr-del="${esc(f.userId)}">삭제</button>
                    </div>
                  </div>`,
                )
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
    `;

    body.querySelector('#of-add-btn')?.addEventListener('click', async () => {
      const inp = body.querySelector<HTMLInputElement>('#of-search-input')!;
      const msg = body.querySelector<HTMLElement>('#of-msg')!;
      const target = inp.value.trim();
      if (!target) return;
      if (/^JK-/i.test(target)) {
        const r = await onlineClient.sendFriendRequest(target);
        msg.textContent = r.ok ? '친구 요청을 보냈어요.' : r.error || '실패';
        if (r.ok) void renderBody();
      } else {
        const found = await onlineClient.searchUsers(target);
        if (found.length === 0) {
          msg.textContent = '일치하는 유저를 찾을 수 없어요.';
          return;
        }
        const r = await onlineClient.sendFriendRequest(found[0].userId);
        msg.textContent = r.ok ? `${found[0].nickname}#${found[0].nicknameTag} 님께 요청 전송` : r.error || '실패';
        if (r.ok) void renderBody();
      }
    });

    body.querySelectorAll<HTMLButtonElement>('[data-fr-acc]').forEach((b) => {
      b.addEventListener('click', async () => {
        await onlineClient.respondFriendRequest(b.dataset.frAcc!, true);
        void renderBody();
      });
    });
    body.querySelectorAll<HTMLButtonElement>('[data-fr-dec]').forEach((b) => {
      b.addEventListener('click', async () => {
        await onlineClient.respondFriendRequest(b.dataset.frDec!, false);
        void renderBody();
      });
    });
    body.querySelectorAll<HTMLButtonElement>('[data-fr-del]').forEach((b) => {
      b.addEventListener('click', async () => {
        await onlineClient.removeFriend(b.dataset.frDel!);
        void renderBody();
      });
    });
    body.querySelectorAll<HTMLButtonElement>('[data-fr-inv]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!opts.activeFriendRoomCode) return;
        await onlineClient.inviteFriendToRoom(b.dataset.frInv!, opts.activeFriendRoomCode);
        b.textContent = '초대됨';
        b.disabled = true;
      });
    });
    body.querySelectorAll<HTMLButtonElement>('[data-fr-spec]').forEach((b) => {
      b.addEventListener('click', () => {
        modal.remove();
        opts.onSpectateMatch?.(b.dataset.frSpec!);
      });
    });
  };

  await renderBody();
}

/** 4. 10-Minute Delayed Spectate Browser Modal (`관전`) */
export async function openOnlineSpectateModal(
  onStartSpectate: (match: SpectateMatchSummary) => void,
): Promise<void> {
  const modal = mountModal(
    'mp-online-spectate-modal',
    `<div class="mp-modal mp-online-modal is-wide is-ripple-modal">
      <div class="mp-modal-head">
        <h3>${renderRippleIcon('spectate', 18)} 실시간 관전 · 10분 딜레이 보호</h3>
        <button type="button" class="mp-icon-btn" data-close-modal aria-label="닫기">×</button>
      </div>
      <div class="mp-modal-body" id="spec-modal-body">
        <div class="mp-sub">진행 중인 대국을 불러오는 중…</div>
      </div>
    </div>`,
  );

  const body = modal.querySelector<HTMLElement>('#spec-modal-body');
  if (!body) return;
  const list = await onlineClient.listSpectateMatches();
  const now = onlineClient.getServerNow();
  if (list.length === 0) {
    body.innerHTML = `<div class="mp-empty-box">현재 관전 가능한 온라인 대국이 없어요.<br/><small>단위전·대회전·관전 허용 우인전이 시작되면 이곳에 표시돼요.</small></div>`;
    return;
  }
  body.innerHTML = `
    <div class="os-list">
      ${list
        .map((m) => {
          const remSec = Math.max(0, Math.ceil((m.availableAt - now) / 1000));
          const modeTxt = m.mode === 'ranked' ? '단위전' : m.mode === 'tournament' ? '대회전' : '우인전';
          const statusPill =
            remSec > 0
              ? `<span class="mp-pill">10분 딜레이 대기 (${Math.ceil(remSec / 60)}분 후 송출)</span>`
              : `<span class="mp-pill is-ok">바로 관전 가능</span>`;
          return `<div class="os-card">
            <div class="os-top">
              <span class="mp-pill">${modeTxt} · ${MATCH_LENGTH_LABELS[m.matchLength]}</span>
              <span>평균 <b>${m.avgRating} R</b> · ${m.roundIndex + 1}/${m.totalRounds}국</span>
              ${statusPill}
            </div>
            <div class="os-players">
              ${m.players.map((p) => `<span>${esc(p.name)} <b>${p.score >= 0 ? `+${p.score}` : p.score}</b></span>`).join('')}
            </div>
            <div class="os-foot">
              <small>관전자 ${m.spectatorCount}명 · ID ${esc(m.matchId)}</small>
              <button type="button" class="mp-btn mp-btn-primary mp-btn-sm" data-spec-id="${esc(m.matchId)}">관전 입장</button>
            </div>
          </div>`;
        })
        .join('')}
    </div>
  `;
  body.querySelectorAll<HTMLButtonElement>('[data-spec-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = list.find((x) => x.matchId === btn.dataset.specId);
      if (!target) return;
      modal.remove();
      onStartSpectate(target);
    });
  });
}

/** 5. Online Paipu Archive Modal (`패보` -> opens existing PaipuViewerController with On-Device AI Review!) */
export async function openOnlinePaipuModal(
  onOpenOnlinePaipu: (detail: OnlinePaipuDetailResponse) => void,
): Promise<void> {
  const modal = mountModal(
    'mp-online-paipu-modal',
    `<div class="mp-modal mp-online-modal is-wide is-ripple-modal">
      <div class="mp-modal-head">
        <h3>${renderRippleIcon('paipu', 18)} 온라인 패보 · 온디바이스 AI 복기</h3>
        <button type="button" class="mp-icon-btn" data-close-modal aria-label="닫기">×</button>
      </div>
      <div class="mp-modal-body" id="paipu-modal-body">
        <div class="mp-sub">온라인 패보 목록을 불러오는 중…</div>
      </div>
    </div>`,
  );

  const body = modal.querySelector<HTMLElement>('#paipu-modal-body')!;
  const items = await onlineClient.listMyPaipu();

  body.innerHTML = `
    <div class="of-add-row" style="margin-bottom:12px">
      <input id="op-id-input" class="mp-input" placeholder="공유받은 패보 ID 입력 (예: R20270101-123456)" />
      <button type="button" class="mp-btn mp-btn-sm" id="op-id-open">패보 열기</button>
    </div>
    <div class="mp-form-msg" id="op-id-msg"></div>
    ${
      items.length === 0
        ? `<div class="mp-empty-box">아직 저장된 온라인 대국 패보가 없어요.<br/><small>온라인 대국을 마치면 자동으로 저장되며, 온디바이스 딥러닝 AI로 정밀 복기할 수 있어요.</small></div>`
        : `<div class="os-list">
            ${items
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
              .join('')}
          </div>`
    }
  `;

  const openById = async (mid: string) => {
    const msg = body.querySelector<HTMLElement>('#op-id-msg')!;
    msg.textContent = '패보를 불러오는 중…';
    const detail = await onlineClient.getOnlinePaipu(mid);
    if (!detail) {
      msg.textContent = '패보를 찾을 수 없어요.';
      return;
    }
    modal.remove();
    onOpenOnlinePaipu(detail);
  };

  body.querySelector('#op-id-open')?.addEventListener('click', () => {
    const id = body.querySelector<HTMLInputElement>('#op-id-input')!.value.trim();
    if (id) void openById(id);
  });
  body.querySelectorAll<HTMLButtonElement>('[data-open-paipu]').forEach((b) => {
    b.addEventListener('click', () => void openById(b.dataset.openPaipu!));
  });
  body.querySelectorAll<HTMLButtonElement>('[data-copy-paipu]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(b.dataset.copyPaipu!);
        b.textContent = '복사됨';
      } catch {
        // ignore
      }
    });
  });
}

/** 6. Season 0 Leaderboard Modal (`순위`) */
export async function openOnlineLeaderboardModal(): Promise<void> {
  const modal = mountModal(
    'mp-online-rank-modal',
    `<div class="mp-modal mp-online-modal is-wide is-ripple-modal">
      <div class="mp-modal-head">
        <h3>${renderRippleIcon('rank', 18)} ${esc(CURRENT_SEASON.fullLabelKo)} 레이팅 순위</h3>
        <button type="button" class="mp-icon-btn" data-close-modal aria-label="닫기">×</button>
      </div>
      <div class="mp-modal-body">
        <div id="lb-body"><div class="mp-sub">순위를 불러오는 중…</div></div>
      </div>
    </div>`,
  );

  const lbBody = modal.querySelector<HTMLElement>('#lb-body')!;
  const data = await onlineClient.getLeaderboard('overall');
  if (data.entries.length === 0) {
    lbBody.innerHTML = `<div class="mp-empty-box">아직 ${esc(data.seasonLabel)} 단위전 기록이 없어요. 첫 랭커가 되어 보세요.</div>`;
    return;
  }
  lbBody.innerHTML = `
    <div class="olb-table">
      ${data.entries
        .map((e) => {
          const t = getTierByCode(e.tierCode);
          return `<div class="olb-row">
            <span class="olb-rank r-${e.rank <= 3 ? e.rank : 'n'}">${e.rank}</span>
            <span class="olb-emblem">${renderTierEmblemSvg(e.tierCode, 28)}</span>
            <div class="olb-name"><b>${esc(e.nickname)}</b> <small>#${esc(e.nicknameTag)}</small></div>
            <span class="mp-pill" style="border-color:${t.color}">${t.shortKo}</span>
            <b class="olb-rating">${e.rating} R</b>
            <small class="olb-meta">${e.rankedGames}전 (일장 ${e.fullGames}) · 평순 ${e.avgPlacement}</small>
          </div>`;
        })
        .join('')}
    </div>
  `;
}
