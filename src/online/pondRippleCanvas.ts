/**
 * Fluid Clear-Pond Water Ripple & Toro Nagashi (灯籠流し · Floating Lantern) Engine
 * for 작연(雀宴 · Mahjong Party) Online Lobby.
 *
 * Dual synchronized canvas architecture:
 *  - `.ol-lantern-canvas` (z-index 2, behind UI cards):
 *      • Warm amber-gold underwater lantern light pools with natural candle flicker
 *      • Wave-sheared shimmering vertical water reflections beneath each lantern
 *      • 3D-perspective wooden-framed Washi paper square lanterns (灯籠) floating on cypress rafts
 *  - `.ol-ripple-canvas` (z-index 12, pointer-events none):
 *      • Realistic multi-band fluid water wave packets (crest + trough + capillary harmonics)
 *      • Physically reflected / scattered ripples spawned at the exact hull edge when waves strike a lantern
 *      • Warm candlelight glints on wave crests passing near lanterns
 *      • Organic crest ambient ripples, click bursts, and click-drag wakes
 */

interface FluidWavePacket {
  id: number;
  x: number;
  y: number;
  maxR: number;
  bornAt: number;
  durationMs: number;
  crestWidth: number;
  colorRgb: string;
  peakAlpha: number;
  harmonics: number;
  isReflected?: boolean;
  /** Cached current frame leading radius & progress for lantern physics */
  curR?: number;
  curT?: number;
}

interface FloatingLantern {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Base ambient pond stream velocity */
  flowVx: number;
  flowVy: number;
  yaw: number;
  yawVel: number;
  tiltX: number;
  tiltY: number;
  tiltVx: number;
  tiltVy: number;
  radius: number;
  scale: number;
  bobPhase: number;
  flickerPhase: number;
  /** 0..1 reflection & bobbing agitation boosted when waves pass underneath */
  waveExcite: number;
  /** Smooth fade-in when entering pond edges */
  opacity: number;
  lastWakeAt: number;
  /** Independent randomized timer for organic buoyancy ripples radiating from this lantern */
  nextSelfRippleAt: number;
  /** Warm tint variation (amber-gold / honey-ivory / soft vermilion-gold) */
  warmHue: number;
  kanjiMark: string;
  hitWaveIds: Set<number>;
}

interface PondFirefly {
  x: number;
  y: number;
  angle: number;
  speed: number;
  turnVel: number;
  /** Depth parallax scale (0.65..1.35) */
  depth: number;
  /** True 3D hover altitude above the pond surface in world px (26..90) */
  altZ: number;
  bobPhase: number;
  /** Independent bioluminescent cycle phase & period */
  glowPhase: number;
  glowCycleSec: number;
  /** Fraction of cycle spent glowing (0.28..0.46) — rest is quiet dark drift */
  dutyCycle: number;
  /** Subtle hue shift between pale warm gold-chartreuse and soft honey-lime */
  hueRgb: string;
  /** Previous positions for a whisper-faint luminous trail */
  trailX: number;
  trailY: number;
}

const LANTERN_MARKS = ['宴', '月', '華', '雀', '和'] as const;

export class PondRippleCanvas {
  private lanternCanvas: HTMLCanvasElement;
  private lanternCtx: CanvasRenderingContext2D | null;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private host: HTMLElement;

  private waves: FluidWavePacket[] = [];
  private lanterns: FloatingLantern[] = [];
  private fireflies: PondFirefly[] = [];
  private nextWaveId = 1;
  private lastFrameAt = 0;

  /** Continuous 3D camera pitch: 0 = 90° straight top-down (Home), 1 = 45° oblique pond view (Sub-scenes) */
  private cameraPitch = 0;
  private targetCameraPitch = 0;
  private cameraPitchVel = 0;

  private rafId: number | null = null;
  private timers: Array<ReturnType<typeof setTimeout>> = [];
  private disposed = false;

  private lastTrailX = -999;
  private lastTrailY = -999;
  private lastTrailAt = 0;

  private boundResize: () => void;
  private boundMove: (e: PointerEvent) => void;
  private boundDown: (e: PointerEvent) => void;

  constructor(host: HTMLElement) {
    this.host = host;

    // 1. Background pond layer (z-index 2) — lanterns, warm water glow, & wave-sheared reflections
    this.lanternCanvas = document.createElement('canvas');
    this.lanternCanvas.className = 'ol-lantern-canvas';
    this.lanternCanvas.setAttribute('aria-hidden', 'true');
    this.lanternCtx = this.lanternCanvas.getContext('2d');
    this.host.prepend(this.lanternCanvas);

    // 2. Foreground surface ripple layer (z-index 12) — specular crests & hull reflections
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'ol-ripple-canvas';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.ctx = this.canvas.getContext('2d');
    this.host.appendChild(this.canvas);

    this.boundResize = () => this.resize();
    this.boundMove = (e) => this.handlePointerMove(e);
    this.boundDown = (e) => this.handlePointerDown(e);

    this.resize();
    this.initLanterns();
    this.initFireflies();

    window.addEventListener('resize', this.boundResize, { passive: true });
    this.host.addEventListener('pointermove', this.boundMove, { passive: true });
    this.host.addEventListener('pointerdown', this.boundDown, { passive: true });

    // Opening clear-pond ripple from the Jakyeon center crest
    this.scheduleTimeout(() => this.emitAmbientCrestRipple(true), 280);
    this.scheduleNextAmbientCrest();

    // Calm, spacious mystical wave cadences anchored on `.orb-enter`
    this.startOrbPulseLoop('#ol-btn-ranked .orb-enter', 8200, 1400, '166, 232, 246');
    this.startOrbPulseLoop('#ol-btn-tournament .orb-enter', 11400, 4600, '248, 208, 148');
    this.startOrbPulseLoop('#ol-btn-friend .orb-enter', 14200, 7900, '142, 238, 218');

    this.lastFrameAt = performance.now();
    this.loop();
  }

  /** Smoothly animate camera angle: 0 = top-down 90° (Home), 1 = oblique 45° (Ranked / Tournament / Friend / etc.) */
  setCameraTilt(target: number): void {
    this.targetCameraPitch = Math.max(0, Math.min(1, target));
  }

  private getCameraTrig(): { cosT: number; sinT: number; cy: number } {
    const h = Math.max(1, this.host.clientHeight || window.innerHeight);
    // Cinematic ~52° garden-bridge elevation angle on sub-scenes (0° straight top-down on Home)
    const theta = this.cameraPitch * ((52 * Math.PI) / 180);
    return {
      cosT: Math.cos(theta),
      sinT: Math.sin(theta),
      cy: h * 0.52,
    };
  }

  /** Dynamically adjust floating lantern count based on player tier (Bronze 4 -> Silver 5 -> ... -> 연주 10) */
  setLanternCount(targetCount: number): void {
    const clamped = Math.max(3, Math.min(10, Math.round(targetCount)));
    if (this.lanterns.length === clamped) return;

    const w = Math.max(360, this.host.clientWidth || window.innerWidth);
    const h = Math.max(480, this.host.clientHeight || window.innerHeight);
    const now = performance.now();

    if (this.lanterns.length > clamped) {
      this.lanterns.length = clamped;
      return;
    }

    // Perimeter & open-water spawn slots for up to 10 lanterns
    const slots: Array<{ rx: number; ry: number; scale: number; fvx: number; fvy: number }> = [
      { rx: 0.08, ry: 0.24, scale: 1.0, fvx: 6.0, fvy: 1.4 },
      { rx: 0.46, ry: 0.15, scale: 0.86, fvx: 4.8, fvy: 1.9 },
      { rx: 0.91, ry: 0.27, scale: 0.96, fvx: -4.8, fvy: 2.3 },
      { rx: 0.11, ry: 0.78, scale: 0.92, fvx: 5.6, fvy: -1.5 },
      { rx: 0.88, ry: 0.81, scale: 1.04, fvx: -5.2, fvy: -1.8 },
      { rx: 0.26, ry: 0.14, scale: 0.84, fvx: 5.2, fvy: 1.6 },
      { rx: 0.73, ry: 0.17, scale: 0.88, fvx: -4.6, fvy: 1.7 },
      { rx: 0.52, ry: 0.85, scale: 0.94, fvx: 4.9, fvy: -1.4 },
      { rx: 0.05, ry: 0.52, scale: 0.9, fvx: 5.4, fvy: 0.9 },
      { rx: 0.94, ry: 0.55, scale: 0.95, fvx: -5.1, fvy: -0.9 },
    ];

    while (this.lanterns.length < clamped) {
      const idx = this.lanterns.length;
      const p = slots[idx % slots.length];
      this.lanterns.push({
        x: w * p.rx,
        y: h * p.ry,
        vx: p.fvx,
        vy: p.fvy,
        flowVx: p.fvx,
        flowVy: p.fvy,
        yaw: (idx * 0.52 - 0.35) * 0.65,
        yawVel: 0,
        tiltX: 0,
        tiltY: 0,
        tiltVx: 0,
        tiltVy: 0,
        radius: 30 * p.scale,
        scale: p.scale,
        bobPhase: Math.random() * Math.PI * 2,
        flickerPhase: Math.random() * Math.PI * 2,
        waveExcite: 0.15,
        opacity: 0.02, // Gently fades in when new tier lanterns arrive!
        lastWakeAt: 0,
        nextSelfRippleAt: now + 3500 + idx * 2400 + Math.random() * 6500,
        warmHue: 30 + (idx % 3) * 5,
        kanjiMark: LANTERN_MARKS[idx % LANTERN_MARKS.length],
        hitWaveIds: new Set<number>(),
      });
    }
  }

