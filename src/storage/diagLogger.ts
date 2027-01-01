/**
 * Structured In-App Diagnostics Ring Buffer (`diagLog`) for 작연(雀宴 · Mahjong Party).
 * Faithfully mirrors `paipu-review`'s AI/Online Match Diagnostic Log format so users
 * can inspect, copy, download (`.txt`), and attach recent session logs directly inside
 * the Feedback modal for BOTH Local AI Matches and Online Multiplayer Matches!
 *
 * Anti-Cheat & Fair-Play Security Policy:
 *  - NEVER stores concealed hands, walls, drawn tiles, auth tokens, or sealed crypto payloads.
 *  - NEVER logs per-turn online AI compute seat IDs or millisecond claim timestamps (prevents
 *    claim-hesitation / legal-claim side-channel leaks in AI-filled online matches).
 *  - Tracks `onlineMatchActive` so during a live online match, the Feedback UI completely locks
 *    log viewing/copying/downloading and only attaches strictly sanitized technical telemetry.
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

export interface DiagFormatOptions {
  /** Strip all gameplay/action/seat/tile events and keep ONLY safe technical telemetry. */
  onlineSafeMode?: boolean;
}

const MAX_DIAG_EVENTS = 240;

/** Scopes excluded when exporting safe telemetry during an active online match. */
const ONLINE_SAFE_BLOCKED_SCOPE_PREFIXES = [
  'turn:',
  'online:ai_compute',
  'online:dispatch',
];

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

/**
 * Defense-in-depth sanitizer: strips auth Bearer tokens, sealed crypto envelopes,
 * and any accidentally serialized hand/wall/tile arrays before storing in memory.
 */
export function sanitizeDiagText(raw: string): string {
  let s = String(raw || '');
  // 1. Redact session Bearer tokens (`mp_...`)
  s = s.replace(/\bmp_[A-Za-z0-9_-]{8,}\b/g, 'mp_[REDACTED]');
  // 2. Redact concealed hand / wall / crypto JSON blobs if ever thrown in an error message
  s = s.replace(
    /"?(hand|drawnTile|wall|deadWall|revealedHands|concealed|envelope|ciphertext|encKey|privateKey|publicKeySpki|token|authorization)"?\s*:\s*(\[[^\]]*\]|\{[^}]*\}|"[^"]*"|[0-9-]+)/gi,
    '$1:[REDACTED]',
  );
  return s;
}

function stripTileCodesForSafeMode(raw: string): string {
  return raw.replace(/:(?:[1-9][mps]|[ESWNPFC]|F[0-7])\b/g, ':[TILE]');
}

