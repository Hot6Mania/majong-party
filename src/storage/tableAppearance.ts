/**
 * Shared Table Appearance Preferences & paipu-review Style Picker Controls.
 * Syncs `3D/2D 모드`, `탁자 색상 · 이미지` (+ saved image library `관리 (N)`),
 * `탁자 바깥` (`자동` / custom hex), `패 배면 색상`, and `색상 초기화`
 * seamlessly between the Lobby, Live Tabletop, and Paipu Replay Viewer.
 */

import { isDesktopNativeApp, isNativeApp } from '../native/androidBridge.ts';
import {
  TABLE_MAT_THEMES,
  TILE_BACK_THEMES,
  type TableMatThemeId,
  type TileBackThemeId,
  resolve2DTableSurround,
  resolveMatTheme,
  resolveTileBackTheme,
} from '../render/mcrTable3dCanvas.ts';

const APPEARANCE_KEY = 'mahjong_party_table_appearance_v1';
const LEGACY_VIEW_PREF_KEY = 'mahjong_party_table_view_prefs_v2';
const DESKTOP_2D_EXPLICIT_KEY = 'mp_desktop_2d_explicit';
const MOBILE_WEB_2D_EXPLICIT_KEY = 'mp_mobile_web_2d_explicit';

function isMobileWebBrowser(): boolean {
  if (typeof window === 'undefined' || isNativeApp()) return false;
  return (
    Boolean(window.matchMedia?.('(pointer: coarse)').matches) ||
    /Android|iPhone|iPad|iPod|Mobile|SamsungBrowser/i.test(navigator.userAgent || '')
  );
}

export function markTableModeExplicit(mode: '3d' | '2d'): void {
  try {
    if (isDesktopNativeApp()) {
      localStorage.setItem(DESKTOP_2D_EXPLICIT_KEY, mode === '2d' ? '1' : '0');
    } else if (isMobileWebBrowser()) {
      localStorage.setItem(MOBILE_WEB_2D_EXPLICIT_KEY, mode === '2d' ? '1' : '0');
    }
  } catch {
    // ignore
  }
}

export interface CustomMatImageItem {
  id: string;
  name: string;
  dataUrl: string;
  avgColor: string;
  addedAt: number;
}

export interface TableAppearancePrefs {
  mode: '3d' | '2d';
  matTheme: TableMatThemeId;
  customMatColor: string;
  customSurroundColor: string; // '' = 자동
  backTheme: TileBackThemeId;
  customBackColor: string;
  useCustomMatImage: boolean;
  activeCustomMatId: string;
  customMatLibrary: CustomMatImageItem[];
}

