/**
 * Native App Update Modal & Background Progress Banner
 * (ported from paipu-review's `showNativeUpdateModal` / `renderBackgroundUpdateBanner`).
 *
 * - Displays prioritized intermediate version changelogs (`major > minor > patch`).
 * - Android: closes modal immediately on "지금 업데이트" and shows a live top pill banner;
 *   runs zero-prompt Web OTA first when `updateKind === 'ota'` and auto-falls back to Full APK.
 * - Windows Desktop: shows live download progress inside modal and triggers silent NSIS `/S /R`
 *   upgrade + automatic relaunch.
 */

import {
  applyNativeOtaUpdate,
  getNativeUpdateDownloadState,
  installNativeUpdate,
  isAndroidNativeApp,
  isDesktopNativeApp,
  launchPendingNativeUpdateInstall,
  type NativeUpdateDownloadState,
  type NativeUpdateInfo,
} from '../native/androidBridge.ts';
import { buildPrioritizedUpdateNotes } from '../native/updateNotes.ts';

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function showNativeToast(msg: string, durationMs = 2800): void {
  const existing = document.getElementById('mp-quick-toast');
  existing?.remove();
  const el = document.createElement('div');
  el.id = 'mp-quick-toast';
  el.className = 'mp-quick-toast';
  el.textContent = msg;
  document.body.appendChild(el);
  window.setTimeout(() => el.remove(), durationMs);
}

export function renderBackgroundUpdateBanner(
  st: NativeUpdateDownloadState | null,
  onToast: (msg: string) => void = showNativeToast,
): void {
  const existing = document.getElementById('mp-bg-upd-banner');
  if (!st || st.state === 'idle' || (st.state === 'error' && !st.error)) {
    existing?.remove();
    return;
  }

  let banner = existing;
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'mp-bg-upd-banner';
    banner.className = 'mp-bg-upd-banner';
    document.body.appendChild(banner);
  }

  if (st.state === 'downloading') {
    const pct = Math.max(0, Math.min(100, Math.round(st.progress)));
    const label =
      st.kind === 'ota'
        ? `v${st.version} 업데이트 준비 중… ${pct}%`
        : `v${st.version} 다운로드 중… ${pct}%`;
    banner.innerHTML = `
      <div class="mp-bg-upd-row">
        <span class="mp-bg-upd-text">${esc(label)}</span>
        <div class="mp-bg-upd-track"><div class="mp-bg-upd-fill" style="width:${pct}%"></div></div>
      </div>
    `;
  } else if (st.state === 'applying') {
    banner.innerHTML = `
      <div class="mp-bg-upd-row">
        <span class="mp-bg-upd-text">v${esc(st.version)} 업데이트 적용 중… 잠시 후 자동으로 다시 켜져요</span>
        <div class="mp-bg-upd-track"><div class="mp-bg-upd-fill" style="width:100%"></div></div>
      </div>
    `;
  } else if (st.state === 'ready' && st.ready) {
    banner.innerHTML = `
      <div class="mp-bg-upd-row">
        <span class="mp-bg-upd-text">v${esc(st.version)} 업데이트가 준비됐어요</span>
        <button type="button" class="mp-btn mp-btn-sm mp-btn-primary" id="mp-bg-upd-install">지금 설치</button>
        <button type="button" class="mp-btn mp-btn-sm" id="mp-bg-upd-dismiss">닫기</button>
      </div>
    `;
    banner.querySelector('#mp-bg-upd-install')?.addEventListener('click', () => {
      void launchPendingNativeUpdateInstall().catch((e) => {
        onToast(`설치 화면을 열지 못했어요: ${e instanceof Error ? e.message : String(e)}`);
      });
    });
    banner.querySelector('#mp-bg-upd-dismiss')?.addEventListener('click', () => banner?.remove());
  } else if (st.state === 'error') {
    banner.innerHTML = `
      <div class="mp-bg-upd-row">
        <span class="mp-bg-upd-text is-err">업데이트 실패: ${esc(st.error || '다운로드 오류')}</span>
        <button type="button" class="mp-btn mp-btn-sm" id="mp-bg-upd-dismiss">닫기</button>
      </div>
    `;
    banner.querySelector('#mp-bg-upd-dismiss')?.addEventListener('click', () => banner?.remove());
  }
}

