/**
 * Pure TypeScript/Float32 browser runner for `Dannibal/ijcai-mahjong-ckpts-2026`
 * `champion/kdens_s*_fp16.npz` weights (Zero PyTorch / Zero Python conversion needed!).
 *
 * Unzips `.npz` with `fflate`, parses NumPy `.npy` headers (float16 / float32 / int64),
 * converts FP16 weights once into Float32Array on load, and runs the exact `NumpyResFused`
 * forward pass:
 *   stem Conv3x3(38->C) + ReLU
 *   N x [Conv3x3(C->C) + ReLU, Conv3x3(C->C), +residual, ReLU]
 *   Flatten(C*4*9) -> Linear(C*36 -> 512) + ReLU -> Linear(512 -> 235)
 */

import { unzipSync } from 'fflate';

interface NpyArray {
  shape: number[];
  data: Float32Array;
  int64First?: number;
}

function fp16ToFp32(h: number): number {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const f = h & 0x03ff;
  if (e === 0) {
    return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  }
  if (e === 0x1f) {
    return f ? NaN : (s ? -Infinity : Infinity);
  }
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}

function parseNpy(buf: Uint8Array): NpyArray {
  // Magic: \x93NUMPY
  if (buf[0] !== 0x93 || buf[1] !== 0x4e || buf[2] !== 0x55) {
    throw new Error('Invalid .npy magic header');
  }
  const major = buf[6];
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let headerLen: number;
  let dataOffset: number;
  if (major === 1) {
    headerLen = dv.getUint16(8, true);
    dataOffset = 10 + headerLen;
  } else {
    headerLen = dv.getUint32(8, true);
    dataOffset = 12 + headerLen;
  }
  const headerStr = new TextDecoder().decode(buf.subarray(dataOffset - headerLen, dataOffset));
  const descrMatch = /'descr'\s*:\s*'([^']+)'/.exec(headerStr);
  const shapeMatch = /'shape'\s*:\s*\(([^)]*)\)/.exec(headerStr);
  if (!descrMatch || !shapeMatch) {
    throw new Error(`Cannot parse .npy header: ${headerStr}`);
  }
  const descr = descrMatch[1];
  const shape = shapeMatch[1]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(Number);
  const total = shape.reduce((a, b) => a * b, 1);

  if (descr === '<f2' || descr === 'f2') {
    const out = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      out[i] = fp16ToFp32(dv.getUint16(dataOffset + i * 2, true));
    }
    return { shape, data: out };
  }
  if (descr === '<f4' || descr === 'f4') {
    const aligned = buf.slice(dataOffset, dataOffset + total * 4);
    return { shape, data: new Float32Array(aligned.buffer) };
  }
  if (descr === '<i8' || descr === 'i8') {
    const first = Number(dv.getBigInt64(dataOffset, true));
    return { shape, data: new Float32Array([first]), int64First: first };
  }
  if (descr === '<i4' || descr === 'i4') {
    const first = dv.getInt32(dataOffset, true);
    return { shape, data: new Float32Array([first]), int64First: first };
  }
  throw new Error(`Unsupported .npy dtype: ${descr}`);
}

export class ResFusedNpzModel {
  readonly channels: number;
  readonly blocks: number;
  private readonly stemW: Float32Array;
  private readonly stemB: Float32Array;
  private readonly bodyC1W: Float32Array[];
  private readonly bodyC1B: Float32Array[];
  private readonly bodyC2W: Float32Array[];
  private readonly bodyC2B: Float32Array[];
  private readonly foot1W: Float32Array;
  private readonly foot1B: Float32Array;
  private readonly foot3W: Float32Array;
  private readonly foot3B: Float32Array;
  private readonly footHidden: number;

  // Reusable scratch buffers to keep GC zero during forward
  private readonly colBuf: Float32Array;

