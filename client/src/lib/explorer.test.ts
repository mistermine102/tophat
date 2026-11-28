import type { ExplorerResult } from '@chess-coach/shared/explorer';
import { describe, expect, it } from 'vitest';
import { bucketForPlayer, engineWithShares, formatGames, formatShare, humanRows, lichessRating } from './explorer';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const RESULT: ExplorerResult = {
  fen: START,
  bucket: 1600,
  games: 100,
  moves: [
    { uci: 'e2e4', games: 50, white: 25, draws: 5, black: 20 },
    { uci: 'd2d4', games: 30, white: 15, draws: 5, black: 10 },
    { uci: 'b2b3', games: 20, white: 8, draws: 2, black: 10 },
  ],
};
const TOP = [
  { uci: 'd2d4', san: 'd4' },
  { uci: 'e2e4', san: 'e4' },
  { uci: 'g1f3', san: 'Nf3' },
];

describe('lichessRating', () => {
  it('raises chess.com ratings onto the Lichess scale', () => {
    expect(lichessRating(1200, 'Chess.com')).toBe(1500);
    expect(lichessRating(1700, 'https://www.chess.com/game/1')).toBe(1900);
    expect(lichessRating(2100, 'Chess.com')).toBe(2200);
  });
  it('keeps other sites as they are', () => {
    expect(lichessRating(1200, 'https://lichess.org/abc')).toBe(1200);
    expect(lichessRating(1200, undefined)).toBe(1200);
  });
});

describe('bucketForPlayer', () => {
  it("picks the bucket of the player's rating", () => {
    expect(bucketForPlayer({ WhiteElo: '1650', BlackElo: '1420', Site: 'lichess.org' }, 'white')).toBe(1600);
    expect(bucketForPlayer({ WhiteElo: '1650', BlackElo: '1420', Site: 'lichess.org' }, 'black')).toBe(1400);
    expect(bucketForPlayer({ BlackElo: '1250', Site: 'Chess.com' }, 'black')).toBe(1400);
  });
  it('is null without a rating', () => {
    expect(bucketForPlayer({}, 'white')).toBeNull();
    expect(bucketForPlayer({ WhiteElo: '?' }, 'white')).toBeNull();
  });
});

describe('humanRows', () => {
  it("lists the players' moves with their shares and engine ranks", () => {
    const rows = humanRows(START, TOP, RESULT);
    expect(rows.map((r) => [r.san, r.rank, r.share])).toEqual([
      ['e4', 1, 0.5],
      ['d4', 0, 0.3],
      ['b3', null, 0.2],
    ]);
    expect(rows[0]!.wdl).toEqual([0.5, 0.1, 0.4]);
  });
  it('gives the engine moves nobody played a 0 share', () => {
    const rows = engineWithShares(START, TOP, RESULT);
    expect(rows.map((r) => [r.san, r.share])).toEqual([
      ['d4', 0.3],
      ['e4', 0.5],
      ['Nf3', 0],
    ]);
  });
});

describe('formatShare / formatGames', () => {
  it('formats shares', () => {
    expect(formatShare(0.414)).toBe('41%');
    expect(formatShare(0.004)).toBe('<1%');
    expect(formatShare(0)).toBe('0%');
  });
  it('formats game counts', () => {
    expect(formatGames(1)).toBe('1 game');
    expect(formatGames(2140)).toBe('2,140 games');
  });
});
