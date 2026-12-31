/**
 * Interactive Still-Water Pond Ripple Canvas Engine (`pondRippleCanvas.ts`) for 작연(雀宴) Online Lobby.
 *
 * Implements:
 *  - Organic randomized-cadence concentric ripples emanating from the Jakyeon center crest
 *  - Dramatic multi-ring cascading burst ("촥촥") when clicking the Jakyeon crest
 *  - Smooth cursor-following water-trail ripples on mouse/pointer movement
 *  - Crisp dual-ring click ripples anywhere on the online lobby
 *  - Dedicated orb-enter ripple bursts aligned directly to `.orb-enter`
 */

interface WaterRing {
  x: number;
  y: number;
  r: number;
  maxR: number;
  bornAt: number;
  durationMs: number;
  lineWidth: number;
  colorRgb: string;
  peakAlpha: number;
  doubleRing?: boolean;
}

export class PondRippleCanvas {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private host: HTMLElement;
  private rings: WaterRing[] = [];
  private rafId: number | null = null;
  private ambientTimer: ReturnType<typeof setTimeout> | null = null;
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

    // Seed initial gentle rings from center crest
    setTimeout(() => {
      if (!this.disposed) this.emitAmbientCrestRipple();
    }, 180);
    this.scheduleNextAmbient();
    this.loop();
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

  private getCrestCenter(): { x: number; y: number } {
    const hostRect = this.host.getBoundingClientRect();
    const crest = this.host.querySelector<HTMLElement>('#ol-center-crest');
    if (crest) {
      const r = crest.getBoundingClientRect();
      if (r.width > 10 && r.height > 10) {
        return {
          x: r.left - hostRect.left + r.width / 2,
          y: r.top - hostRect.top + r.height / 2,
        };
      }
    }
    return {
      x: (this.host.clientWidth || window.innerWidth) * 0.28,
      y: (this.host.clientHeight || window.innerHeight) * 0.5,
    };
  }

  private addRing(ring: Omit<WaterRing, 'r' | 'bornAt'> & { delayMs?: number }): void {
    const delay = ring.delayMs ?? 0;
    if (delay > 0) {
      setTimeout(() => {
        if (!this.disposed) {
          this.addRing({ ...ring, delayMs: 0 });
        }
      }, delay);
      return;
    }
    if (this.rings.length > 72) {
      this.rings.shift();
    }
    this.rings.push({
      x: ring.x,
      y: ring.y,
      r: 4,
      maxR: ring.maxR,
      bornAt: performance.now(),
      durationMs: ring.durationMs,
      lineWidth: ring.lineWidth,
      colorRgb: ring.colorRgb,
      peakAlpha: ring.peakAlpha,
      doubleRing: ring.doubleRing,
    });
  }

  /** Dramatic cascading burst ("촥촥") when clicking the Jakyeon crest icon */
  emitCrestBurst(clientX?: number, clientY?: number): void {
    const hostRect = this.host.getBoundingClientRect();
    const base =
      clientX !== undefined && clientY !== undefined
        ? { x: clientX - hostRect.left, y: clientY - hostRect.top }
        : this.getCrestCenter();

    const palette = [
      { rgb: '242, 226, 186', maxR: 340, dur: 2200, lw: 1.7, alpha: 0.48, delay: 0 },
      { rgb: '217, 56, 41', maxR: 250, dur: 1950, lw: 1.3, alpha: 0.34, delay: 95 },
      { rgb: '176, 214, 226', maxR: 460, dur: 2700, lw: 1.45, alpha: 0.36, delay: 200 },
      { rgb: '234, 220, 192', maxR: 580, dur: 3250, lw: 1.15, alpha: 0.25, delay: 340 },
      { rgb: '148, 196, 214', maxR: 680, dur: 3700, lw: 0.95, alpha: 0.18, delay: 500 },
    ];
    for (const p of palette) {
      this.addRing({
        x: base.x,
        y: base.y,
        maxR: p.maxR,
        durationMs: p.dur,
        lineWidth: p.lw,
        colorRgb: p.rgb,
        peakAlpha: p.alpha,
        delayMs: p.delay,
        doubleRing: true,
      });
    }
  }

