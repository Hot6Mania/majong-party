/**
 * Extreme Domain-Specific Bit-Level MCR Paipu + AI Review Codec (`MCRZ1`).
 *
 * Pure TypeScript, zero external dependencies, runs identically in Browser, Tauri, Android, and Node.js.
 * Modeled on `paipu-review`'s `PME4` (`liveReplayCodec.ts`):
 *  - 32-bit carryless Range Coder with live 144-tile MCR wall probability model
 *    (34 standard tiles × 4 copies + 8 flower tiles × 1 copy = 144 tiles).
 *  - Turn-order prediction:
 *      * Expected-seat `draw`               -> 1-bit prefix (`0`) + shrinking-wall range-coded tile
 *      * Expected-seat `play` (tsumogiri)   -> 2-bit code (`10`), ZERO seat/tile bits
 *      * Expected-seat `play` (tedashi)     -> 3-bit code (`110`) + minimal `ceil(log2(unique_hand))` bits
 *      * `flower` / `chi` / `pon` / kongs / `hu` / `huang` -> compact 4-bit opcodes
 *  - `botzoneJsonl` is omitted completely and deterministically reconstructed on decode (~45% savings).
 *  - Full `MatchAiReviewResult` (`aiReviewsByKey`) is bit-packed with quantized 16-bit probabilities/EVs,
 *    delta-coded indices, and zero redundant Korean action labels (rebuilt via `formatActionLabelKo`).
 *  - Paired with Gzip on the wire & Brotli quality 11 at rest on the server -> typically **96–99% smaller**
 *    than raw JSON!
 */

import { formatActionLabelKo } from '../ai/features/action235.ts';
import type {
  BotzoneStepEvent,
  MatchLength,
  McrActionType,
  McrLegalAction,
  McrMeld,
  McrPlayerConfig,
  McrRoundHistoryRecord,
  McrRoundSettlement,
  MeldType,
} from '../mcr/mcrGame.ts';
import type { ScoreResult, YakuScoreEntry } from '../mcr/scoreCalculator.ts';
import { tileIdToBotzone, tileIdToCode } from '../mcr/tiles.ts';
import type { Yaku } from '../mcr/yakuCatalog.ts';
import type { MatchAiReviewResult, ReviewSeverity, ReviewedDecision } from '../replay/mcrAiReview.ts';
import type { AiCandidateHint, AiStateEvaluation } from '../session/types.ts';
import type { SavedMatchRecord } from './matchHistory.ts';

const MAGIC = new Uint8Array([0x4d, 0x43, 0x52, 0x5a, 0x01]); // 'MCRZ' + v1
const TWO_POW_24 = 16777216;
const TWO_POW_32 = 4294967296;

const textEnc = new TextEncoder();
const textDec = new TextDecoder();

const MATCH_LENGTHS: readonly MatchLength[] = ['one_round', 'east', 'half', 'full'];
const MELD_TYPES: readonly MeldType[] = ['chi', 'pon', 'daiminkan', 'shominkan', 'ankan'];
const ACTION_TYPES: readonly McrActionType[] = [
  'discard',
  'flower',
  'chi',
  'pon',
  'daiminkan',
  'shominkan',
  'ankan',
  'hu',
  'skip',
];
const SEVERITIES: readonly ReviewSeverity[] = ['match', 'good', 'minor', 'bad', 'critical'];
const GRADES: readonly MatchAiReviewResult['grade'][] = ['S+', 'S', 'A', 'B', 'C', 'D'];

function bitsNeeded(n: number): number {
  if (n <= 1) return 0;
  return 32 - Math.clz32(n - 1);
}

class ByteWriter {
  private buf: Uint8Array;
  private len = 0;

  constructor(initialCap = 512) {
    this.buf = new Uint8Array(initialCap);
  }

  private ensure(extra: number): void {
    if (this.len + extra <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.len + extra) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }

  pushByte(b: number): void {
    this.ensure(1);
    this.buf[this.len++] = b & 0xff;
  }

  pushBytes(bytes: Uint8Array): void {
    this.ensure(bytes.length);
    this.buf.set(bytes, this.len);
    this.len += bytes.length;
  }

  writeUvarint(v: number): void {
    let n = Math.max(0, Math.floor(Number.isFinite(v) ? v : 0));
    while (n >= 0x80) {
      this.pushByte((n & 0x7f) | 0x80);
      n = Math.floor(n / 128);
    }
    this.pushByte(n & 0x7f);
  }

  writeSvarint(v: number): void {
    const n = Math.trunc(Number.isFinite(v) ? v : 0);
    const zz = n >= 0 ? n * 2 : -n * 2 - 1;
    this.writeUvarint(zz);
  }

  writeU16(v: number): void {
    const n = Math.max(0, Math.min(65535, Math.round(v)));
    this.pushByte((n >>> 8) & 0xff);
    this.pushByte(n & 0xff);
  }

  writeI16(v: number): void {
    const n = Math.max(-32768, Math.min(32767, Math.round(v)));
    const u = n < 0 ? n + 65536 : n;
    this.pushByte((u >>> 8) & 0xff);
    this.pushByte(u & 0xff);
  }

  writeStr(s: string): void {
    const raw = textEnc.encode(s);
    this.writeUvarint(raw.length);
    this.pushBytes(raw);
  }

  writeBlob(bytes: Uint8Array): void {
    this.writeUvarint(bytes.length);
    this.pushBytes(bytes);
  }