  constructor(npzBytes: Uint8Array) {
    const files = unzipSync(npzBytes);
    const arrays = new Map<string, NpyArray>();
    for (const [name, bytes] of Object.entries(files)) {
      const key = name.endsWith('.npy') ? name.slice(0, -4) : name;
      arrays.set(key, parseNpy(bytes));
    }

    const stemW = arrays.get('stem.weight')!;
    const stemB = arrays.get('stem.bias')!;
    this.channels = stemW.shape[0];
    this.stemW = stemW.data;
    this.stemB = stemB.data;

    const metaBlocks = arrays.get('meta_blocks');
    if (metaBlocks?.int64First) {
      this.blocks = metaBlocks.int64First;
    } else {
      let maxB = -1;
      for (const k of arrays.keys()) {
        const m = /^body\.(\d+)\.c1\.weight$/.exec(k);
        if (m) maxB = Math.max(maxB, Number(m[1]));
      }
      this.blocks = maxB + 1;
    }

    this.bodyC1W = [];
    this.bodyC1B = [];
    this.bodyC2W = [];
    this.bodyC2B = [];
    for (let i = 0; i < this.blocks; i++) {
      this.bodyC1W.push(arrays.get(`body.${i}.c1.weight`)!.data);
      this.bodyC1B.push(arrays.get(`body.${i}.c1.bias`)!.data);
      this.bodyC2W.push(arrays.get(`body.${i}.c2.weight`)!.data);
      this.bodyC2B.push(arrays.get(`body.${i}.c2.bias`)!.data);
    }

    const f1W = arrays.get('foot.1.weight')!;
    this.footHidden = f1W.shape[0];
    this.foot1W = f1W.data;
    this.foot1B = arrays.get('foot.1.bias')!.data;
    this.foot3W = arrays.get('foot.3.weight')!.data;
    this.foot3B = arrays.get('foot.3.bias')!.data;

    this.colBuf = new Float32Array(36 * Math.max(38, this.channels) * 9);
  }

  /** Conv3x3 pad=1 stride=1 on (Cin, 4, 9) -> (Cout, 4, 9) with optional ReLU */
  private conv3x3(
    inp: Float32Array,
    cin: number,
    w: Float32Array,
    b: Float32Array,
    cout: number,
    out: Float32Array,
    relu: boolean,
  ): void {
    const kLen = cin * 9;
    const cols = this.colBuf;

    // im2col: 36 spatial positions x (cin * 9)
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 9; c++) {
        const posBase = (r * 9 + c) * kLen;
        for (let ch = 0; ch < cin; ch++) {
          const chBase = ch * 36;
          let p = posBase + ch * 9;
          for (let dr = -1; dr <= 1; dr++) {
            const nr = r + dr;
            const validR = nr >= 0 && nr < 4;
            const rowOff = chBase + nr * 9;
            for (let dc = -1; dc <= 1; dc++) {
              const nc = c + dc;
              cols[p++] = validR && nc >= 0 && nc < 9 ? inp[rowOff + nc] : 0;
            }
          }
        }
      }
    }

    // GEMM: out[oc, pos] = b[oc] + dot(w[oc, :], cols[pos, :])
    for (let oc = 0; oc < cout; oc++) {
      const wOff = oc * kLen;
      const bias = b[oc];
      const outOff = oc * 36;
      for (let pos = 0; pos < 36; pos++) {
        const cOff = pos * kLen;
        let acc = bias;
        let k = 0;
        const limit = kLen - 3;
        for (; k < limit; k += 4) {
          acc +=
            w[wOff + k] * cols[cOff + k] +
            w[wOff + k + 1] * cols[cOff + k + 1] +
            w[wOff + k + 2] * cols[cOff + k + 2] +
            w[wOff + k + 3] * cols[cOff + k + 3];
        }
        for (; k < kLen; k++) {
          acc += w[wOff + k] * cols[cOff + k];
        }
        out[outOff + pos] = relu && acc < 0 ? 0 : acc;
      }
    }
  }

  forward(obs38: Float32Array, mask235: Float32Array): Float32Array {
    const C = this.channels;
    let x = new Float32Array(C * 36);
    const y1 = new Float32Array(C * 36);
    const y2 = new Float32Array(C * 36);

    // Stem
    this.conv3x3(obs38, 38, this.stemW, this.stemB, C, x, true);

    // Residual blocks
    for (let i = 0; i < this.blocks; i++) {
      this.conv3x3(x, C, this.bodyC1W[i], this.bodyC1B[i], C, y1, true);
      this.conv3x3(y1, C, this.bodyC2W[i], this.bodyC2B[i], C, y2, false);
      for (let j = 0; j < C * 36; j++) {
        const v = x[j] + y2[j];
        x[j] = v > 0 ? v : 0;
      }
    }

    // Foot Linear 1: (C*36 -> footHidden) + ReLU
    const flatLen = C * 36;
    const h = new Float32Array(this.footHidden);
    for (let o = 0; o < this.footHidden; o++) {
      let acc = this.foot1B[o];
      const wOff = o * flatLen;
      for (let k = 0; k < flatLen; k++) acc += this.foot1W[wOff + k] * x[k];
      h[o] = acc > 0 ? acc : 0;
    }

    // Foot Linear 2: (footHidden -> 235) + hard mask
    const logits = new Float32Array(235);
    for (let o = 0; o < 235; o++) {
      if (mask235[o] <= 0) {
        logits[o] = -1e9;
        continue;
      }
      let acc = this.foot3B[o];
      const wOff = o * this.footHidden;
      for (let k = 0; k < this.footHidden; k++) acc += this.foot3W[wOff + k] * h[k];
      logits[o] = acc;
    }

    return logits;
  }
}
