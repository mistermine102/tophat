#!/usr/bin/env node
// (Explorer) Builds the explorer database from Lichess' monthly dumps (database.lichess.org, CC0): for every position
// in the first MAX_PLY plies of rated blitz / rapid / classical games, per rating bucket, the moves played there and
// how those games ended. Several files (months) add up. See explorer/README.md.
//
//   node explorer/src/build.ts [options] lichess_db_standard_rated_2026-10.pgn.zst [more.pgn.zst …]
//     --out FILE        the database (env EXPLORER_DB; default data/explorer/explorer.db)
//     --tmp DIR         run files and the manifest (env TMP_DIR; default <out>.tmp/); needs the most disk
//     --workers N       count workers (env WORKERS; default: one per CPU)
//     --mem MB          memory budget for the whole process (env MEM_MB; default 2048)
//     --min-games N     keep a position in a bucket when reached at least N times there (env MIN_GAMES; default 5)
//     --max-ply N       plies counted per game (env MAX_PLY; default 30)
//     --fresh           throw away an unfinished build in the temp dir instead of resuming it
//     --keep-tmp        keep the run files afterwards (to rebuild with another --min-games quickly)
//
// Two phases. Count: workers decompress and parse chunks of the files in parallel, counting into fixed-size tables
// (table.ts); a full table is written to a run file split into 256 partitions. Merge: one partition at a time is
// summed, thresholded and written to SQLite. Peak memory follows --mem; disk: the run files (see explorer/README.md).
// Interrupted? Run the same command again: committed chunks and merged partitions are not done again.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { Worker } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { EXPLORER_BUCKETS } from '@chess-coach/shared/explorer';
import { FORMAT, SCHEMA } from './db.ts';
import { mergePartition, mergeSlots, PARTITION_ORDER } from './merge.ts';
import type { GameStats } from './pgn.ts';
import { CountTable, PARTITIONS, RunFile, SLOT_BYTES } from './table.ts';
import type { ChunkJob, FromWorker, RunInfo, ToWorker, WorkerInit } from './worker.ts';
import { indexFrames, type FrameIndex } from './zstd.ts';

const MB = 1 << 20;
/** Memory outside the count tables: the main thread, and per worker (frame buffers, text, chessops, V8). */
const MAIN_MB = 200;
const WORKER_MB = 150;

const repo = path.resolve(import.meta.dirname, '..', '..');
const { values: opt, positionals: inputs } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string' },
    tmp: { type: 'string' },
    workers: { type: 'string' },
    mem: { type: 'string' },
    'min-games': { type: 'string' },
    'max-ply': { type: 'string' },
    'chunk-frames': { type: 'string' },
    fresh: { type: 'boolean', default: false },
    'keep-tmp': { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});
if (opt.help || !inputs.length) {
  console.error('usage: node explorer/src/build.ts [--out db] [--tmp dir] [--workers N] [--mem MB] [--min-games N] [--max-ply N] [--fresh] [--keep-tmp] <file.pgn.zst>…');
  process.exit(inputs.length || opt.help ? 0 : 1);
}

function int(name: string, v: string | undefined, def: number, min = 1): number {
  if (v === undefined || v === '') return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min) throw new Error(`${name}: expected an integer >= ${min}, got "${v}"`);
  return n;
}
const env = process.env;
const out = path.resolve(opt.out ?? env.EXPLORER_DB ?? path.join(repo, 'data', 'explorer', 'explorer.db'));
const tmpDir = path.resolve(opt.tmp ?? env.TMP_DIR ?? `${out}.tmp`);
const minGames = int('min-games', opt['min-games'] ?? env.MIN_GAMES, 5);
const maxPly = int('max-ply', opt['max-ply'] ?? env.MAX_PLY, 30);
const memMb = int('mem', opt.mem ?? env.MEM_MB, 2048, 256);
const chunkFrames = int('chunk-frames', opt['chunk-frames'] ?? env.CHUNK_FRAMES, 4);
let workers = int('workers', opt.workers ?? env.WORKERS, os.availableParallelism());

const t0 = Date.now();
const elapsed = () => fmtTime((Date.now() - t0) / 1000);
const log = (s: string) => console.log(`[explorer ${elapsed()}] ${s}`);
let peakRss = 0;
const sampleRss = () => (peakRss = Math.max(peakRss, process.memoryUsage.rss()));
const rssTimer = setInterval(sampleRss, 1000);
rssTimer.unref();

