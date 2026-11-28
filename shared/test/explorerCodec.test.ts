import { describe, expect, it } from 'vitest';
import { EXPLORER_BUCKETS } from '../src/explorer';
import {
  blobBuckets,
  decodeBucket,
  decodeUci,
  encodePosition,
  encodeUci,
  explorerDbKey,
  explorerResult,
  fnv1a64,
  getVarint,
  hashToKey,
  parseExplorerQuery,
  putVarint,
  varintLength,
} from '../src/explorerCodec';

/** FNV-1a 64 the obvious way, with BigInt. */
function fnvRef(s: string): bigint {
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < s.length; i++) h = ((h ^ BigInt(s.charCodeAt(i) & 0xff)) * 0x100000001b3n) & 0xffffffffffffffffn;
  return h;
}
const hex = (h: Uint32Array) => (BigInt(h[0]!) << 32n) | BigInt(h[1]!);

describe('fnv1a64', () => {
  it('matches the published test vectors', () => {
    expect(hex(fnv1a64(''))).toBe(0xcbf29ce484222325n);
    expect(hex(fnv1a64('a'))).toBe(0xaf63dc4c8601ec8cn);
    expect(hex(fnv1a64('foobar'))).toBe(0x85944171f73967e8n);
  });

  it('matches a BigInt implementation on FEN-like strings', () => {
    const chars = 'rnbqkpRNBQKP12345678/ wb-KQkqabcdefgh36';
    let seed = 1;
    for (let n = 0; n < 500; n++) {
      let s = '';
      const len = n % 90;
      for (let i = 0; i < len; i++) s += chars[(seed = (seed * 1103515245 + 12345) >>> 0) % chars.length];
      expect(hex(fnv1a64(s)), s).toBe(fnvRef(s));
    }
  });
});

describe('database key', () => {
  it('is the signed 64-bit hash of the FEN’s first four fields', () => {
    const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    expect(explorerDbKey(start)).toBe(BigInt.asIntN(64, fnvRef('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -')));
    expect(explorerDbKey('  rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR   w KQkq - 12 40 ')).toBe(explorerDbKey(start));
    expect(explorerDbKey(start.replace(' w ', ' b '))).not.toBe(explorerDbKey(start));
    expect(hashToKey(0xffffffff, 0xffffffff)).toBe(-1n);
    expect(hashToKey(0x7fffffff, 0xffffffff)).toBe(2n ** 63n - 1n);
    expect(hashToKey(0x80000000, 0)).toBe(-(2n ** 63n));
  });
});

describe('moves', () => {
  it('codes every UCI move in 15 bits and back', () => {
    const files = 'abcdefgh';
    const seen = new Set<number>();
    for (const f1 of files) for (let r1 = 1; r1 <= 8; r1++) for (const f2 of files) for (let r2 = 1; r2 <= 8; r2++) {
      for (const promo of ['', 'q', 'n']) {
        const uci = `${f1}${r1}${f2}${r2}${promo}`;
        const code = encodeUci(uci);
        expect(code).toBeGreaterThanOrEqual(0);
        expect(code).toBeLessThan(1 << 15);
        expect(decodeUci(code)).toBe(uci);
        seen.add(code);
      }
    }
    expect(seen.size).toBe(64 * 64 * 3);
    expect(encodeUci('e2e4')).toBe(12 | (28 << 6));
    for (const bad of ['', 'e2', 'e2e9', 'i2e4', 'e7e8x', 'O-O']) expect(encodeUci(bad)).toBe(-1);
  });

  it('writes varints up to 2^53', () => {
    const buf = new Uint8Array(16);
    for (const v of [0, 1, 127, 128, 300, 16383, 16384, 2 ** 31, 2 ** 32 + 5, Number.MAX_SAFE_INTEGER]) {
      const end = putVarint(buf, 1, v);
      expect(end - 1).toBe(varintLength(v));
      expect(getVarint(buf, 1)).toEqual([v, end]);
    }
    expect(() => getVarint(new Uint8Array([0x80]), 0)).toThrow(/truncated/);
  });

  it('encodes a position’s buckets and reads one back', () => {
    const blob = encodePosition(
      new Map([
        [4, [{ code: encodeUci('e2e4'), white: 38275, draws: 3157, black: 35800 }, { code: encodeUci('d2d4'), white: 16208, draws: 1295, black: 14431 }]],
        [0, [{ code: encodeUci('e1g1'), white: 1, draws: 0, black: 2 ** 32 }]],
        [7, []],
      ]),
    );
    expect(blobBuckets(blob)).toEqual([0, 4]);
    expect(decodeBucket(blob, 4)).toEqual([
      { uci: 'e2e4', games: 77232, white: 38275, draws: 3157, black: 35800 },
      { uci: 'd2d4', games: 31934, white: 16208, draws: 1295, black: 14431 },
    ]);
    expect(decodeBucket(blob, 0)).toEqual([{ uci: 'e1g1', games: 2 ** 32 + 1, white: 1, draws: 0, black: 2 ** 32 }]);
    expect(decodeBucket(blob, 7)).toEqual([]);
    expect(explorerResult('f', 1600, blob)).toMatchObject({ fen: 'f', bucket: 1600, games: 77232 + 31934 });
    expect(explorerResult('f', 1600, undefined)).toEqual({ fen: 'f', bucket: 1600, games: 0, moves: [] });
    expect(EXPLORER_BUCKETS[4]).toBe(1600);
  });
});

describe('parseExplorerQuery', () => {
  const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  it('takes a FEN and one of the buckets', () => {
    expect(parseExplorerQuery(start, '1600')).toEqual({ fen: start, bucket: 1600 });
    expect(parseExplorerQuery(' rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 ', '0')).toMatchObject({ bucket: 0 });
    expect(parseExplorerQuery('8/8/8/8/8/8/8/K6k w - -', '2500')).toMatchObject({ bucket: 2500 });
  });
  it('turns away anything else', () => {
    for (const [fen, bucket] of [
      [undefined, '1600'],
      [start, undefined],
      [start, '1500'],
      [start, '1600.0'],
      [start, ' 1600'],
      [['a'], '1600'],
      ['', '1600'],
      ['not a fen', '1600'],
      ['rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP w KQkq - 0 1', '1600'],
      [`${start} ${'x'.repeat(100)}`, '1600'],
      ['rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR x KQkq - 0 1', '1600'],
    ] as [unknown, unknown][]) {
      expect(typeof parseExplorerQuery(fen, bucket), `${String(fen)} ${String(bucket)}`).toBe('string');
    }
  });
});