const DEFAULT_APPEARANCE: TableAppearancePrefs = {
  mode: '3d',
  matTheme: 'beige',
  customMatColor: '',
  customSurroundColor: '',
  backTheme: 'amber',
  customBackColor: '',
  useCustomMatImage: false,
  activeCustomMatId: '',
  customMatLibrary: [],
};

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function loadTableAppearance(): TableAppearancePrefs {
  const forceDefault3d = (() => {
    try {
      if (isDesktopNativeApp()) {
        return localStorage.getItem(DESKTOP_2D_EXPLICIT_KEY) !== '1';
      }
      if (isMobileWebBrowser()) {
        return localStorage.getItem(MOBILE_WEB_2D_EXPLICIT_KEY) !== '1';
      }
      return false;
    } catch {
      return isDesktopNativeApp() || isMobileWebBrowser();
    }
  })();

  try {
    const raw = localStorage.getItem(APPEARANCE_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<TableAppearancePrefs>;
      const lib = Array.isArray(p.customMatLibrary) ? p.customMatLibrary.slice(0, 12) : [];
      return {
        mode: forceDefault3d ? '3d' : p.mode === '2d' ? '2d' : '3d',
        matTheme: p.matTheme && TABLE_MAT_THEMES[p.matTheme] ? p.matTheme : 'beige',
        customMatColor: typeof p.customMatColor === 'string' ? p.customMatColor : '',
        customSurroundColor: typeof p.customSurroundColor === 'string' ? p.customSurroundColor : '',
        backTheme: p.backTheme && TILE_BACK_THEMES[p.backTheme] ? p.backTheme : 'amber',
        customBackColor: typeof p.customBackColor === 'string' ? p.customBackColor : '',
        useCustomMatImage: Boolean(p.useCustomMatImage),
        activeCustomMatId: typeof p.activeCustomMatId === 'string' ? p.activeCustomMatId : '',
        customMatLibrary: lib,
      };
    }
    // Migrate legacy prefs if present
    const legacyRaw = localStorage.getItem(LEGACY_VIEW_PREF_KEY);
    if (legacyRaw) {
      const lp = JSON.parse(legacyRaw) as {
        mode?: string;
        matTheme?: TableMatThemeId;
        backTheme?: TileBackThemeId;
        customMatColor?: string;
        customBackColor?: string;
        customMatImage?: string;
      };
      const lib: CustomMatImageItem[] = [];
      let activeId = '';
      if (lp.customMatImage) {
        activeId = 'legacy-mat-1';
        lib.push({
          id: activeId,
          name: '저장된 이미지',
          dataUrl: lp.customMatImage,
          avgColor: '#2d3a4a',
          addedAt: Date.now(),
        });
      }
      return {
        ...DEFAULT_APPEARANCE,
        mode: forceDefault3d ? '3d' : lp.mode === '2d' ? '2d' : '3d',
        matTheme: lp.matTheme && TABLE_MAT_THEMES[lp.matTheme] ? lp.matTheme : 'beige',
        backTheme: lp.backTheme && TILE_BACK_THEMES[lp.backTheme] ? lp.backTheme : 'amber',
        customMatColor: lp.customMatColor || '',
        customBackColor: lp.customBackColor || '',
        useCustomMatImage: Boolean(activeId),
        activeCustomMatId: activeId,
        customMatLibrary: lib,
      };
    }
  } catch {
    // ignore
  }
  return { ...DEFAULT_APPEARANCE, customMatLibrary: [] };
}

export function saveTableAppearance(prefs: TableAppearancePrefs): void {
  try {
    localStorage.setItem(APPEARANCE_KEY, JSON.stringify(prefs));
  } catch {
    // If quota exceeded due to large images, trim oldest image and retry once
    try {
      const trimmed: TableAppearancePrefs = {
        ...prefs,
        customMatLibrary: prefs.customMatLibrary.slice(0, Math.max(1, prefs.customMatLibrary.length - 1)),
      };
      localStorage.setItem(APPEARANCE_KEY, JSON.stringify(trimmed));
    } catch {
      // ignore
    }
  }
}

export function getActiveCustomMatItem(prefs: TableAppearancePrefs): CustomMatImageItem | null {
  if (!prefs.useCustomMatImage || !prefs.activeCustomMatId) return null;
  return prefs.customMatLibrary.find((it) => it.id === prefs.activeCustomMatId) ?? null;
}

export function isDefaultTableColors(prefs: TableAppearancePrefs): boolean {
  return (
    prefs.matTheme === 'beige' &&
    !prefs.customMatColor &&
    !prefs.useCustomMatImage &&
    !prefs.customSurroundColor &&
    prefs.backTheme === 'amber' &&
    !prefs.customBackColor
  );
}

export function resetTableColors(prefs: TableAppearancePrefs): TableAppearancePrefs {
  prefs.matTheme = 'beige';
  prefs.customMatColor = '';
  prefs.customSurroundColor = '';
  prefs.backTheme = 'amber';
  prefs.customBackColor = '';
  prefs.useCustomMatImage = false;
  saveTableAppearance(prefs);
  return prefs;
}

/**
 * Resize uploaded mat image smoothly to <= 960px and sample its dominant average hex color
 * so `탁자 바깥: 자동` harmonizes naturally with the uploaded image.
 */
