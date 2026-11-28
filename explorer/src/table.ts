// Counting without objects: an open-addressing hash table in typed arrays, keyed by (position hash, bucket, move),
// holding White's wins / draws / Black's wins. Count workers fill one each and, when it is full, write it to a run
// file split into 256 partitions by the hash's top byte; the merge reads one partition of every run at a time.
//
// Run file: "EXR1", u32 version (1), u32 partitions (256), u32 0; then per partition u32 records, u32 bytes; then
// the partitions' records in order. A record: the hash's high word without its top byte (= the partition; 3 bytes),
// its low word (4), the tag (bucket index << 15 | move code; 3 bytes), then White / draws / Black as varints.
// Little-endian. Written to <name>.tmp, fsynced, renamed: a run file that exists is complete.
import fs from 'node:fs';
import { putVarint, varintLength } from '@chess-coach/shared/explorerCodec';

export const PARTITIONS = 256;
/** Bytes per slot: hi, lo, tag, white, draws, black and the sort order (Uint32 each). */
export const SLOT_BYTES = 28;
const LOAD = 0.8;
const HARD_LOAD = 0.95;

export const makeTag = (bucketIndex: number, code: number) => (bucketIndex << 15) | code;
export const tagBucket = (tag: number) => tag >>> 15;
export const tagCode = (tag: number) => tag & 0x7fff;

export class CountTable {
  /** Slots allocated. */
  readonly allocated: number;
  /** Slots in use (see use()). */
  capacity: number;
  /** When a count worker writes the table out (`full`). */
  limit: number;
  private hard: number;
  readonly hi: Uint32Array;
  readonly lo: Uint32Array;
  /** tag + 1; 0 = empty slot. */
  readonly tag: Uint32Array;
  readonly w: Uint32Array;
  readonly d: Uint32Array;
  readonly l: Uint32Array;
  /** Scratch: slot indices in partition (run) or key (merge) order. */
  readonly order: Uint32Array;
  size = 0;

  constructor(capacity: number) {
    if (capacity < 16) throw new Error('count table: capacity too small');
    const c = (this.allocated = this.capacity = Math.floor(capacity));
    this.limit = Math.floor(c * LOAD);
    this.hard = Math.floor(c * HARD_LOAD);
    this.hi = new Uint32Array(c);
    this.lo = new Uint32Array(c);
    this.tag = new Uint32Array(c);
    this.w = new Uint32Array(c);
    this.d = new Uint32Array(c);
    this.l = new Uint32Array(c);
    this.order = new Uint32Array(c);
  }

  static forBytes(bytes: number): CountTable {
    return new CountTable(Math.floor(bytes / SLOT_BYTES));
  }

  /** Slots needed to hold `entries` below the load limit. */
  static slotsFor(entries: number): number {
    return Math.max(16, Math.ceil(entries / LOAD) + 1);
  }

  /** Empties the table and uses only its first `capacity` slots (clearing and scanning cost what is used). */
  use(capacity: number): void {
    this.clear();
    const c = Math.max(16, Math.min(this.allocated, Math.floor(capacity)));
    this.capacity = c;
    this.limit = Math.floor(c * LOAD);
    this.hard = Math.floor(c * HARD_LOAD);
  }

  get full(): boolean {
    return this.size >= this.limit;
  }

  /** The slot of (hi, lo, tag), claimed if new. */
  private slot(hi: number, lo: number, tag: number): number {
    let h = (lo ^ Math.imul(hi, 0x9e3779b1) ^ Math.imul(tag + 1, 0x85ebca77)) >>> 0;
    h ^= h >>> 15;
    h = Math.imul(h, 0x2c1b3c6d) >>> 0;
    h ^= h >>> 12;
    let i = Math.floor(((h >>> 0) * this.capacity) / 4294967296);
    const t1 = tag + 1;
    for (;;) {
      const t = this.tag[i]!;
      if (t === 0) {
        if (this.size >= this.hard) throw new Error('count table overflow (raise the memory budget)');
        this.tag[i] = t1;
        this.hi[i] = hi;
        this.lo[i] = lo;
        this.size++;
        return i;
      }
      if (t === t1 && this.lo[i] === lo && this.hi[i] === hi) return i;
      if (++i === this.capacity) i = 0;
    }
  }

  /** One game's move: result 0 = White won, 1 = draw, 2 = Black won. */
  add(hi: number, lo: number, tag: number, result: number): void {
    const i = this.slot(hi, lo, tag);
    if (result === 0) this.w[i]++;
    else if (result === 1) this.d[i]++;
    else this.l[i]++;
  }

  /** Counts read back from a run file. */
  addCounts(hi: number, lo: number, tag: number, w: number, d: number, l: number): void {
    const i = this.slot(hi, lo, tag);
    const nw = this.w[i]! + w;
    const nd = this.d[i]! + d;
    const nl = this.l[i]! + l;
    if (nw > 0xffffffff || nd > 0xffffffff || nl > 0xffffffff) throw new Error('count over 2^32');
    this.w[i] = nw;
    this.d[i] = nd;
    this.l[i] = nl;
  }

  clear(): void {
    const c = this.capacity;
    this.tag.fill(0, 0, c);
    this.w.fill(0, 0, c);
    this.d.fill(0, 0, c);
    this.l.fill(0, 0, c);
    this.size = 0;
  }
}

const HEADER_BYTES = 16 + PARTITIONS * 8;
const MAGIC = 0x31525845; // "EXR1"
const WRITE_BUF = 1 << 20;

