/**
 * Mobile Fullscreen, Address-Bar Hiding Trick, Live Viewport Sync (`--app-h`),
 * Cross-Platform Native App (.exe / .apk) & PWA Install Controller.
 */

import {
  isAndroidNativeApp,
  isDesktopNativeApp,
  isNativeApp,
  setNativeOrientationMode,
  setNativePlayFullscreen,
} from '../native/androidBridge.ts';
import { getDesktopFullscreen, toggleDesktopFullscreen } from '../native/desktopBridge.ts';

interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

let initialized = false;
let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
const pwaListeners = new Set<() => void>();
let onlineForcedLandscapeEligible = false;

function isEditableElementFocused(): boolean {
  if (typeof document === 'undefined') return false;
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  return (
    el.tagName === 'INPUT' ||
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' ||
    el.isContentEditable
  );
}

/**
 * Detect whether the current mobile web viewport is in portrait orientation.
 * Guards against false landscape flips when an on-screen soft keyboard shrinks
 * visualViewport height below width while the device stays physically portrait.
 */
export function isPortraitMobileWebViewport(): boolean {
  if (typeof window === 'undefined') return false;
  if (isNativeApp() || !isMobileOrientationControlDevice()) return false;
  const vv = window.visualViewport;
  const vw = Math.round(vv?.width ?? window.innerWidth);
  const vh = Math.round(vv?.height ?? window.innerHeight);
  const iw = Math.round(window.innerWidth);
  const ih = Math.round(window.innerHeight);
  const orientType = window.screen?.orientation?.type || '';
  if (isEditableElementFocused()) {
    if (orientType.startsWith('portrait')) return true;
    if (orientType.startsWith('landscape')) return false;
    if (window.screen?.width && window.screen?.height) {
      return window.screen.width < window.screen.height;
    }
  }
  return iw < ih || (iw === ih ? false : vw < vh && iw <= ih);
}

export function isOnlineForcedLandscapeActive(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.classList.contains('is-online-forced-landscape');
}

/**
 * Enable or disable the CSS 90° forced-landscape viewport trick for `/online`
 * on mobile web browsers when the device is held in portrait orientation.
 */
export function setOnlineForcedLandscapeEligible(eligible: boolean): void {
  onlineForcedLandscapeEligible = eligible;
  syncLiveViewportHeight();
}

function notifyPwaListeners(): void {
  for (const fn of pwaListeners) fn();
}

export function onPwaStateChange(fn: () => void): () => void {
  pwaListeners.add(fn);
  return () => pwaListeners.delete(fn);
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  if (isNativeApp()) return true;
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
  if (isDesktopNativeApp()) return getDesktopFullscreen();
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

  const forceLandscape = onlineForcedLandscapeEligible && isPortraitMobileWebViewport();
  const forceCompact = forceLandscape && w <= 500;
  if (forceLandscape) {
    const landW = Math.max(h, w);
    const landH = w;
    document.documentElement.style.setProperty('--ol-land-w', `${landW}px`);
    document.documentElement.style.setProperty('--ol-land-h', `${landH}px`);
  } else {
    document.documentElement.style.removeProperty('--ol-land-w');
    document.documentElement.style.removeProperty('--ol-land-h');
  }
  document.documentElement.classList.toggle('is-online-forced-landscape', forceLandscape);
  document.body.classList.toggle('is-online-forced-landscape', forceLandscape);
  document.documentElement.classList.toggle('is-online-forced-landscape-compact', forceCompact);
  document.body.classList.toggle('is-online-forced-landscape-compact', forceCompact);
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
  if (document.documentElement.classList.contains('is-online-forced-landscape')) return;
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
  if (isDesktopNativeApp()) {
    await toggleDesktopFullscreen();
    syncLiveViewportHeight();
    notifyPwaListeners();
    return;
  }
  if (isAndroidNativeApp()) {
    setNativePlayFullscreen(true);
    syncLiveViewportHeight();
    notifyPwaListeners();
    return;
  }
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
  if (isAndroidNativeApp()) {
    setNativePlayFullscreen(true);
    return;
  }
  triggerMobileAddressBarHide();
  if (isMobileTouchBrowser() && canUseFullscreenApi() && !isFullscreenActive()) {
    void requestFullscreenSafe();
  }
}

export function isMobileOrientationControlDevice(): boolean {
  if (typeof window === 'undefined') return false;
  if (isAndroidNativeApp()) return true;
  if (isDesktopNativeApp()) return false;
  return (
    Boolean(window.matchMedia?.('(pointer: coarse)').matches) ||
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '')
  );
}

/**
 * Request landscape / portrait orientation (Android native Activity orientation lock
 * + Web/PWA Screen Orientation API fallback), and restore auto orientation when leaving.
 */
