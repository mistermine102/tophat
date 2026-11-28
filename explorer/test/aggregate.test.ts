// The counting pipeline against a naive reference: chunked reading across frame boundaries, count tables written out
// to run files, the partitioned merge (also in several passes), and the whole CLI into SQLite.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { EXPLORER_BUCKETS, explorerKey, type ExplorerBucket } from '@chess-coach/shared/explorer';
import { blobBuckets, decodeBucket, decodeUci as decode, fnv1a64, hashToKey } from '@chess-coach/shared/explorerCodec';
import { countChunk, fileFrames, type FrameSource } from '../src/chunk.ts';
import { openExplorerDb } from '../src/db.ts';
import { mergePartition, mergeSlots, PARTITION_ORDER } from '../src/merge.ts';
import { CountTable, PARTITIONS, RunFile, writeRun } from '../src/table.ts';
import { indexFrames } from '../src/zstd.ts';
import { dumpText, pzstd, referenceCount, referenceRows, type RefCounts } from './helpers.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'explorer-test-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const TEXT = dumpText(1500, 3);
const REF = referenceCount(TEXT, 30);
// frames smaller than a game: games run across several frames, some chunks hold no game start at all
const FILE = path.join(tmp, 'games.pgn.zst');
fs.writeFileSync(FILE, pzstd(TEXT, 700));

function frameSource(file: string): FrameSource {
  const ix = indexFrames(file);
  const fd = fs.openSync(file, 'r');
  return fileFrames((buf, off) => void fs.readSync(fd, buf, 0, buf.length, off), ix.offsets, ix.sizes);
}

/** Counts of a table (or the reference), by position key and bucket, for comparing. */
type Flat = Map<string, string>;
const refFlat = (counts: RefCounts): Flat => {
  const out: Flat = new Map();
  for (const [k, ms] of counts) {
    const [key, b] = k.split('|');
    const h = fnv1a64(key!);
    for (const [uci, c] of ms) out.set(`${h[0]}:${h[1]}|${EXPLORER_BUCKETS.indexOf(Number(b) as ExplorerBucket)}|${uci}`, c.join(','));
  }
  return out;
};

describe('zstd frames', () => {
  it('finds every frame of a pzstd file, and leaves out a frame cut off at the end', () => {
    const ix = indexFrames(FILE);
    expect(ix.offsets.length).toBe(Math.ceil(Buffer.byteLength(TEXT, 'latin1') / 700));
    expect(ix.truncated).toBe(false);
    const cut = path.join(tmp, 'cut.pgn.zst');
    fs.writeFileSync(cut, fs.readFileSync(FILE).subarray(0, ix.offsets[10]! + 20));
    const c = indexFrames(cut);
    expect(c.offsets.length).toBe(10);
    expect(c.truncated).toBe(true);
  });

  it('walks plain zstd frames (no size hints) too', () => {
    const plain = path.join(tmp, 'plain.zst');
    const a = zlib.zstdCompressSync(Buffer.from('hello '.repeat(1000)));
    const b = zlib.zstdCompressSync(Buffer.from('world '.repeat(5000)));
    fs.writeFileSync(plain, Buffer.concat([a, b]));
    expect(indexFrames(plain)).toEqual({ offsets: [0, a.length], sizes: [a.length, b.length], truncated: false, fileSize: a.length + b.length });
  });
});

describe('countChunk', () => {
  it('counts every game exactly once, however the frames are cut into chunks', () => {
    const frames = frameSource(FILE);
    const n = indexFrames(FILE).offsets.length;
    for (const per of [1, 2, 3, 7, n]) {
      const got: Flat = new Map();
      const stats = { games: 0, kept: 0, plies: 0 };
      for (let first = 0; first < n; first += per) {
        const s = countChunk(frames, { first, end: Math.min(first + per, n) }, 30, (hi, lo, tag, res) => {
          const k = `${hi}:${lo}|${tag >>> 15}|${tag & 0x7fff}`;
          const c = (got.get(k) ?? '0,0,0').split(',').map(Number);
          c[res]!++;
          got.set(k, c.join(','));
        });
        stats.games += s.games;
        stats.kept += s.kept;
        stats.plies += s.plies;
      }
      expect(stats, `${per} frames per chunk`).toEqual({ games: REF.games, kept: REF.kept, plies: REF.plies });
      const ref = refFlat(REF.counts);
      // codes → uci for comparing
      const named: Flat = new Map([...got].map(([k, v]) => {
        const [h, b, code] = k.split('|');
        return [`${h}|${b}|${decode(Number(code))}`, v];
      }));
      expect(named).toEqual(ref);
    }
  });
});

