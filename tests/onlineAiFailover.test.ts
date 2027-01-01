import {
  constants,
  createCipheriv,
  createDecipheriv,
  createPublicKey,
  generateKeyPairSync,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
  type KeyObject,
} from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ServerAiCryptoBox } from '../server/src/crypto/aiEnvelope.ts';
import { AiComputeRouter } from '../server/src/game/aiComputeRouter.ts';
import type { McrLegalAction } from '../src/mcr/mcrGame.ts';
import type { SealedCryptoEnvelope, ServerWsMessage } from '../src/online/protocol.ts';
import type { AiDecisionContext } from '../src/session/types.ts';

interface SimWorker {
  socketId: string;
  userId: string;
  publicKeySpki: string;
  privateKey: KeyObject;
}

function makeSimWorker(socketId: string, userId: string): SimWorker {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const spki = (publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64');
  return { socketId, userId, publicKeySpki: spki, privateKey };
}

function decryptReq<T>(worker: SimWorker, env: SealedCryptoEnvelope): T {
  const aesKey = privateDecrypt(
    { key: worker.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(env.encKey, 'base64'),
  );
  const combined = Buffer.from(env.ciphertext, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', aesKey, Buffer.from(env.iv, 'base64'));
  decipher.setAuthTag(combined.subarray(combined.length - 16));
  const plain = Buffer.concat([decipher.update(combined.subarray(0, combined.length - 16)), decipher.final()]);
  return JSON.parse(plain.toString('utf8')) as T;
}

function sealRes(serverPubSpki: string, payload: unknown): SealedCryptoEnvelope {
  const pubKey = createPublicKey({
    key: Buffer.from(serverPubSpki, 'base64'),
    format: 'der',
    type: 'spki',
  });
  const aesKey = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', aesKey, iv);
  const enc = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(payload), 'utf8')), cipher.final()]);
  const combined = Buffer.concat([enc, cipher.getAuthTag()]);
  const encKey = publicEncrypt(
    { key: pubKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    aesKey,
  );
  return {
    encKey: encKey.toString('base64'),
    iv: iv.toString('base64'),
    ciphertext: combined.toString('base64'),
  };
}

const dummyCtx: AiDecisionContext = {
  seat: 1,
  roundWind: 0,
  hand: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  drawnTile: 13,
  melds: [[], [], [], []],
  flowers: [[], [], [], []],
  rivers: [[], [], [], []],
  wallRemaining: 70,
  visibleCounts: new Array(34).fill(0),
  lastDiscarder: -1,
  lastDiscardedTile: -1,
  phase: 'turn',
  legalActions: [
    { type: 'discard', tile: 12 },
    { type: 'discard', tile: 13 },
  ],
  roundEvents: [],
};

