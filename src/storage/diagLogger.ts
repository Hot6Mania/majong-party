/**
 * Structured In-App Diagnostics Ring Buffer (`diagLog`) for 작연(雀宴 · Mahjong Party).
 * Faithfully mirrors `paipu-review`'s AI/Online Match Diagnostic Log format so users
 * can inspect, copy, download (`.txt`), and attach recent session logs directly inside
 * the Feedback modal for BOTH Local AI Matches and Online Multiplayer Matches!
 */

import { getNativeAppInfo } from '../native/androidBridge.ts';

export type DiagLevel = 'INFO' | 'WARN' | 'ERR';

export interface DiagEventEntry {
  ts: number;
  level: DiagLevel;
  scope: string;
  detail: string;
  ctx?: string;
}

export interface DiagSessionSummary {
  sessionId: string;
  kind: 'local' | 'online' | 'spectate' | 'lobby';
  summaryLine: string;
  seatsLine?: string;
}

const MAX_DIAG_EVENTS = 240;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad3(n: number): string {
  return String(n).padStart(3, '0');
}

function fmtClock(ts: number): string {
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}.${pad3(d.getMilliseconds())}`;
}

class MatchDiagLogger {
  private entries: DiagEventEntry[] = [];
  private baseTs = Date.now();
  private session: DiagSessionSummary = {
    sessionId: 'lobby',
    kind: 'lobby',
    summaryLine: 'lobby',
  };
  private globalHooked = false;

  installGlobalErrorHooks(): void {
    if (this.globalHooked || typeof window === 'undefined') return;
    this.globalHooked = true;
    window.addEventListener('error', (ev) => {
      this.error('window:error', ev.message || 'Unhandled error');
    });
    window.addEventListener('unhandledrejection', (ev) => {
      const reason = ev.reason instanceof Error ? ev.reason.message : String(ev.reason ?? 'rejection');
      this.error('window:rejection', reason.slice(0, 180));
    });
  }

  setSession(summary: DiagSessionSummary): void {
    this.session = { ...summary };
    if (this.entries.length === 0) this.baseTs = Date.now();
  }

  log(level: DiagLevel, scope: string, detail: string, ctx?: string): void {
    const now = Date.now();
    if (this.entries.length === 0) this.baseTs = now;
    this.entries.push({
      ts: now,
      level,
      scope,
      detail: String(detail || '').slice(0, 260),
      ctx: ctx ? String(ctx).slice(0, 120) : undefined,
    });
    if (this.entries.length > MAX_DIAG_EVENTS) {
      this.entries.splice(0, this.entries.length - MAX_DIAG_EVENTS);
    }
  }

  info(scope: string, detail: string, ctx?: string): void {
    this.log('INFO', scope, detail, ctx);
  }

  warn(scope: string, detail: string, ctx?: string): void {
    this.log('WARN', scope, detail, ctx);
  }

  error(scope: string, detail: string, ctx?: string): void {
    this.log('ERR', scope, detail, ctx);
  }

  getCount(): number {
    return this.entries.length;
  }

  getCounts(): { total: number; warn: number; err: number } {
    let warn = 0;
    let err = 0;
    for (const e of this.entries) {
      if (e.level === 'WARN') warn++;
      else if (e.level === 'ERR') err++;
    }
    return { total: this.entries.length, warn, err };
  }

  formatReport(maxLines = MAX_DIAG_EVENTS): string {
    const { total, warn, err } = this.getCounts();
    const nativeInfo = getNativeAppInfo();
    const envStr = nativeInfo
      ? `${nativeInfo.platform} v${nativeInfo.versionName} (${nativeInfo.providerLabel})`
      : 'Web';
    const slice = this.entries.slice(-maxLines);
    const originTs = slice[0]?.ts ?? this.baseTs;

    const lines: string[] = [
      '=== 작연 (Mahjong Party) 대국 진단 로그 ===',
      `generated=${new Date().toISOString()} total=${total} warn=${warn} err=${err}`,
      `session=${this.session.sessionId} ${this.session.summaryLine}`,
    ];
    if (this.session.seatsLine) {
      lines.push(`seats=${this.session.seatsLine}`);
    }
    lines.push(`env=${envStr}`, '--- events ---');

    for (const e of slice) {
      const relSec = Math.max(0, (e.ts - originTs) / 1000).toFixed(1);
      const lvl = e.level.padEnd(5, ' ');
      const ctxPart = e.ctx ? ` (${e.ctx})` : '';
      lines.push(`[${fmtClock(e.ts)} +${relSec}s] ${lvl} ${e.scope}${ctxPart} | ${e.detail}`);
    }
    if (slice.length === 0) {
      lines.push('(아직 기록된 대국 이벤트가 없습니다)');
    }
    return lines.join('\n');
  }
}

export const diagLog = new MatchDiagLogger();
diagLog.installGlobalErrorHooks();
