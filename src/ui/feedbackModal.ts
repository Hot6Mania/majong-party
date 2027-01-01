/**
 * Lightweight, login-free in-app Discord feedback & bug report modal
 * (faithfully ported from paipu-review's `feedbackModal.ts`).
 *
 * Accessible BOTH from top navigation / footer AND live mid-match without leaving the table!
 * - Primary channel: POST `/api/feedback` (Cloudflare Pages Function -> Discord webhook).
 * - Fallback channels: GitHub Issues (`Hot6Mania/majong-party/issues/new`) & email copy.
 */

import { getNativeAppInfo, isNativeApp } from '../native/androidBridge.ts';
import { PUBLIC_WEB_ORIGIN } from '../native/desktopBridge.ts';
import { diagLog } from '../storage/diagLogger.ts';

export type FeedbackCategory = 'bug' | 'ui' | 'feature' | 'other';

export interface FeedbackModalOptions {
  currentView: string;
  extraMeta?: Record<string, string>;
  onToast?: (msg: string) => void;
}

const GITHUB_ISSUES_URL = 'https://github.com/Hot6Mania/majong-party/issues/new';
const SUPPORT_EMAIL = 'rnchemie@gmail.com';

const CATEGORIES: Array<{ id: FeedbackCategory; label: string }> = [
  { id: 'bug', label: '버그 제보' },
  { id: 'ui', label: 'UI 오류' },
  { id: 'feature', label: '기능 건의' },
  { id: 'other', label: '기타 의견' },
];

function collectDeviceMeta(currentView: string, extra?: Record<string, string>): Record<string, string> {
  const viewport =
    typeof window !== 'undefined' ? `${window.innerWidth}x${window.innerHeight}` : 'unknown';
  const nativeInfo = getNativeAppInfo();
  const platform = nativeInfo
    ? `${nativeInfo.platform} v${nativeInfo.versionName} (${nativeInfo.providerLabel})`
    : 'Web';
  return {
    app: '작연 (mahjong-party)',
    platform,
    view: currentView || 'lobby',
    viewport,
    ...(extra ?? {}),
  };
}

