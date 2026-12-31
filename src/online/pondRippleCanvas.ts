/**
 * Fluid Clear-Pond Water Ripple Engine (`pondRippleCanvas.ts`) for 작연(雀宴) Online Lobby.
 *
 * Renders realistic multi-band fluid water wave packets (bright specular moonlight crest,
 * soft refractive dark trough, and trailing dispersive capillary harmonics) across a
 * crystal-clear jade pond surface:
 *  - Organic randomized-cadence ripples radiating from the Jakyeon center crest
 *  - Dramatic cascading splash ("촥촥") when clicking the Jakyeon crest
 *  - Smooth cursor-following water-wake ripples on pointer movement
 *  - Crisp dispersive click ripples anywhere on the online lobby
 *  - Independent harmonious-period waves anchored to the EXACT center of each `.orb-enter`
 *    (단위전 3.2s / 대회전 4.5s / 우인전 5.9s)
 */

interface FluidWavePacket {
  x: number;
  y: number;
  maxR: number;
  bornAt: number;
  durationMs: number;
  crestWidth: number;
  colorRgb: string;
  peakAlpha: number;
  harmonics: number; // 1..3 trailing capillary wave rings
}

export class PondRippleCanvas {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private host: HTMLElement;
  private waves: FluidWavePacket[] = [];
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
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'ol-ripple-canvas';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.ctx = this.canvas.getContext('2d');
    this.host.appendChild(this.canvas);

    this.boundResize = () => this.resize();
    this.boundMove = (e) => this.handlePointerMove(e);
    this.boundDown = (e) => this.handlePointerDown(e);

    this.resize();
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
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    if (this.ctx) {
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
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

  private addWave(w: Omit<FluidWavePacket, 'bornAt'> & { delayMs?: number }): void {
    const delay = w.delayMs ?? 0;
    if (delay > 0) {
      this.scheduleTimeout(() => this.addWave({ ...w, delayMs: 0 }), delay);
      return;
    }
    if (this.waves.length > 64) {
      this.waves.shift();
    }
    this.waves.push({
      x: w.x,
      y: w.y,
      maxR: w.maxR,
      bornAt: performance.now(),
      durationMs: w.durationMs,
      crestWidth: w.crestWidth,
      colorRgb: w.colorRgb,
      peakAlpha: w.peakAlpha,
      harmonics: w.harmonics,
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
        maxR: 76 + Math.random() * 42,
        durationMs: 1250 + Math.random() * 380,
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
    this.addWave({
      x,
      y,
      maxR: 155,
      durationMs: 1500,
      crestWidth: 14,
      colorRgb: light ? '24, 128, 142' : '212, 246, 244',
      peakAlpha: light ? 0.42 : 0.48,
      harmonics: 3,
    });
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

    // Subtle shaded water trough behind the crest -> bright refracted specular crest -> smooth fade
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
    if (!ctx) return;

    const w = this.host.clientWidth || window.innerWidth;
    const h = this.host.clientHeight || window.innerHeight;
    ctx.clearRect(0, 0, w, h);

    const now = performance.now();
    const light = this.isLightTheme();

    for (let i = this.waves.length - 1; i >= 0; i--) {
      const wave = this.waves[i];
      const t = (now - wave.bornAt) / wave.durationMs;
      if (t >= 1) {
        this.waves.splice(i, 1);
        continue;
      }
      // Natural shallow-water dispersion easing
      const ease = 1 - Math.pow(1 - t, 2.75);
      const leadR = 8 + ease * wave.maxR;
      const fadeIn = Math.min(1, t * 7.5);
      const fadeOut = Math.pow(1 - t, 1.5);
      const baseAlpha = wave.peakAlpha * fadeIn * fadeOut;
      const bandW = wave.crestWidth * (0.65 + 0.55 * ease);

      // Leading main wave crest + trough
      this.drawWaterBand(ctx, wave.x, wave.y, leadR, bandW, wave.colorRgb, baseAlpha, light);

      // Trailing dispersive capillary harmonics (makes it look like real clear pond water!)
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
    this.canvas.remove();
  }
}