  /** Map screen client Y -> pond water-plane world Y under the current camera pitch */
  private screenToWaterY(screenY: number): number {
    const { cosT, cy } = this.getCameraTrig();
    return cy + (screenY - cy) / Math.max(0.5, cosT);
  }

  private scheduleTimeout(fn: () => void, ms: number): void {
    const id = setTimeout(() => {
      this.timers = this.timers.filter((t) => t !== id);
      if (!this.disposed) fn();
    }, ms);
    this.timers.push(id);
  }

  private isLightTheme(): boolean {
    return typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light';
  }

  private resize(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, this.host.clientWidth || window.innerWidth);
    const h = Math.max(1, this.host.clientHeight || window.innerHeight);

    for (const [cv, c] of [
      [this.lanternCanvas, this.lanternCtx],
      [this.canvas, this.ctx],
    ] as const) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      cv.style.width = `${w}px`;
      cv.style.height = `${h}px`;
      if (c) c.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  /** Spawn default 4 Japanese Toro Nagashi lanterns (dynamically scaled 4..10 by player tier via setLanternCount) */
  private initLanterns(): void {
    this.lanterns = [];
    this.setLanternCount(4);
    for (const L of this.lanterns) L.opacity = 1;
  }

  /** Spawn realistic Japanese Genji-botaru fireflies (蛍) drifting lazily above the pond */
  private initFireflies(): void {
    const w = Math.max(360, this.host.clientWidth || window.innerWidth);
    const h = Math.max(480, this.host.clientHeight || window.innerHeight);
    const count = w < 760 ? 7 : 13;
    const hues = ['228, 248, 146', '246, 236, 142', '208, 246, 168', '252, 224, 134'];

    this.fireflies = Array.from({ length: count }, (_, i) => {
      const x = Math.random() * w;
      const y = Math.random() * h;
      return {
        x,
        y,
        trailX: x,
        trailY: y,
        angle: Math.random() * Math.PI * 2,
        speed: 11 + Math.random() * 15,
        turnVel: (Math.random() - 0.5) * 0.7,
        depth: 0.7 + Math.random() * 0.65,
        altZ: 28 + Math.random() * 64,
        bobPhase: Math.random() * Math.PI * 2,
        glowPhase: Math.random() * Math.PI * 2,
        glowCycleSec: 5.5 + Math.random() * 6.5,
        dutyCycle: 0.28 + Math.random() * 0.2,
        hueRgb: hues[i % hues.length],
      };
    });
  }

  private getElementCenter(selector: string): { x: number; y: number } | null {
    const el = this.host.querySelector<HTMLElement>(selector);
    if (!el) return null;
    const hostRect = this.host.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return null;
    return {
      x: r.left - hostRect.left + r.width / 2,
      y: r.top - hostRect.top + r.height / 2,
    };
  }

  private addWave(w: Omit<FluidWavePacket, 'id' | 'bornAt'> & { delayMs?: number }): void {
    const delay = w.delayMs ?? 0;
    if (delay > 0) {
      this.scheduleTimeout(() => this.addWave({ ...w, delayMs: 0 }), delay);
      return;
    }
    if (this.waves.length > 76) {
      this.waves.shift();
    }
    this.waves.push({
      id: this.nextWaveId++,
      x: w.x,
      y: w.y,
      maxR: w.maxR,
      bornAt: performance.now(),
      durationMs: w.durationMs,
      crestWidth: w.crestWidth,
      colorRgb: w.colorRgb,
      peakAlpha: w.peakAlpha,
      harmonics: w.harmonics,
      isReflected: w.isReflected,
    });
  }

  /** Dramatic cascading water-stone splash ("촥촥") when clicking the Jakyeon crest */
  emitCrestBurst(clientX?: number, clientY?: number): void {
    const hostRect = this.host.getBoundingClientRect();
    const base =
      clientX !== undefined && clientY !== undefined
        ? { x: clientX - hostRect.left, y: clientY - hostRect.top }
        : this.getElementCenter('#ol-center-crest') ?? {
            x: (this.host.clientWidth || window.innerWidth) * 0.28,
            y: (this.host.clientHeight || window.innerHeight) * 0.48,
          };

    const light = this.isLightTheme();
    const palette = light
      ? [
          { rgb: '24, 124, 138', maxR: 300, dur: 2100, cw: 14, alpha: 0.44, delay: 0, h: 3 },
          { rgb: '196, 62, 48', maxR: 220, dur: 1850, cw: 10, alpha: 0.32, delay: 95, h: 2 },
          { rgb: '38, 148, 162', maxR: 440, dur: 2650, cw: 18, alpha: 0.34, delay: 200, h: 3 },
          { rgb: '16, 108, 124', maxR: 600, dur: 3300, cw: 22, alpha: 0.24, delay: 350, h: 2 },
        ]
      : [
          { rgb: '214, 248, 244', maxR: 310, dur: 2150, cw: 16, alpha: 0.52, delay: 0, h: 3 },
          { rgb: '244, 224, 182', maxR: 230, dur: 1850, cw: 12, alpha: 0.36, delay: 90, h: 2 },
          { rgb: '148, 232, 236', maxR: 460, dur: 2700, cw: 20, alpha: 0.4, delay: 195, h: 3 },
          { rgb: '176, 238, 232', maxR: 640, dur: 3450, cw: 24, alpha: 0.28, delay: 340, h: 3 },
        ];

    for (const p of palette) {
      this.addWave({
        x: base.x,
        y: base.y,
        maxR: p.maxR,
        durationMs: p.dur,
        crestWidth: p.cw,
        colorRgb: p.rgb,
        peakAlpha: p.alpha,
        harmonics: p.h,
        delayMs: p.delay,
      });
    }
  }

  emitFromElement(el: Element, colorRgb = '204, 244, 242'): void {
    const hostRect = this.host.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const x = r.left - hostRect.left + r.width / 2;
    const y = r.top - hostRect.top + r.height / 2;
    this.addWave({
      x,
      y,
      maxR: 155,
      durationMs: 1650,
      crestWidth: 14,
      colorRgb: this.isLightTheme() ? '24, 124, 138' : colorRgb,
      peakAlpha: 0.48,
      harmonics: 3,
    });
  }

  private startOrbPulseLoop(
    selector: string,
    periodMs: number,
    initialDelayMs: number,
    colorRgb: string,
  ): void {
    const tick = () => {
      if (this.disposed) return;
      if (document.visibilityState !== 'hidden') {
        const c = this.getElementCenter(selector);
        if (c) {
          this.addWave({
            x: c.x,
            y: c.y,
            maxR: 112 + Math.random() * 24,
            durationMs: 3200,
            crestWidth: 12,
            colorRgb: this.isLightTheme() ? '24, 118, 132' : colorRgb,
            peakAlpha: 0.28,
            harmonics: 2,
          });
        }
      }
      const jitter = periodMs * (0.92 + Math.random() * 0.16);
      this.scheduleTimeout(tick, jitter);
    };
    this.scheduleTimeout(tick, initialDelayMs);
  }

  private emitAmbientCrestRipple(exactCenter = false): void {
    const c = this.getElementCenter('#ol-center-crest');
    if (!c) return;
    const angle = Math.random() * Math.PI * 2;
    const dist = exactCenter ? 0 : Math.random() * 34;
    const x = c.x + Math.cos(angle) * dist;
    const y = c.y + Math.sin(angle) * dist;
    const light = this.isLightTheme();
    const isWarm = Math.random() < 0.35;
    this.addWave({
      x,
      y,
      maxR: 240 + Math.random() * 290,
      durationMs: 3400 + Math.random() * 2200,
      crestWidth: 18 + Math.random() * 8,
      colorRgb: light
        ? isWarm
          ? '128, 102, 58'
          : '24, 126, 140'
        : isWarm
          ? '236, 224, 192'
          : '158, 234, 236',
      peakAlpha: light ? 0.28 : 0.3,
      harmonics: 3,
    });
  }

  private scheduleNextAmbientCrest(): void {
    if (this.disposed) return;
    // Calm, unhurried random ambient cadence (4.5s ~ 10.5s)
    const nextMs = 4500 + Math.random() * 6000;
    this.scheduleTimeout(() => {
      if (document.visibilityState !== 'hidden') {
        this.emitAmbientCrestRipple(Math.random() < 0.38);
      }
      this.scheduleNextAmbientCrest();
    }, nextMs);
  }

