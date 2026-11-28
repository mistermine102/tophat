// The explorer database (SQLite, node:sqlite): `positions(key INTEGER PRIMARY KEY, data BLOB)` (key and blob:
// shared/explorerCodec.ts) and `meta(name, value)` (how it was built). build.ts writes it; the explorer service
// (serve.ts) and the dev server's /api/explorer (client/server/api/explorer.get.ts) read it with openExplorerDb.
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { EXPLORER_BUCKETS, type ExplorerBucket, type ExplorerResult } from '@chess-coach/shared/explorer';
import { explorerDbKey, explorerResult } from '@chess-coach/shared/explorerCodec';

/** Bumped when the key or the blob changes: a reader refuses a database of another format. */
export const FORMAT = '1';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS positions (key INTEGER PRIMARY KEY, data BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

export interface ExplorerDb {
  readonly path: string;
  readonly meta: Readonly<Record<string, string>>;
  /** The file's modification time when it was opened (a reader reopens a rebuilt file). */
  readonly mtimeMs: number;
  lookup(fen: string, bucket: ExplorerBucket): ExplorerResult;
  close(): void;
}

export function openExplorerDb(path: string): ExplorerDb {
  const mtimeMs = fs.statSync(path).mtimeMs;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const meta = Object.fromEntries((db.prepare('SELECT name, value FROM meta').all() as { name: string; value: string }[]).map((r) => [r.name, r.value]));
    if (meta.format !== FORMAT) throw new Error(`${path}: explorer database format ${meta.format ?? '?'}, expected ${FORMAT} (rebuild it)`);
    if (meta.buckets !== EXPLORER_BUCKETS.join(',')) throw new Error(`${path}: built for buckets ${meta.buckets}, expected ${EXPLORER_BUCKETS.join(',')}`);
    const get = db.prepare('SELECT data FROM positions WHERE key = ?');
    return {
      path,
      meta,
      mtimeMs,
      lookup(fen, bucket) {
        const row = get.get(explorerDbKey(fen)) as { data: Uint8Array } | undefined;
        return explorerResult(fen, bucket, row?.data);
      },
      close: () => db.close(),
    };
  } catch (e) {
    db.close();
    throw e;
  }
}