describe('count table, run files and merge', () => {
  /** Counts the file into tables of `slots` slots, writing a run file whenever one fills up. */
  function countToRuns(slots: number, dir: string): RunFile[] {
    fs.mkdirSync(dir, { recursive: true });
    const frames = frameSource(FILE);
    const n = indexFrames(FILE).offsets.length;
    const t = new CountTable(slots);
    const runs: RunFile[] = [];
    const flush = () => {
      if (!t.size) return;
      const f = path.join(dir, `run-${runs.length}.bin`);
      const r = writeRun(t, f);
      expect(r.records).toBe(t.size);
      expect(fs.statSync(f).size).toBe(r.bytes);
      runs.push(new RunFile(f));
      t.clear();
    };
    countChunk(frames, { first: 0, end: n }, 30, (hi, lo, tag, res) => {
      t.add(hi, lo, tag, res);
      if (t.full) flush();
    });
    flush();
    return runs;
  }

  function mergeAll(runs: RunFile[], slots: number, minGames: number) {
    const table = new CountTable(slots);
    const rows: { key: bigint; blob: Uint8Array }[] = [];
    let passes = 0;
    for (const p of PARTITION_ORDER) passes = Math.max(passes, mergePartition(runs, p, table, minGames, (key, blob) => rows.push({ key, blob })).passes);
    return { rows, passes };
  }

  const expected = (minGames: number) => {
    const out = new Map<bigint, Map<number, string>>();
    for (const [k, ms] of referenceRows(REF.counts, minGames)) {
      const [key, b] = k.split('|');
      const h = fnv1a64(key!);
      const id = hashToKey(h[0]!, h[1]!);
      const list = [...ms].sort((x, y) => y[1][0] + y[1][1] + y[1][2] - (x[1][0] + x[1][1] + x[1][2]) || cmpUci(x[0], y[0]));
      if (!out.has(id)) out.set(id, new Map());
      out.get(id)!.set(EXPLORER_BUCKETS.indexOf(Number(b) as ExplorerBucket), JSON.stringify(list.map(([u, c]) => [u, ...c])));
    }
    return out;
  };
  const cmpUci = (a: string, b: string) => encodeOrder(a) - encodeOrder(b);
  const encodeOrder = (u: string) => {
    const sq = (s: string) => s.charCodeAt(0) - 97 + 8 * (s.charCodeAt(1) - 49);
    return sq(u.slice(0, 2)) | (sq(u.slice(2, 4)) << 6) | (('nbrqk'.indexOf(u[4] ?? '') + 1) << 12);
  };
  const actual = (rows: { key: bigint; blob: Uint8Array }[]) => {
    const out = new Map<bigint, Map<number, string>>();
    for (const r of rows) {
      const m = new Map<number, string>();
      for (const b of blobBuckets(r.blob)) m.set(b, JSON.stringify(decodeBucket(r.blob, b).map((x) => [x.uci, x.white, x.draws, x.black])));
      out.set(r.key, m);
    }
    return out;
  };

  it('sums run files into the reference counts, keeps (position, bucket)s with min games, in key order', () => {
    const runs = countToRuns(3000, path.join(tmp, 'runs-small'));
    expect(runs.length).toBeGreaterThan(5); // the table filled up many times
    for (const minGames of [1, 5]) {
      const { rows, passes } = mergeAll(runs, mergeSlots(runs), minGames);
      expect(passes).toBe(1);
      expect(actual(rows)).toEqual(expected(minGames));
      for (let i = 1; i < rows.length; i++) expect(rows[i - 1]!.key < rows[i]!.key).toBe(true);
    }
  });

  it('gives the same rows when the merge table is too small for a partition (several passes)', () => {
    const runs = countToRuns(20000, path.join(tmp, 'runs-big'));
    const one = mergeAll(runs, mergeSlots(runs), 2);
    const many = mergeAll(runs, Math.ceil(mergeSlots(runs) / 2), 2);
    expect(many.passes).toBeGreaterThan(1);
    expect(many.rows.map((r) => r.key)).toEqual(one.rows.map((r) => r.key));
    expect(actual(many.rows)).toEqual(actual(one.rows));
    expect(actual(one.rows)).toEqual(expected(2));
  });

  it('round-trips records through a run file, partition by partition', () => {
    const t = new CountTable(1000);
    const entries: [number, number, number, number, number, number][] = [];
    for (let i = 0; i < 500; i++) {
      const e: [number, number, number, number, number, number] = [(i * 2654435761) >>> 0, (i * 40503) >>> 0, (i % 9 << 15) | (i % 4096), i, 300 * i, 2 ** 31 + i];
      entries.push(e);
      t.addCounts(...e);
    }
    const f = path.join(tmp, 'roundtrip.bin');
    writeRun(t, f);
    const run = new RunFile(f);
    const back: typeof entries = [];
    for (let p = 0; p < PARTITIONS; p++) run.readPartition(p, (...e) => back.push(e));
    const key = (e: number[]) => e.join(',');
    expect(back.map(key).sort()).toEqual(entries.map(key).sort());
    fs.appendFileSync(f, 'x');
    expect(() => new RunFile(f)).toThrow(/damaged/);
  });

  it('refuses to grow past its capacity', () => {
    const t = new CountTable(100);
    expect(() => {
      for (let i = 0; i < 100; i++) t.add(i, i, 0, 0);
    }).toThrow(/overflow/);
  });
});

