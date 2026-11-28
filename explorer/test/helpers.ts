// Test fixtures: Lichess-dump-like PGN text made from the bench games' main lines, the pzstd framing of the real
// dumps, and a naive reference count (makeFen, the prototype's parsing) to check the builder against.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { Chess } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { parsePgn, startingPosition } from 'chessops/pgn';
import { parseSan } from 'chessops/san';
import { makeSan } from 'chessops/san';
import { makeUci } from 'chessops/util';
import { EXPLORER_BUCKETS, explorerKey } from '@chess-coach/shared/explorer';
import { sanMovesRegex } from '../src/pgn.ts';

const GAMES_DIR = path.resolve(import.meta.dirname, '..', '..', 'bench', 'games', 'lichess');

/** The SAN main lines of the bench's Lichess games. */
export function benchLines(): string[][] {
  return fs
    .readdirSync(GAMES_DIR)
    .filter((f) => f.endsWith('.pgn'))
    .sort()
    .map((f) => {
      const game = parsePgn(fs.readFileSync(path.join(GAMES_DIR, f), 'utf8'))[0]!;
      const pos = startingPosition(game.headers).unwrap();
      const sans: string[] = [];
      for (const node of game.moves.mainline()) {
        const mv = parseSan(pos, node.san);
        if (!mv) break;
        sans.push(makeSan(pos, mv));
        pos.play(mv);
      }
      return sans;
    });
}

/** A small seeded RNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SPEEDS = ['Blitz', 'Rapid', 'Classical', 'Bullet', 'UltraBullet', 'Correspondence'];
const RESULTS = ['1-0', '0-1', '1/2-1/2', '*'];

/** `n` games in the dumps' format: mostly counted ones, some of each kind that isn't counted. */
export function dumpText(n: number, seed = 1): string {
  const lines = benchLines();
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!;
  let out = '';
  for (let g = 0; g < n; g++) {
    const sans = pick(lines).slice(0, 4 + Math.floor(r() * 60));
    const speed = r() < 0.8 ? pick(SPEEDS.slice(0, 3)) : pick(SPEEDS);
    const result = r() < 0.95 ? pick(RESULTS.slice(0, 3)) : '*';
    const elo = () => (r() < 0.03 ? '?' : String(600 + Math.floor(r() * 2400)));
    const tournament = r() < 0.2;
    out += `[Event "Rated ${speed} ${tournament ? 'tournament https://lichess.org/tournament/x' : 'game'}"]\n`;
    out += `[Site "https://lichess.org/${g}"]\n[White "w${g}"]\n[Black "b${g}"]\n[Result "${result}"]\n`;
    out += `[WhiteElo "${elo()}"]\n[BlackElo "${elo()}"]\n`;
    if (r() < 0.02) out += `[FEN "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"]\n[SetUp "1"]\n`;
    out += `[TimeControl "300+0"]\n[Termination "Normal"]\n\n`;
    let mt = '';
    sans.forEach((san, i) => {
      const mark = r() < 0.03 ? pick(['?', '!', '?!', '!!', '??']) : '';
      const clk = r() < 0.7 ? ` { [%clk 0:0${Math.floor(r() * 10)}:${String(Math.floor(r() * 60)).padStart(2, '0')}] }` : '';
      mt += i % 2 === 0 ? `${i / 2 + 1}. ${san}${mark}${clk} ` : `${(i - 1) / 2 + 1}... ${san}${mark}${clk} `;
    });
    out += r() < 0.01 ? `${result}\n\n` : `${mt}${result}\n\n`; // a few games without moves
  }
  return out;
}

/** The text as Lichess' files are: pzstd frames of `frameBytes` text each, a skippable frame with its size before each. */
export function pzstd(text: string, frameBytes: number): Buffer {
  const src = Buffer.from(text, 'latin1');
  const parts: Buffer[] = [];
  for (let p = 0; p < src.length; p += frameBytes) {
    const frame = zlib.zstdCompressSync(src.subarray(p, p + frameBytes));
    const hint = Buffer.alloc(12);
    hint.writeUInt32LE(0x184d2a50, 0);
    hint.writeUInt32LE(4, 4);
    hint.writeUInt32LE(frame.length, 8);
    parts.push(hint, frame);
  }
  return Buffer.concat(parts);
}

/** Reference counts: `${key}|${bucket value}` → uci → [white, draws, black], counted the slow, obvious way. */
export type RefCounts = Map<string, Map<string, [number, number, number]>>;

export function referenceCount(text: string, maxPly: number): { counts: RefCounts; games: number; kept: number; plies: number } {
  const counts: RefCounts = new Map();
  let games = 0, kept = 0, plies = 0;
  let h: Record<string, string> = {};
  for (const line of text.split('\n')) {
    if (line.startsWith('[')) {
      const m = /^\[(\w+) "(.*)"\]$/.exec(line);
      if (m) h[m[1]!] = m[2]!;
      continue;
    }
    if (line === '' || !h.Event) continue;
    games++;
    const speed = /Rated (\w+)/.exec(h.Event)?.[1];
    const we = Number(h.WhiteElo), be = Number(h.BlackElo);
    const res = ({ '1-0': 0, '1/2-1/2': 1, '0-1': 2 } as Record<string, number>)[h.Result!];
    const fen = h.FEN;
    h = {};
    if (!['Blitz', 'Rapid', 'Classical'].includes(speed!) || !we || !be || res === undefined || fen || !line.startsWith('1.')) continue;
    kept++;
    const avg = (we + be) / 2;
    const bucket = [...EXPLORER_BUCKETS].reverse().find((b) => avg >= b)!;
    const pos = Chess.default();
    for (const san of sanMovesRegex(line, maxPly)) {
      const mv = parseSan(pos, san);
      if (!mv) break;
      const k = `${explorerKey(makeFen(pos.toSetup()))}|${bucket}`;
      let uci = makeUci(mv);
      // castling as king-to-square
      const castle: Record<string, string> = { e1h1: 'e1g1', e1a1: 'e1c1', e8h8: 'e8g8', e8a8: 'e8c8' };
      if (pos.board.getRole((mv as { from: number }).from) === 'king' && castle[uci]) uci = castle[uci]!;
      let moves = counts.get(k);
      if (!moves) counts.set(k, (moves = new Map()));
      const c = moves.get(uci) ?? [0, 0, 0];
      c[res]!++;
      moves.set(uci, c);
      plies++;
      pos.play(mv);
    }
  }
  return { counts, games, kept, plies };
}

/** The reference rows that reach `minGames`. */
export function referenceRows(counts: RefCounts, minGames: number): RefCounts {
  return new Map([...counts].filter(([, ms]) => [...ms.values()].reduce((s, c) => s + c[0] + c[1] + c[2], 0) >= minGames));
}