export function syncOpenUpdateModalState(st: NativeUpdateDownloadState): void {
  const modal = document.getElementById('mp-upd-modal');
  if (!modal) return;
  const ver = modal.getAttribute('data-upd-ver') || '';
  if (st.version && ver && st.version !== ver) return;

  const progBox = modal.querySelector<HTMLElement>('#mp-upd-prog');
  const fillEl = modal.querySelector<HTMLElement>('#mp-upd-fill');
  const statusEl = modal.querySelector<HTMLElement>('#mp-upd-status');
  const nowBtn = modal.querySelector<HTMLButtonElement>('#mp-upd-now');
  const laterBtn = modal.querySelector<HTMLButtonElement>('#mp-upd-later');

  if (st.state === 'downloading') {
    const pct = Math.max(0, Math.min(100, Math.round(st.progress)));
    if (progBox) progBox.hidden = false;
    if (fillEl) fillEl.style.width = `${pct}%`;
    if (statusEl) {
      statusEl.textContent =
        st.kind === 'ota'
          ? `업데이트 준비 중… ${pct}% · 완료되면 자동으로 다시 켜져요`
          : `업데이트 다운로드 중… ${pct}% · 완료되면 설치 화면이 열려요`;
    }
    if (nowBtn) {
      nowBtn.disabled = true;
      nowBtn.textContent = '다운로드 중…';
    }
    if (laterBtn) laterBtn.textContent = '백그라운드로';
  } else if (st.state === 'applying') {
    if (progBox) progBox.hidden = false;
    if (fillEl) fillEl.style.width = '100%';
    if (statusEl) statusEl.textContent = '업데이트 적용 중… 잠시 후 자동으로 다시 켜져요.';
    if (nowBtn) {
      nowBtn.disabled = true;
      nowBtn.textContent = '적용 중…';
    }
  } else if (st.state === 'ready' && st.ready) {
    if (progBox) progBox.hidden = false;
    if (fillEl) fillEl.style.width = '100%';
    if (statusEl) statusEl.textContent = '다운로드가 끝났어요. 지금 바로 설치할 수 있어요.';
    if (nowBtn) {
      nowBtn.disabled = false;
      nowBtn.textContent = '지금 설치';
    }
    if (laterBtn) {
      laterBtn.disabled = false;
      laterBtn.textContent = '나중에';
    }
  } else if (st.state === 'error') {
    if (progBox) progBox.hidden = false;
    if (statusEl) statusEl.textContent = `업데이트 실패: ${st.error || '다운로드 오류'}`;
    if (nowBtn) {
      nowBtn.disabled = false;
      nowBtn.textContent = '다시 시도';
    }
    if (laterBtn) {
      laterBtn.disabled = false;
      laterBtn.textContent = '나중에';
    }
  }
}

