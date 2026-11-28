// A count worker (build.ts starts one per CPU): asks for chunks, counts them into its table, writes the table to a
// run file when it fills up. Commit protocol (what makes a build resumable): a chunk is reported done ("commit") only
// together with every run holding its counts, and only when the table is empty again, so the manifest never lists a
// chunk whose counts are partly in memory, nor a run holding counts of a chunk it doesn't list. A run written in the
// middle of a chunk waits for the next commit; after a crash, runs not in the manifest are deleted.
import fs from 'node:fs';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { countChunk, fileFrames } from './chunk.ts';
import type { GameStats } from './pgn.ts';
import { CountTable, writeRun } from './table.ts';

export interface WorkerInit {
  id: number;
  session: string;
  files: { path: string; offsets: number[]; sizes: number[] }[];
  maxPly: number;
  tableBytes: number;
  tmpDir: string;
}
export interface ChunkJob { key: string; file: number; first: number; end: number }
export interface RunInfo { name: string; records: number; bytes: number }
export type ToWorker = { type: 'chunk'; job: ChunkJob } | { type: 'finish' };
export type FromWorker =
  | { type: 'next' }
  | { type: 'counted'; key: string; stats: GameStats }
  | { type: 'commit'; runs: RunInfo[]; chunks: { key: string; stats: GameStats }[] }
  | { type: 'finished' };

const init = workerData as WorkerInit;
const port = parentPort!;
const send = (m: FromWorker) => port.postMessage(m);
const table = CountTable.forBytes(init.tableBytes);
const fds = init.files.map((f) => fs.openSync(f.path, 'r'));

let seq = 0;
let runs: RunInfo[] = [];
let done: { key: string; stats: GameStats }[] = [];
let growth = 0; // most entries one chunk added

function flush() {
  if (!table.size) return;
  const name = `run-${init.session}-${init.id}-${seq++}.bin`;
  const r = writeRun(table, path.join(init.tmpDir, name));
  runs.push({ name, ...r });
  table.clear();
}

function commit() {
  flush();
  if (runs.length || done.length) send({ type: 'commit', runs, chunks: done });
  runs = [];
  done = [];
}

const sink = (hi: number, lo: number, tag: number, res: number) => {
  table.add(hi, lo, tag, res);
  if (table.full) flush();
};

port.on('message', (m: ToWorker) => {
  if (m.type === 'finish') {
    commit();
    for (const fd of fds) fs.closeSync(fd);
    send({ type: 'finished' });
    port.close(); // nothing left: the thread exits (code 0)
    return;
  }
  const { job } = m;
  const f = init.files[job.file]!;
  const fd = fds[job.file]!;
  const frames = fileFrames(
    (buf, offset) => {
      let got = 0;
      while (got < buf.length) {
        const n = fs.readSync(fd, buf, got, buf.length - got, offset + got);
        if (n <= 0) throw new Error(`${f.path}: short read at ${offset}`);
        got += n;
      }
    },
    f.offsets,
    f.sizes,
  );
  const before = table.size;
  const flushesBefore = seq;
  const stats = countChunk(frames, { first: job.first, end: job.end }, init.maxPly, sink);
  if (seq === flushesBefore) growth = Math.max(growth, table.size - before);
  done.push({ key: job.key, stats });
  send({ type: 'counted', key: job.key, stats });
  // room for another chunk like the biggest so far? else write the table out now, between chunks
  if (table.size + growth > table.limit) commit();
  send({ type: 'next' });
});

send({ type: 'next' });
