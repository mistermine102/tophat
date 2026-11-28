// (Explorer) What human players played in a position: Lichess rated games, counted per rating bucket.
// The contract between the client and the explorer service (explorer/src/serve.ts behind the site; the dev server's
// route in dev), both answering from the database explorer/src/build.ts makes of the Lichess dumps.
// No imports: plain Node (explorer/, type stripping) loads this file too.

/** Lichess' rating buckets: each runs from its value to the next one (0 = under 1000, 2500 = 2500 and up). */
export const EXPLORER_BUCKETS = [0, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500] as const;
export type ExplorerBucket = (typeof EXPLORER_BUCKETS)[number];

/** The bucket a rating falls in. */
export function explorerBucket(rating: number): ExplorerBucket {
  let b: ExplorerBucket = 0;
  for (const v of EXPLORER_BUCKETS) if (rating >= v) b = v;
  return b;
}

/** "1600–1799", "Under 1000", "2500+". */
export function explorerBucketLabel(b: ExplorerBucket): string {
  const i = EXPLORER_BUCKETS.indexOf(b);
  if (i === 0) return `Under ${EXPLORER_BUCKETS[1]}`;
  const next = EXPLORER_BUCKETS[i + 1];
  return next === undefined ? `${b}+` : `${b}–${next - 1}`;
}

/**
 * The key a position is stored under: the FEN's board, side to move, castling and en passant fields (no move
 * counters, so transpositions meet). FENs written by chessops on both sides, so the en passant field agrees.
 */
export function explorerKey(fen: string): string {
  return fen.trim().split(/\s+/).slice(0, 4).join(' ');
}

/** One move played in the position: how many games, and how they ended (White's wins, draws, Black's wins). */
export interface ExplorerMove { uci: string; games: number; white: number; draws: number; black: number }

/**
 * GET /api/explorer?fen=<FEN>&bucket=<bucket>: the moves played in `fen` by players in `bucket`, most played first.
 * `games` = 0 and no moves when the position isn't in the data (or not often enough to be kept).
 */
export interface ExplorerResult { fen: string; bucket: ExplorerBucket; games: number; moves: ExplorerMove[] }
