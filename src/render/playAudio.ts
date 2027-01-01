/**
 * Audio & Character Voice Manager for 작연(雀宴 · Mahjong Party).
 * Combines:
 *  - All 4 MCR-Masters-Unity character voice packs (`zundamon`, `kasukabe_tsumugi`, `shikoku_metan`, `meimei_himari`)
 *    plus 81-yaku Hu settlement voice callouts
 *  - paipu-review's full multi-channel audio mixer:
 *      Master volume/mute, SFX volume/mute, Voice volume/mute,
 *      per-channel enable/volume/preview for:
 *        - 타패 소리 (`tile`)
 *        - 후로 · 화료 알림음 (`callPrompt` + tactile pass click)
 *        - 화료 · 유국 연출음 (`horaImpact` + ryukyoku mat sweep)
 *        - AI 일치 정답음 (`coachMatch`, ascending combo crystal chime, off by default)
 *        - AI 악수 효과음 (`coachBlunder`, subtle descending deflate SFX)
 *        - 역 이름 음성 읽기 (`playYakuCallouts`)
 */

import { YAKU_INFO_MAP, Yaku } from '../mcr/yakuCatalog.ts';

export const CHARACTER_VOICES = [
  { id: 'zundamon', label: '즌다몬' },
  { id: 'kasukabe_tsumugi', label: '츠무기' },
  { id: 'shikoku_metan', label: '메탄' },
  { id: 'meimei_himari', label: '히마리' },
] as const;

export type ActionVoiceKind = 'flower' | 'chi' | 'pon' | 'kan' | 'hu' | 'draw';

const ACTION_VOICE_INDEX: Record<ActionVoiceKind, string> = {
  flower: '000',
  chi: '001',
  pon: '002',
  kan: '003',
  hu: '004',
  draw: '005',
};

const AUDIO_PREF_KEY = 'mahjong_party_audio_prefs_v2';
const LEGACY_AUDIO_PREF_KEY = 'mahjong_party_audio_prefs';

export interface PlayAudioChannelPrefs {
  tileEnabled: boolean;
  tileVolume: number;
  callPromptEnabled: boolean;
  callPromptVolume: number;
  horaImpactEnabled: boolean;
  horaImpactVolume: number;
  coachMatchEnabled: boolean;
  coachMatchVolume: number;
  coachBlunderEnabled: boolean;
  coachBlunderVolume: number;
  playYakuCallouts: boolean;
}

export interface AudioPrefs {
  muted: boolean; // master muted
  masterVolume: number;
  sfxMuted: boolean;
  sfxVolume: number;
  voiceMuted: boolean;
  voiceVolume: number;
  playYakuCallouts: boolean;
  channels: PlayAudioChannelPrefs;
}

const DEFAULT_CHANNELS: PlayAudioChannelPrefs = {
  tileEnabled: true,
  tileVolume: 1.0,
  callPromptEnabled: true,
  callPromptVolume: 0.9,
  horaImpactEnabled: true,
  horaImpactVolume: 0.9,
  coachMatchEnabled: false, // Off by default (combo crystal chime when enabled)
  coachMatchVolume: 0.75,
  coachBlunderEnabled: true,
  coachBlunderVolume: 0.85,
  playYakuCallouts: true,
};

function clamp01(v: unknown, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.max(0, Math.min(1, n)) * 100) / 100;
}

class McrAudioManager {
  private masterVolume = 1.0;
  private masterMuted = false;
  private sfxVolume = 0.82;
  private sfxMuted = false;
  private voiceVolume = 0.85;
  private voiceMuted = false;
  private channels: PlayAudioChannelPrefs = { ...DEFAULT_CHANNELS };

  private audioCtx: AudioContext | null = null;
  private bufferCache = new Map<string, AudioBuffer>();
  private loadingUrls = new Map<string, Promise<AudioBuffer | null>>();
  private yakuSeqToken = 0;
  private activeYakuSource: AudioBufferSourceNode | null = null;
  private activePreviewSource: AudioBufferSourceNode | null = null;
  private voicePreviewCursor = new Map<string, number>();

  constructor() {
    this.loadPrefs();
  }