  /** Emit a ripple directly from an arbitrary element's center (e.g. `.orb-enter`) */
  emitFromElement(el: Element, colorRgb = '238, 224, 196'): void {
    const hostRect = this.host.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const x = r.left - hostRect.left + r.width / 2;
    const y = r.top - hostRect.top + r.height / 2;
    this.addRing({ x, y, maxR: 150, durationMs: 1450, lineWidth: 1.5, colorRgb, peakAlpha: 0.42 });
    this.addRing({
      x,
      y,
      maxR: 220,
      durationMs: 1900,
      lineWidth: 1.05,
      colorRgb: '165, 208, 222',
      peakAlpha: 0.26,
      delayMs: 140,
    });
  }

  private emitAmbientCrestRipple(): void {
    const c = this.getCrestCenter();
    // Subtle random offset around the Jakyeon crest so ripples feel alive & organic
    const jitterX = (Math.random() - 0.5) * 34;
    const jitterY = (Math.random() - 0.5) * 34;
    const isWarm = Math.random() < 0.38;
    const maxR = 240 + Math.random() * 280;
    const dur = 3600 + Math.random() * 2400;
    this.addRing({
      x: c.x + jitterX,
      y: c.y + jitterY,
      maxR,
      durationMs: dur,
      lineWidth: 1.1 + Math.random() * 0.45,
      colorRgb: isWarm ? '234, 214, 174' : '156, 202, 218',
      peakAlpha: 0.2 + Math.random() * 0.12,
      doubleRing: Math.random() < 0.55,
    });
  }

  private scheduleNextAmbient(): void {
    if (this.disposed) return;
    const nextMs = 1150 + Math.random() * 2100;
    this.ambientTimer = setTimeout(() => {
      if (this.disposed) return;
      if (document.visibilityState !== 'hidden') {
        this.emitAmbientCrestRipple();
      }
      this.scheduleNextAmbient();
    }, nextMs);
  }

  private handlePointerMove(e: PointerEvent): void {
    if (e.pointerType === 'touch') return;
    const now = performance.now();
    if (now - this.lastTrailAt < 68) return;
    const hostRect = this.host.getBoundingClientRect();
    const x = e.clientX - hostRect.left;
    const y = e.clientY - hostRect.top;
    const dist = Math.hypot(x - this.lastTrailX, y - this.lastTrailY);
    if (dist < 24) return;
    this.lastTrailX = x;
    this.lastTrailY = y;
    this.lastTrailAt = now;

    this.addRing({
      x,
      y,
      maxR: 54 + Math.random() * 34,
      durationMs: 1150 + Math.random() * 380,
      lineWidth: 1.0,
      colorRgb: '182, 216, 228',
      peakAlpha: 0.22,
    });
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
    this.addRing({
      x,
      y,
      maxR: 135,
      durationMs: 1350,
      lineWidth: 1.4,
      colorRgb: '240, 225, 194',
      peakAlpha: 0.36,
    });
    this.addRing({
      x,
      y,
      maxR: 195,
      durationMs: 1750,
      lineWidth: 1.0,
      colorRgb: '164, 206, 222',
      peakAlpha: 0.22,
      delayMs: 120,
    });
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
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const ring = this.rings[i];
      const t = (now - ring.bornAt) / ring.durationMs;
      if (t >= 1) {
        this.rings.splice(i, 1);
        continue;
      }
      // Smooth cubic ease-out expansion for natural still-water physics
      const ease = 1 - Math.pow(1 - t, 3);
      const radius = 5 + ease * ring.maxR;
      const fadeIn = Math.min(1, t * 7);
      const fadeOut = Math.pow(1 - t, 1.55);
      const alpha = ring.peakAlpha * fadeIn * fadeOut;

      ctx.beginPath();
      ctx.arc(ring.x, ring.y, radius, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(${ring.colorRgb}, ${alpha.toFixed(4)})`;
      ctx.lineWidth = Math.max(0.5, ring.lineWidth * (1 - t * 0.45));
      ctx.stroke();

      if (ring.doubleRing && radius > 18) {
        ctx.beginPath();
        ctx.arc(ring.x, ring.y, radius * 0.78, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(${ring.colorRgb}, ${(alpha * 0.48).toFixed(4)})`;
        ctx.lineWidth = Math.max(0.4, ring.lineWidth * 0.55);
        ctx.stroke();
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    if (this.ambientTimer !== null) clearTimeout(this.ambientTimer);
    window.removeEventListener('resize', this.boundResize);
    this.host.removeEventListener('pointermove', this.boundMove);
    this.host.removeEventListener('pointerdown', this.boundDown);
    this.canvas.remove();
  }
}