/** Writes the table to a run file (complete once it exists); returns its records and bytes. */
export function writeRun(t: CountTable, file: string): { records: number; bytes: number } {
  const counts = new Uint32Array(PARTITIONS);
  const bytes = new Float64Array(PARTITIONS);
  const { hi, lo, tag, w, d, l, order } = t;
  for (let i = 0; i < t.capacity; i++) {
    if (tag[i] === 0) continue;
    const p = hi[i]! >>> 24;
    counts[p]!++;
    bytes[p]! += 10 + varintLength(w[i]!) + varintLength(d[i]!) + varintLength(l[i]!);
  }
  const cursor = new Uint32Array(PARTITIONS);
  for (let p = 1; p < PARTITIONS; p++) cursor[p] = cursor[p - 1]! + counts[p - 1]!;
  for (let i = 0; i < t.capacity; i++) if (tag[i] !== 0) order[cursor[hi[i]! >>> 24]!++] = i;

  const header = Buffer.alloc(HEADER_BYTES);
  header.writeUInt32LE(MAGIC, 0);
  header.writeUInt32LE(1, 4);
  header.writeUInt32LE(PARTITIONS, 8);
  let total = HEADER_BYTES;
  for (let p = 0; p < PARTITIONS; p++) {
    if (bytes[p]! > 0xffffffff) throw new Error('run partition over 4 GB');
    header.writeUInt32LE(counts[p]!, 16 + p * 8);
    header.writeUInt32LE(bytes[p]!, 20 + p * 8);
    total += bytes[p]!;
  }
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, header);
    const buf = Buffer.allocUnsafe(WRITE_BUF);
    let pos = 0;
    for (let k = 0; k < t.size; k++) {
      if (pos > WRITE_BUF - 64) {
        fs.writeSync(fd, buf, 0, pos);
        pos = 0;
      }
      const i = order[k]!;
      const h = hi[i]!;
      const x = lo[i]!;
      const g = tag[i]! - 1;
      buf[pos++] = h & 0xff;
      buf[pos++] = (h >>> 8) & 0xff;
      buf[pos++] = (h >>> 16) & 0xff;
      buf[pos++] = x & 0xff;
      buf[pos++] = (x >>> 8) & 0xff;
      buf[pos++] = (x >>> 16) & 0xff;
      buf[pos++] = x >>> 24;
      buf[pos++] = g & 0xff;
      buf[pos++] = (g >>> 8) & 0xff;
      buf[pos++] = g >>> 16;
      pos = putVarint(buf, pos, w[i]!);
      pos = putVarint(buf, pos, d[i]!);
      pos = putVarint(buf, pos, l[i]!);
    }
    if (pos) fs.writeSync(fd, buf, 0, pos);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  return { records: t.size, bytes: total };
}

/** A run file's header: where each partition is. */
export class RunFile {
  readonly records = new Uint32Array(PARTITIONS);
  readonly bytes = new Uint32Array(PARTITIONS);
  readonly offsets = new Float64Array(PARTITIONS);
  readonly path: string;

  constructor(path: string) {
    this.path = path;
    const fd = fs.openSync(path, 'r');
    try {
      const header = Buffer.alloc(HEADER_BYTES);
      if (fs.readSync(fd, header, 0, HEADER_BYTES, 0) !== HEADER_BYTES || header.readUInt32LE(0) !== MAGIC || header.readUInt32LE(8) !== PARTITIONS) {
        throw new Error(`${path}: not a run file`);
      }
      let off = HEADER_BYTES;
      for (let p = 0; p < PARTITIONS; p++) {
        this.records[p] = header.readUInt32LE(16 + p * 8);
        this.bytes[p] = header.readUInt32LE(20 + p * 8);
        this.offsets[p] = off;
        off += this.bytes[p]!;
      }
      if (off !== fs.fstatSync(fd).size) throw new Error(`${path}: wrong size (damaged run file)`);
    } finally {
      fs.closeSync(fd);
    }
  }

  /**
   * Calls `each` for every record of partition `p` (hi with its top byte restored). `keep(hi)` (optional) filters
   * before decoding the counts.
   */
  readPartition(p: number, each: (hi: number, lo: number, tag: number, w: number, d: number, l: number) => void, keep?: (hi: number) => boolean): void {
    const n = this.bytes[p]!;
    if (!n) return;
    const buf = Buffer.allocUnsafe(n);
    const fd = fs.openSync(this.path, 'r');
    try {
      let got = 0;
      while (got < n) {
        const r = fs.readSync(fd, buf, got, n - got, this.offsets[p]! + got);
        if (r <= 0) throw new Error(`${this.path}: short read`);
        got += r;
      }
    } finally {
      fs.closeSync(fd);
    }
    const top = (p << 24) >>> 0;
    let pos = 0;
    while (pos < n) {
      const hi = (top | buf[pos]! | (buf[pos + 1]! << 8) | (buf[pos + 2]! << 16)) >>> 0;
      const lo = (buf[pos + 3]! | (buf[pos + 4]! << 8) | (buf[pos + 5]! << 16) | (buf[pos + 6]! << 24)) >>> 0;
      const tag = buf[pos + 7]! | (buf[pos + 8]! << 8) | (buf[pos + 9]! << 16);
      pos += 10;
      // three varints (counts below 2^32: at most 5 bytes each)
      let w = 0, d = 0, l = 0, b: number, m: number;
      m = 1; do { b = buf[pos++]!; w += (b & 127) * m; m *= 128; } while (b >= 128);
      m = 1; do { b = buf[pos++]!; d += (b & 127) * m; m *= 128; } while (b >= 128);
      m = 1; do { b = buf[pos++]!; l += (b & 127) * m; m *= 128; } while (b >= 128);
      if (!keep || keep(hi)) each(hi, lo, tag, w, d, l);
    }
    if (pos !== n) throw new Error(`${this.path}: partition ${p} damaged`);
  }
}