  private loadPrefs(): void {
    try {
      const raw = localStorage.getItem(AUDIO_PREF_KEY);
      if (raw) {
        const p = JSON.parse(raw) as Partial<AudioPrefs>;
        this.masterMuted = Boolean(p.muted);
        this.masterVolume = clamp01(p.masterVolume, 1.0);
        this.sfxMuted = Boolean(p.sfxMuted);
        this.sfxVolume = clamp01(p.sfxVolume, 0.82);
        this.voiceMuted = Boolean(p.voiceMuted);
        this.voiceVolume = clamp01(p.voiceVolume, 0.85);
        if (p.channels && typeof p.channels === 'object') {
          const c = p.channels;
          this.channels = {
            tileEnabled: typeof c.tileEnabled === 'boolean' ? c.tileEnabled : DEFAULT_CHANNELS.tileEnabled,
            tileVolume: clamp01(c.tileVolume, DEFAULT_CHANNELS.tileVolume),
            callPromptEnabled: typeof c.callPromptEnabled === 'boolean' ? c.callPromptEnabled : DEFAULT_CHANNELS.callPromptEnabled,
            callPromptVolume: clamp01(c.callPromptVolume, DEFAULT_CHANNELS.callPromptVolume),
            horaImpactEnabled: typeof c.horaImpactEnabled === 'boolean' ? c.horaImpactEnabled : DEFAULT_CHANNELS.horaImpactEnabled,
            horaImpactVolume: clamp01(c.horaImpactVolume, DEFAULT_CHANNELS.horaImpactVolume),
            coachMatchEnabled: typeof c.coachMatchEnabled === 'boolean' ? c.coachMatchEnabled : DEFAULT_CHANNELS.coachMatchEnabled,
            coachMatchVolume: clamp01(c.coachMatchVolume, DEFAULT_CHANNELS.coachMatchVolume),
            coachBlunderEnabled: typeof c.coachBlunderEnabled === 'boolean' ? c.coachBlunderEnabled : DEFAULT_CHANNELS.coachBlunderEnabled,
            coachBlunderVolume: clamp01(c.coachBlunderVolume, DEFAULT_CHANNELS.coachBlunderVolume),
            playYakuCallouts: typeof c.playYakuCallouts === 'boolean' ? c.playYakuCallouts : DEFAULT_CHANNELS.playYakuCallouts,
          };
        }
        return;
      }
      const legacyRaw = localStorage.getItem(LEGACY_AUDIO_PREF_KEY);
      if (legacyRaw) {
        const lp = JSON.parse(legacyRaw) as { muted?: boolean; sfxVolume?: number; voiceVolume?: number; playYakuCallouts?: boolean };
        this.masterMuted = Boolean(lp.muted);
        this.sfxVolume = clamp01(lp.sfxVolume, 0.82);
        this.voiceVolume = clamp01(lp.voiceVolume, 0.85);
        if (typeof lp.playYakuCallouts === 'boolean') this.channels.playYakuCallouts = lp.playYakuCallouts;
      }
    } catch {
      // ignore
    }
  }

  private persist(): void {
    try {
      localStorage.setItem(AUDIO_PREF_KEY, JSON.stringify(this.getPrefs()));
    } catch {
      // ignore
    }
  }

  getPrefs(): AudioPrefs {
    return {
      muted: this.masterMuted,
      masterVolume: this.masterVolume,
      sfxMuted: this.sfxMuted,
      sfxVolume: this.sfxVolume,
      voiceMuted: this.voiceMuted,
      voiceVolume: this.voiceVolume,
      playYakuCallouts: this.channels.playYakuCallouts,
      channels: { ...this.channels },
    };
  }

  setPrefs(partial: Partial<AudioPrefs>): void {
    if (typeof partial.muted === 'boolean') this.masterMuted = partial.muted;
    if (typeof partial.masterVolume === 'number') this.masterVolume = clamp01(partial.masterVolume, this.masterVolume);
    if (typeof partial.sfxMuted === 'boolean') this.sfxMuted = partial.sfxMuted;
    if (typeof partial.sfxVolume === 'number') this.sfxVolume = clamp01(partial.sfxVolume, this.sfxVolume);
    if (typeof partial.voiceMuted === 'boolean') this.voiceMuted = partial.voiceMuted;
    if (typeof partial.voiceVolume === 'number') this.voiceVolume = clamp01(partial.voiceVolume, this.voiceVolume);
    if (typeof partial.playYakuCallouts === 'boolean') this.channels.playYakuCallouts = partial.playYakuCallouts;
    if (partial.channels) this.setChannelPrefs(partial.channels);
    this.persist();
  }

  getChannelPrefs(): PlayAudioChannelPrefs {
    return { ...this.channels };
  }