  private handlePointerMove(e: PointerEvent): void {
    const isPressed = (e.buttons & 1) !== 0 || e.pointerType === 'touch';
    const now = performance.now();
    const minIntervalMs = isPressed ? 42 : 420;
    if (now - this.lastTrailAt < minIntervalMs) return;

    const hostRect = this.host.getBoundingClientRect();
    const x = e.clientX - hostRect.left;
    const screenY = e.clientY - hostRect.top;
    const y = this.screenToWaterY(screenY);
    const dist = Math.hypot(x - this.lastTrailX, screenY - this.lastTrailY);
    const minDistPx = isPressed ? 16 : 110;
    if (dist < minDistPx) return;

    this.lastTrailX = x;
    this.lastTrailY = screenY;
    this.lastTrailAt = now;

    const light = this.isLightTheme();
    if (isPressed) {
      // Holding click / touch drag: lively water-surface wake ripples
      this.addWave({
        x,
        y,
        maxR: 92 + Math.random() * 44,
        durationMs: 1350 + Math.random() * 380,
        crestWidth: 12,
        colorRgb: light ? '26, 132, 148' : '192, 244, 246',
        peakAlpha: light ? 0.36 : 0.42,
        harmonics: 3,
      });
    } else {
      // Passive hover: rare, whisper-soft surface ripple so still water stays serene
      this.addWave({
        x,
        y,
        maxR: 48 + Math.random() * 26,
        durationMs: 1050 + Math.random() * 260,
        crestWidth: 8,
        colorRgb: light ? '34, 132, 148' : '168, 232, 238',
        peakAlpha: light ? 0.14 : 0.16,
        harmonics: 1,
      });
    }
  }

  private handlePointerDown(e: PointerEvent): void {
    const target = e.target as Element | null;
    if (target?.closest('#ol-center-crest')) {
      this.emitCrestBurst(e.clientX, e.clientY);
      return;
    }
    const orbHost = target?.closest('.ol-mode-card')?.querySelector('.orb-enter');
    if (orbHost) {
      this.emitFromElement(orbHost);
    }
    const hostRect = this.host.getBoundingClientRect();
    const x = e.clientX - hostRect.left;
    const y = this.screenToWaterY(e.clientY - hostRect.top);
    const light = this.isLightTheme();

    // Direct touch/click right on or next to a lantern: gentle buoyant bob & golden splash!
    for (const L of this.lanterns) {
      const dx = L.x - x;
      const dy = L.y - y;
      const d = Math.hypot(dx, dy);
      if (d < L.radius * 1.9) {
        const nx = d > 1 ? dx / d : Math.cos(L.bobPhase);
        const ny = d > 1 ? dy / d : Math.sin(L.bobPhase);
        L.vx += nx * 36;
        L.vy += ny * 36;
        L.tiltVx += nx * 1.6;
        L.tiltVy += ny * 1.6;
        L.yawVel += (Math.random() - 0.5) * 1.2;
        L.waveExcite = Math.min(1, L.waveExcite + 0.75);
      }
    }

    this.addWave({
      x,
      y,
      maxR: 185,
      durationMs: 1650,
      crestWidth: 14,
      colorRgb: light ? '24, 128, 142' : '212, 246, 244',
      peakAlpha: light ? 0.42 : 0.48,
      harmonics: 3,
    });
  }

  /**
   * Physically grounded shallow-water rigid-body & wavefront-collision physics:
   *  - Expanding wave crests strike lantern hulls ONCE at exact wavefront arrival
   *  - 2D cylindrical energy falloff (`1 / sqrt(dist)`) -> realistic push, rotational torque, buoyant tilt
   *  - Exact impact-edge reflected/scattered secondary ripples (`isReflected = true`)
   *  - Soft elastic lantern-to-lantern buoyancy separation + velocity-driven wake ripples
   */
  private stepLanternPhysics(dt: number, now: number, w: number, h: number, light: boolean): void {
    const activeWaveIds = new Set<number>();
    for (const wave of this.waves) activeWaveIds.add(wave.id);

    for (const L of this.lanterns) {
      // Prune expired wave IDs so Set stays tiny
      if (L.hitWaveIds.size > 24) {
        for (const id of L.hitWaveIds) {
          if (!activeWaveIds.has(id)) L.hitWaveIds.delete(id);
        }
      }

      // 1. Wavefront-to-Lantern Hull Impact + Physical Wave Reflection!
      for (const wave of this.waves) {
        if (wave.isReflected || wave.curR === undefined || wave.curT === undefined) continue;
        if (L.hitWaveIds.has(wave.id)) continue;

        const dx = L.x - wave.x;
        const dy = L.y - wave.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 6 || dist > wave.maxR + L.radius * 1.4) continue;

        const hullFront = dist - L.radius * 0.72;
        const hullBack = dist + L.radius * 0.95;
        if (wave.curR >= hullFront && wave.curR <= hullBack) {
          L.hitWaveIds.add(wave.id);

          const nx = dx / dist;
          const ny = dy / dist;
          // Cylindrical 2D shallow-water wave amplitude decay (~ 1/sqrt(r))
          const radialAtten = Math.min(1.25, 11.5 / Math.sqrt(Math.max(28, dist)));
          const remainingLife = Math.pow(Math.max(0, 1 - wave.curT), 1.15);
          const energy = wave.peakAlpha * radialAtten * remainingLife * (0.7 + wave.maxR / 460);

          // Buoyant translational push impulse along wave propagation normal
          const push = Math.min(54, energy * 62);
          L.vx += nx * push;
          L.vy += ny * push;

          // Off-center hydrodynamic torque & rocking pitch/roll
          const cross = Math.sin(L.yaw) * nx - Math.cos(L.yaw) * ny;
          L.yawVel += cross * energy * 1.45;
          L.tiltVx += nx * Math.min(2.4, energy * 3.1);
          L.tiltVy += ny * Math.min(2.4, energy * 3.1);
          L.waveExcite = Math.min(1, L.waveExcite + Math.min(0.65, energy * 0.9));

          // Spawn physically scattered/reflected ripple right off the struck wooden hull edge!
          if (energy > 0.12 && this.waves.length < 70) {
            const impactX = L.x - nx * L.radius * 0.82;
            const impactY = L.y - ny * L.radius * 0.82;
            this.addWave({
              x: impactX,
              y: impactY,
              maxR: 58 + Math.min(72, energy * 86),
              durationMs: 920 + Math.min(620, energy * 520),
              crestWidth: 8.5,
              colorRgb: light ? '176, 128, 52' : '248, 224, 166',
              peakAlpha: Math.min(0.38, 0.16 + energy * 0.34),
              harmonics: 2,
              isReflected: true,
            });
          }
        }
      }

      // 2. Natural water viscosity drag & gentle ambient pond stream current
      const drag = Math.exp(-1.55 * dt);
      const excessVx = (L.vx - L.flowVx) * drag;
      const excessVy = (L.vy - L.flowVy) * drag;
      L.vx = L.flowVx + excessVx;
      L.vy = L.flowVy + excessVy;

      // Clamp max drift speed so lanterns always glide serenely like real wood on water
      const speed = Math.hypot(L.vx, L.vy);
      if (speed > 92) {
        const s = 92 / speed;
        L.vx *= s;
        L.vy *= s;
      }

      // 3. Spring-damped buoyant pitch/roll rocking (restoring force of floating raft!)
      const kRestore = 15.0;
      const cDamp = 3.8;
      L.tiltVx += (-kRestore * L.tiltX - cDamp * L.tiltVx) * dt;
      L.tiltVy += (-kRestore * L.tiltY - cDamp * L.tiltVy) * dt;
      L.tiltX = Math.max(-0.45, Math.min(0.45, L.tiltX + L.tiltVx * dt));
      L.tiltY = Math.max(-0.45, Math.min(0.45, L.tiltY + L.tiltVy * dt));

      L.yawVel *= Math.exp(-2.1 * dt);
      L.yaw += L.yawVel * dt + Math.sin(L.bobPhase * 0.45) * 0.04 * dt;

      // Gentle sinusoidal cross-stream sway + advance position
      L.bobPhase += dt * (1.35 + L.waveExcite * 1.4);
      L.flickerPhase += dt * 4.2;
      L.waveExcite = Math.max(0.08, L.waveExcite * Math.exp(-1.15 * dt));

      L.x += (L.vx + Math.sin(L.bobPhase * 0.7) * 2.2) * dt;
      L.y += (L.vy + Math.cos(L.bobPhase * 0.6) * 1.8) * dt;

      // 4. Micro wake ripples when a pushed lantern glides swiftly across the water
      const excessSpeed = Math.hypot(excessVx, excessVy);
      if (excessSpeed > 18 && now - L.lastWakeAt > 260 && this.waves.length < 70) {
        L.lastWakeAt = now;
        const dirX = L.vx / Math.max(1, speed);
        const dirY = L.vy / Math.max(1, speed);
        this.addWave({
          x: L.x - dirX * L.radius * 0.75,
          y: L.y - dirY * L.radius * 0.75,
          maxR: 38 + Math.min(36, excessSpeed * 0.6),
          durationMs: 880,
          crestWidth: 6.5,
          colorRgb: light ? '156, 120, 62' : '226, 214, 178',
          peakAlpha: Math.min(0.22, 0.09 + excessSpeed * 0.0025),
          harmonics: 1,
          isReflected: true,
        });
      }

      // 4b. Calm randomized buoyancy micro-ripples naturally radiating from each drifting lantern
      if (now >= L.nextSelfRippleAt && L.opacity > 0.72) {
        const densityScale = Math.max(1, this.lanterns.length / 4);
        L.nextSelfRippleAt = now + (9000 + Math.random() * 14000) * densityScale;
        if (this.waves.length < 60 && document.visibilityState !== 'hidden') {
          const jitterAng = Math.random() * Math.PI * 2;
          const jitterR = Math.random() * (L.radius * 0.42);
          const isWarmTint = Math.random() < 0.65;
          this.addWave({
            x: L.x + Math.cos(jitterAng) * jitterR,
            y: L.y + Math.sin(jitterAng) * jitterR,
            maxR: (46 + Math.random() * 64) * L.scale,
            durationMs: 2100 + Math.random() * 1500,
            crestWidth: 7 + Math.random() * 4,
            colorRgb: light
              ? isWarmTint
                ? '172, 128, 58'
                : '34, 134, 146'
              : isWarmTint
                ? '242, 218, 162'
                : '172, 234, 232',
            peakAlpha: (light ? 0.11 : 0.13) + Math.random() * 0.06,
            harmonics: Math.random() < 0.35 ? 2 : 1,
            isReflected: true,
          });
          // Subtle natural micro-tilt as the wooden raft bobs on a breeze
          L.tiltVx += (Math.random() - 0.5) * 0.42;
          L.tiltVy += (Math.random() - 0.5) * 0.42;
        }
      }

      // 5. Graceful pond boundary wrap with smooth edge fade
      const pad = 76;
      let wrapped = false;
      if (L.x < -pad) {
        L.x = w + pad - 4;
        wrapped = true;
      } else if (L.x > w + pad) {
        L.x = -pad + 4;
        wrapped = true;
      }
      if (L.y < -pad) {
        L.y = h + pad - 4;
        wrapped = true;
      } else if (L.y > h + pad) {
        L.y = -pad + 4;
        wrapped = true;
      }
      if (wrapped) {
        L.opacity = 0;
        L.vx = L.flowVx;
        L.vy = L.flowVy;
      } else if (L.opacity < 1) {
        L.opacity = Math.min(1, L.opacity + dt * 0.9);
      }
    }

