// (Explorer prototype) Count the moves played in rated Lichess games, per position and rating bucket, from a slice of
// a monthly database file (database.lichess.org, CC0), and write them as JSON for the dev-only /api/explorer route.
//
//   node scripts/explorer-sample.mjs <lichess_db_standard_rated_YYYY-MM.pgn.zst (or a slice)> [out.json]
//     env MAX_GAMES (default: all), MAX_PLY (30 = the first 15 moves), MIN_GAMES (5: a position is kept in a bucket
//     when it was reached at least this often there)
//
// A slice made with `curl -r 0-314572799` works: a frame cut off at the end is dropped. Lichess' files are in the
// seekable zstd format (skippable frames between the data frames), which Node's decoder rejects: they are skipped
// here. Blitz, rapid and classical only; the bucket is the average of the two ratings.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import readline from 'node:readline';
import { Readable } from 'node:stream';
import { Chess } from 'chessops/chess';
import { parseSan } from 'chessops/san';
import { makeFen } from 'chessops/fen';
import { makeUci } from 'chessops/util';

const [src, outArg] = process.argv.slice(2);
if (!src) { console.error('usage: node scripts/explorer-sample.mjs <file.pgn.zst> [out.json]'); process.exit(1); }
const out = outArg ?? path.join(import.meta.dirname, '..', 'data', 'explorer', 'sample.json');
const MAX_GAMES = Number(process.env.MAX_GAMES ?? Infinity);
const MAX_PLY = Number(process.env.MAX_PLY ?? 30);
const MIN_GAMES = Number(process.env.MIN_GAMES ?? 5);
const BUCKETS = [0, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500];
const NB = BUCKETS.length;
const SPEEDS = new Set(['Blitz', 'Rapid', 'Classical']);
const bucketIndex = (r) => { let b = 0; for (let i = 0; i < NB; i++) if (r >= BUCKETS[i]) b = i; return b; };

/** The data frames of a (possibly cut-off) zstd file, without skippable frames. */
function* dataFrames(buf) {
  let p = 0;
  while (p + 8 <= buf.length) {
    const magic = buf.readUInt32LE(p);
    if ((magic & 0xfffffff0) === 0x184d2a50) { p += 8 + buf.readUInt32LE(p + 4); continue; }
    if (magic !== 0xfd2fb528) throw new Error(`not a zstd frame at byte ${p}`);
    let q = p + 4;
    const fhd = buf[q++];
    const fcs = fhd >> 6, single = (fhd >> 5) & 1, checksum = (fhd >> 2) & 1, dict = fhd & 3;
    q += (single ? 0 : 1) + [0, 1, 2, 4][dict] + [single ? 1 : 0, 2, 4, 8][fcs];
    for (let last = 0; !last;) {
      if (q + 3 > buf.length) return;
      const h = buf[q] | (buf[q + 1] << 8) | (buf[q + 2] << 16);
      q += 3;
      last = h & 1;
      q += ((h >> 1) & 3) === 1 ? 1 : h >>> 3;
    }
    q += checksum ? 4 : 0;
    if (q > buf.length) return;
    yield buf.subarray(p, q);
    p = q;
  }
}

const input = Readable.from(dataFrames(fs.readFileSync(src))).pipe(zlib.createZstdDecompress());
const rl = readline.createInterface({ input, crlfDelay: Infinity });

/** key -> uci -> Int32Array(NB * 3): White wins / draws / Black wins per bucket */
const tree = new Map();
let games = 0, kept = 0;
let h = {};
const t0 = Date.now();
for await (const line of rl) {
  if (line.startsWith('[')) {
    const m = /^\[(\w+) "(.*)"\]$/.exec(line);
    if (m) h[m[1]] = m[2];
    continue;
  }
  if (line === '' || !h.Event) continue;
  games++;
  const speed = /Rated (\w+)/.exec(h.Event)?.[1];
  const we = Number(h.WhiteElo), be = Number(h.BlackElo);
  const res = { '1-0': 0, '1/2-1/2': 1, '0-1': 2 }[h.Result];
  h = {};
  if (!SPEEDS.has(speed) || !we || !be || res === undefined || !line.startsWith('1.')) continue;
  kept++;
  const b = bucketIndex((we + be) / 2);
  const sans = line.replace(/\{[^}]*\}/g, ' ').replace(/\d+\.(\.\.)?/g, ' ').split(/\s+/)
    .filter((t) => t && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(t)).slice(0, MAX_PLY);
  const pos = Chess.default();
  for (const san of sans) {
    const mv = parseSan(pos, san.replace(/[?!]+$/, ''));
    if (!mv) break;
    const key = makeFen(pos.toSetup()).split(' ').slice(0, 4).join(' ');
    let moves = tree.get(key);
    if (!moves) tree.set(key, (moves = new Map()));
    const uci = makeUci(mv);
    let c = moves.get(uci);
    if (!c) moves.set(uci, (c = new Int32Array(NB * 3)));
    c[b * 3 + res]++;
    pos.play(mv);
  }
  if (kept % 100000 === 0) process.stderr.write(`${kept} games, ${tree.size} positions, ${((Date.now() - t0) / 1000).toFixed(0)} s\n`);
  if (kept >= MAX_GAMES) break;
}
rl.close();
input.destroy();

// keep a position in a bucket when it was reached at least MIN_GAMES times there; all its moves
const positions = {};
let rows = 0, entries = 0;
for (const [key, moves] of tree) {
  for (let b = 0; b < NB; b++) {
    const list = [];
    let total = 0;
    for (const [uci, c] of moves) {
      const n = c[b * 3] + c[b * 3 + 1] + c[b * 3 + 2];
      if (n) { list.push([uci, c[b * 3], c[b * 3 + 1], c[b * 3 + 2]]); total += n; }
    }
    if (total < MIN_GAMES) continue;
    list.sort((x, y) => y[1] + y[2] + y[3] - (x[1] + x[2] + x[3]));
    (positions[key] ??= {})[BUCKETS[b]] = list;
    rows += list.length;
    entries++;
  }
}
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ version: 1, source: path.basename(src), games: kept, maxPly: MAX_PLY, minGames: MIN_GAMES, positions }));
console.log(`${kept} games (of ${games}) → ${Object.keys(positions).length} positions, ${entries} position×bucket entries, ${rows} moves → ${out} (${(fs.statSync(out).size / 1048576).toFixed(1)} MB) in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
