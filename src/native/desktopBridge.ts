/**
 * Desktop Native Bridge (Tauri v2 `window.__TAURI_INTERNALS__`).
 *
 * Zero-cost no-op on normal web browsers and Android APK.
 * When running inside the 작연 PC Desktop app (`majong-party-desktop`):
 *  - Accelerates all ONNX MCR models via Rust `ort` (DirectML GPU / CoreML / Multi-thread CPU)
 *  - Relays `/api/model-proxy?file=...` and `/api/feedback` through Rust (zero CORS issues)
 *  - Handles window zoom (`Ctrl+Wheel`, `Ctrl +/-/0`), `F11`/`Alt+Enter` fullscreen,
 *    external browser links (`ShellExecuteW`), and native progress events.
 */

interface TauriInternals {
  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  transformCallback<T = unknown>(callback: (response: T) => void, once?: boolean): number;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

export type DesktopPlatform = 'windows' | 'macos' | 'linux';

export interface DesktopAppInfo {
  versionName: string;
  versionCode: number;
  platform: DesktopPlatform;
  arch?: string;
  nativeOnnx: boolean;
  providerLabel: string;
  storeBuild?: boolean;
  selfUpdateEnabled?: boolean;
  logicalCores: number;
}

export const PUBLIC_WEB_ORIGIN = 'https://mahjong-party.cnabe.stream';

let cachedInfo: DesktopAppInfo | null = null;
let initialized = false;

const DESKTOP_ZOOM_KEY = 'mp_desktop_zoom_v1';
const DESKTOP_ZOOM_LOCKED_KEY = 'mp_desktop_zoom_locked_v1';
const DESKTOP_RES_KEY = 'mp_desktop_res_v1';
const DESKTOP_ASPECT_LOCK_KEY = 'mp_desktop_aspect_lock_v1';
const DESKTOP_ASPECT_RATIO_KEY = 'mp_desktop_aspect_ratio_v1';
const DESKTOP_ZOOM_MIN = 0.6;
const DESKTOP_ZOOM_MAX = 1.6;
let currentDesktopZoom = 1.0;
const zoomListeners = new Set<(scale: number) => void>();
let currentDesktopFullscreen = false;
const fullscreenListeners = new Set<(enabled: boolean) => void>();

export type DesktopAspectRatioKey = '16:9' | '16:10' | '4:3' | '21:9' | '1:1';

export interface DesktopResolutionPreset {
  id: string;
  label: string;
  ratio: DesktopAspectRatioKey;
  width: number;
  height: number;
}

export const DESKTOP_ASPECT_RATIOS: Record<DesktopAspectRatioKey, number> = {
  '16:9': 16 / 9,
  '16:10': 16 / 10,
  '4:3': 4 / 3,
  '21:9': 21 / 9,
  '1:1': 1,
};

export const DESKTOP_RESOLUTION_PRESETS: DesktopResolutionPreset[] = [
  { id: '1280x720', label: '1280×720 (HD)', ratio: '16:9', width: 1280, height: 720 },
  { id: '1366x768', label: '1366×768', ratio: '16:9', width: 1366, height: 768 },
  { id: '1600x900', label: '1600×900 (HD+)', ratio: '16:9', width: 1600, height: 900 },
  { id: '1920x1080', label: '1920×1080 (FHD)', ratio: '16:9', width: 1920, height: 1080 },
  { id: '2560x1440', label: '2560×1440 (QHD)', ratio: '16:9', width: 2560, height: 1440 },
  { id: '3840x2160', label: '3840×2160 (4K)', ratio: '16:9', width: 3840, height: 2160 },
  { id: '1280x800', label: '1280×800', ratio: '16:10', width: 1280, height: 800 },
  { id: '1440x900', label: '1440×900', ratio: '16:10', width: 1440, height: 900 },
  { id: '1920x1200', label: '1920×1200 (WUXGA)', ratio: '16:10', width: 1920, height: 1200 },
  { id: '2560x1600', label: '2560×1600', ratio: '16:10', width: 2560, height: 1600 },
  { id: '1024x768', label: '1024×768 (XGA)', ratio: '4:3', width: 1024, height: 768 },
  { id: '1280x960', label: '1280×960', ratio: '4:3', width: 1280, height: 960 },
  { id: '1600x1200', label: '1600×1200 (UXGA)', ratio: '4:3', width: 1600, height: 1200 },
  { id: '2560x1080', label: '2560×1080', ratio: '21:9', width: 2560, height: 1080 },
  { id: '3440x1440', label: '3440×1440', ratio: '21:9', width: 3440, height: 1440 },
  { id: '1080x1080', label: '1080×1080', ratio: '1:1', width: 1080, height: 1080 },
];

export function getDesktopResolutionId(): string {
  try {
    return localStorage.getItem(DESKTOP_RES_KEY) || '';
  } catch {
    return '';
  }
}

export function getDesktopAspectRatioKey(): DesktopAspectRatioKey {
  try {
    const raw = localStorage.getItem(DESKTOP_ASPECT_RATIO_KEY) as DesktopAspectRatioKey | null;
    if (raw && raw in DESKTOP_ASPECT_RATIOS) return raw;
  } catch {
    // ignore
  }
  return '16:9';
}

export function getDesktopAspectLocked(): boolean {
  try {
    return localStorage.getItem(DESKTOP_ASPECT_LOCK_KEY) === '1';
  } catch {
    return false;
  }
}

export async function setDesktopAspectLock(
  locked: boolean,
  ratioKey?: DesktopAspectRatioKey,
): Promise<void> {
  const key = ratioKey ?? getDesktopAspectRatioKey();
  try {
    localStorage.setItem(DESKTOP_ASPECT_RATIO_KEY, key);
    if (locked) localStorage.setItem(DESKTOP_ASPECT_LOCK_KEY, '1');
    else localStorage.removeItem(DESKTOP_ASPECT_LOCK_KEY);
  } catch {
    // ignore
  }
  if (isDesktopTauriEnv()) {
    try {
      await desktopInvoke('desktop_set_aspect_lock', {
        ratio: locked ? DESKTOP_ASPECT_RATIOS[key] : null,
      });
    } catch {
      // ignore
    }
  }
}

export async function setDesktopWindowResolution(
  preset: DesktopResolutionPreset,
): Promise<[number, number] | null> {
  try {
    localStorage.setItem(DESKTOP_RES_KEY, preset.id);
    localStorage.setItem(DESKTOP_ASPECT_RATIO_KEY, preset.ratio);
  } catch {
    // ignore
  }
  if (!isDesktopTauriEnv()) return null;
  try {
    const applied = await desktopInvoke<[number, number]>('desktop_set_window_size', {
      width: preset.width,
      height: preset.height,
    });
    applyDesktopFullscreenState(false);
    if (getDesktopAspectLocked()) {
      await desktopInvoke('desktop_set_aspect_lock', {
        ratio: DESKTOP_ASPECT_RATIOS[preset.ratio],
      });
    }
    return applied;
  } catch {
    return null;
  }
}

export function getDesktopZoomLocked(): boolean {
  try {
    return localStorage.getItem(DESKTOP_ZOOM_LOCKED_KEY) === '1';
  } catch {
    return false;
  }
}

export function setDesktopZoomLocked(locked: boolean): void {
  try {
    if (locked) localStorage.setItem(DESKTOP_ZOOM_LOCKED_KEY, '1');
    else localStorage.removeItem(DESKTOP_ZOOM_LOCKED_KEY);
  } catch {
    // ignore
  }
  if (typeof document !== 'undefined' && document.documentElement) {
    if (locked) document.documentElement.dataset.zoomLocked = '1';
    else delete document.documentElement.dataset.zoomLocked;
  }
}

export function getDesktopZoom(): number {
  return currentDesktopZoom;
}

export function subscribeDesktopZoom(fn: (scale: number) => void): () => void {
  zoomListeners.add(fn);
  return () => zoomListeners.delete(fn);
}

export function stepDesktopZoom(delta: number): Promise<number> {
  return setDesktopZoom(currentDesktopZoom + delta);
}

export function isDesktopTauriEnv(): boolean {
  return typeof window !== 'undefined' && typeof window.__TAURI_INTERNALS__?.invoke === 'function';
}

export function getDesktopAppInfo(): DesktopAppInfo | null {
  return cachedInfo;
}

export function detectFallbackDesktopPlatform(): DesktopPlatform {
  if (typeof navigator !== 'undefined') {
    const ua = navigator.userAgent || '';
    if (/Macintosh|Mac OS X/i.test(ua)) return 'macos';
    if (/Linux/i.test(ua) && !/Android/i.test(ua)) return 'linux';
  }
  return 'windows';
}

export function getDesktopPlatform(): DesktopPlatform {
  const p = cachedInfo?.platform;
  if (p === 'macos' || p === 'linux' || p === 'windows') return p;
  return detectFallbackDesktopPlatform();
}

export function getDesktopPlatformLabel(platform: DesktopPlatform = getDesktopPlatform()): string {
  if (platform === 'macos') return 'macOS 앱';
  if (platform === 'linux') return 'Linux 앱';
  return 'Windows 앱';
}

export function desktopInvoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isDesktopTauriEnv()) {
    return Promise.reject(new Error('PC 네이티브 앱 환경이 아니에요.'));
  }
  return window.__TAURI_INTERNALS__!.invoke<T>(cmd, args);
}