  setChannelPrefs(patch: Partial<PlayAudioChannelPrefs>): PlayAudioChannelPrefs {
    if (typeof patch.tileEnabled === 'boolean') this.channels.tileEnabled = patch.tileEnabled;
    if (typeof patch.tileVolume === 'number') this.channels.tileVolume = clamp01(patch.tileVolume, this.channels.tileVolume);
    if (typeof patch.callPromptEnabled === 'boolean') this.channels.callPromptEnabled = patch.callPromptEnabled;
    if (typeof patch.callPromptVolume === 'number') this.channels.callPromptVolume = clamp01(patch.callPromptVolume, this.channels.callPromptVolume);
    if (typeof patch.horaImpactEnabled === 'boolean') this.channels.horaImpactEnabled = patch.horaImpactEnabled;
    if (typeof patch.horaImpactVolume === 'number') this.channels.horaImpactVolume = clamp01(patch.horaImpactVolume, this.channels.horaImpactVolume);
    if (typeof patch.coachMatchEnabled === 'boolean') this.channels.coachMatchEnabled = patch.coachMatchEnabled;
    if (typeof patch.coachMatchVolume === 'number') this.channels.coachMatchVolume = clamp01(patch.coachMatchVolume, this.channels.coachMatchVolume);
    if (typeof patch.coachBlunderEnabled === 'boolean') this.channels.coachBlunderEnabled = patch.coachBlunderEnabled;
    if (typeof patch.coachBlunderVolume === 'number') this.channels.coachBlunderVolume = clamp01(patch.coachBlunderVolume, this.channels.coachBlunderVolume);
    if (typeof patch.playYakuCallouts === 'boolean') this.channels.playYakuCallouts = patch.playYakuCallouts;
    this.persist();
    return this.getChannelPrefs();
  }

  resetAllPrefs(): void {
    this.masterVolume = 1.0;
    this.masterMuted = false;
    this.sfxVolume = 0.82;
    this.sfxMuted = false;
    this.voiceVolume = 0.85;
    this.voiceMuted = false;
    this.channels = { ...DEFAULT_CHANNELS };
    this.persist();
  }

  getMasterVolume(): number { return this.masterVolume; }
  isMasterMuted(): boolean { return this.masterMuted; }
  setMasterVolume(v: number): void { this.masterVolume = clamp01(v, 1.0); this.persist(); }
  setMasterMuted(m: boolean): void { this.masterMuted = Boolean(m); this.persist(); }

  getSfxVolume(): number { return this.sfxVolume; }
  isSfxMuted(): boolean { return this.sfxMuted; }
  setSfxVolume(v: number): void { this.sfxVolume = clamp01(v, 0.82); this.persist(); }
  setSfxMuted(m: boolean): void { this.sfxMuted = Boolean(m); this.persist(); }

  getVoiceVolume(): number { return this.voiceVolume; }
  isVoiceMuted(): boolean { return this.voiceMuted; }
  setVoiceVolume(v: number): void { this.voiceVolume = clamp01(v, 0.85); this.persist(); }
  setVoiceMuted(m: boolean): void { this.voiceMuted = Boolean(m); this.persist(); }

  isAllMuted(): boolean {
    return this.masterMuted || this.masterVolume <= 0.001 || (this.sfxMuted && this.voiceMuted);
  }

  toggleAllMute(): boolean {
    if (this.isAllMuted()) {
      this.masterMuted = false;
      if (this.masterVolume <= 0.001) this.masterVolume = 0.85;
      if (this.sfxMuted && this.voiceMuted) {
        this.sfxMuted = false;
        this.voiceMuted = false;
      }
      this.persist();
      return false;
    }
    this.masterMuted = true;
    this.persist();
    return true;
  }