describe('build.ts', () => {
  it('builds a database the lookup answers from (two files add up; resumes after the count)', () => {
    const second = path.join(tmp, 'second.pgn.zst');
    const text2 = dumpText(400, 11);
    fs.writeFileSync(second, pzstd(text2, 5000));
    const db = path.join(tmp, 'out', 'explorer.db');
    const build = (...extra: string[]) =>
      spawnSync(process.execPath, ['--no-warnings', path.resolve(import.meta.dirname, '..', 'src', 'build.ts'), '--out', db, '--workers', '2', '--mem', '700', '--min-games', '3', '--chunk-frames', '5', ...extra, FILE, second], {
        encoding: 'utf8',
        env: { ...process.env, PROGRESS_S: '60' },
      });
    const r = build();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(fs.existsSync(`${db}.tmp`)).toBe(false);

    const both = referenceCount(TEXT + text2, 30);
    const rows = referenceRows(both.counts, 3);
    const x = openExplorerDb(db);
    try {
      expect(x.meta).toMatchObject({ games: String(both.games), games_counted: String(both.kept), plies: String(both.plies), min_games: '3', max_ply: '30', format: '1' });
      expect(JSON.parse(x.meta.sources!).map((s: { file: string }) => s.file)).toEqual(['games.pgn.zst', 'second.pgn.zst']);
      expect(Number(x.meta.rows)).toBe(rows.size);
      for (const [k, ms] of rows) {
        const [key, b] = k.split('|');
        const res = x.lookup(`${key} 0 1`, Number(b) as ExplorerBucket);
        expect(res.games).toBe([...ms.values()].reduce((s, c) => s + c[0] + c[1] + c[2], 0));
        expect(Object.fromEntries(res.moves.map((m) => [m.uci, [m.white, m.draws, m.black]]))).toEqual(Object.fromEntries(ms));
        for (let i = 1; i < res.moves.length; i++) expect(res.moves[i - 1]!.games).toBeGreaterThanOrEqual(res.moves[i]!.games);
      }
      // a position below min games, and one never seen
      const rare = [...both.counts].find(([k, ms]) => !rows.has(k) && [...ms.values()].length);
      if (rare) expect(x.lookup(`${rare[0].split('|')[0]} 0 1`, Number(rare[0].split('|')[1]) as ExplorerBucket).games).toBe(0);
      expect(x.lookup('8/8/8/8/8/8/8/K6k w - - 0 1', 1600)).toEqual({ fen: '8/8/8/8/8/8/8/K6k w - - 0 1', bucket: 1600, games: 0, moves: [] });
      expect(x.lookup(`${explorerKey('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')} 5 9`, 1600).games).toBeGreaterThan(0);
    } finally {
      x.close();
    }

    // --keep-tmp, then again with another min games: the counts are reused
    expect(build('--keep-tmp').status).toBe(0);
    const again = spawnSync(process.execPath, ['--no-warnings', path.resolve(import.meta.dirname, '..', 'src', 'build.ts'), '--out', db, '--min-games', '1', '--chunk-frames', '5', '--mem', '700', FILE, second], { encoding: 'utf8' });
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toMatch(/resuming build/);
    expect(again.stdout).not.toMatch(/count: \d+ of/);
    const y = openExplorerDb(db);
    expect(Number(y.meta.rows)).toBe(referenceRows(both.counts, 1).size);
    y.close();
  }, 120_000);
});