function applyDesktopFullscreenState(enabled: boolean): void {
  const next = Boolean(enabled);
  currentDesktopFullscreen = next;
  if (typeof document !== 'undefined' && document.documentElement) {
    if (next) document.documentElement.dataset.desktopFullscreen = '1';
    else delete document.documentElement.dataset.desktopFullscreen;
  }
  for (const fn of fullscreenListeners) {
    try {
      fn(next);
    } catch {
      // ignore
    }
  }
}

export function getDesktopFullscreen(): boolean {
  return currentDesktopFullscreen;
}

export function subscribeDesktopFullscreen(fn: (enabled: boolean) => void): () => void {
  fullscreenListeners.add(fn);
  return () => fullscreenListeners.delete(fn);
}

export async function setDesktopFullscreen(enabled: boolean): Promise<boolean> {
  const target = Boolean(enabled);
  if (!isDesktopTauriEnv()) {
    applyDesktopFullscreenState(target);
    return target;
  }
  try {
    const applied = await desktopInvoke<boolean>('desktop_set_fullscreen', { enabled: target });
    applyDesktopFullscreenState(applied);
    return applied;
  } catch {
    return currentDesktopFullscreen;
  }
}

export function toggleDesktopFullscreen(): Promise<boolean> {
  return setDesktopFullscreen(!currentDesktopFullscreen);
}