export async function processCustomMatImageFile(file: File): Promise<CustomMatImageItem> {
  const rawUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('이미지를 읽지 못했습니다.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('이미지 디코딩에 실패했습니다.'));
    el.src = rawUrl;
  });

  const maxDim = 960;
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const w = Math.max(64, Math.round((img.naturalWidth || 512) * scale));
  const h = Math.max(64, Math.round((img.naturalHeight || 512) * scale));

  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d');
  let dataUrl = rawUrl;
  let avgColor = '#334155';

  if (ctx) {
    ctx.drawImage(img, 0, 0, w, h);
    try {
      dataUrl = cv.toDataURL('image/jpeg', 0.86);
    } catch {
      dataUrl = rawUrl;
    }
    try {
      const sample = ctx.getImageData(0, 0, w, h).data;
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let cnt = 0;
      const stride = Math.max(16, Math.floor((w * h) / 600) * 4);
      for (let i = 0; i < sample.length; i += stride) {
        rSum += sample[i];
        gSum += sample[i + 1];
        bSum += sample[i + 2];
        cnt++;
      }
      if (cnt > 0) {
        const toHex = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
        avgColor = `#${toHex(rSum / cnt)}${toHex(gSum / cnt)}${toHex(bSum / cnt)}`;
      }
    } catch {
      // ignore
    }
  }

  return {
    id: `mat_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: file.name.replace(/\.[^.]+$/, '') || '내 탁자 이미지',
    dataUrl,
    avgColor,
    addedAt: Date.now(),
  };
}

const EYEDROPPER_SVG = `<svg class="pr-eyedropper-svg" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2 22 1-1h3l9-9"/><path d="M3 21v-3l9-9"/><path d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z"/></svg>`;
const RESET_COLOR_SVG = `<svg class="pr-eyedropper-svg" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>`;

/**
 * Renders paipu-review's exact appearance controls:
 *  - 탁자 색상 · 이미지 (swatches + eyedropper + saved thumbnails + `+ 이미지` + `관리 (N)`)
 *  - 탁자 바깥 (`자동` + eyedropper)
 *  - 패 배면 색상 (swatches + eyedropper + `색상 초기화`)
 */
export function renderAppearanceControlsHtml(prefs: TableAppearancePrefs, opts?: { include3dToggle?: boolean }): string {
  const activeImg = getActiveCustomMatItem(prefs);
  const isDefault = isDefaultTableColors(prefs);
  const darkTheme = typeof document !== 'undefined' && document.documentElement.dataset.theme !== 'light';
  const matPickVal = prefs.customMatColor || resolveMatTheme(prefs.matTheme).swatch;
  const surPickVal =
    prefs.customSurroundColor ||
    resolve2DTableSurround({
      matTheme: prefs.matTheme,
      customMatColor: activeImg ? '' : prefs.customMatColor,
      imageDominantColor: activeImg?.avgColor || '',
      darkTheme,
    }).swatch;
  const backPickVal = prefs.customBackColor || resolveTileBackTheme(prefs.backTheme).swatch;

  return `
    <div class="pr-appearance-block" data-appearance-root="1">
      <div class="pr-play-theme-row">
        <span class="pr-play-lbl">탁자 색상 · 이미지</span>
        <div class="pr-play-swatches">
          ${(Object.keys(TABLE_MAT_THEMES) as TableMatThemeId[])
            .map((id) => {
              const m = TABLE_MAT_THEMES[id];
              const on = !prefs.customMatColor && !activeImg && prefs.matTheme === id;
              return `<button type="button" class="pr-play-swatch is-dot-only${on ? ' is-active' : ''}" data-app-mat="${id}" title="${esc(m.label)}" aria-label="${esc(m.label)}"><span class="pr-play-swatch-dot" style="background:${m.swatch}"></span></button>`;
            })
            .join('')}
          <label class="pr-play-swatch is-eyedropper${prefs.customMatColor && !activeImg ? ' is-active' : ''}" title="직접 색상 선택">
            <input type="color" class="pr-play-color-input is-hidden-picker" data-app-custom-mat="1" value="${esc(matPickVal)}" />
            ${prefs.customMatColor && !activeImg ? `<span class="pr-play-swatch-dot" style="background:${esc(matPickVal)}"></span>` : ''}
            ${EYEDROPPER_SVG}
          </label>
          ${prefs.customMatLibrary
            .slice(0, 4)
            .map((it) => {
              const isOn = prefs.useCustomMatImage && prefs.activeCustomMatId === it.id;
              return `<button type="button" class="pr-play-swatch is-dot-only${isOn ? ' is-active' : ''}" data-app-pick-img="${esc(it.id)}" title="${esc(it.name)}"><span class="pr-play-swatch-dot is-img-thumb" style="background-image:url('${esc(it.dataUrl)}')"></span></button>`;
            })
            .join('')}
          <label class="pr-play-swatch" title="새 탁자 이미지 등록">
            <input type="file" accept="image/*" class="pr-play-file-input" data-app-add-img="1" />
            <span>+ 이미지</span>
          </label>
          <button type="button" class="pr-play-swatch" data-app-manage-img="1" title="저장된 탁자 이미지 관리">
            <span>관리${prefs.customMatLibrary.length ? ` (${prefs.customMatLibrary.length})` : ''}</span>
          </button>
        </div>
      </div>

      <div class="pr-play-theme-row">
        <span class="pr-play-lbl">탁자 바깥</span>
        <div class="pr-play-swatches">
          <button type="button" class="pr-play-swatch${!prefs.customSurroundColor ? ' is-active' : ''}" data-app-surround-auto="1" title="탁자 색상·이미지 및 다크/라이트 모드에 맞춰 자동 조화">
            <span>자동</span>
          </button>
          <label class="pr-play-swatch is-eyedropper${prefs.customSurroundColor ? ' is-active' : ''}" title="탁자 바깥 색상 직접 선택">
            <input type="color" class="pr-play-color-input is-hidden-picker" data-app-custom-surround="1" value="${esc(surPickVal)}" />
            ${prefs.customSurroundColor ? `<span class="pr-play-swatch-dot" style="background:${esc(surPickVal)}"></span>` : ''}
            ${EYEDROPPER_SVG}
          </label>
        </div>
      </div>

      <div class="pr-play-theme-row">
        <span class="pr-play-lbl">패 배면 색상</span>
        <div class="pr-play-swatches">
          ${(Object.keys(TILE_BACK_THEMES) as TileBackThemeId[])
            .map((id) => {
              const tb = TILE_BACK_THEMES[id];
              const on = !prefs.customBackColor && prefs.backTheme === id;
              return `<button type="button" class="pr-play-swatch is-dot-only${on ? ' is-active' : ''}" data-app-back="${id}" title="${esc(tb.label)}" aria-label="${esc(tb.label)}"><span class="pr-play-swatch-dot" style="background:${tb.swatch}"></span></button>`;
            })
            .join('')}
          <label class="pr-play-swatch is-eyedropper${prefs.customBackColor ? ' is-active' : ''}" title="패 배면 색상 직접 선택">
            <input type="color" class="pr-play-color-input is-hidden-picker" data-app-custom-back="1" value="${esc(backPickVal)}" />
            ${prefs.customBackColor ? `<span class="pr-play-swatch-dot" style="background:${esc(backPickVal)}"></span>` : ''}
            ${EYEDROPPER_SVG}
          </label>
          <button type="button" class="pr-play-swatch pr-play-color-reset" data-app-reset-colors="1" title="탁자·바깥·배면 색상 선택을 기본값으로 초기화"${isDefault ? ' disabled' : ''}>
            ${RESET_COLOR_SVG}<span>색상 초기화</span>
          </button>
        </div>
      </div>

      ${
        opts?.include3dToggle
          ? `<label class="mp-toggle pr-3d-mode-row">
              <input type="checkbox" data-app-tilt3d="1" ${prefs.mode === '3d' ? 'checked' : ''} />
              <span><b>3D 모드</b> · 끄면 2D 평면 탁자 시점으로 전환해요</span>
            </label>`
          : ''
      }
    </div>
  `;
}

/** Open the saved custom mat image gallery manager modal (`관리 (N)`). */
export function openMatLibraryModal(
  prefs: TableAppearancePrefs,
  onChanged: (next: TableAppearancePrefs) => void,
): void {
  document.getElementById('mcr-mat-lib-modal')?.remove();
  const overlay = document.createElement('div');
  overlay.id = 'mcr-mat-lib-modal';
  overlay.className = 'pr-mat-crop-overlay';

  const renderModal = () => {
    overlay.innerHTML = `
      <div class="pr-mat-crop-dialog pr-mat-lib-dialog">
        <div class="pr-mat-crop-head">
          <div>
            <h3>저장된 탁자 이미지 관리 (${prefs.customMatLibrary.length})</h3>
            <span class="pr-mat-lib-sub">이미지를 클릭하면 바로 탁자에 적용돼요. 브라우저 로컬에 저장됩니다.</span>
          </div>
          <button type="button" class="mp-btn mp-btn-sm" id="mat-lib-close">닫기</button>
        </div>
        <div class="pr-mat-lib-toolbar">
          <label class="mp-btn mp-btn-primary mp-btn-sm pr-mat-lib-add-lbl">
            <input type="file" accept="image/*" id="mat-lib-add-file" hidden />
            + 새 이미지 추가
          </label>
          ${
            prefs.useCustomMatImage
              ? `<button type="button" class="mp-btn mp-btn-sm" id="mat-lib-disable">이미지 해제 (단색 매트로)</button>`
              : ''
          }
        </div>
        <div class="pr-mat-lib-grid">
          ${
            prefs.customMatLibrary.length === 0
              ? `<div class="pr-mat-lib-empty">저장된 탁자 이미지가 없어요.<br/>위의 <b>+ 새 이미지 추가</b> 버튼으로 원하는 배경 이미지를 등록해 보세요.</div>`
              : prefs.customMatLibrary
                  .map((it) => {
                    const isActive = prefs.useCustomMatImage && prefs.activeCustomMatId === it.id;
                    return `
                      <div class="pr-mat-lib-card${isActive ? ' is-active' : ''}">
                        <button type="button" class="pr-mat-lib-thumb-btn" data-mlib-apply="${esc(it.id)}">
                          <img class="pr-mat-lib-thumb" src="${esc(it.dataUrl)}" alt="${esc(it.name)}" />
                          ${isActive ? `<span class="pr-mat-lib-badge">사용 중</span>` : ''}
                        </button>
                        <div class="pr-mat-lib-meta">
                          <div class="pr-mat-lib-name" title="${esc(it.name)}">${esc(it.name)}</div>
                          <div class="pr-mat-lib-card-acts">
                            <button type="button" class="mp-btn mp-btn-sm" data-mlib-apply="${esc(it.id)}">${isActive ? '적용됨' : '적용'}</button>
                            <button type="button" class="mp-btn mp-btn-sm mp-btn-danger" data-mlib-del="${esc(it.id)}">삭제</button>
                          </div>
                        </div>
                      </div>
                    `;
                  })
                  .join('')
          }
        </div>
      </div>
    `;

    overlay.querySelector('#mat-lib-close')?.addEventListener('click', () => overlay.remove());
    overlay.querySelector('#mat-lib-disable')?.addEventListener('click', () => {
      prefs.useCustomMatImage = false;
      saveTableAppearance(prefs);
      onChanged(prefs);
      renderModal();
    });
    overlay.querySelector<HTMLInputElement>('#mat-lib-add-file')?.addEventListener('change', async (e) => {
      const f = (e.target as HTMLInputElement).files?.[0];
      if (!f) return;
      try {
        const item = await processCustomMatImageFile(f);
        prefs.customMatLibrary = [item, ...prefs.customMatLibrary].slice(0, 12);
        prefs.useCustomMatImage = true;
        prefs.activeCustomMatId = item.id;
        prefs.customMatColor = '';
        saveTableAppearance(prefs);
        onChanged(prefs);
        renderModal();
      } catch {
        // ignore
      }
    });
    overlay.querySelectorAll<HTMLButtonElement>('[data-mlib-apply]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.mlibApply!;
        prefs.useCustomMatImage = true;
        prefs.activeCustomMatId = id;
        prefs.customMatColor = '';
        saveTableAppearance(prefs);
        onChanged(prefs);
        renderModal();
      });
    });
    overlay.querySelectorAll<HTMLButtonElement>('[data-mlib-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.mlibDel!;
        prefs.customMatLibrary = prefs.customMatLibrary.filter((x) => x.id !== id);
        if (prefs.activeCustomMatId === id) {
          prefs.activeCustomMatId = prefs.customMatLibrary[0]?.id ?? '';
          if (!prefs.activeCustomMatId) prefs.useCustomMatImage = false;
        }
        saveTableAppearance(prefs);
        onChanged(prefs);
        renderModal();
      });
    });
  };

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove();
  });
  document.body.appendChild(overlay);
  renderModal();
}

/**
 * Bind all event listeners for `renderAppearanceControlsHtml` inside `root`.
 */
export function bindAppearanceControls(
  root: ParentNode,
  prefs: TableAppearancePrefs,
  onChanged: (next: TableAppearancePrefs) => void,
): void {
  root.querySelectorAll<HTMLButtonElement>('[data-app-mat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      prefs.matTheme = btn.dataset.appMat as TableMatThemeId;
      prefs.customMatColor = '';
      prefs.useCustomMatImage = false;
      saveTableAppearance(prefs);
      onChanged(prefs);
    });
  });

  root.querySelector<HTMLInputElement>('[data-app-custom-mat]')?.addEventListener('input', (e) => {
    prefs.customMatColor = (e.target as HTMLInputElement).value;
    prefs.useCustomMatImage = false;
    saveTableAppearance(prefs);
    onChanged(prefs);
  });

  root.querySelectorAll<HTMLButtonElement>('[data-app-pick-img]').forEach((btn) => {
    btn.addEventListener('click', () => {
      prefs.useCustomMatImage = true;
      prefs.activeCustomMatId = btn.dataset.appPickImg!;
      prefs.customMatColor = '';
      saveTableAppearance(prefs);
      onChanged(prefs);
    });
  });

  root.querySelector<HTMLInputElement>('[data-app-add-img]')?.addEventListener('change', async (e) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    try {
      const item = await processCustomMatImageFile(f);
      prefs.customMatLibrary = [item, ...prefs.customMatLibrary].slice(0, 12);
      prefs.useCustomMatImage = true;
      prefs.activeCustomMatId = item.id;
      prefs.customMatColor = '';
      saveTableAppearance(prefs);
      onChanged(prefs);
    } catch {
      // ignore
    }
  });

  root.querySelector<HTMLButtonElement>('[data-app-manage-img]')?.addEventListener('click', () => {
    openMatLibraryModal(prefs, onChanged);
  });

  root.querySelector<HTMLButtonElement>('[data-app-surround-auto]')?.addEventListener('click', () => {
    prefs.customSurroundColor = '';
    saveTableAppearance(prefs);
    onChanged(prefs);
  });

  root.querySelector<HTMLInputElement>('[data-app-custom-surround]')?.addEventListener('input', (e) => {
    prefs.customSurroundColor = (e.target as HTMLInputElement).value;
    saveTableAppearance(prefs);
    onChanged(prefs);
  });

  root.querySelectorAll<HTMLButtonElement>('[data-app-back]').forEach((btn) => {
    btn.addEventListener('click', () => {
      prefs.backTheme = btn.dataset.appBack as TileBackThemeId;
      prefs.customBackColor = '';
      saveTableAppearance(prefs);
      onChanged(prefs);
    });
  });

  root.querySelector<HTMLInputElement>('[data-app-custom-back]')?.addEventListener('input', (e) => {
    prefs.customBackColor = (e.target as HTMLInputElement).value;
    saveTableAppearance(prefs);
    onChanged(prefs);
  });

  root.querySelector<HTMLButtonElement>('[data-app-reset-colors]')?.addEventListener('click', () => {
    resetTableColors(prefs);
    onChanged(prefs);
  });

  root.querySelector<HTMLInputElement>('[data-app-tilt3d]')?.addEventListener('change', (e) => {
    prefs.mode = (e.target as HTMLInputElement).checked ? '3d' : '2d';
    markTableModeExplicit(prefs.mode);
    saveTableAppearance(prefs);
    onChanged(prefs);
  });
}
