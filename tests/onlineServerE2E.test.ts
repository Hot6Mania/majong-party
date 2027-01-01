import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ServerAiCryptoBox } from '../server/src/crypto/aiEnvelope.ts';
import { OnlinePartyServer } from '../server/src/onlineServer.ts';
import type { ServerWsMessage } from '../src/online/protocol.ts';
import { diagLog } from '../src/storage/diagLogger.ts';
import type { SavedMatchRecord } from '../src/storage/matchHistory.ts';
import {
  decodeSavedMatchBitPacked,
  encodeSavedMatchBitPacked,
} from '../src/storage/mcrSyncCodec.ts';

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function openWs(url: string): Promise<{ ws: WebSocket; msgs: ServerWsMessage[] }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const msgs: ServerWsMessage[] = [];
    ws.addEventListener('message', (ev) => {
      try {
        msgs.push(JSON.parse(String(ev.data)) as ServerWsMessage);
      } catch {
        // ignore
      }
    });
    ws.addEventListener('open', () => resolve({ ws, msgs }), { once: true });
    ws.addEventListener('error', (err) => reject(err), { once: true });
  });
}

async function waitForMsg<T extends ServerWsMessage['type']>(
  msgs: ServerWsMessage[],
  type: T,
  timeoutMs = 5000,
): Promise<Extract<ServerWsMessage, { type: T }>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = msgs.find((m) => m.type === type);
    if (found) return found as Extract<ServerWsMessage, { type: T }>;
    await sleep(20);
  }
  throw new Error(`Timed out waiting for WS message type="${type}"`);
}