function clampDesktopZoom(raw: number): number {
  if (!Number.isFinite(raw)) return 1.0;
  const clamped = Math.max(DESKTOP_ZOOM_MIN, Math.min(DESKTOP_ZOOM_MAX, raw));
  return Math.round(clamped * 100) / 100;
}

export async function setDesktopZoom(scale: number): Promise<number> {
  const next = clampDesktopZoom(scale);
  currentDesktopZoom = next;
  try {
    localStorage.setItem(DESKTOP_ZOOM_KEY, String(next));
  } catch {
    // ignore
  }
  for (const fn of zoomListeners) {
    try {
      fn(next);
    } catch {
      // ignore
    }
  }
  if (isDesktopTauriEnv()) {
    try {
      await desktopInvoke<number>('desktop_set_zoom', { scale: next });
    } catch {
      // ignore
    }
  }
  return next;
}

function installDesktopZoomAndFullscreenShortcuts(): void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  window.addEventListener(
    'wheel',
    (ev: WheelEvent) => {
      if (!ev.ctrlKey && !ev.metaKey) return;
      ev.preventDefault();
      if (getDesktopZoomLocked()) return;
      const dir = ev.deltaY < 0 ? 1 : -1;
      void setDesktopZoom(currentDesktopZoom + dir * 0.05);
    },
    { passive: false },
  );
  window.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (ev.key === 'F11' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      ev.preventDefault();
      void toggleDesktopFullscreen();
      return;
    }
    if (ev.altKey && ev.key === 'Enter' && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey) {
      const tag = (ev.target as HTMLElement | null)?.tagName || '';
      const editable = (ev.target as HTMLElement | null)?.isContentEditable;
      if (!editable && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
        ev.preventDefault();
        void toggleDesktopFullscreen();
        return;
      }
    }
    if ((!ev.ctrlKey && !ev.metaKey) || ev.altKey) return;
    if (ev.key === '+' || ev.key === '=' || ev.code === 'NumpadAdd') {
      ev.preventDefault();
      if (getDesktopZoomLocked()) return;
      void setDesktopZoom(currentDesktopZoom + 0.1);
    } else if (ev.key === '-' || ev.key === '_' || ev.code === 'NumpadSubtract') {
      ev.preventDefault();
      if (getDesktopZoomLocked()) return;
      void setDesktopZoom(currentDesktopZoom - 0.1);
    } else if (ev.key === '0' || ev.code === 'Numpad0') {
      ev.preventDefault();
      if (getDesktopZoomLocked()) return;
      void setDesktopZoom(1.0);
    }
  });
}

