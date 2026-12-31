/**
 * Mobile Fullscreen, Address-Bar Hiding Trick, Live Viewport Sync (`--app-h`),
 * & Cross-Platform PWA (Mobile Android/iOS + PC Windows/macOS App) Controller.
 */

interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

let initialized = false;
let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
const pwaListeners = new Set<() => void>();

function notifyPwaListeners(): void {
  for (const fn of pwaListeners) fn();
}

export function onPwaStateChange(fn: () => void): () => void {
  pwaListeners.add(fn);
  return () => pwaListeners.delete(fn);
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return Boolean(
    nav.standalone === true ||
      window.matchMedia?.('(display-mode: fullscreen)').matches ||
      window.matchMedia?.('(display-mode: standalone)').matches,
  );
}

export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export function isMobileTouchBrowser(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse = Boolean(window.matchMedia?.('(pointer: coarse)').matches);
  const mobileUa = /Android|iPhone|iPad|iPod|Mobile|SamsungBrowser/i.test(navigator.userAgent || '');
  return (coarse || mobileUa) && !isStandalonePwa();
}

export function canNativePwaInstall(): boolean {
  return deferredInstallPrompt !== null && !isStandalonePwa();
}

export function isFullscreenActive(): boolean {
  if (typeof document === 'undefined') return false;
  const doc = document as Document & { webkitFullscreenElement?: Element | null };
  return Boolean(document.fullscreenElement || doc.webkitFullscreenElement);
}

export function canUseFullscreenApi(): boolean {
  if (typeof document === 'undefined') return false;
  const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
  return Boolean(el.requestFullscreen || el.webkitRequestFullscreen);
}

/** Sync live visible viewport height (`--app-h`) across address-bar collapse & portrait/landscape flips */
export function syncLiveViewportHeight(): void {
  if (typeof window === 'undefined') return;
  const vv = window.visualViewport;
  const h = Math.round(vv?.height ?? window.innerHeight);
  const w = Math.round(vv?.width ?? window.innerWidth);
  if (h > 100) {
    document.documentElement.style.setProperty('--app-h', `${h}px`);
    document.documentElement.style.setProperty('--app-w', `${w}px`);
  }
  const isStandalone = isStandalonePwa();
  const isMobBrowser = isMobileTouchBrowser();
  document.documentElement.classList.toggle('is-standalone-pwa', isStandalone);
  document.documentElement.classList.toggle('is-mobile-browser', isMobBrowser);
  document.body.classList.toggle('is-standalone-pwa', isStandalone);
  document.body.classList.toggle('is-mobile-browser', isMobBrowser);
  document.documentElement.classList.toggle('is-fullscreen', isFullscreenActive());
}

/**
 * Classic mobile browser address-bar hiding trick:
 * While `.mcr-play-shell` stays `position: fixed; inset: 0;`, `body.is-in-table.is-mobile-browser`
 * keeps an invisible `calc(100svh + 64px)` runway underneath so `window.scrollTo(0, 1..2)`
 * smoothly collapses Chrome Android / Samsung Internet / iOS Safari URL bars!
 */
export function triggerMobileAddressBarHide(): void {
  if (typeof window === 'undefined') return;
  syncLiveViewportHeight();
  if (!isMobileTouchBrowser()) return;
  if (!document.body.classList.contains('is-in-table')) return;
  try {
    window.scrollTo(0, 1);
    setTimeout(() => {
      try {
        window.scrollTo(0, 2);
      } catch {
        // ignore
      }
      syncLiveViewportHeight();
    }, 120);
    setTimeout(() => {
      syncLiveViewportHeight();
    }, 340);
  } catch {
    // ignore
  }
}

export async function requestFullscreenSafe(): Promise<boolean> {
  if (typeof document === 'undefined' || isFullscreenActive()) return isFullscreenActive();
  const el = document.documentElement as HTMLElement & {
    webkitRequestFullscreen?: () => Promise<void> | void;
  };
  try {
    if (el.requestFullscreen) {
      await el.requestFullscreen({ navigationUI: 'hide' } as FullscreenOptions);
      syncLiveViewportHeight();
      return true;
    }
    if (el.webkitRequestFullscreen) {
      await el.webkitRequestFullscreen();
      syncLiveViewportHeight();
      return true;
    }
  } catch {
    // Gesture or platform blocked fullscreen — gracefully fall back to address-bar hide trick
  }
  triggerMobileAddressBarHide();
  return false;
}