class MatchDiagLogger {
  private entries: DiagEventEntry[] = [];
  private baseTs = Date.now();
  private session: DiagSessionSummary = {
    sessionId: 'lobby',
    kind: 'lobby',
    summaryLine: 'lobby',
  };
  private onlineMatchActive = false;
  private aiWorkerOkCount = 0;
  private aiWorkerErrCount = 0;
  private aiWorkerTotalLatencyMs = 0;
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
    this.session = {
      ...summary,
      summaryLine: sanitizeDiagText(summary.summaryLine),
      seatsLine: summary.seatsLine ? sanitizeDiagText(summary.seatsLine) : undefined,
    };
    if (this.entries.length === 0) this.baseTs = Date.now();
  }

  /**
   * Mark whether an authoritative online match is currently live (`phase !== 'match_end'`).
   * While true, feedback modal locks log inspection/copy/download and forces `onlineSafeMode`.
   */
  setOnlineMatchActive(active: boolean): void {
    this.onlineMatchActive = Boolean(active);
  }

  isOnlineMatchRestricted(): boolean {
    return this.onlineMatchActive;
  }

  /**
   * Record aggregate distributed AI worker health WITHOUT seat IDs or per-turn timestamps
   * so opponent AI claim opportunities can never be inferred from log timing.
   */
  recordAiComputeHealth(ok: boolean, latencyMs?: number): void {
    if (ok) {
      this.aiWorkerOkCount++;
      if (typeof latencyMs === 'number' && Number.isFinite(latencyMs) && latencyMs >= 0) {
        this.aiWorkerTotalLatencyMs += Math.round(latencyMs);
      }
    } else {
      this.aiWorkerErrCount++;
    }
  }

  getAiWorkerHealthSummary(): { ok: number; err: number; avgLatencyMs: number } {
    const avgLatencyMs =
      this.aiWorkerOkCount > 0 ? Math.round(this.aiWorkerTotalLatencyMs / this.aiWorkerOkCount) : 0;
    return { ok: this.aiWorkerOkCount, err: this.aiWorkerErrCount, avgLatencyMs };
  }

  log(level: DiagLevel, scope: string, detail: string, ctx?: string): void {
    const now = Date.now();
    if (this.entries.length === 0) this.baseTs = now;
    this.entries.push({
      ts: now,
      level,
      scope: String(scope || '').slice(0, 64),
      detail: sanitizeDiagText(String(detail || '')).slice(0, 260),
      ctx: ctx ? sanitizeDiagText(String(ctx)).slice(0, 120) : undefined,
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

  clearForTest(): void {
    this.entries = [];
    this.onlineMatchActive = false;
    this.aiWorkerOkCount = 0;
    this.aiWorkerErrCount = 0;
    this.aiWorkerTotalLatencyMs = 0;
    this.session = { sessionId: 'lobby', kind: 'lobby', summaryLine: 'lobby' };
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

  formatReport(maxLines = MAX_DIAG_EVENTS, opts?: DiagFormatOptions): string {
    const safeMode = Boolean(opts?.onlineSafeMode || this.onlineMatchActive);
    const { total, warn, err } = this.getCounts();
    const nativeInfo = getNativeAppInfo();
    const envStr = nativeInfo
      ? `${nativeInfo.platform} v${nativeInfo.versionName} (${nativeInfo.providerLabel})`
      : 'Web';
    const filtered = safeMode
      ? this.entries.filter(
          (e) => !ONLINE_SAFE_BLOCKED_SCOPE_PREFIXES.some((pfx) => e.scope.startsWith(pfx)),
        )
      : this.entries;
    const slice = filtered.slice(-maxLines);
    const originTs = slice[0]?.ts ?? this.baseTs;
    const aiHealth = this.getAiWorkerHealthSummary();

    const lines: string[] = [
      '=== 작연 (Mahjong Party) 대국 진단 로그 ===',
      `generated=${new Date().toISOString()} total=${total} warn=${warn} err=${err}${safeMode ? ' mode=online_safe' : ''}`,
      `session=${this.session.sessionId} ${this.session.summaryLine}`,
    ];
    if (this.session.seatsLine && !safeMode) {
      lines.push(`seats=${this.session.seatsLine}`);
    }
    if (aiHealth.ok > 0 || aiHealth.err > 0) {
      lines.push(
        `aiWorker=ok:${aiHealth.ok} err:${aiHealth.err} avgMs:${aiHealth.avgLatencyMs}`,
      );
    }
    lines.push(`env=${envStr}`, '--- events ---');

    for (const e of slice) {
      const relSec = Math.max(0, (e.ts - originTs) / 1000).toFixed(1);
      const lvl = e.level.padEnd(5, ' ');
      const ctxPart = e.ctx ? ` (${safeMode ? stripTileCodesForSafeMode(e.ctx) : e.ctx})` : '';
      const detail = safeMode ? stripTileCodesForSafeMode(e.detail) : e.detail;
      lines.push(`[${fmtClock(e.ts)} +${relSec}s] ${lvl} ${e.scope}${ctxPart} | ${detail}`);
    }
    if (slice.length === 0) {
      lines.push(
        safeMode
          ? '(공정 대국 보호 모드: 패·행동 기록 제외됨 · 기술 오류 이벤트 없음)'
          : '(아직 기록된 대국 이벤트가 없습니다)',
      );
    }
    return lines.join('\n');
  }
}

export const diagLog = new MatchDiagLogger();
diagLog.installGlobalErrorHooks();
