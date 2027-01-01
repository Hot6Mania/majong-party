/**
 * Dedicated Settings Tab (`/settings`) for 작연 (雀宴 · Mahjong Party).
 * Modeled on `paipu-review`'s `accountView.ts` with 4 clean sub-tabs:
 *  - 일반 · 화면 (Theme, Display Mode/Fullscreen, Resolution & Aspect Ratio, Smooth Aspect Lock, UI Zoom, PWA Pull-to-Refresh, Native Updates)
 *  - 계정 · 동기화 (Discord OAuth2 Login/Link, Guest Start, Nickname, Extreme-Compressed MCRZ1+Brotli-11 Cloud Sync)
 *  - 탁자 · 조작 (Table Appearance 3D/2D & Colors, Controls & Assist Toggles, Multi-Channel Audio Mixer)
 *  - 데이터 · 정보 (Local JSON Backup/Restore, Match Diagnostic Logs & Feedback, App Install, Reset)
 */

import {
  getNativeAppInfo,
  isDesktopNativeApp,
  isNativeApp,
  isSelfUpdateEnabled,
} from '../native/androidBridge.ts';
import {
  DESKTOP_ASPECT_RATIOS,
  DESKTOP_RESOLUTION_PRESETS,
  type DesktopAspectRatioKey,
  getDesktopAspectLocked,
  getDesktopAspectRatioKey,
  getDesktopFullscreen,
  getDesktopResolutionId,
  getDesktopZoom,
  getDesktopZoomLocked,
  setDesktopAspectLock,
  setDesktopFullscreen,
  setDesktopWindowResolution,
  setDesktopZoom,
  setDesktopZoomLocked,
  stepDesktopZoom,
} from '../native/desktopBridge.ts';
import { onlineClient } from '../online/onlineClient.ts';
import {
  type CloudSyncStats,
  exportLocalBackupPayload,
  getCachedCloudSyncStats,
  getLastCloudSyncAt,
  importLocalBackupPayload,
  isAutoCloudSyncEnabled,
  setAutoCloudSyncEnabled,
  syncAllWithCloud,
} from '../storage/cloudSync.ts';
import { clearAllMatchRecords, getSavedMatchReviews, listMatchRecords } from '../storage/matchHistory.ts';
import { clearAllVaultModels, listVaultModels } from '../storage/mcrModelVault.ts';
import {
  bindAppearanceControls,
  loadTableAppearance,
  renderAppearanceControlsHtml,
  saveTableAppearance,
} from '../storage/tableAppearance.ts';
import { type ThemePref, applyThemePref, getThemePref, resolveEffectiveTheme } from '../storage/theme.ts';
import { bindAudioMixerEvents, renderAudioMixerHtml } from './audioMixerUi.ts';
import { openFeedbackModal } from './feedbackModal.ts';
import { loadLobbyPrefs, saveLobbyPrefs } from './lobbyView.ts';
import {
  canUseFullscreenApi,
  exitFullscreenSafe,
  isFullscreenActive,
  openAppInstallModal,
  requestFullscreenSafe,
} from './mobileViewport.ts';
import { renderModelsView } from './modelsView.ts';
import { isPullToRefreshEnabledPref, setPullToRefreshEnabledPref } from './pullToRefresh.ts';
import { showNativeToast } from './updateModal.ts';

export type SettingsSubTab = 'general' | 'account' | 'gameplay' | 'models' | 'data';

const SET_TAB_ICONS: Record<SettingsSubTab, string> = {
  general: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`,
  account: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`,
  gameplay: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5" fill="currentColor" stroke="none"/><circle cx="15.5" cy="15.5" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/></svg>`,
  models: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><line x1="9" y1="1" x2="9" y2="4"/><line x1="15" y1="1" x2="15" y2="4"/><line x1="9" y1="20" x2="9" y2="23"/><line x1="15" y1="20" x2="15" y2="23"/><line x1="20" y1="9" x2="23" y2="9"/><line x1="20" y1="14" x2="23" y2="14"/><line x1="1" y1="9" x2="4" y2="9"/><line x1="1" y1="14" x2="4" y2="14"/></svg>`,
  data: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg>`,
};

let activeSettingsSubTab: SettingsSubTab = 'general';