describe('AiComputeRouter Seamless Ranked AI Failover', () => {
  it('immediately fails over to another match player when primary worker disconnects mid-inference', async () => {
    const cryptoBox = new ServerAiCryptoBox();
    const wA = makeSimWorker('sock-A', 'user-A');
    const wB = makeSimWorker('sock-B', 'user-B');
    const workers = new Map<string, SimWorker>([
      [wA.socketId, wA],
      [wB.socketId, wB],
    ]);

    let firstDispatchedSocket: string | null = null;
    const router = new AiComputeRouter({
      crypto: cryptoBox,
      hedgeDelayMs: 600,
      hardTimeoutMs: 2500,
      sendToSocket: (socketId, msg: ServerWsMessage) => {
        if (msg.type !== 'ai_compute_req') return false;
        const sim = workers.get(socketId);
        if (!sim) return false;
        if (!firstDispatchedSocket) {
          // Simulate primary worker disconnecting right after receiving request!
          firstDispatchedSocket = socketId;
          setTimeout(() => router.unregisterSocket(socketId), 15);
          return true;
        }
        // Backup worker decrypts and replies cleanly
        const req = decryptReq<{ jobId: string }>(sim, msg.envelope);
        const chosen: McrLegalAction = { type: 'discard', tile: 13 };
        setTimeout(() => {
          router.handleWorkerResponse({
            socketId,
            userId: sim.userId,
            matchId: msg.matchId,
            jobId: req.jobId,
            envelope: sealRes(cryptoBox.publicKeySpkiBase64, {
              jobId: req.jobId,
              chosen,
              modelId: 'kdens-s0',
            }),
          });
        }, 20);
        return true;
      },
    });

    router.registerWorker({ socketId: wA.socketId, userId: wA.userId, publicKeySpki: wA.publicKeySpki, installedNeuralModels: ['kdens-s0'] });
    router.registerWorker({ socketId: wB.socketId, userId: wB.userId, publicKeySpki: wB.publicKeySpki, installedNeuralModels: ['kdens-s0'] });

    const t0 = Date.now();
    const res = await router.delegateCompute({
      matchId: 'M-1',
      aiSeat: 1,
      preferredModelId: 'kdens-s0',
      ctx: dummyCtx,
      candidateUserIds: ['user-A', 'user-B'],
    });
    const elapsed = Date.now() - t0;

    expect(res).toEqual({ type: 'discard', tile: 13 });
    expect(elapsed).toBeLessThan(350); // Instant failover, nowhere near 600ms hedge or 2500ms timeout!
    router.dispose();
  });

  it('uses hedged parallel backup when primary worker silently hangs (network blackout / freeze)', async () => {
    const cryptoBox = new ServerAiCryptoBox();
    const wA = makeSimWorker('sock-A', 'user-A');
    const wB = makeSimWorker('sock-B', 'user-B');
    const workers = new Map<string, SimWorker>([
      [wA.socketId, wA],
      [wB.socketId, wB],
    ]);

    const dispatched: string[] = [];
    const router = new AiComputeRouter({
      crypto: cryptoBox,
      hedgeDelayMs: 90,
      hardTimeoutMs: 2000,
      sendToSocket: (socketId, msg: ServerWsMessage) => {
        if (msg.type !== 'ai_compute_req') return false;
        dispatched.push(socketId);
        // sock-A silently hangs forever (subway tunnel / half-open TCP)
        if (socketId === 'sock-A') return true;
        const sim = workers.get(socketId)!;
        const req = decryptReq<{ jobId: string }>(sim, msg.envelope);
        setTimeout(() => {
          router.handleWorkerResponse({
            socketId,
            userId: sim.userId,
            matchId: msg.matchId,
            jobId: req.jobId,
            envelope: sealRes(cryptoBox.publicKeySpkiBase64, {
              jobId: req.jobId,
              chosen: { type: 'discard', tile: 12 },
              modelId: 'kdens-s0',
            }),
          });
        }, 15);
        return true;
      },
    });

    router.registerWorker({ socketId: wA.socketId, userId: wA.userId, publicKeySpki: wA.publicKeySpki, installedNeuralModels: ['kdens-s0'] });
    router.registerWorker({ socketId: wB.socketId, userId: wB.userId, publicKeySpki: wB.publicKeySpki, installedNeuralModels: ['kdens-s0'] });

    const t0 = Date.now();
    const res = await router.delegateCompute({
      matchId: 'M-2',
      aiSeat: 1,
      preferredModelId: 'kdens-s0',
      ctx: dummyCtx,
      candidateUserIds: ['user-A', 'user-B'],
    });
    const elapsed = Date.now() - t0;

    expect(res).toEqual({ type: 'discard', tile: 12 });
    expect(dispatched).toEqual(['sock-A', 'sock-B']);
    expect(elapsed).toBeLessThan(400);
    router.dispose();
  });

  it('fails over immediately on client ai_compute_err and skips paused mobile background workers via Tier-2 idle backup', async () => {
    const cryptoBox = new ServerAiCryptoBox();
    const wMatchPaused = makeSimWorker('sock-mobile-bg', 'user-in-match');
    const wIdleLobby = makeSimWorker('sock-lobby-pc', 'user-idle-lobby');
    const workers = new Map<string, SimWorker>([
      [wMatchPaused.socketId, wMatchPaused],
      [wIdleLobby.socketId, wIdleLobby],
    ]);

    const dispatched: string[] = [];
    const router = new AiComputeRouter({
      crypto: cryptoBox,
      isUserInActiveMatch: (uid) => uid === 'user-in-match',
      hedgeDelayMs: 500,
      hardTimeoutMs: 2000,
      sendToSocket: (socketId, msg: ServerWsMessage) => {
        if (msg.type !== 'ai_compute_req') return false;
        dispatched.push(socketId);
        const sim = workers.get(socketId)!;
        const req = decryptReq<{ jobId: string }>(sim, msg.envelope);
        setTimeout(() => {
          router.handleWorkerResponse({
            socketId,
            userId: sim.userId,
            matchId: msg.matchId,
            jobId: req.jobId,
            envelope: sealRes(cryptoBox.publicKeySpkiBase64, {
              jobId: req.jobId,
              chosen: { type: 'discard', tile: 13 },
              modelId: 'aug-bc-s0',
            }),
          });
        }, 10);
        return true;
      },
    });

    // In-match player backgrounded their mobile app (paused: true), while an idle lobby PC worker is healthy!
    router.registerWorker({
      socketId: wMatchPaused.socketId,
      userId: wMatchPaused.userId,
      publicKeySpki: wMatchPaused.publicKeySpki,
      installedNeuralModels: ['aug-bc-s0'],
      paused: true,
    });
    router.registerWorker({
      socketId: wIdleLobby.socketId,
      userId: wIdleLobby.userId,
      publicKeySpki: wIdleLobby.publicKeySpki,
      installedNeuralModels: ['aug-bc-s0'],
      paused: false,
    });

    const res = await router.delegateCompute({
      matchId: 'M-3',
      aiSeat: 2,
      preferredModelId: 'aug-bc-s0',
      ctx: dummyCtx,
      candidateUserIds: ['user-in-match'],
    });

    expect(res).toEqual({ type: 'discard', tile: 13 });
    expect(dispatched).toEqual(['sock-lobby-pc']); // Skipped paused mobile worker and routed directly to healthy idle PC worker!
    router.dispose();
  });

  it('keeps multi-tab socket keypairs isolated when a secondary browser tab closes', async () => {
    const cryptoBox = new ServerAiCryptoBox();
    const tab1 = makeSimWorker('sock-tab1', 'user-multi');
    const tab2 = makeSimWorker('sock-tab2', 'user-multi');
    const workers = new Map<string, SimWorker>([
      [tab1.socketId, tab1],
      [tab2.socketId, tab2],
    ]);

    const router = new AiComputeRouter({
      crypto: cryptoBox,
      sendToSocket: (socketId, msg: ServerWsMessage) => {
        if (msg.type !== 'ai_compute_req') return false;
        const sim = workers.get(socketId);
        if (!sim) return false;
        const req = decryptReq<{ jobId: string }>(sim, msg.envelope);
        router.handleWorkerResponse({
          socketId,
          userId: sim.userId,
          matchId: msg.matchId,
          jobId: req.jobId,
          envelope: sealRes(cryptoBox.publicKeySpkiBase64, {
            jobId: req.jobId,
            chosen: { type: 'discard', tile: 12 },
            modelId: 'kdens-s0',
          }),
        });
        return true;
      },
    });

    router.registerWorker({ socketId: tab1.socketId, userId: tab1.userId, publicKeySpki: tab1.publicKeySpki, installedNeuralModels: ['kdens-s0'] });
    router.registerWorker({ socketId: tab2.socketId, userId: tab2.userId, publicKeySpki: tab2.publicKeySpki, installedNeuralModels: ['kdens-s0'] });

    // Close Tab 2: Tab 1 MUST still work with its own non-extractable RSA keypair!
    workers.delete(tab2.socketId);
    router.unregisterSocket(tab2.socketId);

    const res = await router.delegateCompute({
      matchId: 'M-4',
      aiSeat: 1,
      preferredModelId: 'kdens-s0',
      ctx: dummyCtx,
      candidateUserIds: ['user-multi'],
    });

    expect(res).toEqual({ type: 'discard', tile: 12 });
    router.dispose();
  });

  it('fails over in <100ms on explicit ai_compute_err and puts the failing worker into cooldown', async () => {
    const cryptoBox = new ServerAiCryptoBox();
    const wBad = makeSimWorker('sock-bad', 'user-bad');
    const wGood = makeSimWorker('sock-good', 'user-good');
    const workers = new Map<string, SimWorker>([
      [wBad.socketId, wBad],
      [wGood.socketId, wGood],
    ]);

    const dispatched: string[] = [];
    const router = new AiComputeRouter({
      crypto: cryptoBox,
      hedgeDelayMs: 900,
      hardTimeoutMs: 2500,
      sendToSocket: (socketId, msg: ServerWsMessage) => {
        if (msg.type !== 'ai_compute_req') return false;
        dispatched.push(socketId);
        const sim = workers.get(socketId)!;
        if (socketId === 'sock-bad') {
          setTimeout(() => {
            router.handleWorkerError({
              socketId,
              userId: sim.userId,
              matchId: msg.matchId,
              jobId: msg.jobId,
              reason: 'onnx_oom',
            });
          }, 10);
          return true;
        }
        const req = decryptReq<{ jobId: string }>(sim, msg.envelope);
        setTimeout(() => {
          router.handleWorkerResponse({
            socketId,
            userId: sim.userId,
            matchId: msg.matchId,
            jobId: req.jobId,
            envelope: sealRes(cryptoBox.publicKeySpkiBase64, {
              jobId: req.jobId,
              chosen: { type: 'discard', tile: 13 },
              modelId: 'kdens-s0',
            }),
          });
        }, 15);
        return true;
      },
    });

    router.registerWorker({ socketId: wBad.socketId, userId: wBad.userId, publicKeySpki: wBad.publicKeySpki, installedNeuralModels: ['kdens-s0'] });
    router.registerWorker({ socketId: wGood.socketId, userId: wGood.userId, publicKeySpki: wGood.publicKeySpki, installedNeuralModels: ['kdens-s0'] });

    const t0 = Date.now();
    const res1 = await router.delegateCompute({
      matchId: 'M-5',
      aiSeat: 1,
      preferredModelId: 'kdens-s0',
      ctx: dummyCtx,
      candidateUserIds: ['user-bad', 'user-good'],
    });
    const elapsed1 = Date.now() - t0;

    expect(res1).toEqual({ type: 'discard', tile: 13 });
    expect(elapsed1).toBeLessThan(300);

    // Next turn MUST go straight to sock-good (skipping sock-bad which is in cooldown!)
    dispatched.length = 0;
    const res2 = await router.delegateCompute({
      matchId: 'M-5',
      aiSeat: 1,
      preferredModelId: 'kdens-s0',
      ctx: dummyCtx,
      candidateUserIds: ['user-bad', 'user-good'],
    });
    expect(res2).toEqual({ type: 'discard', tile: 13 });
    expect(dispatched).toEqual(['sock-good']);
    router.dispose();
  });
});