    // 6. Soft elastic lantern-to-lantern hydrodynamic separation (never overlap!)
    for (let i = 0; i < this.lanterns.length; i++) {
      for (let j = i + 1; j < this.lanterns.length; j++) {
        const a = this.lanterns[i];
        const b = this.lanterns[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy);
        const minDist = (a.radius + b.radius) * 1.45;
        if (dist > 0.01 && dist < minDist) {
          const nx = dx / dist;
          const ny = dy / dist;
          const overlap = (minDist - dist) * 0.5;
          a.x -= nx * overlap * 0.4;
          a.y -= ny * overlap * 0.4;
          b.x += nx * overlap * 0.4;
          b.y += ny * overlap * 0.4;
          const repulse = Math.min(16, overlap * 1.4);
          a.vx -= nx * repulse * dt * 8;
          a.vy -= ny * repulse * dt * 8;
          b.vx += nx * repulse * dt * 8;
          b.vy += ny * repulse * dt * 8;
          a.waveExcite = Math.min(1, a.waveExcite + 0.12);
          b.waveExcite = Math.min(1, b.waveExcite + 0.12);
        }
      }
    }
  }

  private getLanternFlicker(L: FloatingLantern): number {
    return (
      0.94 +
      Math.sin(L.flickerPhase) * 0.045 +
      Math.sin(L.flickerPhase * 2.37 + 1.1) * 0.03 +
      Math.sin(L.flickerPhase * 5.13 + 2.4) * 0.018
    );
  }

  /**
   * Continuous 3D Camera-Projected Toro Nagashi (灯籠流し) Lantern:
   *  - Seamlessly morphs from 90° straight top-down (`cameraPitch = 0`) to 45° oblique pond view (`cameraPitch = 1`)!
   *  - Water-plane ambient diffusion & raft foreshorten by `cos(theta)`, while wooden thickness,
   *    glowing backlit Washi walls, subtle kanji watermark, and oblique shimmering water reflection
   *    emerge smoothly by `sin(theta)`!
   */
  private drawLantern(
    ctx: CanvasRenderingContext2D,
    L: FloatingLantern,
    nowSec: number,
    light: boolean,
    cam: { cosT: number; sinT: number; cy: number },
  ): void {
    const s = L.scale;
    const { cosT, sinT, cy } = cam;
    const flicker = this.getLanternFlicker(L);
    const bobScale = 1 + Math.sin(L.bobPhase) * (0.012 + L.waveExcite * 0.018) * cosT;
    const bobRise = Math.sin(L.bobPhase) * (1.8 + L.waveExcite * 2.4) * s * sinT;
    const sx = L.x;
    const sy = cy + (L.y - cy) * cosT + bobRise;

    ctx.save();
    ctx.globalAlpha = L.opacity;

    // ------------------------------------------------------------------
    // 1. Physically Soft Ambient Underwater Diffusion (foreshortened onto water plane by cosT)
    // ------------------------------------------------------------------
    ctx.save();
    ctx.translate(sx, sy);
    ctx.scale(1, cosT);

    const glowR = 248 * s * (0.97 + flicker * 0.05);
    const poolGrad = ctx.createRadialGradient(0, 0, 6 * s, 0, 0, glowR);
    if (light) {
      poolGrad.addColorStop(0, `rgba(255, 214, 122, ${(0.34 * flicker).toFixed(3)})`);
      poolGrad.addColorStop(0.18, `rgba(248, 178, 72, ${(0.21 * flicker).toFixed(3)})`);
      poolGrad.addColorStop(0.45, `rgba(232, 144, 48, ${(0.085 * flicker).toFixed(3)})`);
      poolGrad.addColorStop(0.75, `rgba(212, 122, 38, ${(0.025 * flicker).toFixed(3)})`);
      poolGrad.addColorStop(1, 'rgba(200, 112, 34, 0)');
    } else {
      poolGrad.addColorStop(0, `rgba(255, 226, 146, ${(0.45 * flicker).toFixed(3)})`);
      poolGrad.addColorStop(0.16, `rgba(250, 180, 74, ${(0.28 * flicker).toFixed(3)})`);
      poolGrad.addColorStop(0.38, `rgba(230, 138, 44, ${(0.13 * flicker).toFixed(3)})`);
      poolGrad.addColorStop(0.68, `rgba(182, 98, 28, ${(0.042 * flicker).toFixed(3)})`);
      poolGrad.addColorStop(1, 'rgba(156, 78, 22, 0)');
    }
    ctx.beginPath();
    ctx.arc(0, 0, glowR, 0, Math.PI * 2);
    ctx.fillStyle = poolGrad;
    ctx.fill();

    // Ultra-soft Gaussian diffusion lobes outside the 4 translucent Washi faces (zero hard edges)
    ctx.save();
    ctx.rotate(L.yaw);
    const lobeOffset = 30 * s;
    const lobeR = 84 * s * (0.94 + flicker * 0.08);
    const lobeAlpha = (light ? 0.11 : 0.16) * flicker;
    for (let side = 0; side < 4; side++) {
      const ang = (side * Math.PI) / 2;
      const swell = 1 + Math.sin(nowSec * 1.9 + side * 1.7 + L.bobPhase) * (0.08 + L.waveExcite * 0.12);
      const lx = Math.cos(ang) * lobeOffset * swell;
      const ly = Math.sin(ang) * lobeOffset * swell;
      const lg = ctx.createRadialGradient(lx, ly, 3 * s, lx, ly, lobeR * swell);
      lg.addColorStop(0, `rgba(255, 226, 152, ${lobeAlpha.toFixed(3)})`);
      lg.addColorStop(0.45, `rgba(244, 162, 58, ${(lobeAlpha * 0.42).toFixed(3)})`);
      lg.addColorStop(1, 'rgba(232, 138, 42, 0)');
      ctx.beginPath();
      ctx.arc(lx, ly, lobeR * swell, 0, Math.PI * 2);
      ctx.fillStyle = lg;
      ctx.fill();
    }

    // Asymmetric organic water micro-shimmer patches hugging the raft
    const shimmerBase = (light ? 0.09 : 0.16) * flicker * (0.65 + L.waveExcite * 0.7);
    for (let m = 0; m < 3; m++) {
      const ma = nowSec * (0.35 + m * 0.18) * (m % 2 === 0 ? 1 : -1) + L.bobPhase + m * 2.1;
      const mr = (33 + m * 12) * s + Math.sin(nowSec * 2.1 + m * 1.6 + L.bobPhase) * 3.5 * s;
      const mx = Math.cos(ma) * mr;
      const my = Math.sin(ma) * mr;
      const blobR = (13 + m * 4.5) * s;
      const bg = ctx.createRadialGradient(mx, my, 1, mx, my, blobR);
      bg.addColorStop(0, `rgba(255, 232, 166, ${(shimmerBase * (0.85 - m * 0.2)).toFixed(3)})`);
      bg.addColorStop(1, 'rgba(255, 212, 128, 0)');
      ctx.beginPath();
      ctx.arc(mx, my, blobR, 0, Math.PI * 2);
      ctx.fillStyle = bg;
      ctx.fill();
    }
    ctx.restore();
    ctx.restore();

    // ------------------------------------------------------------------
    // 2. Realistic Wave-Sliced Inverted Mirror Reflection (fades smoothly with sinT!)
    //    Includes dark raft hull mirror + inverted glowing Washi lantern + trailing golden glints
    // ------------------------------------------------------------------
    if (sinT > 0.04) {
      const stripCount = 14;
      const swayAmp = (2.8 + L.waveExcite * 8.2) * s;
      const projRaftHalfW = (27 + Math.abs(Math.sin(L.yaw * 2)) * 8) * s;
      const projBoxHalfW = (18.8 + Math.abs(Math.sin(L.yaw * 2)) * 5.2) * s;

      for (let i = 0; i < stripCount; i++) {
        const p = i / (stripCount - 1);
        const ry = sy + (14 + i * 5.4) * s * sinT;
        const waveShift =
          Math.sin(nowSec * (2.6 + L.waveExcite * 2.2) + i * 0.72 + L.bobPhase) * swayAmp * (0.28 + p * 0.92) +
          Math.sin(nowSec * 4.3 + i * 1.45) * (1.2 + L.waveExcite * 2.4) * s +
          L.tiltX * (16 * p) * s;
        const sh = (2.7 + p * 1.5) * s * (0.55 + 0.45 * sinT);

        if (i < 2) {
          // Dark mirrored reflection of the submerged wooden raft right beneath the waterline
          const darkW = projRaftHalfW * (1.02 - i * 0.06);
          const da = (light ? 0.24 : 0.44) * (1 - i * 0.28) * sinT;
          ctx.beginPath();
          ctx.ellipse(sx + waveShift * 0.5, ry, darkW, sh * 1.15, 0, 0, Math.PI * 2);
          ctx.fillStyle = light ? `rgba(10, 34, 42, ${da.toFixed(3)})` : `rgba(2, 9, 14, ${da.toFixed(3)})`;
          ctx.fill();
        } else {
          // Inverted glowing Washi paper body reflection broken by pond ripples
          const bodyP = (i - 2) / (stripCount - 3);
          const wJitter = 0.88 + Math.sin(nowSec * 3.1 + i * 1.1 + L.bobPhase) * 0.16;
          const rw = projBoxHalfW * (1.04 - bodyP * 0.48) * wJitter;
          const refAlpha = Math.pow(1 - bodyP, 1.15) * (light ? 0.22 : 0.4) * flicker * sinT;
          const rg = ctx.createLinearGradient(sx + waveShift - rw, ry, sx + waveShift + rw, ry);
          rg.addColorStop(0, `rgba(180, 92, 26, ${(refAlpha * 0.18).toFixed(3)})`);
          rg.addColorStop(0.24, `rgba(244, 166, 62, ${(refAlpha * 0.78).toFixed(3)})`);
          rg.addColorStop(0.5, `rgba(255, 236, 170, ${refAlpha.toFixed(3)})`);
          rg.addColorStop(0.76, `rgba(244, 166, 62, ${(refAlpha * 0.78).toFixed(3)})`);
          rg.addColorStop(1, `rgba(180, 92, 26, ${(refAlpha * 0.18).toFixed(3)})`);
          ctx.beginPath();
          ctx.ellipse(sx + waveShift, ry, Math.max(3, rw), sh, 0, 0, Math.PI * 2);
          ctx.fillStyle = rg;
          ctx.fill();
        }
      }
    }

    // ------------------------------------------------------------------
    // 3. Continuous 3D Projected Realistic Cypress Raft + Washi Lantern
    // ------------------------------------------------------------------
    ctx.save();
    ctx.translate(sx, sy);
    ctx.scale(bobScale, bobScale);

    const cosY = Math.cos(L.yaw);
    const sinY = Math.sin(L.yaw);
    const project3D = (lx: number, ly: number, lz: number): [number, number] => {
      const rx = lx * cosY - ly * sinY;
      const ry = lx * sinY + ly * cosY;
      const tiltShiftX = lz * L.tiltX * 0.48;
      const tiltShiftY = lz * L.tiltY * 0.48;
      return [rx + tiltShiftX, (ry + tiltShiftY) * cosT - lz * sinT];
    };

    const drawQuad = (
      pts: Array<[number, number]>,
      fill: string | CanvasGradient,
      stroke?: string,
      lw = 1,
    ) => {
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = lw;
        ctx.lineJoin = 'round';
        ctx.stroke();
      }
    };

    // Larger, realistic cypress raft footprint (`z = -2.2s .. 2.8s`)
    const raftR = 27.0 * s;
    const rbPts = [
      project3D(-raftR, -raftR, -2.2 * s),
      project3D(raftR, -raftR, -2.2 * s),
      project3D(raftR, raftR, -2.2 * s),
      project3D(-raftR, raftR, -2.2 * s),
    ];
    const rtPts = [
      project3D(-raftR, -raftR, 2.8 * s),
      project3D(raftR, -raftR, 2.8 * s),
      project3D(raftR, raftR, 2.8 * s),
      project3D(-raftR, raftR, 2.8 * s),
    ];

    // REALISTIC 2-LAYER WATER SHADOW UNDER THE EXACT ROTATED WOODEN RAFT!
    // (a) Soft deep underwater silhouette shadow (shifted slightly down into the pond depth)
    const shDepthPts = [
      project3D(-raftR * 1.12, -raftR * 1.12, -7.5 * s),
      project3D(raftR * 1.12, -raftR * 1.12, -7.5 * s),
      project3D(raftR * 1.12, raftR * 1.12, -7.5 * s),
      project3D(-raftR * 1.12, raftR * 1.12, -7.5 * s),
    ];
    ctx.save();
    ctx.shadowColor = light ? 'rgba(8, 32, 42, 0.34)' : 'rgba(1, 7, 12, 0.84)';
    ctx.shadowBlur = 18 * s;
    ctx.shadowOffsetX = 2.5 * s;
    ctx.shadowOffsetY = (4.5 + 3.5 * cosT) * s;
    drawQuad(shDepthPts, light ? 'rgba(10, 36, 46, 0.22)' : 'rgba(2, 9, 14, 0.56)');
    ctx.restore();

    // (b) Tight dark waterline contact ambient occlusion hugging the exact wooden hull edge
    ctx.save();
    ctx.shadowColor = light ? 'rgba(6, 26, 34, 0.42)' : 'rgba(0, 5, 9, 0.92)';
    ctx.shadowBlur = 6 * s;
    drawQuad(
      rbPts,
      light ? 'rgba(10, 32, 40, 0.32)' : 'rgba(1, 6, 10, 0.72)',
      light ? 'rgba(8, 28, 36, 0.38)' : 'rgba(1, 6, 10, 0.78)',
      2.6 * s,
    );
    ctx.restore();

    // Visible weathered wet cedar raft sides (exposed smoothly as camera tilts toward 52°)
    if (sinT > 0.04) {
      for (let i = 0; i < 4; i++) {
        const n = (i + 1) % 4;
        if ((rbPts[i][1] + rbPts[n][1]) * 0.5 > 0) {
          const sideGrad = ctx.createLinearGradient(rtPts[i][0], rtPts[i][1], rbPts[i][0], rbPts[i][1]);
          sideGrad.addColorStop(0, '#4f311d');
          sideGrad.addColorStop(0.55, '#341e11');
          sideGrad.addColorStop(1, '#1a0e07'); // Darker wet wood right at waterline!
          drawQuad([rbPts[i], rbPts[n], rtPts[n], rtPts[i]], sideGrad, 'rgba(12,6,3,0.72)', 0.9 * s);
        }
      }
    }

    // Illuminated wooden raft top deck (aged hinoki/cedar catching warm candlelight spill)
    const deckCenter = project3D(0, 0, 2.8 * s);
    const deckGrad = ctx.createRadialGradient(
      deckCenter[0],
      deckCenter[1],
      5 * s,
      deckCenter[0],
      deckCenter[1],
      raftR * 1.4,
    );
    deckGrad.addColorStop(0, '#9a6539');
    deckGrad.addColorStop(0.55, '#684124');
    deckGrad.addColorStop(0.85, '#462a17');
    deckGrad.addColorStop(1, '#2f1b0e');
    drawQuad(rtPts, deckGrad, `rgba(255, 214, 138, ${(0.34 * flicker).toFixed(3)})`, 1.05 * s);

    // 5 cedar plank seams + 2 subtle transverse cross-battens on the raft deck
    ctx.strokeStyle = 'rgba(18, 9, 4, 0.44)';
    ctx.lineWidth = 0.95 * s;
    for (let p = -2; p <= 2; p++) {
      const py = p * (raftR * 0.38);
      const a = project3D(-raftR + 1.5 * s, py, 2.8 * s);
      const b = project3D(raftR - 1.5 * s, py, 2.8 * s);
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
    }
    for (const bx of [-raftR * 0.72, raftR * 0.72]) {
      const ba = project3D(bx, -raftR + 2 * s, 3.0 * s);
      const bb = project3D(bx, raftR - 2 * s, 3.0 * s);
      ctx.strokeStyle = 'rgba(34, 18, 9, 0.45)';
      ctx.lineWidth = 2.2 * s;
      ctx.beginPath();
      ctx.moveTo(ba[0], ba[1]);
      ctx.lineTo(bb[0], bb[1]);
      ctx.stroke();
    }

    // Translucent Washi paper square lantern (`z = 2.8s .. 42.8s`)
    const baseR = 18.6 * s;
    const topR = 19.4 * s;
    const baseZ = 2.8 * s;
    const topZ = 42.8 * s;

    const bPts = [
      project3D(-baseR, -baseR, baseZ),
      project3D(baseR, -baseR, baseZ),
      project3D(baseR, baseR, baseZ),
      project3D(-baseR, baseR, baseZ),
    ];
    const tPts = [
      project3D(-topR, -topR, topZ),
      project3D(topR, -topR, topZ),
      project3D(topR, topR, topZ),
      project3D(-topR, topR, topZ),
    ];

    // Subtle dark shadow cast by the lantern plinth onto the wooden raft deck
    ctx.save();
    ctx.shadowColor = 'rgba(10, 4, 2, 0.55)';
    ctx.shadowBlur = 4 * s;
    drawQuad(bPts, '#3a2213');
    ctx.restore();

    // Sort 4 Washi walls strictly back-to-front by screen Y depth
    const walls = [0, 1, 2, 3].map((i) => {
      const n = (i + 1) % 4;
      return { i, n, depth: (bPts[i][1] + bPts[n][1]) * 0.5 };
    });
    walls.sort((a, b) => a.depth - b.depth);

    // Illuminated inner floor of the lantern box
    const floorCenter = project3D(0, 0, baseZ);
    const floorGrad = ctx.createRadialGradient(
      floorCenter[0],
      floorCenter[1],
      2 * s,
      floorCenter[0],
      floorCenter[1],
      baseR * 1.45,
    );
    floorGrad.addColorStop(0, `rgba(255, 253, 232, ${(0.98 * flicker).toFixed(3)})`);
    floorGrad.addColorStop(0.45, `rgba(255, 218, 126, ${(0.94 * flicker).toFixed(3)})`);
    floorGrad.addColorStop(1, `rgba(220, 130, 42, ${(0.9 * flicker).toFixed(3)})`);
    drawQuad(bPts, floorGrad);

    // Back 2 inner Washi walls (seen down through the open top!)
    for (let wi = 0; wi < 2; wi++) {
      const { i, n } = walls[wi];
      const bx = (bPts[i][0] + bPts[n][0]) * 0.5;
      const by = (bPts[i][1] + bPts[n][1]) * 0.5;
      const tx = (tPts[i][0] + tPts[n][0]) * 0.5;
      const ty = (tPts[i][1] + tPts[n][1]) * 0.5;
      const innerGrad = ctx.createLinearGradient(bx, by, tx, ty);
      innerGrad.addColorStop(0, `rgba(255, 208, 108, ${(0.88 * flicker).toFixed(3)})`);
      innerGrad.addColorStop(0.55, `rgba(234, 146, 48, ${(0.78 * flicker).toFixed(3)})`);
      innerGrad.addColorStop(1, `rgba(182, 92, 26, ${(0.68 * flicker).toFixed(3)})`);
      drawQuad([bPts[i], bPts[n], tPts[n], tPts[i]], innerGrad, 'rgba(68, 38, 18, 0.62)', 1.15 * s);
    }

    // Realistic candle holder dish + ivory wax pillar + multi-layer flickering teardrop flame inside!
    const dishPos = project3D(0, 0, baseZ + 1.2 * s);
    ctx.save();
    ctx.translate(dishPos[0], dishPos[1]);
    ctx.scale(1, Math.max(0.55, cosT));
    ctx.beginPath();
    ctx.arc(0, 0, 5.8 * s, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(72, 42, 18, 0.55)';
    ctx.fill();
    ctx.restore();

    const waxTopPos = project3D(0, 0, baseZ + 9.2 * s);
    if (sinT > 0.1) {
      ctx.strokeStyle = 'rgba(255, 246, 224, 0.9)';
      ctx.lineWidth = 4.6 * s;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(dishPos[0], dishPos[1]);
      ctx.lineTo(waxTopPos[0], waxTopPos[1]);
      ctx.stroke();
    }

    const flamePos = project3D(
      Math.sin(L.flickerPhase * 1.9) * 1.0 * s,
      Math.cos(L.flickerPhase * 2.3) * 1.0 * s,
      baseZ + 14.5 * s,
    );
    const flameHalo = ctx.createRadialGradient(
      flamePos[0],
      flamePos[1],
      0.8 * s,
      flamePos[0],
      flamePos[1],
      17 * s,
    );
    flameHalo.addColorStop(0, '#ffffff');
    flameHalo.addColorStop(0.24, `rgba(255, 246, 194, ${(0.98 * flicker).toFixed(3)})`);
    flameHalo.addColorStop(0.58, `rgba(255, 182, 62, ${(0.62 * flicker).toFixed(3)})`);
    flameHalo.addColorStop(1, 'rgba(255, 142, 26, 0)');
    ctx.beginPath();
    ctx.arc(flamePos[0], flamePos[1], 17 * s, 0, Math.PI * 2);
    ctx.fillStyle = flameHalo;
    ctx.fill();

    // Front 2 backlit Washi paper walls with realistic subsurface glow & traditional wooden shoji ribs
    const wallEdgeCorners = [
      [-baseR, -baseR],
      [baseR, -baseR],
      [baseR, baseR],
      [-baseR, baseR],
    ] as const;

    for (let wi = 2; wi < 4; wi++) {
      const { i, n } = walls[wi];
      // Candle sits lower-center inside the lantern -> hotspot slightly below wall center!
      const hotX = (bPts[i][0] + bPts[n][0]) * 0.34 + (tPts[i][0] + tPts[n][0]) * 0.16;
      const hotY = (bPts[i][1] + bPts[n][1]) * 0.34 + (tPts[i][1] + tPts[n][1]) * 0.16;
      const cx = (bPts[i][0] + bPts[n][0] + tPts[n][0] + tPts[i][0]) * 0.25;
      const cy = (bPts[i][1] + bPts[n][1] + tPts[n][1] + tPts[i][1]) * 0.25;
      const isBrighter = wi === 3;

      const paperGrad = ctx.createRadialGradient(hotX, hotY, 2.5 * s, cx, cy, 31 * s);
      if (isBrighter) {
        paperGrad.addColorStop(0, `rgba(255, 252, 228, ${(0.96 * flicker).toFixed(3)})`);
        paperGrad.addColorStop(0.38, `rgba(255, 222, 138, ${(0.93 * flicker).toFixed(3)})`);
        paperGrad.addColorStop(0.75, `rgba(236, 158, 66, ${(0.89 * flicker).toFixed(3)})`);
        paperGrad.addColorStop(1, `rgba(196, 112, 38, ${(0.85 * flicker).toFixed(3)})`);
      } else {
        paperGrad.addColorStop(0, `rgba(255, 240, 194, ${(0.92 * flicker).toFixed(3)})`);
        paperGrad.addColorStop(0.45, `rgba(244, 188, 94, ${(0.88 * flicker).toFixed(3)})`);
        paperGrad.addColorStop(0.8, `rgba(210, 130, 48, ${(0.84 * flicker).toFixed(3)})`);
        paperGrad.addColorStop(1, `rgba(168, 88, 28, ${(0.82 * flicker).toFixed(3)})`);
      }
      drawQuad([bPts[i], bPts[n], tPts[n], tPts[i]], paperGrad, '#462815', 1.85 * s);

      // Fine traditional horizontal wood lattice cross-bar + delicate handmade Washi fiber sheen
      if (sinT > 0.16) {
        const zMid = baseZ + (topZ - baseZ) * 0.52;
        const mA = project3D(wallEdgeCorners[i][0], wallEdgeCorners[i][1], zMid);
        const mB = project3D(wallEdgeCorners[n][0], wallEdgeCorners[n][1], zMid);
        ctx.strokeStyle = `rgba(82, 46, 22, ${(0.42 * Math.min(1, sinT * 1.3)).toFixed(3)})`;
        ctx.lineWidth = 1.05 * s;
        ctx.beginPath();
        ctx.moveTo(mA[0], mA[1]);
        ctx.lineTo(mB[0], mB[1]);
        ctx.stroke();

        // Subtle Washi handmade paper fiber texture striations
        ctx.strokeStyle = `rgba(255, 248, 226, ${(0.14 * flicker * sinT).toFixed(3)})`;
        ctx.lineWidth = 0.65 * s;
        for (const frac of [0.26, 0.76]) {
          const zf = baseZ + (topZ - baseZ) * frac;
          const fA = project3D(wallEdgeCorners[i][0], wallEdgeCorners[i][1], zf);
          const fB = project3D(wallEdgeCorners[n][0], wallEdgeCorners[n][1], zf);
          ctx.beginPath();
          ctx.moveTo(fA[0], fA[1]);
          ctx.lineTo(fB[0], fB[1]);
          ctx.stroke();
        }
      }

      // Real brush ink kanji permanently locked to fixed opposing Washi faces (`i === 0` & `i === 2`)
      // with exact affine wall-surface transform so it foreshortens & tilts seamlessly with the paper!
      if ((i === 0 || i === 2) && sinT > 0.22 && s >= 0.75) {
        const edgeX = ((bPts[n][0] - bPts[i][0]) + (tPts[n][0] - tPts[i][0])) * 0.5;
        const edgeY = ((bPts[n][1] - bPts[i][1]) + (tPts[n][1] - tPts[i][1])) * 0.5;
        const downX = ((bPts[i][0] - tPts[i][0]) + (bPts[n][0] - tPts[n][0])) * 0.5;
        const downY = ((bPts[i][1] - tPts[i][1]) + (bPts[n][1] - tPts[n][1])) * 0.5;
        const fullW = 2 * baseR;
        const fullH = topZ - baseZ;
        const facingRatio = Math.hypot(edgeX, edgeY) / Math.max(1, fullW);
        // Smooth grazing-angle visibility fade (zero sudden pop as the wall rotates edge-on!)
        const faceVis = Math.max(0, Math.min(1, (facingRatio - 0.22) / 0.45));
        const pitchVis = Math.max(0, Math.min(1, (sinT - 0.22) / 0.35));
        const inkAlpha = 0.36 * faceVis * pitchVis;
        if (inkAlpha > 0.015) {
          ctx.save();
          // Ensure text reads left-to-right on the visible front face (flip horizontal basis if edgeX < 0)
          const flipX = edgeX < 0 ? -1 : 1;
          ctx.transform(
            (edgeX / fullW) * flipX,
            (edgeY / fullW) * flipX,
            downX / fullH,
            downY / fullH,
            cx,
            cy,
          );
          ctx.fillStyle = `rgba(116, 44, 18, ${inkAlpha.toFixed(3)})`;
          ctx.font = `700 ${Math.round(16 * s)}px 'Gowun Batang', 'Noto Serif KR', serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(L.kanjiMark, 0, 0);
          ctx.restore();
        }
      }
    }

    // Crisp beveled cedar upper rim + warm inner catchlight + 4 substantial wooden corner post caps
    drawQuad(tPts, `rgba(255, 238, 184, ${(0.22 * flicker).toFixed(3)})`, '#482a16', 2.4 * s);
    ctx.strokeStyle = `rgba(255, 236, 178, ${(0.52 * flicker).toFixed(3)})`;
    ctx.lineWidth = 0.8 * s;
    ctx.stroke();

    ctx.fillStyle = '#331c0f';
    for (const [cx, cy] of tPts) {
      ctx.fillRect(cx - 2.0 * s, cy - 2.0 * s, 4.0 * s, 4.0 * s);
    }

    ctx.restore();
    ctx.restore();
  }

  /**
   * Physically accurate wave-crest light refraction:
   * Whenever ANY circular water wave crest rolls through a lantern's light radius,
   * illuminates ONLY the exact curved crest arc inside the light pool with warm shimmering
   * candlelight fading smoothly with distance from the lantern!
   */
  private drawLanternLitWaveCrests(ctx: CanvasRenderingContext2D, light: boolean): void {
    if (this.lanterns.length === 0 || this.waves.length === 0) return;

    ctx.save();
    if (!light) {
      ctx.globalCompositeOperation = 'lighter';
    }

    for (const L of this.lanterns) {
      if (L.opacity <= 0.02) continue;
      const flicker = this.getLanternFlicker(L);
      const lightR = 290 * L.scale;

      for (const wave of this.waves) {
        const t = wave.curT ?? 0;
        const leadR = wave.curR ?? 8;
        const fadeIn = Math.min(1, t * 7.5);
        const fadeOut = Math.pow(1 - t, 1.35);
        const waveStrength = wave.peakAlpha * fadeIn * fadeOut;
        if (waveStrength < 0.015) continue;

        const dx = L.x - wave.x;
        const dy = L.y - wave.y;
        const dist = Math.hypot(dx, dy);
        const ease = 1 - Math.pow(1 - t, 2.75);
        const bandW = wave.crestWidth * (0.65 + 0.55 * ease);

        // Illuminate both leading crest (k=0) and trailing capillary crest (k=1)
        const crestCount = Math.min(2, wave.harmonics);
        for (let k = 0; k < crestCount; k++) {
          const R = k === 0 ? leadR : leadR - bandW * 1.28;
          if (R < 10) continue;
          // Closest distance from lantern center to this wave circle perimeter
          const minDistToCrest = Math.abs(dist - R);
          if (minDistToCrest >= lightR) continue;

          // Compute exact arc angle [a0, a1] of the wave circle that lies inside the lantern's light circle
          let a0 = 0;
          let a1 = Math.PI * 2;
          if (dist > 1 && dist + R > lightR && Math.abs(dist - R) < lightR) {
            const cosHalf = Math.max(
              -1,
              Math.min(1, (dist * dist + R * R - lightR * lightR) / (2 * dist * R)),
            );
            const halfSpan = Math.acos(cosHalf);
            const centerAng = Math.atan2(dy, dx);
            a0 = centerAng - halfSpan;
            a1 = centerAng + halfSpan;
          }

          const alpha =
            Math.min(0.68, waveStrength * (k === 0 ? 1.55 : 0.92)) *
            flicker *
            L.opacity *
            (light ? 0.52 : 0.92);
          if (alpha < 0.015) continue;

          // Radial light gradient centered on the lantern -> bright gold on the near slope, fading smoothly along the arc!
          const grad = ctx.createRadialGradient(L.x, L.y, 12 * L.scale, L.x, L.y, lightR);
          grad.addColorStop(0, `rgba(255, 240, 178, ${alpha.toFixed(3)})`);
          grad.addColorStop(0.38, `rgba(255, 194, 88, ${(alpha * 0.62).toFixed(3)})`);
          grad.addColorStop(0.75, `rgba(232, 134, 42, ${(alpha * 0.22).toFixed(3)})`);
          grad.addColorStop(1, 'rgba(232, 134, 42, 0)');

          // Outer warm diffuse light ribbon along the curved wave slope
          ctx.beginPath();
          ctx.arc(wave.x, wave.y, R, a0, a1);
          ctx.strokeStyle = grad;
          ctx.lineWidth = Math.max(2.2, bandW * (k === 0 ? 0.62 : 0.42));
          ctx.lineCap = 'round';
          ctx.stroke();

          // Thin crisp incandescent specular highlight right on the very ridge of the wave crest
          if (k === 0) {
            const specGrad = ctx.createRadialGradient(L.x, L.y, 10 * L.scale, L.x, L.y, lightR * 0.78);
            specGrad.addColorStop(0, `rgba(255, 252, 224, ${(alpha * 0.72).toFixed(3)})`);
            specGrad.addColorStop(0.5, `rgba(255, 214, 126, ${(alpha * 0.28).toFixed(3)})`);
            specGrad.addColorStop(1, 'rgba(255, 214, 126, 0)');
            ctx.beginPath();
            ctx.arc(wave.x, wave.y, R + bandW * 0.08, a0, a1);
            ctx.strokeStyle = specGrad;
            ctx.lineWidth = 1.65;
            ctx.stroke();
          }
        }
      }
    }

    ctx.restore();
  }

  /** Renders a realistic radial water wave band (bright moonlight crest + shaded trough + capillary harmonics) */
  private drawWaterBand(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    radius: number,
    bandW: number,
    colorRgb: string,
    alpha: number,
    light: boolean,
  ): void {
    const innerR = Math.max(1, radius - bandW);
    const outerR = radius + bandW * 0.65;
    const grad = ctx.createRadialGradient(x, y, innerR, x, y, outerR);
    const troughRgb = light ? '14, 52, 64' : '2, 12, 18';

    grad.addColorStop(0, `rgba(${troughRgb}, 0)`);
    grad.addColorStop(0.28, `rgba(${troughRgb}, ${(alpha * 0.34).toFixed(4)})`);
    grad.addColorStop(0.62, `rgba(${colorRgb}, ${(alpha * 0.72).toFixed(4)})`);
    grad.addColorStop(0.76, `rgba(255, 255, 255, ${(alpha * (light ? 0.45 : 0.62)).toFixed(4)})`);
    grad.addColorStop(0.9, `rgba(${colorRgb}, ${(alpha * 0.25).toFixed(4)})`);
    grad.addColorStop(1, `rgba(${colorRgb}, 0)`);

    ctx.beginPath();
    ctx.arc(x, y, outerR, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();
  }

  /** Step lazy organic wander + bioluminescent breathing cycle for Japanese fireflies (蛍) */
  private stepFireflies(dt: number, w: number, h: number): void {
    for (const f of this.fireflies) {
      f.trailX = f.x;
      f.trailY = f.y;

      // Smooth organic wandering flight (Ornstein-Uhlenbeck-like turn rate)
      f.turnVel += (Math.random() - 0.5) * 2.6 * dt;
      f.turnVel *= Math.exp(-1.8 * dt);
      f.angle += f.turnVel * dt;

      // Very gentle phototaxis toward the nearest warm lantern if close enough
      let nearestL: FloatingLantern | null = null;
      let bestD2 = 240 * 240;
      for (const L of this.lanterns) {
        const dx = L.x - f.x;
        const dy = L.y - f.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2 && d2 > 45 * 45) {
          bestD2 = d2;
          nearestL = L;
        }
      }
      if (nearestL) {
        const targetAng = Math.atan2(nearestL.y - f.y, nearestL.x - f.x);
        let diff = targetAng - f.angle;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        f.angle += diff * 0.22 * dt;
      }

      const sp = f.speed * (0.75 + 0.35 * f.depth);
      f.x += Math.cos(f.angle) * sp * dt;
      f.y += Math.sin(f.angle) * sp * dt;
      f.bobPhase += dt * (1.2 + 0.5 * f.depth);
      f.glowPhase = (f.glowPhase + (dt * Math.PI * 2) / f.glowCycleSec) % (Math.PI * 2);

      // Soft screen wrap
      const m = 32;
      if (f.x < -m) f.x = w + m - 2;
      else if (f.x > w + m) f.x = -m + 2;
      if (f.y < -m) f.y = h + m - 2;
      else if (f.y > h + m) f.y = -m + 2;
    }
  }

  /**
   * Render nocturnal bioluminescent fireflies with true 3D altitude parallax!
   * When the camera tilts from 90° top-down -> 45° oblique view, each firefly arcs upward
   * by `-altZ * sin(theta)` above its water-plane reflection anchored on the tilted pond!
   */
  private drawFireflies(
    waterCtx: CanvasRenderingContext2D,
    airCtx: CanvasRenderingContext2D,
    light: boolean,
    cam: { cosT: number; sinT: number; cy: number },
  ): void {
    if (this.fireflies.length === 0) return;
    const { cosT, sinT, cy } = cam;

    for (const f of this.fireflies) {
      const u = f.glowPhase / (Math.PI * 2);
      if (u > f.dutyCycle) continue;
      const bell = Math.sin((u / f.dutyCycle) * Math.PI);
      const intensity = Math.pow(bell, 1.45);
      if (intensity < 0.02) continue;

      const s = f.depth;
      const alphaScale = light ? 0.38 : 0.92;
      const a = intensity * alphaScale;

      // Water-plane anchor (`z = 0`) vs hovering firefly air position (`z = altZ + bob`)
      const zNow = f.altZ + Math.sin(f.bobPhase) * 6.5;
      const waterY = cy + (f.y - cy) * cosT;
      const airY = waterY - zNow * sinT;

      // 1. Whisper-faint blurred reflection shimmer on the tilted water surface (`z = 0`)
      const refR = (10 + intensity * 8) * s;
      const refY = waterY + 6 * s * (1 - sinT * 0.4);
      const refG = waterCtx.createRadialGradient(f.x, refY, 0.5, f.x, refY, refR);
      refG.addColorStop(0, `rgba(${f.hueRgb}, ${(a * (0.24 + 0.08 * sinT)).toFixed(3)})`);
      refG.addColorStop(1, `rgba(${f.hueRgb}, 0)`);
      waterCtx.save();
      waterCtx.translate(f.x, refY);
      waterCtx.scale(1, Math.max(0.55, cosT));
      waterCtx.beginPath();
      waterCtx.arc(0, 0, refR, 0, Math.PI * 2);
      waterCtx.fillStyle = refG;
      waterCtx.fill();
      waterCtx.restore();

      // 2. Soft atmospheric bioluminescent halo in the air above the pond
      const haloR = (14 + intensity * 12) * s;
      const haloG = airCtx.createRadialGradient(f.x, airY, 0.5, f.x, airY, haloR);
      haloG.addColorStop(0, `rgba(255, 255, 232, ${(a * 0.95).toFixed(3)})`);
      haloG.addColorStop(0.22, `rgba(${f.hueRgb}, ${(a * 0.58).toFixed(3)})`);
      haloG.addColorStop(0.58, `rgba(${f.hueRgb}, ${(a * 0.16).toFixed(3)})`);
      haloG.addColorStop(1, `rgba(${f.hueRgb}, 0)`);
      airCtx.beginPath();
      airCtx.arc(f.x, airY, haloR, 0, Math.PI * 2);
      airCtx.fillStyle = haloG;
      airCtx.fill();

      // 3. Crisp tiny glowing core point
      airCtx.beginPath();
      airCtx.arc(f.x, airY, (1.35 + intensity * 0.85) * s, 0, Math.PI * 2);
      airCtx.fillStyle = `rgba(255, 255, 240, ${Math.min(1, a * 1.1).toFixed(3)})`;
      airCtx.fill();
    }
  }

  private loop(): void {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(() => this.loop());
    const ctx = this.ctx;
    const lCtx = this.lanternCtx;
    if (!ctx || !lCtx) return;

    const w = this.host.clientWidth || window.innerWidth;
    const h = this.host.clientHeight || window.innerHeight;
    const now = performance.now();
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameAt) / 1000));
    this.lastFrameAt = now;
    const light = this.isLightTheme();

    // Smooth critically-damped 3D camera pitch spring (90° top-down <-> 45° oblique swoop!)
    const pitchDiff = this.targetCameraPitch - this.cameraPitch;
    this.cameraPitchVel += (26.0 * pitchDiff - 9.2 * this.cameraPitchVel) * dt;
    this.cameraPitch = Math.max(0, Math.min(1, this.cameraPitch + this.cameraPitchVel * dt));
    if (Math.abs(pitchDiff) < 0.001 && Math.abs(this.cameraPitchVel) < 0.001) {
      this.cameraPitch = this.targetCameraPitch;
      this.cameraPitchVel = 0;
    }
    const cam = this.getCameraTrig();

    // Update active waves & cache current leading radii BEFORE stepping lantern collisions
    for (let i = this.waves.length - 1; i >= 0; i--) {
      const wave = this.waves[i];
      const t = (now - wave.bornAt) / wave.durationMs;
      if (t >= 1) {
        this.waves.splice(i, 1);
        continue;
      }
      const ease = 1 - Math.pow(1 - t, 2.75);
      wave.curT = t;
      wave.curR = 8 + ease * wave.maxR;
    }

    // Step physically grounded lantern rigid-body & wavefront-collision physics + fireflies
    this.stepLanternPhysics(dt, now, w, h, light);
    this.stepFireflies(dt, w, h);

    // 1. Background pond canvas: wave-lit golden crest reflections (on tilted water plane) + 3D lanterns
    lCtx.clearRect(0, 0, w, h);
    const nowSec = now * 0.001;
    lCtx.save();
    lCtx.translate(0, cam.cy);
    lCtx.scale(1, cam.cosT);
    lCtx.translate(0, -cam.cy);
    this.drawLanternLitWaveCrests(lCtx, light);
    lCtx.restore();

    const sortedLanterns = this.lanterns.slice().sort((a, b) => a.y - b.y);
    for (const L of sortedLanterns) {
      this.drawLantern(lCtx, L, nowSec, light, cam);
    }

    // 2. Foreground ripple canvas: water wave bands (foreshortened to 45° plane) + 3D hovering fireflies
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.translate(0, cam.cy);
    ctx.scale(1, cam.cosT);
    ctx.translate(0, -cam.cy);
    for (const wave of this.waves) {
      const t = wave.curT ?? 0;
      const leadR = wave.curR ?? 8;
      const ease = 1 - Math.pow(1 - t, 2.75);
      const fadeIn = Math.min(1, t * 7.5);
      const fadeOut = Math.pow(1 - t, 1.5);
      const baseAlpha = wave.peakAlpha * fadeIn * fadeOut;
      const bandW = wave.crestWidth * (0.65 + 0.55 * ease);

      this.drawWaterBand(ctx, wave.x, wave.y, leadR, bandW, wave.colorRgb, baseAlpha, light);

      for (let k = 1; k < wave.harmonics; k++) {
        const subR = leadR - bandW * (1.28 * k);
        if (subR > 10) {
          this.drawWaterBand(
            ctx,
            wave.x,
            wave.y,
            subR,
            bandW * (0.72 - k * 0.14),
            wave.colorRgb,
            baseAlpha * (0.58 - k * 0.16),
            light,
          );
        }
      }
    }
    this.drawLanternLitWaveCrests(ctx, light);
    ctx.restore();

    // 3D altitude-projected fireflies (swoop upward with true parallax as camera tilts to 45°!)
    this.drawFireflies(lCtx, ctx, light, cam);
  }

  dispose(): void {
    this.disposed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
    window.removeEventListener('resize', this.boundResize);
    this.host.removeEventListener('pointermove', this.boundMove);
    this.host.removeEventListener('pointerdown', this.boundDown);
    this.lanternCanvas.remove();
    this.canvas.remove();
  }
}
