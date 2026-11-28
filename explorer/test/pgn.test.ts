import { describe, expect, it } from 'vitest';
import { Chess } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { parseSan } from 'chessops/san';
import type { NormalMove } from 'chessops/types';
import { explorerKey } from '@chess-coach/shared/explorer';
import { decodeUci, fnv1a64 } from '@chess-coach/shared/explorerCodec';
import { bucketIndex, moveCode, PgnCounter, positionHash, sanMoves, sanMovesRegex } from '../src/pgn.ts';
import { tagBucket, tagCode } from '../src/table.ts';
import { benchLines, dumpText } from './helpers.ts';

const slowHash = (pos: Chess) => [...fnv1a64(explorerKey(makeFen(pos.toSetup())))];

describe('positionHash', () => {
  it('equals fnv1a64(explorerKey(makeFen(toSetup()))) on every position of the bench games', () => {
    const out = new Uint32Array(2);
    let n = 0;
    for (const sans of benchLines()) {
      const pos = Chess.default();
      for (const san of sans) {
        positionHash(pos, out);
        expect([...out]).toEqual(slowHash(pos));
        n++;
        pos.play(parseSan(pos, san)!);
      }
    }
    expect(n).toBeGreaterThan(3000);
  });

  it('agrees on en passant (only a legal capture counts), castling rights and Black to move', () => {
    const fens = [
      'rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3', // ep capture possible
      'rnbqkbnr/pppp1ppp/8/8/3Pp3/8/PPP1PPPP/RNBQKBNR b KQkq d3 0 3', // ep possible for Black
      'rnbqkbnr/ppp1pppp/8/3p4/8/8/PPPPPPPP/RNBQKBNR w KQkq d6 0 2', // no pawn can take: no ep square
      '4k3/8/8/K2pP2r/8/8/8/8 w - d6 0 1', // ep capture would expose the king: illegal
      'r3k2r/8/8/8/8/8/8/R3K2R w Kq - 0 1',
      'r3k2r/8/8/8/8/8/8/R3K2R b - - 0 1',
    ];
    const out = new Uint32Array(2);
    for (const fen of fens) {
      const pos = Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
      positionHash(pos, out);
      expect([...out], fen).toEqual(slowHash(pos));
    }
  });
});

describe('sanMoves', () => {
  it('reads movetext like the prototype’s regular expressions', () => {
    const lines = [
      '1. e4 { [%clk 0:05:00] } 1... e5 { [%clk 0:05:00] } 2. Nf3?! { [%clk 0:04:58] } 2... Nc6 3. Bb5 a6 1-0',
      '1. d4 d5 2. c4 e6 3. Nc3 Nf6 1/2-1/2',
      '1. e4 { a comment } { another } 1... c5 2. Nf3?? d6!! 3. d4 *',
      '1.e4 1...e5 2.Nf3 0-1',
      '1. e4 { [%clk 0:00:3',
      '',
    ];
    for (const l of lines) for (const max of [1, 3, 30]) expect(sanMoves(l, max), l).toEqual(sanMovesRegex(l, max));
    // and on generated dump text
    for (const l of dumpText(300, 7).split('\n').filter((x) => x.startsWith('1.'))) expect(sanMoves(l, 30)).toEqual(sanMovesRegex(l, 30));
  });
});

describe('moveCode', () => {
  it('codes moves as their UCI, castling as king-to-square', () => {
    const pos = Chess.fromSetup(parseFen('r3k2r/1P6/8/8/8/8/8/R3K2R w KQkq - 0 1').unwrap()).unwrap();
    const code = (san: string) => decodeUci(moveCode(pos, parseSan(pos, san) as NormalMove));
    expect(code('O-O')).toBe('e1g1');
    expect(code('O-O-O')).toBe('e1c1');
    expect(code('Kf1')).toBe('e1f1');
    expect(code('bxa8=Q+')).toBe('b7a8q');
    expect(code('b8=N')).toBe('b7b8n');
    const black = Chess.fromSetup(parseFen('r3k2r/8/8/8/8/8/8/R3K2R b kq - 0 1').unwrap()).unwrap();
    expect(decodeUci(moveCode(black, parseSan(black, 'O-O') as NormalMove))).toBe('e8g8');
    expect(decodeUci(moveCode(black, parseSan(black, 'O-O-O') as NormalMove))).toBe('e8c8');
  });
});

describe('PgnCounter', () => {
  const run = (pgn: string) => {
    const plies: { bucket: number; uci: string; res: number }[] = [];
    const c = new PgnCounter(30, (_hi, _lo, tag, res) => plies.push({ bucket: tagBucket(tag), uci: decodeUci(tagCode(tag)), res }));
    for (const line of pgn.split('\n')) c.line(line);
    return { stats: c.stats, plies };
  };
  const game = (event: string, we: string, be: string, result: string, moves = '1. e4 e5 2. Nf3', extra = '') =>
    `[Event "${event}"]\n[Result "${result}"]\n[WhiteElo "${we}"]\n[BlackElo "${be}"]\n${extra}\n${moves} ${result}\n\n`;

  it('counts rated blitz, rapid and classical games with both ratings and a result, in the bucket of the average', () => {
    const { stats, plies } = run(
      game('Rated Blitz game', '1500', '1700', '1-0') +
        game('Rated Rapid tournament https://lichess.org/tournament/x', '990', '1010', '0-1') +
        game('Rated Classical game', '2600', '2400', '1/2-1/2') +
        game('Rated Bullet game', '1500', '1500', '1-0') +
        game('Casual Blitz game', '1500', '1500', '1-0') +
        game('Rated Blitz game', '?', '1500', '1-0') +
        game('Rated Blitz game', '1500', '1500', '*') +
        game('Rated Blitz game', '1500', '1500', '1-0', '1-0') +
        game('Rated Blitz game', '1500', '1500', '1-0', undefined, '[FEN "8/8/8/8/8/8/8/K6k w - - 0 1"]'),
    );
    expect(stats).toEqual({ games: 9, kept: 3, plies: 9 });
    expect(plies.slice(0, 3).map((p) => [p.bucket, p.uci, p.res])).toEqual([
      [bucketIndex(1600), 'e2e4', 0],
      [bucketIndex(1600), 'e7e5', 0],
      [bucketIndex(1600), 'g1f3', 0],
    ]);
    expect(plies[3]).toMatchObject({ bucket: bucketIndex(1000), res: 2 });
    expect(plies[6]).toMatchObject({ bucket: bucketIndex(2500), res: 1 });
  });

  it('stops at the first move that does not parse, and after maxPly plies', () => {
    expect(run(game('Rated Blitz game', '1500', '1500', '1-0', '1. e4 e5 2. Ke3 Nf6')).plies).toHaveLength(2);
    const moves = '1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. Ng1 Ng8 5. Nf3 Nf6 6. Ng1 Ng8 7. Nf3 Nf6 8. Ng1 Ng8 9. Nf3 Nf6 10. Ng1 Ng8 11. Nf3 Nf6 12. Ng1 Ng8 13. Nf3 Nf6 14. Ng1 Ng8 15. Nf3 Nf6 16. Ng1 Ng8 17. Nf3 Nf6';
    expect(run(game('Rated Blitz game', '1500', '1500', '1-0', moves)).plies).toHaveLength(30);
  });

  it('puts ratings in Lichess’ buckets', () => {
    expect([0, 999, 1000, 1199.5, 1200, 2499, 2500, 3200].map(bucketIndex)).toEqual([0, 0, 1, 1, 2, 7, 8, 8]);
  });
});
