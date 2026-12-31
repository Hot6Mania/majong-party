/**
 * Reusable paipu-review Style Multi-Channel Audio Mixer UI (`사운드 설정` / `세부 음량`).
 * Shared seamlessly between Lobby (`variant: 'lobby'`) and In-Game Popover (`variant: 'dock'`).
 */

import { playAudio } from '../render/playAudio.ts';

let previewMatchCombo = 0;

export function renderAudioMixerHtml(variant: 'lobby' | 'dock', isOpen: boolean): string {
  const isLobby = variant === 'lobby';
  const isCompact = !isLobby;
  const ch = playAudio.getChannelPrefs();
  const masterMuted = playAudio.isMasterMuted();
  const masterPct = Math.round(playAudio.getMasterVolume() * 100);
  const masterOff = masterMuted || masterPct === 0;
  const sfxMuted = playAudio.isSfxMuted();
  const sfxPct = Math.round(playAudio.getSfxVolume() * 100);
  const sfxOff = sfxMuted || sfxPct === 0;
  const voiceMuted = playAudio.isVoiceMuted();
  const voicePct = Math.round(playAudio.getVoiceVolume() * 100);

  const row = (opts: {
    id: string;
    label: string;
    desc: string;
    enabled: boolean;
    pct?: number;
    preview?: string;
    isMaster?: boolean;
    isMasterSub?: boolean;
    isSfxSub?: boolean;
    isVoiceSub?: boolean;
  }) => {
    const parentDim = Boolean(
      (opts.isMasterSub && masterOff) ||
      (opts.isSfxSub && (masterOff || sfxOff)) ||
      (opts.isVoiceSub && (masterOff || voiceMuted || voicePct === 0)),
    );
    const rowCls = [
      'pr-play-audio-row',
      opts.isMaster ? 'is-master-row' : '',
      opts.enabled ? '' : 'is-off',
      parentDim ? 'is-master-muted' : '',
    ]
      .filter(Boolean)
      .join(' ');
    const labelBody = isCompact
      ? `<strong>${opts.label}</strong>`
      : `<span><strong>${opts.label}</strong><small class="mp-sub">${opts.desc}</small></span>`;

    const hasSlider = opts.pct !== undefined;
    return `
      <div class="${rowCls}" data-audio-ch-row="${opts.id}"${opts.isMasterSub ? ' data-audio-master-sub="1"' : ''}${opts.isSfxSub ? ' data-audio-sfx-sub="1"' : ''}${opts.isVoiceSub ? ' data-audio-voice-sub="1"' : ''}${isCompact ? ` title="${opts.desc}"` : ''}>
        <label class="pr-play-audio-lbl">
          <input type="checkbox" data-audio-ch-tog="${opts.id}"${opts.enabled ? ' checked' : ''} />
          ${labelBody}
        </label>
        <div class="pr-play-audio-ctrl">
          ${
            hasSlider
              ? `<input type="range" class="pr-play-vol-slider" data-audio-ch-vol="${opts.id}" min="0" max="100" value="${opts.pct}"${opts.enabled && !parentDim ? '' : ' disabled'} aria-label="${opts.label}" />
                 <span class="pr-play-audio-pct" data-audio-ch-pct="${opts.id}">${opts.pct}%</span>`
              : `<span class="pr-play-audio-toggle-note">${opts.enabled ? '켜짐' : '꺼짐'}</span>`
          }
          ${
            opts.preview
              ? `<button type="button" class="mp-btn mp-btn-sm pr-play-audio-test" data-audio-preview="${opts.preview}" title="미리듣기" aria-label="미리듣기">▶</button>`
              : `<span class="pr-play-audio-test-spacer" aria-hidden="true"></span>`
          }
        </div>
      </div>
    `;
  };

  const summaryTitle = isLobby ? '사운드 설정' : '세부 음량';
  const summarySub = masterOff
    ? '전체 꺼짐'
    : isLobby
      ? `마스터 ${masterPct}%`
      : `효과 ${sfxMuted ? 0 : sfxPct}% · 음성 ${voiceMuted ? 0 : voicePct}%`;

  return `
    <details class="pr-play-audio-mixer${isCompact ? ' is-compact' : ''}${masterOff ? ' is-master-muted' : ''}" data-audio-mixer-variant="${variant}"${isOpen ? ' open' : ''}>
      <summary class="pr-play-audio-summary">
        <span class="pr-play-audio-summary-head">
          <strong>${summaryTitle}</strong>
          <span class="mp-sub" data-audio-mixer-sub="1">${summarySub}</span>
        </span>
      </summary>
      <div class="pr-play-audio-list">
        ${row({
          id: 'master',
          label: isCompact ? '마스터' : '마스터 볼륨',
          desc: '전체 사운드 볼륨 조절',
          enabled: !masterMuted,
          pct: masterPct,
          isMaster: true,
        })}
        <div class="pr-play-audio-sep" aria-hidden="true"></div>
        ${row({
          id: 'master_sfx',
          label: isCompact ? '효과음' : '전체 효과음',
          desc: '타패·알림·화료·AI 평가 효과음 볼륨',
          enabled: !sfxMuted,
          pct: sfxPct,
          isMasterSub: true,
        })}
        ${row({
          id: 'master_voice',
          label: isCompact ? '발성 음성' : '캐릭터 발성 음성',
          desc: '치·퐁·깡·보화·화료 캐릭터 음성',
          enabled: !voiceMuted,
          pct: voicePct,
          preview: 'voice',
          isMasterSub: true,
        })}
        <div class="pr-play-audio-sep" aria-hidden="true"></div>
        ${row({
          id: 'tile',
          label: isCompact ? '타패 소리' : '타패 소리',
          desc: '패를 버리거나 선택할 때 나는 소리',
          enabled: ch.tileEnabled,
          pct: Math.round(ch.tileVolume * 100),
          preview: 'tile',
          isSfxSub: true,
        })}
        ${row({
          id: 'callPrompt',
          label: isCompact ? '후로 · 론 알림' : '후로 · 화료 알림음',
          desc: '치·퐁·깡이나 론할 수 있는 패가 나왔을 때 알림',
          enabled: ch.callPromptEnabled,
          pct: Math.round(ch.callPromptVolume * 100),
          preview: 'call',
          isSfxSub: true,
        })}
        ${row({
          id: 'horaImpact',
          label: isCompact ? '화료 · 유국' : '화료 · 황패 연출음',
          desc: '쯔모·론 임팩트 효과음과 황패 유국 스윕음',
          enabled: ch.horaImpactEnabled,
          pct: Math.round(ch.horaImpactVolume * 100),
          preview: 'hora',
          isSfxSub: true,
        })}
        ${row({
          id: 'coachMatch',
          label: isCompact ? 'AI 일치' : 'AI 일치 정답음',
          desc: '켜면 연속 일치 콤보에 따라 음정이 높아져요',
          enabled: ch.coachMatchEnabled,
          pct: Math.round(ch.coachMatchVolume * 100),
          preview: 'match',
          isSfxSub: true,
        })}
        ${row({
          id: 'coachBlunder',
          label: isCompact ? 'AI 악수' : 'AI 악수 효과음',
          desc: '버린 직후 악수 판정 시 힘 빠지는 효과음',
          enabled: ch.coachBlunderEnabled,
          pct: Math.round(ch.coachBlunderVolume * 100),
          preview: 'blunder',
          isSfxSub: true,
        })}
        ${row({
          id: 'yakuCallouts',
          label: isCompact ? '역 이름 읽기' : '화료 시 역 이름 음성 읽기',
          desc: '화료 결과 화면에서 상위 역 이름을 캐릭터가 읽어줘요',
          enabled: ch.playYakuCallouts,
          isVoiceSub: true,
        })}
      </div>
    </details>
  `;
}

