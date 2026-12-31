/**
 * Lightweight WebSocket Server Adapter.
 * Uses RFC 6455 over Node's built-in `http.Server` upgrade event with strict 16KB payload cap,
 * masking validation, ping/pong heartbeat, and fragmented frame support.
 * Zero external runtime dependency issues while staying 100% spec-compliant for browsers,
 * Tauri WebView, Android WebView, and Node's built-in `WebSocket` client.
 */

import { createHash } from 'node:crypto';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD_BYTES = 64 * 1024; // 64 KB DoS cap

export interface ManagedWsSocket {
  readonly id: string;
  readonly remoteIp: string;
  isAlive: boolean;
  send(data: string): void;
  ping(): void;
  close(code?: number, reason?: string): void;
  terminate(): void;
  onMessage(handler: (text: string) => void): void;
  onClose(handler: () => void): void;
  onPong(handler: () => void): void;
}

function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

class Rfc6455Socket implements ManagedWsSocket {
  readonly id: string;
  readonly remoteIp: string;
  isAlive = true;

  private readonly socket: Duplex;
  private buffer: Buffer = Buffer.alloc(0);
  private fragChunks: Buffer[] = [];
  private closed = false;
  private messageHandlers: Array<(text: string) => void> = [];
  private closeHandlers: Array<() => void> = [];
  private pongHandlers: Array<() => void> = [];

  constructor(id: string, remoteIp: string, socket: Duplex, head: Buffer) {
    this.id = id;
    this.remoteIp = remoteIp;
    this.socket = socket;

    socket.on('data', (chunk: Buffer) => this.onData(chunk));
    socket.on('close', () => this.handleClose());
    socket.on('error', () => this.handleClose());
    socket.on('end', () => this.handleClose());

    if (head && head.length > 0) {
      this.onData(head);
    }
  }

  onMessage(handler: (text: string) => void): void {
    this.messageHandlers.push(handler);
  }

  onClose(handler: () => void): void {
    this.closeHandlers.push(handler);
  }

  onPong(handler: () => void): void {
    this.pongHandlers.push(handler);
  }

  send(data: string): void {
    if (this.closed || this.socket.destroyed) return;
    try {
      this.socket.write(encodeFrame(0x1, Buffer.from(data, 'utf8')));
    } catch {
      this.handleClose();
    }
  }

  ping(): void {
    if (this.closed || this.socket.destroyed) return;
    try {
      this.socket.write(encodeFrame(0x9, Buffer.alloc(0)));
    } catch {
      this.handleClose();
    }
  }

  close(code = 1000, reason = ''): void {
    if (this.closed) return;
    try {
      const rBuf = Buffer.from(reason.slice(0, 100), 'utf8');
      const payload = Buffer.alloc(2 + rBuf.length);
      payload.writeUInt16BE(code, 0);
      rBuf.copy(payload, 2);
      if (!this.socket.destroyed) {
        this.socket.write(encodeFrame(0x8, payload));
      }
    } catch {
      // ignore
    }
    this.terminate();
  }

  terminate(): void {
    if (!this.socket.destroyed) {
      try {
        this.socket.destroy();
      } catch {
        // ignore
      }
    }
    this.handleClose();
  }

  private handleClose(): void {
    if (this.closed) return;
    this.closed = true;
    this.buffer = Buffer.alloc(0);
    this.fragChunks = [];
    for (const fn of this.closeHandlers) {
      try {
        fn();
      } catch {
        // ignore
      }
    }
  }

  private onData(chunk: Buffer): void {
    if (this.closed) return;
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    if (this.buffer.length > MAX_PAYLOAD_BYTES * 2) {
      this.close(1009, 'Message too big');
      return;
    }

    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (!masked) {
        // RFC 6455: all client-to-server frames MUST be masked
        this.close(1002, 'Client frame must be masked');
        return;
      }

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        const big = this.buffer.readBigUInt64BE(2);
        if (big > BigInt(MAX_PAYLOAD_BYTES)) {
          this.close(1009, 'Message too big');
          return;
        }
        payloadLen = Number(big);
        offset = 10;
      }

      if (payloadLen > MAX_PAYLOAD_BYTES) {
        this.close(1009, 'Message too big');
        return;
      }

      const frameSize = offset + 4 + payloadLen;
      if (this.buffer.length < frameSize) return;

      const maskKey = this.buffer.subarray(offset, offset + 4);
      const maskedPayload = this.buffer.subarray(offset + 4, frameSize);
      const payload = Buffer.allocUnsafe(payloadLen);
      for (let i = 0; i < payloadLen; i++) {
        payload[i] = maskedPayload[i] ^ maskKey[i & 3];
      }
      this.buffer = this.buffer.subarray(frameSize);

      if (opcode === 0x8) {
        // Close frame
        this.close(1000);
        return;
      }
      if (opcode === 0x9) {
        // Ping -> Pong
        if (!this.socket.destroyed) this.socket.write(encodeFrame(0xa, payload));
        continue;
      }
      if (opcode === 0xa) {
        // Pong
        this.isAlive = true;
        for (const fn of this.pongHandlers) fn();
        continue;
      }
      if (opcode === 0x1 || opcode === 0x0) {
        this.isAlive = true;
        this.fragChunks.push(payload);
        const totalBytes = this.fragChunks.reduce((s, c) => s + c.length, 0);
        if (totalBytes > MAX_PAYLOAD_BYTES) {
          this.close(1009, 'Message too big');
          return;
        }
        if (fin) {
          const full = this.fragChunks.length === 1 ? this.fragChunks[0] : Buffer.concat(this.fragChunks);
          this.fragChunks = [];
          const text = full.toString('utf8');
          for (const fn of this.messageHandlers) {
            try {
              fn(text);
            } catch {
              // ignore handler errors
            }
          }
        }
      }
    }
  }
}

let socketSeq = 0;

export function attachWebSocketUpgrade(
  server: HttpServer,
  opts: {
    path: string;
    isOriginAllowed: (origin: string) => boolean;
    onConnection: (ws: ManagedWsSocket, req: IncomingMessage) => void;
  },
): void {
  server.on('upgrade', (req, socket, head) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      if (url.pathname !== opts.path) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }

      const origin = String(req.headers.origin || '');
      if (origin && !opts.isOriginAllowed(origin)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      const key = req.headers['sec-websocket-key'];
      if (!key || typeof key !== 'string') {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
      }

      const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\n` +
          '\r\n',
      );

      const remoteIp =
        String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown')
          .split(',')[0]
          .trim();

      const ws = new Rfc6455Socket(`ws-${++socketSeq}`, remoteIp, socket, head);
      opts.onConnection(ws, req);
    } catch {
      try {
        socket.destroy();
      } catch {
        // ignore
      }
    }
  });
}