// ---- memory plan -------------------------------------------------------------------------------------------------
let tableMb = Math.floor((memMb - MAIN_MB) / workers) - WORKER_MB;
while (tableMb < 64 && workers > 1) tableMb = Math.floor((memMb - MAIN_MB) / --workers) - WORKER_MB;
if (tableMb < 16) throw new Error(`--mem ${memMb} MB is too little (at least ${MAIN_MB + WORKER_MB + 16} MB)`);
const mergeMb = memMb - MAIN_MB - 64;

// ---- inputs and the manifest -------------------------------------------------------------------------------------
interface Input { path: string; size: number; mtimeMs: number; frames: number; truncated: boolean }
interface Manifest {
  version: 1;
  id: string;
  created: string;
  maxPly: number;
  chunkFrames: number;
  inputs: Input[];
  /** Committed chunks: their counts are all in `runs`. */
  chunks: Record<string, GameStats>;
  runs: RunInfo[];
}

const indexes: FrameIndex[] = [];
const files: Input[] = [];
for (const f of inputs) {
  const p = path.resolve(f);
  const st = fs.statSync(p);
  const ix = indexFrames(p);
  if (!ix.offsets.length) throw new Error(`${p}: no complete zstd frame`);
  indexes.push(ix);
  files.push({ path: p, size: st.size, mtimeMs: st.mtimeMs, frames: ix.offsets.length, truncated: ix.truncated });
  log(`${path.basename(p)}: ${fmtBytes(st.size)}, ${ix.offsets.length} frames${ix.truncated ? ' (cut off at the end: the last frame is left out)' : ''}`);
}

const manifestPath = path.join(tmpDir, 'manifest.json');
if (opt.fresh) fs.rmSync(tmpDir, { recursive: true, force: true });
fs.mkdirSync(tmpDir, { recursive: true });
let manifest: Manifest;
if (fs.existsSync(manifestPath)) {
  manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Manifest;
  const same =
    manifest.version === 1 &&
    manifest.maxPly === maxPly &&
    manifest.chunkFrames === chunkFrames &&
    JSON.stringify(manifest.inputs.map((i) => [i.path, i.size, i.mtimeMs])) === JSON.stringify(files.map((i) => [i.path, i.size, i.mtimeMs]));
  if (!same) throw new Error(`${tmpDir} holds an unfinished build of other inputs or settings: run with --fresh to discard it, or use another --tmp`);
  log(`resuming build ${manifest.id}: ${Object.keys(manifest.chunks).length} chunks counted, ${manifest.runs.length} run files`);
} else {
  manifest = { version: 1, id: crypto.randomUUID(), created: new Date().toISOString(), maxPly, chunkFrames, inputs: files, chunks: {}, runs: [] };
  saveManifest();
}
function saveManifest() {
  fs.writeFileSync(`${manifestPath}.tmp`, JSON.stringify(manifest));
  fs.renameSync(`${manifestPath}.tmp`, manifestPath);
}
// leftovers of an interrupted run: half-written files and runs whose chunks were never committed
const keepFiles = new Set(['manifest.json', ...manifest.runs.map((r) => r.name)]);
for (const n of fs.readdirSync(tmpDir)) if (!keepFiles.has(n)) fs.rmSync(path.join(tmpDir, n), { force: true });

const jobs: (ChunkJob & { bytes: number })[] = [];
files.forEach((f, fi) => {
  const ix = indexes[fi]!;
  for (let first = 0; first < f.frames; first += chunkFrames) {
    const key = `${fi}:${first}`;
    if (manifest.chunks[key]) continue;
    const end = Math.min(first + chunkFrames, f.frames);
    let bytes = 0;
    for (let i = first; i < end; i++) bytes += ix.sizes[i]!;
    jobs.push({ key, file: fi, first, end, bytes });
  }
});
const totalChunks = files.reduce((s, f) => s + Math.ceil(f.frames / chunkFrames), 0);

// ---- count -------------------------------------------------------------------------------------------------------
if (jobs.length) await count();