  private effectiveMaster(): number {
    return this.masterMuted ? 0 : this.masterVolume;
  }
  private effectiveSfx(): number {
    return this.effectiveMaster() * (this.sfxMuted ? 0 : this.sfxVolume);
  }
  private effectiveVoice(): number {
    return this.effectiveMaster() * (this.voiceMuted ? 0 : this.voiceVolume);
  }
  private previewSfxBase(): number {
    const m = this.masterMuted || this.masterVolume <= 0.001 ? 0.55 : this.masterVolume;
    const s = this.sfxMuted || this.sfxVolume <= 0.001 ? 0.55 : this.sfxVolume;
    return m * s;
  }
  private previewVoiceBase(): number {
    const m = this.masterMuted || this.masterVolume <= 0.001 ? 0.55 : this.masterVolume;
    const v = this.voiceMuted || this.voiceVolume <= 0.001 ? 0.55 : this.voiceVolume;
    return m * v;
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.audioCtx) {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (Ctx) this.audioCtx = new Ctx();
    }
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx;
  }

  private async fetchBuffer(url: string): Promise<AudioBuffer | null> {
    if (this.bufferCache.has(url)) return this.bufferCache.get(url)!;
    if (this.loadingUrls.has(url)) return this.loadingUrls.get(url)!;

    const ctx = this.ensureContext();
    if (!ctx) return null;

    const task = (async () => {
      try {
        const resp = await fetch(url);
        if (!resp.ok) return null;
        const arr = await resp.arrayBuffer();
        const decoded = await ctx.decodeAudioData(arr);
        this.bufferCache.set(url, decoded);
        return decoded;
      } catch {
        return null;
      } finally {
        this.loadingUrls.delete(url);
      }
    })();

    this.loadingUrls.set(url, task);
    return task;
  }

  private playBuffer(buf: AudioBuffer, volume: number): number {
    const ctx = this.ensureContext();
    if (!ctx || volume <= 0.001) return 0;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const gain = ctx.createGain();
    gain.gain.value = Math.max(0, Math.min(1.4, volume));
    src.connect(gain);
    gain.connect(ctx.destination);
    src.start(0);
    return buf.duration;
  }

  private playClackAt(
    ctx: AudioContext,
    master: GainNode,
    t: number,
    pitchMul: number,
    gainMul: number,
    opts?: { bpFreq?: number; bodyFreq?: number; subFreq?: number; noiseDecay?: number },
  ): void {
    const dur = 0.05;
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    const decay = opts?.noiseDecay ?? 0.008;
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * decay));
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = (opts?.bpFreq ?? 2750) * pitchMul;
    bp.Q.value = 2.3;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.85 * gainMul, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + dur);
    noise.connect(bp);
    bp.connect(ng);
    ng.connect(master);
    noise.start(t);

    const body = ctx.createOscillator();
    body.type = 'triangle';
    body.frequency.setValueAtTime((opts?.bodyFreq ?? 1120) * pitchMul, t);
    body.frequency.exponentialRampToValueAtTime((opts?.subFreq ?? 190) * pitchMul, t + 0.036);
    const bg = ctx.createGain();
    bg.gain.setValueAtTime(0.55 * gainMul, t);
    bg.gain.exponentialRampToValueAtTime(0.001, t + 0.042);
    body.connect(bg);
    bg.connect(master);
    body.start(t);
    body.stop(t + 0.048);
  }

  /** Crisp mahjong tile discard clack */
  playDiscard(forcePreview = false): void {
    if (!forcePreview && !this.channels.tileEnabled) return;
    const base = forcePreview ? this.previewSfxBase() : this.effectiveSfx();
    const vol = base * this.channels.tileVolume;
    if (vol <= 0.001) return;
    void this.fetchBuffer('/audio/discard.wav').then((buf) => {
      if (buf) {
        this.playBuffer(buf, vol * 0.85);
      } else {
        this.playSynthClick(620, 0.045, vol * 0.35);
      }
    });
  }

  /** Soft draw/select click */
  playDraw(): void {
    if (!this.channels.tileEnabled) return;
    const vol = this.effectiveSfx() * this.channels.tileVolume;
    if (vol <= 0.001) return;
    this.playSynthClick(880, 0.025, vol * 0.14);
  }

  /** Punchy tactile tile-slam ("팍!") SFX synced with Flower Replacement impact */
  playFlowerSlam(): void {
    if (!this.channels.tileEnabled) return;
    const vol = this.effectiveSfx() * this.channels.tileVolume;
    if (vol <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = vol;
    master.connect(ctx.destination);

    // Crisp ceramic slam + deep felt impact punch
    this.playClackAt(ctx, master, now, 1.06, 1.32, {
      bpFreq: 3180,
      bodyFreq: 1320,
      subFreq: 210,
      noiseDecay: 0.0075,
    });
    const thud = ctx.createOscillator();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(165, now);
    thud.frequency.exponentialRampToValueAtTime(48, now + 0.095);
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(0.45, now);
    tg.gain.exponentialRampToValueAtTime(0.001, now + 0.105);
    thud.connect(tg);
    tg.connect(master);
    thud.start(now);
    thud.stop(now + 0.115);

    // Also layer the recorded discard clack slightly louder for authentic tile body
    void this.fetchBuffer('/audio/discard.wav').then((buf) => {
      if (buf) this.playBuffer(buf, vol * 0.92);
    });
  }

  /** Two-note chime ("띠링") on Chi/Pon/Kan prompt, shimmering chord on Ron prompt (paipu-review exact) */
  playCallPrompt(isRon = false, forcePreview = false): void {
    if (!forcePreview && !this.channels.callPromptEnabled) return;
    const base = forcePreview ? this.previewSfxBase() : this.effectiveSfx();
    const vol = base * this.channels.callPromptVolume;
    if (vol <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = vol;
    master.connect(ctx.destination);

    const playBell = (freq: number, startOffset: number, dur: number, peakGain: number, type: OscillatorType = 'sine') => {
      const t = now + startOffset;
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(peakGain, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
      osc.connect(g);
      g.connect(master);
      osc.start(t);
      osc.stop(t + dur + 0.01);
    };

    if (isRon) {
      playBell(1567.98, 0.0, 0.22, 0.24, 'triangle');
      playBell(1975.53, 0.045, 0.24, 0.22, 'sine');
      playBell(2349.32, 0.09, 0.3, 0.26, 'sine');
    } else {
      playBell(1318.51, 0.0, 0.14, 0.2, 'sine');
      playBell(1760.0, 0.055, 0.2, 0.22, 'sine');
      playBell(2637.02, 0.055, 0.12, 0.07, 'triangle');
    }
  }

  /** Subtle tactile wood tap ("톡") when passing a call/ron prompt */
  playCallSkip(forcePreview = false): void {
    if (!forcePreview && !this.channels.callPromptEnabled) return;
    const base = forcePreview ? this.previewSfxBase() : this.effectiveSfx();
    const vol = base * this.channels.callPromptVolume;
    if (vol <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = vol;
    master.connect(ctx.destination);

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(740, now);
    osc.frequency.exponentialRampToValueAtTime(360, now + 0.048);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.0001, now);
    og.gain.linearRampToValueAtTime(0.18, now + 0.004);
    og.gain.exponentialRampToValueAtTime(0.0008, now + 0.058);
    osc.connect(og);
    og.connect(master);
    osc.start(now);
    osc.stop(now + 0.064);
  }

  /** Heavy tile slam + taiko punch + hand-open cascade + dramatic chord on Tsumo/Ron (paipu-review exact) */
  playHoraImpact(kind: 'tsumo' | 'ron', isBigHand = false, forcePreview = false): void {
    if (!forcePreview && !this.channels.horaImpactEnabled) return;
    const base = forcePreview ? this.previewSfxBase() : this.effectiveSfx();
    const vol = base * this.channels.horaImpactVolume;
    if (vol <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = vol;
    master.connect(ctx.destination);

    const slamAt = now + 0.04;
    this.playClackAt(ctx, master, slamAt, kind === 'ron' ? 0.88 : 0.96, isBigHand ? 1.55 : 1.35, {
      bpFreq: 3350,
      bodyFreq: 1380,
      subFreq: 215,
      noiseDecay: 0.007,
    });

    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(kind === 'ron' ? 195 : 175, slamAt);
    sub.frequency.exponentialRampToValueAtTime(36, slamAt + (isBigHand ? 0.28 : 0.19));
    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(isBigHand ? 1.3 : 1.0, slamAt);
    subGain.gain.exponentialRampToValueAtTime(0.001, slamAt + (isBigHand ? 0.3 : 0.21));
    sub.connect(subGain);
    subGain.connect(master);
    sub.start(slamAt);
    sub.stop(slamAt + 0.32);

    [0.14, 0.185, 0.23].forEach((offset, idx) => {
      this.playClackAt(ctx, master, now + offset, 1.02 + idx * 0.04, 0.42, {
        bpFreq: 2500,
        bodyFreq: 1050,
        subFreq: 160,
        noiseDecay: 0.006,
      });
    });

    const notes =
      kind === 'ron'
        ? isBigHand
          ? [293.66, 440, 587.33, 880]
          : [440, 587.33]
        : isBigHand
          ? [440, 554.37, 659.25, 880]
          : [440, 659.25, 880];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      osc.type = idx === 0 ? 'triangle' : 'sine';
      const t0 = slamAt + (kind === 'tsumo' ? idx * 0.032 : idx * 0.012);
      const decay = isBigHand ? 0.65 : 0.42;
      osc.frequency.setValueAtTime(freq, t0);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime((isBigHand ? 0.22 : 0.16) / Math.sqrt(notes.length), t0 + 0.014);
      g.gain.exponentialRampToValueAtTime(0.0008, t0 + decay);
      osc.connect(g);
      g.connect(master);
      osc.start(t0);
      osc.stop(t0 + decay + 0.03);
    });
  }

  /** Crisp, understated confirmation bell ("팅!") when final Hu score & payment (e.g. 8-18 / 18 ALL) lock in */
  playScoreConfirm(isBigHand = false): void {
    if (!this.channels.horaImpactEnabled) return;
    const vol = this.effectiveSfx() * this.channels.horaImpactVolume;
    if (vol <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = vol;
    master.connect(ctx.destination);

    const freqs = isBigHand ? [880, 1108.73, 1318.51, 1760] : [880, 1318.51];
    freqs.forEach((f, idx) => {
      const t0 = now + idx * 0.038;
      const osc = ctx.createOscillator();
      osc.type = idx === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(f, t0);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.14 / Math.sqrt(freqs.length), t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.36);
      osc.connect(g);
      g.connect(master);
      osc.start(t0);
      osc.stop(t0 + 0.38);
    });
  }

  /** Soft filtered mat sweep ("스윽") on exhaustive draw (황패/유국) */
  playRyukyokuWhoosh(): void {
    if (!this.channels.horaImpactEnabled) return;
    const vol = this.effectiveSfx() * this.channels.horaImpactVolume;
    if (vol <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = vol;
    master.connect(ctx.destination);

    const dur = 0.42;
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.95 * b2 + white * 0.048;
      const t = i / len;
      const env = Math.sin(Math.PI * Math.min(1, t * 1.15)) * Math.pow(1 - t, 0.7);
      data[i] = (b0 + b1 + b2 + white * 0.14) * env;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1650, now);
    bp.frequency.exponentialRampToValueAtTime(340, now + dur);
    bp.Q.value = 1.35;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.85, now + 0.055);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    noise.connect(bp);
    bp.connect(g);
    g.connect(master);
    noise.start(now);
  }

  /** Optional ascending combo crystal chime on AI match (off by default, paipu-review exact) */
  playCoachMatch(combo = 1, forcePreview = false): void {
    if (!forcePreview && !this.channels.coachMatchEnabled) return;
    const base = forcePreview ? this.previewSfxBase() : this.effectiveSfx();
    const vol = base * this.channels.coachMatchVolume;
    if (vol <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = vol;
    master.connect(ctx.destination);

    const streak = Math.max(0, Math.floor(Number(combo) || 1) - 1);
    const pitchLift = Math.pow(2, Math.min(streak, 10) / 24);

    const playCrystal = (freq: number, startOffset: number, dur: number, peak: number, type: OscillatorType = 'sine') => {
      const t = now + startOffset;
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(freq * pitchLift, t);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(peak, t + 0.007);
      g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
      osc.connect(g);
      g.connect(master);
      osc.start(t);
      osc.stop(t + dur + 0.01);
    };

    playCrystal(1046.5, 0.0, 0.16, 0.17, 'triangle');
    playCrystal(1318.51, 0.035, 0.19, 0.16, 'sine');
    playCrystal(1567.98, 0.07, 0.24, 0.16, 'sine');
    if (combo >= 3) playCrystal(2093.0, 0.105, 0.28, 0.14, 'sine');
  }

  /** Subtle descending deflate SFX played ONLY on coach blunder (paipu-review exact) */
  playCoachBlunder(forcePreview = false): void {
    if (!forcePreview && !this.channels.coachBlunderEnabled) return;
    const base = forcePreview ? this.previewSfxBase() : this.effectiveSfx();
    const vol = base * this.channels.coachBlunderVolume;
    if (vol <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = vol;
    master.connect(ctx.destination);

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(410, now);
    osc.frequency.exponentialRampToValueAtTime(165, now + 0.19);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.0001, now);
    og.gain.linearRampToValueAtTime(0.14, now + 0.02);
    og.gain.exponentialRampToValueAtTime(0.0008, now + 0.21);
    osc.connect(og);
    og.connect(master);
    osc.start(now);
    osc.stop(now + 0.22);

    const dur = 0.2;
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const p = i / len;
      const env = Math.sin(Math.PI * Math.min(1, p / 0.22)) * Math.exp(-p * 2.6);
      data[i] = (Math.random() * 2 - 1) * env;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buf;
    const lp = ctx.createBiquadFilter();
    lp.type = 'bandpass';
    lp.frequency.setValueAtTime(1450, now);
    lp.frequency.exponentialRampToValueAtTime(420, now + dur);
    lp.Q.value = 1.6;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.15, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + dur);
    noise.connect(lp);
    lp.connect(ng);
    ng.connect(master);
    noise.start(now);
  }

  /** Callout voice: flower / chi / pon / kan / hu / draw */
  playActionVoice(voiceId: string, kind: ActionVoiceKind, forcePreview = false): void {
    const vol = forcePreview ? this.previewVoiceBase() : this.effectiveVoice();
    if (vol <= 0.001) return;
    const idx = ACTION_VOICE_INDEX[kind];
    const safeChar = CHARACTER_VOICES.some((c) => c.id === voiceId) ? voiceId : 'zundamon';
    const url = `/audio/voices/${safeChar}/${idx}.wav`;
    void this.fetchBuffer(url).then((buf) => {
      if (buf) this.playBuffer(buf, vol);
    });
  }

  /**
   * Play an interactive voice preview sample for character selection UIs.
   * Stops any prior preview clip cleanly and cycles through signature callouts (화료·퐁·치·깡·보화).
   */
  playVoicePreview(voiceId: string): { kind: ActionVoiceKind; label: string } {
    const safeChar = CHARACTER_VOICES.some((c) => c.id === voiceId) ? voiceId : 'zundamon';
    const cycle: ReadonlyArray<{ kind: ActionVoiceKind; label: string }> = [
      { kind: 'hu', label: '화료' },
      { kind: 'pon', label: '퐁' },
      { kind: 'chi', label: '치' },
      { kind: 'kan', label: '깡' },
      { kind: 'flower', label: '보화' },
    ];
    const cur = this.voicePreviewCursor.get(safeChar) ?? 0;
    const chosen = cycle[cur % cycle.length];
    this.voicePreviewCursor.set(safeChar, (cur + 1) % cycle.length);

    if (this.activePreviewSource) {
      try {
        this.activePreviewSource.stop();
      } catch {
        // ignore
      }
      this.activePreviewSource = null;
    }

    const vol = this.previewVoiceBase();
    if (vol > 0.001) {
      const idx = ACTION_VOICE_INDEX[chosen.kind];
      const url = `/audio/voices/${safeChar}/${idx}.wav`;
      void this.fetchBuffer(url).then((buf) => {
        if (!buf) return;
        const ctx = this.ensureContext();
        if (!ctx) return;
        if (this.activePreviewSource) {
          try {
            this.activePreviewSource.stop();
          } catch {
            // ignore
          }
        }
        const src = ctx.createBufferSource();
        src.buffer = buf;
        const gain = ctx.createGain();
        gain.gain.value = vol;
        src.connect(gain);
        gain.connect(ctx.destination);
        this.activePreviewSource = src;
        src.onended = () => {
          if (this.activePreviewSource === src) this.activePreviewSource = null;
        };
        src.start();
      });
    }

    return chosen;
  }

  /** Cancel any ongoing sequential yaku voice callout */
  stopYakuSequence(): void {
    this.yakuSeqToken++;
    if (this.activeYakuSource) {
      try {
        this.activeYakuSource.stop();
      } catch {
        // ignore
      }
      this.activeYakuSource = null;
    }
  }

  /** Resolve a yaku voice buffer; FlowerTiles falls back to each character's own `000.wav` ("화빠이!/보화!") when `086.wav` is absent. */
  private async fetchYakuVoiceBuffer(safeChar: string, yaku: Yaku): Promise<AudioBuffer | null> {
    const info = YAKU_INFO_MAP.get(yaku);
    if (info?.voiceIdx) {
      const primary = await this.fetchBuffer(`/audio/voices/${safeChar}/${info.voiceIdx}.wav`);
      if (primary) return primary;
    }
    if (yaku === Yaku.FlowerTiles) {
      return await this.fetchBuffer(`/audio/voices/${safeChar}/000.wav`);
    }
    return null;
  }

  private playYakuBufferTracked(buf: AudioBuffer, volume: number): number {
    const ctx = this.ensureContext();
    if (!ctx || volume <= 0.001) return 0;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const gain = ctx.createGain();
    gain.gain.value = Math.max(0, Math.min(1.4, volume));
    src.connect(gain);
    gain.connect(ctx.destination);
    this.activeYakuSource = src;
    src.onended = () => {
      if (this.activeYakuSource === src) this.activeYakuSource = null;
    };
    src.start(0);
    return buf.duration;
  }

  /** Subtle crystalline sparkle when a high-value MCR yaku (>= 16 pts) locks in on settlement */
  playYakuTierAccent(points: number): void {
    if (points < 16) return;
    const vol = this.effectiveSfx() * this.channels.horaImpactVolume;
    if (vol <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = vol * 0.55;
    master.connect(ctx.destination);

    const freqs =
      points >= 64
        ? [880, 1174.66, 1567.98, 2093.0]
        : points >= 32
          ? [783.99, 1046.5, 1567.98]
          : [659.25, 987.77];

    freqs.forEach((f, idx) => {
      const t = now + idx * 0.032;
      const osc = ctx.createOscillator();
      osc.type = idx === freqs.length - 1 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(f, t);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.24, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0008, t + (points >= 32 ? 0.36 : 0.24));
      osc.connect(g);
      g.connect(master);
      osc.start(t);
      osc.stop(t + 0.4);
    });
  }

  /** Punchy celebratory slam + golden brass/bell chord when 1st place locks in on match end */
  playRankFirstSlam(): void {
    const vol = this.effectiveSfx() * this.channels.horaImpactVolume;
    if (vol <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = vol * 0.9;
    master.connect(ctx.destination);

    // Tactile low impact slam ("팍!")
    const kick = ctx.createOscillator();
    kick.type = 'sine';
    kick.frequency.setValueAtTime(168, now);
    kick.frequency.exponentialRampToValueAtTime(46, now + 0.16);
    const kg = ctx.createGain();
    kg.gain.setValueAtTime(0.001, now);
    kg.gain.linearRampToValueAtTime(0.75, now + 0.006);
    kg.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    kick.connect(kg);
    kg.connect(master);
    kick.start(now);
    kick.stop(now + 0.22);

    this.playClackAt(ctx, master, now, 0.88, 0.9, {
      bpFreq: 2400,
      bodyFreq: 980,
      subFreq: 165,
      noiseDecay: 0.012,
    });

    // Bright triumphant C-major9 golden chord
    const notes = [523.25, 659.25, 783.99, 1046.5, 1174.66];
    notes.forEach((f, idx) => {
      const t = now + 0.02 + idx * 0.026;
      const osc = ctx.createOscillator();
      osc.type = idx < 2 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(f, t);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.22, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 0.56);
      osc.connect(g);
      g.connect(master);
      osc.start(t);
      osc.stop(t + 0.6);
    });
  }

  /** Crisp 4-tile cascading ceramic flip-open sound for MCR Ankan (암공) verification reveal */
  playAnkanReveal(forcePreview = false): void {
    if (!forcePreview && !this.channels.tileEnabled) return;
    const base = forcePreview ? this.previewSfxBase() : this.effectiveSfx();
    const vol = base * this.channels.tileVolume * 0.92;
    if (vol <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = vol;
    master.connect(ctx.destination);

    // 4 crisp ascending tile-flip clacks as the 4 concealed kong tiles turn face-up
    const offsets = [0, 0.065, 0.13, 0.195];
    const pitches = [0.94, 1.0, 1.07, 1.15];
    offsets.forEach((off, i) => {
      this.playClackAt(ctx, master, now + off, pitches[i], 0.85, {
        bpFreq: 2950,
        bodyFreq: 1240,
        subFreq: 220,
        noiseDecay: 0.009,
      });
    });
  }

  /**
   * Synchronized sequential MCR Yaku (+ FlowerTiles) callout & visual reveal.
   * Pre-decodes each voice clip before calling `onItemStart(index, yaku, speakMs)` so the
   * connecting line animation (`청룡 ───── 16점`) matches the exact spoken voice duration!
   */
  async playYakuRevealSequence(
    voiceId: string,
    yakus: Yaku[],
    opts?: {
      onItemStart?: (index: number, yaku: Yaku, speakMs: number) => void;
      onItemFinish?: (index: number, yaku: Yaku) => void;
      onComplete?: () => void;
    },
  ): Promise<void> {
    const token = ++this.yakuSeqToken;
    if (this.activeYakuSource) {
      try {
        this.activeYakuSource.stop();
      } catch {
        // ignore
      }
      this.activeYakuSource = null;
    }
    const safeChar = CHARACTER_VOICES.some((c) => c.id === voiceId) ? voiceId : 'zundamon';

    // Pre-warm first two voice buffers so item 0 plays with zero lag
    const canSpeak = this.effectiveVoice() > 0.001 && this.channels.playYakuCallouts;
    if (canSpeak && yakus.length > 0) {
      void this.fetchYakuVoiceBuffer(safeChar, yakus[0]);
      if (yakus.length > 1) void this.fetchYakuVoiceBuffer(safeChar, yakus[1]);
    }

    for (let i = 0; i < yakus.length; i++) {
      if (this.yakuSeqToken !== token) return;
      const y = yakus[i];
      if (canSpeak && i + 1 < yakus.length) {
        void this.fetchYakuVoiceBuffer(safeChar, yakus[i + 1]);
      }

      let speakMs = 280;
      let waitMs = 340;
      const vol = this.effectiveVoice();
      if (vol > 0.001 && this.channels.playYakuCallouts) {
        const buf = await this.fetchYakuVoiceBuffer(safeChar, y);
        if (this.yakuSeqToken !== token) return;
        if (buf) {
          const dur = this.playYakuBufferTracked(buf, vol);
          const rawMs = Math.round(dur * 1000);
          speakMs = Math.max(320, Math.min(3200, Math.round(rawMs * 0.92)));
          waitMs = Math.max(380, Math.min(3600, rawMs + 110));
        } else {
          speakMs = 280;
          waitMs = 340;
        }
      }

      opts?.onItemStart?.(i, y, speakMs);

      await new Promise((r) => setTimeout(r, waitMs));
      if (this.yakuSeqToken !== token) return;
      opts?.onItemFinish?.(i, y);
    }

    opts?.onComplete?.();
  }

  /** Sequential MCR Yaku callout voices on Hu settlement */
  async playYakuSequence(voiceId: string, yakus: Yaku[]): Promise<void> {
    await this.playYakuRevealSequence(voiceId, yakus);
  }

  private playSynthClick(freq: number, durSec: number, vol: number): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.45, now + durSec);
    gain.gain.setValueAtTime(vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + durSec);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + durSec + 0.01);
  }
}

export const playAudio = new McrAudioManager();
