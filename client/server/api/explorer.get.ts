// (Explorer prototype) GET /api/explorer?fen=<FEN>&bucket=<bucket> on the Nuxt dev server: the moves Lichess players
// played in the position, from the sample built by `node scripts/explorer-sample.mjs` (data/explorer/sample.json,
// or env EXPLORER_DATA). Stands in for the explorer service on the VPS; same answer (ExplorerResult). Not part of the
// static build: there the request gets a 404 and the client shows no explorer.
import fs from 'node:fs';
import path from 'node:path';
import { createError, defineEventHandler, getQuery } from 'h3';
import { EXPLORER_BUCKETS, explorerKey, type ExplorerBucket, type ExplorerResult } from '@chess-coach/shared/explorer';

type Row = [uci: string, white: number, draws: number, black: number];
interface Sample { positions: Record<string, Partial<Record<string, Row[]>>> }

let sample: Sample | null | undefined;
function load(): Sample | null {
  if (sample !== undefined) return sample;
  const file = process.env.EXPLORER_DATA ?? path.resolve(process.cwd(), '..', 'data', 'explorer', 'sample.json');
  sample = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as Sample) : null;
  return sample;
}

export default defineEventHandler((event): ExplorerResult => {
  const data = load();
  if (!data) throw createError({ statusCode: 404, statusMessage: 'No explorer data (run scripts/explorer-sample.mjs)' });
  const q = getQuery(event);
  const fen = typeof q.fen === 'string' ? q.fen : '';
  const bucket = Number(q.bucket) as ExplorerBucket;
  if (!fen || !EXPLORER_BUCKETS.includes(bucket)) throw createError({ statusCode: 400, statusMessage: 'fen and bucket required' });
  const rows = data.positions[explorerKey(fen)]?.[String(bucket)] ?? [];
  const moves = rows.map(([uci, white, draws, black]) => ({ uci, games: white + draws + black, white, draws, black }));
  return { fen, bucket, games: moves.reduce((s, m) => s + m.games, 0), moves };
});