export function setActiveSettingsSubTab(tab: SettingsSubTab): void {
  activeSettingsSubTab = tab;
}

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtBytes(n: number): string {
  if (!n || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function fmtDateTime(ts: number): string {
  if (!ts) return '동기화 기록 없음';
  const d = new Date(ts);
  const pad = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface SettingsViewOptions {
  onThemeChanged: () => void;
  onCheckUpdate?: () => void;
  onModelsCleared?: () => void;
  hasAvailableUpdate?: boolean;
  latestUpdateVersion?: string;
  /** When mounted inside Online Lobby's own `settings` scene (never navigates to Play shell) */
  embeddedInOnline?: boolean;
}

export async function renderSettingsView(
  container: HTMLElement,
  opts: SettingsViewOptions,
): Promise<void> {
  // Handle Discord OAuth2 callback returning directly to `/settings`
  onlineClient.ensureNativeAuthBridge();
  const cb = onlineClient.consumeDiscordAuthCallbackFromHash();
  let statusNotice = '';
  let statusIsError = false;
  if (cb.error) {
    statusNotice = cb.error;
    statusIsError = true;
    activeSettingsSubTab = 'account';
  } else if (cb.tokenApplied || cb.linked) {
    await onlineClient.refreshMe();
    const provLabel = cb.provider === 'google' ? 'Google' : 'Discord';
    statusNotice = cb.linked
      ? `${provLabel} 계정이 연동되었어요! 이제 다른 기기에서도 패보와 복기 기록이 동기화돼요.`
      : `${provLabel}로 로그인되었어요!`;
    activeSettingsSubTab = 'account';
  }

  let discordEnabled = false;
  let googleEnabled = false;
  let syncing = false;
  let editingNick = false;
  let cachedStats: CloudSyncStats | null = getCachedCloudSyncStats();
  let currentUser = onlineClient.getState().user;
  let localMatches: Awaited<ReturnType<typeof listMatchRecords>> = [];
  let vaultModels: Awaited<ReturnType<typeof listVaultModels>> = [];

  const isDesktop = isDesktopNativeApp();
  const webFsSupported = !isDesktop && canUseFullscreenApi();

  const discordSvg = `<svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg>`;

  const render = () => {
    const themePref = getThemePref();
    const effTheme = resolveEffectiveTheme(themePref);
    const fsActive = isDesktop ? getDesktopFullscreen() : isFullscreenActive();
    const zoomPct = Math.round((getDesktopZoom() || 1) * 100);
    const zoomLocked = getDesktopZoomLocked();
    const curResId = getDesktopResolutionId();
    const curAspect = getDesktopAspectRatioKey();
    const aspectLocked = getDesktopAspectLocked();
    const ptrOn = isPullToRefreshEnabledPref();
    const autoSyncOn = isAutoCloudSyncEnabled();
    const lastSyncAt = getLastCloudSyncAt();
    const totalLocalReviews = localMatches.reduce((s, m) => s + getSavedMatchReviews(m).length, 0);
    const nativeInfo = getNativeAppInfo();

    const aspectGroups: Array<{ ratio: DesktopAspectRatioKey; title: string }> = [
      { ratio: '16:9', title: '16:9 (와이드 · FHD/QHD/4K)' },
      { ratio: '16:10', title: '16:10' },
      { ratio: '4:3', title: '4:3' },
      { ratio: '21:9', title: '21:9 (울트라와이드)' },
      { ratio: '1:1', title: '1:1' },
    ];
    const zoomPresets = [75, 80, 85, 90, 95, 100, 110, 125, 150];

    const generalHtml = `
      <section class="mp-set-card">
        <div class="mp-set-card-head">
          <div>
            <h2>화면 테마</h2>
            <p class="mp-sub">기기 시스템 설정을 따르거나 라이트·다크 테마를 고정할 수 있어요.</p>
          </div>
          <span class="mp-pill">${effTheme === 'dark' ? '다크' : '라이트'}</span>
        </div>
        <div class="mp-set-row">
          <div class="mp-set-copy">
            <strong>테마 모드</strong>
            <span>${
              themePref === 'system'
                ? `시스템 설정 자동 적용 중 (현재 ${effTheme === 'dark' ? '다크' : '라이트'})`
                : themePref === 'dark'
                  ? '항상 어두운 다크 모드로 표시해요.'
                  : '항상 밝은 라이트 모드로 표시해요.'
            }</span>
          </div>
          <div class="mp-seg-group" role="group" aria-label="화면 테마 선택">
            <button type="button" class="mp-seg-btn ${themePref === 'light' ? 'is-active' : ''}" data-set-theme="light">라이트</button>
            <button type="button" class="mp-seg-btn ${themePref === 'dark' ? 'is-active' : ''}" data-set-theme="dark">다크</button>
            <button type="button" class="mp-seg-btn ${themePref === 'system' ? 'is-active' : ''}" data-set-theme="system">시스템 설정</button>
          </div>
        </div>
      </section>

      <section class="mp-set-card">
        <div class="mp-set-card-head">
          <div>
            <h2>화면 표시 · 해상도 · 비율</h2>
            <p class="mp-sub">${
              isDesktop
                ? '창 크기 · 해상도 · 비율 고정 드래그(Win32 부드러운 보정) · 전체 창모드 · UI 배율을 조절해요.'
                : '전체화면 전환을 지원해요. 해상도·창 비율 고정 조절은 Windows PC 앱에서 즉시 적용돼요.'
            }</p>
          </div>
          <span class="mp-pill">${fsActive ? '전체 창모드' : '창 모드'}${isDesktop ? ` · ${zoomPct}%` : ''}</span>
        </div>

        <div class="mp-set-stack">
          <div class="mp-set-row">
            <div class="mp-set-copy">
              <strong>화면 표시 모드</strong>
              <span>타이틀바와 테두리 없이 화면 전체를 가득 채워요. ${isDesktop ? 'F11 또는 Alt+Enter로도 즉시 전환할 수 있어요.' : '상단바 전체화면 버튼에서도 바로 전환할 수 있어요.'}</span>
            </div>
            <div class="mp-seg-group" role="group" aria-label="화면 표시 모드">
              <button type="button" class="mp-seg-btn ${!fsActive ? 'is-active' : ''}" data-set-fs="windowed" ${!isDesktop && !webFsSupported ? 'disabled' : ''}>창 모드</button>
              <button type="button" class="mp-seg-btn ${fsActive ? 'is-active' : ''}" data-set-fs="fullscreen" ${!isDesktop && !webFsSupported ? 'disabled' : ''}>전체 창모드</button>
            </div>
          </div>

          <div class="mp-set-row is-stacked">
            <div class="mp-set-copy">
              <strong>해상도 · 화면 비율 프리셋</strong>
              <span>${
                isDesktop
                  ? 'FHD(1920×1080), QHD(2560×1440), 4K, 16:10, 4:3, 21:9 등 원하는 창 크기로 바로 맞춥니다.'
                  : '현재 웹 브라우저 환경이에요. PC 앱(.exe)에서는 아래 버튼으로 창 해상도를 즉시 조절할 수 있어요.'
              }</span>
            </div>
            <div class="mp-set-res-groups">
              ${aspectGroups
                .map((grp) => {
                  const items = DESKTOP_RESOLUTION_PRESETS.filter((p) => p.ratio === grp.ratio);
                  return `
                    <div class="mp-set-res-group">
                      <span class="mp-set-res-lbl">${grp.ratio}</span>
                      <div class="mp-seg-group mp-set-res-seg" role="group" aria-label="${grp.title}">
                        ${items
                          .map(
                            (p) =>
                              `<button type="button" class="mp-seg-btn ${curResId === p.id ? 'is-active' : ''}" data-set-res="${p.id}" ${!isDesktop ? 'disabled' : ''}>${p.label}</button>`,
                          )
                          .join('')}
                      </div>
                    </div>
                  `;
                })
                .join('')}
            </div>
          </div>

          <div class="mp-set-row">
            <div class="mp-set-copy">
              <strong>창 크기 조절 시 화면 비율 고정</strong>
              <span>체크하면 창 테두리나 모서리를 드래그할 때 선택한 비율(${curAspect})이 흔들림 없이 부드럽게 유지돼요.</span>
            </div>
            <div class="mp-set-aspect-ctrl">
              <div class="mp-seg-group" role="group" aria-label="고정할 화면 비율">
                ${(Object.keys(DESKTOP_ASPECT_RATIOS) as DesktopAspectRatioKey[])
                  .map(
                    (rk) =>
                      `<button type="button" class="mp-seg-btn ${curAspect === rk ? 'is-active' : ''}" data-set-aspect="${rk}" ${!isDesktop ? 'disabled' : ''}>${rk}</button>`,
                  )
                  .join('')}
              </div>
              <label class="mp-check-inline">
                <input type="checkbox" id="set-aspect-lock" ${aspectLocked ? 'checked' : ''} ${!isDesktop ? 'disabled' : ''} />
                <span>비율 고정</span>
              </label>
            </div>
          </div>

          ${
            isDesktop
              ? `
                <div class="mp-set-row is-stacked">
                  <div class="mp-set-copy">
                    <strong>UI 배율 (60% ~ 160%)</strong>
                    <span>앱 내부 글자와 화면 크기를 조절해요. Ctrl+휠 또는 Ctrl +/-/0 단축키도 지원합니다.</span>
                  </div>
                  <div class="mp-set-zoom-ctrl">
                    <div class="mp-seg-group mp-set-res-seg">
                      ${zoomPresets
                        .map(
                          (p) =>
                            `<button type="button" class="mp-seg-btn ${zoomPct === p ? 'is-active' : ''}" data-set-zoom="${p}">${p}%</button>`,
                        )
                        .join('')}
                    </div>
                    <div class="mp-seg-group">
                      <button type="button" class="mp-seg-btn" id="set-zoom-out" aria-label="축소">−</button>
                      <button type="button" class="mp-seg-btn" id="set-zoom-reset">${zoomPct}%</button>
                      <button type="button" class="mp-seg-btn" id="set-zoom-in" aria-label="확대">+</button>
                    </div>
                  </div>
                </div>
                <label class="mp-set-row is-toggle">
                  <div class="mp-set-copy">
                    <strong>UI 배율 고정 (상단바 배율 숨기기 · Ctrl+휠 잠금)</strong>
                    <span>켜면 상단바의 배율 조절 버튼을 숨기고 실수로 배율이 바뀌는 것을 막아요.</span>
                  </div>
                  <input type="checkbox" id="set-zoom-lock" ${zoomLocked ? 'checked' : ''} />
                </label>
              `
              : ''
          }

          ${
            !isNativeApp()
              ? `
                <label class="mp-set-row is-toggle">
                  <div class="mp-set-copy">
                    <strong>웹 · PWA 일반 화면 당겨서 새로고침</strong>
                    <span>로비·모델 보관함·대국 기록·설정 화면 최상단에서 아래로 강하게 당기면 새로고침해요. (대국 탁자·온라인 로비·패보 복기 화면에서는 절대 동작하지 않아요)</span>
                  </div>
                  <input type="checkbox" id="set-ptr-toggle" ${ptrOn ? 'checked' : ''} />
                </label>
              `
              : ''
          }
        </div>
      </section>

      ${
        isNativeApp()
          ? `
            <section class="mp-set-card">
              <div class="mp-set-card-head">
                <div>
                  <h2>앱 버전 · 업데이트</h2>
                  <p class="mp-sub">${esc(nativeInfo?.providerLabel || '네이티브 앱')}</p>
                </div>
                <span class="mp-pill">v${esc(nativeInfo?.versionName || '1.0.0')}</span>
              </div>
              <div class="mp-set-row">
                <div class="mp-set-copy">
                  <strong>${
                    opts.hasAvailableUpdate
                      ? `새 버전 v${esc(opts.latestUpdateVersion)} 업데이트가 있어요`
                      : '최신 버전 확인'
                  }</strong>
                  <span>${
                    isSelfUpdateEnabled()
                      ? '새 릴리즈를 확인하고 앱 안에서 바로 업데이트할 수 있어요.'
                      : '스토어에서 최신 버전으로 자동 업데이트돼요.'
                  }</span>
                </div>
                ${
                  isSelfUpdateEnabled()
                    ? `<button type="button" class="mp-btn mp-btn-primary mp-btn-sm" id="set-check-update">업데이트 확인</button>`
                    : ''
                }
              </div>
            </section>
          `
          : ''
      }
    `;

    const isDiscordLinked = Boolean(currentUser?.linkedProviders?.includes('discord'));
    const isGoogleLinked = Boolean(currentUser?.linkedProviders?.includes('google'));
    const googleSvg = `<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M21.8 12.23c0-.72-.06-1.42-.19-2.09H12v3.96h5.5a4.7 4.7 0 0 1-2.04 3.09v2.57h3.3c1.93-1.78 3.04-4.4 3.04-7.53Z"/><path fill="#34A853" d="M12 22c2.75 0 5.06-.91 6.75-2.46l-3.3-2.57c-.91.61-2.08.98-3.45.98-2.65 0-4.9-1.79-5.7-4.2H2.89v2.65A10 10 0 0 0 12 22Z"/><path fill="#FBBC05" d="M6.3 13.75a6.03 6.03 0 0 1 0-3.5V7.6H2.89a10 10 0 0 0 0 8.8l3.41-2.65Z"/><path fill="#EA4335" d="M12 6.05c1.5 0 2.84.51 3.9 1.52l2.92-2.92C17.05 2.99 14.74 2 12 2A10 10 0 0 0 2.89 7.6l3.41 2.65c.8-2.41 3.05-4.2 5.7-4.2Z"/></svg>`;
    const savingPct =
      cachedStats && cachedStats.totalRawBytes > 0
        ? Math.max(0, (1 - cachedStats.totalCompressedBytes / cachedStats.totalRawBytes) * 100)
        : 0;

    const accountHtml = `
      ${
        statusNotice
          ? `<div class="mp-set-banner ${statusIsError ? 'is-error' : 'is-ok'}">${esc(statusNotice)}</div>`
          : ''
      }
      <section class="mp-set-card">
        <div class="mp-set-card-head">
          <div>
            <h2>계정 · 로그인 연동</h2>
            <p class="mp-sub">Google 또는 Discord 계정을 연동하면 PC 앱 · 웹 · 모바일 간 온라인 프로필과 패보·AI 복기 기록이 하나로 동기화돼요.</p>
          </div>
          <span class="mp-pill">${currentUser ? (isGoogleLinked && isDiscordLinked ? 'Google · Discord 연동됨' : isGoogleLinked ? 'Google 연동됨' : isDiscordLinked ? 'Discord 연동됨' : '게스트 계정') : '미로그인'}</span>
        </div>

        ${
          currentUser
            ? `
              <div class="mp-set-acct-box">
                <div class="mp-set-acct-head">
                  <div>
                    ${
                      editingNick
                        ? `
                          <div class="mp-set-nick-edit">
                            <input type="text" id="set-nick-input" class="mp-input" maxlength="16" value="${esc(currentUser.nickname)}" />
                            <button type="button" class="mp-btn mp-btn-primary mp-btn-sm" id="set-nick-save">저장</button>
                            <button type="button" class="mp-btn mp-btn-sm" id="set-nick-cancel">취소</button>
                          </div>
                        `
                        : `
                          <div class="mp-set-acct-name">
                            <strong>${esc(currentUser.displayName)}</strong>
                            <button type="button" class="mp-btn mp-btn-sm" id="set-nick-edit">닉네임 변경</button>
                          </div>
                        `
                    }
                    <div class="mp-sub" style="margin-top:4px">
                      친구 코드 <b>${esc(currentUser.friendCode)}</b>
                      <button type="button" class="mp-link-btn" id="set-copy-fcode" style="margin-left:6px">복사</button>
                      · 시즌 0 레이팅 <b>${currentUser.rating}</b>
                    </div>
                  </div>
                </div>

                <div class="mp-set-linked-row">
                  <div class="mp-set-linked-left">
                    <span class="mp-set-google-ico">${googleSvg}</span>
                    <div>
                      <strong>Google 계정</strong>
                      <span>${
                        isGoogleLinked
                          ? '연동 완료 · 다른 기기에서도 Google로 바로 로그인할 수 있어요.'
                          : '미연동 · Google 계정을 연결하면 기기를 바꿔도 모든 기록이 유지돼요.'
                      }</span>
                    </div>
                  </div>
                  ${
                    isGoogleLinked
                      ? `<span class="mp-pill">연동됨</span>`
                      : `<button type="button" class="mp-btn mp-btn-google mp-btn-sm" id="set-link-google" ${!googleEnabled ? 'disabled' : ''}>${googleSvg}<span>Google 연동</span></button>`
                  }
                </div>

                <div class="mp-set-linked-row">
                  <div class="mp-set-linked-left">
                    <span class="mp-set-discord-ico">${discordSvg}</span>
                    <div>
                      <strong>Discord 계정</strong>
                      <span>${
                        isDiscordLinked
                          ? '연동 완료 · 다른 기기에서도 같은 계정으로 로그인할 수 있어요.'
                          : '미연동 · 게스트 계정을 Discord에 연결하면 기기를 바꿔도 모든 기록이 유지돼요.'
                      }</span>
                    </div>
                  </div>
                  ${
                    isDiscordLinked
                      ? `<span class="mp-pill">연동됨</span>`
                      : `<button type="button" class="mp-btn mp-btn-discord mp-btn-sm" id="set-link-discord" ${!discordEnabled ? 'disabled' : ''}>${discordSvg}<span>Discord 연동</span></button>`
                  }
                </div>

                <div class="mp-set-acct-actions">
                  <button type="button" class="mp-btn mp-btn-sm" id="set-logout">로그아웃</button>
                  <button type="button" class="mp-btn mp-btn-sm mp-btn-danger" id="set-logout-all">모든 기기 로그아웃</button>
                </div>
              </div>
            `
            : `
              <div class="mp-set-login-stack">
                <button type="button" class="mp-btn mp-btn-google mp-btn-lg" id="set-login-google" ${!googleEnabled ? 'disabled' : ''}>
                  ${googleSvg}
                  <span>Google로 계속하기</span>
                </button>
                <button type="button" class="mp-btn mp-btn-discord mp-btn-lg" id="set-login-discord" ${!discordEnabled ? 'disabled' : ''}>
                  ${discordSvg}
                  <span>Discord로 계속하기</span>
                </button>
                ${
                  !googleEnabled && !discordEnabled
                    ? `<p class="mp-sub" style="margin:0">서버에 OAuth 키가 아직 등록되지 않았어요. 아래 게스트 닉네임으로 바로 시작한 뒤 나중에 계정을 연동할 수 있어요.</p>`
                    : ''
                }
                <div class="mp-set-guest-form">
                  <input type="text" id="set-guest-nick" class="mp-input" maxlength="16" placeholder="게스트 닉네임 입력 (2~16자)" value="${esc(loadLobbyPrefs().playerName || '')}" />
                  <button type="button" class="mp-btn mp-btn-primary" id="set-guest-start">게스트 계정 시작</button>
                </div>
              </div>
            `
        }
      </section>

      <section class="mp-set-card">
        <div class="mp-set-card-head">
          <div>
            <h2>클라우드 패보 · AI 복기 극한 압축 동기화</h2>
            <p class="mp-sub">국표 144패 산술 범위 코딩(MCRZ1) + 서버 Brotli-11 극한 압축으로 패보와 AI 복기 결과를 96~99% 절감해 저장하고, 모든 기기에서 양방향 동기화해요.</p>
          </div>
          <span class="mp-pill">MCRZ1 · Brotli-11</span>
        </div>

        <div class="mp-set-sync-metrics">
          <div class="mp-set-metric">
            <span>내 기기 대국 기록</span>
            <strong>${localMatches.length}건</strong>
          </div>
          <div class="mp-set-metric">
            <span>내 기기 AI 복기</span>
            <strong>${totalLocalReviews}건</strong>
          </div>
          <div class="mp-set-metric">
            <span>서버 압축 저장량</span>
            <strong>${
              cachedStats && cachedStats.totalCompressedBytes > 0
                ? `${fmtBytes(cachedStats.totalCompressedBytes)} <small>(-${savingPct.toFixed(1)}%)</small>`
                : '-'
            }</strong>
          </div>
          <div class="mp-set-metric">
            <span>최근 동기화</span>
            <strong>${esc(fmtDateTime(lastSyncAt))}</strong>
          </div>
        </div>

        <label class="mp-set-row is-toggle" style="margin-top:12px">
          <div class="mp-set-copy">
            <strong>자동 클라우드 동기화</strong>
            <span>로그인 상태에서 대국이 끝나거나 AI 복기를 저장하면 백그라운드에서 극한 압축해 자동 업로드해요.</span>
          </div>
          <input type="checkbox" id="set-auto-sync" ${autoSyncOn ? 'checked' : ''} />
        </label>

        <div class="mp-set-acct-actions" style="margin-top:12px">
          <button type="button" class="mp-btn mp-btn-primary" id="set-sync-now" ${!currentUser || syncing ? 'disabled' : ''}>
            ${syncing ? '극한 압축 동기화 중…' : '지금 양방향 동기화'}
          </button>
          ${
            cachedStats && cachedStats.totalRawBytes > 0
              ? `<span class="mp-sub">원본 ${fmtBytes(cachedStats.totalRawBytes)} → 서버 ${fmtBytes(cachedStats.totalCompressedBytes)} (대국 ${cachedStats.totalMatches}건 · 복기 ${cachedStats.totalReviews}건)</span>`
              : ''
          }
        </div>
      </section>
    `;

    const lobbyPrefs = loadLobbyPrefs();
    const appearance = loadTableAppearance();
    const gameplayHtml = `
      <section class="mp-set-card">
        <div class="mp-set-card-head">
          <div>
            <h2>탁자 화면 · 색상 · 재질</h2>
            <p class="mp-sub">AI 대국 · 온라인 대전 · 패보 복기 화면에 공통 적용돼요.</p>
          </div>
          <span class="mp-pill">${appearance.mode.toUpperCase()}</span>
        </div>
        <div id="set-appearance-host">
          ${renderAppearanceControlsHtml(appearance, { include3dToggle: true })}
        </div>
      </section>

      <section class="mp-set-card">
        <div class="mp-set-card-head">
          <div>
            <h2>대국 조작 · 어시스트 기본값</h2>
            <p class="mp-sub">온라인 대전과 로컬 AI 대국의 기본 편의 조작을 설정해요.</p>
          </div>
        </div>
        <div class="mp-set-stack">
          <div class="mp-set-row">
            <div class="mp-set-copy">
              <strong>타패 조작 방식</strong>
              <span>1클릭은 누르자마자 타패하고, 2탭은 첫 탭으로 패를 올린 뒤 다시 탭해 타패해요.</span>
            </div>
            <div class="mp-seg-group">
              <button type="button" class="mp-seg-btn ${lobbyPrefs.oneClickDiscard ? 'is-active' : ''}" data-set-discard="1">1클릭 타패</button>
              <button type="button" class="mp-seg-btn ${!lobbyPrefs.oneClickDiscard ? 'is-active' : ''}" data-set-discard="0">2탭 확인 타패</button>
            </div>
          </div>
          <label class="mp-set-row is-toggle">
            <div class="mp-set-copy">
              <strong>우클릭 쯔모기리 · 패스</strong>
              <span>PC에서 우클릭으로 바로 쯔모기리하거나 후로를 패스해요.</span>
            </div>
            <input type="checkbox" data-set-lpref="rightClickPass" ${lobbyPrefs.rightClickPass ? 'checked' : ''} />
          </label>
          <label class="mp-set-row is-toggle">
            <div class="mp-set-copy">
              <strong>더블탭 쯔모기리 · 패스</strong>
              <span>탁자 빈 곳을 두 번 눌러 빠르게 쯔모기리·패스해요.</span>
            </div>
            <input type="checkbox" data-set-lpref="doubleTapPass" ${lobbyPrefs.doubleTapPass ? 'checked' : ''} />
          </label>
          <label class="mp-set-row is-toggle">
            <div class="mp-set-copy">
              <strong>자동 보화</strong>
              <span>화패가 들어오면 자동으로 보화해요.</span>
            </div>
            <input type="checkbox" data-set-lpref="autoFlowerForHuman" ${lobbyPrefs.autoFlowerForHuman ? 'checked' : ''} />
          </label>
          <label class="mp-set-row is-toggle">
            <div class="mp-set-copy">
              <strong>자동 화료</strong>
              <span>최소 8점을 채워 화료 가능할 때 바로 선언해요.</span>
            </div>
            <input type="checkbox" data-set-lpref="autoHuForHuman" ${lobbyPrefs.autoHuForHuman ? 'checked' : ''} />
          </label>
          <label class="mp-set-row is-toggle">
            <div class="mp-set-copy">
              <strong>손패 자동 정리 (리패)</strong>
              <span>끄면 손패를 좌우로 드래그해 원하는 순서로 리패할 수 있어요.</span>
            </div>
            <input type="checkbox" data-set-lpref="autoSort" ${lobbyPrefs.autoSort ? 'checked' : ''} />
          </label>
          <label class="mp-set-row is-toggle">
            <div class="mp-set-copy">
              <strong>바닥 동일패 강조 · 텐파이 대기패 안내</strong>
              <span>패를 올리거나 드래그할 때 강에 버려진 같은 패와 남은 대기 매수를 표시해요.</span>
            </div>
            <input type="checkbox" data-set-lpref="showTenpaiAssist" ${lobbyPrefs.showTenpaiAssist ? 'checked' : ''} />
          </label>
          <label class="mp-set-row is-toggle">
            <div class="mp-set-copy">
              <strong>쯔모기리 · 테다시 구분 음영</strong>
              <span>버림패 음영으로 쯔모기리와 테다시를 구분해 표시해요.</span>
            </div>
            <input type="checkbox" data-set-lpref="showTsumogiri" ${lobbyPrefs.showTsumogiri ? 'checked' : ''} />
          </label>
        </div>
      </section>

      <section class="mp-set-card">
        <div class="mp-set-card-head">
          <div>
            <h2>오디오 · 보이스 믹서</h2>
            <p class="mp-sub">마스터·효과음·캐릭터 보이스 음량을 세부 조절해요.</p>
          </div>
        </div>
        <div id="set-audio-host">${renderAudioMixerHtml('lobby', true)}</div>
      </section>
    `;

    const vaultTotalBytes = vaultModels.reduce((sum, m) => sum + (m.sizeBytes || 0), 0);
    const dataHtml = `
      <section class="mp-set-card">
        <div class="mp-set-card-head">
          <div>
            <h2>다운로드된 AI 모델 · 저장 공간 관리</h2>
            <p class="mp-sub">기기에 다운로드하거나 직접 등록한 AI 모델 파일(.onnx · .npz)을 한 번에 삭제해 저장 공간을 비울 수 있어요.</p>
          </div>
          <span class="mp-pill">모델 ${vaultModels.length}파일 · ${fmtBytes(vaultTotalBytes)}</span>
        </div>
        <div class="mp-set-acct-actions">
          <button type="button" class="mp-btn mp-btn-danger" id="set-clear-models" ${vaultModels.length === 0 ? 'disabled' : ''}>
            다운받은 모델 전부 삭제 (${vaultModels.length}파일 · ${fmtBytes(vaultTotalBytes)})
          </button>
          <button type="button" class="mp-btn" id="set-goto-models">모델 보관함 열기</button>
        </div>
      </section>

      <section class="mp-set-card">
        <div class="mp-set-card-head">
          <div>
            <h2>로컬 데이터 백업 · 복원</h2>
            <p class="mp-sub">클라우드 로그인 없이도 모든 패보·AI 복기·설정을 JSON 파일로 내보내거나 복원할 수 있어요.</p>
          </div>
          <span class="mp-pill">대국 ${localMatches.length}건 · 복기 ${totalLocalReviews}건</span>
        </div>
        <div class="mp-set-acct-actions">
          <button type="button" class="mp-btn mp-btn-primary" id="set-backup-export">백업 파일 내보내기 (.json)</button>
          <button type="button" class="mp-btn" id="set-backup-import">백업 파일 가져오기</button>
          <button type="button" class="mp-btn mp-btn-danger" id="set-clear-matches" ${localMatches.length === 0 ? 'disabled' : ''}>로컬 대국 기록 전부 삭제</button>
          <input type="file" id="set-backup-file" accept=".json,application/json" hidden />
        </div>
      </section>

      <section class="mp-set-card">
        <div class="mp-set-card-head">
          <div>
            <h2>진단 로그 · 앱 설치 · 정보</h2>
            <p class="mp-sub">문제가 생겼을 때 대국 진단 로그와 함께 바로 피드백을 보낼 수 있어요.</p>
          </div>
        </div>
        <div class="mp-set-acct-actions">
          <button type="button" class="mp-btn" id="set-open-feedback">대국 진단 로그 · 피드백 보내기</button>
          <button type="button" class="mp-btn" id="set-open-install">PC · Android · PWA 앱 설치 안내</button>
        </div>
      </section>
    `;

    const bodyHtml =
      activeSettingsSubTab === 'general'
        ? generalHtml
        : activeSettingsSubTab === 'account'
          ? accountHtml
          : activeSettingsSubTab === 'gameplay'
            ? gameplayHtml
            : activeSettingsSubTab === 'models'
              ? `<div id="set-models-host"></div>`
              : dataHtml;

    container.innerHTML = `
      <div class="mp-settings-shell ${opts.embeddedInOnline ? 'is-online-embedded' : ''}">
        ${
          opts.embeddedInOnline
            ? ''
            : `<div class="mp-settings-head">
          <div>
            <h1>설정</h1>
            <p class="mp-sub">화면 · 계정 동기화 · 탁자 조작 · AI 모델 보관함 · 데이터를 한곳에서 관리해요.</p>
          </div>
        </div>`
        }
        <div class="mp-settings-tabs" role="tablist">
          ${(
            [
              ['general', '일반 · 화면', '일반'],
              ['account', '계정 · 동기화', '계정'],
              ['gameplay', '탁자 · 조작', '탁자'],
              ['models', '모델 보관함', '모델'],
              ['data', '데이터 · 정보', '데이터'],
            ] as Array<[SettingsSubTab, string, string]>
          )
            .map(
              ([id, fullLabel, shortLabel]) =>
                `<button type="button" role="tab" class="mp-settings-tab ${activeSettingsSubTab === id ? 'is-active' : ''}" data-set-tab="${id}" title="${fullLabel}">
                  <span class="mp-set-tab-ico">${SET_TAB_ICONS[id]}</span>
                  <span class="mp-set-tab-full">${fullLabel}</span>
                  <span class="mp-set-tab-short">${shortLabel}</span>
                </button>`,
            )
            .join('')}
        </div>
        <div class="mp-settings-body">${bodyHtml}</div>
      </div>
    `;

    if (activeSettingsSubTab === 'models') {
      const modelsHost = container.querySelector<HTMLElement>('#set-models-host');
      if (modelsHost) {
        void renderModelsView(modelsHost, {
          embeddedInSettings: true,
          onModelsCleared: () => {
            opts.onModelsCleared?.();
            void listVaultModels().then((list) => {
              vaultModels = list;
            });
          },
          onChanged: () => {
            void listVaultModels().then((list) => {
              vaultModels = list;
            });
          },
        });
      }
    }

    // Bind sub-tabs
    container.querySelectorAll<HTMLButtonElement>('[data-set-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeSettingsSubTab = btn.dataset.setTab as SettingsSubTab;
        render();
      });
    });

    // General tab bindings
    container.querySelectorAll<HTMLButtonElement>('[data-set-theme]').forEach((btn) => {
      btn.addEventListener('click', () => {
        applyThemePref(btn.dataset.setTheme as ThemePref);
        opts.onThemeChanged();
        render();
      });
    });

    container.querySelectorAll<HTMLButtonElement>('[data-set-fs]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const wantFs = btn.dataset.setFs === 'fullscreen';
        if (isDesktop) {
          await setDesktopFullscreen(wantFs);
        } else if (wantFs) {
          await requestFullscreenSafe();
        } else {
          await exitFullscreenSafe();
        }
        render();
      });
    });

    container.querySelectorAll<HTMLButtonElement>('[data-set-res]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const preset = DESKTOP_RESOLUTION_PRESETS.find((p) => p.id === btn.dataset.setRes);
        if (!preset) return;
        const applied = await setDesktopWindowResolution(preset);
        if (applied) {
          showNativeToast(`창 해상도를 ${applied[0]}×${applied[1]}로 변경했어요.`);
        }
        render();
      });
    });

    container.querySelectorAll<HTMLButtonElement>('[data-set-aspect]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const rk = btn.dataset.setAspect as DesktopAspectRatioKey;
        await setDesktopAspectLock(getDesktopAspectLocked(), rk);
        render();
      });
    });

    container.querySelector<HTMLInputElement>('#set-aspect-lock')?.addEventListener('change', async (e) => {
      const checked = (e.target as HTMLInputElement).checked;
      await setDesktopAspectLock(checked, getDesktopAspectRatioKey());
      showNativeToast(checked ? `화면 비율(${getDesktopAspectRatioKey()}) 고정이 켜졌어요.` : '화면 비율 고정을 해제했어요.');
      render();
    });

    container.querySelectorAll<HTMLButtonElement>('[data-set-zoom]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const pct = Number(btn.dataset.setZoom || 100);
        await setDesktopZoom(pct / 100);
        render();
      });
    });
    container.querySelector('#set-zoom-out')?.addEventListener('click', async () => {
      await stepDesktopZoom(-0.1);
      render();
    });
    container.querySelector('#set-zoom-reset')?.addEventListener('click', async () => {
      await setDesktopZoom(1.0);
      render();
    });
    container.querySelector('#set-zoom-in')?.addEventListener('click', async () => {
      await stepDesktopZoom(0.1);
      render();
    });
    container.querySelector<HTMLInputElement>('#set-zoom-lock')?.addEventListener('change', (e) => {
      setDesktopZoomLocked((e.target as HTMLInputElement).checked);
      opts.onThemeChanged();
      render();
    });
    container.querySelector<HTMLInputElement>('#set-ptr-toggle')?.addEventListener('change', (e) => {
      setPullToRefreshEnabledPref((e.target as HTMLInputElement).checked);
      showNativeToast(
        (e.target as HTMLInputElement).checked
          ? '일반 웹 화면 당겨서 새로고침을 켰어요.'
          : '당겨서 새로고침을 껐어요.',
      );
    });
    container.querySelector('#set-check-update')?.addEventListener('click', () => {
      opts.onCheckUpdate?.();
    });

    // Account & Cloud Sync bindings
    const oauthReturnPath: '/online' | '/settings' = opts.embeddedInOnline ? '/online' : '/settings';
    container.querySelector('#set-login-google')?.addEventListener('click', () => {
      onlineClient.startGoogleAuth('login', oauthReturnPath);
    });
    container.querySelector('#set-link-google')?.addEventListener('click', () => {
      onlineClient.startGoogleAuth('link', oauthReturnPath);
    });
    container.querySelector('#set-login-discord')?.addEventListener('click', () => {
      onlineClient.startDiscordAuth('login', oauthReturnPath);
    });
    container.querySelector('#set-link-discord')?.addEventListener('click', () => {
      onlineClient.startDiscordAuth('link', oauthReturnPath);
    });
    container.querySelector('#set-guest-start')?.addEventListener('click', async () => {
      const nick = container.querySelector<HTMLInputElement>('#set-guest-nick')?.value.trim() || '';
      if (nick.length < 2) {
        statusNotice = '닉네임은 2~16자로 입력해 주세요.';
        statusIsError = true;
        render();
        return;
      }
      const res = await onlineClient.createGuest(nick, loadLobbyPrefs().humanVoiceId || 'zundamon');
      if (!res.ok) {
        statusNotice = res.error;
        statusIsError = true;
      } else {
        currentUser = res.user;
        statusNotice = `${res.user.displayName} 계정이 생성되었어요! 이제 클라우드 동기화를 사용할 수 있어요.`;
        statusIsError = false;
      }
      render();
    });
    container.querySelector('#set-nick-edit')?.addEventListener('click', () => {
      editingNick = true;
      render();
    });
    container.querySelector('#set-nick-cancel')?.addEventListener('click', () => {
      editingNick = false;
      render();
    });
    container.querySelector('#set-nick-save')?.addEventListener('click', async () => {
      const nextNick = container.querySelector<HTMLInputElement>('#set-nick-input')?.value.trim() || '';
      const r = await onlineClient.updateProfile({ nickname: nextNick });
      if (!r.ok) {
        statusNotice = r.error;
        statusIsError = true;
      } else {
        currentUser = r.user;
        editingNick = false;
        statusNotice = '닉네임이 변경되었어요.';
        statusIsError = false;
      }
      render();
    });
    container.querySelector('#set-copy-fcode')?.addEventListener('click', async () => {
      if (!currentUser) return;
      try {
        await navigator.clipboard.writeText(currentUser.friendCode);
        showNativeToast(`친구 코드(${currentUser.friendCode})를 복사했어요.`);
      } catch {
        // ignore
      }
    });
    container.querySelector('#set-logout')?.addEventListener('click', () => {
      onlineClient.logout();
      currentUser = null;
      statusNotice = '로그아웃했어요. 로컬 기록은 그대로 유지돼요.';
      statusIsError = false;
      render();
    });
    container.querySelector('#set-logout-all')?.addEventListener('click', async () => {
      await onlineClient.logoutAllDevices();
      currentUser = null;
      statusNotice = '모든 기기의 로그인 세션을 종료했어요.';
      statusIsError = false;
      render();
    });
    container.querySelector<HTMLInputElement>('#set-auto-sync')?.addEventListener('change', (e) => {
      setAutoCloudSyncEnabled((e.target as HTMLInputElement).checked);
    });
    container.querySelector('#set-sync-now')?.addEventListener('click', async () => {
      if (syncing) return;
      syncing = true;
      statusNotice = '';
      render();
      try {
        const rep = await syncAllWithCloud();
        cachedStats = rep.stats;
        localMatches = await listMatchRecords();
        statusNotice = `동기화 완료 · 업로드 ${rep.uploaded}건 · 다운로드 ${rep.downloaded}건 · 복기 병합 ${rep.mergedReviews}건`;
        statusIsError = false;
      } catch (err) {
        statusNotice = err instanceof Error ? err.message : '동기화에 실패했어요.';
        statusIsError = true;
      } finally {
        syncing = false;
        render();
      }
    });

    // Gameplay tab bindings
    const appHost = container.querySelector<HTMLElement>('#set-appearance-host');
    if (appHost) {
      bindAppearanceControls(appHost, loadTableAppearance(), (next) => {
        saveTableAppearance(next);
        window.dispatchEvent(new CustomEvent('mp-state-changed', { detail: { kind: 'appearance' } }));
        render();
      });
    }
    container.querySelectorAll<HTMLButtonElement>('[data-set-discard]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = loadLobbyPrefs();
        next.oneClickDiscard = btn.dataset.setDiscard === '1';
        next.oneClickDiscardExplicit = true;
        saveLobbyPrefs(next);
        window.dispatchEvent(new CustomEvent('mp-state-changed', { detail: { kind: 'lobbyPrefs' } }));
        render();
      });
    });
    container.querySelectorAll<HTMLInputElement>('[data-set-lpref]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const key = chk.dataset.setLpref as keyof ReturnType<typeof loadLobbyPrefs>;
        const next = loadLobbyPrefs();
        (next as any)[key] = chk.checked;
        saveLobbyPrefs(next);
        window.dispatchEvent(new CustomEvent('mp-state-changed', { detail: { kind: 'lobbyPrefs' } }));
      });
    });
    const audioHost = container.querySelector<HTMLElement>('#set-audio-host');
    if (audioHost) bindAudioMixerEvents(audioHost, { previewVoiceId: loadLobbyPrefs().humanVoiceId });

    // Data tab bindings
    container.querySelector('#set-clear-models')?.addEventListener('click', async () => {
      const curBytes = vaultModels.reduce((sum, m) => sum + (m.sizeBytes || 0), 0);
      if (
        !window.confirm(
          `다운받은 AI 모델 ${vaultModels.length}개 파일(${fmtBytes(curBytes)})을 기기에서 전부 삭제할까요?\n(대국·복기 시 언제든 다시 다운로드할 수 있어요.)`,
        )
      ) {
        return;
      }
      const res = await clearAllVaultModels();
      opts.onModelsCleared?.();
      vaultModels = await listVaultModels();
      showNativeToast(
        `다운받은 AI 모델 ${res.deletedCount}개(${fmtBytes(res.freedBytes)})를 모두 삭제했어요.`,
      );
      render();
    });
    container.querySelector('#set-goto-models')?.addEventListener('click', () => {
      activeSettingsSubTab = 'models';
      render();
    });
    container.querySelector('#set-clear-matches')?.addEventListener('click', async () => {
      if (
        !window.confirm(
          `이 기기에 저장된 대국 기록 ${localMatches.length}건을 전부 삭제할까요?\n(클라우드에 동기화된 기록은 다시 불러올 수 있지만, 로컬 전용 기록은 복구할 수 없어요.)`,
        )
      ) {
        return;
      }
      const removed = await clearAllMatchRecords();
      localMatches = await listMatchRecords();
      showNativeToast(`로컬 대국 기록 ${removed}건을 모두 삭제했어요.`);
      render();
    });
    container.querySelector('#set-backup-export')?.addEventListener('click', async () => {
      const json = await exportLocalBackupPayload();
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `jakyeon-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showNativeToast('백업 파일을 다운로드했어요.');
    });
    const fileInput = container.querySelector<HTMLInputElement>('#set-backup-file');
    container.querySelector('#set-backup-import')?.addEventListener('click', () => {
      fileInput?.click();
    });
    fileInput?.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      try {
        const txt = await file.text();
        const res = await importLocalBackupPayload(txt);
        localMatches = await listMatchRecords();
        showNativeToast(`대국 기록 ${res.importedMatches}건을 복원했어요.`);
        render();
      } catch (err) {
        showNativeToast(err instanceof Error ? err.message : '백업 복원에 실패했어요.');
      }
      fileInput.value = '';
    });
    container.querySelector('#set-open-feedback')?.addEventListener('click', () => {
      openFeedbackModal({ currentView: 'settings' });
    });
    container.querySelector('#set-open-install')?.addEventListener('click', () => {
      openAppInstallModal();
    });
  };

  // Paint synchronously on frame 0 so embedded modal entrance animations never start empty and pop!
  render();

  void Promise.all([
    onlineClient.getAuthProviders().catch(() => ({ discordEnabled: false, googleEnabled: false })),
    onlineClient.getToken() && !(opts.embeddedInOnline && currentUser)
      ? onlineClient.refreshMe().catch(() => null)
      : Promise.resolve(currentUser),
    listMatchRecords().catch(() => []),
    listVaultModels().catch(() => []),
  ]).then(([providers, userFresh, localMatchesFresh, vaultModelsFresh]) => {
    if (!container.isConnected) return;
    const prevDiscord = discordEnabled;
    const prevGoogle = googleEnabled;
    const prevMatchLen = localMatches.length;
    const prevVaultLen = vaultModels.length;
    const prevUserId = currentUser?.id ?? null;
    discordEnabled = providers.discordEnabled;
    googleEnabled = providers.googleEnabled;
    currentUser = userFresh ?? onlineClient.getState().user;
    localMatches = localMatchesFresh;
    vaultModels = vaultModelsFresh;
    const needsVisibleUpdate =
      (activeSettingsSubTab === 'account' &&
        (prevDiscord !== discordEnabled ||
          prevGoogle !== googleEnabled ||
          prevUserId !== (currentUser?.id ?? null))) ||
      (activeSettingsSubTab === 'data' &&
        (prevMatchLen !== localMatches.length || prevVaultLen !== vaultModels.length));
    if (needsVisibleUpdate) {
      render();
    }
  });

  const onNativeAuth = (ev: Event) => {
    if (!container.isConnected) {
      window.removeEventListener('mp-discord-auth-complete', onNativeAuth);
      return;
    }
    const detail = (
      ev as CustomEvent<{
        provider?: 'discord' | 'google';
        tokenApplied?: boolean;
        linked?: boolean;
        error?: string;
      }>
    ).detail;
    const provLabel = detail?.provider === 'google' ? 'Google' : 'Discord';
    if (detail?.error) {
      statusNotice = detail.error;
      statusIsError = true;
      activeSettingsSubTab = 'account';
      render();
    } else if (detail?.tokenApplied || detail?.linked) {
      currentUser = onlineClient.getState().user;
      statusNotice = detail.linked
        ? `${provLabel} 계정이 연동되었어요! 이제 다른 기기에서도 패보와 복기 기록이 동기화돼요.`
        : `${provLabel}로 로그인되었어요!`;
      statusIsError = false;
      activeSettingsSubTab = 'account';
      render();
    }
  };
  window.addEventListener('mp-discord-auth-complete', onNativeAuth);
}
