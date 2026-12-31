/**
 * Match Setup Lobby View (`AI 대국 로비`).
 * Features the official Jakyeon calligraphy logo, color-coded difficulty presets,
 * paipu-review style Assist & Always-Show-AI options, and per-seat AI/voice pickers.
 */

import { MATCH_LENGTH_LABELS, type MatchLength, type McrPlayerConfig } from '../mcr/mcrGame.ts';
import { CHARACTER_VOICES } from '../render/playAudio.ts';
import { aiPaceToBaseDelayMs } from '../session/localMcrSession.ts';
import type { AiPaceMode } from '../session/types.ts';
import { TABLE_PRESETS } from '../storage/mcrModelCatalog.ts';
import { listVaultModels } from '../storage/mcrModelVault.ts';
import {
  bindAppearanceControls,
  loadTableAppearance,
  renderAppearanceControlsHtml,
} from '../storage/tableAppearance.ts';
import { bindAudioMixerEvents, renderAudioMixerHtml } from './audioMixerUi.ts';
import { type ModelStatusInfo, inspectAllModelStatuses } from './modelsView.ts';

const LOBBY_PREF_KEY = 'mahjong_party_lobby_prefs_v2';

export type LiveAiCoachMode = 'off' | 'after' | 'always';

export interface LobbyMatchPrefs {
  matchLength: MatchLength;
  playerName: string;
  humanVoiceId: string;
  seatModels: [string, string, string]; // S, W, N
  seatVoices: [string, string, string];
  autoSort: boolean;
  autoFlowerForHuman: boolean;
  autoHuForHuman: boolean;
  noCallForHuman: boolean;
  showTenpaiAssist: boolean;
  showDealInBar: boolean;
  showTsumogiri: boolean;
  showYakuRoadmap: boolean;
  rightClickPass: boolean;
  doubleTapPass: boolean;
  aiCoachMode: LiveAiCoachMode;
  alwaysShowAi?: boolean;
  oneClickDiscard: boolean;
  aiDelayMs: number;
  aiPace: AiPaceMode;
  coachModelId: string | null;
}

const DEFAULT_LOBBY_PREFS: LobbyMatchPrefs = {
  matchLength: 'full', // 일장전(북4국까지) 기본값
  playerName: '나',
  humanVoiceId: 'zundamon',
  seatModels: ['kdens-s0', 'mars-transformer-ppo', 'arthals-resnet20'],
  seatVoices: ['kasukabe_tsumugi', 'shikoku_metan', 'meimei_himari'],
  autoSort: true,
  autoFlowerForHuman: true,
  autoHuForHuman: false,
  noCallForHuman: false,
  showTenpaiAssist: true,
  showDealInBar: true,
  showTsumogiri: true,
  showYakuRoadmap: true,
  rightClickPass: true,
  doubleTapPass: true,
  aiCoachMode: 'after', // 기본값: 버린 직후 AI 피드백!
  oneClickDiscard: false,
  aiDelayMs: 420,
  aiPace: 'normal',
  coachModelId: 'mars-transformer-ppo', // EV·방총·8점·타점 멀티헤드 추천 기본 코치!
};

