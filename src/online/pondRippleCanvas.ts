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
  /** Warm tint variation (amber-gold / honey-ivory / soft vermilion-gold) */
  warmHue: number;
  kanjiMark: string;
  hitWaveIds: Set<number>;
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
      warmHue: 30 + (idx % 3) * 5,
      kanjiMark: LANTERN_MARKS[idx % LANTERN_MARKS.length],
      hitWaveIds: new Set<number>(),
    }));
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

  /** Renders a realistic Japanese Toro Nagashi (灯籠流し) lantern + underwater glow + wave-sheared water reflection */
  private drawLantern(ctx: CanvasRenderingContext2D, L: FloatingLantern, nowSec: number, light: boolean): void {
    const s = L.scale;
    // Natural candle flicker combining 3 incommensurate sine harmonics
    const flicker =
      0.94 +
      Math.sin(L.flickerPhase) * 0.045 +
      Math.sin(L.flickerPhase * 2.37 + 1.1) * 0.03 +
      Math.sin(L.flickerPhase * 5.13 + 2.4) * 0.018;
    const bobY = Math.sin(L.bobPhase) * (1.8 + L.waveExcite * 2.6) * s;
    const x = L.x;
    const y = L.y + bobY;

    ctx.save();
    ctx.globalAlpha = L.opacity;

    // ------------------------------------------------------------------
    // 1. Warm Underwater Ambient Glow Pool (diffuses candlelight on jade water!)
    // ------------------------------------------------------------------
    const glowR = 132 * s * (0.96 + flicker * 0.06);
    const poolGrad = ctx.createRadialGradient(x, y + 6 * s, 4 * s, x, y + 10 * s, glowR);
    if (light) {
      poolGrad.addColorStop(0, `rgba(255, 198, 92, ${(0.34 * flicker).toFixed(3)})`);
      poolGrad.addColorStop(0.32, `rgba(244, 162, 58, ${(0.14 * flicker).toFixed(3)})`);
      poolGrad.addColorStop(1, 'rgba(244, 162, 58, 0)');
    } else {
      poolGrad.addColorStop(0, `rgba(255, 206, 112, ${(0.46 * flicker).toFixed(3)})`);
      poolGrad.addColorStop(0.28, `rgba(245, 152, 54, ${(0.22 * flicker).toFixed(3)})`);
      poolGrad.addColorStop(0.62, `rgba(196, 112, 36, ${(0.075 * flicker).toFixed(3)})`);
      poolGrad.addColorStop(1, 'rgba(180, 96, 28, 0)');
    }
    ctx.beginPath();
    ctx.arc(x, y + 10 * s, glowR, 0, Math.PI * 2);
    ctx.fillStyle = poolGrad;
    ctx.fill();

    // ------------------------------------------------------------------
    // 2. Shimmering Wave-Sheared Water Reflection Column Below the Lantern
    // ------------------------------------------------------------------
    const sliceCount = 10;
    const swayAmp = (2.6 + L.waveExcite * 7.5) * s;
    for (let i = 0; i < sliceCount; i++) {
      const p = i / (sliceCount - 1);
      const ry = y + (16 + i * 5.6) * s;
      const rw = (22 - p * 12) * s * (0.9 + Math.sin(nowSec * 3.1 + i * 0.9 + L.bobPhase) * 0.14);
      const rh = (2.6 + p * 1.4) * s;
      const shearX =
        Math.sin(nowSec * (2.6 + L.waveExcite * 2.2) + i * 0.85 + L.bobPhase) * swayAmp * (0.35 + p * 0.85) +
        L.tiltX * (12 * p) * s;
      const refAlpha = (1 - p) * (light ? 0.24 : 0.42) * flicker;
      ctx.beginPath();
      ctx.ellipse(x + shearX, ry, Math.max(2, rw), rh, 0, 0, Math.PI * 2);
      ctx.fillStyle = i < 3 ? `rgba(255, 224, 146, ${refAlpha.toFixed(3)})` : `rgba(246, 162, 62, ${refAlpha.toFixed(3)})`;
      ctx.fill();
    }

    // ------------------------------------------------------------------
    // 3. Wooden Cypress Raft Base + Contact Shadow (rotates & rocks!)
    // ------------------------------------------------------------------
    ctx.save();
    ctx.translate(x, y);
    // Subtle physical rocking skew when waves strike the hull
    ctx.transform(1, L.tiltY * 0.26, L.tiltX * 0.22, 1, 0, 0);

    // Soft dark contact shadow right on the water surface
    ctx.beginPath();
    ctx.ellipse(0, 7 * s, 26 * s, 11.5 * s, 0, 0, Math.PI * 2);
    ctx.fillStyle = light ? 'rgba(12, 38, 46, 0.24)' : 'rgba(2, 10, 15, 0.54)';
    ctx.fill();

    // Subtle warm water meniscus ring around the floating wood base
    ctx.beginPath();
    ctx.ellipse(0, 6.5 * s, 24.5 * s, 10.5 * s, 0, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(255, 214, 134, ${(0.28 * flicker).toFixed(3)})`;
    ctx.lineWidth = 1.1 * s;
    ctx.stroke();

    // Isometric square cypress raft (`목재 뗏목`) oriented by yaw
    const cosY = Math.cos(L.yaw) * 0.88;
    const sinY = Math.sin(L.yaw) * 0.88;
    const raftR = 20.5 * s;
    const squash = 0.44; // 3/4 overhead pond perspective
    const project = (lx: number, ly: number, lz = 0): [number, number] => {
      const rx = lx * cosY - ly * sinY;
      const ry = lx * sinY + ly * cosY;
      return [rx, ry * squash - lz];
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
        ctx.stroke();
      }
    };

    // Raft base (dark weathered cedar wood)
    const r0 = project(-raftR, -raftR, -2 * s);
    const r1 = project(raftR, -raftR, -2 * s);
    const r2 = project(raftR, raftR, -2 * s);
    const r3 = project(-raftR, raftR, -2 * s);
    const rt0 = project(-raftR, -raftR, 1.5 * s);
    const rt1 = project(raftR, -raftR, 1.5 * s);
    const rt2 = project(raftR, raftR, 1.5 * s);
    const rt3 = project(-raftR, raftR, 1.5 * s);

    drawQuad([r0, r1, r2, r3], '#22160f');
    // Draw visible front sides of raft thickness
    const raftCorners = [
      [r0, r1, rt1, rt0],
      [r1, r2, rt2, rt1],
      [r2, r3, rt3, rt2],
      [r3, r0, rt0, rt3],
    ];
    for (const face of raftCorners) {
      const avgY = (face[0][1] + face[1][1]) * 0.5;
      if (avgY > 0) drawQuad(face, '#3b2416', 'rgba(18,10,6,0.6)', 0.8 * s);
    }
    drawQuad([rt0, rt1, rt2, rt3], '#523421', 'rgba(255, 206, 128, 0.3)', 0.9 * s);

    // ------------------------------------------------------------------
    // 4. Translucent Washi Paper Square Lantern Body (和紙 灯籠)
    // ------------------------------------------------------------------
    const boxR = 13.8 * s;
    const boxH = 27.5 * s;
    const baseZ = 1.5 * s;
    const topZ = baseZ + boxH;

    const bPts = [
      project(-boxR, -boxR, baseZ),
      project(boxR, -boxR, baseZ),
      project(boxR, boxR, baseZ),
      project(-boxR, boxR, baseZ),
    ];
    const tPts = [
      project(-boxR, -boxR, topZ),
      project(boxR, -boxR, topZ),
      project(boxR, boxR, topZ),
      project(-boxR, boxR, topZ),
    ];

    // Sort 4 lantern walls back-to-front by their screen-space Y depth
    const walls = [0, 1, 2, 3].map((i) => {
      const n = (i + 1) % 4;
      const depth = (bPts[i][1] + bPts[n][1]) * 0.5;
      return { i, n, depth };
    });
    walls.sort((a, b) => a.depth - b.depth);

    // Back 2 inner walls (slightly warmer deep amber glow seen through open top!)
    for (let wi = 0; wi < 2; wi++) {
      const { i, n } = walls[wi];
      drawQuad(
        [bPts[i], bPts[n], tPts[n], tPts[i]],
        `rgba(232, 134, 38, ${(0.55 * flicker).toFixed(3)})`,
        'rgba(78, 44, 22, 0.55)',
        0.9 * s,
      );
    }

    // Incandescent candle core glowing inside the lantern!
    const coreX = 0;
    const coreY = -(baseZ + boxH * 0.42);
    const coreGrad = ctx.createRadialGradient(coreX, coreY, 1 * s, coreX, coreY, 15 * s);
    coreGrad.addColorStop(0, `rgba(255, 253, 232, ${(0.95 * flicker).toFixed(3)})`);
    coreGrad.addColorStop(0.45, `rgba(255, 212, 114, ${(0.72 * flicker).toFixed(3)})`);
    coreGrad.addColorStop(1, 'rgba(244, 146, 42, 0)');
    ctx.beginPath();
    ctx.arc(coreX, coreY, 15 * s, 0, Math.PI * 2);
    ctx.fillStyle = coreGrad;
    ctx.fill();

    // Front 2 visible Washi paper walls with wooden cedar lattice frame
    for (let wi = 2; wi < 4; wi++) {
      const { i, n } = walls[wi];
      const cx = (bPts[i][0] + bPts[n][0] + tPts[n][0] + tPts[i][0]) * 0.25;
      const cy = (bPts[i][1] + bPts[n][1] + tPts[n][1] + tPts[i][1]) * 0.25;
      const isBrighterFace = wi === 3;

      const paperGrad = ctx.createRadialGradient(cx, cy + 3 * s, 1.5 * s, cx, cy, 20 * s);
      if (isBrighterFace) {
        paperGrad.addColorStop(0, `rgba(255, 248, 216, ${(0.96 * flicker).toFixed(3)})`);
        paperGrad.addColorStop(0.55, `rgba(255, 214, 128, ${(0.92 * flicker).toFixed(3)})`);
        paperGrad.addColorStop(1, `rgba(232, 156, 68, ${(0.88 * flicker).toFixed(3)})`);
      } else {
        paperGrad.addColorStop(0, `rgba(255, 236, 184, ${(0.92 * flicker).toFixed(3)})`);
        paperGrad.addColorStop(0.6, `rgba(242, 184, 92, ${(0.88 * flicker).toFixed(3)})`);
        paperGrad.addColorStop(1, `rgba(206, 128, 48, ${(0.84 * flicker).toFixed(3)})`);
      }
      drawQuad([bPts[i], bPts[n], tPts[n], tPts[i]], paperGrad, '#4a2c18', 1.45 * s);

      // Subtle traditional kanji watermark on the front-most Washi face
      if (isBrighterFace && s >= 0.8) {
        const faceW = Math.hypot(bPts[n][0] - bPts[i][0], bPts[n][1] - bPts[i][1]);
        if (faceW > 11 * s) {
          ctx.save();
          ctx.translate(cx, cy + 0.5 * s);
          ctx.fillStyle = 'rgba(136, 56, 26, 0.34)';
          ctx.font = `700 ${Math.round(10.5 * s)}px 'Gowun Batang', 'Noto Serif KR', serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(L.kanjiMark, 0, 0);
          ctx.restore();
        }
      }
    }

    // Crisp open top cedar rim + warm upward glow
    drawQuad(tPts, `rgba(255, 236, 178, ${(0.36 * flicker).toFixed(3)})`, '#5e3820', 1.4 * s);

    ctx.restore();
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

    // Step physically grounded lantern rigid-body & wavefront-collision physics
    this.stepLanternPhysics(dt, now, w, h, light);

    // 1. Render Toro Nagashi lanterns + warm water glow + wave-sheared reflections on background canvas
    lCtx.clearRect(0, 0, w, h);
    const nowSec = now * 0.001;
    // Draw back-to-front by Y coordinate for natural depth sorting
    const sortedLanterns = this.lanterns.slice().sort((a, b) => a.y - b.y);
    for (const L of sortedLanterns) {
      this.drawLantern(lCtx, L, nowSec, light);
    }

    // 2. Render fluid water wave packets + reflected hull waves on foreground surface canvas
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
