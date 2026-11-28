// (Explorer) GET /api/explorer?fen=<FEN>&bucket=<bucket> on the Nuxt dev server: the moves Lichess players played in
// the position, from the explorer database (explorer/src/build.ts → data/explorer/explorer.db, or env EXPLORER_DB).
// The same answer as the explorer service (explorer/src/serve.ts), which production runs behind the static site.
// Not part of the static build. No database: 404, and the client shows no explorer.
import fs from 'node:fs';
import path from 'node:path';
import { createError, defineEventHandler, getQuery, setResponseHeader } from 'h3';
import type { ExplorerResult } from '@chess-coach/shared/explorer';
import { parseExplorerQuery } from '@chess-coach/shared/explorerCodec';
import { openExplorerDb, type ExplorerDb } from '@chess-coach/explorer/db';

let db: ExplorerDb | null = null;
/** The database, reopened when the file was rebuilt. */
function load(): ExplorerDb | null {
  const file = process.env.EXPLORER_DB ?? path.resolve(process.cwd(), '..', 'data', 'explorer', 'explorer.db');
  const mtime = fs.existsSync(file) ? fs.statSync(file).mtimeMs : null;
  if (db && db.mtimeMs === mtime) return db;
  db?.close();
  db = mtime === null ? null : openExplorerDb(file);
  return db;
}

export default defineEventHandler((event): ExplorerResult => {
  const data = load();
  if (!data) throw createError({ statusCode: 404, statusMessage: 'No explorer database (run node explorer/src/build.ts)' });
  const q = getQuery(event);
  const parsed = parseExplorerQuery(q.fen, q.bucket);
  if (typeof parsed === 'string') throw createError({ statusCode: 400, statusMessage: parsed });
  setResponseHeader(event, 'Cache-Control', 'no-cache');
  return data.lookup(parsed.fen, parsed.bucket);
});