describe('Phase 2 E2E: Live HTTP + WebSocket OnlinePartyServer (Season 0)', () => {
  it('runs guest auth, friends, tournament, report, 4-player WS ranked match, and health check', async () => {
    const server = new OnlinePartyServer({
      dbPath: ':memory:',
      matchmakerConfig: { tickIntervalMs: 50, readyCheckTimeoutMs: 5000, aiFillWaitMs: 120_000 },
      roomTimingOverride: {
        timeBaseSec: 5,
        timeBankSec: 20,
        reconnectGraceMs: 40,
        disconnectTurnHuMs: 10,
        disconnectClaimHuMs: 10,
        disconnectTsumogiriMs: 15,
        disconnectSkipMs: 10,
        autoFlowerMs: 5,
        roundEndAutoNextMs: 50,
      },
      heartbeatIntervalMs: 60_000,
    });
    const port = await server.listen(0, '127.0.0.1');
    const baseUrl = `http://127.0.0.1:${port}`;
    const wsUrl = `ws://127.0.0.1:${port}/ws`;

    try {
      // 1. Health check reports Season 0
      const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json() as Promise<any>);
      expect(health.ok).toBe(true);
      expect(health.season.id).toBe('S0');
      expect(health.season.labelKo).toBe('시즌 0');

      // 2. Register 4 guest accounts
      const accounts: Array<{ token: string; user: any }> = [];
      for (let i = 0; i < 4; i++) {
        const res = await fetch(`${baseUrl}/api/auth/guest`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ nickname: `작사${i + 1}`, avatarVoiceId: 'zundamon' }),
        }).then((r) => r.json() as Promise<any>);
        expect(res.ok).toBe(true);
        expect(res.user.seasonId).toBe('S0');
        accounts.push(res);
      }

      // 3. Friends request & accept
      const fReq = await fetch(`${baseUrl}/api/friends/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accounts[0].token}` },
        body: JSON.stringify({ target: accounts[1].user.friendCode }),
      }).then((r) => r.json() as Promise<any>);
      expect(fReq.ok).toBe(true);

      const fAcc = await fetch(`${baseUrl}/api/friends/respond`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accounts[1].token}` },
        body: JSON.stringify({ peerId: accounts[0].user.id, accept: true }),
      }).then((r) => r.json() as Promise<any>);
      expect(fAcc.ok).toBe(true);

      const fList = await fetch(`${baseUrl}/api/friends`, {
        headers: { Authorization: `Bearer ${accounts[0].token}` },
      }).then((r) => r.json() as Promise<any>);
      expect(fList.friends.length).toBe(1);
      expect(fList.friends[0].status).toBe('accepted');

      // 4. Tournament create & join
      const tCreate = await fetch(`${baseUrl}/api/tournaments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accounts[0].token}` },
        body: JSON.stringify({ title: '시즌0 오픈 대회', matchLength: 'east', scoringRule: 'best_3_consec' }),
      }).then((r) => r.json() as Promise<any>);
      expect(tCreate.ok).toBe(true);
      const tJoin = await fetch(`${baseUrl}/api/tournaments/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accounts[1].token}` },
        body: JSON.stringify({ joinCode: tCreate.tournament.joinCode }),
      }).then((r) => r.json() as Promise<any>);
      expect(tJoin.ok).toBe(true);
      expect(tJoin.tournament.participantCount).toBe(2);

      // 5. Connect 4 live WebSockets, authenticate, join ranked queue (east), accept Ready Check
      const clients = await Promise.all(accounts.map(() => openWs(wsUrl)));
      for (let i = 0; i < 4; i++) {
        clients[i].ws.send(JSON.stringify({ type: 'auth', token: accounts[i].token }));
      }
      await Promise.all(clients.map((c) => waitForMsg(c.msgs, 'auth_ok')));

      for (let i = 0; i < 4; i++) {
        clients[i].ws.send(JSON.stringify({ type: 'queue_join', lengths: ['east'] }));
      }

      const rc0 = await waitForMsg(clients[0].msgs, 'ready_check');
      for (let i = 0; i < 4; i++) {
        clients[i].ws.send(
          JSON.stringify({ type: 'ready_check_reply', proposalId: rc0.proposalId, accept: true }),
        );
      }

      const mf0 = await waitForMsg(clients[0].msgs, 'match_found');
      const snap0 = await waitForMsg(clients[0].msgs, 'match_snapshot');
      expect(snap0.snapshot.sessionKind).toBe('remote_ws');
      expect(snap0.snapshot.coachHints).toBeNull();
      expect(snap0.snapshot.spectateDelaySec).toBe(420);

      // 6. Report submission during live match + duplicate block
      const rep1 = await fetch(`${baseUrl}/api/reports`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accounts[0].token}` },
        body: JSON.stringify({
          targetUserId: accounts[1].user.id,
          matchId: mf0.matchId,
          roundIndex: 0,
          category: 'stall',
          detail: '고의로 시간을 끌었습니다',
        }),
      }).then((r) => r.json() as Promise<any>);
      expect(rep1.ok).toBe(true);

      const repDup = await fetch(`${baseUrl}/api/reports`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accounts[0].token}` },
        body: JSON.stringify({
          targetUserId: accounts[1].user.id,
          matchId: mf0.matchId,
          category: 'stall',
          detail: '중복 신고 테스트',
        }),
      }).then((r) => r.json() as Promise<any>);
      expect(repDup.ok).toBe(false);

      // 7. Disconnect client 0 -> triggers ⚡ 번개맨 -> Reconnect client 0 -> receives reload snapshot!
      clients[0].ws.close();
      await sleep(120);
      const reconn0 = await openWs(wsUrl);
      reconn0.ws.send(JSON.stringify({ type: 'auth', token: accounts[0].token }));
      const authBack = await waitForMsg(reconn0.msgs, 'auth_ok');
      expect(authBack.user.activeMatchId).toBe(mf0.matchId);
      const reloadSnap = await waitForMsg(reconn0.msgs, 'match_snapshot');
      expect(reloadSnap.matchId).toBe(mf0.matchId);

      // 7b. Duplicate-login prevention while in an active online match:
      // Opening a 2nd session for client 0 immediately kicks the older socket (`session_kicked`)
      // while seamlessly handing over active match control to the new socket!
      const dup0 = await openWs(wsUrl);
      dup0.ws.send(JSON.stringify({ type: 'auth', token: accounts[0].token }));
      const kickedMsg = await waitForMsg(reconn0.msgs, 'session_kicked');
      expect(kickedMsg.reason).toBeTruthy();
      const dupAuth = await waitForMsg(dup0.msgs, 'auth_ok');
      expect(dupAuth.user.activeMatchId).toBe(mf0.matchId);
      const dupSnap = await waitForMsg(dup0.msgs, 'match_snapshot');
      expect(dupSnap.matchId).toBe(mf0.matchId);

      // Clean up sockets
      reconn0.ws.close();
      dup0.ws.close();
      for (let i = 1; i < 4; i++) clients[i].ws.close();

      // 8. Verify Email login is removed (404 even when authenticated) & Discord providers endpoint works
      const emailRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accounts[0].token}` },
        body: JSON.stringify({ email: 'a@b.com', password: '123' }),
      });
      expect(emailRes.status).toBe(404);

      const prov = await fetch(`${baseUrl}/api/auth/providers`).then((r) => r.json() as Promise<any>);
      expect(prov.ok).toBe(true);
      expect(typeof prov.discordEnabled).toBe('boolean');

      // 8b. Android Discord OAuth must NEVER redirect external Chrome to appassets.androidplatform.net
      const handoffId = 'android_test_handoff_0123456789abcdef';
      const startRes = await fetch(
        `${baseUrl}/api/auth/discord/start?return_origin=${encodeURIComponent('https://appassets.androidplatform.net')}&return_path=/online&client=android&handoff_id=${handoffId}`,
        { redirect: 'manual' },
      );
      expect(startRes.status).toBe(200);
      expect(startRes.headers.get('content-type') || '').toContain('text/html');
      const startHtml = await startRes.text();
      expect(startHtml).toContain('jakyeon://auth/callback');
      expect(startHtml).not.toContain('appassets.androidplatform.net');

      const handoffRes = await fetch(`${baseUrl}/api/auth/discord/handoff?id=${handoffId}`).then(
        (r) => r.json() as Promise<any>,
      );
      expect(handoffRes.ok).toBe(true);
      expect(handoffRes.status).toBe('done');
      expect(handoffRes.error).toBeTruthy();

      // Second read must return pending (strictly one-time consume!)
      const handoffAgain = await fetch(`${baseUrl}/api/auth/discord/handoff?id=${handoffId}`).then(
        (r) => r.json() as Promise<any>,
      );
      expect(handoffAgain.status).toBe('pending');

      // 8c. Verify public MCRZ1 + Brotli-11 Paipu & AI Review sharing + content deduplication
      const sampleRec: SavedMatchRecord = {
        id: 'share-e2e-match-1',
        savedAt: Date.now(),
        matchLength: 'one_round',
        players: [
          { playerIdx: 0, name: '유저A', isHuman: true, voiceId: 'zundamon' },
          { playerIdx: 1, name: 'AI1', isHuman: false, aiModelId: 'mars-transformer-ppo', voiceId: 'kasukabe_tsumugi' },
          { playerIdx: 2, name: 'AI2', isHuman: false, aiModelId: 'kdens-s0', voiceId: 'shikoku_metan' },
          { playerIdx: 3, name: 'AI3', isHuman: false, aiModelId: 'aug-bc-s0', voiceId: 'meimei_himari' },
        ],
        finalScores: [32, -8, -8, -16],
        rounds: [],
        botzoneJsonl: '',
      };
      const packed = encodeSavedMatchBitPacked(sampleRec);
      const sharePost1 = await fetch(`${baseUrl}/api/shares`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Raw-Bytes': String(JSON.stringify(sampleRec).length),
          'X-Match-Length': 'one_round',
          'X-Round-Count': '0',
          'X-Review-Count': '0',
        },
        body: Buffer.from(packed),
      }).then((r) => r.json() as Promise<any>);
      expect(sharePost1.ok).toBe(true);
      expect(typeof sharePost1.shareId).toBe('string');
      expect(sharePost1.deduplicated).toBe(false);

      // Re-sharing identical bytes must deduplicate to the same shareId
      const sharePost2 = await fetch(`${baseUrl}/api/shares`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: Buffer.from(packed),
      }).then((r) => r.json() as Promise<any>);
      expect(sharePost2.ok).toBe(true);
      expect(sharePost2.shareId).toBe(sharePost1.shareId);
      expect(sharePost2.deduplicated).toBe(true);

      // Public GET without auth returns intact MCRZ1 payload decodable across accounts
      const shareGet = await fetch(`${baseUrl}/api/shares/${sharePost1.shareId}`);
      expect(shareGet.status).toBe(200);
      const decoded = decodeSavedMatchBitPacked(new Uint8Array(await shareGet.arrayBuffer()));
      expect(decoded.id).toBe('share-e2e-match-1');
      expect(decoded.finalScores).toEqual([32, -8, -8, -16]);
      expect(decoded.players[0].name).toBe('유저A');

      // 9. Verify RSA-OAEP-256 + AES-256-GCM public-key hybrid encryption roundtrip & tamper rejection
      const boxA = new ServerAiCryptoBox();
      const boxB = new ServerAiCryptoBox();
      const sealed = boxA.sealWithPublicKey(boxB.publicKeySpkiBase64, {
        jobId: 'job-123',
        modelId: 'kdens-s0',
        chosen: { type: 'discard', tile: 4 },
      });
      const unsealed = boxB.unsealWithServerPrivateKey<{ jobId: string; modelId: string; chosen: { type: string; tile: number } }>(sealed);
      expect(unsealed.jobId).toBe('job-123');
      expect(unsealed.modelId).toBe('kdens-s0');
      expect(unsealed.chosen.tile).toBe(4);
      // Tampered ciphertext must throw
      expect(() =>
        boxB.unsealWithServerPrivateKey({ ...sealed, ciphertext: sealed.ciphertext.slice(0, -4) + 'AAAA' }),
      ).toThrow();

      // 10. Verify structured match diagnostic logger report format
      diagLog.setSession({ sessionId: 'test_sess', kind: 'online', summaryLine: 'ranked/full' });
      diagLog.info('test:event', 'sample online event');
      const report = diagLog.formatReport();
      expect(report).toContain('=== 작연 (Mahjong Party) 대국 진단 로그 ===');
      expect(report).toContain('session=test_sess ranked/full');
      expect(report).toContain('test:event | sample online event');
    } finally {
      await server.close();
    }
  });

  it('restores active online matches seamlessly from SQLite checkpoints across server restarts (no MATCH_NOT_FOUND)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-restart-e2e-'));
    const dbFile = path.join(tmpDir, 'online.sqlite');
    let server1: OnlinePartyServer | null = null;
    let server2: OnlinePartyServer | null = null;
    const sockets: WebSocket[] = [];

    try {
      server1 = new OnlinePartyServer({ dbPath: dbFile, heartbeatIntervalMs: 60_000 });
      const port1 = await server1.listen(0, '127.0.0.1');
      const base1 = `http://127.0.0.1:${port1}`;

      // Authenticate a human host and start a Friend Room (1 human + 3 AI, allowAiAssist: true)
      const g = await fetch(`${base1}/api/auth/guest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nickname: '재시작테스터' }),
      }).then((r) => r.json() as Promise<any>);
      expect(g.ok).toBe(true);
      const token = g.token as string;
      const authHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

      const c1 = await openWs(`ws://127.0.0.1:${port1}/ws`);
      sockets.push(c1.ws);
      c1.ws.send(JSON.stringify({ type: 'auth', token }));
      await waitForMsg(c1.msgs, 'auth_ok');

      const created = await fetch(`${base1}/api/friend-rooms`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ title: '재시작 테스트방', matchLength: 'east', allowAiAssist: true }),
      }).then((r) => r.json() as Promise<any>);
      expect(created.ok).toBe(true);
      expect(created.room.allowAiAssist).toBe(true);

      for (const slot of [1, 2, 3]) {
        const aiRes = await fetch(`${base1}/api/friend-rooms/ai`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ slot, aiModelId: 'builtin-tactical' }),
        }).then((r) => r.json() as Promise<any>);
        expect(aiRes.ok).toBe(true);
      }

      const started = await fetch(`${base1}/api/friend-rooms/start`, {
        method: 'POST',
        headers: authHeaders,
      }).then((r) => r.json() as Promise<any>);
      expect(started.ok).toBe(true);
      const matchId = started.matchId as string;

      const snap1 = await waitForMsg(c1.msgs, 'match_snapshot');
      expect(snap1.matchId).toBe(matchId);
      expect(snap1.snapshot.allowAiAssist).toBe(true);

      // Simulate clean server restart (close() flushes checkpoints -> fresh server2 boots on same SQLite DB)
      c1.ws.close();
      await server1.close();
      server1 = null;

      server2 = new OnlinePartyServer({ dbPath: dbFile, heartbeatIntervalMs: 60_000 });
      const port2 = await server2.listen(0, '127.0.0.1');

      const c2 = await openWs(`ws://127.0.0.1:${port2}/ws`);
      sockets.push(c2.ws);
      c2.ws.send(JSON.stringify({ type: 'auth', token }));
      const auth2 = await waitForMsg(c2.msgs, 'auth_ok');
      expect(auth2.user.activeMatchId).toBe(matchId);

      // Send match_resume -> MUST return restored match_snapshot (isReload: true), NEVER MATCH_NOT_FOUND!
      c2.ws.send(JSON.stringify({ type: 'match_resume', matchId }));
      const resumed = await waitForMsg(c2.msgs, 'match_snapshot');
      expect(c2.msgs.some((m) => m.type === 'error' && m.code === 'MATCH_NOT_FOUND')).toBe(false);
      expect(resumed.isReload).toBe(true);
      expect(resumed.snapshot.matchId).toBe(matchId);
      expect(resumed.snapshot.allowAiAssist).toBe(true);
      expect(resumed.snapshot.roundIndex).toBe(snap1.snapshot.roundIndex);
    } finally {
      for (const s of sockets) {
        try {
          s.close();
        } catch {
          // ignore
        }
      }
      if (server1) await server1.close();
      if (server2) await server2.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 15000);
});