export async function exitFullscreenSafe(): Promise<void> {
  if (typeof document === 'undefined' || !isFullscreenActive()) return;
  const doc = document as Document & { webkitExitFullscreen?: () => Promise<void> | void };
  try {
    if (document.exitFullscreen) await document.exitFullscreen();
    else if (doc.webkitExitFullscreen) await doc.webkitExitFullscreen();
  } catch {
    // ignore
  }
  syncLiveViewportHeight();
}

/**
 * Toggle fullscreen cleanly:
 * - On Android / PC Chrome / Edge: enters or exits native Fullscreen API (`navigationUI: 'hide'`).
 * - On iOS Safari (no Fullscreen API): collapses address bar via scroll trick + opens 1-tap PWA fullscreen guide!
 */
export async function toggleAppFullscreen(): Promise<void> {
  if (isFullscreenActive()) {
    await exitFullscreenSafe();
    notifyPwaListeners();
    return;
  }
  if (canUseFullscreenApi()) {
    const ok = await requestFullscreenSafe();
    notifyPwaListeners();
    if (ok) return;
  }
  triggerMobileAddressBarHide();
  if (isIosDevice() && !isStandalonePwa()) {
    openAppInstallModal();
  }
}

/** Called on Start Match click gesture: smoothly collapses address bar & enters fullscreen on Android mobile */
export function enterImmersiveTableModeOnMobile(): void {
  triggerMobileAddressBarHide();
  if (isMobileTouchBrowser() && canUseFullscreenApi() && !isFullscreenActive()) {
    void requestFullscreenSafe();
  }
}

export async function promptNativePwaInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  if (!deferredInstallPrompt) return 'unavailable';
  try {
    await deferredInstallPrompt.prompt();
    const res = await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    notifyPwaListeners();
    return res.outcome;
  } catch {
    return 'unavailable';
  }
}