export function setPreferredScreenOrientation(
  mode: 'landscape' | 'portrait' | 'auto',
  opts?: { fromUserGesture?: boolean },
): void {
  if (typeof window === 'undefined') return;
  if (isAndroidNativeApp()) {
    setNativeOrientationMode(mode);
    if (mode !== 'auto') setNativePlayFullscreen(true);
    return;
  }
  if (!isMobileOrientationControlDevice()) return;
  const orient = (window.screen as Screen & {
    orientation?: ScreenOrientation & { lock?: (o: string) => Promise<void>; unlock?: () => void };
  })?.orientation;
  if (mode === 'landscape' || mode === 'portrait') {
    if (opts?.fromUserGesture && canUseFullscreenApi() && !isFullscreenActive()) {
      void requestFullscreenSafe().finally(() => {
        try {
          void orient?.lock?.(mode)?.catch?.(() => {});
        } catch {
          // ignore unsupported orientation lock
        }
      });
    } else {
      try {
        void orient?.lock?.(mode)?.catch?.(() => {});
      } catch {
        // ignore
      }
    }
  } else {
    try {
      orient?.unlock?.();
    } catch {
      // ignore
    }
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

interface LatestNativeDownloads {
  windowsVer: string;
  windowsUrl: string;
  androidVer: string;
  androidUrl: string;
}

const RELEASES_FALLBACK_URL = 'https://github.com/Hot6Mania/majong-party/releases/latest';
const DL_CACHE_KEY = 'mp_latest_native_downloads_v1';

async function fetchLatestNativeDownloads(): Promise<LatestNativeDownloads> {
  try {
    const raw = sessionStorage.getItem(DL_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { ts: number; data: LatestNativeDownloads };
      if (Date.now() - parsed.ts < 10 * 60 * 1000 && parsed.data) {
        return parsed.data;
      }
    }
  } catch {
    // ignore
  }

  const next: LatestNativeDownloads = {
    windowsVer: '',
    windowsUrl: '',
    androidVer: '',
    androidUrl: '',
  };

  type GhAsset = { name?: string; browser_download_url?: string };
  type GhRel = { tag_name?: string; draft?: boolean; prerelease?: boolean; assets?: GhAsset[] };

  const inspect = (rel: GhRel) => {
    if (!rel || rel.draft || rel.prerelease) return;
    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    for (const a of assets) {
      const name = String(a.name || '');
      const url = String(a.browser_download_url || '');
      if (!url) continue;
      const winM = name.match(/^majong-party-setup-win-v(\d+\.\d+\.\d+)\.exe$/i);
      if (winM && !next.windowsUrl) {
        next.windowsVer = winM[1];
        next.windowsUrl = url;
      }
      const apkM = name.match(/^majong-party-v(\d+\.\d+\.\d+)\.apk$/i);
      if (apkM && !next.androidUrl) {
        next.androidVer = apkM[1];
        next.androidUrl = url;
      }
    }
  };

  try {
    const resp = await fetch('https://api.github.com/repos/Hot6Mania/majong-party/releases/latest', {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
    });
    if (resp.ok) inspect((await resp.json()) as GhRel);

    if (!next.windowsUrl || !next.androidUrl) {
      const listResp = await fetch(
        'https://api.github.com/repos/Hot6Mania/majong-party/releases?per_page=30',
        { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' },
      );
      if (listResp.ok) {
        const list = (await listResp.json()) as GhRel[];
        if (Array.isArray(list)) {
          for (const rel of list) {
            inspect(rel);
            if (next.windowsUrl && next.androidUrl) break;
          }
        }
      }
    }

    if (next.windowsUrl || next.androidUrl) {
      try {
        sessionStorage.setItem(DL_CACHE_KEY, JSON.stringify({ ts: Date.now(), data: next }));
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore offline errors
  }

  return next;
}

/** Open the cross-platform Native PC (.exe) / Android (.apk) & PWA install modal */
export function openAppInstallModal(): void {
  document.getElementById('mp-app-install-modal')?.remove();

  const overlay = document.createElement('div');
  overlay.id = 'mp-app-install-modal';
  overlay.className = 'mp-modal-overlay';

  const standalone = isStandalonePwa();
  const ios = isIosDevice();
  const mobile = isMobileTouchBrowser();
  let dlInfo: LatestNativeDownloads = {
    windowsVer: '',
    windowsUrl: '',
    androidVer: '',
    androidUrl: '',
  };

  const renderInner = () => {
    const canInstallNow = canNativePwaInstall();
    const winHref = dlInfo.windowsUrl || RELEASES_FALLBACK_URL;
    const apkHref = dlInfo.androidUrl || RELEASES_FALLBACK_URL;
    const winTag = dlInfo.windowsVer ? `v${dlInfo.windowsVer}` : '최신 버전';
    const apkTag = dlInfo.androidVer ? `v${dlInfo.androidVer}` : '최신 버전';

    const primaryActionHtml = standalone
      ? `<div class="mp-install-done">✓ 이미 작연 앱 전체화면 모드로 실행 중이에요!</div>`
      : canInstallNow
        ? `<button type="button" class="mp-btn mp-btn-lg" id="mp-do-pwa-install" style="width:100%">웹 앱으로 바로 설치하기 · 브라우저 주소창 숨김</button>`
        : ios
          ? `<div class="mp-install-ios-box">
              <strong>iPhone · iPad 전체화면 앱 설치 방법</strong>
              <ol>
                <li>Safari 하단 또는 상단의 <b>공유 버튼</b>을 누르세요.</li>
                <li>메뉴에서 <b>「홈 화면에 추가」</b> → <b>「추가」</b>를 누르면 주소창 없는 전체화면 앱으로 실행돼요.</li>
              </ol>
            </div>`
          : `<div class="mp-install-ios-box">
              <strong>웹 앱으로 설치하기</strong>
              <ol>
                <li>브라우저 주소창 오른쪽의 <b>앱 설치 아이콘</b> 또는 메뉴를 누르세요.</li>
                <li><b>「작연 설치」</b>를 선택하면 바탕화면과 홈 화면에 바로 생성돼요.</li>
              </ol>
            </div>`;

    overlay.innerHTML = `
      <div class="mp-modal mp-install-modal">
        <div class="mp-modal-head">
          <div>
            <h3>작연 PC · 모바일 앱 다운로드</h3>
            <p class="mp-sub" style="margin:4px 0 0">네이티브 앱은 기기 GPU와 멀티스레드로 AI 추론과 복기가 훨씬 빨라져요.</p>
          </div>
          <button type="button" class="mp-btn mp-btn-sm" id="mp-install-close">닫기</button>
        </div>

        <div class="mp-install-hero">
          <img src="/icons/icon-192.png?v=2" alt="작연 앱 아이콘" class="mp-install-icon" />
          <div class="mp-install-meta">
            <strong>작연 (雀宴 · Mahjong Party)</strong>
            <span>국표마작 로컬 딥러닝 AI 대국 · 실시간 코칭 · 패보 복기</span>
            <div class="mp-install-chips">
              <span>네이티브 고속 AI 추론</span>
              <span>자동 업데이트 지원</span>
              <span>주소창 없는 전체화면</span>
            </div>
          </div>
        </div>

        <div class="mp-install-native-row">
          <a class="mp-btn mp-btn-primary mp-btn-lg mp-install-dl-btn ${!mobile && !ios ? 'is-featured' : ''}" href="${winHref}" target="_blank" rel="noopener noreferrer">
            <span>Windows PC 앱 다운로드</span>
            <small>${winTag} · .exe · GPU/멀티스레드 가속</small>
          </a>
          <a class="mp-btn ${mobile && !ios ? 'mp-btn-primary' : ''} mp-btn-lg mp-install-dl-btn ${mobile && !ios ? 'is-featured' : ''}" href="${apkHref}" target="_blank" rel="noopener noreferrer">
            <span>Android 앱 다운로드</span>
            <small>${apkTag} · .apk · 자동 업데이트 · 고속 AI</small>
          </a>
        </div>

        <div class="mp-install-primary">${primaryActionHtml}</div>

        <div class="mp-install-grid">
          <div class="mp-install-card ${!mobile && !ios ? 'is-current' : ''}">
            <b>Windows PC 앱</b>
            <p>DirectML GPU와 멀티스레드 CPU로 웹보다 최대 20배 빠르게 AI가 생각하고, 새 버전도 앱 안에서 바로 업데이트돼요.</p>
          </div>
          <div class="mp-install-card ${mobile && !ios ? 'is-current' : ''}">
            <b>Android 앱</b>
            <p>기기에 최적화된 고속 AI 추론과 주소창 없는 몰입 전체화면을 지원하며, 작은 변경은 재설치 없이 바로 반영돼요.</p>
          </div>
          <div class="mp-install-card ${ios ? 'is-current' : ''}">
            <b>iOS 홈 화면 앱</b>
            <p>Safari 공유 메뉴에서 「홈 화면에 추가」를 누르면 주소창 없는 전체화면 앱으로 쾌적하게 플레이할 수 있어요.</p>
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

  void fetchLatestNativeDownloads().then((res) => {
    if (!document.getElementById('mp-app-install-modal')) return;
    if (res.windowsUrl || res.androidUrl) {
      dlInfo = res;
      renderInner();
    }
  });
}

/** Initialize live viewport sync, address-bar trick, fullscreen listeners, & PWA Service Worker */
export function initMobileViewportAndPwa(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  syncLiveViewportHeight();

  window.addEventListener('resize', syncLiveViewportHeight, { passive: true });
  window.visualViewport?.addEventListener('resize', syncLiveViewportHeight, { passive: true });
  window.screen?.orientation?.addEventListener?.('change', syncLiveViewportHeight);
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

  // Register lightweight PWA Service Worker ONLY on web browsers (never inside native WebViews,
  // where `WebBundleManager` OTA or Tauri handles asset freshness directly)
  if ('serviceWorker' in navigator && window.location.protocol === 'https:' && !isNativeApp()) {
    window.addEventListener('load', () => {
      void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
    });
  }
}