function showQuickToast(msg: string): void {
  const existing = document.getElementById('mp-quick-toast');
  existing?.remove();
  const el = document.createElement('div');
  el.id = 'mp-quick-toast';
  el.className = 'mp-quick-toast';
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

export function openFeedbackModal(opts: FeedbackModalOptions): void {
  document.getElementById('mp-feedback-backdrop')?.remove();

  const backdrop = document.createElement('div');
  backdrop.id = 'mp-feedback-backdrop';
  backdrop.className = 'mp-modal-overlay mp-fb-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', '피드백 · 건의');

  let selectedCat: FeedbackCategory = 'bug';
  let submitting = false;

  const extraSummary = opts.extraMeta
    ? Object.entries(opts.extraMeta)
        .filter(([, v]) => Boolean(v))
        .map(([k, v]) => `${k}: ${v}`)
        .join(' · ')
    : '';

  const diagCounts = diagLog.getCounts();
  const isLiveOnlineRestricted =
    opts.currentView === 'online_table' || diagLog.isOnlineMatchRestricted();
  const diagText = isLiveOnlineRestricted
    ? ''
    : diagLog.formatReport(undefined, { onlineSafeMode: false });
  let diagExpanded = false;

  const escHtml = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  backdrop.innerHTML = `
    <div class="mp-modal mp-fb-modal">
      <div class="mp-modal-head">
        <div>
          <h3>피드백 · 건의 (Discord 전달)</h3>
        </div>
        <button type="button" class="mp-btn mp-btn-sm" id="mp-fb-close" aria-label="닫기">닫기</button>
      </div>
      <p class="mp-sub" style="margin:4px 0 12px">
        불편한 점이나 원하는 기능을 편하게 알려주세요. 대국 중에도 바로 보낼 수 있고, 개발자 디스코드로 즉시 전달돼요.
      </p>

      <div id="mp-fb-form-wrap">
        <div class="mp-fb-cats" role="radiogroup" aria-label="문의 유형">
          ${CATEGORIES.map(
            (c, idx) => `
              <button
                type="button"
                class="mp-btn mp-btn-sm mp-fb-cat${idx === 0 ? ' is-active' : ''}"
                data-fb-cat="${c.id}"
                aria-checked="${idx === 0 ? 'true' : 'false'}"
                role="radio"
              >${c.label}</button>
            `,
          ).join('')}
        </div>

        <label class="mp-fb-field">
          <div class="mp-fb-field-head">
            <span class="mp-fb-label"><span class="mp-fb-req">*</span> 내용</span>
            <span class="mp-fb-count" id="mp-fb-count">0 / 1500</span>
          </div>
          <textarea
            id="mp-fb-msg"
            class="mp-textarea"
            rows="4"
            maxlength="1500"
            placeholder="어떤 상황에서 문제가 생겼는지 또는 바라는 점을 자유롭게 적어주세요"
          ></textarea>
        </label>

        <label class="mp-fb-field">
          <div class="mp-fb-field-head">
            <span class="mp-fb-label">답변 받을 연락처</span>
            <span class="mp-fb-opt">선택 입력</span>
          </div>
          <input
            type="text"
            id="mp-fb-contact"
            class="mp-input"
            maxlength="120"
            autocomplete="off"
            placeholder="디스코드 아이디 또는 이메일"
          />
        </label>

        <input
          type="text"
          id="mp-fb-hp"
          name="website"
          class="mp-fb-hp"
          tabindex="-1"
          autocomplete="off"
          aria-hidden="true"
        />

        <label class="mp-toggle" style="margin-top:8px">
          <input type="checkbox" id="mp-fb-include-meta" checked />
          <span>화면 크기와 현재 대국 상태 정보 함께 보내기${extraSummary ? ` (${extraSummary})` : ''}</span>
        </label>

        <div class="mp-fb-diag-box">
          <div class="mp-fb-diag-head">
            <div>
              <strong>AI · 온라인 대국 진단 로그</strong>
              <span class="mp-pill">${
                isLiveOnlineRestricted
                  ? '공정 대국 보호 모드'
                  : `최근 기록 ${diagCounts.total}건${diagCounts.err > 0 ? ` · 오류 ${diagCounts.err}` : ''}`
              }</span>
            </div>
            <label class="mp-toggle" style="font-size:11.5px">
              <input type="checkbox" id="mp-fb-include-diag" checked />
              <span>함께 첨부</span>
            </label>
          </div>
          ${
            isLiveOnlineRestricted
              ? `<p class="mp-sub" style="margin:2px 0 0">온라인 대국 진행 중에는 부정 사용 방지를 위해 로그 열람·복사·저장이 잠겨 있어요. 첨부 시에도 패·국면·AI 좌석 추론 정보가 완전히 제거된 기술 진단 로그만 개발자 디스코드로 안전하게 전송돼요.</p>`
              : `<p class="mp-sub" style="margin:2px 0 8px">피드백 전송 시 전체 진단 로그 파일(<code>.txt</code>)이 디폴트로 함께 첨부돼요.</p>
                 <div class="mp-fb-diag-actions">
                   <button type="button" class="mp-btn mp-btn-xs" id="mp-fb-diag-toggle">로그 펼치기</button>
                   <button type="button" class="mp-btn mp-btn-xs" id="mp-fb-diag-copy">로그 복사</button>
                   <button type="button" class="mp-btn mp-btn-xs" id="mp-fb-diag-save">로그 파일 저장</button>
                 </div>
                 <pre class="mp-fb-diag-pre" id="mp-fb-diag-pre" hidden>${escHtml(diagText)}</pre>`
          }
        </div>

        <div id="mp-fb-err" class="mp-fb-err" hidden role="alert"></div>

        <div class="mp-fb-actions">
          <button type="button" class="mp-btn mp-btn-primary" id="mp-fb-submit">디스코드로 의견 보내기</button>
          <button type="button" class="mp-btn" id="mp-fb-cancel">닫기</button>
        </div>
      </div>

      <div id="mp-fb-done-wrap" class="mp-fb-done" hidden>
        <div class="mp-fb-done-title">소중한 의견 고마워요!</div>
        <p class="mp-sub" style="margin:6px 0 14px">보내주신 내용이 디스코드로 잘 전달됐어요. 확인 후 빠르게 개선할게요.</p>
        <button type="button" class="mp-btn mp-btn-primary" id="mp-fb-done-close">확인</button>
      </div>

      <div class="mp-fb-alt">
        <span class="mp-sub">다른 방법:</span>
        <a class="mp-btn mp-btn-sm" href="${GITHUB_ISSUES_URL}" target="_blank" rel="noopener noreferrer">GitHub 이슈 등록</a>
        <button type="button" class="mp-btn mp-btn-sm" id="mp-fb-copy-email">이메일 복사 · ${SUPPORT_EMAIL}</button>
      </div>
    </div>
  `;

  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  const syncKeyboardViewport = () => {
    if (!vv) return;
    const kbOpen = vv.height < window.innerHeight - 90;
    backdrop.classList.toggle('is-kb-open', kbOpen);
    if (kbOpen) {
      backdrop.style.height = `${Math.round(vv.height)}px`;
      backdrop.style.top = `${Math.round(vv.offsetTop)}px`;
      backdrop.style.bottom = 'auto';
    } else {
      backdrop.style.height = '';
      backdrop.style.top = '';
      backdrop.style.bottom = '';
    }
  };
  const onFocusField = (ev: Event) => {
    const target = ev.target as HTMLElement | null;
    if (!target || !(target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement)) return;
    syncKeyboardViewport();
    setTimeout(() => {
      syncKeyboardViewport();
      try {
        target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      } catch {
        // ignore
      }
    }, 180);
  };
  vv?.addEventListener('resize', syncKeyboardViewport);
  vv?.addEventListener('scroll', syncKeyboardViewport);
  backdrop.addEventListener('focusin', onFocusField);

  const close = () => {
    vv?.removeEventListener('resize', syncKeyboardViewport);
    vv?.removeEventListener('scroll', syncKeyboardViewport);
    backdrop.remove();
  };
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  document.body.appendChild(backdrop);
  syncKeyboardViewport();

  const msgEl = backdrop.querySelector<HTMLTextAreaElement>('#mp-fb-msg');
  const countEl = backdrop.querySelector<HTMLElement>('#mp-fb-count');
  const contactEl = backdrop.querySelector<HTMLInputElement>('#mp-fb-contact');
  const hpEl = backdrop.querySelector<HTMLInputElement>('#mp-fb-hp');
  const metaEl = backdrop.querySelector<HTMLInputElement>('#mp-fb-include-meta');
  const diagEl = backdrop.querySelector<HTMLInputElement>('#mp-fb-include-diag');
  const diagPre = backdrop.querySelector<HTMLElement>('#mp-fb-diag-pre');
  const diagToggleBtn = backdrop.querySelector<HTMLButtonElement>('#mp-fb-diag-toggle');
  const errEl = backdrop.querySelector<HTMLElement>('#mp-fb-err');
  const submitBtn = backdrop.querySelector<HTMLButtonElement>('#mp-fb-submit');
  const formWrap = backdrop.querySelector<HTMLElement>('#mp-fb-form-wrap');
  const doneWrap = backdrop.querySelector<HTMLElement>('#mp-fb-done-wrap');

  const showErr = (text: string) => {
    if (!errEl) return;
    if (!text) {
      errEl.textContent = '';
      errEl.hidden = true;
    } else {
      errEl.textContent = text;
      errEl.hidden = false;
    }
  };

  backdrop.querySelector('#mp-fb-close')?.addEventListener('click', close);
  backdrop.querySelector('#mp-fb-cancel')?.addEventListener('click', close);
  backdrop.querySelector('#mp-fb-done-close')?.addEventListener('click', close);

  diagToggleBtn?.addEventListener('click', () => {
    diagExpanded = !diagExpanded;
    if (diagPre) diagPre.hidden = !diagExpanded;
    diagToggleBtn.textContent = diagExpanded ? '로그 접기' : '로그 펼치기';
  });
  backdrop.querySelector('#mp-fb-diag-copy')?.addEventListener('click', () => {
    void navigator.clipboard?.writeText(diagText).then(
      () => (opts.onToast ?? showQuickToast)('대국 진단 로그를 복사했어요.'),
      () => (opts.onToast ?? showQuickToast)('클립보드 복사에 실패했어요.'),
    );
  });
  backdrop.querySelector('#mp-fb-diag-save')?.addEventListener('click', () => {
    try {
      const blob = new Blob([diagText], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `jakyeon-diag-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.txt`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      (opts.onToast ?? showQuickToast)('진단 로그 파일을 저장했어요.');
    } catch {
      (opts.onToast ?? showQuickToast)('로그 파일 저장에 실패했어요.');
    }
  });
  backdrop.querySelector('#mp-fb-copy-email')?.addEventListener('click', () => {
    void navigator.clipboard?.writeText(SUPPORT_EMAIL).then(
      () => (opts.onToast ?? showQuickToast)(`이메일 주소를 복사했어요 · ${SUPPORT_EMAIL}`),
      () => (opts.onToast ?? showQuickToast)(SUPPORT_EMAIL),
    );
  });

  backdrop.querySelectorAll<HTMLButtonElement>('[data-fb-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.fbCat as FeedbackCategory | undefined;
      if (!next) return;
      selectedCat = next;
      backdrop.querySelectorAll<HTMLButtonElement>('[data-fb-cat]').forEach((b) => {
        const active = b.dataset.fbCat === selectedCat;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-checked', active ? 'true' : 'false');
      });
    });
  });

  msgEl?.addEventListener('input', () => {
    if (countEl) countEl.textContent = `${msgEl.value.length} / 1500`;
    showErr('');
  });

  submitBtn?.addEventListener('click', () => {
    if (submitting) return;
    const message = (msgEl?.value || '').trim();
    if (message.length < 5) {
      showErr('내용을 5자 이상 적어 주세요.');
      msgEl?.focus();
      return;
    }
    submitting = true;
    showErr('');
    submitBtn.disabled = true;
    submitBtn.textContent = '보내는 중…';

    const includeDiag = diagEl ? diagEl.checked : true;
    const fullDiagReport = includeDiag
      ? diagLog
          .formatReport(200, { onlineSafeMode: isLiveOnlineRestricted })
          .slice(-48000)
      : '';
    const baseMeta = metaEl?.checked
      ? collectDeviceMeta(opts.currentView, opts.extraMeta)
      : { app: '작연 (mahjong-party)' };

    const payload = {
      category: selectedCat,
      message,
      contact: (contactEl?.value || '').trim().slice(0, 120),
      website: (hpEl?.value || '').trim(),
      meta: baseMeta,
      diagReport: fullDiagReport,
    };

    const sendTo = async (url: string): Promise<void> => {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || body.ok === false) {
        throw new Error(body.error || `전송 실패 (${res.status})`);
      }
    };

    // Primary: on native apps hit absolute production origin directly; on web use same-origin Pages Function
    const primaryUrl = isNativeApp() ? `${PUBLIC_WEB_ORIGIN}/api/feedback` : '/api/feedback';
    void sendTo(primaryUrl)
      .catch(() => sendTo('https://paipu-api.cnabe.stream/api/feedback'))
      .then(() => {
        if (formWrap) formWrap.hidden = true;
        if (doneWrap) doneWrap.hidden = false;
        (opts.onToast ?? showQuickToast)('피드백을 디스코드로 잘 전달했어요.');
      })
      .catch((e) => {
        showErr(
          e instanceof Error
            ? `${e.message} — 아래 GitHub 이슈 또는 이메일로도 보내실 수 있어요.`
            : '전송하지 못했어요. 아래 이메일이나 GitHub를 이용해 주세요.',
        );
        submitBtn.disabled = false;
        submitBtn.textContent = '디스코드로 의견 보내기';
      })
      .finally(() => {
        submitting = false;
      });
  });

  if (typeof window !== 'undefined' && !window.matchMedia?.('(pointer: coarse)').matches) {
    msgEl?.focus();
  }
}
