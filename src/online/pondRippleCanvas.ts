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
  /** Base ambient pond stream velocity (updated each frame from divergence-free curl field) */
  flowVx: number;
  flowVy: number;
  /** Individual phase seed so nearby lanterns drift organically rather than in lockstep */
  driftSeed: number;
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

  /** Cached center-crest water-plane anchor (refreshed periodically to avoid per-frame DOM layout) */
  private cachedCrestWater: { x: number; y: number; r: number } | null = null;
  private cachedCrestAt = 0;

  private boundResize: () => void;
  private boundMove: (e: PointerEvent) => void;
  private boundDown: (e: PointerEvent) => void;
  private resizeObserver: ResizeObserver | null = null;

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

    window.addEventListener('resize', this.boundResize, { passive: true });
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(this.host);
    }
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

    // Balanced full-pond spawn slots so lanterns start harmoniously distributed across the entire screen
    const slots: Array<{ rx: number; ry: number; scale: number; fvx: number; fvy: number }> = [
      { rx: 0.11, ry: 0.24, scale: 0.88, fvx: 3.6, fvy: 1.4 },
      { rx: 0.42, ry: 0.17, scale: 0.82, fvx: 3.2, fvy: 1.2 },
      { rx: 0.13, ry: 0.76, scale: 0.86, fvx: 3.4, fvy: -1.3 },
      { rx: 0.56, ry: 0.80, scale: 0.88, fvx: -3.0, fvy: -1.2 },
      { rx: 0.86, ry: 0.22, scale: 0.82, fvx: -3.4, fvy: 1.5 },
      { rx: 0.26, ry: 0.15, scale: 0.80, fvx: 3.4, fvy: 1.1 },
      { rx: 0.87, ry: 0.78, scale: 0.84, fvx: -3.2, fvy: -1.4 },
      { rx: 0.36, ry: 0.82, scale: 0.84, fvx: 3.0, fvy: -1.1 },
      { rx: 0.09, ry: 0.51, scale: 0.84, fvx: 3.2, fvy: 0.9 },
      { rx: 0.89, ry: 0.50, scale: 0.86, fvx: -3.2, fvy: -0.9 },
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
        driftSeed: idx * 1.73 + Math.random() * 1.4,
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
    // Online lobby always renders on the bright sky-white Modern UI stage
    return true;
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

    // Keep all existing lanterns safely inside the resized viewport
    const padX = Math.max(44, Math.min(76, w * 0.055));
    const padTop = Math.max(64, Math.min(92, h * 0.095));
    const padBot = Math.max(74, Math.min(104, h * 0.115));
    for (const L of this.lanterns) {
      L.x = Math.max(padX, Math.min(w - padX, L.x));
      L.y = Math.max(padTop, Math.min(h - padBot, L.y));
    }
    this.cachedCrestAt = 0;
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

  /** Convert viewport client coordinates into local canvas coordinates (handling 90° CW forced landscape) */
  private clientToLocal(clientX: number, clientY: number): { x: number; y: number } {
    const hostRect = this.host.getBoundingClientRect();
    if (document.documentElement.classList.contains('is-online-forced-landscape')) {
      return {
        x: clientY - hostRect.top,
        y: hostRect.right - clientX,
      };
    }
    return {
      x: clientX - hostRect.left,
      y: clientY - hostRect.top,
    };
  }

  private getElementCenter(selector: string): { x: number; y: number } | null {
    const el = this.host.querySelector<HTMLElement>(selector);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return null;
    return this.clientToLocal(r.left + r.width / 2, r.top + r.height / 2);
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

  /** Crisp graphic ripple burst when clicking the Jakyeon center crest */
  emitCrestBurst(clientX?: number, clientY?: number): void {
    const base =
      clientX !== undefined && clientY !== undefined
        ? this.clientToLocal(clientX, clientY)
        : this.getElementCenter('#ol-center-crest') ?? {
            x: (this.host.clientWidth || window.innerWidth) * 0.28,
            y: (this.host.clientHeight || window.innerHeight) * 0.48,
          };

    const palette = [
      { rgb: '18, 138, 250', maxR: 255, dur: 1450, cw: 14, alpha: 0.56, delay: 0, h: 2 },
      { rgb: '56, 189, 248', maxR: 340, dur: 1850, cw: 12, alpha: 0.44, delay: 110, h: 2 },
      { rgb: '18, 184, 157', maxR: 430, dur: 2250, cw: 11, alpha: 0.34, delay: 230, h: 1 },
    ];

    for (const p of palette) {
      this.addWave({
        x: base.x,
        y: this.screenToWaterY(base.y),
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

  emitFromElement(el: Element, _colorRgb = '18, 138, 250'): void {
    const r = el.getBoundingClientRect();
    const pt = this.clientToLocal(r.left + r.width / 2, r.top + r.height / 2);
    const x = pt.x;
    const y = this.screenToWaterY(pt.y);
    this.addWave({
      x,
      y,
      maxR: 150,
      durationMs: 1250,
      crestWidth: 12,
      colorRgb: '18, 138, 250',
      peakAlpha: 0.46,
      harmonics: 2,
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
    const dist = exactCenter ? 0 : Math.random() * 18;
    const x = c.x + Math.cos(angle) * dist;
    const y = this.screenToWaterY(c.y) + Math.sin(angle) * dist;
    const isMint = Math.random() < 0.32;
    this.addWave({
      x,
      y,
      maxR: 230 + Math.random() * 150,
      durationMs: 3200 + Math.random() * 1200,
      crestWidth: 12,
      colorRgb: isMint ? '18, 184, 157' : '18, 138, 250',
      peakAlpha: 0.24,
      harmonics: 2,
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

    const pt = this.clientToLocal(e.clientX, e.clientY);
    const x = pt.x;
    const screenY = pt.y;
    const y = this.screenToWaterY(screenY);
    const dist = Math.hypot(x - this.lastTrailX, screenY - this.lastTrailY);
    const minDistPx = isPressed ? 16 : 110;
    if (dist < minDistPx) return;

    this.lastTrailX = x;
    this.lastTrailY = screenY;
    this.lastTrailAt = now;

    if (isPressed) {
      // Holding click / touch drag: crisp cyan graphic trail rings
      this.addWave({
        x,
        y,
        maxR: 86 + Math.random() * 36,
        durationMs: 1050 + Math.random() * 280,
        crestWidth: 10,
        colorRgb: '18, 138, 250',
        peakAlpha: 0.38,
        harmonics: 2,
      });
    } else {
      // Passive hover: whisper-soft graphic ring
      this.addWave({
        x,
        y,
        maxR: 46 + Math.random() * 20,
        durationMs: 880 + Math.random() * 220,
        crestWidth: 8,
        colorRgb: '56, 189, 248',
        peakAlpha: 0.16,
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
    const pt = this.clientToLocal(e.clientX, e.clientY);
    const x = pt.x;
    const y = this.screenToWaterY(pt.y);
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
      maxR: 156,
      durationMs: 1180,
      crestWidth: 12,
      colorRgb: '18, 138, 250',
      peakAlpha: 0.52,
      harmonics: 2,
    });
  }

  /**
   * Divergence-free 2D curl-noise pond current:
   * Layering a gentle basin-wide gyre with two slowly drifting eddies guarantees
   * incompressible flow (never converges to a single clumping sink) and smooth,
   * organic curving trajectories with zero conveyor-belt linearity.
   */
  private samplePondCurrent(
    x: number,
    y: number,
    nowSec: number,
    w: number,
    h: number,
    seed: number,
  ): { vx: number; vy: number } {
    const u = x / Math.max(1, w);
    const v = y / Math.max(1, h);
    const t = nowSec;
    const streamFn = (uu: number, vv: number): number => {
      // 1. Slow pond-wide gentle basin circulation (period ~94s)
      const g1 = Math.sin(uu * Math.PI) * Math.sin(vv * Math.PI) * Math.cos(t * 0.067 + 0.4);
      // 2. Drifting mid-scale eddy A
      const g2 =
        0.58 *
        Math.sin((uu * 2.05 + t * 0.039) * Math.PI) *
        Math.cos((vv * 1.85 - t * 0.031) * Math.PI);
      // 3. Secondary subtle cross-eddy B
      const g3 = 0.34 * Math.cos((uu * 2.7 - vv * 2.2 + t * 0.051) * Math.PI);
      return g1 + g2 + g3;
    };
    const eps = 0.012;
    const dPsiDv = (streamFn(u, v + eps) - streamFn(u, v - eps)) / (2 * eps);
    const dPsiDu = (streamFn(u + eps, v) - streamFn(u - eps, v)) / (2 * eps);
    const gain = 2.65;
    // Tiny per-lantern breeze wander so nearby lanterns move naturally with subtle independence
    const breezeX = Math.cos(t * 0.19 + seed) * 1.7;
    const breezeY = Math.sin(t * 0.16 + seed * 1.37) * 1.5;
    return {
      vx: dPsiDv * gain + breezeX,
      vy: -dPsiDu * gain + breezeY,
    };
  }

  /**
   * Physically grounded shallow-water rigid-body & wavefront-collision physics:
   *  - Expanding wave crests strike lantern hulls ONCE at exact wavefront arrival
   *  - Divergence-free curving pond currents + soft shore-eddy containment (stays inside viewport!)
   *  - 2-tier natural spacing: long-range gentle dispersion (anti-clumping) + close raft buoyancy
   *  - Gentle flow deflection around the center emblem so lanterns stay visible around the scene
   */
  private stepLanternPhysics(dt: number, now: number, w: number, h: number, light: boolean): void {
    const activeWaveIds = new Set<number>();
    for (const wave of this.waves) activeWaveIds.add(wave.id);
    const nowSec = now * 0.001;

    // Refresh cached center crest anchor at most twice per second
    if (now - this.cachedCrestAt > 500) {
      this.cachedCrestAt = now;
      const el = this.host.querySelector<HTMLElement>('#ol-center-crest');
      if (el) {
        const r = el.getBoundingClientRect();
        if (r.width > 20 && r.height > 20) {
          const pt = this.clientToLocal(r.left + r.width * 0.5, r.top + r.height * 0.5);
          this.cachedCrestWater = {
            x: pt.x,
            y: this.screenToWaterY(pt.y),
            r: Math.max(r.width, r.height) * 0.48,
          };
        } else {
          this.cachedCrestWater = null;
        }
      } else {
        this.cachedCrestWater = null;
      }
    }

    // Safe visible pond interior (guaranteed inside viewport in both 90° top-down and 52° tilted views)
    const padX = Math.max(46, Math.min(80, w * 0.055));
    const padTop = Math.max(66, Math.min(96, h * 0.095));
    const padBot = Math.max(76, Math.min(108, h * 0.115));
    const minX = padX;
    const maxX = Math.max(minX + 40, w - padX);
    const minY = padTop;
    const maxY = Math.max(minY + 40, h - padBot);
    const shoreX = Math.max(82, Math.min(165, w * 0.12));
    const shoreY = Math.max(72, Math.min(135, h * 0.14));
    // Hard-invisible safety cushion so even rapid user click waves never eject a lantern off-screen
    const hardMinX = Math.max(26, padX * 0.55);
    const hardMaxX = Math.max(hardMinX + 40, w - hardMinX);
    const hardMinY = Math.max(42, padTop * 0.58);
    const hardMaxY = Math.max(hardMinY + 40, h - Math.max(48, padBot * 0.58));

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
              maxR: 54 + Math.min(64, energy * 76),
              durationMs: 880 + Math.min(520, energy * 420),
              crestWidth: 8,
              colorRgb: '56, 189, 248',
              peakAlpha: Math.min(0.34, 0.14 + energy * 0.28),
              harmonics: 1,
              isReflected: true,
            });
          }
        }
      }

      // 2. Organic divergence-free pond current + gentle viscosity coupling
      const cur = this.samplePondCurrent(L.x, L.y, nowSec, w, h, L.driftSeed);
      L.flowVx = cur.vx;
      L.flowVy = cur.vy;

      const drag = Math.exp(-1.55 * dt);
      const excessVx = (L.vx - L.flowVx) * drag;
      const excessVy = (L.vy - L.flowVy) * drag;
      L.vx = L.flowVx + excessVx;
      L.vy = L.flowVy + excessVy;

      // 2b. Soft Pond-Shore Eddy Containment (smoothly curves lanterns back along the bank — no hard bounce!)
      let steerAx = 0;
      let steerAy = 0;
      const dLeft = L.x - minX;
      if (dLeft < shoreX) {
        const t = Math.max(0, Math.min(1.6, (shoreX - dLeft) / shoreX));
        steerAx += t * t * 18.0;
        steerAy += t * 5.2; // Gentle clockwise shore swirl
      }
      const dRight = maxX - L.x;
      if (dRight < shoreX) {
        const t = Math.max(0, Math.min(1.6, (shoreX - dRight) / shoreX));
        steerAx -= t * t * 18.0;
        steerAy -= t * 5.2;
      }
      const dTop = L.y - minY;
      if (dTop < shoreY) {
        const t = Math.max(0, Math.min(1.6, (shoreY - dTop) / shoreY));
        steerAy += t * t * 18.0;
        steerAx -= t * 5.2;
      }
      const dBot = maxY - L.y;
      if (dBot < shoreY) {
        const t = Math.max(0, Math.min(1.6, (shoreY - dBot) / shoreY));
        steerAy -= t * t * 18.0;
        steerAx += t * 5.2;
      }

      // 2c. Gentle hydrodynamic deflection around the center crest halo so lanterns flow gracefully around it
      if (this.cachedCrestWater) {
        const cdx = L.x - this.cachedCrestWater.x;
        const cdy = L.y - this.cachedCrestWater.y;
        const cDist = Math.hypot(cdx, cdy);
        const clearR = this.cachedCrestWater.r + L.radius * 1.15;
        if (cDist > 1 && cDist < clearR) {
          const ct = 1 - cDist / clearR;
          const nx = cdx / cDist;
          const ny = cdy / cDist;
          // Outward radial nudge + subtle tangential glide around the emblem
          steerAx += (nx * ct * ct * 15.0) + (-ny * ct * 4.5);
          steerAy += (ny * ct * ct * 15.0) + (nx * ct * 4.5);
        }
      }

      L.vx += steerAx * dt;
      L.vy += steerAy * dt;

      // Clamp max drift speed so lanterns always glide serenely like real wood on water
      const speed = Math.hypot(L.vx, L.vy);
      if (speed > 84) {
        const s = 84 / speed;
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

      L.x += (L.vx + Math.sin(L.bobPhase * 0.7) * 1.8) * dt;
      L.y += (L.vy + Math.cos(L.bobPhase * 0.6) * 1.5) * dt;

      // 4. Micro wake ripples when a pushed lantern glides swiftly across the water
      const excessSpeed = Math.hypot(excessVx, excessVy);
      if (excessSpeed > 18 && now - L.lastWakeAt > 260 && this.waves.length < 70) {
        L.lastWakeAt = now;
        const dirX = L.vx / Math.max(1, speed);
        const dirY = L.vy / Math.max(1, speed);
        this.addWave({
          x: L.x - dirX * L.radius * 0.75,
          y: L.y - dirY * L.radius * 0.75,
          maxR: 36 + Math.min(32, excessSpeed * 0.55),
          durationMs: 820,
          crestWidth: 6.5,
          colorRgb: '56, 189, 248',
          peakAlpha: Math.min(0.22, 0.09 + excessSpeed * 0.0025),
          harmonics: 1,
          isReflected: true,
        });
      }

      // 4b. Calm randomized graphic micro-ripples gently radiating from each drifting lantern
      if (now >= L.nextSelfRippleAt && L.opacity > 0.72) {
        const densityScale = Math.max(1, this.lanterns.length / 4);
        L.nextSelfRippleAt = now + (9500 + Math.random() * 14000) * densityScale;
        if (this.waves.length < 60 && document.visibilityState !== 'hidden') {
          const jitterAng = Math.random() * Math.PI * 2;
          const jitterR = Math.random() * (L.radius * 0.35);
          const isMintTint = Math.random() < 0.45;
          this.addWave({
            x: L.x + Math.cos(jitterAng) * jitterR,
            y: L.y + Math.sin(jitterAng) * jitterR,
            maxR: (44 + Math.random() * 54) * L.scale,
            durationMs: 2100 + Math.random() * 1300,
            crestWidth: 7,
            colorRgb: isMintTint ? '18, 184, 157' : '18, 138, 250',
            peakAlpha: 0.14 + Math.random() * 0.06,
            harmonics: Math.random() < 0.35 ? 2 : 1,
            isReflected: true,
          });
          // Subtle natural micro-tilt as the wooden raft bobs on a breeze
          L.tiltVx += (Math.random() - 0.5) * 0.42;
          L.tiltVy += (Math.random() - 0.5) * 0.42;
        }
      }

      // 5. Soft outer safety cushion (guarantees lanterns stay inside screen even after strong wave pushes)
      if (L.x < hardMinX) {
        L.x = hardMinX;
        if (L.vx < 0) L.vx *= -0.25;
      } else if (L.x > hardMaxX) {
        L.x = hardMaxX;
        if (L.vx > 0) L.vx *= -0.25;
      }
      if (L.y < hardMinY) {
        L.y = hardMinY;
        if (L.vy < 0) L.vy *= -0.25;
      } else if (L.y > hardMaxY) {
        L.y = hardMaxY;
        if (L.vy > 0) L.vy *= -0.25;
      }

      if (L.opacity < 1) {
        L.opacity = Math.min(1, L.opacity + dt * 0.9);
      }
    }

    // 6. 2-Tier Hydrodynamic Lantern Dispersion & Raft Separation (prevents clumping & overlapping!)
    const pondArea = Math.max(120_000, (maxX - minX) * (maxY - minY));
    const idealSpacing = Math.max(
      145,
      Math.min(280, Math.sqrt(pondArea / Math.max(4, this.lanterns.length)) * 0.68),
    );
    for (let i = 0; i < this.lanterns.length; i++) {
      for (let j = i + 1; j < this.lanterns.length; j++) {
        const a = this.lanterns[i];
        const b = this.lanterns[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy);
        if (dist <= 0.01) continue;
        const nx = dx / dist;
        const ny = dy / dist;

        // Tier A: Long-range gentle mutual dispersion + subtle swirl so lanterns stay harmoniously spread out
        if (dist < idealSpacing) {
          const t = 1 - dist / idealSpacing;
          const pushAcc = t * t * 14.5 * dt;
          const swirlAcc = t * 2.2 * dt;
          a.vx -= nx * pushAcc - ny * swirlAcc;
          a.vy -= ny * pushAcc + nx * swirlAcc;
          b.vx += nx * pushAcc - ny * swirlAcc;
          b.vy += ny * pushAcc + nx * swirlAcc;
        }

        // Tier B: Close buoyant raft collision (never overlap)
        const minDist = (a.radius + b.radius) * 1.65;
        if (dist < minDist) {
          const overlap = (minDist - dist) * 0.5;
          a.x -= nx * overlap * 0.35;
          a.y -= ny * overlap * 0.35;
          b.x += nx * overlap * 0.35;
          b.y += ny * overlap * 0.35;
          const repulse = Math.min(16, overlap * 1.3);
          a.vx -= nx * repulse * dt * 7;
          a.vy -= ny * repulse * dt * 7;
          b.vx += nx * repulse * dt * 7;
          b.vy += ny * repulse * dt * 7;
          a.waveExcite = Math.min(1, a.waveExcite + 0.1);
          b.waveExcite = Math.min(1, b.waveExcite + 0.1);
        }
      }
    }
  }

  private getLanternFlicker(L: FloatingLantern): number {
    return (
      0.94 +
      Math.sin(L.flickerPhase) * 0.055 +
      Math.sin(L.flickerPhase * 2.37 + 1.1) * 0.038 +
      Math.sin(L.flickerPhase * 5.13 + 2.4) * 0.022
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
    // Live inner flame sway vector & coupled water-surface light breathing
    const flameSwayX =
      Math.sin(L.flickerPhase * 1.9) + Math.sin(L.flickerPhase * 3.7 + 0.8) * 0.42;
    const flameSwayY =
      Math.cos(L.flickerPhase * 2.3) + Math.sin(L.flickerPhase * 4.1 + 1.9) * 0.38;
    const waterPulse = Math.max(
      0.64,
      Math.min(1.28, 0.92 + (flicker - 0.94) * 2.75 + Math.sin(L.bobPhase * 1.35) * 0.045),
    );
    const bobScale = 1 + Math.sin(L.bobPhase) * (0.012 + L.waveExcite * 0.018) * cosT;
    const bobRise = Math.sin(L.bobPhase) * (1.8 + L.waveExcite * 2.4) * s * sinT;
    const sx = L.x;
    const sy = cy + (L.y - cy) * cosT + bobRise;

    ctx.save();
    ctx.globalAlpha = L.opacity;

    // ------------------------------------------------------------------
    // 1. Flame-Synced Warm Golden Water Glow Pool (breathes & sways with the inner candle!)
    // ------------------------------------------------------------------
    ctx.save();
    ctx.translate(sx, sy);
    ctx.scale(1, cosT);

    const glowOffX = (flameSwayX * 4.0 + L.tiltX * 8.0) * s;
    const glowOffY = (flameSwayY * 3.2 + L.tiltY * 8.0) * s;
    const glowR = 96 * s * (0.86 + waterPulse * 0.22);
    const poolGrad = ctx.createRadialGradient(glowOffX, glowOffY, 5 * s, glowOffX * 0.45, glowOffY * 0.45, glowR);
    poolGrad.addColorStop(0, `rgba(255, 212, 118, ${(0.2 * waterPulse).toFixed(3)})`);
    poolGrad.addColorStop(0.36, `rgba(248, 180, 74, ${(0.095 * waterPulse).toFixed(3)})`);
    poolGrad.addColorStop(0.72, `rgba(232, 146, 48, ${(0.03 * waterPulse).toFixed(3)})`);
    poolGrad.addColorStop(1, 'rgba(220, 132, 42, 0)');
    ctx.beginPath();
    ctx.arc(glowOffX * 0.45, glowOffY * 0.45, glowR, 0, Math.PI * 2);
    ctx.fillStyle = poolGrad;
    ctx.fill();

    // Inner liquid shimmer core right around the raft that dances in 1:1 sync with the flame
    const coreR = 46 * s * (0.84 + waterPulse * 0.24);
    const coreGrad = ctx.createRadialGradient(glowOffX * 1.15, glowOffY * 1.15, 2 * s, glowOffX * 0.7, glowOffY * 0.7, coreR);
    coreGrad.addColorStop(0, `rgba(255, 236, 168, ${(0.13 * waterPulse).toFixed(3)})`);
    coreGrad.addColorStop(0.55, `rgba(255, 194, 90, ${(0.055 * waterPulse).toFixed(3)})`);
    coreGrad.addColorStop(1, 'rgba(255, 174, 68, 0)');
    ctx.beginPath();
    ctx.arc(glowOffX * 0.7, glowOffY * 0.7, coreR, 0, Math.PI * 2);
    ctx.fillStyle = coreGrad;
    ctx.fill();
    ctx.restore();

    // Soft warm shimmering water reflection beneath the floating raft (sways with flame & water ripples)
    if (sinT > 0.04) {
      ctx.save();
      const refOffX = flameSwayX * 3.0 * s;
      const refY = sy + 12 * s * sinT;
      const refW = 36 * s * (0.88 + waterPulse * 0.16);
      const refH = 13.5 * s * Math.max(0.5, sinT) * (0.9 + waterPulse * 0.14);
      const shadowGrad = ctx.createRadialGradient(sx + refOffX, refY, 3 * s, sx + refOffX * 0.5, refY, refW * 1.1);
      shadowGrad.addColorStop(0, `rgba(218, 148, 52, ${(0.15 * sinT * waterPulse).toFixed(3)})`);
      shadowGrad.addColorStop(0.55, `rgba(190, 126, 46, ${(0.065 * sinT * waterPulse).toFixed(3)})`);
      shadowGrad.addColorStop(1, 'rgba(180, 122, 46, 0)');
      ctx.beginPath();
      ctx.ellipse(sx + refOffX * 0.5, refY, refW, refH, 0, 0, Math.PI * 2);
      ctx.fillStyle = shadowGrad;
      ctx.fill();

      // Delicate undulating golden reflection bands on the oblique water surface
      for (let ri = 0; ri < 3; ri++) {
        const bandY = refY + (7 + ri * 7.5) * s * sinT;
        const bandSway = Math.sin(nowSec * (2.2 + ri * 0.65) + L.flickerPhase + ri * 1.4) * (3.2 + ri * 1.4) * s;
        const bandW = (18 - ri * 4.0) * s * (0.86 + waterPulse * 0.18);
        const bandAlpha = (0.11 - ri * 0.03) * sinT * waterPulse;
        if (bandAlpha > 0.01) {
          ctx.beginPath();
          ctx.ellipse(sx + refOffX * 0.7 + bandSway, bandY, bandW, 2.2 * s * sinT, 0, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(255, 206, 108, ${bandAlpha.toFixed(3)})`;
          ctx.fill();
        }
      }
      ctx.restore();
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

    // Soft clean warm shadow under the wooden raft on the bright sky canvas
    ctx.save();
    ctx.shadowColor = 'rgba(130, 88, 38, 0.22)';
    ctx.shadowBlur = 12 * s;
    ctx.shadowOffsetX = 1.5 * s;
    ctx.shadowOffsetY = (3.0 + 2.0 * cosT) * s;
    drawQuad(rbPts, 'rgba(120, 78, 32, 0.16)');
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
      flameSwayX * 1.15 * s,
      flameSwayY * 1.05 * s,
      baseZ + (14.5 + (waterPulse - 0.92) * 2.2) * s,
    );
    const flameR = 17.5 * s * (0.86 + waterPulse * 0.18);
    const flameHalo = ctx.createRadialGradient(
      flamePos[0],
      flamePos[1],
      0.8 * s,
      flamePos[0],
      flamePos[1],
      flameR,
    );
    flameHalo.addColorStop(0, '#ffffff');
    flameHalo.addColorStop(0.24, `rgba(255, 246, 194, ${(0.98 * flicker).toFixed(3)})`);
    flameHalo.addColorStop(0.58, `rgba(255, 182, 62, ${(0.64 * flicker).toFixed(3)})`);
    flameHalo.addColorStop(1, 'rgba(255, 142, 26, 0)');
    ctx.beginPath();
    ctx.arc(flamePos[0], flamePos[1], flameR, 0, Math.PI * 2);
    ctx.fillStyle = flameHalo;
    ctx.fill();

    // Front 2 backlit Washi paper walls with realistic subsurface glow & traditional wooden shoji ribs
    const wallEdgeCorners = [
      [-baseR, -baseR],
      [baseR, -baseR],
      [baseR, baseR],
      [-baseR, baseR],
    ] as const;

    const wallOutwardNormals: ReadonlyArray<readonly [number, number]> = [
      [0, -1],
      [1, 0],
      [0, 1],
      [-1, 0],
    ];
    const lerpCh = (a: number, b: number, t: number) => Math.round(a + (b - a) * t);

    for (let wi = 2; wi < 4; wi++) {
      const { i, n } = walls[wi];
      // Candle sits lower-center inside the lantern -> hotspot slightly below wall center!
      const hotX = (bPts[i][0] + bPts[n][0]) * 0.34 + (tPts[i][0] + tPts[n][0]) * 0.16;
      const hotY = (bPts[i][1] + bPts[n][1]) * 0.34 + (tPts[i][1] + tPts[n][1]) * 0.16;
      const cx = (bPts[i][0] + bPts[n][0] + tPts[n][0] + tPts[i][0]) * 0.25;
      const cy = (bPts[i][1] + bPts[n][1] + tPts[n][1] + tPts[i][1]) * 0.25;

      // Smooth continuous shading from rotated wall normal (eliminates discrete 45° snap between front faces!)
      const [lnx, lny] = wallOutwardNormals[i];
      const wnx = lnx * cosY - lny * sinY;
      const wny = lnx * sinY + lny * cosY;
      // Camera-facing & subtle directional catchlight: smoothly maps [-1..1] -> [0..1]
      const facingDot = Math.max(0, Math.min(1, wny * 0.85 + wnx * 0.22 + 0.18));
      const lit = facingDot * facingDot * (3 - 2 * facingDot); // smoothstep

      const paperGrad = ctx.createRadialGradient(hotX, hotY, 2.5 * s, cx, cy, 31 * s);
      paperGrad.addColorStop(
        0,
        `rgba(255, ${lerpCh(242, 252, lit)}, ${lerpCh(198, 228, lit)}, ${((0.92 + 0.04 * lit) * flicker).toFixed(3)})`,
      );
      paperGrad.addColorStop(
        0.42,
        `rgba(${lerpCh(244, 255, lit)}, ${lerpCh(190, 222, lit)}, ${lerpCh(96, 138, lit)}, ${((0.88 + 0.05 * lit) * flicker).toFixed(3)})`,
      );
      paperGrad.addColorStop(
        0.78,
        `rgba(${lerpCh(212, 236, lit)}, ${lerpCh(132, 158, lit)}, ${lerpCh(48, 66, lit)}, ${((0.84 + 0.05 * lit) * flicker).toFixed(3)})`,
      );
      paperGrad.addColorStop(
        1,
        `rgba(${lerpCh(170, 196, lit)}, ${lerpCh(90, 112, lit)}, ${lerpCh(28, 38, lit)}, ${((0.82 + 0.03 * lit) * flicker).toFixed(3)})`,
      );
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

  /** Clean graphic ripple ring (crisp cyan/sky/mint circular stroke matching the Modern UI preview) */
  private drawWaterBand(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    radius: number,
    bandW: number,
    colorRgb: string,
    alpha: number,
    _light: boolean,
  ): void {
    if (radius < 2 || alpha <= 0.008) return;
    const strokeW = Math.max(1.25, Math.min(2.6, bandW * 0.16));

    // Crisp primary graphic ring
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(${colorRgb}, ${Math.min(0.75, alpha * 1.15).toFixed(4)})`;
    ctx.lineWidth = strokeW;
    ctx.stroke();

    // Delicate inner graphic echo ring
    if (radius > 16) {
      ctx.beginPath();
      ctx.arc(x, y, radius - Math.max(5, bandW * 0.55), 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(${colorRgb}, ${(alpha * 0.32).toFixed(4)})`;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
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

    // Step physically grounded lantern rigid-body & wavefront-collision physics
    this.stepLanternPhysics(dt, now, w, h, light);

    // 1. Background lantern layer: 3D floating wooden/washi lanterns with warm halo
    lCtx.clearRect(0, 0, w, h);
    const nowSec = now * 0.001;
    const sortedLanterns = this.lanterns.slice().sort((a, b) => a.y - b.y);
    for (const L of sortedLanterns) {
      this.drawLantern(lCtx, L, nowSec, light, cam);
    }

    // 2. Foreground graphic ripple layer: crisp concentric rings (foreshortened cleanly on 45° tilt)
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
        const subR = leadR - bandW * (1.55 * k);
        if (subR > 10) {
          this.drawWaterBand(
            ctx,
            wave.x,
            wave.y,
            subR,
            bandW * (0.72 - k * 0.14),
            wave.colorRgb,
            baseAlpha * (0.52 - k * 0.14),
            light,
          );
        }
      }
    }
    ctx.restore();
  }

  dispose(): void {
    this.disposed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
    window.removeEventListener('resize', this.boundResize);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.host.removeEventListener('pointermove', this.boundMove);
    this.host.removeEventListener('pointerdown', this.boundDown);
    this.lanternCanvas.remove();
    this.canvas.remove();
  }
}
