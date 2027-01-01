import { describe, expect, it, beforeEach } from 'vitest';
import { diagLog, sanitizeDiagText } from '../src/storage/diagLogger.ts';

describe('Diagnostic Log Anti-Cheat & Fair-Play Security', () => {
  beforeEach(() => {
    diagLog.clearForTest();
  });

  it('redacts auth tokens, concealed hands, walls, and crypto envelopes from any log text', () => {
    const leaky =
      'err token=mp_1C1ERiLKf6xtTxZO1mI1U5f8KHidK32v payload={"hand":[0,1,2,3],"drawnTile":14,"wall":[5,6],"ciphertext":"abc123==","encKey":"xyz"}';
    const clean = sanitizeDiagText(leaky);
    expect(clean).not.toContain('mp_1C1ERiLKf6xtTxZO1mI1U5f8KHidK32v');
    expect(clean).toContain('mp_[REDACTED]');
    expect(clean).not.toContain('[0,1,2,3]');
    expect(clean).not.toContain('"drawnTile":14');
    expect(clean).not.toContain('[5,6]');
    expect(clean).not.toContain('abc123==');
    expect(clean).not.toContain('xyz');
  });

  it('locks online match logs and strips per-turn gameplay, tile codes, and seat info in onlineSafeMode', () => {
    diagLog.setSession({
      sessionId: 'online_m123',
      kind: 'online',
      summaryLine: 'ranked/full r=3/16',
      seatsLine: 's0:Alice(H) | s1:KDens3(kdens3-master)',
    });
    diagLog.setOnlineMatchActive(true);
    expect(diagLog.isOnlineMatchRestricted()).toBe(true);

    // Simulate various events including legacy/turn/dispatch/technical errors
    diagLog.info('turn:ai_act', 's=2 kdens-s0 discard:3m', 'r=3 w=44');
    diagLog.info('online:ai_compute', 'model=kdens-s0 seat=2 latency=55ms');
    diagLog.info('online:dispatch', 'discard:5p r=3 seq=42');
    diagLog.warn('online:ws_close', 'code=1006 reconnect=true');
    diagLog.recordAiComputeHealth(true, 62);
    diagLog.recordAiComputeHealth(true, 78);
    diagLog.recordAiComputeHealth(false);

    const safeReport = diagLog.formatReport(200, { onlineSafeMode: true });
    expect(safeReport).toContain('mode=online_safe');
    expect(safeReport).toContain('aiWorker=ok:2 err:1 avgMs:70');
    expect(safeReport).toContain('online:ws_close');
    // Must NEVER leak per-turn AI seat prompts, concealed tile actions, or seat roster in safe mode
    expect(safeReport).not.toContain('turn:ai_act');
    expect(safeReport).not.toContain('online:ai_compute');
    expect(safeReport).not.toContain('online:dispatch');
    expect(safeReport).not.toContain('seat=2');
    expect(safeReport).not.toContain(':3m');
    expect(safeReport).not.toContain(':5p');
    expect(safeReport).not.toContain('seats=s0:Alice');

    // Clearing online match active restores unlocked state after match end
    diagLog.setOnlineMatchActive(false);
    expect(diagLog.isOnlineMatchRestricted()).toBe(false);
  });

  it('recordAiComputeHealth tracks only aggregate counts without emitting per-turn timestamped log rows', () => {
    diagLog.recordAiComputeHealth(true, 45);
    diagLog.recordAiComputeHealth(true, 55);
    expect(diagLog.getCount()).toBe(0);
    expect(diagLog.getAiWorkerHealthSummary()).toEqual({ ok: 2, err: 0, avgLatencyMs: 50 });
  });
});
