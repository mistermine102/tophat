#!/usr/bin/env node
// (Explorer) The explorer service: GET /api/explorer?fen=<FEN>&bucket=<bucket> → ExplorerResult (shared/explorer.ts)
// from the database built by build.ts. The site itself is static files; the web server in front (nginx, Caddy …)
// proxies /api/explorer here (explorer/README.md). Plain node:http, no dependencies.
//
//   node explorer/src/serve.ts
//     env EXPLORER_DB (default data/explorer/explorer.db), PORT (5175), HOST (127.0.0.1: only the proxy reaches it)
//
// GET /api/explorer/health → the database's meta (when it was built, from what). Without a database every request
// gets 404, like a site without the service: the app then hides the players' moves. A rebuilt database (a new file
// renamed over the old one) is picked up within a minute, no restart needed.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { parseExplorerQuery } from '@chess-coach/shared/explorerCodec';
import { openExplorerDb, type ExplorerDb } from './db.ts';

const dbPath = path.resolve(process.env.EXPLORER_DB ?? path.join(import.meta.dirname, '..', '..', 'data', 'explorer', 'explorer.db'));
const port = Number(process.env.PORT ?? 5175);
const host = process.env.HOST ?? '127.0.0.1';
/** The data only changes when the database is rebuilt (monthly at most). */
const CACHE = 'public, max-age=604800, stale-while-revalidate=86400';
const RECHECK_MS = 60_000;

let db: ExplorerDb | null = null;
let checked = 0;

/** The database, reopened when the file changed (checked once a minute); null when there is none. */
function current(): ExplorerDb | null {
  const now = Date.now();
  if (db && now - checked < RECHECK_MS) return db;
  checked = now;
  let mtime: number | null = null;
  try {
    mtime = fs.statSync(dbPath).mtimeMs;
  } catch {
    // no file
  }
  if (db && mtime === db.mtimeMs) return db;
  if (db) {
    db.close();
    db = null;
  }
  if (mtime === null) return null;
  try {
    db = openExplorerDb(dbPath);
    console.log(`[explorer] ${dbPath}: built ${db.meta.built}, ${db.meta.positions} positions from ${db.meta.games_counted} games`);
  } catch (e) {
    console.error(`[explorer] can't open ${dbPath}: ${e instanceof Error ? e.message : String(e)}`);
  }
  return db;
}

function send(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(json)),
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    ...headers,
  });
  res.end(json);
}

export function handle(req: http.IncomingMessage, res: http.ServerResponse): void {
  const url = new URL(req.url ?? '/', 'http://x');
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'GET only' }, { Allow: 'GET, HEAD' });
  if (url.pathname !== '/api/explorer' && url.pathname !== '/api/explorer/health') return send(res, 404, { error: 'not found' });
  const data = current();
  if (!data) return send(res, 404, { error: 'no explorer database' }, { 'Cache-Control': 'no-store' });
  if (url.pathname === '/api/explorer/health') return send(res, 200, data.meta, { 'Cache-Control': 'no-store' });
  const q = parseExplorerQuery(url.searchParams.get('fen') ?? undefined, url.searchParams.get('bucket') ?? undefined);
  if (typeof q === 'string') return send(res, 400, { error: q }, { 'Cache-Control': 'no-store' });
  const etag = `"${data.meta.build_id}"`;
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': CACHE });
    return void res.end();
  }
  send(res, 200, data.lookup(q.fen, q.bucket), { 'Cache-Control': CACHE, ETag: etag });
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  current();
  if (!db) console.warn(`[explorer] no database at ${dbPath} yet: answering 404 until there is one`);
  http
    .createServer((req, res) => {
      try {
        handle(req, res);
      } catch (e) {
        console.error(e);
        if (!res.headersSent) send(res, 500, { error: 'internal error' });
      }
    })
    .listen(port, host, () => console.log(`[explorer] http://${host}:${port}/api/explorer`));
}