export function resolveDesktopExternalUrl(
  rawHref: string | null | undefined,
  baseHref: string,
): string | null {
  const trimmed = String(rawHref || '').trim();
  if (!trimmed || trimmed.startsWith('#')) return null;
  try {
    const target = new URL(trimmed, baseHref);
    if (target.protocol !== 'https:' && target.protocol !== 'http:') return null;
    const base = new URL(baseHref);
    if (target.origin === base.origin) return null;
    return target.href;
  } catch {
    return null;
  }
}

export async function openDesktopExternalUrl(url: string): Promise<boolean> {
  if (typeof window === 'undefined' || !window.__TAURI_INTERNALS__) return false;
  try {
    await desktopInvoke('desktop_open_external_url', { url });
    return true;
  } catch {
    return false;
  }
}

function installDesktopExternalLinkHandler(): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;

  document.addEventListener('click', (ev: MouseEvent) => {
    if (ev.defaultPrevented || ev.button !== 0) return;
    const target = ev.target as Element | null;
    const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!anchor) return;
    const rawHref = anchor.getAttribute('href');
    const externalUrl = resolveDesktopExternalUrl(rawHref, window.location.href);
    if (!externalUrl) return;
    if (anchor.target === '_blank' || !rawHref?.startsWith('/')) {
      ev.preventDefault();
      void desktopInvoke('desktop_open_external_url', { url: externalUrl }).catch(() => {});
    }
  });

  if (typeof window.open === 'function') {
    const origOpen = window.open.bind(window);
    window.open = ((url?: string | URL, target?: string, features?: string) => {
      const raw = typeof url === 'string' ? url : url instanceof URL ? url.href : '';
      const externalUrl = resolveDesktopExternalUrl(raw, window.location.href);
      if (externalUrl) {
        void desktopInvoke('desktop_open_external_url', { url: externalUrl }).catch(() => {});
        // Return a truthy handle so callers checking `if (!opened)` never fall back to `window.location.href`
        // and accidentally navigate the Tauri WebView away from the app!
        return { closed: false, close() {} } as unknown as Window;
      }
      return origOpen(url, target, features);
    }) as typeof window.open;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + step));
    for (let j = 0; j < sub.length; j++) {
      bin += String.fromCharCode(sub[j]);
    }
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function installDesktopFetchProxy(): void {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  const origFetch = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url;

    try {
      const u = new URL(rawUrl, window.location.origin);

      // 1. Intercept `/api/model-proxy?file=...` and download directly via Rust from GitHub Releases
      if (u.origin === window.location.origin && u.pathname === '/api/model-proxy') {
        const fileName = u.searchParams.getAll('file').length === 1 ? u.searchParams.get('file') : null;
        if (!fileName) {
          return new Response(JSON.stringify({ ok: false, error: 'Missing file param' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        const buf = await desktopInvoke<ArrayBuffer>('desktop_download_official_model_bytes', {
          fileName,
        });
        return new Response(buf, {
          status: 200,
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(buf.byteLength),
          },
        });
      }

      // 2. Relay `/api/feedback` (relative or public site) through Rust so WebView2 never hits CORS
      const isFeedback =
        (u.origin === window.location.origin && u.pathname === '/api/feedback') ||
        (u.origin === PUBLIC_WEB_ORIGIN && u.pathname === '/api/feedback') ||
        (u.origin === 'https://paipu-api.cnabe.stream' && u.pathname === '/api/feedback');
      if (isFeedback) {
        const targetHref =
          u.origin === window.location.origin ? `${PUBLIC_WEB_ORIGIN}/api/feedback` : u.href;
        const method = (init?.method || (input instanceof Request ? input.method : 'POST')).toUpperCase();
        const hdrs: Record<string, string> = {};
        const srcHeaders = new Headers(
          init?.headers || (input instanceof Request ? input.headers : undefined),
        );
        srcHeaders.forEach((v, k) => {
          hdrs[k] = v;
        });
        const reqObj = new Request(input, init);
        const bytesIn = reqObj.body ? new Uint8Array(await reqObj.arrayBuffer()) : null;
        const resp = await desktopInvoke<{
          status: number;
          headers: Record<string, string>;
          bodyB64: string;
        }>('desktop_http_fetch', {
          url: targetHref,
          method,
          headers: hdrs,
          bodyB64: bytesIn ? bytesToBase64(bytesIn) : null,
        });
        const respBytes = base64ToBytes(resp.bodyB64).buffer as ArrayBuffer;
        const respHeaders = new Headers();
        for (const [k, v] of Object.entries(resp.headers || {})) {
          try {
            respHeaders.set(k, v);
          } catch {
            // ignore
          }
        }
        return new Response(respBytes, { status: resp.status, headers: respHeaders });
      }
    } catch (err) {
      if (rawUrl.includes('/api/model-proxy')) {
        return new Response(
          JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }),
          { status: 502, headers: { 'Content-Type': 'application/json' } },
        );
      }
    }

    return origFetch(input, init);
  };
}

