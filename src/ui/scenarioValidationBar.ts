/**
 * Reusable Modern UI Real-Time MCR Validation Bar + Expandable Error Drawer
 * + One-Click Auto-Fix Control (`scenarioValidationBar.ts`).
 *
 * Mirrors paipu-review's `#pr-ed-val-bar` UX with strict Modern UI sharp geometry
 * (`border-radius: 0`, left accent bar, inline SVG icons, click-to-jump issue chips).
 */

import type {
  McrScenarioValidationResult,
  McrValidationFocusZone,
} from '../mcr/scenarioValidator.ts';

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const ICO_OK = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;
const ICO_WARN = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><path d="M12 3L2 20h20L12 3z"/><line x1="12" y1="10" x2="12" y2="14"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`;
const ICO_FIX = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>`;

export function renderMcrValidationBarHtml(
  val: McrScenarioValidationResult,
  expanded: boolean,
  prefix: 'st' | 'fte',
): string {
  const errors = val.issues.filter((i) => i.severity === 'error');
  const warnings = val.issues.filter((i) => i.severity === 'warning');
  const hasAutoFixable = val.issues.some((i) => i.autoFixable);

  if (val.ok) {
    const warnSuffix =
      warnings.length > 0 ? `<span class="mui-val-warn-sub">· ${esc(warnings[0].message)}</span>` : '';
    return `<div class="mui-ed-val is-ok" id="${prefix}-val-bar">
      <div class="mui-val-head">
        <span class="mui-val-ok-txt">${ICO_OK}<span>올바른 국면입니다. AI 분석이 가능합니다.</span>${warnSuffix}</span>
      </div>
    </div>`;
  }

  const displayIssues = errors.length > 0 ? errors : val.issues;
  const first = displayIssues[0];
  const extra = displayIssues.slice(1);
  const isOpen = expanded;

  return `<div class="mui-ed-val is-err${isOpen ? ' is-open' : ''}" id="${prefix}-val-bar">
    <div class="mui-val-head">
      <button type="button" class="mui-val-link" id="${prefix}-val-toggle" data-val-zone="${first?.focusZone || 'hand'}" data-val-code="${first?.code || ''}" ${first?.focusSeat !== undefined ? `data-val-seat="${first.focusSeat}"` : ''} aria-expanded="${isOpen ? 'true' : 'false'}" title="${isOpen ? '클릭해 접기' : '클릭해 전체 오류 보기 · 해당 위치로 이동'}">
        <span class="mui-val-count">${ICO_WARN}<span>${errors.length || displayIssues.length}건</span></span>
        <span class="mui-val-msg">· ${esc(first?.message || '국면 확인 필요')}</span>
        ${extra.length === 0 ? `<span class="mui-val-chev" aria-hidden="true">${isOpen ? '▴' : '▾'}</span>` : ''}
      </button>
      <div class="mui-val-acts">
        ${
          extra.length > 0
            ? `<button type="button" class="mui-val-more" id="${prefix}-val-more" aria-expanded="${isOpen ? 'true' : 'false'}">${isOpen ? '접기 ▴' : `+${extra.length} ···`}</button>`
            : ''
        }
        ${
          hasAutoFixable
            ? `<button type="button" class="mui-val-autofix" id="${prefix}-val-autofix">${ICO_FIX}<span>자동 보정</span></button>`
            : ''
        }
      </div>
    </div>
    ${
      extra.length > 0
        ? `<div class="mui-val-drawer" aria-label="추가 국면 오류 목록">
            <div class="mui-val-list">
              ${extra
                .map(
                  (iss) => `<button type="button" class="mui-val-chip" data-val-zone="${iss.focusZone}" data-val-code="${iss.code}" ${iss.focusSeat !== undefined ? `data-val-seat="${iss.focusSeat}"` : ''} title="클릭해 해당 위치로 이동">· ${esc(iss.message)}</button>`,
                )
                .join('')}
            </div>
          </div>`
        : ''
    }
  </div>`;
}

export function bindMcrValidationBarEvents(
  scope: HTMLElement,
  prefix: 'st' | 'fte',
  handlers: {
    onToggleExpand: () => void;
    onAutoFix: () => void;
    onFocusIssue: (zone: McrValidationFocusZone, seat: number | undefined, code: string) => void;
  },
): void {
  scope.querySelector(`#${prefix}-val-more`)?.addEventListener('click', (e) => {
    e.stopPropagation();
    handlers.onToggleExpand();
  });

  scope.querySelector(`#${prefix}-val-autofix`)?.addEventListener('click', (e) => {
    e.stopPropagation();
    handlers.onAutoFix();
  });

  scope.querySelectorAll<HTMLButtonElement>('[data-val-zone]').forEach((b) => {
    b.addEventListener('click', () => {
      const zone = (b.dataset.valZone || 'hand') as McrValidationFocusZone;
      const seat = b.dataset.valSeat !== undefined ? Number(b.dataset.valSeat) : undefined;
      const code = b.dataset.valCode || '';
      if (b.id === `${prefix}-val-toggle`) {
        handlers.onToggleExpand();
        handlers.onFocusIssue(zone, seat, code);
        return;
      }
      handlers.onFocusIssue(zone, seat, code);
    });
  });
}
