// Reading the games of a Lichess dump: which games count and the moves they played. Same rules as the first
// prototype (scripts/explorer-sample.mjs, commit eac9cf3): rated blitz, rapid and classical games with both ratings,
// a result and moves; the bucket is the average of the two ratings; the first MAX_PLY plies are counted, up to the
// first move that doesn't parse. New: games from a set-up position (a FEN header) are left out.
import { pawnAttacks } from 'chessops/attacks';
import { Chess } from 'chessops/chess';
import { makeCastlingFen } from 'chessops/fen';
import { parseSan } from 'chessops/san';
import type { NormalMove } from 'chessops/types';
import { opposite } from 'chessops/util';
import { EXPLORER_BUCKETS } from '@chess-coach/shared/explorer';
import { makeTag } from './table.ts';

const SPEEDS = new Set(['Blitz', 'Rapid', 'Classical']);
const RESULTS: Record<string, number> = { '1-0': 0, '1/2-1/2': 1, '0-1': 2 };
const HEADER_RE = /^\[(\w+) "(.*)"\]$/;
const NEEDED = new Set(['Event', 'WhiteElo', 'BlackElo', 'Result', 'FEN']);

export function bucketIndex(rating: number): number {
  let b = 0;
  for (let i = 0; i < EXPLORER_BUCKETS.length; i++) if (rating >= EXPLORER_BUCKETS[i]!) b = i;
  return b;
}

/**
 * The SAN moves of a movetext line (comments, move numbers and the result taken out, "?!" etc. stripped), at most
 * `maxPly`. The prototype's regular expressions (sanMovesRegex), as a scanner that stops after `maxPly` moves.
 */
export function sanMoves(movetext: string, maxPly: number): string[] {
  const out: string[] = [];
  const n = movetext.length;
  let i = 0;
  while (i < n && out.length < maxPly) {
    const c = movetext.charCodeAt(i);
    if (c === 123 /* { */) {
      const j = movetext.indexOf('}', i + 1);
      if (j < 0) {
        // an unclosed comment (a cut-off line): its tokens as the prototype read them; not moves, the game stops there
        out.push(...sanMovesRegex(movetext.slice(i), maxPly - out.length));
        break;
      }
      i = j + 1;
      continue;
    }
    if (c === 32 || c === 9 || c === 10 || c === 13) {
      i++;
      continue;
    }
    let j = i;
    for (; j < n; j++) {
      const d = movetext.charCodeAt(j);
      if (d === 32 || d === 9 || d === 10 || d === 13 || d === 123) break;
    }
    let t = movetext.slice(i, j);
    i = j;
    if (t.charCodeAt(0) <= 57 && t.indexOf('.') >= 0) t = t.replace(/\d+\.(\.\.)?/g, '');
    if (!t || t === '1-0' || t === '0-1' || t === '1/2-1/2' || t === '*') continue;
    const last = t.charCodeAt(t.length - 1);
    out.push(last === 33 || last === 63 ? t.replace(/[?!]+$/, '') : t);
  }
  return out;
}

/** The prototype's way (scripts/explorer-sample.mjs): the reference sanMoves is tested against. */
export function sanMovesRegex(movetext: string, maxPly: number): string[] {
  return movetext
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/\d+\.(\.\.)?/g, ' ')
    .split(/\s+/)
    .filter((t) => t && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(t))
    .slice(0, maxPly)
    .map((t) => t.replace(/[?!]+$/, ''));
}

export interface GameStats { games: number; kept: number; plies: number }

/** Called for each counted ply: the position's hash, the tag (bucket + move) and the game's result. */
export type PlySink = (hi: number, lo: number, tag: number, result: number) => void;

const PROMO: Record<string, number> = { knight: 1, bishop: 2, rook: 3, queen: 4, king: 5 };
/**
 * A chessops move's 2-byte code (shared/explorerCodec.ts), castling as king-to-square (e1g1, the app's convention;
 * chessops plays it as king-to-rook, e1h1).
 */
export function moveCode(pos: Chess, m: NormalMove): number {
  let to = m.to;
  if (pos.board.king.has(m.from) && pos.board[pos.turn].has(to)) to = (m.from & 56) | (to > m.from ? 6 : 2);
  return m.from | (to << 6) | ((m.promotion ? PROMO[m.promotion]! : 0) << 12);
}

/** Header lines and movetext lines in, counted plies out. */
export class PgnCounter {
  readonly stats: GameStats = { games: 0, kept: 0, plies: 0 };
  private h: Record<string, string> = {};
  private readonly hash = new Uint32Array(2);

  private readonly maxPly: number;
  private readonly sink: PlySink;

  constructor(maxPly: number, sink: PlySink) {
    this.maxPly = maxPly;
    this.sink = sink;
  }