async function listenTauriEvent<T>(eventName: string, handler: (payload: T) => void): Promise<void> {
  const internals = window.__TAURI_INTERNALS__;
  if (!internals?.invoke || !internals?.transformCallback) return;
  const cbId = internals.transformCallback<{ payload: T }>((ev) => {
    if (ev && 'payload' in ev) {
      handler(ev.payload);
    }
  });
  await internals.invoke('plugin:event|listen', {
    event: eventName,
    target: { kind: 'Any' },
    handler: cbId,
  });
}

export async function initDesktopBridge(): Promise<void> {
  if (initialized || !isDesktopTauriEnv()) return;
  initialized = true;

  try {
    cachedInfo = await desktopInvoke<DesktopAppInfo>('desktop_get_app_info');
  } catch {
    cachedInfo = {
      versionName: '1.0.0',
      versionCode: 0,
      platform: detectFallbackDesktopPlatform(),
      nativeOnnx: true,
      providerLabel: 'CPU',
      logicalCores: 4,
    };
  }

  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.desktopApp = '1';
    document.documentElement.dataset.desktopPlatform = getDesktopPlatform();
  }

  installDesktopFetchProxy();
  installDesktopExternalLinkHandler();
  installDesktopZoomAndFullscreenShortcuts();

  try {
    const saved = Number(localStorage.getItem(DESKTOP_ZOOM_KEY) || '1');
    if (Number.isFinite(saved) && saved >= DESKTOP_ZOOM_MIN && saved <= DESKTOP_ZOOM_MAX) {
      currentDesktopZoom = clampDesktopZoom(saved);
      if (Math.abs(currentDesktopZoom - 1.0) > 0.001) {
        void desktopInvoke<number>('desktop_set_zoom', { scale: currentDesktopZoom }).catch(() => {});
      }
    }
    if (getDesktopZoomLocked() && typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.dataset.zoomLocked = '1';
    }
    if (getDesktopAspectLocked()) {
      const rk = getDesktopAspectRatioKey();
      void desktopInvoke('desktop_set_aspect_lock', {
        ratio: DESKTOP_ASPECT_RATIOS[rk],
      }).catch(() => {});
    }
  } catch {
    // ignore
  }

  await listenTauriEvent<boolean>('jakyeon-native-fullscreen', (enabled) => {
    applyDesktopFullscreenState(Boolean(enabled));
  }).catch(() => {});
  try {
    const initialFs = await desktopInvoke<boolean>('desktop_get_fullscreen');
    applyDesktopFullscreenState(Boolean(initialFs));
  } catch {
    // ignore
  }

  await listenTauriEvent<{ cbId: string; completed: number; total: number; detail: string }>(
    'jakyeon-native-progress',
    (ev) => {
      if (window.__jakyeonNativeProgress) {
        window.__jakyeonNativeProgress(ev.cbId, JSON.stringify(ev));
      }
    },
  ).catch(() => {});
}
