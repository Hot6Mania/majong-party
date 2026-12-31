import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { OnlinePartyServer } from '../server/src/onlineServer.ts';
import { McrGameEngine } from '../src/mcr/mcrGame.ts';
import type { MatchAiReviewResult } from '../src/replay/mcrAiReview.ts';
import type { SavedMatchRecord } from '../src/storage/matchHistory.ts';
import {
  decodeSavedMatchBitPacked,
  encodeSavedMatchBitPacked,
  isMcrz1Magic,
} from '../src/storage/mcrSyncCodec.ts';
import { computePullDistance, PTR_DEAD_ZONE_PX, PTR_MAX_PULL_PX } from '../src/ui/pullToRefresh.ts';
import { pathForRoute, resolveRouteFromPath } from '../src/ui/router.ts';

function buildRealisticMatchRecord(): SavedMatchRecord {
  const players = [
    { playerIdx: 0, name: '치즈나베', isHuman: true, voiceId: 'zundamon' },
    { playerIdx: 1, name: 'KDens', isHuman: false, aiModelId: 'kdens-s0', voiceId: 'kasukabe_tsumugi' },
    { playerIdx: 2, name: 'Mars', isHuman: false, aiModelId: 'mars-transformer-ppo', voiceId: 'shikoku_metan' },
    { playerIdx: 3, name: 'Arthals', isHuman: false, aiModelId: 'arthals-resnet20', voiceId: 'meimei_himari' },
  ];
  const eng = new McrGameEngine({ matchLength: 'east', players, seed: 20270101, autoFlowerForHuman: true });
  let safety = 0;
  while (eng.phase !== 'match_end' && safety++ < 2500) {
    if (eng.phase === 'round_end') {
      eng.nextRound();
      continue;
    }
    const entries = Array.from(eng.pendingActions.entries());
    if (entries.length === 0) break;
    for (const [s, legal] of entries) {
      if (!eng.pendingActions.has(s)) continue;
      const chosen =
        legal.find((a) => a.type === 'hu') ??
        legal.find((a) => a.type === 'flower') ??
        legal.find((a) => a.type === 'skip') ??
        legal.find((a) => a.type === 'discard') ??
        legal[0];
      if (chosen) eng.submitAction(s, chosen);
      const curPhase: string = eng.phase;
      if (curPhase === 'round_end' || curPhase === 'match_end') break;
    }
  }

  const fakeReview: MatchAiReviewResult = {
    modelId: 'mars-transformer-ppo',
    modelName: 'Mars TokenTransformer PPO',
    focusPlayerIdx: 0,
    reviewedAt: 1798740000000,
    totalDecisions: 40,
    top1Rate: 72.5,
    top3Rate: 92.5,
    blunderCount: 2,
    criticalCount: 1,
    avgEvLoss: 0.84,
    avgProbGap: 8.15,
    grade: 'S',
    decisions: Array.from({ length: 40 }, (_, i) => ({
      roundIndex: Math.floor(i / 10),
      stepIdx: (i % 10) * 4 + 2,
      turnNumber: (i % 10) + 1,
      seat: 0,
      playerIdx: 0,
      actualAction: { type: 'discard', tile: i % 27 },
      actualLabel: '타패',
      actualProb: 0.34,
      actualRank: i % 5 === 0 ? 2 : 1,
      aiTopAction: { type: 'discard', tile: (i + 1) % 27 },
      aiTopLabel: '타패',
      aiTopProb: 0.62,
      probGap: 0.28,
      evLoss: 1.25,
      actualEv: 2.1,
      bestEv: 3.35,
      actualDealIn: 0.042,
      bestDealIn: 0.015,
      actualEightFan: 0.28,
      bestEightFan: 0.36,
      stateEval: {
        valueEv: 3.1,
        winProb: 0.24,
        dealInProb: 0.08,
        eightFanProb: 0.21,
        fanBuckets: [0.79, 0.12, 0.05, 0.03, 0.01],
        handDealIn: { 0: 0.012, 4: 0.055, 12: 0.031 },
        dealInSource: 'dealin_pc_v2',
      },
      explanationKo: i % 5 === 0 ? '방총 위험이 4.2%로 높았어요' : undefined,
      severity: i % 5 === 0 ? 'minor' : 'match',
      candidates: [
        {
          action: { type: 'discard', tile: (i + 1) % 27 },
          label: '타패',
          prob: 0.62,
          ev: 3.35,
          winProb: 0.26,
          dealInProb: 0.015,
          eightFanProb: 0.36,
          fanBuckets: [0.64, 0.2, 0.1, 0.04, 0.02],
        },
        {
          action: { type: 'discard', tile: i % 27 },
          label: '타패',
          prob: 0.34,
          ev: 2.1,
          winProb: 0.2,
          dealInProb: 0.042,
          eightFanProb: 0.28,
        },
      ],
    })),
  };

  return {
    id: 'sync_test_match_001',
    savedAt: 1798740000123,
    matchLength: 'east',
    players,
    finalScores: [...eng.scores] as [number, number, number, number],
    rounds: eng.completedRounds,
    botzoneJsonl: eng.exportBotzoneJsonl(),
    aiReview: fakeReview,
    aiReviewsByKey: { '0::mars-transformer-ppo': fakeReview },
  };
}