export function loadLobbyPrefs(): LobbyMatchPrefs {
  try {
    const raw = localStorage.getItem(LOBBY_PREF_KEY);
    if (!raw) return { ...DEFAULT_LOBBY_PREFS };
    const parsed = JSON.parse(raw) as Partial<LobbyMatchPrefs>;
    const aiCoachMode: LiveAiCoachMode =
      parsed.aiCoachMode === 'always' || parsed.aiCoachMode === 'after' || parsed.aiCoachMode === 'off'
        ? parsed.aiCoachMode
        : parsed.alwaysShowAi
          ? 'always'
          : DEFAULT_LOBBY_PREFS.aiCoachMode;
    const aiPace: AiPaceMode =
      parsed.aiPace === 'instant' ||
      parsed.aiPace === 'fast' ||
      parsed.aiPace === 'normal' ||
      parsed.aiPace === 'slow' ||
      parsed.aiPace === 'natural'
        ? parsed.aiPace
        : typeof parsed.aiDelayMs === 'number'
          ? parsed.aiDelayMs <= 40
            ? 'instant'
            : parsed.aiDelayMs <= 220
              ? 'fast'
              : parsed.aiDelayMs <= 600
                ? 'normal'
                : 'slow'
          : DEFAULT_LOBBY_PREFS.aiPace;
    return {
      ...DEFAULT_LOBBY_PREFS,
      ...parsed,
      aiCoachMode,
      aiPace,
      aiDelayMs: aiPaceToBaseDelayMs(aiPace),
      seatModels: parsed.seatModels ?? [...DEFAULT_LOBBY_PREFS.seatModels],
      seatVoices: parsed.seatVoices ?? [...DEFAULT_LOBBY_PREFS.seatVoices],
    };
  } catch {
    return { ...DEFAULT_LOBBY_PREFS };
  }
}

export function saveLobbyPrefs(p: LobbyMatchPrefs): void {
  try {
    localStorage.setItem(LOBBY_PREF_KEY, JSON.stringify(p));
  } catch {
    // ignore
  }
}

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export interface StartMatchPayload {
  prefs: LobbyMatchPrefs;
  players: McrPlayerConfig[];
}