  line(line: string): void {
    if (line.charCodeAt(0) === 91 /* [ */) {
      const m = HEADER_RE.exec(line);
      if (m && NEEDED.has(m[1]!)) this.h[m[1]!] = m[2]!;
      return;
    }
    const h = this.h;
    if (line === '' || h.Event === undefined) return;
    this.stats.games++;
    this.h = {};
    const speed = /Rated (\w+)/.exec(h.Event)?.[1];
    const we = Number(h.WhiteElo);
    const be = Number(h.BlackElo);
    const res = h.Result === undefined ? undefined : RESULTS[h.Result];
    if (!speed || !SPEEDS.has(speed) || !we || !be || res === undefined || h.FEN !== undefined || !line.startsWith('1.')) return;
    this.stats.kept++;
    this.game(bucketIndex((we + be) / 2), res, line);
  }

  private game(bucket: number, res: number, movetext: string): void {
    const pos = Chess.default();
    const h = this.hash;
    for (const san of sanMoves(movetext, this.maxPly)) {
      const mv = parseSan(pos, san) as NormalMove | undefined;
      if (!mv) break;
      positionHash(pos, h);
      this.sink(h[0]!, h[1]!, makeTag(bucket, moveCode(pos, mv)), res);
      this.stats.plies++;
      pos.play(mv);
    }
  }
}

// ---- the position's key hash, straight from the board ----------------------------------------------------------
// = fnv1a64(explorerKey(makeFen(pos.toSetup()))) (shared/explorerCodec.ts), without building the FEN: a third of
// the count's time went into makeFen. test/pgn.test.ts checks the two agree on many games' positions.

const squares = new Uint8Array(64);
const fen = new Uint8Array(128);

function fill(bits: number, white: number, base: number, wc: number, bc: number): void {
  while (bits !== 0) {
    const b = bits & -bits;
    squares[base + 31 - Math.clz32(b)] = white & b ? wc : bc;
    bits ^= b;
  }
}

function fillRole(set: { lo: number; hi: number }, white: { lo: number; hi: number }, wc: number, bc: number): void {
  fill(set.lo, white.lo, 0, wc, bc);
  fill(set.hi, white.hi, 32, wc, bc);
}

/** The ep square as chessops' toSetup() gives it: only when an en passant capture is legal. */
function legalEp(pos: Chess): number | undefined {
  const ep = pos.epSquare;
  if (ep === undefined) return undefined;
  const ctx = pos.ctx();
  for (const c of pos.board.pieces(pos.turn, 'pawn').intersect(pawnAttacks(opposite(pos.turn), ep))) {
    if (pos.dests(c, ctx).has(ep)) return ep;
  }
  return undefined;
}

export function positionHash(pos: Chess, out: Uint32Array): void {
  const board = pos.board;
  const white = board.white;
  squares.fill(0);
  fillRole(board.pawn, white, 80, 112); // P p
  fillRole(board.knight, white, 78, 110); // N n
  fillRole(board.bishop, white, 66, 98); // B b
  fillRole(board.rook, white, 82, 114); // R r
  fillRole(board.queen, white, 81, 113); // Q q
  fillRole(board.king, white, 75, 107); // K k
  let n = 0;
  for (let rank = 7; rank >= 0; rank--) {
    let empty = 0;
    for (let sq = rank * 8, end = sq + 8; sq < end; sq++) {
      const c = squares[sq]!;
      if (c === 0) empty++;
      else {
        if (empty) fen[n++] = 48 + empty;
        empty = 0;
        fen[n++] = c;
      }
    }
    if (empty) fen[n++] = 48 + empty;
    if (rank) fen[n++] = 47; // /
  }
  fen[n++] = 32;
  fen[n++] = pos.turn === 'white' ? 119 : 98;
  fen[n++] = 32;
  const rights = pos.castles.castlingRights;
  if (rights.isEmpty()) fen[n++] = 45; // -
  else {
    const s = makeCastlingFen(board, rights);
    for (let i = 0; i < s.length; i++) fen[n++] = s.charCodeAt(i);
  }
  fen[n++] = 32;
  const ep = legalEp(pos);
  if (ep === undefined) fen[n++] = 45;
  else {
    fen[n++] = 97 + (ep & 7);
    fen[n++] = 49 + (ep >> 3);
  }
  // FNV-1a 64, as shared/explorerCodec.ts fnv1a64
  let hi = 0xcbf29ce4;
  let lo = 0x84222325;
  for (let i = 0; i < n; i++) {
    lo = (lo ^ fen[i]!) >>> 0;
    const t0 = (lo & 0xffff) * 0x1b3;
    const t1 = (lo >>> 16) * 0x1b3 + (t0 >>> 16);
    const nlo = (((t1 & 0xffff) << 16) | (t0 & 0xffff)) >>> 0;
    hi = (Math.imul(hi, 0x1b3) + (t1 >>> 16) + (lo << 8)) >>> 0;
    lo = nlo;
  }
  out[0] = hi;
  out[1] = lo;
}
