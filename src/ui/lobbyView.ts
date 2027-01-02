/**
 * Match Setup Lobby View (`AI 대국 로비`).
 * Features the official Jakyeon calligraphy logo, color-coded difficulty presets,
 * paipu-review style Assist & Always-Show-AI options, and per-seat AI/voice pickers.
 */

import { MATCH_LENGTH_LABELS, type MatchLength, type McrPlayerConfig } from '../mcr/mcrGame.ts';
import { WIND_CHARS } from '../mcr/tiles.ts';
import { resolveProfileIconUrl } from '../online/protocol.ts';
import { CHARACTER_VOICES, playAudio } from '../render/playAudio.ts';
import { aiPaceToBaseDelayMs } from '../session/localMcrSession.ts';
import type { AiPaceMode } from '../session/types.ts';
import {
  clearActiveMatchCheckpoint,
  loadActiveMatchCheckpoint,
} from '../storage/activeMatchCheckpoint.ts';
import {
  DEFAULT_COACH_MODEL_ID,
  DEFAULT_OPPONENT_MODEL_IDS,
  MCR_MODEL_MAP,
  TABLE_PRESETS,
  getModelAbbr,
  isCoachAndReviewAllowedModelId,
  isHeuristicModelId,
  isNeuralCatalogEntry,
} from '../storage/mcrModelCatalog.ts';
import {
  type StoredModelFileMeta,
  downloadRemoteModelToVault,
  listVaultModels,
} from '../storage/mcrModelVault.ts';
import {
  bindAppearanceControls,
  loadTableAppearance,
  renderAppearanceControlsHtml,
} from '../storage/tableAppearance.ts';
import { bindAudioMixerEvents, renderAudioMixerHtml } from './audioMixerUi.ts';
import { bindProfileIconPicker, renderProfileIconPickerHtml } from './avatarPickerUi.ts';
import { openBenchmarkReportModal } from './benchmarkReportModal.ts';
import { openModelDetailModal } from './modelDetailModal.ts';
import { type ModelStatusInfo, inspectAllModelStatuses } from './modelsView.ts';

const LOBBY_PREF_KEY = 'mahjong_party_lobby_prefs_v2';

export type LiveAiCoachMode = 'off' | 'after' | 'always';
export type TableUiLayoutMode = 'sidebar' | 'overlay';
export type HumanStartSeatPref = 'random' | 0 | 1 | 2 | 3;
export type RandomPickTier = '최상급' | '고급' | '중급' | '초급';

const ALL_RANDOM_TIERS: readonly RandomPickTier[] = ['최상급', '고급', '중급', '초급'];
const DEFAULT_RANDOM_TIERS: RandomPickTier[] = ['최상급', '고급'];
const WIND_NAMES_KO = ['동가', '남가', '서가', '북가'] as const;

export interface LobbyMatchPrefs {
  matchLength: MatchLength;
  humanStartSeat: HumanStartSeatPref;
  playerName: string;
  humanVoiceId: string;
  humanAvatarIconId?: string;
  seatModels: [string, string, string]; // 하가, 대면, 상가 (내 위치 기준 상대 순서)
  seatVoices: [string, string, string];
  randomPickTiers: RandomPickTier[];
  randomPickInstalledOnly: boolean;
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
  aiCoachModeExplicit?: boolean;
  aiAfterUiStyle?: 'float' | 'card';
  alwaysShowAi?: boolean;
  oneClickDiscard: boolean;
  oneClickDiscardExplicit?: boolean;
  tableUiLayout: TableUiLayoutMode;
  tableUiLayoutExplicit?: boolean;
  aiDelayMs: number;
  aiPace: AiPaceMode;
  coachModelId: string | null;
  coachModelExplicit?: boolean;
  /** One-time migration flag from legacy Aug-BC default coach to KD10 */
  coachMigratedToKd10?: boolean;
  /** One-time migration flag from legacy default coach to 100k #1 HZL-RLV6 */
  coachMigratedToHzl?: boolean;
  shuffleSeatsOnStart?: boolean;
}

/** Detect coarse-pointer / touch mobile device: PC defaults to 1-click discard, mobile defaults to 2-tap discard. */
export function isTouchPrimaryDevice(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.matchMedia?.('(pointer: coarse)').matches) return true;
    if (window.matchMedia?.('(hover: none) and (pointer: coarse)').matches) return true;
    return navigator.maxTouchPoints > 0 && window.innerWidth <= 900;
  } catch {
    return false;
  }
}

export function getDefaultOneClickDiscard(): boolean {
  return !isTouchPrimaryDevice();
}

export function getDefaultTableUiLayout(): TableUiLayoutMode {
  if (typeof window === 'undefined') return 'sidebar';
  return !isTouchPrimaryDevice() && window.innerWidth >= 1024 ? 'sidebar' : 'overlay';
}

const DEFAULT_LOBBY_PREFS: LobbyMatchPrefs = {
  matchLength: 'full', // 일장전(북4국까지) 기본값
  humanStartSeat: 'random', // 기본: 내 시작 자리 랜덤 (동/남/서/북 선택 가능)
  playerName: '나',
  humanVoiceId: 'zundamon',
  humanAvatarIconId: '',
  seatModels: [...DEFAULT_OPPONENT_MODEL_IDS] as [string, string, string],
  seatVoices: ['kasukabe_tsumugi', 'shikoku_metan', 'meimei_himari'],
  randomPickTiers: [...DEFAULT_RANDOM_TIERS], // 기본: 연습 봇 제외 (고급 이상 딥러닝 AI만)
  randomPickInstalledOnly: false,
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
  aiAfterUiStyle: 'float', // 기본값: 반투명 플로팅 타일 UI (이전 하단 바와 겹치지 않도록 택1)
  oneClickDiscard: true, // PC 기본 원클릭, 모바일은 loadLobbyPrefs에서 투탭 자동 적용
  tableUiLayout: 'sidebar', // 데스크톱 기본 우측 패널(paipu-review 스타일), 모바일 전체 화면
  aiDelayMs: 420,
  aiPace: 'normal',
  coachModelId: DEFAULT_COACH_MODEL_ID,
};

export function loadLobbyPrefs(): LobbyMatchPrefs {
  const defaultOneClick = getDefaultOneClickDiscard();
  const defaultLayout = getDefaultTableUiLayout();
  try {
    const raw = localStorage.getItem(LOBBY_PREF_KEY);
    if (!raw) return { ...DEFAULT_LOBBY_PREFS, oneClickDiscard: defaultOneClick, tableUiLayout: defaultLayout };
    const parsed = JSON.parse(raw) as Partial<LobbyMatchPrefs>;
    // Default AI coach mode to 'after' (AI 직후) unless the user explicitly changed it
    const aiCoachMode: LiveAiCoachMode =
      parsed.aiCoachModeExplicit &&
      (parsed.aiCoachMode === 'always' || parsed.aiCoachMode === 'after' || parsed.aiCoachMode === 'off')
        ? parsed.aiCoachMode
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
    // Migrate retired Mars-PPO to Mars-BC, and one-time upgrade legacy default coach to 100k #1 HZL-RLV6
    const migrateModelId = (id: string): string =>
      id === 'mars-transformer-ppo' ? 'mars-transformer-bc' : id;
    const rawCoachSaved = parsed.coachModelExplicit
      ? migrateModelId(parsed.coachModelId ?? DEFAULT_LOBBY_PREFS.coachModelId ?? DEFAULT_COACH_MODEL_ID)
      : DEFAULT_COACH_MODEL_ID;
    const rawCoach =
      !parsed.coachMigratedToHzl && (rawCoachSaved === 'aug-bc-s0' || rawCoachSaved === 'kd10-s8')
        ? DEFAULT_COACH_MODEL_ID
        : rawCoachSaved;
    const coachModelId =
      rawCoach && isCoachAndReviewAllowedModelId(rawCoach) ? rawCoach : DEFAULT_COACH_MODEL_ID;
    const oneClickDiscard = parsed.oneClickDiscardExplicit
      ? Boolean(parsed.oneClickDiscard)
      : defaultOneClick;
    const tableUiLayout: TableUiLayoutMode =
      parsed.tableUiLayoutExplicit &&
      (parsed.tableUiLayout === 'sidebar' || parsed.tableUiLayout === 'overlay')
        ? parsed.tableUiLayout
        : defaultLayout;
    const humanStartSeat: HumanStartSeatPref =
      parsed.humanStartSeat === 'random' ||
      parsed.humanStartSeat === 0 ||
      parsed.humanStartSeat === 1 ||
      parsed.humanStartSeat === 2 ||
      parsed.humanStartSeat === 3
        ? parsed.humanStartSeat
        : DEFAULT_LOBBY_PREFS.humanStartSeat;
    const rawRandTiers = Array.isArray(parsed.randomPickTiers)
      ? parsed.randomPickTiers.filter((t): t is RandomPickTier =>
          ALL_RANDOM_TIERS.includes(t as RandomPickTier),
        )
      : [];
    const randomPickTiers = rawRandTiers.length > 0 ? rawRandTiers : [...DEFAULT_RANDOM_TIERS];
    return {
      ...DEFAULT_LOBBY_PREFS,
      ...parsed,
      humanStartSeat,
      randomPickTiers,
      randomPickInstalledOnly: Boolean(parsed.randomPickInstalledOnly),
      noCallForHuman: false, // 후로 끄기는 디폴트 OFF (국 단위 임시 토글)
      aiCoachMode,
      aiAfterUiStyle: parsed.aiAfterUiStyle === 'card' ? 'card' : 'float',
      aiPace,
      aiDelayMs: aiPaceToBaseDelayMs(aiPace),
      coachModelId,
      coachMigratedToKd10: true,
      coachMigratedToHzl: true,
      oneClickDiscard,
      tableUiLayout,
      seatModels: (parsed.seatModels ?? [...DEFAULT_LOBBY_PREFS.seatModels]).map(migrateModelId) as [string, string, string],
      seatVoices: parsed.seatVoices ?? [...DEFAULT_LOBBY_PREFS.seatVoices],
    };
  } catch {
    return { ...DEFAULT_LOBBY_PREFS, oneClickDiscard: defaultOneClick, tableUiLayout: defaultLayout };
  }
}