async function count() {
  const n = Math.min(workers, jobs.length);
  log(`count: ${jobs.length} of ${totalChunks} chunks to do, ${n} workers × ${tableMb} MB tables (${fmtCount(Math.floor((tableMb * MB) / SLOT_BYTES))} slots each), max ply ${maxPly}`);
  const session = Date.now().toString(36);
  const queue = [...jobs];
  const todoBytes = jobs.reduce((s, j) => s + j.bytes, 0);
  const sizes = new Map(jobs.map((j) => [j.key, j.bytes]));
  const live = { games: 0, kept: 0, plies: 0, bytes: 0, chunks: 0 };
  const tStart = Date.now();
  const progress = setInterval(() => {
    sampleRss();
    const s = (Date.now() - tStart) / 1000;
    const runBytes = manifest.runs.reduce((a, r) => a + r.bytes, 0);
    const eta = live.bytes ? ((todoBytes - live.bytes) / live.bytes) * s : NaN;
    log(
      `count: ${Object.keys(manifest.chunks).length}/${totalChunks} chunks committed, ${live.chunks}/${jobs.length} counted this run (${((100 * live.bytes) / todoBytes).toFixed(1)}%), ` +
        `${fmtCount(live.kept)} games kept of ${fmtCount(live.games)}, ${fmtCount(live.games / s)} games/s, runs ${manifest.runs.length} (${fmtBytes(runBytes)}), rss ${fmtBytes(process.memoryUsage.rss())}, ETA ${fmtTime(eta)}`,
    );
  }, Number(env.PROGRESS_S ?? 10) * 1000);
  try {
    await new Promise<void>((resolve, reject) => {
      let running = n;
      const pool: Worker[] = [];
      const finished = new Set<number>();
      const fail = (e: unknown) => {
        for (const w of pool) void w.terminate();
        reject(e instanceof Error ? e : new Error(String(e)));
      };
      for (let id = 0; id < n; id++) {
        const init: WorkerInit = {
          id,
          session,
          files: files.map((f, i) => ({ path: f.path, offsets: indexes[i]!.offsets, sizes: indexes[i]!.sizes })),
          maxPly,
          tableBytes: tableMb * MB,
          tmpDir,
        };
        const w = new Worker(new URL('./worker.ts', import.meta.url), { workerData: init });
        pool.push(w);
        w.on('error', (e) => fail(new Error(`count worker ${id}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`)));
        w.on('exit', (code) => {
          if (!finished.has(id)) fail(new Error(`count worker ${id} exited (code ${code}) before finishing`));
        });
        w.on('message', (m: FromWorker) => {
          if (m.type === 'next') {
            const job = queue.shift();
            w.postMessage((job ? { type: 'chunk', job } : { type: 'finish' }) satisfies ToWorker);
          } else if (m.type === 'counted') {
            live.games += m.stats.games;
            live.kept += m.stats.kept;
            live.plies += m.stats.plies;
            live.bytes += sizes.get(m.key) ?? 0;
            live.chunks++;
          } else if (m.type === 'commit') {
            manifest.runs.push(...m.runs);
            for (const c of m.chunks) manifest.chunks[c.key] = c.stats;
            saveManifest();
          } else if (m.type === 'finished') {
            finished.add(id);
            if (--running === 0) resolve();
          }
        });
      }
    });
  } finally {
    clearInterval(progress);
  }
  const s = (Date.now() - tStart) / 1000;
  const runBytes = manifest.runs.reduce((a, r) => a + r.bytes, 0);
  log(`count done: ${fmtCount(live.kept)} games kept of ${fmtCount(live.games)} in ${fmtTime(s)} (${fmtCount(live.games / s)} games/s), ${fmtCount(live.plies)} plies, ${manifest.runs.length} run files, ${fmtBytes(runBytes)}`);
}
if (Object.keys(manifest.chunks).length !== totalChunks) throw new Error('count: not every chunk was committed');