describe('Extreme Bit-Packed MCR Sync Codec (MCRZ1) + Cloud Sync E2E', () => {
  it('losslessly round-trips full MCR match + AI reviews with >90% compression', () => {
    const rec = buildRealisticMatchRecord();
    const rawJsonBytes = Buffer.from(JSON.stringify(rec), 'utf8').length;

    const mcrz1 = encodeSavedMatchBitPacked(rec);
    expect(isMcrz1Magic(mcrz1)).toBe(true);

    const brotli11 = brotliCompressSync(Buffer.from(mcrz1), {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 },
    });
    const savingsPct = (1 - brotli11.length / rawJsonBytes) * 100;
    expect(savingsPct).toBeGreaterThan(90);

    const decoded = decodeSavedMatchBitPacked(mcrz1);
    expect(decoded.id).toBe(rec.id);
    expect(decoded.matchLength).toBe(rec.matchLength);
    expect(decoded.finalScores).toEqual(rec.finalScores);
    expect(decoded.rounds.length).toBe(rec.rounds.length);
    for (let i = 0; i < rec.rounds.length; i++) {
      expect(decoded.rounds[i].events).toEqual(rec.rounds[i].events);
      expect(decoded.rounds[i].initialWall).toEqual(rec.rounds[i].initialWall);
      expect(decoded.rounds[i].settlement.scoreDeltas).toEqual(rec.rounds[i].settlement.scoreDeltas);
    }
    expect(decoded.botzoneJsonl).toBe(rec.botzoneJsonl);
    expect(decoded.aiReviewsByKey?.['0::mars-transformer-ppo']?.decisions.length).toBe(40);
    expect(decoded.aiReview?.grade).toBe('S');
    expect(decoded.aiReview?.decisions[0].stateEval?.dealInSource).toBe('dealin_pc_v2');
  });

  it('syncs compressed state, MCRZ1 matches, tombstones, and logout-all via OnlinePartyServer', async () => {
    const srv = new OnlinePartyServer({ dbPath: ':memory:' });
    const port = await srv.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${port}`;
    try {
      const regRes = await fetch(`${base}/api/auth/guest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nickname: '동기화유저', avatarVoiceId: 'zundamon' }),
      });
      const reg = (await regRes.json()) as { ok: boolean; token: string };
      expect(reg.ok).toBe(true);
      const auth = { Authorization: `Bearer ${reg.token}` };

      // 1. Upload gzipped state
      const stateGz = gzipSync(Buffer.from(JSON.stringify({ theme: 'dark', updatedAt: 12345 }), 'utf8'));
      const putStateRes = await fetch(`${base}/api/sync/state`, {
        method: 'PUT',
        headers: { ...auth, 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' },
        body: stateGz,
      });
      expect(putStateRes.status).toBe(200);

      // 2. Upload gzipped MCRZ1 match + AI review
      const rec = buildRealisticMatchRecord();
      const rawLen = Buffer.from(JSON.stringify(rec), 'utf8').length;
      const mcrz1 = encodeSavedMatchBitPacked(rec);
      const putMatchRes = await fetch(`${base}/api/sync/matches/${encodeURIComponent(rec.id)}`, {
        method: 'PUT',
        headers: {
          ...auth,
          'Content-Type': 'application/octet-stream',
          'Content-Encoding': 'gzip',
          'X-Raw-Bytes': String(rawLen),
          'X-Match-Length': rec.matchLength,
          'X-Saved-At': String(rec.savedAt),
          'X-Review-Keys': encodeURIComponent(JSON.stringify(['0::mars-transformer-ppo'])),
          'X-Final-Scores': JSON.stringify(rec.finalScores),
        },
        body: gzipSync(Buffer.from(mcrz1)),
      });
      const putMatch = (await putMatchRes.json()) as { ok: boolean; compressedBytes: number };
      expect(putMatchRes.status).toBe(200);
      expect(putMatch.ok).toBe(true);
      expect(putMatch.compressedBytes).toBeLessThan(rawLen * 0.1);

      // 3. Manifest reflects compressed stats + review keys
      const manRes = await fetch(`${base}/api/sync/manifest`, { headers: auth });
      const man = (await manRes.json()) as {
        ok: boolean;
        state: { theme: string };
        matches: Array<{ matchId: string; reviewKeys: string[]; deleted: boolean }>;
        stats: { totalMatches: number; totalReviews: number; totalCompressedBytes: number };
      };
      expect(man.ok).toBe(true);
      expect(man.state.theme).toBe('dark');
      expect(man.stats.totalMatches).toBe(1);
      expect(man.stats.totalReviews).toBe(1);
      expect(man.matches[0].reviewKeys).toEqual(['0::mars-transformer-ppo']);

      // 4. Download & decode back into full SavedMatchRecord
      const getMatchRes = await fetch(`${base}/api/sync/matches/${encodeURIComponent(rec.id)}`, {
        headers: auth,
      });
      expect(getMatchRes.status).toBe(200);
      const downloaded = decodeSavedMatchBitPacked(new Uint8Array(await getMatchRes.arrayBuffer()));
      expect(downloaded.id).toBe(rec.id);
      expect(downloaded.aiReview?.decisions.length).toBe(40);

      // 5. Delete tombstone
      const delRes = await fetch(`${base}/api/sync/matches/${encodeURIComponent(rec.id)}`, {
        method: 'DELETE',
        headers: auth,
      });
      expect(delRes.status).toBe(200);
      const manAfterDel = (await (await fetch(`${base}/api/sync/manifest`, { headers: auth })).json()) as {
        matches: Array<{ matchId: string; deleted: boolean }>;
      };
      expect(manAfterDel.matches[0].deleted).toBe(true);

      // 6. Logout all invalidates session
      const loRes = await fetch(`${base}/api/auth/logout-all`, { method: 'POST', headers: auth });
      expect(loRes.status).toBe(200);
      const meAfter = await fetch(`${base}/api/auth/me`, { headers: auth });
      expect(meAfter.status).toBe(401);
    } finally {
      await srv.close();
    }
  });

  it('parses /settings route and computes smooth PTR rubber-band pull distance', () => {
    expect(resolveRouteFromPath('/settings').tab).toBe('settings');
    expect(pathForRoute('settings')).toBe('/settings');
    expect(computePullDistance(0)).toBe(0);
    expect(computePullDistance(PTR_DEAD_ZONE_PX)).toBe(0);
    const mid = computePullDistance(120);
    expect(mid).toBeGreaterThan(40);
    expect(mid).toBeLessThan(PTR_MAX_PULL_PX);
  });
});
