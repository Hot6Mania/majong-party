/**
 * Public-Key Hybrid Encryption Envelope (`RSA-OAEP-256` + `AES-256-GCM`)
 * for Distributed Local ONNX Neural AI Compute.
 *
 * - Server holds an ephemeral 2048-bit RSA-OAEP keypair in memory.
 * - Each client worker generates its own ephemeral WebCrypto RSA-OAEP keypair in memory.
 * - Server -> Worker (`ai_compute_req`): sealed with Worker's RSA public key + ephemeral AES-256-GCM key.
 * - Worker -> Server (`ai_compute_res`): sealed with Server's RSA public key + ephemeral AES-256-GCM key.
 * - Zero third-party crypto dependencies (100% Node built-in `node:crypto`).
 */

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
import type { SealedCryptoEnvelope } from '../../../src/online/protocol.ts';

export class ServerAiCryptoBox {
  private readonly privateKey: KeyObject;
  readonly publicKeySpkiBase64: string;

  constructor() {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    this.privateKey = privateKey;
    const spkiDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
    this.publicKeySpkiBase64 = spkiDer.toString('base64');
  }

  /** Seal a JSON payload using a recipient's SPKI DER Base64 RSA-OAEP public key */
  sealWithPublicKey(recipientSpkiBase64: string, payload: unknown): SealedCryptoEnvelope {
    const pubKey = createPublicKey({
      key: Buffer.from(recipientSpkiBase64, 'base64'),
      format: 'der',
      type: 'spki',
    });
    const aesKey = randomBytes(32);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', aesKey, iv);
    const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
    const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    const combined = Buffer.concat([enc, tag]);

    const encKey = publicEncrypt(
      {
        key: pubKey,
        padding: constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256',
      },
      aesKey,
    );

    return {
      encKey: encKey.toString('base64'),
      iv: iv.toString('base64'),
      ciphertext: combined.toString('base64'),
    };
  }

  /** Unseal a `SealedCryptoEnvelope` encrypted with this server's RSA-OAEP public key */
  unsealWithServerPrivateKey<T = unknown>(envelope: SealedCryptoEnvelope): T {
    const encKeyBuf = Buffer.from(envelope.encKey, 'base64');
    const ivBuf = Buffer.from(envelope.iv, 'base64');
    const combined = Buffer.from(envelope.ciphertext, 'base64');
    if (ivBuf.length !== 12 || combined.length < 17) {
      throw new Error('Malformed sealed envelope');
    }

    const aesKey = privateDecrypt(
      {
        key: this.privateKey,
        padding: constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256',
      },
      encKeyBuf,
    );

    const encData = combined.subarray(0, combined.length - 16);
    const authTag = combined.subarray(combined.length - 16);
    const decipher = createDecipheriv('aes-256-gcm', aesKey, ivBuf);
    decipher.setAuthTag(authTag);
    const plain = Buffer.concat([decipher.update(encData), decipher.final()]);
    return JSON.parse(plain.toString('utf8')) as T;
  }
}