// ---- merge -------------------------------------------------------------------------------------------------------
const totals = Object.values(manifest.chunks).reduce((a, c) => ({ games: a.games + c.games, kept: a.kept + c.kept, plies: a.plies + c.plies }), { games: 0, kept: 0, plies: 0 });
const partial = `${out}.partial`;
fs.mkdirSync(path.dirname(out), { recursive: true });
let db = new DatabaseSync(partial);
const getMeta = (name: string) => (db.prepare('SELECT value FROM meta WHERE name = ?').get(name) as { value: string } | undefined)?.value;
db.exec(SCHEMA);
if (getMeta('build_id') !== manifest.id || getMeta('min_games') !== String(minGames)) {
  db.close();
  fs.rmSync(partial, { force: true });
  for (const x of ['-wal', '-shm', '-journal']) fs.rmSync(partial + x, { force: true });
  db = new DatabaseSync(partial);
  db.exec(SCHEMA);
}
db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA cache_size = -65536;');
const setMeta = db.prepare('INSERT OR REPLACE INTO meta (name, value) VALUES (?, ?)');
setMeta.run('build_id', manifest.id);
setMeta.run('min_games', String(minGames));
const insert = db.prepare('INSERT INTO positions (key, data) VALUES (?, ?)');
const next = Number(getMeta('merge_next') ?? 0);
const acc = { positions: Number(getMeta('positions') ?? 0), rows: Number(getMeta('rows') ?? 0), moves: Number(getMeta('moves') ?? 0) };
const runFiles = manifest.runs.map((r) => new RunFile(path.join(tmpDir, r.name)));
if (next) log(`merge: resuming at partition ${next}/${PARTITIONS}`);
const table = new CountTable(Math.min(Math.floor((mergeMb * MB) / SLOT_BYTES), mergeSlots(runFiles)));
log(`merge: ${runFiles.length} run files, ${fmtBytes(table.allocated * SLOT_BYTES)} table (${fmtCount(table.allocated)} slots), min games ${minGames}`);
const tMerge = Date.now();
let lastLog = Date.now();
let entries = 0;
let multiPass = 0;
for (let idx = next; idx < PARTITIONS; idx++) {
  db.exec('BEGIN');
  const st = mergePartition(runFiles, PARTITION_ORDER[idx]!, table, minGames, (key, blob) => insert.run(key, blob));
  acc.positions += st.positions;
  acc.rows += st.rows;
  acc.moves += st.moves;
  entries += st.entries;
  if (st.passes > 1) multiPass++;
  setMeta.run('merge_next', String(idx + 1));
  setMeta.run('positions', String(acc.positions));
  setMeta.run('rows', String(acc.rows));
  setMeta.run('moves', String(acc.moves));
  db.exec('COMMIT');
  sampleRss();
  if (Date.now() - lastLog > Number(env.PROGRESS_S ?? 10) * 1000 || idx === PARTITIONS - 1) {
    lastLog = Date.now();
    const s = (Date.now() - tMerge) / 1000;
    const done = idx + 1 - next;
    log(`merge: ${idx + 1}/${PARTITIONS} partitions, ${fmtCount(acc.positions)} positions, ${fmtCount(acc.rows)} position×bucket rows, rss ${fmtBytes(process.memoryUsage.rss())}, ETA ${fmtTime(((PARTITIONS - idx - 1) / done) * s)}`);
  }
}
const meta: Record<string, string> = {
  format: FORMAT,
  hash: 'fnv1a64(explorerKey(fen)) as signed int64',
  buckets: EXPLORER_BUCKETS.join(','),
  sources: JSON.stringify(files.map((f) => ({ file: path.basename(f.path), bytes: f.size, frames: f.frames, truncated: f.truncated }))),
  games: String(totals.games),
  games_counted: String(totals.kept),
  plies: String(totals.plies),
  min_games: String(minGames),
  max_ply: String(maxPly),
  speeds: 'Blitz,Rapid,Classical',
  built: new Date().toISOString(),
};
for (const [k, v] of Object.entries(meta)) setMeta.run(k, v);
db.prepare('DELETE FROM meta WHERE name = ?').run('merge_next');
db.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE;');
db.close();
fs.renameSync(partial, out);
if (!opt['keep-tmp']) fs.rmSync(tmpDir, { recursive: true, force: true });
sampleRss();
const maxRss = Math.max(peakRss, process.resourceUsage().maxRSS * 1024);
log(
  `done: ${out} (${fmtBytes(fs.statSync(out).size)}): ${fmtCount(totals.kept)} games counted of ${fmtCount(totals.games)}, ${fmtCount(acc.positions)} positions, ` +
    `${fmtCount(acc.rows)} position×bucket rows, ${fmtCount(acc.moves)} moves; merged ${fmtCount(entries)} entries${multiPass ? ` (${multiPass} partitions in several passes)` : ''}; peak rss ${fmtBytes(maxRss)}`,
);

function fmtBytes(n: number): string {
  return n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${(n / 1e6).toFixed(1)} MB`;
}
function fmtCount(n: number): string {
  return n >= 1e9 ? `${(n / 1e9).toFixed(2)}G` : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e4 ? `${(n / 1e3).toFixed(1)}k` : String(Math.round(n));
}
function fmtTime(s: number): string {
  if (!Number.isFinite(s)) return '?';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h${String(m).padStart(2, '0')}m` : m ? `${m}m${String(Math.floor(s % 60)).padStart(2, '0')}s` : `${s.toFixed(1)}s`;
}