export async function renderLobbyView(
  container: HTMLElement,
  onStartMatch: (payload: StartMatchPayload) => void,
  onGoModels: () => void,
): Promise<void> {
  const prefs = loadLobbyPrefs();
  const appearancePrefs = loadTableAppearance();
  let audioMixerOpen = false;
  const [statuses, vaultFiles] = await Promise.all([inspectAllModelStatuses(), listVaultModels()]);
  const customModels = vaultFiles.filter((v) => v.customModelId);
  const statusMap = new Map<string, ModelStatusInfo>(statuses.map((s) => [s.entry.id, s]));

  const buildModelOptionsHtml = (selectedId: string): string => {
    const parts: string[] = [];
    for (const s of statuses) {
      const tag = s.ready ? '' : ' · 설치 필요';
      parts.push(
        `<option value="${esc(s.entry.id)}" ${selectedId === s.entry.id ? 'selected' : ''}>[${esc(s.entry.tier)}] ${esc(s.entry.name)}${tag}</option>`,
      );
    }
    for (const cm of customModels) {
      const cid = cm.customModelId!;
      parts.push(
        `<option value="${esc(cid)}" ${selectedId === cid ? 'selected' : ''}>[커스텀] ${esc(cm.customName || cm.fileName)}</option>`,
      );
    }
    return parts.join('');
  };

  const buildVoiceOptionsHtml = (selectedVoice: string): string =>
    CHARACTER_VOICES.map(
      (v) => `<option value="${v.id}" ${selectedVoice === v.id ? 'selected' : ''}>${esc(v.label)}</option>`,
    ).join('');

  const installedNeuralCount = statuses.filter(
    (s) => s.ready && s.entry.engine !== 'heuristic' && s.entry.engine !== 'botzone_bridge',
  ).length;

  const render = () => {
    const isLight = document.documentElement.dataset.theme === 'light';
    const heroLogoSrc = isLight
      ? '/brand/jakyeon-logo-lightmode.png'
      : '/brand/jakyeon-logo-darkmode.png';

    const seatMeta = [
      { idx: 0, label: '하가 · 초기 南' },
      { idx: 1, label: '대면 · 초기 西' },
      { idx: 2, label: '상가 · 초기 北' },
    ];

    const missingSeats = prefs.seatModels.filter((id) => {
      const st = statusMap.get(id);
      return st && !st.ready;
    });

    const installBannerHtml =
      installedNeuralCount === 0
        ? `<div class="mp-lobby-notice is-warn">
            <div>
              <strong>딥러닝 AI를 설치하면 훨씬 실전다운 국표마작을 둘 수 있어요</strong>
              <p>모델 보관함에서 추천 AI를 원클릭으로 내려받거나 <code>npm run prepare:models</code>를 실행해 주세요. 설치 전에는 내장 전술 봇이 대신 대국해요.</p>
            </div>
            <button class="mp-btn mp-btn-primary mp-btn-sm" id="lobby-install-ai-btn">AI 설치하러 가기</button>
          </div>`
        : missingSeats.length > 0
          ? `<div class="mp-lobby-notice is-warn">
              <div>
                <strong>선택한 AI 중 설치가 필요한 모델이 있어요</strong>
                <p>지금 바로 시작하면 미설치 자리는 내장 전술 봇이 대신 둬요. 모델 보관함에서 설치하거나 준비된 AI로 바꿔 보세요.</p>
              </div>
              <button class="mp-btn mp-btn-sm" id="lobby-install-ai-btn">모델 보관함 열기</button>
            </div>`
          : '';

    const activePresetId =
      TABLE_PRESETS.find(
        (pr) =>
          pr.seats[0] === prefs.seatModels[0] &&
          pr.seats[1] === prefs.seatModels[1] &&
          pr.seats[2] === prefs.seatModels[2],
      )?.id ?? '';

    container.innerHTML = `
      <div class="mp-lobby">
        <div class="mp-hero">
          <div class="mp-hero-brand">
            <img src="${heroLogoSrc}" alt="작연 雀宴 Mahjong Party" class="mp-hero-logo" />
            <div class="mp-hero-text">
              <div class="mp-hero-badge">LOCAL MCR MAHJONG</div>
              <h1>로컬 국표 마작 AI 대국</h1>
              <p>내 기기 안에서 직접 돌아가는 국표 마작 AI들과 대국하고, 끝난 직후 패보 보기와 AI 복기까지 한 번에 이어서 볼 수 있어요.</p>
            </div>
          </div>
          <div class="mp-hero-actions">
            <label class="mp-hero-nick-box" title="대국 탁자 이름표에 표시되는 내 닉네임">
              <span>내 닉네임</span>
              <input id="lobby-hero-name" class="mp-input mp-hero-nick-input" maxlength="16" placeholder="닉네임 입력" value="${esc(prefs.playerName)}" />
            </label>
            <button class="mp-btn mp-btn-primary mp-btn-xl" id="lobby-start-btn">▶ 대국 시작 · ${esc(MATCH_LENGTH_LABELS[prefs.matchLength])}</button>
            <button class="mp-btn" id="lobby-models-btn">모델 보관함 · 딥러닝 AI <b>${installedNeuralCount}</b>종 준비</button>
          </div>
        </div>

        ${installBannerHtml}

        <div class="mp-lobby-grid">
          <section class="mp-panel">
            <div class="mp-panel-head">
              <h3>1. 대국 길이 · 어시스트 설정</h3>
              <span class="mp-pill">공식 좌석 회전</span>
            </div>
            <div class="mp-length-pills" id="lobby-lengths">
              ${(['one_round', 'east', 'half', 'full'] as MatchLength[])
                .map(
                  (len) => `
                <button class="mp-len-pill ${prefs.matchLength === len ? 'is-active' : ''}" data-len="${len}">
                  <strong>${len === 'one_round' ? '일국전' : len === 'east' ? '동풍전' : len === 'half' ? '반장전' : '일장전'}</strong>
                  <span>${len === 'one_round' ? '동1국' : len === 'east' ? '동1~동4' : len === 'half' ? '동1~남4' : '동1~북4'}</span>
                </button>`,
                )
                .join('')}
            </div>

            <div class="mp-form-row" style="margin-top:14px">
              <label>내 닉네임
                <input id="lobby-name" class="mp-input" maxlength="16" value="${esc(prefs.playerName)}" />
              </label>
              <label>내 캐릭터 보이스
                <select id="lobby-human-voice" class="mp-select">${buildVoiceOptionsHtml(prefs.humanVoiceId)}</select>
              </label>
            </div>

            <div class="mp-assist-box">
              <div class="mp-assist-title">편의 기능 · 실시간 AI 어시스트</div>
              <div class="mp-ai-mode-row">
                <span class="mp-ai-mode-lbl"><b>실시간 AI 가이드</b></span>
                <div class="mp-seg-group" id="opt-ai-mode-seg">
                  <button type="button" class="mp-seg-btn ${prefs.aiCoachMode === 'off' ? 'is-active' : ''}" data-ai-mode="off">OFF</button>
                  <button type="button" class="mp-seg-btn ${prefs.aiCoachMode === 'after' ? 'is-active' : ''}" data-ai-mode="after">버린 직후</button>
                  <button type="button" class="mp-seg-btn ${prefs.aiCoachMode === 'always' ? 'is-active' : ''}" data-ai-mode="always">항상 보기</button>
                </div>
              </div>
              <div class="mp-toggle-grid">
                <label class="mp-toggle">
                  <input type="checkbox" id="opt-auto-sort" ${prefs.autoSort ? 'checked' : ''} />
                  <span><b>자동 정리</b> · 끄면 손패를 좌우로 드래그해 부드럽게 리패할 수 있어요</span>
                </label>
                <label class="mp-toggle">
                  <input type="checkbox" id="opt-tenpai-assist" ${prefs.showTenpaiAssist ? 'checked' : ''} />
                  <span><b>어시스트</b> · 바닥 동일패 강조 · 대기패 남은 매수 · 쯔모·론 점수 안내</span>
                </label>
                <label class="mp-toggle">
                  <input type="checkbox" id="opt-dealin-bar" ${prefs.showDealInBar ? 'checked' : ''} />
                  <span><b>방총률 · 위험도 표시</b> · 손패 아래에 패별 8점 론 방총률 막대를 표시해요</span>
                </label>
                <label class="mp-toggle">
                  <input type="checkbox" id="opt-yaku-roadmap" ${prefs.showYakuRoadmap ? 'checked' : ''} />
                  <span><b>목표 역 로드맵</b> · 현재 손패에서 가장 가까운 8점+ 역 경로를 안내해요</span>
                </label>
                <label class="mp-toggle">
                  <input type="checkbox" id="opt-tsumogiri" ${prefs.showTsumogiri ? 'checked' : ''} />
                  <span><b>쯔모기리 · 테다시 구분</b> · 버림패 음영으로 쯔모기리를 구분해요</span>
                </label>
                <label class="mp-toggle">
                  <input type="checkbox" id="opt-right-click" ${prefs.rightClickPass ? 'checked' : ''} />
                  <span><b>우클릭 쯔모기리 · 패스</b> · 우클릭으로 바로 쯔모기리하거나 후로를 패스해요</span>
                </label>
                <label class="mp-toggle">
                  <input type="checkbox" id="opt-double-tap" ${prefs.doubleTapPass ? 'checked' : ''} />
                  <span><b>더블탭 쯔모기리 · 패스</b> · 탁자 빈 곳을 두 번 눌러 쯔모기리·패스해요</span>
                </label>
                <label class="mp-toggle">
                  <input type="checkbox" id="opt-auto-flower" ${prefs.autoFlowerForHuman ? 'checked' : ''} />
                  <span><b>자동 보화</b> · 화패가 들어오면 바로 교체해요</span>
                </label>
                <label class="mp-toggle">
                  <input type="checkbox" id="opt-auto-hu" ${prefs.autoHuForHuman ? 'checked' : ''} />
                  <span><b>자동 화료</b> · 최소 8점을 채워 화료 가능할 때 바로 선언해요</span>
                </label>
                <label class="mp-toggle">
                  <input type="checkbox" id="opt-one-click" ${prefs.oneClickDiscard ? 'checked' : ''} />
                  <span><b>원클릭 타패</b> · 손패를 한 번 누르면 바로 버려요</span>
                </label>
              </div>
            </div>

            <div class="mp-ai-mode-row" style="margin-top:12px">
              <span class="mp-ai-mode-lbl"><b>AI 속도</b></span>
              <div class="mp-seg-group" id="opt-ai-pace-seg">
                ${(
                  [
                    ['instant', '즉시', '딜레이 없이 즉시 진행'],
                    ['fast', '빠름', '빠른 템포로 타패'],
                    ['normal', '보통', '기본 대국 템포'],
                    ['slow', '느림', '여유 있게 타패'],
                    ['natural', '자연', '국면 고민 정도에 따라 사람처럼 자연스럽게 조절'],
                  ] as Array<[AiPaceMode, string, string]>
                )
                  .map(
                    ([id, lbl, tip]) =>
                      `<button type="button" class="mp-seg-btn ${prefs.aiPace === id ? 'is-active' : ''}" data-ai-pace="${id}" title="${tip}">${lbl}</button>`,
                  )
                  .join('')}
              </div>
            </div>

            <div class="mp-form-row" style="margin-top:10px">
              <label style="grid-column:1 / -1">실시간 AI 코치 모델 (EV·방총·8점 분석: Mars-PPO 추천)
                <select id="opt-coach-model" class="mp-select" ${prefs.aiCoachMode !== 'off' ? '' : 'disabled'}>
                  ${buildModelOptionsHtml(prefs.coachModelId || 'mars-transformer-ppo')}
                </select>
              </label>
            </div>

            <div class="mp-appearance-section">
              <div class="mp-assist-title">탁자 스타일 · 2D/3D 시점</div>
              ${renderAppearanceControlsHtml(appearancePrefs, { include3dToggle: true })}
            </div>

            <div class="mp-audio-section">
              ${renderAudioMixerHtml('lobby', audioMixerOpen)}
            </div>
          </section>

          <section class="mp-panel">
            <div class="mp-panel-head">
              <h3>2. 대국할 AI 상대 고르기</h3>
              <span class="mp-sub">난이도별로 색상이 구분돼 있어요</span>
            </div>

            <div class="mp-preset-row">
              ${TABLE_PRESETS.map(
                (pr) => `
                <button class="mp-preset-btn ${activePresetId === pr.id ? 'is-active' : ''}" data-preset="${esc(pr.id)}" style="--preset-color:${pr.tierColor}">
                  <div class="pr-top">
                    <strong>${esc(pr.name)}</strong>
                    <span class="pr-tier-badge" style="--badge-bg:${pr.tierColor}">${esc(pr.tierLabel)}</span>
                  </div>
                  <span>${esc(pr.desc)}</span>
                  <small class="pr-tech">${esc(pr.techDesc)}</small>
                </button>`,
              ).join('')}
            </div>

            <div class="mp-seat-picks">
              ${seatMeta
                .map(({ idx, label }) => {
                  const mid = prefs.seatModels[idx];
                  const info = statusMap.get(mid);
                  return `
                  <div class="mp-seat-pick-card" style="--seat-tier:${info?.entry.accentColor ?? '#6366f1'}">
                    <div class="sp-head">
                      <span class="sp-label">${label}</span>
                      <div class="sp-badges">
                        ${
                          info
                            ? `<span class="mc-tier" style="--accent:${info.entry.accentColor}">${esc(info.entry.tier)}</span>
                               <span class="sp-tag ${info.ready ? 'is-ok' : 'is-warn'}" style="--accent:${info.entry.accentColor}">${info.ready ? esc(info.entry.styleTag) : '설치 필요 · 전술 봇 대체'}</span>`
                            : ''
                        }
                      </div>
                    </div>
                    <div class="sp-controls">
                      <select class="mp-select sp-model-sel" data-seat="${idx}">
                        ${buildModelOptionsHtml(mid)}
                      </select>
                      <select class="mp-select sp-voice-sel" data-seat="${idx}">
                        ${buildVoiceOptionsHtml(prefs.seatVoices[idx])}
                      </select>
                    </div>
                    ${info ? `<div class="sp-desc">${esc(info.entry.friendlyDesc)}</div>` : ''}
                  </div>`;
                })
                .join('')}
            </div>
          </section>
        </div>

        <section class="mp-netplay-teaser">
          <div>
            <span class="mp-pill">온라인 대전 준비 중</span>
            <h4>친구와 함께하는 온라인 국표 마작 방</h4>
            <p class="mp-sub">세션 구조가 분리돼 있어 앞으로 친구 초대 방 만들기 · 빈자리 AI 채우기 · 관전 기능으로 자연스럽게 확장할 수 있어요.</p>
          </div>
          <button class="mp-btn" disabled>방 만들기</button>
        </section>
      </div>
    `;

    container.querySelectorAll<HTMLButtonElement>('.mp-len-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        prefs.matchLength = btn.dataset.len as MatchLength;
        saveLobbyPrefs(prefs);
        render();
      });
    });

    container.querySelectorAll<HTMLButtonElement>('.mp-preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pr = TABLE_PRESETS.find((x) => x.id === btn.dataset.preset);
        if (!pr) return;
        prefs.seatModels = [...pr.seats] as [string, string, string];
        saveLobbyPrefs(prefs);
        render();
      });
    });

    const syncNameInputs = (val: string, fromId: string) => {
      prefs.playerName = val.trim() || '나';
      saveLobbyPrefs(prefs);
      const otherId = fromId === 'lobby-name' ? '#lobby-hero-name' : '#lobby-name';
      const other = container.querySelector<HTMLInputElement>(otherId);
      if (other && other.value !== val) other.value = val;
    };
    container.querySelector<HTMLInputElement>('#lobby-name')?.addEventListener('input', (e) => {
      syncNameInputs((e.target as HTMLInputElement).value, 'lobby-name');
    });
    container.querySelector<HTMLInputElement>('#lobby-hero-name')?.addEventListener('input', (e) => {
      syncNameInputs((e.target as HTMLInputElement).value, 'lobby-hero-name');
    });
    container.querySelector<HTMLSelectElement>('#lobby-human-voice')?.addEventListener('change', (e) => {
      prefs.humanVoiceId = (e.target as HTMLSelectElement).value;
      saveLobbyPrefs(prefs);
    });
    container.querySelectorAll<HTMLButtonElement>('[data-ai-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        prefs.aiCoachMode = btn.dataset.aiMode as LiveAiCoachMode;
        if (prefs.aiCoachMode !== 'off' && !prefs.coachModelId) prefs.coachModelId = 'kdens-s0';
        saveLobbyPrefs(prefs);
        render();
      });
    });
    container.querySelector<HTMLInputElement>('#opt-auto-sort')?.addEventListener('change', (e) => {
      prefs.autoSort = (e.target as HTMLInputElement).checked;
      saveLobbyPrefs(prefs);
    });
    container.querySelector<HTMLInputElement>('#opt-tenpai-assist')?.addEventListener('change', (e) => {
      prefs.showTenpaiAssist = (e.target as HTMLInputElement).checked;
      saveLobbyPrefs(prefs);
    });
    container.querySelector<HTMLInputElement>('#opt-dealin-bar')?.addEventListener('change', (e) => {
      prefs.showDealInBar = (e.target as HTMLInputElement).checked;
      saveLobbyPrefs(prefs);
    });
    container.querySelector<HTMLInputElement>('#opt-yaku-roadmap')?.addEventListener('change', (e) => {
      prefs.showYakuRoadmap = (e.target as HTMLInputElement).checked;
      saveLobbyPrefs(prefs);
    });
    container.querySelector<HTMLInputElement>('#opt-tsumogiri')?.addEventListener('change', (e) => {
      prefs.showTsumogiri = (e.target as HTMLInputElement).checked;
      saveLobbyPrefs(prefs);
    });
    container.querySelector<HTMLInputElement>('#opt-right-click')?.addEventListener('change', (e) => {
      prefs.rightClickPass = (e.target as HTMLInputElement).checked;
      saveLobbyPrefs(prefs);
    });
    container.querySelector<HTMLInputElement>('#opt-double-tap')?.addEventListener('change', (e) => {
      prefs.doubleTapPass = (e.target as HTMLInputElement).checked;
      saveLobbyPrefs(prefs);
    });
    container.querySelector<HTMLInputElement>('#opt-auto-flower')?.addEventListener('change', (e) => {
      prefs.autoFlowerForHuman = (e.target as HTMLInputElement).checked;
      saveLobbyPrefs(prefs);
    });
    container.querySelector<HTMLInputElement>('#opt-auto-hu')?.addEventListener('change', (e) => {
      prefs.autoHuForHuman = (e.target as HTMLInputElement).checked;
      saveLobbyPrefs(prefs);
    });
    container.querySelector<HTMLInputElement>('#opt-one-click')?.addEventListener('change', (e) => {
      prefs.oneClickDiscard = (e.target as HTMLInputElement).checked;
      saveLobbyPrefs(prefs);
    });
    container.querySelectorAll<HTMLButtonElement>('[data-ai-pace]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pace = btn.dataset.aiPace as AiPaceMode;
        prefs.aiPace = pace;
        prefs.aiDelayMs = aiPaceToBaseDelayMs(pace);
        saveLobbyPrefs(prefs);
        render();
      });
    });
    container.querySelector<HTMLSelectElement>('#opt-coach-model')?.addEventListener('change', (e) => {
      prefs.coachModelId = (e.target as HTMLSelectElement).value || 'kdens-s0';
      saveLobbyPrefs(prefs);
    });

    container.querySelectorAll<HTMLSelectElement>('.sp-model-sel').forEach((sel) => {
      sel.addEventListener('change', () => {
        const idx = Number(sel.dataset.seat);
        prefs.seatModels[idx] = sel.value;
        saveLobbyPrefs(prefs);
        render();
      });
    });
    container.querySelectorAll<HTMLSelectElement>('.sp-voice-sel').forEach((sel) => {
      sel.addEventListener('change', () => {
        const idx = Number(sel.dataset.seat);
        prefs.seatVoices[idx] = sel.value;
        saveLobbyPrefs(prefs);
      });
    });

    container.querySelector('#lobby-models-btn')?.addEventListener('click', onGoModels);
    container.querySelector('#lobby-install-ai-btn')?.addEventListener('click', onGoModels);

    bindAppearanceControls(container, appearancePrefs, () => render());
    bindAudioMixerEvents(container, {
      previewVoiceId: prefs.humanVoiceId,
      onToggleOpen: (open) => {
        audioMixerOpen = open;
      },
    });

    container.querySelector('#lobby-start-btn')?.addEventListener('click', () => {
      saveLobbyPrefs(prefs);
      const getModelShort = (id: string) =>
        statusMap.get(id)?.entry.shortName ??
        customModels.find((c) => c.customModelId === id)?.customName ??
        id;

      const players: McrPlayerConfig[] = [
        {
          playerIdx: 0,
          name: prefs.playerName || '나',
          isHuman: true,
          voiceId: prefs.humanVoiceId,
        },
        {
          playerIdx: 1,
          name: getModelShort(prefs.seatModels[0]),
          isHuman: false,
          aiModelId: prefs.seatModels[0],
          voiceId: prefs.seatVoices[0],
        },
        {
          playerIdx: 2,
          name: getModelShort(prefs.seatModels[1]),
          isHuman: false,
          aiModelId: prefs.seatModels[1],
          voiceId: prefs.seatVoices[1],
        },
        {
          playerIdx: 3,
          name: getModelShort(prefs.seatModels[2]),
          isHuman: false,
          aiModelId: prefs.seatModels[2],
          voiceId: prefs.seatVoices[2],
        },
      ];

      onStartMatch({ prefs: { ...prefs }, players });
    });
  };

  render();
}
