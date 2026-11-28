// (Explorer) What players played in the position on the board, next to the engine's top moves.
// The answer comes from the explorer service (shared/explorer.ts: Lichess rated games per rating bucket); this module
// picks the bucket for a game and merges the two lists for the "Moves here" panel.
import { explorerBucket, type ExplorerBucket, type ExplorerResult } from '@chess-coach/shared/explorer';
import { uciLineToSan } from './chess';

/**
 * A rating on the Lichess scale. chess.com ratings run lower than Lichess' (rough, from community comparisons:
 * about 300 points under 1500, 200 under 2000, 100 above); other sites' are taken as they are.
 */
export function lichessRating(rating: number, site: string | undefined): number {
  if (!/chess\.com/i.test(site ?? '')) return rating;
  return rating + (rating < 1500 ? 300 : rating < 2000 ? 200 : 100);
}

/** The bucket for a player of the game (their PGN rating, on the Lichess scale), or null without a rating. */
export function bucketForPlayer(headers: Record<string, string>, color: 'white' | 'black'): ExplorerBucket | null {
  const r = Number(color === 'white' ? headers.WhiteElo : headers.BlackElo);
  return r > 0 ? explorerBucket(lichessRating(r, headers.Site)) : null;
}

/** An engine top move as the list has it (TopMove, or the unscored fallback). */
export interface EngineMove { uci: string; san: string; score?: unknown }

/** One row of the merged list: an engine move (rank set) or a players' move outside the engine's list. */
export interface HumanRow {
  uci: string;
  san: string;
  /** 0-based index in the engine's list; null = not among the engine's top moves. */
  rank: number | null;
  /** Share of the games in the position (0..1); 0 when nobody played it. */
  share: number;
  games: number;
  /** Results of the games with this move, as shares (White wins, draws, Black wins); null without games. */
  wdl: [number, number, number] | null;
}

/** The players' moves in `fen`, most played first, with each one's engine rank (null when not in `top`). */
export function humanRows(fen: string, top: readonly EngineMove[], result: ExplorerResult): HumanRow[] {
  const rankOf = new Map(top.map((m, i) => [m.uci, i]));
  return result.moves.map((m) => ({
    uci: m.uci,
    san: top.find((t) => t.uci === m.uci)?.san ?? uciLineToSan(fen, [m.uci])[0] ?? m.uci,
    rank: rankOf.get(m.uci) ?? null,
    share: result.games ? m.games / result.games : 0,
    games: m.games,
    wdl: m.games ? [m.white / m.games, m.draws / m.games, m.black / m.games] : null,
  }));
}

/** The engine's moves with how often players chose each (0 when never), in the engine's order. */
export function engineWithShares(fen: string, top: readonly EngineMove[], result: ExplorerResult): HumanRow[] {
  const human = new Map(humanRows(fen, top, result).map((r) => [r.uci, r]));
  return top.map((m, i) => human.get(m.uci) ?? { uci: m.uci, san: m.san, rank: i, share: 0, games: 0, wdl: null });
}

/** "41%", "<1%", "0%". */
export function formatShare(share: number): string {
  if (share <= 0) return '0%';
  if (share < 0.01) return '<1%';
  return `${Math.round(share * 100)}%`;
}

/** "2,140 games", "1 game". */
export function formatGames(n: number): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? 'game' : 'games'}`;
}