export function bindAudioMixerEvents(
  root: ParentNode,
  opts: {
    previewVoiceId?: string;
    onToggleOpen?: (open: boolean) => void;
    onAudioChanged?: () => void;
  } = {},
): void {
  const details = root.querySelector<HTMLDetailsElement>('.pr-play-audio-mixer');
  if (!details) return;

  const syncVisuals = () => {
    const ch = playAudio.getChannelPrefs();
    const masterMuted = playAudio.isMasterMuted();
    const masterPct = Math.round(playAudio.getMasterVolume() * 100);
    const masterOff = masterMuted || masterPct === 0;
    const sfxMuted = playAudio.isSfxMuted();
    const sfxPct = Math.round(playAudio.getSfxVolume() * 100);
    const sfxOff = sfxMuted || sfxPct === 0;
    const voiceMuted = playAudio.isVoiceMuted();
    const voicePct = Math.round(playAudio.getVoiceVolume() * 100);
    const voiceOff = voiceMuted || voicePct === 0;
    const variant = details.dataset.audioMixerVariant || 'dock';

    details.classList.toggle('is-master-muted', masterOff);
    const subEl = details.querySelector<HTMLElement>('[data-audio-mixer-sub]');
    if (subEl) {
      subEl.textContent = masterOff
        ? '전체 꺼짐'
        : variant === 'lobby'
          ? `마스터 ${masterPct}%`
          : `효과 ${sfxMuted ? 0 : sfxPct}% · 음성 ${voiceMuted ? 0 : voicePct}%`;
    }

    const syncRow = (id: string, enabled: boolean, pct: number | undefined, parentDim: boolean) => {
      const rowEl = details.querySelector<HTMLElement>(`[data-audio-ch-row="${id}"]`);
      if (!rowEl) return;
      rowEl.classList.toggle('is-off', !enabled);
      rowEl.classList.toggle('is-master-muted', parentDim);
      const sl = rowEl.querySelector<HTMLInputElement>('[data-audio-ch-vol]');
      if (sl && pct !== undefined) {
        if (sl.value !== String(pct)) sl.value = String(pct);
        sl.disabled = parentDim || !enabled;
      }
      const pctEl = rowEl.querySelector<HTMLElement>('[data-audio-ch-pct]');
      if (pctEl && pct !== undefined) pctEl.textContent = `${pct}%`;
      const noteEl = rowEl.querySelector<HTMLElement>('.pr-play-audio-toggle-note');
      if (noteEl) noteEl.textContent = enabled ? '켜짐' : '꺼짐';
    };

    syncRow('master', !masterMuted, masterPct, false);
    syncRow('master_sfx', !sfxMuted, sfxPct, masterOff);
    syncRow('master_voice', !voiceMuted, voicePct, masterOff);
    syncRow('tile', ch.tileEnabled, Math.round(ch.tileVolume * 100), masterOff || sfxOff);
    syncRow('callPrompt', ch.callPromptEnabled, Math.round(ch.callPromptVolume * 100), masterOff || sfxOff);
    syncRow('horaImpact', ch.horaImpactEnabled, Math.round(ch.horaImpactVolume * 100), masterOff || sfxOff);
    syncRow('coachMatch', ch.coachMatchEnabled, Math.round(ch.coachMatchVolume * 100), masterOff || sfxOff);
    syncRow('coachBlunder', ch.coachBlunderEnabled, Math.round(ch.coachBlunderVolume * 100), masterOff || sfxOff);
    syncRow('yakuCallouts', ch.playYakuCallouts, undefined, masterOff || voiceOff);
  };

  details.addEventListener('toggle', () => {
    opts.onToggleOpen?.(details.open);
  });

  details.querySelectorAll<HTMLInputElement>('[data-audio-ch-tog]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const id = cb.dataset.audioChTog || '';
      const on = cb.checked;
      if (id === 'master') playAudio.setMasterMuted(!on);
      else if (id === 'master_sfx') playAudio.setSfxMuted(!on);
      else if (id === 'master_voice') playAudio.setVoiceMuted(!on);
      else if (id === 'tile') playAudio.setChannelPrefs({ tileEnabled: on });
      else if (id === 'callPrompt') playAudio.setChannelPrefs({ callPromptEnabled: on });
      else if (id === 'horaImpact') playAudio.setChannelPrefs({ horaImpactEnabled: on });
      else if (id === 'coachMatch') playAudio.setChannelPrefs({ coachMatchEnabled: on });
      else if (id === 'coachBlunder') playAudio.setChannelPrefs({ coachBlunderEnabled: on });
      else if (id === 'yakuCallouts') playAudio.setChannelPrefs({ playYakuCallouts: on });
      syncVisuals();
      opts.onAudioChanged?.();
    });
  });

  details.querySelectorAll<HTMLInputElement>('[data-audio-ch-vol]').forEach((sl) => {
    sl.addEventListener('input', () => {
      const id = sl.dataset.audioChVol || '';
      const pct = Math.max(0, Math.min(100, Number(sl.value) || 0));
      const vol = pct / 100;
      if (id === 'master') playAudio.setMasterVolume(vol);
      else if (id === 'master_sfx') playAudio.setSfxVolume(vol);
      else if (id === 'master_voice') playAudio.setVoiceVolume(vol);
      else if (id === 'tile') playAudio.setChannelPrefs({ tileVolume: vol });
      else if (id === 'callPrompt') playAudio.setChannelPrefs({ callPromptVolume: vol });
      else if (id === 'horaImpact') playAudio.setChannelPrefs({ horaImpactVolume: vol });
      else if (id === 'coachMatch') playAudio.setChannelPrefs({ coachMatchVolume: vol });
      else if (id === 'coachBlunder') playAudio.setChannelPrefs({ coachBlunderVolume: vol });
      syncVisuals();
      opts.onAudioChanged?.();
    });
  });

  details.querySelectorAll<HTMLButtonElement>('[data-audio-preview]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const kind = btn.dataset.audioPreview || '';
      if (kind === 'voice') {
        playAudio.playActionVoice(opts.previewVoiceId || 'zundamon', 'pon', true);
      } else if (kind === 'tile') {
        playAudio.playDiscard(true);
      } else if (kind === 'call') {
        playAudio.playCallPrompt(false, true);
      } else if (kind === 'hora') {
        playAudio.playHoraImpact('tsumo', false, true);
      } else if (kind === 'match') {
        previewMatchCombo = (previewMatchCombo % 6) + 1;
        playAudio.playCoachMatch(previewMatchCombo, true);
      } else if (kind === 'blunder') {
        playAudio.playCoachBlunder(true);
      }
    });
  });
}
