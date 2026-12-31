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

    // Opening clear-pond ripples from the Jakyeon center crest
    this.scheduleTimeout(() => this.emitAmbientCrestRipple(true), 120);
    this.scheduleTimeout(() => this.emitAmbientCrestRipple(false), 680);
    this.scheduleNextAmbientCrest();

    // Distinct mystical wave cadences anchored directly on `.orb-enter`
    this.startOrbPulseLoop('#ol-btn-ranked .orb-enter', 3200, 400, '166, 232, 246');
    this.startOrbPulseLoop('#ol-btn-tournament .orb-enter', 4500, 1550, '248, 208, 148');
    this.startOrbPulseLoop('#ol-btn-friend .orb-enter', 5900, 2750, '142, 238, 218');

    this.lastFrameAt = performance.now();
    this.loop();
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

  /** Spawn 3~5 Japanese Toro Nagashi lanterns gently drifting across open pond corridors */
  private initLanterns(): void {
    const w = Math.max(360, this.host.clientWidth || window.innerWidth);
    const h = Math.max(480, this.host.clientHeight || window.innerHeight);
    const isNarrow = w < 760;

    // Carefully chosen perimeter & open-water coordinates so lanterns float gracefully around the UI
    const presets: Array<{ rx: number; ry: number; scale: number; fvx: number; fvy: number }> = isNarrow
      ? [
          { rx: 0.14, ry: 0.22, scale: 0.88, fvx: 4.8, fvy: 1.6 },
          { rx: 0.86, ry: 0.34, scale: 0.94, fvx: -4.2, fvy: 2.1 },
          { rx: 0.2, ry: 0.82, scale: 0.84, fvx: 5.2, fvy: -1.4 },
        ]
      : [
          { rx: 0.08, ry: 0.24, scale: 1.0, fvx: 6.2, fvy: 1.4 },
          { rx: 0.45, ry: 0.16, scale: 0.86, fvx: 5.0, fvy: 2.0 },
          { rx: 0.91, ry: 0.28, scale: 0.96, fvx: -4.8, fvy: 2.4 },
          { rx: 0.11, ry: 0.78, scale: 0.92, fvx: 5.8, fvy: -1.5 },
          { rx: 0.88, ry: 0.81, scale: 1.05, fvx: -5.4, fvy: -1.8 },
        ];

    const now = performance.now();
    this.lanterns = presets.map((p, idx) => ({
      x: w * p.rx,
      y: h * p.ry,
      vx: p.fvx,
      vy: p.fvy,
      flowVx: p.fvx,
      flowVy: p.fvy,
      yaw: (idx * 0.48 - 0.35) * 0.6,
      yawVel: 0,
      tiltX: 0,
      tiltY: 0,
      tiltVx: 0,
      tiltVy: 0,
      radius: 22 * p.scale,
      scale: p.scale,
      bobPhase: Math.random() * Math.PI * 2,
      flickerPhase: Math.random() * Math.PI * 2,
      waveExcite: 0.15,
      opacity: 1,
      lastWakeAt: 0,
      nextSelfRippleAt: now + 900 + idx * 1150 + Math.random() * 2400,
      warmHue: 30 + (idx % 3) * 5,
      kanjiMark: LANTERN_MARKS[idx % LANTERN_MARKS.length],
      hitWaveIds: new Set<number>(),
    }));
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
            maxR: 118 + Math.random() * 24,
            durationMs: Math.min(periodMs * 0.85, 3100),
            crestWidth: 13,
            colorRgb: this.isLightTheme() ? '24, 118, 132' : colorRgb,
            peakAlpha: 0.42,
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
    const nextMs = 950 + Math.random() * 1450;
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
    const y = e.clientY - hostRect.top;
    const dist = Math.hypot(x - this.lastTrailX, y - this.lastTrailY);
    const minDistPx = isPressed ? 16 : 110;
    if (dist < minDistPx) return;

    this.lastTrailX = x;
    this.lastTrailY = y;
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
    const y = e.clientY - hostRect.top;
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

      // 4b. Organic randomized buoyancy micro-ripples naturally radiating from each drifting lantern
      if (now >= L.nextSelfRippleAt && L.opacity > 0.72) {
        L.nextSelfRippleAt = now + 2400 + Math.random() * 4800;
        if (this.waves.length < 72 && document.visibilityState !== 'hidden') {
          const jitterAng = Math.random() * Math.PI * 2;
          const jitterR = Math.random() * (L.radius * 0.42);
          const isWarmTint = Math.random() < 0.65;
          this.addWave({
            x: L.x + Math.cos(jitterAng) * jitterR,
            y: L.y + Math.sin(jitterAng) * jitterR,
            maxR: (46 + Math.random() * 68) * L.scale,
            durationMs: 1650 + Math.random() * 1450,
            crestWidth: 7 + Math.random() * 4.5,
            colorRgb: light
              ? isWarmTint
                ? '172, 128, 58'
                : '34, 134, 146'
              : isWarmTint
                ? '242, 218, 162'
                : '172, 234, 232',
            peakAlpha: (light ? 0.14 : 0.18) + Math.random() * 0.08,
            harmonics: Math.random() < 0.45 ? 2 : 1,
            isReflected: true,
          });
          // Subtle natural micro-tilt as the wooden raft bobs on a breeze
          L.tiltVx += (Math.random() - 0.5) * 0.45;
          L.tiltVy += (Math.random() - 0.5) * 0.45;
        }
      }

      // 5. Graceful pond boundary wrap with smooth edge fade
      const pad = 54;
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
   * Renders a true 90° top-down Japanese Toro Nagashi (灯籠流し) lantern viewed straight from above:
   *  - 360° warm pond light pool + 4-way soft Washi side-projection glow (dimmer along the 4 corner posts)
   *  - True 1:1 square cypress plank raft with wet meniscus rim & water shadow
   *  - Zenith-parallax open-top Washi paper lantern (tilt shifts the upper rim subtly to reveal lit inner walls)
   *  - Glowing candle saucer & live flickering flame visible right down the open top
   */
  private drawLantern(ctx: CanvasRenderingContext2D, L: FloatingLantern, nowSec: number, light: boolean): void {
    const s = L.scale;
    const flicker = this.getLanternFlicker(L);
    // Subtle vertical heave in top-down view translates to tiny breathing scale (±2%)
    const bobScale = 1 + Math.sin(L.bobPhase) * (0.014 + L.waveExcite * 0.022);
    const x = L.x;
    const y = L.y;

    ctx.save();
    ctx.globalAlpha = L.opacity;

    // ------------------------------------------------------------------
    // 1. Physically Soft Ambient Underwater Diffusion (zero sharp polygons!)
    //    Inverse-square multi-stop radial falloff + 4 ultra-soft blurred paper side-lobes
    // ------------------------------------------------------------------
    const glowR = 188 * s * (0.97 + flicker * 0.05);
    const poolGrad = ctx.createRadialGradient(x, y, 4 * s, x, y, glowR);
    if (light) {
      poolGrad.addColorStop(0, `rgba(255, 212, 118, ${(0.34 * flicker).toFixed(3)})`);
      poolGrad.addColorStop(0.18, `rgba(248, 178, 72, ${(0.21 * flicker).toFixed(3)})`);
      poolGrad.addColorStop(0.45, `rgba(232, 144, 48, ${(0.085 * flicker).toFixed(3)})`);
      poolGrad.addColorStop(0.75, `rgba(212, 122, 38, ${(0.025 * flicker).toFixed(3)})`);
      poolGrad.addColorStop(1, 'rgba(200, 112, 34, 0)');
    } else {
      poolGrad.addColorStop(0, `rgba(255, 224, 142, ${(0.44 * flicker).toFixed(3)})`);
      poolGrad.addColorStop(0.16, `rgba(250, 180, 74, ${(0.28 * flicker).toFixed(3)})`);
      poolGrad.addColorStop(0.38, `rgba(230, 138, 44, ${(0.13 * flicker).toFixed(3)})`);
      poolGrad.addColorStop(0.68, `rgba(182, 98, 28, ${(0.042 * flicker).toFixed(3)})`);
      poolGrad.addColorStop(1, 'rgba(156, 78, 22, 0)');
    }
    ctx.beginPath();
    ctx.arc(x, y, glowR, 0, Math.PI * 2);
    ctx.fillStyle = poolGrad;
    ctx.fill();

    // Subtle organic ambient diffusion lobes outside the 4 translucent Washi faces
    // (pure soft radial gradients — zero straight edges — gently modulated by water swells)
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(L.yaw);
    const lobeOffset = 22 * s;
    const lobeR = 64 * s * (0.94 + flicker * 0.08);
    const lobeAlpha = (light ? 0.11 : 0.16) * flicker;
    for (let side = 0; side < 4; side++) {
      const ang = (side * Math.PI) / 2;
      const swell = 1 + Math.sin(nowSec * 1.9 + side * 1.7 + L.bobPhase) * (0.08 + L.waveExcite * 0.12);
      const lx = Math.cos(ang) * lobeOffset * swell;
      const ly = Math.sin(ang) * lobeOffset * swell;
      const lg = ctx.createRadialGradient(lx, ly, 2 * s, lx, ly, lobeR * swell);
      lg.addColorStop(0, `rgba(255, 226, 152, ${lobeAlpha.toFixed(3)})`);
      lg.addColorStop(0.45, `rgba(244, 162, 58, ${(lobeAlpha * 0.42).toFixed(3)})`);
      lg.addColorStop(1, 'rgba(232, 138, 42, 0)');
      ctx.beginPath();
      ctx.arc(lx, ly, lobeR * swell, 0, Math.PI * 2);
      ctx.fillStyle = lg;
      ctx.fill();
    }

    // Subtle organic water micro-shimmer patches hugging the raft (asymmetric & breathing)
    const shimmerBase = (light ? 0.09 : 0.16) * flicker * (0.65 + L.waveExcite * 0.7);
    for (let m = 0; m < 3; m++) {
      const ma = nowSec * (0.35 + m * 0.18) * (m % 2 === 0 ? 1 : -1) + L.bobPhase + m * 2.1;
      const mr = (24 + m * 9) * s + Math.sin(nowSec * 2.1 + m * 1.6 + L.bobPhase) * 3 * s;
      const mx = Math.cos(ma) * mr;
      const my = Math.sin(ma) * mr;
      const blobR = (10 + m * 3.5) * s;
      const bg = ctx.createRadialGradient(mx, my, 1, mx, my, blobR);
      bg.addColorStop(0, `rgba(255, 232, 166, ${(shimmerBase * (0.85 - m * 0.2)).toFixed(3)})`);
      bg.addColorStop(1, 'rgba(255, 212, 128, 0)');
      ctx.beginPath();
      ctx.arc(mx, my, blobR, 0, Math.PI * 2);
      ctx.fillStyle = bg;
      ctx.fill();
    }

    // ------------------------------------------------------------------
    // 2. Top-Down Square Cypress Wood Raft (`목재 뗏목`)
    // ------------------------------------------------------------------
    ctx.scale(bobScale, bobScale);
    const raftR = 19.5 * s;

    // Soft underwater shadow halo
    ctx.save();
    ctx.shadowColor = light ? 'rgba(10, 36, 44, 0.34)' : 'rgba(1, 8, 13, 0.76)';
    ctx.shadowBlur = 12 * s;
    ctx.shadowOffsetX = 1.5 * s;
    ctx.shadowOffsetY = 2.5 * s;
    ctx.fillStyle = '#332014';
    ctx.beginPath();
    ctx.roundRect(-raftR, -raftR, raftR * 2, raftR * 2, 2.8 * s);
    ctx.fill();
    ctx.restore();

    // Cypress deck illuminated by warm lantern spill
    const deckGrad = ctx.createRadialGradient(0, 0, 5 * s, 0, 0, raftR * 1.4);
    deckGrad.addColorStop(0, '#784c2c');
    deckGrad.addColorStop(0.68, '#53341f');
    deckGrad.addColorStop(1, '#311d11');
    ctx.fillStyle = deckGrad;
    ctx.beginPath();
    ctx.roundRect(-raftR, -raftR, raftR * 2, raftR * 2, 2.6 * s);
    ctx.fill();

    // Delicate wooden raft plank seams
    ctx.strokeStyle = 'rgba(20, 10, 5, 0.42)';
    ctx.lineWidth = 0.85 * s;
    for (let p = -1; p <= 1; p++) {
      const py = p * (raftR * 0.48);
      ctx.beginPath();
      ctx.moveTo(-raftR + 1.5 * s, py);
      ctx.lineTo(raftR - 1.5 * s, py);
      ctx.stroke();
    }

    // Glowing wet meniscus edge around the floating wood raft
    ctx.strokeStyle = `rgba(255, 214, 136, ${(0.34 * flicker).toFixed(3)})`;
    ctx.lineWidth = 1.0 * s;
    ctx.beginPath();
    ctx.roundRect(-raftR, -raftR, raftR * 2, raftR * 2, 2.6 * s);
    ctx.stroke();

    // ------------------------------------------------------------------
    // 3. Top-Down Open-Top Washi Paper Lantern with Physical Zenith Parallax
    // ------------------------------------------------------------------
    const baseR = 13.4 * s;
    const topR = 14.2 * s; // Slightly wider at top from overhead perspective!
    // Rotate world tilt into lantern's local yaw frame so tilt shifts upper rim accurately!
    const cosN = Math.cos(-L.yaw);
    const sinN = Math.sin(-L.yaw);
    const lTiltX = L.tiltX * cosN - L.tiltY * sinN;
    const lTiltY = L.tiltX * sinN + L.tiltY * cosN;
    const shiftX = lTiltX * 11 * s;
    const shiftY = lTiltY * 11 * s;

    const bCorners: Array<[number, number]> = [
      [-baseR, -baseR],
      [baseR, -baseR],
      [baseR, baseR],
      [-baseR, baseR],
    ];
    const tCorners: Array<[number, number]> = [
      [-topR + shiftX, -topR + shiftY],
      [topR + shiftX, -topR + shiftY],
      [topR + shiftX, topR + shiftY],
      [-topR + shiftX, topR + shiftY],
    ];

    // Illuminated translucent inner floor of the open lantern box
    const floorGrad = ctx.createRadialGradient(0, 0, 1.5 * s, 0, 0, baseR * 1.45);
    floorGrad.addColorStop(0, `rgba(255, 253, 232, ${(0.98 * flicker).toFixed(3)})`);
    floorGrad.addColorStop(0.42, `rgba(255, 218, 126, ${(0.94 * flicker).toFixed(3)})`);
    floorGrad.addColorStop(1, `rgba(226, 138, 46, ${(0.9 * flicker).toFixed(3)})`);
    ctx.fillStyle = floorGrad;
    ctx.fillRect(-baseR, -baseR, baseR * 2, baseR * 2);

    // 4 Washi paper side walls connecting base -> top rim (visible as thin glowing trapezoidal bands when rocked!)
    for (let i = 0; i < 4; i++) {
      const n = (i + 1) % 4;
      const wallGrad = ctx.createLinearGradient(
        (bCorners[i][0] + bCorners[n][0]) * 0.5,
        (bCorners[i][1] + bCorners[n][1]) * 0.5,
        (tCorners[i][0] + tCorners[n][0]) * 0.5,
        (tCorners[i][1] + tCorners[n][1]) * 0.5,
      );
      wallGrad.addColorStop(0, `rgba(255, 226, 146, ${(0.94 * flicker).toFixed(3)})`);
      wallGrad.addColorStop(1, `rgba(246, 186, 88, ${(0.88 * flicker).toFixed(3)})`);
      ctx.beginPath();
      ctx.moveTo(bCorners[i][0], bCorners[i][1]);
      ctx.lineTo(bCorners[n][0], bCorners[n][1]);
      ctx.lineTo(tCorners[n][0], tCorners[n][1]);
      ctx.lineTo(tCorners[i][0], tCorners[i][1]);
      ctx.closePath();
      ctx.fillStyle = wallGrad;
      ctx.fill();
    }

    // Center candle saucer + warm flickering teardrop flame viewed straight from above
    const flameJitterX = Math.sin(L.flickerPhase * 1.9) * 0.9 * s + shiftX * 0.25;
    const flameJitterY = Math.cos(L.flickerPhase * 2.3) * 0.9 * s + shiftY * 0.25;
    ctx.beginPath();
    ctx.arc(0, 0, 4.4 * s, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(128, 72, 24, 0.35)';
    ctx.fill();

    const flameHalo = ctx.createRadialGradient(
      flameJitterX,
      flameJitterY,
      0.5 * s,
      flameJitterX,
      flameJitterY,
      9.5 * s,
    );
    flameHalo.addColorStop(0, '#ffffff');
    flameHalo.addColorStop(0.28, `rgba(255, 244, 182, ${(0.98 * flicker).toFixed(3)})`);
    flameHalo.addColorStop(0.65, `rgba(255, 178, 56, ${(0.52 * flicker).toFixed(3)})`);
    flameHalo.addColorStop(1, 'rgba(255, 152, 32, 0)');
    ctx.beginPath();
    ctx.arc(flameJitterX, flameJitterY, 9.5 * s, 0, Math.PI * 2);
    ctx.fillStyle = flameHalo;
    ctx.fill();

    // Crisp dark cedar upper wooden rim + 4 corner posts
    ctx.beginPath();
    ctx.moveTo(tCorners[0][0], tCorners[0][1]);
    ctx.lineTo(tCorners[1][0], tCorners[1][1]);
    ctx.lineTo(tCorners[2][0], tCorners[2][1]);
    ctx.lineTo(tCorners[3][0], tCorners[3][1]);
    ctx.closePath();
    ctx.strokeStyle = '#4e2f1b';
    ctx.lineWidth = 2.0 * s;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Warm inner bevel catchlight along the top wooden frame
    ctx.strokeStyle = `rgba(255, 234, 174, ${(0.52 * flicker).toFixed(3)})`;
    ctx.lineWidth = 0.7 * s;
    ctx.stroke();

    // 4 square cedar corner post caps
    ctx.fillStyle = '#382012';
    for (const [cx, cy] of tCorners) {
      ctx.fillRect(cx - 1.55 * s, cy - 1.55 * s, 3.1 * s, 3.1 * s);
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
      const lightR = 230 * L.scale;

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
      f.glowPhase = (f.glowPhase + (dt * Math.PI * 2) / f.glowCycleSec) % (Math.PI * 2);

      // Soft screen wrap
      const m = 32;
      if (f.x < -m) f.x = w + m - 2;
      else if (f.x > w + m) f.x = -m + 2;
      if (f.y < -m) f.y = h + m - 2;
      else if (f.y > h + m) f.y = -m + 2;
    }
  }

  /** Render nocturnal bioluminescent fireflies + faint water-surface reflection beneath each glowing insect */
  private drawFireflies(
    waterCtx: CanvasRenderingContext2D,
    airCtx: CanvasRenderingContext2D,
    light: boolean,
  ): void {
    if (this.fireflies.length === 0) return;

    for (const f of this.fireflies) {
      // Normalized position 0..1 inside the bioluminescent cycle
      const u = f.glowPhase / (Math.PI * 2);
      if (u > f.dutyCycle) continue; // Quiet dark flight interval (like real Genji-botaru!)
      // Smooth bell-shaped breathing luminescence: 0 -> 1 -> 0
      const bell = Math.sin((u / f.dutyCycle) * Math.PI);
      const intensity = Math.pow(bell, 1.45);
      if (intensity < 0.02) continue;

      const s = f.depth;
      const alphaScale = light ? 0.38 : 0.92;
      const a = intensity * alphaScale;

      // 1. Whisper-faint blurred reflection shimmer on the dark water surface directly below the firefly
      const refY = f.y + 10 * s;
      const refR = (10 + intensity * 8) * s;
      const refG = waterCtx.createRadialGradient(f.x, refY, 0.5, f.x, refY, refR);
      refG.addColorStop(0, `rgba(${f.hueRgb}, ${(a * 0.24).toFixed(3)})`);
      refG.addColorStop(1, `rgba(${f.hueRgb}, 0)`);
      waterCtx.beginPath();
      waterCtx.arc(f.x, refY, refR, 0, Math.PI * 2);
      waterCtx.fillStyle = refG;
      waterCtx.fill();

      // 2. Soft atmospheric bioluminescent halo in the air above the pond
      const haloR = (14 + intensity * 12) * s;
      const haloG = airCtx.createRadialGradient(f.x, f.y, 0.5, f.x, f.y, haloR);
      haloG.addColorStop(0, `rgba(255, 255, 232, ${(a * 0.95).toFixed(3)})`);
      haloG.addColorStop(0.22, `rgba(${f.hueRgb}, ${(a * 0.58).toFixed(3)})`);
      haloG.addColorStop(0.58, `rgba(${f.hueRgb}, ${(a * 0.16).toFixed(3)})`);
      haloG.addColorStop(1, `rgba(${f.hueRgb}, 0)`);
      airCtx.beginPath();
      airCtx.arc(f.x, f.y, haloR, 0, Math.PI * 2);
      airCtx.fillStyle = haloG;
      airCtx.fill();

      // 3. Crisp tiny glowing core point
      airCtx.beginPath();
      airCtx.arc(f.x, f.y, (1.35 + intensity * 0.85) * s, 0, Math.PI * 2);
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

    // 1. Background pond canvas: wave-lit golden crest reflections + top-down Toro Nagashi lanterns
    lCtx.clearRect(0, 0, w, h);
    const nowSec = now * 0.001;
    this.drawLanternLitWaveCrests(lCtx, light);
    const sortedLanterns = this.lanterns.slice().sort((a, b) => a.y - b.y);
    for (const L of sortedLanterns) {
      this.drawLantern(lCtx, L, nowSec, light);
    }

    // 2. Foreground ripple canvas: fluid water wave bands + golden crest glints + fireflies
    ctx.clearRect(0, 0, w, h);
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
    // Warm crest shimmer riding rolling waves + bioluminescent fireflies (and their water reflections)
    this.drawLanternLitWaveCrests(ctx, light);
    this.drawFireflies(lCtx, ctx, light);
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