export function saveLobbyPrefs(p: LobbyMatchPrefs): void {
  try {
    // Never persist `noCallForHuman: true` across matches/reloads
    localStorage.setItem(
      LOBBY_PREF_KEY,
      JSON.stringify({ ...p, coachMigratedToKd10: true, coachMigratedToHzl: true, noCallForHuman: false }),
    );
  } catch {
    // ignore
  }
}

const SVG_DL = `<svg class="mp-ui-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;
const SVG_BOLT = `<svg class="mp-ui-ico" width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`;
const SVG_CHART = `<svg class="mp-ui-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/><line x1="3" y1="20" x2="21" y2="20"/></svg>`;
const SVG_SHUFFLE = `<svg class="mp-ui-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg>`;
const SVG_DICE = `<svg class="mp-ui-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="15.5" cy="15.5" r="1.2" fill="currentColor" stroke="none"/></svg>`;
const SVG_REPEAT = `<svg class="mp-ui-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>`;

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function fmtMb(bytes: number): string {
  if (bytes <= 0) return '0 MB';
  return `${(bytes / 1e6).toFixed(1)} MB`;
}

export interface StartMatchPayload {
  prefs: LobbyMatchPrefs;
  players: McrPlayerConfig[];
}

export async function renderLobbyView(
  container: HTMLElement,
  onStartMatch: (payload: StartMatchPayload) => void,
  onGoModels: () => void,
  onResumeSavedMatch?: () => void,
  onGoOnline?: () => void,
): Promise<void> {
  const prefs = loadLobbyPrefs();
  const appearancePrefs = loadTableAppearance();
  let audioMixerOpen = false;
  let statuses: ModelStatusInfo[] = [];
  let vaultFiles: StoredModelFileMeta[] = [];
  let customModels: StoredModelFileMeta[] = [];
  let statusMap = new Map<string, ModelStatusInfo>();

  // Mandatory download modal state
  let downloadModalOpen = false;
  let downloading = false;
  let downloadStatusText = '';
  let downloadProgressPct = 0;
  let downloadErrorText = '';

  const shuffleThreePairs = (
    models: [string, string, string],
    voices: [string, string, string],
    ensureDifferent = false,
  ): { models: [string, string, string]; voices: [string, string, string] } => {
    const indices = [0, 1, 2];
    for (let attempt = 0; attempt < 6; attempt++) {
      for (let i = indices.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [indices[i], indices[j]] = [indices[j], indices[i]];
      }
      if (!ensureDifferent || indices[0] !== 0 || indices[1] !== 1 || indices[2] !== 2) break;
    }
    return {
      models: [models[indices[0]], models[indices[1]], models[indices[2]]],
      voices: [voices[indices[0]], voices[indices[1]], voices[indices[2]]],
    };
  };

  interface ModelMetaBrief {
    id: string;
    name: string;
    shortName: string;
    tier: string;
    styleTag: string;
    desc: string;
    sizeLabel: string;
    color: string;
    ready: boolean;
    isHeur: boolean;
    isBridge: boolean;
  }

  const getModelBrief = (id: string): ModelMetaBrief => {
    const st = statusMap.get(id);
    if (st) {
      return {
        id: st.entry.id,
        name: st.entry.name,
        shortName: st.entry.shortName,
        tier: st.entry.tier,
        styleTag: st.entry.styleTag,
        desc: st.entry.friendlyDesc,
        sizeLabel: st.entry.sizeLabel,
        color: st.entry.accentColor,
        ready: st.ready,
        isHeur: st.entry.engine === 'heuristic',
        isBridge: st.entry.engine === 'botzone_bridge',
      };
    }
    const cm = customModels.find((c) => c.customModelId === id);
    return {
      id,
      name: cm?.customName || cm?.fileName || id,
      shortName: cm?.customName || cm?.fileName || id,
      tier: '커스텀',
      styleTag: '직접 등록한 딥러닝 모델',
      desc: '모델 보관함에 직접 등록한 사용자 커스텀 신경망 모델이에요.',
      sizeLabel: '로컬 등록',
      color: '#14b8a6',
      ready: true,
      isHeur: false,
      isBridge: false,
    };
  };

  const renderLiveInfoHtml = (id: string, isPreview = false): string => {
    const m = getModelBrief(id);
    const statusChip = m.isBridge
      ? '<span class="sli-warn">외부 서버 필요</span>'
      : !m.ready && !m.isHeur
        ? `<span class="sli-warn">다운로드 필요 · ${esc(m.sizeLabel)}</span>`
        : '';
    const canDetail = Boolean(MCR_MODEL_MAP.has(id));
    return `
      <div class="sli-top">
        <span class="sli-dot" style="background:${m.color}"></span>
        <strong class="sli-name">${esc(m.name)}</strong>
        <span class="sli-tier" style="--tc:${m.color}">${esc(m.tier)}</span>
        <span class="sli-style">${esc(m.styleTag)}</span>
        ${statusChip}
        ${isPreview ? '<span class="sli-preview-tag">미리보기</span>' : ''}
        ${canDetail ? `<button type="button" class="sli-detail-btn" data-open-model-detail="${esc(m.id)}" title="${esc(m.name)} 상세 설명 보기">상세 설명</button>` : ''}
      </div>
      <div class="sli-desc">${esc(m.desc)}</div>
    `;
  };

  const refreshModelStatuses = async () => {
    const [nextStatuses, nextVault] = await Promise.all([
      inspectAllModelStatuses(),
      listVaultModels(),
    ]);
    statuses = nextStatuses;
    vaultFiles = nextVault;
    customModels = vaultFiles.filter((v) => v.customModelId);
    statusMap = new Map<string, ModelStatusInfo>(statuses.map((s) => [s.entry.id, s]));
  };

  if (!container.querySelector('.mp-lobby')) {
    container.innerHTML = `<div class="mp-loading" role="status" aria-live="polite">AI 대국 로비를 불러오고 있습니다…</div>`;
  }

  await refreshModelStatuses();

  const getInstalledNeuralIds = (): string[] => {
    const ids = statuses
      .filter((s) => s.ready && isNeuralCatalogEntry(s.entry))
      .map((s) => s.entry.id);
    for (const cm of customModels) {
      if (cm.customModelId) ids.push(cm.customModelId);
    }
    return ids;
  };

  const getPreferredInstalledNeuralId = (): string | null => {
    const readyIds = new Set(getInstalledNeuralIds());
    for (const pref of [
      DEFAULT_COACH_MODEL_ID,
      'kdens3-master',
      'kd10-s8',
      'kdens3-fold',
      'arthals-resnet20',
      'kdens-s0',
      'rl-league-l7b',
      'aug-bc-s0',
      'mars-transformer-bc',
      'fieldclone-def',
    ]) {
      if (readyIds.has(pref)) return pref;
    }
    return getInstalledNeuralIds()[0] ?? null;
  };

  /**
   * Collect every deep-learning model that MUST be downloaded before starting this match.
   * - Never allows uninstalled neural seats to fall back to heuristic bots.
   * - Never allows heuristic bots for real-time AI coaching.
   * - When 0 neural models are installed (first-time user), requires downloading at least
   *   a deep-learning AI model first so new users never accidentally play only basic heuristic bots.
   */
  const getMissingRequiredModelIds = (): string[] => {
    const missing: string[] = [];
    const pushIfMissing = (id: string | null | undefined) => {
      if (!id) return;
      const st = statusMap.get(id);
      if (st && isNeuralCatalogEntry(st.entry) && !st.ready && !missing.includes(id)) {
        missing.push(id);
      }
    };

    for (const sid of prefs.seatModels) {
      pushIfMissing(sid);
    }
    if (prefs.aiCoachMode !== 'off') {
      const coachId =
        prefs.coachModelId && isCoachAndReviewAllowedModelId(prefs.coachModelId)
          ? prefs.coachModelId
          : DEFAULT_COACH_MODEL_ID;
      pushIfMissing(coachId);
    }
    if (getInstalledNeuralIds().length === 0 && missing.length === 0) {
      pushIfMissing(DEFAULT_COACH_MODEL_ID);
    }
    return missing;
  };

  /** Toss-style difficulty-grouped minimalist model chip rows (unique color dot per AI + instant hover info!) */
  const buildGroupedModelChipsHtml = (
    selectedId: string,
    opts: { seatIdx?: number; coachOnly?: boolean; disabled?: boolean },
  ): string => {
    const makeChip = (m: ModelMetaBrief) => {
      const isSelected = selectedId === m.id;
      const attr = opts.coachOnly
        ? `data-coach-pill="${esc(m.id)}"`
        : `data-seat-pill="${opts.seatIdx}" data-model-id="${esc(m.id)}"`;
      const recMark =
        (opts.coachOnly && (m.id === DEFAULT_COACH_MODEL_ID || m.id === 'kdens3-master' || m.id === 'kd10-s8')) ||
        (!opts.coachOnly && (m.id === 'hzl-rlv6-m250' || m.id === 'kdens3-master' || m.id === 'kd10-s8'))
          ? `<span class="tc-star" aria-hidden="true">추천 ★</span>`
          : '';
      const dlMark = !m.ready && !m.isHeur && !m.isBridge ? `<span class="tc-dl" aria-hidden="true">⬇</span>` : '';
      return `
        <button type="button" class="toss-ai-chip ${isSelected ? 'is-selected' : ''} ${!m.ready && !m.isHeur && !m.isBridge ? 'is-need-dl' : ''}" ${attr} data-hover-mid="${esc(m.id)}" ${opts.disabled ? 'disabled' : ''} style="--chip-col:${m.color}">
          <span class="tc-dot" aria-hidden="true"></span>
          <span class="tc-name">${esc(m.shortName)}</span>
          ${recMark}${dlMark}
        </button>
      `;
    };

    const allBriefs = statuses.map((s) => getModelBrief(s.entry.id));
    const customBriefs = customModels.map((cm) => getModelBrief(cm.customModelId!));

    const groups: Array<{ label: string; items: ModelMetaBrief[] }> = [
      { label: '최상급', items: allBriefs.filter((m) => m.tier === '최상급') },
      { label: '고급', items: allBriefs.filter((m) => m.tier === '고급') },
    ];
    if (!opts.coachOnly) {
      groups.push({
        label: '연습',
        items: allBriefs.filter((m) => m.isHeur || m.tier === '중급' || m.tier === '초급'),
      });
      const devItems = [...allBriefs.filter((m) => m.isBridge), ...customBriefs];
      if (devItems.length > 0) groups.push({ label: '기타', items: devItems });
    } else if (customBriefs.length > 0) {
      groups.push({ label: '커스텀', items: customBriefs });
    }

    return groups
      .filter((g) => g.items.length > 0)
      .map(
        (g) => `
        <div class="toss-tier-row">
          <span class="ttr-lbl">${g.label}</span>
          <div class="ttr-chips">${g.items.map(makeChip).join('')}</div>
        </div>`,
      )
      .join('');
  };

  const buildVoiceOptionsHtml = (selectedVoice: string): string =>
    CHARACTER_VOICES.map(
      (v) => `<option value="${v.id}" ${selectedVoice === v.id ? 'selected' : ''}>${esc(v.label)}</option>`,
    ).join('');

  const launchMatchNow = () => {
    // Ensure coachModelId is always a valid neural model if coaching is enabled
    if (prefs.aiCoachMode !== 'off' && !isCoachAndReviewAllowedModelId(prefs.coachModelId)) {
      prefs.coachModelId = getPreferredInstalledNeuralId() ?? DEFAULT_COACH_MODEL_ID;
    }
    saveLobbyPrefs(prefs);
    const getModelShort = (id: string) =>
      statusMap.get(id)?.entry.shortName ??
      customModels.find((c) => c.customModelId === id)?.customName ??
      id;

    const finalSeats = prefs.shuffleSeatsOnStart
      ? shuffleThreePairs(prefs.seatModels, prefs.seatVoices, false)
      : { models: prefs.seatModels, voices: prefs.seatVoices };

    const humanSeatIdx =
      prefs.humanStartSeat === 'random'
        ? Math.floor(Math.random() * 4)
        : prefs.humanStartSeat;

    // Place human at `humanSeatIdx` (0=東, 1=南, 2=西, 3=北) and seat opponents in exact
    // relative order: 하가 (+1), 대면 (+2), 상가 (+3).
    const playersByIdx: McrPlayerConfig[] = new Array(4);
    playersByIdx[humanSeatIdx] = {
      playerIdx: humanSeatIdx,
      name: prefs.playerName || '나',
      isHuman: true,
      voiceId: prefs.humanVoiceId,
      avatarIconId: prefs.humanAvatarIconId || '',
    };
    for (let rel = 0; rel < 3; rel++) {
      const pIdx = (humanSeatIdx + rel + 1) % 4;
      playersByIdx[pIdx] = {
        playerIdx: pIdx,
        name: getModelShort(finalSeats.models[rel]),
        isHuman: false,
        aiModelId: finalSeats.models[rel],
        voiceId: finalSeats.voices[rel],
      };
    }

    onStartMatch({ prefs: { ...prefs }, players: playersByIdx });
  };

  const updateDownloadProgressDom = () => {
    const txtEl = container.querySelector<HTMLElement>('#dl-modal-status');
    const barEl = container.querySelector<HTMLElement>('#dl-modal-bar-fill');
    if (txtEl) txtEl.textContent = downloadStatusText;
    if (barEl) barEl.style.width = `${Math.max(2, Math.min(100, downloadProgressPct))}%`;
  };

  const downloadModelsSequentially = async (
    modelIds: string[],
    options?: { assignQuickModelId?: string; autoStartAfter?: boolean },
  ) => {
    if (downloading) return;
    downloading = true;
    downloadErrorText = '';
    downloadModalOpen = true;
    const entries = modelIds
      .map((id) => MCR_MODEL_MAP.get(id))
      .filter((e): e is NonNullable<typeof e> => Boolean(e && (e.remoteUrls?.length ?? 0) > 0));

    if (entries.length === 0) {
      downloading = false;
      downloadErrorText = '원클릭 다운로드를 지원하지 않는 모델입니다. 모델 보관함에서 파일을 직접 등록해 주세요.';
      render();
      return;
    }

    const totalBytesAll = entries.reduce((sum, e) => sum + Math.max(1, e.sizeBytes), 0);
    let completedBytesBefore = 0;

    downloadStatusText = `딥러닝 AI 모델 다운로드 준비 중... (0/${entries.length})`;
    downloadProgressPct = 2;
    render();

    try {
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        downloadStatusText = `[${i + 1}/${entries.length}] ${entry.name} 연결 중...`;
        updateDownloadProgressDom();

        await downloadRemoteModelToVault(entry, (loaded, total, fi, fc) => {
          const modelTotal = Math.max(1, total || entry.sizeBytes);
          const frac = Math.min(1, loaded / modelTotal);
          const approxDone = completedBytesBefore + frac * Math.max(1, entry.sizeBytes);
          downloadProgressPct = Math.min(99, Math.round((approxDone / totalBytesAll) * 100));
          const fileTag = fc > 1 ? ` (파일 ${fi}/${fc})` : '';
          downloadStatusText = `[${i + 1}/${entries.length}] ${entry.name}${fileTag} · ${fmtMb(loaded)} / ${fmtMb(modelTotal)} · ${Math.round(frac * 100)}%`;
          updateDownloadProgressDom();
        });
        completedBytesBefore += Math.max(1, entry.sizeBytes);
      }

      downloadProgressPct = 100;
      downloadStatusText = '다운로드 완료! 브라우저 보관함에 저장됐어요.';
      updateDownloadProgressDom();
      await refreshModelStatuses();

      if (options?.assignQuickModelId) {
        const qid = options.assignQuickModelId;
        prefs.seatModels = prefs.seatModels.map((sid) => {
          const st = statusMap.get(sid);
          if (!st || !st.ready || isHeuristicModelId(sid)) return qid;
          return sid;
        }) as [string, string, string];
        prefs.coachModelId = qid;
        saveLobbyPrefs(prefs);
      }

      downloading = false;
      downloadModalOpen = false;

      if (options?.autoStartAfter && getMissingRequiredModelIds().length === 0) {
        launchMatchNow();
        return;
      }
      render();
    } catch (err) {
      downloading = false;
      downloadErrorText = `다운로드에 실패했어요: ${err instanceof Error ? err.message : String(err)}`;
      render();
    }
  };

  const renderDownloadModalHtml = (missingIds: string[], installedNeuralCount: number): string => {
    if (!downloadModalOpen) return '';
    const missingEntries = missingIds
      .map((id) => MCR_MODEL_MAP.get(id))
      .filter((e): e is NonNullable<typeof e> => Boolean(e));
    const totalBytes = missingEntries.reduce((s, e) => s + e.sizeBytes, 0);
    const allDownloadable = missingEntries.length > 0 && missingEntries.every((e) => (e.remoteUrls?.length ?? 0) > 0);
    const marsEntry = MCR_MODEL_MAP.get(DEFAULT_COACH_MODEL_ID);
    const marsReady = Boolean(statusMap.get(DEFAULT_COACH_MODEL_ID)?.ready);
    const showQuickMarsBtn =
      Boolean(marsEntry) &&
      !marsReady &&
      !(missingEntries.length === 1 && missingEntries[0].id === DEFAULT_COACH_MODEL_ID);
    const fallbackInstalledId = getPreferredInstalledNeuralId();
    const fallbackInstalledName = fallbackInstalledId
      ? (statusMap.get(fallbackInstalledId)?.entry.name ??
        customModels.find((c) => c.customModelId === fallbackInstalledId)?.customName ??
        fallbackInstalledId)
      : null;

    return `
      <div class="mp-modal-overlay" id="dl-modal-overlay" role="dialog" aria-modal="true" aria-label="딥러닝 AI 모델 다운로드 필수 안내">
        <div class="mp-modal mp-dl-modal">
          <div class="mp-modal-head">
            <div>
              <span class="mp-pill">필수 딥러닝 AI 다운로드</span>
              <h3 style="margin-top:8px">${installedNeuralCount === 0 ? '첫 대국 전 딥러닝 AI 모델을 내려받아 주세요' : '선택한 딥러닝 AI 모델 다운로드가 필요해요'}</h3>
            </div>
            ${downloading ? '' : `<button type="button" class="mp-btn mp-btn-sm" id="dl-modal-close">닫기</button>`}
          </div>

          <p class="mp-sub" style="line-height:1.55;margin-bottom:14px">
            실제 고성능 국표마작 AI 대국과 <b>실시간 AI 코칭 · 패보 복기</b>를 위해 딥러닝 모델 다운로드가 필요해요.
            미설치 모델은 기초 휴리스틱 봇으로 대체되지 않으며, 한 번 내려받으면 브라우저(OPFS)에 영구 저장돼 다음부터 바로 시작할 수 있어요.
          </p>

          <div class="mp-dl-list">
            ${missingEntries
              .map(
                (e) => `
              <div class="mp-dl-item">
                <div>
                  <span class="mc-tier" style="--accent:${e.accentColor}">${esc(e.tier)}</span>
                  <b>${esc(e.name)}</b>
                  <span class="mp-dl-tag">${esc(e.styleTag)}</span>
                </div>
                <span class="mp-dl-size">${esc(e.sizeLabel)}</span>
              </div>`,
              )
              .join('')}
          </div>

          ${
            downloading
              ? `<div class="mp-dl-progress-box">
                  <div class="mp-dl-progress-track">
                    <div class="mp-dl-progress-fill" id="dl-modal-bar-fill" style="width:${Math.max(2, downloadProgressPct)}%"></div>
                  </div>
                  <div class="mp-dl-status" id="dl-modal-status">${esc(downloadStatusText)}</div>
                </div>`
              : ''
          }
          ${downloadErrorText ? `<div class="mp-dl-error">${esc(downloadErrorText)}</div>` : ''}

          <div class="mp-dl-actions">
            ${
              allDownloadable
                ? `<button type="button" class="mp-btn mp-btn-primary" id="dl-modal-all-btn" ${downloading ? 'disabled' : ''}>
                    ${SVG_DL} 선택한 AI 모두 받고 대국 시작 (${fmtMb(totalBytes)})
                  </button>`
                : ''
            }
            ${
              showQuickMarsBtn && marsEntry
                ? `<button type="button" class="mp-btn" id="dl-modal-quick-btn" ${downloading ? 'disabled' : ''}>
                    ${SVG_BOLT} 추천 코치 시작 · ${esc(marsEntry.shortName)}만 받기 (${esc(marsEntry.sizeLabel)})
                  </button>`
                : ''
            }
            ${
              installedNeuralCount > 0 && fallbackInstalledId && fallbackInstalledName
                ? `<button type="button" class="mp-btn" id="dl-modal-use-installed-btn" ${downloading ? 'disabled' : ''}>
                    설치된 ${esc(fallbackInstalledName)}로 바꿔서 바로 시작
                  </button>`
                : ''
            }
            <button type="button" class="mp-btn" id="dl-modal-vault-btn" ${downloading ? 'disabled' : ''}>모델 보관함에서 직접 고르기</button>
          </div>
        </div>
      </div>
    `;
  };

  const render = () => {
    const installedNeuralCount = getInstalledNeuralIds().length;
    const missingIds = getMissingRequiredModelIds();
    const missingBytes = missingIds.reduce((s, id) => s + (MCR_MODEL_MAP.get(id)?.sizeBytes ?? 0), 0);

    const isLight = document.documentElement.dataset.theme === 'light';
    const heroLogoSrc = isLight
      ? '/brand/jakyeon-logo-lightmode.png?v=2'
      : '/brand/jakyeon-logo-darkmode.png?v=2';

    const seatMeta =
      prefs.humanStartSeat === 'random'
        ? [
            { idx: 0, label: '하가' },
            { idx: 1, label: '대면' },
            { idx: 2, label: '상가' },
          ]
        : [
            { idx: 0, label: `하가 · 초기 ${WIND_NAMES_KO[(prefs.humanStartSeat + 1) % 4]}` },
            { idx: 1, label: `대면 · 초기 ${WIND_NAMES_KO[(prefs.humanStartSeat + 2) % 4]}` },
            { idx: 2, label: `상가 · 초기 ${WIND_NAMES_KO[(prefs.humanStartSeat + 3) % 4]}` },
          ];

    const getRandomCandidateIds = (): string[] => {
      const allowedTiers = new Set<string>(prefs.randomPickTiers);
      const fromCatalog = statuses
        .filter((s) => {
          if (s.entry.engine === 'botzone_bridge') return false;
          if (!allowedTiers.has(s.entry.tier)) return false;
          if (prefs.randomPickInstalledOnly && !s.ready) return false;
          return true;
        })
        .map((s) => s.entry.id);
      const includeCustom = allowedTiers.has('고급') || allowedTiers.has('최상급');
      const fromCustom = includeCustom
        ? customModels.map((cm) => cm.customModelId).filter((id): id is string => Boolean(id))
        : [];
      return [...fromCatalog, ...fromCustom];
    };
    const randomCandidates = getRandomCandidateIds();
    const includesPracticeInRandom =
      prefs.randomPickTiers.includes('초급') || prefs.randomPickTiers.includes('중급');

    const missingSeats = prefs.seatModels.filter((id) => {
      const st = statusMap.get(id);
      return st && isNeuralCatalogEntry(st.entry) && !st.ready;
    });
    const coachId =
      prefs.coachModelId && isCoachAndReviewAllowedModelId(prefs.coachModelId)
        ? prefs.coachModelId
        : DEFAULT_COACH_MODEL_ID;
    const coachMissing =
      prefs.aiCoachMode !== 'off' && Boolean(statusMap.get(coachId) && !statusMap.get(coachId)!.ready);

    const installBannerHtml =
      installedNeuralCount === 0
        ? `<div class="mp-lobby-notice is-warn is-required">
            <div>
              <strong>처음 시작 전 딥러닝 AI 모델을 먼저 다운로드해 주세요 (필수)</strong>
              <p>기초 휴리스틱 봇으로 대체되지 않아요. 실제 국표마작 딥러닝 AI 대국과 실시간 코칭·패보 복기를 위해 모델을 한 번 내려받아 주세요. 브라우저에 영구 저장되어 다음부터 바로 시작돼요.</p>
            </div>
            <div class="mp-notice-actions">
              <button class="mp-btn mp-btn-primary mp-btn-sm" id="lobby-quick-dl-btn">${SVG_BOLT} 추천 코치 HZL-RLV6 바로 받기 (93.4 MB)</button>
              <button class="mp-btn mp-btn-sm" id="lobby-all-dl-btn">선택 AI 모두 받기 (${fmtMb(missingBytes)})</button>
              <button class="mp-btn mp-btn-sm" id="lobby-install-ai-btn">모델 보관함</button>
            </div>
          </div>`
        : missingSeats.length > 0 || coachMissing
          ? `<div class="mp-lobby-notice is-warn">
              <div>
                <strong>선택한 ${missingSeats.length > 0 ? '대국 상대' : ''}${missingSeats.length > 0 && coachMissing ? ' 및 ' : ''}${coachMissing ? '실시간 AI 코치' : ''} 모델 다운로드가 필요해요</strong>
                <p>미설치 딥러닝 모델은 기초 봇으로 대체되지 않아요. 아래 버튼으로 바로 내려받거나 이미 설치된 딥러닝 AI로 변경해 주세요.</p>
              </div>
              <div class="mp-notice-actions">
                <button class="mp-btn mp-btn-primary mp-btn-sm" id="lobby-all-dl-btn">미설치 모델 바로 받기 (${fmtMb(missingBytes)})</button>
                <button class="mp-btn mp-btn-sm" id="lobby-install-ai-btn">모델 보관함</button>
              </div>
            </div>`
          : '';

    const savedCp = loadActiveMatchCheckpoint();
    const resumeBannerHtml =
      savedCp && onResumeSavedMatch
        ? (() => {
            const es = savedCp.engineState;
            const roundKo = `${WIND_CHARS[es.roundWind]}${es.roundNumber}국 (${es.roundIndex + 1}/${es.totalRounds})`;
            const turnNum = Math.max(
              1,
              Math.floor(es.seats.reduce((s, st) => s + st.river.length, 0) / 4) + 1,
            );
            const wallRem = Math.max(0, es.wallRight - es.wallLeft + 1);
            const phaseTxt = es.phase === 'round_end' ? '국 정산 대기 중' : `${turnNum}순 · 남은 패 ${wallRem}장`;
            return `<div class="mp-lobby-notice is-resume">
              <div>
                <strong>진행 중이던 대국을 이어서 둘 수 있어요 · ${esc(MATCH_LENGTH_LABELS[savedCp.matchLength])} ${esc(roundKo)}</strong>
                <p>${esc(phaseTxt)} · 나갔다 들어와도 정확한 순과 패 상태로 바로 이어집니다.</p>
              </div>
              <div class="mp-notice-actions">
                <button class="mp-btn mp-btn-primary mp-btn-sm" id="lobby-resume-btn">▶ 이어서 대국하기</button>
                <button class="mp-btn mp-btn-sm" id="lobby-discard-resume-btn">기록 비우기</button>
              </div>
            </div>`;
          })()
        : '';

    const activePresetId =
      TABLE_PRESETS.find(
        (pr) =>
          pr.seats[0] === prefs.seatModels[0] &&
          pr.seats[1] === prefs.seatModels[1] &&
          pr.seats[2] === prefs.seatModels[2],
      )?.id ?? '';

    const startBtnLabel =
      missingIds.length > 0
        ? `${SVG_DL} AI 모델 다운로드 후 시작 · ${esc(MATCH_LENGTH_LABELS[prefs.matchLength])}`
        : `▶ 대국 시작 · ${esc(MATCH_LENGTH_LABELS[prefs.matchLength])}`;
    const fabStartLabel =
      missingIds.length > 0
        ? `${SVG_DL} 다운로드 · 시작`
        : `▶ 대국 시작`;

    const fabOppBriefs = prefs.seatModels.map((mid, idx) => {
      const mb = getModelBrief(mid);
      const seatKo = ['하가', '대면', '상가'][idx] ?? `AI ${idx + 1}`;
      return {
        seatKo,
        abbr: getModelAbbr(mid, mb.shortName),
        name: mb.name,
        tier: mb.tier,
        color: mb.color,
      };
    });
    const fabOppTitle =
      fabOppBriefs.map((o) => `${o.seatKo}: ${o.name} (${o.tier})`).join(' · ') +
      (prefs.shuffleSeatsOnStart ? ' · 시작 시 좌석 셔플 ON' : '') +
      ' (클릭해 AI 상대 변경)';
    const fabCoachBrief = getModelBrief(coachId);
    const fabCoachAbbr = getModelAbbr(coachId, fabCoachBrief.shortName);
    const fabCoachModeLabel =
      prefs.aiCoachMode === 'always' ? '항상 보기' : prefs.aiCoachMode === 'after' ? '버린 직후' : 'OFF';
    const fabCoachTitle =
      prefs.aiCoachMode === 'off'
        ? '실시간 AI 코치 꺼짐 (클릭해 설정으로 이동)'
        : `실시간 AI 코치 (${fabCoachModeLabel}): ${fabCoachBrief.name} (클릭해 변경)`;
    const fabAiSummaryHtml = `
      <div class="mp-lfab-ai-strip" aria-label="선택된 상대 AI 및 코치 AI">
        <button type="button" class="mp-lfab-ai-grp is-opp" id="lobby-fab-ai-opp" title="${esc(fabOppTitle)}">
          <span class="mp-lfab-ai-lbl">상대</span>
          <span class="mp-lfab-ai-chips">
            ${fabOppBriefs
              .map(
                (o) =>
                  `<span class="mp-lfab-ai-chip" style="--ai-c:${esc(o.color)}"><i class="mp-lfab-ai-dot" aria-hidden="true"></i><b>${esc(o.abbr)}</b></span>`,
              )
              .join('')}
          </span>
          ${prefs.shuffleSeatsOnStart ? `<span class="mp-lfab-ai-shuf" aria-label="시작 시 셔플 ON">${SVG_SHUFFLE}</span>` : ''}
        </button>
        <span class="mp-lfab-ai-sep" aria-hidden="true"></span>
        <button type="button" class="mp-lfab-ai-grp is-coach" id="lobby-fab-ai-coach" title="${esc(fabCoachTitle)}">
          <span class="mp-lfab-ai-lbl">코치</span>
          ${
            prefs.aiCoachMode === 'off'
              ? `<span class="mp-lfab-ai-chip is-off"><b>OFF</b></span>`
              : `<span class="mp-lfab-ai-chip" style="--ai-c:${esc(fabCoachBrief.color)}"><i class="mp-lfab-ai-dot" aria-hidden="true"></i><b>${esc(fabCoachAbbr)}</b></span>`
          }
        </button>
      </div>
    `;

    container.innerHTML = `
      <div class="mp-lobby is-modern-ui">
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
            <label class="mp-hero-nick-box" title="대국 탁자 이름표에 표시되는 내 프로필 아이콘 · 닉네임">
              <img src="${esc(resolveProfileIconUrl(prefs.humanAvatarIconId, prefs.humanVoiceId))}" alt="" class="mp-hero-avatar-mini" id="lobby-hero-avatar" draggable="false" />
              <span>내 닉네임</span>
              <input id="lobby-hero-name" class="mp-input mp-hero-nick-input" maxlength="16" placeholder="닉네임 입력" value="${esc(prefs.playerName)}" />
            </label>
            <button class="mp-btn mp-btn-primary mp-btn-xl" id="lobby-start-btn">${startBtnLabel}</button>
            <button class="mp-btn" id="lobby-models-btn">모델 보관함 · 딥러닝 AI <b>${installedNeuralCount}</b>종 준비</button>
          </div>
        </div>

        ${resumeBannerHtml}
        ${installBannerHtml}

        <nav class="mp-lobby-jumpbar" aria-label="로비 빠른 이동">
          <button type="button" class="mp-jbar-pill is-active" data-lobby-jump="lobby-sec-env">1. 대국 · 환경</button>
          <button type="button" class="mp-jbar-pill" data-lobby-jump="lobby-sec-opponents">2. AI 상대 고르기</button>
          <button type="button" class="mp-jbar-pill" data-lobby-jump="lobby-sec-style">탁자 · 소리</button>
        </nav>

        <div class="mp-lobby-grid">
          <section class="mp-panel" id="lobby-sec-env">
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

            <div class="mp-ai-mode-row" style="margin-top:12px">
              <span class="mp-ai-mode-lbl"><b>내 시작 자리</b> <small style="color:var(--text-sub);font-weight:500">(동1국 시작풍)</small></span>
              <div class="mp-seg-group" id="opt-start-seat-seg">
                ${(
                  [
                    ['random', '랜덤'],
                    ['0', '동가 (東)'],
                    ['1', '남가 (南)'],
                    ['2', '서가 (西)'],
                    ['3', '북가 (北)'],
                  ] as Array<[string, string]>
                )
                  .map(([val, lbl]) => {
                    const active = String(prefs.humanStartSeat) === val;
                    return `<button type="button" class="mp-seg-btn ${active ? 'is-active' : ''}" data-start-seat="${val}">${lbl}</button>`;
                  })
                  .join('')}
              </div>
            </div>

            <div class="mp-form-row" style="margin-top:12px">
              <label>내 닉네임
                <input id="lobby-name" class="mp-input" maxlength="16" value="${esc(prefs.playerName)}" />
              </label>
              <label>내 캐릭터 보이스
                <div class="mp-voice-preview-row">
                  <select id="lobby-human-voice" class="mp-select">${buildVoiceOptionsHtml(prefs.humanVoiceId)}</select>
                  <button type="button" class="mp-btn mp-btn-sm mp-voice-preview-btn" id="lobby-human-voice-preview" title="선택한 캐릭터 보이스 미리 듣기 (누를 때마다 화료·퐁·치·깡·보화 순환)">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>
                    <span>미리 듣기</span>
                  </button>
                </div>
              </label>
            </div>

            ${renderProfileIconPickerHtml({
              idPrefix: 'lobby-avatar',
              selectedIconId: prefs.humanAvatarIconId || '',
              voiceId: prefs.humanVoiceId,
              compact: true,
            })}

            <div class="mp-toss-assist">
              <div class="mta-head">
                <span class="mta-title">플레이 환경 · 실시간 AI 어시스트</span>
                <span class="mta-sub">필요한 기능만 가볍게 켜고 끌 수 있어요</span>
              </div>

              <div class="mta-seg-cards">
                <div class="mta-seg-card">
                  <div class="mta-seg-meta">
                    <strong>실시간 AI 가이드</strong>
                    <span>대국 중 딥러닝 추천 표시 시점</span>
                  </div>
                  <div class="mp-toss-seg" id="opt-ai-mode-seg">
                    <button type="button" class="mp-seg-btn ${prefs.aiCoachMode === 'off' ? 'is-active' : ''}" data-ai-mode="off">OFF</button>
                    <button type="button" class="mp-seg-btn ${prefs.aiCoachMode === 'after' ? 'is-active' : ''}" data-ai-mode="after">버린 직후</button>
                    <button type="button" class="mp-seg-btn ${prefs.aiCoachMode === 'always' ? 'is-active' : ''}" data-ai-mode="always">항상 보기</button>
                  </div>
                </div>

                <div class="mta-seg-card">
                  <div class="mta-seg-meta">
                    <strong>타패 방식</strong>
                    <span>기본 · PC 원클릭 / 모바일 투탭</span>
                  </div>
                  <div class="mp-toss-seg" id="opt-discard-mode-seg">
                    <button type="button" class="mp-seg-btn ${prefs.oneClickDiscard ? 'is-active' : ''}" data-discard-mode="one">원클릭</button>
                    <button type="button" class="mp-seg-btn ${!prefs.oneClickDiscard ? 'is-active' : ''}" data-discard-mode="two">투클릭 · 투탭</button>
                  </div>
                </div>

                <div class="mta-seg-card">
                  <div class="mta-seg-meta">
                    <strong>인게임 레이아웃</strong>
                    <span>AI 패널 고정 또는 넓은 전체 화면</span>
                  </div>
                  <div class="mp-toss-seg" id="opt-ui-layout-seg">
                    <button type="button" class="mp-seg-btn ${prefs.tableUiLayout === 'sidebar' ? 'is-active' : ''}" data-ui-layout="sidebar" title="오른쪽 패널에 AI 선택지 · 설정을 깔끔하게 배치">우측 패널</button>
                    <button type="button" class="mp-seg-btn ${prefs.tableUiLayout === 'overlay' ? 'is-active' : ''}" data-ui-layout="overlay" title="탁자를 화면 전체로 넓게 보고 설정은 상단 팝오버로 열기">전체 화면</button>
                  </div>
                </div>
              </div>

              <div class="mta-group-grid">
                <div class="mta-group">
                  <div class="mta-group-lbl">정보 · AI 어시스트</div>
                  <div class="mta-switch-list">
                    <label class="mta-switch-row">
                      <span class="mta-sw-copy">
                        <b>대기패 · 바닥 동일패 안내</b>
                        <small>남은 매수 · 쯔모·론 점수</small>
                      </span>
                      <span class="mta-sw-pill"><input type="checkbox" id="opt-tenpai-assist" ${prefs.showTenpaiAssist ? 'checked' : ''} /><i></i></span>
                    </label>
                    <label class="mta-switch-row">
                      <span class="mta-sw-copy">
                        <b>방총률 · 위험도 막대</b>
                        <small>손패 아래 8점 론 위험 표시</small>
                      </span>
                      <span class="mta-sw-pill"><input type="checkbox" id="opt-dealin-bar" ${prefs.showDealInBar ? 'checked' : ''} /><i></i></span>
                    </label>
                    <label class="mta-switch-row">
                      <span class="mta-sw-copy">
                        <b>목표 역 로드맵</b>
                        <small>가까운 8점+ 역 경로 안내</small>
                      </span>
                      <span class="mta-sw-pill"><input type="checkbox" id="opt-yaku-roadmap" ${prefs.showYakuRoadmap ? 'checked' : ''} /><i></i></span>
                    </label>
                    <label class="mta-switch-row">
                      <span class="mta-sw-copy">
                        <b>쯔모기리 · 테다시 구분</b>
                        <small>버림패 음영으로 구분</small>
                      </span>
                      <span class="mta-sw-pill"><input type="checkbox" id="opt-tsumogiri" ${prefs.showTsumogiri ? 'checked' : ''} /><i></i></span>
                    </label>
                  </div>
                </div>

                <div class="mta-group">
                  <div class="mta-group-lbl">편의 조작 · 자동화</div>
                  <div class="mta-switch-list">
                    <label class="mta-switch-row">
                      <span class="mta-sw-copy">
                        <b>손패 자동 정리</b>
                        <small>끄면 드래그로 직접 리패</small>
                      </span>
                      <span class="mta-sw-pill"><input type="checkbox" id="opt-auto-sort" ${prefs.autoSort ? 'checked' : ''} /><i></i></span>
                    </label>
                    <label class="mta-switch-row">
                      <span class="mta-sw-copy">
                        <b>우클릭 쯔모기리 · 패스</b>
                        <small>우클릭으로 즉시 진행</small>
                      </span>
                      <span class="mta-sw-pill"><input type="checkbox" id="opt-right-click" ${prefs.rightClickPass ? 'checked' : ''} /><i></i></span>
                    </label>
                    <label class="mta-switch-row">
                      <span class="mta-sw-copy">
                        <b>더블탭 쯔모기리 · 패스</b>
                        <small>탁자 빈 곳 두 번 눌러 진행</small>
                      </span>
                      <span class="mta-sw-pill"><input type="checkbox" id="opt-double-tap" ${prefs.doubleTapPass ? 'checked' : ''} /><i></i></span>
                    </label>
                    <label class="mta-switch-row">
                      <span class="mta-sw-copy">
                        <b>자동 보화</b>
                        <small>화패 들어오면 즉시 교체</small>
                      </span>
                      <span class="mta-sw-pill"><input type="checkbox" id="opt-auto-flower" ${prefs.autoFlowerForHuman ? 'checked' : ''} /><i></i></span>
                    </label>
                    <label class="mta-switch-row">
                      <span class="mta-sw-copy">
                        <b>자동 화료</b>
                        <small>8점 이상 화료 가능 시 선언</small>
                      </span>
                      <span class="mta-sw-pill"><input type="checkbox" id="opt-auto-hu" ${prefs.autoHuForHuman ? 'checked' : ''} /><i></i></span>
                    </label>
                  </div>
                </div>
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

            <div class="mp-coach-pick-box ${prefs.aiCoachMode === 'off' ? 'is-disabled' : ''}" style="margin-top:12px">
              <div class="sp-head">
                <span class="sp-label">실시간 AI 코치 <small style="color:var(--text-sub);font-weight:500">· 딥러닝 전용</small></span>
                <span class="mp-sub" style="font-size:11px">마우스를 올리면 설명이 바로 나와요</span>
              </div>
              <div class="toss-tier-groups" id="opt-coach-pills">
                ${buildGroupedModelChipsHtml(coachId, { coachOnly: true, disabled: prefs.aiCoachMode === 'off' })}
              </div>
              <div class="sp-live-info" id="opt-coach-live-info" data-selected-mid="${esc(coachId)}" style="--info-col:${getModelBrief(coachId).color}">
                ${renderLiveInfoHtml(coachId)}
              </div>
              <span class="mp-sub" style="display:block;margin-top:6px;font-size:11px">초급·중급 연습 봇은 실시간 코칭·복기에 사용할 수 없어요.</span>
            </div>

            <div class="mp-appearance-section" id="lobby-sec-style">
              <div class="mp-assist-title">탁자 스타일 · 2D/3D 시점</div>
              ${renderAppearanceControlsHtml(appearancePrefs, { include3dToggle: true })}
            </div>

            <div class="mp-audio-section">
              ${renderAudioMixerHtml('lobby', audioMixerOpen)}
            </div>
          </section>

          <section class="mp-panel" id="lobby-sec-opponents">
            <div class="mp-panel-head mp-opp-head">
              <div>
                <h3>2. 대국할 AI 상대 고르기</h3>
                <span class="mp-sub">하가·대면·상가 순서로 배치돼요 · 마우스를 올리면 모델 설명이 바로 나와요</span>
              </div>
              <div class="mp-opp-tools">
                <button type="button" class="mp-btn mp-btn-sm mp-bench-open-btn" id="lobby-open-benchmark" title="상위 5종 100,160국 정밀 평가 및 9종 통합 실측 서열·상성 매트릭스 보기">${SVG_CHART} <span>10만국 실측 데이터</span></button>
                <button type="button" class="mp-btn mp-btn-sm" id="lobby-shuffle-seats" title="선택한 3명의 AI를 하가·대면·상가에 랜덤 재배치">${SVG_SHUFFLE} <span>자리 셔플</span></button>
                <button type="button" class="mp-btn mp-btn-sm" id="lobby-random-pick" title="아래 필터 조건에 맞는 AI 3명을 랜덤으로 조합 (기본: 연습 봇 제외)">${SVG_DICE} <span>랜덤 3인</span></button>
                <button type="button" class="mp-btn mp-btn-sm ${prefs.shuffleSeatsOnStart ? 'is-on' : ''}" id="lobby-auto-shuffle-toggle" title="대국 시작을 누를 때마다 3명의 좌석을 자동으로 랜덤 배치">${SVG_REPEAT} <span>시작 시 셔플 ${prefs.shuffleSeatsOnStart ? 'ON' : 'OFF'}</span></button>
              </div>
            </div>

            <div class="mp-rand-filter-bar" aria-label="랜덤 3인 필터">
              <div class="rfb-head">
                <span class="rfb-title">랜덤 3인 필터</span>
                <span class="rfb-note">${
                  includesPracticeInRandom
                    ? '연습 봇 포함 선택 중'
                    : '기본: 연습 봇 제외 · 고급 이상 딥러닝 AI만'
                } · 후보 <b>${randomCandidates.length}종</b></span>
              </div>
              <div class="rfb-chips">
                ${(
                  [
                    ['최상급', '최상급', '#ef4444'],
                    ['고급', '고급', '#8b5cf6'],
                    ['중급', '중급 · 연습', '#3b82f6'],
                    ['초급', '초급 · 연습', '#10b981'],
                  ] as Array<[RandomPickTier, string, string]>
                )
                  .map(([tier, label, color]) => {
                    const active = prefs.randomPickTiers.includes(tier);
                    return `<button type="button" class="rfb-chip ${active ? 'is-active' : ''}" data-rand-tier="${tier}" style="--rfb-col:${color}"><span class="tc-dot" aria-hidden="true"></span>${label}</button>`;
                  })
                  .join('')}
                <button type="button" class="rfb-chip rfb-chip-installed ${prefs.randomPickInstalledOnly ? 'is-active' : ''}" id="lobby-rand-installed-only" title="이미 기기에 설치된 모델만 랜덤 후보에 포함">설치된 AI만</button>
              </div>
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
                  const mb = getModelBrief(mid);
                  return `
                  <div class="mp-seat-pick-card" style="--seat-tier:${mb.color}">
                    <div class="sp-head">
                      <div class="sp-seat-title">
                        <span class="sp-label">${label}</span>
                        <span class="sp-cur-chip" style="--chip-col:${mb.color}"><span class="tc-dot"></span>${esc(mb.shortName)}</span>
                      </div>
                      <div class="sp-badges">
                        <div class="mp-voice-preview-row is-compact">
                          <select class="mp-select sp-voice-pill" data-seat="${idx}" title="캐릭터 보이스">
                            ${buildVoiceOptionsHtml(prefs.seatVoices[idx])}
                          </select>
                          <button type="button" class="mp-btn mp-btn-xs mp-voice-preview-btn is-compact" data-seat-voice-preview="${idx}" title="이 좌석 캐릭터 보이스 미리 듣기" aria-label="이 좌석 보이스 미리 듣기">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>
                          </button>
                        </div>
                      </div>
                    </div>
                    <div class="toss-tier-groups" data-seat-groups="${idx}">
                      ${buildGroupedModelChipsHtml(mid, { seatIdx: idx })}
                    </div>
                    <div class="sp-live-info" id="seat-live-info-${idx}" data-selected-mid="${esc(mid)}" style="--info-col:${mb.color}">
                      ${renderLiveInfoHtml(mid)}
                    </div>
                  </div>`;
                })
                .join('')}
            </div>
          </section>
        </div>

        <section class="mp-netplay-teaser is-live">
          <div>
            <span class="mp-pill">시즌 0 · 온라인 대전 오픈</span>
            <h4>단위전 · 대회전 · 우인전 · 관전</h4>
            <p class="mp-sub">레이팅 기반 단일 매칭, 친구 초대 방 만들기, 빈자리 AI 채우기, 번개맨 자동화료 보호 및 대국 후 온디바이스 AI 패보 복기까지!</p>
          </div>
          <button type="button" class="mp-btn mp-btn-primary" id="lobby-go-online-btn">온라인 로비 입장 ▶</button>
        </section>

        <div class="mp-lobby-fab-dock" id="lobby-fab-dock" aria-label="빠른 이동 및 대국 시작">
          ${fabAiSummaryHtml}
          <div class="mp-lfab-bar">
            <button type="button" class="mp-lfab-btn is-jump" id="lobby-fab-jump-opp" title="2. 대국할 AI 상대 고르기로 이동">2. AI 상대</button>
            <button type="button" class="mp-lfab-btn is-top" id="lobby-fab-top" title="맨 위로 올리기" aria-label="맨 위로">↑</button>
            <button type="button" class="mp-lfab-start" id="lobby-fab-start-btn">${fabStartLabel}</button>
          </div>
        </div>
      </div>
      ${renderDownloadModalHtml(missingIds, installedNeuralCount)}
    `;

    const scrollToSection = (id: string) => {
      const target = container.querySelector<HTMLElement>(`#${id}`);
      if (!target) return;
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };

    container.querySelectorAll<HTMLButtonElement>('[data-lobby-jump]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetId = btn.dataset.lobbyJump;
        if (!targetId) return;
        container.querySelectorAll<HTMLButtonElement>('[data-lobby-jump]').forEach((b) =>
          b.classList.toggle('is-active', b === btn),
        );
        scrollToSection(targetId);
      });
    });

    container.querySelector('#lobby-fab-jump-opp')?.addEventListener('click', () => {
      scrollToSection('lobby-sec-opponents');
    });
    container.querySelector('#lobby-fab-ai-opp')?.addEventListener('click', () => {
      scrollToSection('lobby-sec-opponents');
    });
    container.querySelector('#lobby-fab-ai-coach')?.addEventListener('click', () => {
      const target = container.querySelector<HTMLElement>('.mp-coach-pick-box') ?? container.querySelector<HTMLElement>('#lobby-sec-env');
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });

    container.querySelector('#lobby-fab-top')?.addEventListener('click', () => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });

    container.querySelector('#lobby-fab-start-btn')?.addEventListener('click', () => {
      container.querySelector<HTMLButtonElement>('#lobby-start-btn')?.click();
    });

    container.querySelector('#lobby-go-online-btn')?.addEventListener('click', () => {
      onGoOnline?.();
    });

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
        if (pr.recommendedCoachId && isCoachAndReviewAllowedModelId(pr.recommendedCoachId)) {
          prefs.coachModelId = pr.recommendedCoachId;
        }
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
    const lobbyAvatarPicker = bindProfileIconPicker(container, 'lobby-avatar', {
      getVoiceId: () => prefs.humanVoiceId,
      onPick: (iconId, resolvedUrl) => {
        prefs.humanAvatarIconId = iconId;
        saveLobbyPrefs(prefs);
        const heroAv = container.querySelector<HTMLImageElement>('#lobby-hero-avatar');
        if (heroAv) heroAv.src = resolvedUrl;
      },
    });
    const triggerVoiceBtnFeedback = (btn: HTMLButtonElement | null, voiceId: string, showLabelText: boolean) => {
      const sample = playAudio.playVoicePreview(voiceId);
      if (!btn) return;
      btn.classList.remove('is-playing');
      void btn.offsetWidth;
      btn.classList.add('is-playing');
      const span = showLabelText ? btn.querySelector('span') : null;
      if (span) span.textContent = sample.label;
      const prevTimer = Number(btn.dataset.pvTimer || '0');
      if (prevTimer) clearTimeout(prevTimer);
      const tid = window.setTimeout(() => {
        btn.classList.remove('is-playing');
        if (span) span.textContent = '미리 듣기';
      }, 950);
      btn.dataset.pvTimer = String(tid);
    };

    container.querySelector<HTMLSelectElement>('#lobby-human-voice')?.addEventListener('change', (e) => {
      prefs.humanVoiceId = (e.target as HTMLSelectElement).value;
      saveLobbyPrefs(prefs);
      lobbyAvatarPicker.syncVoice(prefs.humanVoiceId);
      triggerVoiceBtnFeedback(
        container.querySelector<HTMLButtonElement>('#lobby-human-voice-preview'),
        prefs.humanVoiceId,
        true,
      );
    });
    container.querySelector<HTMLButtonElement>('#lobby-human-voice-preview')?.addEventListener('click', (e) => {
      triggerVoiceBtnFeedback(e.currentTarget as HTMLButtonElement, prefs.humanVoiceId, true);
    });
    container.querySelectorAll<HTMLButtonElement>('[data-ai-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        prefs.aiCoachMode = btn.dataset.aiMode as LiveAiCoachMode;
        prefs.aiCoachModeExplicit = true;
        if (prefs.aiCoachMode !== 'off' && !isCoachAndReviewAllowedModelId(prefs.coachModelId)) {
          prefs.coachModelId = getPreferredInstalledNeuralId() ?? DEFAULT_COACH_MODEL_ID;
        }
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
    container.querySelectorAll<HTMLButtonElement>('[data-discard-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        prefs.oneClickDiscard = btn.dataset.discardMode === 'one';
        prefs.oneClickDiscardExplicit = true;
        saveLobbyPrefs(prefs);
        render();
      });
    });
    container.querySelectorAll<HTMLButtonElement>('[data-ui-layout]').forEach((btn) => {
      btn.addEventListener('click', () => {
        prefs.tableUiLayout = btn.dataset.uiLayout === 'overlay' ? 'overlay' : 'sidebar';
        prefs.tableUiLayoutExplicit = true;
        saveLobbyPrefs(prefs);
        render();
      });
    });
    container.querySelector('#lobby-resume-btn')?.addEventListener('click', () => {
      onResumeSavedMatch?.();
    });
    container.querySelector('#lobby-discard-resume-btn')?.addEventListener('click', () => {
      clearActiveMatchCheckpoint();
      render();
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
    const bindLiveHoverPreview = (groupContainer: Element | null, infoEl: HTMLElement | null) => {
      if (!groupContainer || !infoEl) return;
      const reset = () => {
        const selId = infoEl.dataset.selectedMid;
        if (!selId) return;
        infoEl.style.setProperty('--info-col', getModelBrief(selId).color);
        infoEl.innerHTML = renderLiveInfoHtml(selId, false);
        infoEl.classList.remove('is-hovering');
      };
      groupContainer.querySelectorAll<HTMLButtonElement>('[data-hover-mid]').forEach((btn) => {
        const showHover = () => {
          const mid = btn.dataset.hoverMid;
          if (!mid) return;
          const isOther = mid !== infoEl.dataset.selectedMid;
          infoEl.style.setProperty('--info-col', getModelBrief(mid).color);
          infoEl.innerHTML = renderLiveInfoHtml(mid, isOther);
          infoEl.classList.toggle('is-hovering', isOther);
        };
        btn.addEventListener('mouseenter', showHover);
        btn.addEventListener('focus', showHover);
      });
      groupContainer.addEventListener('mouseleave', reset);
    };

    bindLiveHoverPreview(
      container.querySelector('#opt-coach-pills'),
      container.querySelector<HTMLElement>('#opt-coach-live-info'),
    );
    [0, 1, 2].forEach((sIdx) => {
      bindLiveHoverPreview(
        container.querySelector(`[data-seat-groups="${sIdx}"]`),
        container.querySelector<HTMLElement>(`#seat-live-info-${sIdx}`),
      );
    });

    // Delegated click for "상세 설명" buttons inside live seat/coach info cards (`.sp-live-info`)
    container.querySelectorAll<HTMLElement>('.sp-live-info, .seat-live-info').forEach((box) => {
      box.addEventListener('click', (ev) => {
        const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-open-model-detail]');
        if (!btn) return;
        ev.stopPropagation();
        const mid = btn.dataset.openModelDetail;
        if (mid) openModelDetailModal(mid);
      });
    });

    container.querySelector('#lobby-open-benchmark')?.addEventListener('click', () => {
      openBenchmarkReportModal('standings');
    });

    container.querySelectorAll<HTMLButtonElement>('[data-coach-pill]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.coachPill ?? '';
        prefs.coachModelId = isCoachAndReviewAllowedModelId(next) ? next : DEFAULT_COACH_MODEL_ID;
        prefs.coachModelExplicit = true;
        saveLobbyPrefs(prefs);
        render();
      });
    });

    container.querySelectorAll<HTMLButtonElement>('[data-seat-pill]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.seatPill);
        const mid = btn.dataset.modelId;
        if (!Number.isNaN(idx) && mid) {
          prefs.seatModels[idx] = mid;
          saveLobbyPrefs(prefs);
          render();
        }
      });
    });
    container.querySelectorAll<HTMLSelectElement>('.sp-voice-pill').forEach((sel) => {
      sel.addEventListener('change', () => {
        const idx = Number(sel.dataset.seat);
        prefs.seatVoices[idx] = sel.value;
        saveLobbyPrefs(prefs);
        const btn = container.querySelector<HTMLButtonElement>(`[data-seat-voice-preview="${idx}"]`);
        triggerVoiceBtnFeedback(btn, sel.value, false);
      });
    });
    container.querySelectorAll<HTMLButtonElement>('[data-seat-voice-preview]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.seatVoicePreview);
        const vid = prefs.seatVoices[idx] || 'zundamon';
        triggerVoiceBtnFeedback(btn, vid, false);
      });
    });

    container.querySelectorAll<HTMLButtonElement>('[data-start-seat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const raw = btn.dataset.startSeat;
        prefs.humanStartSeat =
          raw === '0' || raw === '1' || raw === '2' || raw === '3'
            ? (Number(raw) as 0 | 1 | 2 | 3)
            : 'random';
        saveLobbyPrefs(prefs);
        render();
      });
    });

    container.querySelectorAll<HTMLButtonElement>('[data-rand-tier]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tier = btn.dataset.randTier as RandomPickTier | undefined;
        if (!tier || !ALL_RANDOM_TIERS.includes(tier)) return;
        const exists = prefs.randomPickTiers.includes(tier);
        if (exists) {
          if (prefs.randomPickTiers.length <= 1) return; // keep at least 1 tier selected
          prefs.randomPickTiers = prefs.randomPickTiers.filter((t) => t !== tier);
        } else {
          prefs.randomPickTiers = [...prefs.randomPickTiers, tier];
        }
        saveLobbyPrefs(prefs);
        render();
      });
    });

    container.querySelector('#lobby-rand-installed-only')?.addEventListener('click', () => {
      prefs.randomPickInstalledOnly = !prefs.randomPickInstalledOnly;
      saveLobbyPrefs(prefs);
      render();
    });

    container.querySelector('#lobby-shuffle-seats')?.addEventListener('click', () => {
      const sh = shuffleThreePairs(prefs.seatModels, prefs.seatVoices, true);
      prefs.seatModels = sh.models;
      prefs.seatVoices = sh.voices;
      saveLobbyPrefs(prefs);
      render();
    });
    container.querySelector('#lobby-random-pick')?.addEventListener('click', () => {
      const filtered = getRandomCandidateIds();
      // Fallback to all neural models if `설치된 AI만` yielded 0 candidates
      const pool =
        filtered.length > 0
          ? [...filtered]
          : statuses.filter((s) => isNeuralCatalogEntry(s.entry)).map((s) => s.entry.id);
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      if (pool.length >= 3) {
        prefs.seatModels = [pool[0], pool[1], pool[2]];
      } else if (pool.length > 0) {
        prefs.seatModels = [pool[0], pool[1 % pool.length], pool[2 % pool.length]];
      }
      const vPool = CHARACTER_VOICES.map((v) => v.id).filter((id) => id !== prefs.humanVoiceId);
      for (let i = vPool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [vPool[i], vPool[j]] = [vPool[j], vPool[i]];
      }
      if (vPool.length >= 3) {
        prefs.seatVoices = [vPool[0], vPool[1], vPool[2]];
      }
      saveLobbyPrefs(prefs);
      render();
    });
    container.querySelector('#lobby-auto-shuffle-toggle')?.addEventListener('click', () => {
      prefs.shuffleSeatsOnStart = !prefs.shuffleSeatsOnStart;
      saveLobbyPrefs(prefs);
      render();
    });

    container.querySelector('#lobby-models-btn')?.addEventListener('click', onGoModels);
    container.querySelector('#lobby-install-ai-btn')?.addEventListener('click', onGoModels);
    container.querySelector('#lobby-quick-dl-btn')?.addEventListener('click', () => {
      void downloadModelsSequentially([DEFAULT_COACH_MODEL_ID], {
        assignQuickModelId: DEFAULT_COACH_MODEL_ID,
        autoStartAfter: false,
      });
    });
    container.querySelector('#lobby-all-dl-btn')?.addEventListener('click', () => {
      const ids = getMissingRequiredModelIds();
      if (ids.length > 0) {
        void downloadModelsSequentially(ids, { autoStartAfter: false });
      }
    });

    bindAppearanceControls(container, appearancePrefs, () => render());
    bindAudioMixerEvents(container, {
      previewVoiceId: prefs.humanVoiceId,
      onToggleOpen: (open) => {
        audioMixerOpen = open;
      },
    });

    container.querySelector('#lobby-start-btn')?.addEventListener('click', () => {
      const missingNow = getMissingRequiredModelIds();
      if (missingNow.length > 0) {
        downloadErrorText = '';
        downloadModalOpen = true;
        render();
        return;
      }
      launchMatchNow();
    });

    // Mandatory Download Modal wiring
    container.querySelector('#dl-modal-close')?.addEventListener('click', () => {
      if (downloading) return;
      downloadModalOpen = false;
      render();
    });
    container.querySelector('#dl-modal-overlay')?.addEventListener('click', (e) => {
      if (downloading) return;
      if ((e.target as HTMLElement)?.id === 'dl-modal-overlay') {
        downloadModalOpen = false;
        render();
      }
    });
    container.querySelector('#dl-modal-all-btn')?.addEventListener('click', () => {
      const ids = getMissingRequiredModelIds();
      void downloadModelsSequentially(ids, { autoStartAfter: true });
    });
    container.querySelector('#dl-modal-quick-btn')?.addEventListener('click', () => {
      void downloadModelsSequentially([DEFAULT_COACH_MODEL_ID], {
        assignQuickModelId: DEFAULT_COACH_MODEL_ID,
        autoStartAfter: true,
      });
    });
    container.querySelector('#dl-modal-use-installed-btn')?.addEventListener('click', () => {
      const fallbackId = getPreferredInstalledNeuralId();
      if (!fallbackId) return;
      prefs.seatModels = prefs.seatModels.map((sid) => {
        const st = statusMap.get(sid);
        if (st && isNeuralCatalogEntry(st.entry) && !st.ready) return fallbackId;
        return sid;
      }) as [string, string, string];
      if (prefs.aiCoachMode !== 'off') {
        const cSt = prefs.coachModelId ? statusMap.get(prefs.coachModelId) : undefined;
        if (!prefs.coachModelId || !isCoachAndReviewAllowedModelId(prefs.coachModelId) || (cSt && !cSt.ready)) {
          prefs.coachModelId = fallbackId;
        }
      }
      saveLobbyPrefs(prefs);
      downloadModalOpen = false;
      launchMatchNow();
    });
    container.querySelector('#dl-modal-vault-btn')?.addEventListener('click', () => {
      if (downloading) return;
      downloadModalOpen = false;
      onGoModels();
    });
  };

  render();
}
