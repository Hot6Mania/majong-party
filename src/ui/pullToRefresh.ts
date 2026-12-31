/**
 * PWA & General Web Screen Pull-to-Refresh (`pullToRefresh.ts`) for 작연(雀宴).
 * Ported from `paipu-review`'s `pullToRefresh.ts` with strict gameplay protection:
 *  - NEVER triggers on tabletop gameplay, online lobby, or paipu viewer (`body.is-in-table`)
 *  - NEVER triggers inside modals, inputs, canvases, or scrolled nested containers
 *  - Triggers only on general web/PWA pages (AI lobby, models, history, settings) when the user
 *    pulls firmly downward from the very top (`scrollY <= 4`).
 */

import { isNativeApp } from '../native/androidBridge.ts';

const PTR_PREF_KEY = 'mp_ptr_enabled_v1';

export const PTR_DEAD_ZONE_PX = 10;
export const PTR_THRESHOLD_PX = 64;
export const PTR_MAX_PULL_PX = 104;
const PTR_DAMPING_DIVISOR = 110;
const RING_CIRCUMFERENCE = 2 * Math.PI * 9;

export function isPullToRefreshEnabledPref(): boolean {
  try {
    return localStorage.getItem(PTR_PREF_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setPullToRefreshEnabledPref(enabled: boolean): void {
  try {
    localStorage.setItem(PTR_PREF_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
}

export function isPwaOrMobileWebEligible(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  if (isNativeApp()) return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  const isStandalone =
    Boolean(nav.standalone) ||
    Boolean(window.matchMedia?.('(display-mode: standalone)').matches) ||
    Boolean(window.matchMedia?.('(display-mode: fullscreen)').matches);
  const isTouch = Boolean(window.matchMedia?.('(pointer: coarse)').matches) || navigator.maxTouchPoints > 0;
  return isStandalone || isTouch;
}

export function computePullDistance(rawDy: number): number {
  if (rawDy <= PTR_DEAD_ZONE_PX) return 0;
  const effective = rawDy - PTR_DEAD_ZONE_PX;
  return PTR_MAX_PULL_PX * (1 - Math.exp(-effective / PTR_DAMPING_DIVISOR));
}

function isGameplayOrModalActive(): boolean {
  if (typeof document === 'undefined') return true;
  if (
    document.body.classList.contains('is-in-table') ||
    document.documentElement.classList.contains('is-in-table')
  ) {
    return true;
  }
  return Boolean(
    document.querySelector('.mp-modal-overlay, [role="dialog"]:not([hidden])'),
  );
}

function isIgnoredTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest('input, textarea, select, [contenteditable="true"], canvas, [data-no-ptr]'),
  );
}

function hasScrolledAncestor(target: EventTarget | null): boolean {
  if (!(target instanceof Element) || typeof window === 'undefined') return false;
  let el: Element | null = target;
  while (el && el !== document.body && el !== document.documentElement) {
    const htmlEl = el as HTMLElement;
    if (htmlEl.scrollTop > 1 && htmlEl.scrollHeight > htmlEl.clientHeight + 2) {
      const style = window.getComputedStyle(el);
      if (style.overflowY === 'auto' || style.overflowY === 'scroll' || style.overflowY === 'overlay') {
        return true;
      }
    }
    el = el.parentElement;
  }
  return false;
}

async function defaultRefreshAction(): Promise<void> {
  try {
    if ('serviceWorker' in navigator) {
      const reg = await Promise.race([
        navigator.serviceWorker.getRegistration(),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 350)),
      ]);
      if (reg) {
        await Promise.race([
          reg.update().catch(() => {}),
          new Promise<void>((resolve) => setTimeout(resolve, 450)),
        ]);
      }
    }
  } catch {
    // ignore
  }
  window.location.reload();
}

export interface PullToRefreshOptions {
  isBusy?: () => boolean;
  onRefresh?: () => Promise<void> | void;
  forceEnable?: boolean;
}

export function initPwaPullToRefresh(options: PullToRefreshOptions = {}): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
  if (!options.forceEnable && !isPwaOrMobileWebEligible()) return () => {};

  const pill = document.createElement('div');
  pill.className = 'mp-ptr-pill';
  pill.setAttribute('role', 'status');
  pill.setAttribute('aria-live', 'polite');
  pill.setAttribute('aria-hidden', 'true');
  pill.innerHTML = `
    <span class="mp-ptr-icon" aria-hidden="true">
      <svg class="mp-ptr-svg" width="20" height="20" viewBox="0 0 24 24" fill="none">
        <circle class="mp-ptr-ring-bg" cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2" />
        <circle class="mp-ptr-ring-fg" cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"
          stroke-dasharray="${RING_CIRCUMFERENCE.toFixed(2)}" stroke-dashoffset="${RING_CIRCUMFERENCE.toFixed(2)}" />
        <path class="mp-ptr-arrow" d="M12 7.5v7.5m0 0-3-3m3 3 3-3" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </span>
    <span class="mp-ptr-label"></span>
  `;
  document.body.appendChild(pill);

  const ringFg = pill.querySelector<SVGCircleElement>('.mp-ptr-ring-fg');
  const arrow = pill.querySelector<SVGPathElement>('.mp-ptr-arrow');
  const label = pill.querySelector<HTMLSpanElement>('.mp-ptr-label');

  let tracking = false;
  let pulling = false;
  let refreshing = false;
  let readyHapticFired = false;
  let blocked = false;
  let startX = 0;
  let startY = 0;
  let currentPull = 0;

  const getScrollTop = (): number =>
    window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;

  const setVisual = (
    pullPx: number,
    state: 'idle' | 'pulling' | 'ready' | 'refreshing' | 'blocked',
  ): void => {
    const progress = Math.max(0, Math.min(1, pullPx / PTR_THRESHOLD_PX));
    pill.classList.toggle('is-dragging', state === 'pulling' || state === 'ready' || state === 'blocked');
    pill.classList.toggle('is-ready', state === 'ready');
    pill.classList.toggle('is-refreshing', state === 'refreshing');
    pill.classList.toggle('is-blocked', state === 'blocked');
    pill.setAttribute('aria-hidden', state === 'idle' ? 'true' : 'false');

    if (state === 'idle') {
      pill.style.opacity = '0';
      pill.style.transform = 'translate(-50%, -48px) scale(0.92)';
      if (ringFg) ringFg.style.strokeDashoffset = RING_CIRCUMFERENCE.toFixed(2);
      if (arrow) arrow.style.transform = 'rotate(0deg)';
      return;
    }

    if (state === 'refreshing') {
      pill.style.opacity = '1';
      pill.style.transform = 'translate(-50%, 12px) scale(1)';
      if (ringFg) ringFg.style.strokeDashoffset = (RING_CIRCUMFERENCE * 0.35).toFixed(2);
      if (label) label.textContent = '새로고침하고 있어요';
      return;
    }

    const offsetY = Math.round(Math.min(54, -22 + pullPx * 0.72));
    const opacity = Math.min(1, progress * 1.35);
    const scale = state === 'ready' ? 1.03 : 0.94 + progress * 0.06;
    pill.style.opacity = opacity.toFixed(3);
    pill.style.transform = `translate(-50%, ${offsetY}px) scale(${scale.toFixed(3)})`;

    if (ringFg) {
      ringFg.style.strokeDashoffset = (RING_CIRCUMFERENCE * (1 - progress * 0.88)).toFixed(2);
    }
    if (arrow) {
      arrow.style.transform = `rotate(${state === 'ready' ? 180 : Math.round(progress * 180)}deg)`;
    }
    if (label) {
      if (state === 'blocked') label.textContent = '작업이 끝난 뒤 새로고침해 주세요';
      else if (state === 'ready') label.textContent = '놓으면 새로고침해요';
      else label.textContent = '강하게 당겨서 새로고침';
    }
  };

  const resetVisual = (): void => {
    tracking = false;
    pulling = false;
    blocked = false;
    readyHapticFired = false;
    currentPull = 0;
    setVisual(0, 'idle');
  };

  const onTouchStart = (ev: TouchEvent): void => {
    if (refreshing || !isPullToRefreshEnabledPref()) return;
    if (ev.touches.length !== 1) {
      if (pulling) resetVisual();
      tracking = false;
      return;
    }
    if (getScrollTop() > 4) return;
    if (isGameplayOrModalActive()) return;
    if (isIgnoredTarget(ev.target)) return;
    if (hasScrolledAncestor(ev.target)) return;

    const t = ev.touches[0];
    tracking = true;
    pulling = false;
    readyHapticFired = false;
    blocked = Boolean(options.isBusy?.());
    startX = t.clientX;
    startY = t.clientY;
    currentPull = 0;
  };

  const onTouchMove = (ev: TouchEvent): void => {
    if (!tracking || refreshing) return;
    if (ev.touches.length !== 1 || isGameplayOrModalActive()) {
      resetVisual();
      return;
    }
    if (getScrollTop() > 4 && !pulling) {
      resetVisual();
      return;
    }
    const t = ev.touches[0];
    const dx = t.clientX - startX;
    const dy = t.clientY - startY;

    if (!pulling) {
      if (dy < -12) {
        tracking = false;
        return;
      }
      if (Math.abs(dx) > 16 && Math.abs(dx) > Math.abs(dy) * 1.25) {
        tracking = false;
        return;
      }
      if (dy < PTR_DEAD_ZONE_PX) return;
      pulling = true;
    }

    if (dy <= PTR_DEAD_ZONE_PX) {
      currentPull = 0;
      setVisual(0, 'idle');
      return;
    }

    if (ev.cancelable) ev.preventDefault();
    currentPull = computePullDistance(dy);

    if (blocked) {
      setVisual(Math.min(currentPull, PTR_THRESHOLD_PX * 0.72), 'blocked');
      return;
    }

    if (currentPull >= PTR_THRESHOLD_PX) {
      if (!readyHapticFired) {
        readyHapticFired = true;
        try {
          navigator.vibrate?.(10);
        } catch {
          // ignore
        }
      }
      setVisual(currentPull, 'ready');
    } else {
      readyHapticFired = false;
      setVisual(currentPull, 'pulling');
    }
  };

  const onTouchEnd = (): void => {
    if (!tracking && !pulling) return;
    const shouldFire = pulling && !blocked && currentPull >= PTR_THRESHOLD_PX && !refreshing;
    tracking = false;
    pulling = false;
    if (!shouldFire) {
      resetVisual();
      return;
    }
    refreshing = true;
    setVisual(PTR_THRESHOLD_PX, 'refreshing');
    const action = options.onRefresh || defaultRefreshAction;
    Promise.resolve()
      .then(() => action())
      .catch(() => {})
      .finally(() => {
        if (options.onRefresh) {
          refreshing = false;
          resetVisual();
        } else {
          setTimeout(() => {
            refreshing = false;
            resetVisual();
          }, 3000);
        }
      });
  };

  window.addEventListener('touchstart', onTouchStart, { passive: true });
  window.addEventListener('touchmove', onTouchMove, { passive: false });
  window.addEventListener('touchend', onTouchEnd, { passive: true });
  window.addEventListener('touchcancel', onTouchEnd, { passive: true });

  return () => {
    window.removeEventListener('touchstart', onTouchStart);
    window.removeEventListener('touchmove', onTouchMove);
    window.removeEventListener('touchend', onTouchEnd);
    window.removeEventListener('touchcancel', onTouchEnd);
    pill.remove();
  };
}
