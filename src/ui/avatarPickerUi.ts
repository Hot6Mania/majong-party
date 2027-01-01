/**
 * Shared Profile Avatar Icon Picker UI (`내 프로필 아이콘 선택`)
 * Used consistently across AI Match Lobby, Online Lobby (Guest Sign-In + Profile Scene),
 * and Online Profile Modal.
 */

import { PROFILE_AVATAR_ICONS, resolveProfileIconUrl } from '../online/protocol.ts';

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface ProfileIconPickerOptions {
  idPrefix: string;
  selectedIconId?: string | null;
  voiceId?: string | null;
  label?: string;
  compact?: boolean;
}

export function renderProfileIconPickerHtml(opts: ProfileIconPickerOptions): string {
  const selected = opts.selectedIconId ?? '';
  const autoPreviewUrl = resolveProfileIconUrl('', opts.voiceId);
  const currentUrl = resolveProfileIconUrl(selected, opts.voiceId);
  const currentLabel =
    PROFILE_AVATAR_ICONS.find((x) => x.id === selected)?.label ?? '보이스 자동';

  return `
    <div class="mp-avatar-picker${opts.compact ? ' is-compact' : ''}" data-avatar-picker="${esc(opts.idPrefix)}">
      <div class="mp-ap-head">
        <div class="mp-ap-preview-wrap">
          <img src="${esc(currentUrl)}" alt="" class="mp-ap-preview-img" data-ap-preview="${esc(opts.idPrefix)}" draggable="false" />
          <div class="mp-ap-meta">
            <span class="mp-ap-title">${esc(opts.label ?? '내 프로필 아이콘')}</span>
            <small class="mp-ap-cur" data-ap-label="${esc(opts.idPrefix)}">${esc(currentLabel)}</small>
          </div>
        </div>
        <span class="mp-ap-hint">대국 탁자 이름표에 표시돼요</span>
      </div>
      <input type="hidden" id="${esc(opts.idPrefix)}-val" value="${esc(selected)}" />
      <div class="mp-ap-grid" role="radiogroup" aria-label="프로필 아이콘 선택">
        <button type="button" class="mp-ap-opt is-auto ${selected === '' ? 'is-active' : ''}" data-ap-opt="" title="보이스에 맞춰 자동 선택" aria-pressed="${selected === '' ? 'true' : 'false'}">
          <img src="${esc(autoPreviewUrl)}" alt="보이스 자동" data-ap-auto-img="${esc(opts.idPrefix)}" draggable="false" />
          <span class="mp-ap-tag">자동</span>
        </button>
        ${PROFILE_AVATAR_ICONS.map(
          (item) => `
          <button type="button" class="mp-ap-opt ${selected === item.id ? 'is-active' : ''}" data-ap-opt="${esc(item.id)}" title="${esc(item.label)}" aria-pressed="${selected === item.id ? 'true' : 'false'}">
            <img src="${esc(item.img)}" alt="${esc(item.label)}" draggable="false" />
          </button>`,
        ).join('')}
      </div>
    </div>
  `;
}

export function bindProfileIconPicker(
  root: ParentNode,
  idPrefix: string,
  opts?: {
    getVoiceId?: () => string | undefined;
    onPick?: (iconId: string, resolvedUrl: string) => void;
  },
): {
  syncVoice: (voiceId: string) => void;
  getValue: () => string;
} {
  const pickerEl = root.querySelector<HTMLElement>(`[data-avatar-picker="${idPrefix}"]`);
  const hiddenEl = root.querySelector<HTMLInputElement>(`#${idPrefix}-val`);
  const previewEl = root.querySelector<HTMLImageElement>(`[data-ap-preview="${idPrefix}"]`);
  const labelEl = root.querySelector<HTMLElement>(`[data-ap-label="${idPrefix}"]`);
  const autoImgEl = root.querySelector<HTMLImageElement>(`[data-ap-auto-img="${idPrefix}"]`);

  const applySelection = (iconId: string, notify: boolean) => {
    if (hiddenEl) hiddenEl.value = iconId;
    const voiceId = opts?.getVoiceId?.();
    const resolved = resolveProfileIconUrl(iconId, voiceId);
    const labelText =
      PROFILE_AVATAR_ICONS.find((x) => x.id === iconId)?.label ?? '보이스 자동';
    if (previewEl) previewEl.src = resolved;
    if (labelEl) labelEl.textContent = labelText;
    pickerEl?.querySelectorAll<HTMLButtonElement>('[data-ap-opt]').forEach((btn) => {
      const isAct = (btn.dataset.apOpt ?? '') === iconId;
      btn.classList.toggle('is-active', isAct);
      btn.setAttribute('aria-pressed', isAct ? 'true' : 'false');
    });
    if (notify) opts?.onPick?.(iconId, resolved);
  };

  pickerEl?.querySelectorAll<HTMLButtonElement>('[data-ap-opt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      applySelection(btn.dataset.apOpt ?? '', true);
    });
  });

  return {
    syncVoice(voiceId: string) {
      const autoUrl = resolveProfileIconUrl('', voiceId);
      if (autoImgEl) autoImgEl.src = autoUrl;
      const cur = hiddenEl?.value ?? '';
      if (!cur) {
        if (previewEl) previewEl.src = autoUrl;
        opts?.onPick?.('', autoUrl);
      }
    },
    getValue(): string {
      return hiddenEl?.value ?? '';
    },
  };
}
