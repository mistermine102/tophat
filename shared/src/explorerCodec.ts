// (Explorer) How the explorer database (explorer/: built from the Lichess dumps, read by the explorer service and the
// dev server's /api/explorer) stores a position: one SQLite row per position, keyed by a 64-bit hash of its
// explorerKey, its value a compact blob of the moves played there per rating bucket. The builder and every reader
// use this module, so the key and the encoding can't drift apart.
//
// Key: FNV-1a 64 (offset basis 0xcbf29ce484222325, prime 0x100000001b3) over the characters of explorerKey(fen)
// (ASCII), as a signed 64-bit integer (SQLite's INTEGER PRIMARY KEY). With ~10^8 stored positions the chance that
// two collide is ~10^-4 and that an unknown position hits a stored one ~10^-11 per lookup: not checked.
//
// Value: for each rating bucket with data, in bucket order: the bucket's index in EXPLORER_BUCKETS (1 byte), the
// byte length of its moves (varint), then its moves, most played first: the move (2 bytes, little-endian:
// from | to << 6 | promotion << 12, squares a1 = 0 … h8 = 63, promotion 0 none, 1 n, 2 b, 3 r, 4 q, 5 k), then
// White's wins, draws and Black's wins (unsigned LEB128 varints). Castling is king-to-square (e1g1), like UCI
// elsewhere in the app.
// Explicit .ts extensions: plain Node (explorer/, type stripping) imports this file too.
import { EXPLORER_BUCKETS, explorerKey, type ExplorerBucket, type ExplorerMove, type ExplorerResult } from './explorer.ts';

const MASK16 = 0xffff;

/** FNV-1a 64 of `s` (char codes taken as bytes) as two uint32 halves: out[0] = high, out[1] = low. */
export function fnv1a64(s: string, out: Uint32Array = new Uint32Array(2)): Uint32Array {
  let hi = 0xcbf29ce4;
  let lo = 0x84222325;
  for (let i = 0; i < s.length; i++) {
    lo = (lo ^ (s.charCodeAt(i) & 0xff)) >>> 0;
    // (hi, lo) *= 0x100000001b3 = 2^40 + 0x1b3, mod 2^64
    const t0 = (lo & MASK16) * 0x1b3;
    const t1 = (lo >>> 16) * 0x1b3 + (t0 >>> 16);
    const nlo = (((t1 & MASK16) << 16) | (t0 & MASK16)) >>> 0;
    hi = (Math.imul(hi, 0x1b3) + (t1 >>> 16) + (lo << 8)) >>> 0;
    lo = nlo;
  }
  out[0] = hi;
  out[1] = lo;
  return out;
}

const TWO_32 = BigInt(2 ** 32); // no bigint literals: the dev server's bundler targets ES2019

/** The signed 64-bit integer of a hash's halves (the database key). */
export function hashToKey(hi: number, lo: number): bigint {
  return BigInt.asIntN(64, BigInt(hi >>> 0) * TWO_32 + BigInt(lo >>> 0));
}

/** The database key of a position (any FEN: only its first four fields count). */
export function explorerDbKey(fen: string): bigint {
  const h = fnv1a64(explorerKey(fen));
  return hashToKey(h[0]!, h[1]!);
}

const PROMOTIONS = ['', 'n', 'b', 'r', 'q', 'k'];

/** 'e2e4' → its 2-byte code; -1 for anything that isn't a UCI move. */
export function encodeUci(uci: string): number {
  const m = /^([a-h])([1-8])([a-h])([1-8])([nbrqk]?)$/.exec(uci);
  if (!m) return -1;
  const sq = (f: string, r: string) => f.charCodeAt(0) - 97 + 8 * (r.charCodeAt(0) - 49);
  return sq(m[1]!, m[2]!) | (sq(m[3]!, m[4]!) << 6) | (PROMOTIONS.indexOf(m[5]!) << 12);
}

const squareName = (s: number) => String.fromCharCode(97 + (s & 7), 49 + (s >> 3));

/** A 2-byte move code → 'e2e4'. */
export function decodeUci(code: number): string {
  return squareName(code & 63) + squareName((code >> 6) & 63) + (PROMOTIONS[(code >> 12) & 7] ?? '');
}

/** Bytes of `v` (an unsigned integer up to 2^53) as a varint. */
export function varintLength(v: number): number {
  let n = 1;
  while (v >= 128) {
    v = Math.floor(v / 128);
    n++;
  }
  return n;
}

/** Writes `v` as a varint at `pos`; returns the position after it. */
export function putVarint(buf: Uint8Array, pos: number, v: number): number {
  while (v >= 128) {
    buf[pos++] = (v % 128) | 128;
    v = Math.floor(v / 128);
  }
  buf[pos++] = v;
  return pos;
}