/** Open the cross-platform Mobile App (Android / iOS) & PC Desktop App (Windows / macOS) install guide modal */
export function openAppInstallModal(): void {
  document.getElementById('mp-app-install-modal')?.remove();

  const overlay = document.createElement('div');
  overlay.id = 'mp-app-install-modal';
  overlay.className = 'mp-modal-overlay';

  const standalone = isStandalonePwa();
  const nativeReady = canNativePwaInstall();
  const ios = isIosDevice();
  const mobile = isMobileTouchBrowser();

  const renderInner = () => {
    const canInstallNow = canNativePwaInstall();
    const primaryActionHtml = standalone
      ? `<div class="mp-install-done">✓ 이미 작연 앱(전체화면) 모드로 실행 중이에요!</div>`
      : canInstallNow
        ? `<button type="button" class="mp-btn mp-btn-primary mp-btn-lg" id="mp-do-pwa-install" style="width:100%">⬇ ${mobile ? '모바일 앱' : 'PC 앱'} 지금 바로 설치하기 (주소창 없는 전체화면)</button>`
        : ios
          ? `<div class="mp-install-ios-box">
              <strong>iPhone · iPad 전체화면 앱 설치 방법</strong>
              <ol>
                <li>Safari 하단(또는 상단)의 <b>공유 버튼 (↑)</b>을 누르세요.</li>
                <li>메뉴에서 <b>「홈 화면에 추가」</b> → <b>「추가」</b>를 누르면 주소창 없는 전체화면 앱으로 실행돼요!</li>
              </ol>
            </div>`
          : `<div class="mp-install-ios-box">
              <strong>${mobile ? '모바일' : 'PC'} 앱 설치 방법 (Chrome · Edge · 삼성 인터넷)</strong>
              <ol>
                <li>브라우저 주소창 오른쪽의 <b>앱 설치 아이콘 (⊕ / ⬇)</b> 또는 메뉴(<b>⋮</b>)를 누르세요.</li>
                <li><b>「작연 설치」</b> 또는 <b>「홈 화면에 추가」</b>를 선택하면 바탕화면·홈화면에 바로 앱이 생성돼요!</li>
              </ol>
            </div>`;

    overlay.innerHTML = `
      <div class="mp-modal mp-install-modal">
        <div class="mp-modal-head">
          <div>
            <h3>작연 모바일 · PC 앱 설치</h3>
            <p class="mp-sub" style="margin:4px 0 0">브라우저 주소창 없이 세로·가로 전체화면과 오프라인 빠른 실행을 지원해요.</p>
          </div>
          <button type="button" class="mp-btn mp-btn-sm" id="mp-install-close">닫기</button>
        </div>

        <div class="mp-install-hero">
          <img src="/icons/icon-192.png?v=2" alt="작연 앱 아이콘" class="mp-install-icon" />
          <div class="mp-install-meta">
            <strong>작연 (雀宴 · Mahjong Party)</strong>
            <span>국표마작 로컬 딥러닝 AI 대국 · 실시간 코칭 · 패보 복기</span>
            <div class="mp-install-chips">
              <span>주소창 숨김 전체화면</span>
              <span>세로 · 가로 자동 대응</span>
              <span>오프라인 모델 캐시</span>
            </div>
          </div>
        </div>

        <div class="mp-install-primary">${primaryActionHtml}</div>

        <div class="mp-install-grid">
          <div class="mp-install-card ${!mobile && !ios ? 'is-current' : ''}">
            <b>PC 앱 (Windows · macOS)</b>
            <p>Chrome / Edge에서 설치하면 별도 창과 작업표시줄·독 아이콘으로 네이티브 PC 앱처럼 실행돼요.</p>
          </div>
          <div class="mp-install-card ${mobile && !ios ? 'is-current' : ''}">
            <b>Android 앱</b>
            <p>Chrome / 삼성 인터넷에서 설치하면 홈화면에 추가되고 상·하단 바 없는 전체화면으로 플레이해요.</p>
          </div>
          <div class="mp-install-card ${ios ? 'is-current' : ''}">
            <b>iOS 앱 (iPhone · iPad)</b>
            <p>Safari 공유(↑) → 「홈 화면에 추가」로 설치하면 Safari 주소창이 완전히 사라져요.</p>
          </div>
        </div>

        ${
          !standalone && canUseFullscreenApi()
            ? `<div class="mp-install-foot">
                <button type="button" class="mp-btn mp-btn-sm" id="mp-try-fs-now">지금 바로 브라우저 전체화면 켜기</button>
              </div>`
            : ''
        }
      </div>
    `;

    overlay.querySelector('#mp-install-close')?.addEventListener('click', () => overlay.remove());
    overlay.querySelector('#mp-do-pwa-install')?.addEventListener('click', async () => {
      const outcome = await promptNativePwaInstall();
      if (outcome === 'accepted') overlay.remove();
      else renderInner();
    });
    overlay.querySelector('#mp-try-fs-now')?.addEventListener('click', async () => {
      await requestFullscreenSafe();
      overlay.remove();
    });
  };

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove();
  });
  renderInner();
  document.body.appendChild(overlay);
}

/** Initialize live viewport sync, address-bar trick, fullscreen listeners, & PWA Service Worker */
export function initMobileViewportAndPwa(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  syncLiveViewportHeight();

  window.addEventListener('resize', syncLiveViewportHeight, { passive: true });
  window.visualViewport?.addEventListener('resize', syncLiveViewportHeight, { passive: true });
  window.addEventListener(
    'orientationchange',
    () => {
      setTimeout(() => {
        syncLiveViewportHeight();
        triggerMobileAddressBarHide();
      }, 140);
      setTimeout(() => {
        syncLiveViewportHeight();
        triggerMobileAddressBarHide();
      }, 420);
    },
    { passive: true },
  );

  // First touch inside tabletop gently triggers address-bar collapse on mobile browsers
  let lastAutoHideAt = 0;
  window.addEventListener(
    'touchstart',
    () => {
      if (!document.body.classList.contains('is-in-table')) return;
      if (!isMobileTouchBrowser()) return;
      const now = Date.now();
      if (now - lastAutoHideAt < 2500) return;
      lastAutoHideAt = now;
      if (window.scrollY < 1) {
        triggerMobileAddressBarHide();
      }
    },
    { passive: true },
  );

  document.addEventListener('fullscreenchange', () => {
    syncLiveViewportHeight();
    notifyPwaListeners();
  });
  document.addEventListener('webkitfullscreenchange', () => {
    syncLiveViewportHeight();
    notifyPwaListeners();
  });

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e as BeforeInstallPromptEvent;
    notifyPwaListeners();
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    syncLiveViewportHeight();
    notifyPwaListeners();
  });

  // Register lightweight PWA Service Worker
  if ('serviceWorker' in navigator && window.location.protocol === 'https:') {
    window.addEventListener('load', () => {
      void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
    });
  }
}