export function showNativeUpdateModal(opts: {
  info: NativeUpdateInfo;
  cachedBgState?: NativeUpdateDownloadState | null;
  onToast?: (msg: string) => void;
}): void {
  const { info, cachedBgState = null, onToast = showNativeToast } = opts;
  document.getElementById('mp-upd-modal')?.remove();

  const prioritized = buildPrioritizedUpdateNotes(info);
  const hasMulti = prioritized.length > 1;
  const hasMajorOrMinorBoost =
    hasMulti && prioritized.some((item) => item.tier === 'major' || item.tier === 'minor');

  const isOtaUpdate =
    isAndroidNativeApp() &&
    info.updateKind === 'ota' &&
    Boolean(info.otaUrl) &&
    typeof window.JakyeonAndroid?.downloadAndApplyOtaUpdate === 'function';

  const subtitleText = hasMulti
    ? `새 버전 v${info.latestVersion}까지 총 ${prioritized.length}개 버전의 변경사항이 있어요.`
    : `새 버전 v${info.latestVersion}으로 업데이트할까요?`;

  const changelogHtml = prioritized.length
    ? `
      <div class="mp-upd-changelog" aria-label="버전별 변경사항">
        ${prioritized
          .map((item) => {
            const badges: string[] = [];
            if (item.tier === 'major') {
              badges.push('<span class="mp-upd-badge is-major">대규모 업데이트</span>');
            } else if (item.tier === 'minor') {
              badges.push('<span class="mp-upd-badge is-minor">주요 업데이트</span>');
            }
            if (item.isLatest) {
              badges.push('<span class="mp-upd-badge is-latest">최신</span>');
            }
            const cardCls =
              item.tier === 'major'
                ? 'mp-upd-ver-card is-major'
                : item.tier === 'minor'
                  ? 'mp-upd-ver-card is-minor'
                  : 'mp-upd-ver-card';
            const itemsHtml = item.lines.length
              ? `<ul class="mp-upd-ver-list">${item.lines.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>`
              : `<p class="mp-upd-ver-empty">세부 변경사항이 없어요</p>`;
            return `
              <div class="${cardCls}">
                <div class="mp-upd-ver-head">
                  <strong>v${esc(item.version)}</strong>
                  <div class="mp-upd-ver-badges">${badges.join('')}</div>
                </div>
                ${itemsHtml}
              </div>
            `;
          })
          .join('')}
      </div>
    `
    : '';

  const curBgState = getNativeUpdateDownloadState() || cachedBgState;
  const isAlreadyDownloading =
    isAndroidNativeApp() &&
    (curBgState?.state === 'downloading' || curBgState?.state === 'applying') &&
    curBgState.version === info.latestVersion;
  const isAlreadyReady =
    isAndroidNativeApp() &&
    !isOtaUpdate &&
    curBgState?.state === 'ready' &&
    curBgState.ready &&
    curBgState.version === info.latestVersion;

  const backdrop = document.createElement('div');
  backdrop.id = 'mp-upd-modal';
  backdrop.className = 'mp-modal-overlay';
  backdrop.setAttribute('data-upd-ver', info.latestVersion);
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', '앱 업데이트 안내');

  backdrop.innerHTML = `
    <div class="mp-modal mp-upd-dialog">
      <div class="mp-modal-head">
        <div>
          <h3>업데이트 버전이 있어요</h3>
        </div>
        <span class="mp-upd-ver-pill">v${esc(info.currentVersion)} → v${esc(info.latestVersion)}</span>
      </div>
      <div class="mp-upd-subrow">
        <p class="mp-sub" style="margin:0">${esc(subtitleText)}</p>
        ${hasMajorOrMinorBoost ? '<span class="mp-upd-priority-hint">주요 업데이트 우선 표시</span>' : ''}
      </div>
      ${changelogHtml}
      <div class="mp-upd-prog" id="mp-upd-prog" ${isAlreadyDownloading || isAlreadyReady ? '' : 'hidden'}>
        <div class="mp-upd-track"><div class="mp-upd-fill" id="mp-upd-fill" style="width:${isAlreadyReady ? 100 : isAlreadyDownloading ? curBgState!.progress : 0}%"></div></div>
        <span class="mp-sub" id="mp-upd-status" style="font-size:12px">${
          isAlreadyReady
            ? '다운로드가 끝났어요. 지금 바로 설치할 수 있어요.'
            : isAlreadyDownloading
              ? `업데이트 다운로드 중… ${curBgState!.progress}%`
              : '다운로드 준비 중…'
        }</span>
      </div>
      <div class="mp-upd-actions">
        <button type="button" class="mp-btn" id="mp-upd-later">${isAlreadyDownloading ? '백그라운드로' : '나중에'}</button>
        <button type="button" class="mp-btn mp-btn-primary" id="mp-upd-now" ${isAlreadyDownloading ? 'disabled' : ''}>${
          isAlreadyReady ? '지금 설치' : isAlreadyDownloading ? '다운로드 중…' : '지금 업데이트'
        }</button>
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);

  let downloadingNow = isAlreadyDownloading;
  const close = () => backdrop.remove();
  const laterBtn = backdrop.querySelector<HTMLButtonElement>('#mp-upd-later');
  const nowBtn = backdrop.querySelector<HTMLButtonElement>('#mp-upd-now');
  const progBox = backdrop.querySelector<HTMLElement>('#mp-upd-prog');
  const fillEl = backdrop.querySelector<HTMLElement>('#mp-upd-fill');
  const statusEl = backdrop.querySelector<HTMLElement>('#mp-upd-status');

  const isCurrentlyDownloading = () => {
    if (isAndroidNativeApp()) {
      const live = getNativeUpdateDownloadState() || cachedBgState;
      if (live && live.version === info.latestVersion) return live.state === 'downloading';
    }
    return downloadingNow;
  };

  laterBtn?.addEventListener('click', () => {
    if (isCurrentlyDownloading() && isAndroidNativeApp()) {
      close();
      onToast('백그라운드에서 업데이트를 계속 받고 있어요.');
      return;
    }
    if (!isCurrentlyDownloading()) close();
  });

  backdrop.addEventListener('click', (ev) => {
    if (ev.target !== backdrop) return;
    if (isCurrentlyDownloading() && isAndroidNativeApp()) {
      close();
      onToast('백그라운드에서 업데이트를 계속 받고 있어요.');
    } else if (!isCurrentlyDownloading()) {
      close();
    }
  });

  nowBtn?.addEventListener('click', async () => {
    // Android seamless background flow: close modal immediately and track in top pill banner
    if (isAndroidNativeApp()) {
      close();
      if (isOtaUpdate && info.otaUrl) {
        renderBackgroundUpdateBanner(
          { state: 'downloading', version: info.latestVersion, progress: 0, error: '', ready: false, kind: 'ota' },
          onToast,
        );
        try {
          await applyNativeOtaUpdate(info.otaUrl, info.latestVersion);
          return;
        } catch (err) {
          // Automatic fallback to full APK update if OTA fails and APK URL exists
          if (info.apkUrl) {
            renderBackgroundUpdateBanner(
              { state: 'downloading', version: info.latestVersion, progress: 0, error: '', ready: false, kind: 'apk' },
              onToast,
            );
            void installNativeUpdate(info.apkUrl, info.latestVersion).catch((e) => {
              renderBackgroundUpdateBanner(null, onToast);
              onToast(`업데이트 실패: ${e instanceof Error ? e.message : String(e)}`);
            });
            return;
          }
          renderBackgroundUpdateBanner(null, onToast);
          onToast(`업데이트 실패: ${err instanceof Error ? err.message : String(err)}`);
          return;
        }
      }

      if (!info.apkUrl) {
        onToast('업데이트 설치 파일을 찾지 못했어요.');
        return;
      }
      if (!isAlreadyReady) {
        renderBackgroundUpdateBanner(
          { state: 'downloading', version: info.latestVersion, progress: 0, error: '', ready: false, kind: 'apk' },
          onToast,
        );
      }
      try {
        await installNativeUpdate(info.apkUrl, info.latestVersion);
      } catch (err) {
        renderBackgroundUpdateBanner(null, onToast);
        onToast(`업데이트 실패: ${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }

    // Desktop (Windows / macOS / Linux Tauri) updater flow
    downloadingNow = true;
    if (nowBtn) {
      nowBtn.disabled = true;
      nowBtn.textContent = '다운로드 중…';
    }
    if (laterBtn) laterBtn.disabled = true;
    if (progBox) progBox.hidden = false;
    const dlLabel = isDesktopNativeApp() ? '설치 파일 다운로드 중…' : '업데이트 다운로드 중…';
    if (statusEl) statusEl.textContent = `${dlLabel} 0%`;

    try {
      await installNativeUpdate(info.apkUrl, info.latestVersion, (pct) => {
        const clamped = Math.max(0, Math.min(100, Math.round(pct)));
        if (fillEl) fillEl.style.width = `${clamped}%`;
        if (statusEl) statusEl.textContent = `${dlLabel} ${clamped}%`;
      });
      downloadingNow = false;
      if (fillEl) fillEl.style.width = '100%';
      if (statusEl) statusEl.textContent = '검증 완료 · 자동으로 업데이트 후 다시 켜져요.';
      if (laterBtn) laterBtn.disabled = false;
    } catch (err) {
      downloadingNow = false;
      if (statusEl) {
        statusEl.textContent = `업데이트 실패: ${err instanceof Error ? err.message : String(err)}`;
      }
      if (nowBtn) {
        nowBtn.disabled = false;
        nowBtn.textContent = '다시 시도';
      }
      if (laterBtn) laterBtn.disabled = false;
    }
  });
}