/** Reads a varint at `pos`: [value, position after it]. */
export function getVarint(buf: Uint8Array, pos: number): [number, number] {
  let v = 0;
  let mul = 1;
  for (;;) {
    const b = buf[pos++];
    if (b === undefined) throw new Error('explorer blob: truncated varint');
    v += (b & 127) * mul;
    if (b < 128) return [v, pos];
    mul *= 128;
  }
}

/** One move's counts, its move as a 2-byte code. */
export interface MoveCounts { code: number; white: number; draws: number; black: number }

/** Bytes of one move record. */
export const moveRecordLength = (white: number, draws: number, black: number) => 2 + varintLength(white) + varintLength(draws) + varintLength(black);

/** Writes one move record at `pos`; returns the position after it. */
export function putMoveRecord(buf: Uint8Array, pos: number, code: number, white: number, draws: number, black: number): number {
  buf[pos++] = code & 0xff;
  buf[pos++] = code >>> 8;
  pos = putVarint(buf, pos, white);
  pos = putVarint(buf, pos, draws);
  return putVarint(buf, pos, black);
}

/** A position's blob from its moves per bucket index (moves given most played first; buckets without moves left out). */
export function encodePosition(buckets: ReadonlyMap<number, readonly MoveCounts[]>): Uint8Array {
  const parts = [...buckets].filter(([, ms]) => ms.length).sort(([a], [b]) => a - b);
  const lens = parts.map(([, ms]) => ms.reduce((s, m) => s + moveRecordLength(m.white, m.draws, m.black), 0));
  const buf = new Uint8Array(parts.reduce((s, _, i) => s + 1 + varintLength(lens[i]!) + lens[i]!, 0));
  let pos = 0;
  parts.forEach(([b, ms], i) => {
    buf[pos++] = b;
    pos = putVarint(buf, pos, lens[i]!);
    for (const m of ms) pos = putMoveRecord(buf, pos, m.code, m.white, m.draws, m.black);
  });
  return buf;
}

/** The moves of one bucket index in a position's blob ([] when the bucket has none). */
export function decodeBucket(blob: Uint8Array, bucketIndex: number): ExplorerMove[] {
  let pos = 0;
  while (pos < blob.length) {
    const b = blob[pos++]!;
    const [len, start] = getVarint(blob, pos);
    pos = start + len;
    if (b !== bucketIndex) continue;
    const moves: ExplorerMove[] = [];
    let p = start;
    while (p < pos) {
      const code = blob[p]! | (blob[p + 1]! << 8);
      const [white, p1] = getVarint(blob, p + 2);
      const [draws, p2] = getVarint(blob, p1);
      const [black, p3] = getVarint(blob, p2);
      p = p3;
      moves.push({ uci: decodeUci(code), games: white + draws + black, white, draws, black });
    }
    return moves;
  }
  return [];
}

/** Every bucket index in a position's blob. */
export function blobBuckets(blob: Uint8Array): number[] {
  const out: number[] = [];
  let pos = 0;
  while (pos < blob.length) {
    out.push(blob[pos++]!);
    const [len, start] = getVarint(blob, pos);
    pos = start + len;
  }
  return out;
}

const FEN_RE = /^[1-8pnbrqkPNBRQK]{1,8}(\/[1-8pnbrqkPNBRQK]{1,8}){7} [wb] (-|[KQkqA-Ha-h]{1,4}) (-|[a-h][36])( \d{1,4} \d{1,4})?$/;

/**
 * The request's FEN and bucket, checked (GET /api/explorer?fen=&bucket=), or an error message. The FEN only has to
 * look like one (it is a lookup key, never played on).
 */
export function parseExplorerQuery(fen: unknown, bucket: unknown): { fen: string; bucket: ExplorerBucket } | string {
  if (typeof fen !== 'string' || typeof bucket !== 'string') return 'fen and bucket required';
  const f = fen.trim();
  if (f.length > 100 || !FEN_RE.test(f)) return 'bad fen';
  const b = Number(bucket);
  if (!/^\d{1,4}$/.test(bucket) || !(EXPLORER_BUCKETS as readonly number[]).includes(b)) return `bucket must be one of ${EXPLORER_BUCKETS.join(', ')}`;
  return { fen: f, bucket: b as ExplorerBucket };
}

/** The answer to a lookup, from the position's blob (undefined: not in the data). */
export function explorerResult(fen: string, bucket: ExplorerBucket, blob: Uint8Array | undefined): ExplorerResult {
  const moves = blob ? decodeBucket(blob, EXPLORER_BUCKETS.indexOf(bucket)) : [];
  return { fen, bucket, games: moves.reduce((s, m) => s + m.games, 0), moves };
}