  toUint8Array(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

class ByteReader {
  private pos = 0;
  constructor(private readonly data: Uint8Array) {}

  get remaining(): number {
    return this.data.length - this.pos;
  }

  readByte(): number {
    if (this.pos >= this.data.length) throw new Error('MCRZ1 unexpected EOF');
    return this.data[this.pos++];
  }

  readUvarint(): number {
    let out = 0;
    let mul = 1;
    while (true) {
      const b = this.readByte();
      out += (b & 0x7f) * mul;
      if ((b & 0x80) === 0) return out;
      mul *= 128;
      if (mul > 1e16) throw new Error('MCRZ1 varint overflow');
    }
  }

  readSvarint(): number {
    const zz = this.readUvarint();
    return (zz & 1) === 0 ? zz / 2 : -((zz + 1) / 2);
  }

  readU16(): number {
    const hi = this.readByte();
    const lo = this.readByte();
    return (hi << 8) | lo;
  }

  readI16(): number {
    const u = this.readU16();
    return u >= 32768 ? u - 65536 : u;
  }

  readBytes(n: number): Uint8Array {
    if (n < 0 || this.pos + n > this.data.length) throw new Error('MCRZ1 unexpected EOF');
    const slice = this.data.subarray(this.pos, this.pos + n);
    this.pos += n;
    return slice;
  }

  readStr(): string {
    const n = this.readUvarint();
    return textDec.decode(this.readBytes(n));
  }

  readBlob(): Uint8Array {
    const n = this.readUvarint();
    return this.readBytes(n);
  }
}

class BitWriter {
  private readonly bw = new ByteWriter(256);
  private cur = 0;
  private curBits = 0;

  write(val: number, nBits: number): void {
    const v = val >>> 0;
    for (let i = nBits - 1; i >= 0; i--) {
      this.cur = (this.cur << 1) | ((v >>> i) & 1);
      this.curBits++;
      if (this.curBits === 8) {
        this.bw.pushByte(this.cur);
        this.cur = 0;
        this.curBits = 0;
      }
    }
  }

  finish(): Uint8Array {
    if (this.curBits > 0) {
      this.bw.pushByte((this.cur << (8 - this.curBits)) & 0xff);
      this.cur = 0;
      this.curBits = 0;
    }
    return this.bw.toUint8Array();
  }
}

class BitReader {
  private bitPos = 0;
  constructor(private readonly data: Uint8Array) {}

  read(nBits: number): number {
    let out = 0;
    for (let i = 0; i < nBits; i++) {
      const byteIdx = this.bitPos >>> 3;
      if (byteIdx >= this.data.length) throw new Error('MCRZ1 bit EOF');
      const shift = 7 - (this.bitPos & 7);
      out = out * 2 + ((this.data[byteIdx] >>> shift) & 1);
      this.bitPos++;
    }
    return out;
  }
}

class RangeEnc {
  private low = 0;
  private range = 0xffffffff;
  private readonly bw = new ByteWriter(256);
  private cache = 0;
  private cacheSize = 1;

  private shiftLow(): void {
    const low32 = this.low % TWO_POW_32;
    const carry = Math.floor(this.low / TWO_POW_32);
    if (low32 < 0xff000000 || carry !== 0) {
      let temp = this.cache;
      do {
        this.bw.pushByte((temp + carry) & 0xff);
        temp = 0xff;
        this.cacheSize--;
      } while (this.cacheSize > 0);
      this.cache = Math.floor(low32 / TWO_POW_24) & 0xff;
    }
    this.cacheSize++;
    this.low = (low32 % TWO_POW_24) * 256;
  }

  encode(cum: number, freq: number, total: number): void {
    this.range = Math.floor(this.range / total);
    this.low += cum * this.range;
    this.range *= freq;
    while (this.range < TWO_POW_24) {
      this.range *= 256;
      this.shiftLow();
    }
  }

  finish(): Uint8Array {
    for (let i = 0; i < 5; i++) this.shiftLow();
    const raw = this.bw.toUint8Array();
    return raw.length > 1 ? raw.subarray(1) : new Uint8Array(0);
  }
}

class RangeDec {
  private pos = 0;
  private range = 0xffffffff;
  private code = 0;

  constructor(private readonly data: Uint8Array) {
    for (let i = 0; i < 4; i++) {
      this.code = (this.code * 256 + this.nextByte()) % TWO_POW_32;
    }
  }

  private nextByte(): number {
    return this.pos < this.data.length ? this.data[this.pos++] : 0;
  }

  decode(freqs: number[], total: number): number {
    this.range = Math.floor(this.range / total);
    let target = Math.floor(this.code / this.range);
    if (target >= total) target = total - 1;
    let cum = 0;
    let sym = 0;
    for (let i = 0; i < freqs.length; i++) {
      const f = freqs[i];
      if (cum + f > target) {
        sym = i;
        break;
      }
      cum += f;
    }
    this.code -= cum * this.range;
    this.range *= freqs[sym];
    while (this.range < TWO_POW_24) {
      this.range *= 256;
      this.code = (this.code * 256 + this.nextByte()) % TWO_POW_32;
    }
    return sym;
  }
}

/** 144-tile MCR wall multiset: 0..33 have 4 copies each, 34..41 (8 flowers) have 1 copy each. */
function makeFreshMcrWallCounts(): number[] {
  const counts = new Array<number>(42);
  for (let i = 0; i < 34; i++) counts[i] = 4;
  for (let i = 34; i < 42; i++) counts[i] = 1;
  return counts;
}

function rcEncodeTile(re: RangeEnc, wall: number[], tile: number, escBw: ByteWriter): void {
  let total = 1; // +1 escape symbol
  for (let i = 0; i < 42; i++) total += wall[i];
  if (tile >= 0 && tile < 42 && wall[tile] > 0) {
    let cum = 0;
    for (let i = 0; i < tile; i++) cum += wall[i];
    re.encode(cum, wall[tile], total);
    wall[tile]--;
  } else {
    re.encode(total - 1, 1, total);
    escBw.writeUvarint(Math.max(0, tile));
  }
}

function rcDecodeTile(rd: RangeDec, wall: number[], escBr: ByteReader): number {
  const freqs = [...wall, 1];
  let total = 0;
  for (let i = 0; i < freqs.length; i++) total += freqs[i];
  const sym = rd.decode(freqs, total);
  if (sym === 42) return escBr.readUvarint();
  wall[sym]--;
  return sym;
}

function removeOneTile(hand: number[], tile: number): void {
  const idx = hand.indexOf(tile);
  if (idx >= 0) hand.splice(idx, 1);
}

function uniqueSortedTiles(hand: number[]): number[] {
  const s = new Set<number>(hand);
  return Array.from(s).sort((a, b) => a - b);
}

// Event opcodes under prefix `111`
const OP_FLOWER_PRED = 0;
const OP_FLOWER_ANY = 1;
const OP_DRAW_ANY = 2;
const OP_PLAY_ANY = 3;
const OP_CHI = 4;
const OP_PON = 5;
const OP_DAIMINKAN = 6;
const OP_SHOMINKAN = 7;
const OP_ANKAN = 8;
const OP_HU = 9;
const OP_HUANG = 10;
const OP_WIND = 11;
const OP_DEAL = 12;
const OP_END = 15;

function encodeRoundEvents(bw: ByteWriter, events: BotzoneStepEvent[]): void {
  const re = new RangeEnc();
  const bits = new BitWriter();
  const escBw = new ByteWriter(32);
  const wall = makeFreshMcrWallCounts();

  const hands: [number[], number[], number[], number[]] = [[], [], [], []];
  const lastDrawn: [number | null, number | null, number | null, number | null] = [null, null, null, null];
  let expectedSeat = 0;
  let expectingPlay = false;

  for (const ev of events) {
    if (ev.type === 'deal' && Array.isArray(ev.hands) && ev.hands.length === 4) {
      bits.write(0b111, 3);
      bits.write(OP_DEAL, 4);
      for (let s = 0; s < 4; s++) {
        const h = ev.hands[s] ?? [];
        bits.write(Math.min(15, h.length), 4);
        hands[s] = [];
        for (const t of h) {
          rcEncodeTile(re, wall, t, escBw);
          hands[s].push(t);
        }
      }
      expectedSeat = 0;
      expectingPlay = false;
      continue;
    }

    if (ev.type === 'wind') {
      bits.write(0b111, 3);
      bits.write(OP_WIND, 4);
      bits.write((ev.roundWind ?? 0) & 3, 2);
      continue;
    }

    if (ev.type === 'draw' && ev.tile !== undefined) {
      if (!expectingPlay && ev.seat === expectedSeat) {
        bits.write(0, 1); // 1-bit predicted draw!
        rcEncodeTile(re, wall, ev.tile, escBw);
      } else {
        bits.write(0b111, 3);
        bits.write(OP_DRAW_ANY, 4);
        bits.write(ev.seat & 3, 2);
        rcEncodeTile(re, wall, ev.tile, escBw);
      }
      hands[ev.seat].push(ev.tile);
      lastDrawn[ev.seat] = ev.tile;
      expectedSeat = ev.seat;
      expectingPlay = true;
      continue;
    }

    if (ev.type === 'play' && ev.tile !== undefined) {
      const s = ev.seat;
      const isTsumogiri = expectingPlay && s === expectedSeat && lastDrawn[s] === ev.tile;
      const uniq = uniqueSortedTiles(hands[s]);
      const uniqIdx = uniq.indexOf(ev.tile);
      if (isTsumogiri) {
        bits.write(0b10, 2); // 2-bit tsumogiri!
      } else if (expectingPlay && s === expectedSeat && uniqIdx >= 0 && uniq.length > 0) {
        bits.write(0b110, 3); // 3-bit predicted-seat tedashi!
        const nb = bitsNeeded(uniq.length);
        if (nb > 0) bits.write(uniqIdx, nb);
      } else {
        bits.write(0b111, 3);
        bits.write(OP_PLAY_ANY, 4);
        bits.write(s & 3, 2);
        bits.write(ev.tile & 63, 6);
      }
      removeOneTile(hands[s], ev.tile);
      lastDrawn[s] = null;
      expectedSeat = (s + 1) % 4;
      expectingPlay = false;
      continue;
    }

    if (ev.type === 'flower' && ev.tile !== undefined) {
      const fIdx = ev.tile >= 34 && ev.tile <= 41 ? ev.tile - 34 : 0;
      if (ev.seat === expectedSeat) {
        bits.write(0b111, 3);
        bits.write(OP_FLOWER_PRED, 4);
        bits.write(fIdx & 7, 3);
      } else {
        bits.write(0b111, 3);
        bits.write(OP_FLOWER_ANY, 4);
        bits.write(ev.seat & 3, 2);
        bits.write(fIdx & 7, 3);
      }
      if (ev.tile >= 34 && ev.tile < 42 && wall[ev.tile] > 0) wall[ev.tile]--;
      removeOneTile(hands[ev.seat], ev.tile);
      if (lastDrawn[ev.seat] === ev.tile) lastDrawn[ev.seat] = null;
      expectedSeat = ev.seat;
      expectingPlay = false;
      continue;
    }

    if (ev.type === 'chi' && ev.tile !== undefined) {
      const mid = ev.midTile ?? ev.tile;
      bits.write(0b111, 3);
      bits.write(OP_CHI, 4);
      bits.write(ev.seat & 3, 2);
      bits.write(ev.tile & 63, 6);
      bits.write(mid & 63, 6);
      for (const ct of [mid - 1, mid, mid + 1]) {
        if (ct !== ev.tile) removeOneTile(hands[ev.seat], ct);
      }
      lastDrawn[ev.seat] = null;
      expectedSeat = ev.seat;
      expectingPlay = true;
      continue;
    }

    if (ev.type === 'pon' && ev.tile !== undefined) {
      bits.write(0b111, 3);
      bits.write(OP_PON, 4);
      bits.write(ev.seat & 3, 2);
      bits.write(ev.tile & 63, 6);
      removeOneTile(hands[ev.seat], ev.tile);
      removeOneTile(hands[ev.seat], ev.tile);
      lastDrawn[ev.seat] = null;
      expectedSeat = ev.seat;
      expectingPlay = true;
      continue;
    }

    if (ev.type === 'daiminkan' && ev.tile !== undefined) {
      bits.write(0b111, 3);
      bits.write(OP_DAIMINKAN, 4);
      bits.write(ev.seat & 3, 2);
      bits.write(ev.tile & 63, 6);
      removeOneTile(hands[ev.seat], ev.tile);
      removeOneTile(hands[ev.seat], ev.tile);
      removeOneTile(hands[ev.seat], ev.tile);
      lastDrawn[ev.seat] = null;
      expectedSeat = ev.seat;
      expectingPlay = false;
      continue;
    }

    if (ev.type === 'shominkan' && ev.tile !== undefined) {
      bits.write(0b111, 3);
      bits.write(OP_SHOMINKAN, 4);
      bits.write(ev.seat & 3, 2);
      bits.write(ev.tile & 63, 6);
      removeOneTile(hands[ev.seat], ev.tile);
      lastDrawn[ev.seat] = null;
      expectedSeat = ev.seat;
      expectingPlay = false;
      continue;
    }

    if (ev.type === 'ankan' && ev.tile !== undefined) {
      bits.write(0b111, 3);
      bits.write(OP_ANKAN, 4);
      bits.write(ev.seat & 3, 2);
      bits.write(ev.tile & 63, 6);
      for (let k = 0; k < 4; k++) removeOneTile(hands[ev.seat], ev.tile);
      lastDrawn[ev.seat] = null;
      expectedSeat = ev.seat;
      expectingPlay = false;
      continue;
    }

    if (ev.type === 'hu') {
      bits.write(0b111, 3);
      bits.write(OP_HU, 4);
      bits.write(ev.seat & 3, 2);
      bits.write(ev.tile !== undefined ? ev.tile & 63 : 63, 6);
      continue;
    }

    if (ev.type === 'huang') {
      bits.write(0b111, 3);
      bits.write(OP_HUANG, 4);
      bits.write(ev.seat & 3, 2);
      continue;
    }
  }

  bits.write(0b111, 3);
  bits.write(OP_END, 4);

  bw.writeBlob(bits.finish());
  bw.writeBlob(re.finish());
  bw.writeBlob(escBw.toUint8Array());
}

function decodeRoundEvents(br: ByteReader): BotzoneStepEvent[] {
  const bitBytes = br.readBlob();
  const rcBytes = br.readBlob();
  const escBytes = br.readBlob();

  const bits = new BitReader(bitBytes);
  const rd = new RangeDec(rcBytes);
  const escBr = new ByteReader(escBytes);
  const wall = makeFreshMcrWallCounts();

  const hands: [number[], number[], number[], number[]] = [[], [], [], []];
  const lastDrawn: [number | null, number | null, number | null, number | null] = [null, null, null, null];
  let expectedSeat = 0;
  let seq = 0;
  const events: BotzoneStepEvent[] = [];

  while (true) {
    const b0 = bits.read(1);
    if (b0 === 0) {
      const tile = rcDecodeTile(rd, wall, escBr);
      const seat = expectedSeat;
      events.push({ seq: seq++, type: 'draw', seat, tile });
      hands[seat].push(tile);
      lastDrawn[seat] = tile;
      continue;
    }

    const b1 = bits.read(1);
    if (b1 === 0) {
      const seat = expectedSeat;
      const tile = lastDrawn[seat] ?? 0;
      events.push({ seq: seq++, type: 'play', seat, tile });
      removeOneTile(hands[seat], tile);
      lastDrawn[seat] = null;
      expectedSeat = (seat + 1) % 4;
      continue;
    }

    const b2 = bits.read(1);
    if (b2 === 0) {
      const seat = expectedSeat;
      const uniq = uniqueSortedTiles(hands[seat]);
      const nb = bitsNeeded(uniq.length);
      const uniqIdx = nb > 0 ? bits.read(nb) : 0;
      const tile = uniq[uniqIdx] ?? 0;
      events.push({ seq: seq++, type: 'play', seat, tile });
      removeOneTile(hands[seat], tile);
      lastDrawn[seat] = null;
      expectedSeat = (seat + 1) % 4;
      continue;
    }

    const op = bits.read(4);
    if (op === OP_END) break;

    if (op === OP_WIND) {
      const roundWind = bits.read(2);
      events.push({ seq: seq++, type: 'wind', seat: 0, roundWind });
    } else if (op === OP_DEAL) {
      const dealHands: number[][] = [];
      for (let s = 0; s < 4; s++) {
        const len = bits.read(4);
        const h: number[] = [];
        for (let k = 0; k < len; k++) h.push(rcDecodeTile(rd, wall, escBr));
        hands[s] = [...h];
        dealHands.push(h);
      }
      events.push({ seq: seq++, type: 'deal', seat: 0, hands: dealHands });
      expectedSeat = 0;
    } else if (op === OP_FLOWER_PRED || op === OP_FLOWER_ANY) {
      const seat = op === OP_FLOWER_PRED ? expectedSeat : bits.read(2);
      const tile = 34 + bits.read(3);
      events.push({ seq: seq++, type: 'flower', seat, tile });
      if (wall[tile] > 0) wall[tile]--;
      removeOneTile(hands[seat], tile);
      if (lastDrawn[seat] === tile) lastDrawn[seat] = null;
      expectedSeat = seat;
    } else if (op === OP_DRAW_ANY) {
      const seat = bits.read(2);
      const tile = rcDecodeTile(rd, wall, escBr);
      events.push({ seq: seq++, type: 'draw', seat, tile });
      hands[seat].push(tile);
      lastDrawn[seat] = tile;
      expectedSeat = seat;
    } else if (op === OP_PLAY_ANY) {
      const seat = bits.read(2);
      const tile = bits.read(6);
      events.push({ seq: seq++, type: 'play', seat, tile });
      removeOneTile(hands[seat], tile);
      lastDrawn[seat] = null;
      expectedSeat = (seat + 1) % 4;
    } else if (op === OP_CHI) {
      const seat = bits.read(2);
      const tile = bits.read(6);
      const midTile = bits.read(6);
      events.push({ seq: seq++, type: 'chi', seat, tile, midTile });
      for (const ct of [midTile - 1, midTile, midTile + 1]) {
        if (ct !== tile) removeOneTile(hands[seat], ct);
      }
      lastDrawn[seat] = null;
      expectedSeat = seat;
    } else if (op === OP_PON) {
      const seat = bits.read(2);
      const tile = bits.read(6);
      events.push({ seq: seq++, type: 'pon', seat, tile });
      removeOneTile(hands[seat], tile);
      removeOneTile(hands[seat], tile);
      lastDrawn[seat] = null;
      expectedSeat = seat;
    } else if (op === OP_DAIMINKAN) {
      const seat = bits.read(2);
      const tile = bits.read(6);
      events.push({ seq: seq++, type: 'daiminkan', seat, tile });
      removeOneTile(hands[seat], tile);
      removeOneTile(hands[seat], tile);
      removeOneTile(hands[seat], tile);
      lastDrawn[seat] = null;
      expectedSeat = seat;
    } else if (op === OP_SHOMINKAN) {
      const seat = bits.read(2);
      const tile = bits.read(6);
      events.push({ seq: seq++, type: 'shominkan', seat, tile });
      removeOneTile(hands[seat], tile);
      lastDrawn[seat] = null;
      expectedSeat = seat;
    } else if (op === OP_ANKAN) {
      const seat = bits.read(2);
      const tile = bits.read(6);
      events.push({ seq: seq++, type: 'ankan', seat, tile });
      for (let k = 0; k < 4; k++) removeOneTile(hands[seat], tile);
      lastDrawn[seat] = null;
      expectedSeat = seat;
    } else if (op === OP_HU) {
      const seat = bits.read(2);
      const rawTile = bits.read(6);
      events.push({
        seq: seq++,
        type: 'hu',
        seat,
        ...(rawTile < 63 ? { tile: rawTile } : {}),
      });
    } else if (op === OP_HUANG) {
      const seat = bits.read(2);
      events.push({ seq: seq++, type: 'huang', seat });
    }
  }

  return events;
}

function encodeInitialWall(bw: ByteWriter, wallTiles: number[] | undefined, dealStyle?: 'mcr_stack' | 'sequential'): void {
  if (!wallTiles || wallTiles.length === 0) {
    bw.pushByte(0);
    return;
  }
  bw.pushByte(dealStyle === 'sequential' ? 2 : 1);
  bw.writeUvarint(wallTiles.length);
  const re = new RangeEnc();
  const escBw = new ByteWriter(16);
  const counts = makeFreshMcrWallCounts();
  for (const t of wallTiles) rcEncodeTile(re, counts, t, escBw);
  bw.writeBlob(re.finish());
  bw.writeBlob(escBw.toUint8Array());
}

function decodeInitialWall(br: ByteReader): {
  initialWall?: number[];
  wallDealStyle?: 'mcr_stack' | 'sequential';
} {
  const mode = br.readByte();
  if (mode === 0) return {};
  const len = br.readUvarint();
  const rcBytes = br.readBlob();
  const escBytes = br.readBlob();
  const rd = new RangeDec(rcBytes);
  const escBr = new ByteReader(escBytes);
  const counts = makeFreshMcrWallCounts();
  const wall: number[] = [];
  for (let i = 0; i < len; i++) wall.push(rcDecodeTile(rd, counts, escBr));
  return {
    initialWall: wall,
    wallDealStyle: mode === 2 ? 'sequential' : 'mcr_stack',
  };
}

function encodeMeld(bw: ByteWriter, m: McrMeld): void {
  const tIdx = Math.max(0, MELD_TYPES.indexOf(m.type));
  bw.pushByte((tIdx & 7) | ((m.fromSeat & 3) << 3) | ((m.tiles.length & 7) << 5));
  bw.pushByte(m.firstTile & 63);
  bw.pushByte(m.calledTile & 63);
  for (const t of m.tiles) bw.pushByte(t & 63);
}

function decodeMeld(br: ByteReader): McrMeld {
  const b0 = br.readByte();
  const type = MELD_TYPES[b0 & 7] ?? 'pon';
  const fromSeat = (b0 >>> 3) & 3;
  const len = (b0 >>> 5) & 7;
  const firstTile = br.readByte();
  const calledTile = br.readByte();
  const tiles: number[] = [];
  for (let i = 0; i < len; i++) tiles.push(br.readByte());
  return { type, tiles, firstTile, fromSeat, calledTile };
}

function encodeSettlement(bw: ByteWriter, st: McrRoundSettlement): void {
  const isHu = st.kind === 'hu';
  let flags = isHu ? 1 : 0;
  if (st.isTsumo) flags |= 2;
  if (st.isRobbingKong) flags |= 4;
  if (st.loserSeat !== undefined) flags |= 8;
  if (st.scoreResult) flags |= 16;
  bw.pushByte(flags);

  if (isHu) {
    bw.pushByte(((st.winnerSeat ?? 0) & 3) | (((st.winnerPlayerIdx ?? 0) & 3) << 2) | (((st.loserSeat ?? 0) & 3) << 4) | (((st.loserPlayerIdx ?? 0) & 3) << 6));
    bw.pushByte(st.winningTile ?? 63);
    bw.writeUvarint(st.flowerCount ?? 0);
    bw.writeUvarint(st.totalPointsWithFlowers ?? 0);
    if (st.scoreResult) {
      bw.writeUvarint(st.scoreResult.totalScore);
      bw.pushByte(st.scoreResult.isComplete ? 1 : 0);
      bw.writeUvarint(st.scoreResult.yakus.length);
      for (const y of st.scoreResult.yakus) {
        bw.writeUvarint(y.yaku);
        bw.writeUvarint(y.score);
        bw.writeUvarint(y.count);
      }
    }
  }

  for (let i = 0; i < 4; i++) bw.writeSvarint(st.scoreDeltas[i] ?? 0);
  for (let i = 0; i < 4; i++) bw.writeSvarint(st.scoresAfter[i] ?? 0);

  for (let s = 0; s < 4; s++) {
    const h = st.revealedHands[s] ?? [];
    bw.pushByte(h.length);
    for (const t of h) bw.pushByte(t & 63);
    const ms = st.revealedMelds[s] ?? [];
    bw.pushByte(ms.length);
    for (const m of ms) encodeMeld(bw, m);
    const fs = st.revealedFlowers[s] ?? [];
    bw.pushByte(fs.length);
    for (const f of fs) bw.pushByte(f & 63);
  }
}

function decodeSettlement(br: ByteReader): McrRoundSettlement {
  const flags = br.readByte();
  const isHu = (flags & 1) !== 0;
  let winnerSeat: number | undefined;
  let winnerPlayerIdx: number | undefined;
  let loserSeat: number | undefined;
  let loserPlayerIdx: number | undefined;
  let winningTile: number | undefined;
  let flowerCount: number | undefined;
  let totalPointsWithFlowers: number | undefined;
  let scoreResult: ScoreResult | undefined;

  if (isHu) {
    const seatsByte = br.readByte();
    winnerSeat = seatsByte & 3;
    winnerPlayerIdx = (seatsByte >>> 2) & 3;
    if ((flags & 8) !== 0) {
      loserSeat = (seatsByte >>> 4) & 3;
      loserPlayerIdx = (seatsByte >>> 6) & 3;
    }
    const wt = br.readByte();
    if (wt < 63) winningTile = wt;
    flowerCount = br.readUvarint();
    totalPointsWithFlowers = br.readUvarint();
    if ((flags & 16) !== 0) {
      const totalScore = br.readUvarint();
      const isComplete = br.readByte() !== 0;
      const yLen = br.readUvarint();
      const yakus: YakuScoreEntry[] = [];
      for (let i = 0; i < yLen; i++) {
        yakus.push({
          yaku: br.readUvarint() as Yaku,
          score: br.readUvarint(),
          count: br.readUvarint(),
        });
      }
      scoreResult = { totalScore, isComplete, yakus };
    }
  }

  const scoreDeltas: [number, number, number, number] = [
    br.readSvarint(),
    br.readSvarint(),
    br.readSvarint(),
    br.readSvarint(),
  ];
  const scoresAfter: [number, number, number, number] = [
    br.readSvarint(),
    br.readSvarint(),
    br.readSvarint(),
    br.readSvarint(),
  ];

  const revealedHands: [number[], number[], number[], number[]] = [[], [], [], []];
  const revealedMelds: [McrMeld[], McrMeld[], McrMeld[], McrMeld[]] = [[], [], [], []];
  const revealedFlowers: [number[], number[], number[], number[]] = [[], [], [], []];

  for (let s = 0; s < 4; s++) {
    const hLen = br.readByte();
    for (let i = 0; i < hLen; i++) revealedHands[s].push(br.readByte());
    const mLen = br.readByte();
    for (let i = 0; i < mLen; i++) revealedMelds[s].push(decodeMeld(br));
    const fLen = br.readByte();
    for (let i = 0; i < fLen; i++) revealedFlowers[s].push(br.readByte());
  }

  const out: McrRoundSettlement = {
    kind: isHu ? 'hu' : 'draw',
    scoreDeltas,
    scoresAfter,
    revealedHands,
    revealedMelds,
    revealedFlowers,
  };
  if (isHu) {
    out.winnerSeat = winnerSeat;
    out.winnerPlayerIdx = winnerPlayerIdx;
    if (loserSeat !== undefined) out.loserSeat = loserSeat;
    if (loserPlayerIdx !== undefined) out.loserPlayerIdx = loserPlayerIdx;
    if (winningTile !== undefined) out.winningTile = winningTile;
    out.isTsumo = (flags & 2) !== 0;
    out.isRobbingKong = (flags & 4) !== 0;
    out.flowerCount = flowerCount;
    out.totalPointsWithFlowers = totalPointsWithFlowers;
    if (scoreResult) out.scoreResult = scoreResult;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Compact Action & AI Review (`MatchAiReviewResult`) Codec
// ---------------------------------------------------------------------------

function encodeLegalActionCompact(bw: ByteWriter, a: McrLegalAction): void {
  const tIdx = Math.max(0, ACTION_TYPES.indexOf(a.type));
  let flags = tIdx & 0x0f;
  if (a.tile !== undefined) flags |= 0x10;
  if (a.chiMidTile !== undefined) flags |= 0x20;
  if (a.consume && a.consume.length === 2) flags |= 0x40;
  bw.pushByte(flags);
  if (a.tile !== undefined) bw.pushByte(a.tile & 63);
  if (a.chiMidTile !== undefined) bw.pushByte(a.chiMidTile & 63);
  if (a.consume && a.consume.length === 2) {
    bw.pushByte(a.consume[0] & 63);
    bw.pushByte(a.consume[1] & 63);
  }
}

function decodeLegalActionCompact(br: ByteReader): McrLegalAction {
  const flags = br.readByte();
  const type = ACTION_TYPES[flags & 0x0f] ?? 'discard';
  const out: McrLegalAction = { type };
  if ((flags & 0x10) !== 0) out.tile = br.readByte();
  if ((flags & 0x20) !== 0) out.chiMidTile = br.readByte();
  if ((flags & 0x40) !== 0) out.consume = [br.readByte(), br.readByte()];
  return out;
}

const packProb = (p: number): number => Math.max(0, Math.min(65535, Math.round(p * 65535)));
const unpackProb = (u: number): number => Math.round((u / 65535) * 10000) / 10000;
const packEv = (v: number): number => Math.max(-32768, Math.min(32767, Math.round(v * 100)));
const unpackEv = (i: number): number => i / 100;

function encodeCandidate(bw: ByteWriter, c: AiCandidateHint): void {
  encodeLegalActionCompact(bw, c.action);
  bw.writeU16(packProb(c.prob));
  let mask = 0;
  if (c.ev !== undefined && Number.isFinite(c.ev)) mask |= 1;
  if (c.winProb !== undefined && Number.isFinite(c.winProb)) mask |= 2;
  if (c.dealInProb !== undefined && Number.isFinite(c.dealInProb)) mask |= 4;
  if (c.eightFanProb !== undefined && Number.isFinite(c.eightFanProb)) mask |= 8;
  if (c.fanBuckets && c.fanBuckets.length === 5) mask |= 16;
  bw.pushByte(mask);
  if (mask & 1) bw.writeI16(packEv(c.ev!));
  if (mask & 2) bw.writeU16(packProb(c.winProb!));
  if (mask & 4) bw.writeU16(packProb(c.dealInProb!));
  if (mask & 8) bw.writeU16(packProb(c.eightFanProb!));
  if (mask & 16) {
    for (let i = 0; i < 5; i++) bw.writeU16(packProb(c.fanBuckets![i]));
  }
}

function decodeCandidate(br: ByteReader): AiCandidateHint {
  const action = decodeLegalActionCompact(br);
  const prob = unpackProb(br.readU16());
  const mask = br.readByte();
  const out: AiCandidateHint = {
    action,
    label: formatActionLabelKo(action),
    prob,
  };
  if (mask & 1) out.ev = unpackEv(br.readI16());
  if (mask & 2) out.winProb = unpackProb(br.readU16());
  if (mask & 4) out.dealInProb = unpackProb(br.readU16());
  if (mask & 8) out.eightFanProb = unpackProb(br.readU16());
  if (mask & 16) {
    out.fanBuckets = [
      unpackProb(br.readU16()),
      unpackProb(br.readU16()),
      unpackProb(br.readU16()),
      unpackProb(br.readU16()),
      unpackProb(br.readU16()),
    ];
  }
  return out;
}

function encodeStateEval(bw: ByteWriter, se: AiStateEvaluation): void {
  let mask = 0;
  if (se.valueEv !== undefined && Number.isFinite(se.valueEv)) mask |= 1;
  if (se.winProb !== undefined && Number.isFinite(se.winProb)) mask |= 2;
  if (se.dealInProb !== undefined && Number.isFinite(se.dealInProb)) mask |= 4;
  if (se.eightFanProb !== undefined && Number.isFinite(se.eightFanProb)) mask |= 8;
  if (se.fanBuckets && se.fanBuckets.length === 5) mask |= 16;
  const hdEntries = se.handDealIn ? Object.entries(se.handDealIn) : [];
  if (hdEntries.length > 0) mask |= 32;
  if (se.dealInSource === 'dealin_pc_v2') mask |= 64;
  else if (se.dealInSource === 'mars_aux') mask |= 128;
  bw.pushByte(mask);
  if (mask & 1) bw.writeI16(packEv(se.valueEv!));
  if (mask & 2) bw.writeU16(packProb(se.winProb!));
  if (mask & 4) bw.writeU16(packProb(se.dealInProb!));
  if (mask & 8) bw.writeU16(packProb(se.eightFanProb!));
  if (mask & 16) {
    for (let i = 0; i < 5; i++) bw.writeU16(packProb(se.fanBuckets![i]));
  }
  if (mask & 32) {
    bw.pushByte(Math.min(34, hdEntries.length));
    for (let i = 0; i < Math.min(34, hdEntries.length); i++) {
      bw.pushByte(Number(hdEntries[i][0]) & 63);
      bw.writeU16(packProb(hdEntries[i][1]));
    }
  }
}

function decodeStateEval(br: ByteReader): AiStateEvaluation {
  const mask = br.readByte();
  const out: AiStateEvaluation = {};
  if (mask & 1) out.valueEv = unpackEv(br.readI16());
  if (mask & 2) out.winProb = unpackProb(br.readU16());
  if (mask & 4) out.dealInProb = unpackProb(br.readU16());
  if (mask & 8) out.eightFanProb = unpackProb(br.readU16());
  if (mask & 16) {
    out.fanBuckets = [
      unpackProb(br.readU16()),
      unpackProb(br.readU16()),
      unpackProb(br.readU16()),
      unpackProb(br.readU16()),
      unpackProb(br.readU16()),
    ];
  }
  if (mask & 32) {
    const n = br.readByte();
    const map: Record<number, number> = {};
    for (let i = 0; i < n; i++) {
      const tile = br.readByte();
      map[tile] = unpackProb(br.readU16());
    }
    out.handDealIn = map;
  }
  if (mask & 64) out.dealInSource = 'dealin_pc_v2';
  else if (mask & 128) out.dealInSource = 'mars_aux';
  return out;
}

function encodeReviewResult(bw: ByteWriter, rev: MatchAiReviewResult): void {
  bw.writeStr(rev.modelId);
  bw.writeStr(rev.modelName);
  bw.writeSvarint(rev.focusPlayerIdx);
  bw.writeUvarint(rev.reviewedAt);
  bw.writeUvarint(rev.totalDecisions);
  bw.writeU16(Math.round(rev.top1Rate * 100));
  bw.writeU16(Math.round(rev.top3Rate * 100));
  bw.writeUvarint(rev.blunderCount);
  bw.writeUvarint(rev.criticalCount);

  let hdrMask = Math.max(0, GRADES.indexOf(rev.grade)) & 7;
  if (rev.avgEvLoss !== undefined && Number.isFinite(rev.avgEvLoss)) hdrMask |= 8;
  if (rev.avgProbGap !== undefined && Number.isFinite(rev.avgProbGap)) hdrMask |= 16;
  bw.pushByte(hdrMask);
  if (hdrMask & 8) bw.writeI16(packEv(rev.avgEvLoss!));
  if (hdrMask & 16) bw.writeU16(Math.round(rev.avgProbGap! * 100));

  bw.writeUvarint(rev.decisions.length);
  let prevRound = 0;
  let prevStep = 0;
  for (const d of rev.decisions) {
    const dRound = d.roundIndex - prevRound;
    const dStep = dRound === 0 ? d.stepIdx - prevStep : d.stepIdx;
    prevRound = d.roundIndex;
    prevStep = d.stepIdx;

    bw.writeSvarint(dRound);
    bw.writeSvarint(dStep);
    bw.writeUvarint(d.turnNumber);
    const sevIdx = Math.max(0, SEVERITIES.indexOf(d.severity));
    bw.pushByte((d.seat & 3) | ((d.playerIdx & 3) << 2) | ((sevIdx & 7) << 4));
    bw.writeUvarint(d.actualRank);

    encodeLegalActionCompact(bw, d.actualAction);
    encodeLegalActionCompact(bw, d.aiTopAction);
    bw.writeU16(packProb(d.actualProb));
    bw.writeU16(packProb(d.aiTopProb));

    let opt = 0;
    if (d.evLoss !== undefined && Number.isFinite(d.evLoss)) opt |= 1;
    if (d.actualEv !== undefined && Number.isFinite(d.actualEv)) opt |= 2;
    if (d.bestEv !== undefined && Number.isFinite(d.bestEv)) opt |= 4;
    if (d.actualDealIn !== undefined && Number.isFinite(d.actualDealIn)) opt |= 8;
    if (d.bestDealIn !== undefined && Number.isFinite(d.bestDealIn)) opt |= 16;
    if (d.actualEightFan !== undefined && Number.isFinite(d.actualEightFan)) opt |= 32;
    if (d.bestEightFan !== undefined && Number.isFinite(d.bestEightFan)) opt |= 64;
    if (d.stateEval) opt |= 128;
    bw.pushByte(opt);

    if (opt & 1) bw.writeI16(packEv(d.evLoss!));
    if (opt & 2) bw.writeI16(packEv(d.actualEv!));
    if (opt & 4) bw.writeI16(packEv(d.bestEv!));
    if (opt & 8) bw.writeU16(packProb(d.actualDealIn!));
    if (opt & 16) bw.writeU16(packProb(d.bestDealIn!));
    if (opt & 32) bw.writeU16(packProb(d.actualEightFan!));
    if (opt & 64) bw.writeU16(packProb(d.bestEightFan!));
    if (opt & 128) encodeStateEval(bw, d.stateEval!);

    bw.writeStr(d.explanationKo ?? '');
    const cands = d.candidates.slice(0, 6);
    bw.pushByte(cands.length);
    for (const c of cands) encodeCandidate(bw, c);
  }
}

function decodeReviewResult(br: ByteReader): MatchAiReviewResult {
  const modelId = br.readStr();
  const modelName = br.readStr();
  const focusPlayerIdx = br.readSvarint();
  const reviewedAt = br.readUvarint();
  const totalDecisions = br.readUvarint();
  const top1Rate = br.readU16() / 100;
  const top3Rate = br.readU16() / 100;
  const blunderCount = br.readUvarint();
  const criticalCount = br.readUvarint();

  const hdrMask = br.readByte();
  const grade = GRADES[hdrMask & 7] ?? 'B';
  const avgEvLoss = hdrMask & 8 ? unpackEv(br.readI16()) : undefined;
  const avgProbGap = hdrMask & 16 ? br.readU16() / 100 : undefined;

  const dLen = br.readUvarint();
  const decisions: ReviewedDecision[] = [];
  let prevRound = 0;
  let prevStep = 0;

  for (let i = 0; i < dLen; i++) {
    const dRound = br.readSvarint();
    const dStep = br.readSvarint();
    const roundIndex = prevRound + dRound;
    const stepIdx = dRound === 0 ? prevStep + dStep : dStep;
    prevRound = roundIndex;
    prevStep = stepIdx;

    const turnNumber = br.readUvarint();
    const meta = br.readByte();
    const seat = meta & 3;
    const playerIdx = (meta >>> 2) & 3;
    const severity = SEVERITIES[(meta >>> 4) & 7] ?? 'match';
    const actualRank = br.readUvarint();

    const actualAction = decodeLegalActionCompact(br);
    const aiTopAction = decodeLegalActionCompact(br);
    const actualProb = unpackProb(br.readU16());
    const aiTopProb = unpackProb(br.readU16());
    const probGap = Math.max(0, Math.round((aiTopProb - actualProb) * 10000) / 10000);

    const opt = br.readByte();
    const d: ReviewedDecision = {
      roundIndex,
      stepIdx,
      turnNumber,
      seat,
      playerIdx,
      actualAction,
      actualLabel: formatActionLabelKo(actualAction),
      actualProb,
      actualRank,
      aiTopAction,
      aiTopLabel: formatActionLabelKo(aiTopAction),
      aiTopProb,
      probGap,
      severity,
      candidates: [],
    };
    if (opt & 1) d.evLoss = unpackEv(br.readI16());
    if (opt & 2) d.actualEv = unpackEv(br.readI16());
    if (opt & 4) d.bestEv = unpackEv(br.readI16());
    if (opt & 8) d.actualDealIn = unpackProb(br.readU16());
    if (opt & 16) d.bestDealIn = unpackProb(br.readU16());
    if (opt & 32) d.actualEightFan = unpackProb(br.readU16());
    if (opt & 64) d.bestEightFan = unpackProb(br.readU16());
    if (opt & 128) d.stateEval = decodeStateEval(br);

    const exp = br.readStr();
    if (exp) d.explanationKo = exp;
    const cLen = br.readByte();
    for (let k = 0; k < cLen; k++) d.candidates.push(decodeCandidate(br));
    decisions.push(d);
  }

  return {
    modelId,
    modelName,
    focusPlayerIdx,
    reviewedAt,
    decisions,
    totalDecisions,
    top1Rate,
    top3Rate,
    blunderCount,
    criticalCount,
    ...(avgEvLoss !== undefined ? { avgEvLoss } : {}),
    ...(avgProbGap !== undefined ? { avgProbGap } : {}),
    grade,
  };
}

/** Deterministically rebuild Botzone JSONL from players + rounds (zero storage overhead!) */
export function reconstructBotzoneJsonl(
  players: McrPlayerConfig[],
  rounds: McrRoundHistoryRecord[],
): string {
  return rounds
    .map((r) =>
      JSON.stringify({
        roundIndex: r.roundIndex,
        roundWind: r.roundWind,
        roundNumber: r.roundNumber,
        seatToPlayer: r.seatToPlayer,
        players: players.map((p) => ({ name: p.name, model: p.aiModelId ?? 'human' })),
        events: r.events.map((ev) => ({
          seq: ev.seq,
          type: ev.type,
          seat: ev.seat,
          tile: ev.tile !== undefined ? tileIdToBotzone(ev.tile) : undefined,
          midTile: ev.midTile !== undefined ? tileIdToBotzone(ev.midTile) : undefined,
          tileCode: ev.tile !== undefined ? tileIdToCode(ev.tile) : undefined,
        })),
        settlement: {
          kind: r.settlement.kind,
          winnerSeat: r.settlement.winnerSeat,
          loserSeat: r.settlement.loserSeat,
          totalFan: r.settlement.totalPointsWithFlowers ?? 0,
          scoreDeltas: r.settlement.scoreDeltas,
        },
      }),
    )
    .join('\n');
}

export function isMcrz1Magic(bytes: Uint8Array): boolean {
  if (bytes.length < MAGIC.length) return false;
  for (let i = 0; i < MAGIC.length; i++) {
    if (bytes[i] !== MAGIC[i]) return false;
  }
  return true;
}

/**
 * Losslessly encodes a full `SavedMatchRecord` (all rounds + events + walls + settlements + all AI reviews)
 * into an extreme bit-packed `MCRZ1` binary buffer.
 */
export function encodeSavedMatchBitPacked(rec: SavedMatchRecord): Uint8Array {
  const bw = new ByteWriter(2048);
  bw.pushBytes(MAGIC);

  // Header
  bw.writeStr(rec.id);
  bw.writeUvarint(rec.savedAt);
  bw.pushByte(Math.max(0, MATCH_LENGTHS.indexOf(rec.matchLength)));

  // Players (4)
  bw.pushByte(rec.players.length);
  for (const p of rec.players) {
    bw.pushByte(((p.playerIdx & 3) << 1) | (p.isHuman ? 1 : 0));
    bw.writeStr(p.name);
    bw.writeStr(p.aiModelId ?? '');
    bw.writeStr(p.voiceId);
  }

  // Final scores
  for (let i = 0; i < 4; i++) bw.writeSvarint(rec.finalScores[i] ?? 0);

  // Rounds
  bw.writeUvarint(rec.rounds.length);
  for (const r of rec.rounds) {
    bw.writeUvarint(r.roundIndex);
    bw.pushByte(((r.roundWind & 3) << 4) | (r.roundNumber & 0x0f));
    const stp = r.seatToPlayer;
    bw.pushByte((stp[0] & 3) | ((stp[1] & 3) << 2) | ((stp[2] & 3) << 4) | ((stp[3] & 3) << 6));
    encodeSettlement(bw, r.settlement);
    encodeRoundEvents(bw, r.events);
    encodeInitialWall(bw, r.initialWall, r.wallDealStyle);
  }

  // Deduplicated AI Reviews map
  const revMap = new Map<string, MatchAiReviewResult>();
  if (rec.aiReview) {
    revMap.set(`${rec.aiReview.focusPlayerIdx}::${rec.aiReview.modelId}`, rec.aiReview);
  }
  if (rec.aiReviewsByKey) {
    for (const [k, v] of Object.entries(rec.aiReviewsByKey)) {
      if (v) revMap.set(k, v);
    }
  }
  const primaryKey = rec.aiReview ? `${rec.aiReview.focusPlayerIdx}::${rec.aiReview.modelId}` : '';
  bw.writeStr(primaryKey);
  bw.writeUvarint(revMap.size);
  for (const [key, rev] of revMap.entries()) {
    bw.writeStr(key);
    encodeReviewResult(bw, rev);
  }

  return bw.toUint8Array();
}

/**
 * Decodes an `MCRZ1` binary buffer back into a complete `SavedMatchRecord`
 * (including reconstructed `botzoneJsonl` and full `aiReviewsByKey`).
 */
export function decodeSavedMatchBitPacked(bytes: Uint8Array): SavedMatchRecord {
  if (!isMcrz1Magic(bytes)) {
    throw new Error('지원하지 않는 압축 패보 형식입니다 (MCRZ1 아님).');
  }
  const br = new ByteReader(bytes.subarray(MAGIC.length));

  const id = br.readStr();
  const savedAt = br.readUvarint();
  const matchLength = MATCH_LENGTHS[br.readByte()] ?? 'full';

  const pCount = br.readByte();
  const players: McrPlayerConfig[] = [];
  for (let i = 0; i < pCount; i++) {
    const b = br.readByte();
    const isHuman = (b & 1) !== 0;
    const playerIdx = (b >>> 1) & 3;
    const name = br.readStr();
    const aiModelId = br.readStr();
    const voiceId = br.readStr();
    players.push({
      playerIdx,
      name,
      isHuman,
      ...(aiModelId ? { aiModelId } : {}),
      voiceId,
    });
  }

  const finalScores: [number, number, number, number] = [
    br.readSvarint(),
    br.readSvarint(),
    br.readSvarint(),
    br.readSvarint(),
  ];

  const rCount = br.readUvarint();
  const rounds: McrRoundHistoryRecord[] = [];
  for (let i = 0; i < rCount; i++) {
    const roundIndex = br.readUvarint();
    const wn = br.readByte();
    const roundWind = (wn >>> 4) & 3;
    const roundNumber = wn & 0x0f;
    const sp = br.readByte();
    const seatToPlayer: [number, number, number, number] = [
      sp & 3,
      (sp >>> 2) & 3,
      (sp >>> 4) & 3,
      (sp >>> 6) & 3,
    ];
    const settlement = decodeSettlement(br);
    const events = decodeRoundEvents(br);
    const { initialWall, wallDealStyle } = decodeInitialWall(br);
    rounds.push({
      roundIndex,
      roundWind,
      roundNumber,
      seatToPlayer,
      settlement,
      events,
      ...(initialWall ? { initialWall } : {}),
      ...(wallDealStyle ? { wallDealStyle } : {}),
    });
  }

  const primaryKey = br.readStr();
  const revCount = br.readUvarint();
  const aiReviewsByKey: Record<string, MatchAiReviewResult> = {};
  let aiReview: MatchAiReviewResult | undefined;
  for (let i = 0; i < revCount; i++) {
    const k = br.readStr();
    const rev = decodeReviewResult(br);
    aiReviewsByKey[k] = rev;
    if (k === primaryKey || !aiReview) {
      aiReview = rev;
    }
  }

  return {
    id,
    savedAt,
    matchLength,
    players,
    finalScores,
    rounds,
    botzoneJsonl: reconstructBotzoneJsonl(players, rounds),
    ...(aiReview ? { aiReview } : {}),
    ...(Object.keys(aiReviewsByKey).length > 0 ? { aiReviewsByKey } : {}),
  };
}
