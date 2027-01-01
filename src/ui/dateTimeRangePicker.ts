/**
 * Date & Time Range Picker with Circular 24h/60m Analog+Digital Clock Popover
 * Ported faithfully from `holo-tracker`'s `.dr-dt-row` & `.dr-clock-overlay` schedule selector.
 *
 * Features:
 *  - Separate Start & End date inputs + tactile `.dr-time-btn` clock trigger buttons
 *  - Interactive circular SVG 24-hour (outer 00-11, inner 12-23) & 60-minute dial
 *  - Pointer drag / click detent snap, scroll-wheel adjust, ±1 step buttons, quick `00:00`/`23:59`
 *  - Automatic smooth Hour -> Minute transition after picking an hour
 *  - Quick duration preset chips (`2시간`, `6시간`, `24시간`, `3일`, `7일`) & live duration summary
 */

const CLOCK_ICON_SVG = `<svg class="dr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>`;

function pad2(n: number): string {
  return String(Math.floor(n)).padStart(2, '0');
}

export function dateToLocalYmd(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function dateToLocalHm(d: Date): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function parseHmPair(str: string | null | undefined, fbH = 0, fbM = 0): { h: number; m: number } {
  const m = String(str || '').match(/^(\d{1,2}):(\d{1,2})$/);
  if (!m) return { h: fbH, m: fbM };
  const h = Math.max(0, Math.min(23, Number(m[1])));
  const min = Math.max(0, Math.min(59, Number(m[2])));
  return { h, m: min };
}

function fmtHmPair(h: number, m: number): string {
  const hh = ((Number(h) % 24) + 24) % 24;
  const mm = ((Number(m) % 60) + 60) % 60;
  return `${pad2(hh)}:${pad2(mm)}`;
}

function localYmdHmToEpochMs(ymd: string, h: number, m: number): number {
  const parts = String(ymd || '').split('-').map(Number);
  if (parts.length !== 3 || parts.some((x) => !Number.isFinite(x))) return NaN;
  const d = new Date(parts[0], parts[1] - 1, parts[2], h, m, 0, 0);
  return d.getTime();
}

function formatDurationKo(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '종료 시각이 시작 시각보다 빨라요';
  const totalMin = Math.round(ms / 60_000);
  const days = Math.floor(totalMin / (24 * 60));
  const hrs = Math.floor((totalMin % (24 * 60)) / 60);
  const mins = totalMin % 60;
  const bits: string[] = [];
  if (days > 0) bits.push(`${days}일`);
  if (hrs > 0) bits.push(`${hrs}시간`);
  if (mins > 0 || bits.length === 0) bits.push(`${mins}분`);
  return `총 ${bits.join(' ')} 진행`;
}

function shortestClockAngle(currentDeg: number, targetMod360: number): number {
  const curMod = ((currentDeg % 360) + 360) % 360;
  let delta = targetMod360 - curMod;
  if (delta > 180) delta -= 360;
  if (delta < -180) delta += 360;
  return currentDeg + delta;
}

function buildAnalogClockMarkup(): string {
  const S = 208;
  const C = 104;
  const R_OUTER = 80;
  const R_INNER = 50;
  const R_TICK = 97.5;

  const hourNodes: string[] = [];
  for (let i = 0; i < 12; i += 1) {
    const aRad = ((i * 30 - 90) * Math.PI) / 180;
    const ox = (R_OUTER * Math.cos(aRad)).toFixed(1);
    const oy = (R_OUTER * Math.sin(aRad)).toFixed(1);
    const ix = (R_INNER * Math.cos(aRad)).toFixed(1);
    const iy = (R_INNER * Math.sin(aRad)).toFixed(1);
    const oVal = i;
    const iVal = i + 12;
    hourNodes.push(
      `<g class="dr-clk-node" data-clk-snap="${oVal}" data-clk-hour="${oVal}">` +
        `<circle cx="${ox}" cy="${oy}" r="14" class="dr-clk-hit" />` +
        `<text x="${ox}" y="${oy}" dy="0.35em" text-anchor="middle" class="dr-clk-num">${i === 0 ? '00' : String(oVal)}</text>` +
      `</g>`,
    );
    hourNodes.push(
      `<g class="dr-clk-node is-inner" data-clk-snap="${iVal}" data-clk-hour="${iVal}">` +
        `<circle cx="${ix}" cy="${iy}" r="12.5" class="dr-clk-hit" />` +
        `<text x="${ix}" y="${iy}" dy="0.35em" text-anchor="middle" class="dr-clk-num is-inner">${String(iVal)}</text>` +
      `</g>`,
    );
  }

  const minTicks: string[] = [];
  for (let m = 0; m < 60; m += 1) {
    const tRad = ((m * 6 - 90) * Math.PI) / 180;
    const tx = (R_TICK * Math.cos(tRad)).toFixed(1);
    const ty = (R_TICK * Math.sin(tRad)).toFixed(1);
    const isFive = m % 5 === 0;
    minTicks.push(
      `<circle cx="${tx}" cy="${ty}" r="${isFive ? '1.4' : '0.85'}" class="dr-clk-tick${isFive ? ' is-major' : ''}" data-clk-tick="${m}" />`,
    );
  }

  const minNodes: string[] = [];
  for (let i = 0; i < 12; i += 1) {
    const mVal = i * 5;
    const aRad = ((i * 30 - 90) * Math.PI) / 180;
    const nx = (R_OUTER * Math.cos(aRad)).toFixed(1);
    const ny = (R_OUTER * Math.sin(aRad)).toFixed(1);
    minNodes.push(
      `<g class="dr-clk-node" data-clk-snap="${mVal}" data-clk-min="${mVal}">` +
        `<circle cx="${nx}" cy="${ny}" r="9.5" class="dr-clk-hit" />` +
        `<text x="${nx}" y="${ny}" dy="0.35em" text-anchor="middle" class="dr-clk-num">${pad2(mVal)}</text>` +
      `</g>`,
    );
  }

  return `
    <svg viewBox="0 0 ${S} ${S}" class="dr-clk-svg" role="img" aria-label="시각 선택 시계">
      <g transform="translate(${C}, ${C})">
        <circle cx="0" cy="0" r="${C - 1.5}" class="dr-clk-bg" />
        <circle cx="0" cy="0" r="65" class="dr-clk-guide" />
        <g class="dr-clk-hand">
          <line class="dr-clk-stem" x1="0" y1="0" x2="0" y2="-${R_OUTER}" />
          <g class="dr-clk-knob">
            <circle class="dr-clk-knob-ring" cx="0" cy="0" r="14" />
            <circle class="dr-clk-knob-dot" cx="0" cy="0" r="2.2" />
          </g>
        </g>
        <circle cx="0" cy="0" r="3.5" class="dr-clk-pivot" />
        <g class="dr-clk-layer dr-clk-layer-hour">${hourNodes.join('')}</g>
        <g class="dr-clk-layer dr-clk-layer-min">${minTicks.join('')}${minNodes.join('')}</g>
      </g>
    </svg>
  `;
}

export interface DateTimeRangePickerState {
  startsAt: number;
  endsAt: number;
}

export interface DateTimeRangePickerHandle {
  getRange: () => DateTimeRangePickerState;
  dispose: () => void;
}

export function renderDateTimeRangePickerHtml(opts: {
  idPrefix: string;
  initialStartsAt: number;
  initialEndsAt: number;
}): string {
  const pfx = opts.idPrefix;
  const sDate = new Date(opts.initialStartsAt);
  const eDate = new Date(opts.initialEndsAt);
  const sYmd = dateToLocalYmd(sDate);
  const sHm = dateToLocalHm(sDate);
  const eYmd = dateToLocalYmd(eDate);
  const eHm = dateToLocalHm(eDate);

  const presets: Array<[string, string]> = [
    ['2', '2시간'],
    ['6', '6시간'],
    ['24', '24시간'],
    ['72', '3일'],
    ['168', '7일'],
  ];

  return `
    <div class="dr-range-box" id="${pfx}-box">
      <div class="dr-range-head">
        <span class="dr-range-title">대회 진행 일정 (시작 ~ 종료 일시)</span>
        <span class="dr-range-summary" id="${pfx}-summary">${formatDurationKo(opts.initialEndsAt - opts.initialStartsAt)}</span>
      </div>
      <div class="dr-range-presets">
        <button type="button" class="dr-preset-chip" data-dr-now="1">지금 시작</button>
        ${presets
          .map(([hrs, lbl]) => `<button type="button" class="dr-preset-chip" data-dr-dur-hrs="${hrs}">+${lbl}</button>`)
          .join('')}
      </div>
      <div class="dr-range-grid">
        <div class="dr-range-field">
          <div class="dr-date-label">시작 일시</div>
          <div class="dr-dt-row">
            <input type="date" id="${pfx}-start-date" class="mp-input dr-date-input" value="${sYmd}" />
            <button type="button" id="${pfx}-start-time" class="mp-input dr-time-btn" data-dr-time-role="start" data-dr-time-val="${sHm}" title="시작 시각 선택" aria-expanded="false">
              ${CLOCK_ICON_SVG}
              <span class="dr-time-val">${sHm}</span>
            </button>
          </div>
        </div>
        <div class="dr-range-field">
          <div class="dr-date-label">종료 일시</div>
          <div class="dr-dt-row">
            <input type="date" id="${pfx}-end-date" class="mp-input dr-date-input" value="${eYmd}" />
            <button type="button" id="${pfx}-end-time" class="mp-input dr-time-btn" data-dr-time-role="end" data-dr-time-val="${eHm}" title="종료 시각 선택" aria-expanded="false">
              ${CLOCK_ICON_SVG}
              <span class="dr-time-val">${eHm}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  `;
}

export function bindDateTimeRangePicker(
  root: HTMLElement,
  opts: { idPrefix: string },
): DateTimeRangePickerHandle | null {
  const pfx = opts.idPrefix;
  const box = root.querySelector<HTMLElement>(`#${pfx}-box`);
  const startDateEl = root.querySelector<HTMLInputElement>(`#${pfx}-start-date`);
  const endDateEl = root.querySelector<HTMLInputElement>(`#${pfx}-end-date`);
  const startTimeBtn = root.querySelector<HTMLButtonElement>(`#${pfx}-start-time`);
  const endTimeBtn = root.querySelector<HTMLButtonElement>(`#${pfx}-end-time`);
  const summaryEl = root.querySelector<HTMLElement>(`#${pfx}-summary`);
  if (!box || !startDateEl || !endDateEl || !startTimeBtn || !endTimeBtn) return null;

  const overlayId = `${pfx}-clock-overlay`;
  document.getElementById(overlayId)?.remove();
  let clockOverlay: HTMLDivElement | null = null;

  const timeState: {
    start: { h: number; m: number };
    end: { h: number; m: number };
    openRole: null | 'start' | 'end';
    mode: 'hour' | 'minute';
    handAngle: { start: number | null; end: number | null };
    autoMinTimer: ReturnType<typeof setTimeout> | null;
  } = {
    start: parseHmPair(startTimeBtn.getAttribute('data-dr-time-val'), 0, 0),
    end: parseHmPair(endTimeBtn.getAttribute('data-dr-time-val'), 23, 59),
    openRole: null,
    mode: 'hour',
    handAngle: { start: null, end: null },
    autoMinTimer: null,
  };

  function clearAutoMinTimer(): void {
    if (timeState.autoMinTimer) {
      clearTimeout(timeState.autoMinTimer);
      timeState.autoMinTimer = null;
    }
  }

  function getRange(): DateTimeRangePickerState {
    const startsAt = localYmdHmToEpochMs(startDateEl!.value, timeState.start.h, timeState.start.m);
    const endsAt = localYmdHmToEpochMs(endDateEl!.value, timeState.end.h, timeState.end.m);
    return { startsAt, endsAt };
  }

  function updateSummary(): void {
    if (!summaryEl) return;
    const { startsAt, endsAt } = getRange();
    const diff = endsAt - startsAt;
    summaryEl.textContent = formatDurationKo(diff);
    summaryEl.classList.toggle('is-err', !Number.isFinite(diff) || diff < 15 * 60_000);
  }

  function getTimeBtn(role: 'start' | 'end'): HTMLButtonElement {
    return role === 'start' ? startTimeBtn! : endTimeBtn!;
  }

  function updateTimeBtnDisplay(role: 'start' | 'end'): void {
    const btn = getTimeBtn(role);
    const t = timeState[role];
    const str = fmtHmPair(t.h, t.m);
    btn.setAttribute('data-dr-time-val', str);
    const valEl = btn.querySelector('.dr-time-val');
    if (valEl) valEl.textContent = str;
    updateSummary();
  }

  function setRoleTime(
    role: 'start' | 'end',
    h: number,
    m: number,
    { instant = false, pulse = false } = {},
  ): void {
    const hh = ((Number(h) % 24) + 24) % 24;
    const mm = ((Number(m) % 60) + 60) % 60;
    timeState[role] = { h: hh, m: mm };
    updateTimeBtnDisplay(role);
    if (timeState.openRole === role) {
      syncClockPanelUI({ instant, pulse });
    }
  }

  function closeClock(): void {
    clearAutoMinTimer();
    timeState.openRole = null;
    startTimeBtn!.classList.remove('is-open');
    endTimeBtn!.classList.remove('is-open');
    startTimeBtn!.setAttribute('aria-expanded', 'false');
    endTimeBtn!.setAttribute('aria-expanded', 'false');
    clockOverlay?.classList.add('hidden');
  }

  function ensureClockOverlay(): HTMLDivElement {
    if (clockOverlay && clockOverlay.isConnected) return clockOverlay;
    clockOverlay = document.createElement('div');
    clockOverlay.id = overlayId;
    clockOverlay.className = 'dr-clock-overlay hidden';
    clockOverlay.setAttribute('role', 'dialog');
    clockOverlay.setAttribute('aria-label', '시각 선택');
    clockOverlay.innerHTML = `
      <div class="dr-clock-panel is-mode-hour">
        <div class="dr-clk-head">
          <div class="dr-clk-digital">
            <button type="button" class="dr-clk-seg" data-clk-mode="hour" title="시">00</button>
            <span class="dr-clk-colon">:</span>
            <button type="button" class="dr-clk-seg" data-clk-mode="minute" title="분">00</button>
          </div>
          <button type="button" class="dr-clk-quick" data-clk-quick="00:00">00:00</button>
        </div>
        <div class="dr-clk-face" data-clk-face="1">${buildAnalogClockMarkup()}</div>
        <div class="dr-clk-foot">
          <div class="dr-clk-step">
            <button type="button" class="dr-clk-step-btn" data-clk-delta="-1" aria-label="-1">−</button>
            <button type="button" class="dr-clk-step-btn" data-clk-delta="1" aria-label="+1">+</button>
          </div>
          <button type="button" class="mp-btn mp-btn-primary mp-btn-xs dr-clk-done" data-clk-done="1">완료</button>
        </div>
      </div>
    `;
    document.body.appendChild(clockOverlay);

    const panel = clockOverlay.querySelector<HTMLElement>('.dr-clock-panel')!;
    const faceEl = clockOverlay.querySelector<HTMLElement>('[data-clk-face]')!;
    clockOverlay.addEventListener('click', (ev) => ev.stopPropagation());

    panel.querySelectorAll<HTMLButtonElement>('[data-clk-mode]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        clearAutoMinTimer();
        const m = btn.getAttribute('data-clk-mode');
        if (m === 'hour' || m === 'minute') {
          timeState.mode = m;
          syncClockPanelUI();
        }
      });
    });

    panel.querySelector('[data-clk-quick]')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      clearAutoMinTimer();
      const role = timeState.openRole;
      if (!role) return;
      if (role === 'start') setRoleTime('start', 0, 0, { pulse: true });
      else setRoleTime('end', 23, 59, { pulse: true });
    });

    panel.querySelectorAll<HTMLButtonElement>('[data-clk-delta]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        clearAutoMinTimer();
        const role = timeState.openRole;
        if (!role) return;
        const delta = parseInt(btn.getAttribute('data-clk-delta') || '0', 10);
        const cur = timeState[role];
        if (timeState.mode === 'hour') setRoleTime(role, cur.h + delta, cur.m, { pulse: true });
        else setRoleTime(role, cur.h, cur.m + delta, { pulse: true });
      });
    });

    panel.querySelector('[data-clk-done]')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      closeClock();
    });

    faceEl.addEventListener(
      'wheel',
      (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        clearAutoMinTimer();
        const role = timeState.openRole;
        if (!role) return;
        const delta = ev.deltaY > 0 ? 1 : -1;
        const cur = timeState[role];
        if (timeState.mode === 'hour') setRoleTime(role, cur.h + delta, cur.m, { pulse: true });
        else setRoleTime(role, cur.h, cur.m + delta, { pulse: true });
      },
      { passive: false },
    );

    let dragging = false;
    let startX = 0;
    let startY = 0;
    let moved = false;
    let picked = false;

    const applyPointer = (ev: PointerEvent, isDrag: boolean): boolean => {
      const role = timeState.openRole;
      if (!role) return false;
      const rect = faceEl.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const rawDx = ev.clientX - cx;
      const rawDy = ev.clientY - cy;
      const isRotated = document.documentElement.classList.contains('is-online-forced-landscape');
      const dx = isRotated ? rawDy : rawDx;
      const dy = isRotated ? -rawDx : rawDy;
      const dist = Math.hypot(dx, dy);
      if (dist < 10) return false;
      let deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
      if (deg < 0) deg += 360;

      const cur = timeState[role];
      let nextH = cur.h;
      let nextM = cur.m;
      let snappedHit = false;

      if (!isDrag && ev.target instanceof Element) {
        const snapEl = ev.target.closest('[data-clk-snap]');
        if (snapEl) {
          const snapped = parseInt(snapEl.getAttribute('data-clk-snap') || '', 10);
          if (Number.isFinite(snapped)) {
            if (timeState.mode === 'hour') nextH = snapped;
            else nextM = snapped;
            snappedHit = true;
          }
        }
      }

      if (!snappedHit) {
        if (timeState.mode === 'hour') {
          const pos12 = Math.round(deg / 30) % 12;
          const normDist = dist / (rect.width / 2);
          const wasInner = cur.h >= 12;
          const isInner = isDrag ? (wasInner ? normDist < 0.65 : normDist < 0.6) : normDist < 0.625;
          nextH = isInner ? pos12 + 12 : pos12;
        } else {
          nextM = Math.round(deg / 6) % 60;
        }
      }

      setRoleTime(role, nextH, nextM, { pulse: true });
      return true;
    };

    faceEl.addEventListener('pointerdown', (ev) => {
      if (ev.button !== undefined && ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      clearAutoMinTimer();
      dragging = true;
      moved = false;
      picked = false;
      startX = ev.clientX;
      startY = ev.clientY;
      faceEl.classList.remove('is-dragging');
      try {
        faceEl.setPointerCapture(ev.pointerId);
      } catch {
        // ignore
      }
      if (applyPointer(ev, false)) picked = true;
    });

    faceEl.addEventListener('pointermove', (ev) => {
      if (!dragging) return;
      ev.preventDefault();
      if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) > 4) {
        moved = true;
        faceEl.classList.add('is-dragging');
      }
      if (moved && applyPointer(ev, true)) picked = true;
    });

    const endDrag = (ev: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      moved = false;
      faceEl.classList.remove('is-dragging');
      try {
        if (faceEl.hasPointerCapture?.(ev.pointerId)) {
          faceEl.releasePointerCapture(ev.pointerId);
        }
      } catch {
        // ignore
      }
      const role = timeState.openRole;
      if (role && picked && timeState.mode === 'hour') {
        const hSeg = panel.querySelector<HTMLElement>('[data-clk-mode="hour"]');
        if (hSeg) {
          hSeg.classList.remove('is-confirm');
          void hSeg.offsetWidth;
          hSeg.classList.add('is-confirm');
        }
        clearAutoMinTimer();
        timeState.autoMinTimer = setTimeout(() => {
          timeState.autoMinTimer = null;
          if (timeState.openRole === role && timeState.mode === 'hour') {
            timeState.mode = 'minute';
            syncClockPanelUI();
          }
        }, 220);
      }
    };

    faceEl.addEventListener('pointerup', endDrag);
    faceEl.addEventListener('pointercancel', () => {
      dragging = false;
      moved = false;
      faceEl.classList.remove('is-dragging');
    });

    return clockOverlay;
  }

  function positionClockOverlay(): void {
    if (!timeState.openRole || !clockOverlay || clockOverlay.classList.contains('hidden')) return;
    const btn = getTimeBtn(timeState.openRole);
    if (!btn.isConnected) {
      closeClock();
      return;
    }
    if (document.documentElement.classList.contains('is-online-forced-landscape')) {
      clockOverlay.style.left = '';
      clockOverlay.style.top = '';
      return;
    }
    const pad = 10;
    const vw = document.documentElement.clientWidth || window.innerWidth || 1024;
    const vh = document.documentElement.clientHeight || window.innerHeight || 768;
    const br = btn.getBoundingClientRect();
    const cr = clockOverlay.getBoundingClientRect();
    const cw = cr.width || 232;
    const ch = cr.height || 302;

    let left = vw <= 520 ? Math.round((vw - cw) / 2) : br.left;
    if (left + cw > vw - pad) left = br.right - cw;
    if (left + cw > vw - pad) left = vw - pad - cw;
    if (left < pad) left = pad;

    let top = br.bottom + 6;
    if (top + ch > vh - pad) {
      const aboveTop = br.top - ch - 6;
      top = aboveTop >= pad ? aboveTop : Math.max(pad, vh - pad - ch);
    }

    clockOverlay.style.left = `${Math.round(left)}px`;
    clockOverlay.style.top = `${Math.round(top)}px`;
  }

  function syncClockPanelUI({ instant = false, pulse = false } = {}): void {
    const role = timeState.openRole;
    if (!role) return;
    const overlay = ensureClockOverlay();
    const panel = overlay.querySelector<HTMLElement>('.dr-clock-panel')!;
    const faceEl = overlay.querySelector<HTMLElement>('[data-clk-face]')!;
    const t = timeState[role];
    const isHour = timeState.mode === 'hour';

    panel.classList.toggle('is-mode-hour', isHour);
    panel.classList.toggle('is-mode-minute', !isHour);

    const hBtn = overlay.querySelector<HTMLElement>('[data-clk-mode="hour"]');
    const mBtn = overlay.querySelector<HTMLElement>('[data-clk-mode="minute"]');
    const qBtn = overlay.querySelector<HTMLElement>('[data-clk-quick]');
    if (hBtn) {
      hBtn.textContent = pad2(t.h);
      hBtn.classList.toggle('active', isHour);
    }
    if (mBtn) {
      mBtn.textContent = pad2(t.m);
      mBtn.classList.toggle('active', !isHour);
    }
    if (qBtn) {
      const qVal = role === 'start' ? '00:00' : '23:59';
      qBtn.setAttribute('data-clk-quick', qVal);
      qBtn.textContent = qVal;
    }

    const R_OUTER = 80;
    const R_INNER = 50;
    const targetMod = isHour ? (t.h % 12) * 30 : t.m * 6;
    const prevAngle = timeState.handAngle[role];
    const nextAngle =
      instant || prevAngle === null ? targetMod : shortestClockAngle(prevAngle, targetMod);
    timeState.handAngle[role] = nextAngle;

    const isInnerHour = isHour && t.h >= 12;
    const radius = isInnerHour ? R_INNER : R_OUTER;
    const onOffFiveMin = !isHour && t.m % 5 !== 0;
    const knobScale = isInnerHour ? 0.89 : onOffFiveMin ? 0.62 : 1;

    if (instant) faceEl.classList.add('is-instant');

    const handEl = faceEl.querySelector<SVGGElement>('.dr-clk-hand');
    const stemEl = faceEl.querySelector<SVGLineElement>('.dr-clk-stem');
    const knobEl = faceEl.querySelector<SVGGElement>('.dr-clk-knob');
    const ringEl = faceEl.querySelector<SVGCircleElement>('.dr-clk-knob-ring');
    const dotEl = faceEl.querySelector<SVGCircleElement>('.dr-clk-knob-dot');

    if (handEl) handEl.style.transform = `rotate(${nextAngle.toFixed(2)}deg)`;
    if (stemEl) stemEl.style.transform = `scaleY(${(radius / R_OUTER).toFixed(4)})`;
    if (knobEl) knobEl.style.transform = `translateY(-${radius}px)`;
    if (ringEl) {
      ringEl.style.transform = `scale(${knobScale})`;
      if (pulse && !instant) {
        ringEl.classList.remove('is-detent');
        void ringEl.getBoundingClientRect();
        ringEl.classList.add('is-detent');
      }
    }
    if (dotEl) dotEl.style.opacity = onOffFiveMin ? '1' : '0';

    if (instant) {
      void faceEl.offsetWidth;
      faceEl.classList.remove('is-instant');
    }

    faceEl.querySelectorAll<Element>('[data-clk-hour]').forEach((node) => {
      const val = parseInt(node.getAttribute('data-clk-hour') || '-1', 10);
      node.classList.toggle('is-sel', isHour && val === t.h);
    });
    faceEl.querySelectorAll<Element>('[data-clk-min]').forEach((node) => {
      const val = parseInt(node.getAttribute('data-clk-min') || '-1', 10);
      node.classList.toggle('is-sel', !isHour && val === t.m);
    });
    faceEl.querySelectorAll<Element>('[data-clk-tick]').forEach((tick) => {
      const val = parseInt(tick.getAttribute('data-clk-tick') || '-1', 10);
      tick.classList.toggle('is-sel', !isHour && val === t.m);
    });
  }

  function openClock(role: 'start' | 'end'): void {
    if (timeState.openRole === role) {
      closeClock();
      return;
    }
    clearAutoMinTimer();
    timeState.openRole = role;
    timeState.mode = 'hour';
    timeState.handAngle[role] = null;
    startTimeBtn!.classList.toggle('is-open', role === 'start');
    endTimeBtn!.classList.toggle('is-open', role === 'end');
    startTimeBtn!.setAttribute('aria-expanded', role === 'start' ? 'true' : 'false');
    endTimeBtn!.setAttribute('aria-expanded', role === 'end' ? 'true' : 'false');

    const overlay = ensureClockOverlay();
    overlay.classList.remove('hidden');
    syncClockPanelUI({ instant: true });
    positionClockOverlay();
  }

  startTimeBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    openClock('start');
  });
  endTimeBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    openClock('end');
  });
  startDateEl.addEventListener('change', () => updateSummary());
  endDateEl.addEventListener('change', () => updateSummary());

  // Quick preset buttons ("지금 시작", "+2시간", "+6시간", "+24시간", "+3일", "+7일")
  box.querySelector('[data-dr-now]')?.addEventListener('click', () => {
    const now = new Date();
    const curRange = getRange();
    const keepDur =
      Number.isFinite(curRange.endsAt - curRange.startsAt) && curRange.endsAt - curRange.startsAt >= 30 * 60_000
        ? curRange.endsAt - curRange.startsAt
        : 24 * 3600_000;
    const end = new Date(now.getTime() + keepDur);
    startDateEl.value = dateToLocalYmd(now);
    endDateEl.value = dateToLocalYmd(end);
    setRoleTime('start', now.getHours(), now.getMinutes(), { instant: true });
    setRoleTime('end', end.getHours(), end.getMinutes(), { instant: true });
  });

  box.querySelectorAll<HTMLButtonElement>('[data-dr-dur-hrs]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const hrs = Number(btn.dataset.drDurHrs || '24');
      const { startsAt } = getRange();
      const baseMs = Number.isFinite(startsAt) ? startsAt : Date.now();
      const end = new Date(baseMs + hrs * 3600_000);
      endDateEl.value = dateToLocalYmd(end);
      setRoleTime('end', end.getHours(), end.getMinutes(), { instant: true });
    });
  });

  const onDocClick = (ev: MouseEvent) => {
    if (!timeState.openRole) return;
    const target = ev.target as Node | null;
    if (
      target &&
      (clockOverlay?.contains(target) || startTimeBtn.contains(target) || endTimeBtn.contains(target))
    ) {
      return;
    }
    closeClock();
  };
  const onKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape' && timeState.openRole) closeClock();
  };
  const onViewportChange = () => positionClockOverlay();

  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('resize', onViewportChange, { passive: true });
  window.addEventListener('scroll', onViewportChange, true);

  updateSummary();

  return {
    getRange,
    dispose: () => {
      closeClock();
      clockOverlay?.remove();
      clockOverlay = null;
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    },
  };
}
