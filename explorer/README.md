# Opening explorer: building and serving it

"Moves here" shows, next to the engine's moves, what players rated like you played in the position. That data comes
from Lichess' monthly database dumps (<https://database.lichess.org>, CC0): rated blitz, rapid and classical games,
the first 30 plies, counted per position and rating bucket (the average of both ratings; buckets in
`shared/src/explorer.ts`). This package builds a SQLite file from the dumps (`src/build.ts`) and answers
`GET /api/explorer?fen=&bucket=` from it (`src/serve.ts`). The site stays static: the web server in front of it
proxies `/api/explorer` to the service. Without the service the request gets a 404 and the app hides the players'
moves.

Requires Node 24 (it runs these TypeScript files directly, `node:sqlite` built in) and `npm install` in the repo.

## 1. Download a month

```sh
mkdir -p /srv/explorer/dumps && cd /srv/explorer/dumps
curl -fLO https://database.lichess.org/standard/lichess_db_standard_rated_2026-10.pgn.zst
```

About 31 GB and ~100M games a month. Keep it compressed: the build reads the `.zst` directly, many parts of it at
once. A partial download (or `curl -r 0-314572799 …`, a slice to try things on) works too: the cut-off frame at the
end is left out.

## 2. Build the database

```sh
cd /srv/tophat   # the repo
node explorer/src/build.ts --out /srv/explorer/explorer.db --tmp /srv/explorer/tmp --mem 3000 \
  /srv/explorer/dumps/lichess_db_standard_rated_2026-10.pgn.zst
```

Several files (months) add up into one database: list them all. Options (or the environment variables):

| Option | Env | Default | |
|---|---|---|---|
| `--out FILE` | `EXPLORER_DB` | `data/explorer/explorer.db` | the database; written as `FILE.partial`, renamed when done |
| `--tmp DIR` | `TMP_DIR` | `FILE.tmp/` | run files and the manifest: needs the most disk (below) |
| `--workers N` | `WORKERS` | one per CPU | parallel count workers (fewer when `--mem` is too small for all) |
| `--mem MB` | `MEM_MB` | 2048 | memory for the whole process; the count tables get what is left after ~200 MB + ~150 MB per worker |
| `--min-games N` | `MIN_GAMES` | 5 | a position is kept in a bucket when reached at least N times there (after all files are counted) |
| `--max-ply N` | `MAX_PLY` | 30 | plies counted per game |
| `--fresh` | | | throw away an unfinished build in `--tmp` instead of resuming it |
| `--keep-tmp` | | | keep the run files: rebuilding with another `--min-games` then skips the count |

It logs progress every 10 s (`PROGRESS_S`): chunks, games/s, run files on disk, memory, ETA. Run it under `tmux`,
`screen` or `systemd-run --user --unit explorer-build …` and watch the log.

**Interrupted?** Run the same command again. The temp dir's `manifest.json` lists the chunks whose counts are
safely on disk; only the rest is counted again, and the merge continues from the last finished partition. Changed
inputs or `--max-ply` make it stop with an error instead (use `--fresh`).

### How it works

1. **Index**: the dumps are written by pzstd, so they're many independent zstd frames of 32 MiB of text each,
   each preceded by a small skippable frame with its size. The frames are found without decompressing anything.
2. **Count**: workers take chunks of 4 frames, decompress and parse them (a game belongs to the chunk holding the
   newline before its `[Event` line, so games across chunk boundaries are counted once), and add each ply to a
   fixed-size hash table of (position, bucket, move) → White / draws / Black. A full table is written to a run
   file, split into 256 partitions by the position hash's top byte.
3. **Merge**: one partition at a time, its records from every run file are summed, (position, bucket)s under
   `--min-games` dropped, and each position written as one row, in key order. A partition too big for `--mem` is
   done in several passes.

Memory stays within `--mem` whatever the input size (peak RSS measured at 1.9 GB with the default 2048).

### What it takes (October 2026)

Measured on the first 1% of the October 2026 file (314 MB: 968.7k games, of which 606.8k counted, 17.55M plies)
on a laptop (Intel i5-10210U, 4 cores / 8 threads, 8 workers, `--mem 2048`): count 28 s (35k games/s), merge 9 s,
peak RSS 1.9 GB, 177 MB of run files, a 4.3 MB database (53.5k positions, 144k position×bucket rows, 610k moves).
The start position at 1600–1799 matches the first prototype's counts exactly.

A full month (~31 GB, ~96M games, ~60M counted, ~1.7G plies), extrapolated:

| | |
|---|---|
| time | count ~45 min on that laptop (it's CPU-bound: 4 vCPUs ≈ 1–1.5 h), merge ~15–25 min |
| temp disk | ~17–20 GB of run files (~0.7 records per ply × 14 bytes), deleted at the end |
| database | ~0.4–0.6 GB with `--min-games 5` (it grows about linearly with the games counted: ~6M positions, ~15M rows); with `--min-games 2` about 3× that |
| RAM | as `--mem`; 2–3 GB is plenty (4 vCPUs: `--mem 3000` gives each count table ~550 MB) |

So a 4 vCPU / 4 GB VPS with ~55 GB free disk (dump + run files + database) builds a month in about 2 hours. Delete
the dump afterwards if disk is short; more months in one database: list them all (counting time adds up, the
database grows less than linearly as positions repeat).

## 3. Serve it

```sh
EXPLORER_DB=/srv/explorer/explorer.db PORT=5175 node explorer/src/serve.ts
```

- `GET /api/explorer?fen=<FEN>&bucket=<0|1000|1200|…|2500>` → `ExplorerResult` (`shared/src/explorer.ts`):
  `Cache-Control: public, max-age=604800` and an `ETag` (the build's id); 400 for a bad FEN or bucket; 404 when
  there is no database (the app then hides the players' moves).
- `GET /api/explorer/health` → how the database was built (`meta` table).
- Listens on `HOST` (default 127.0.0.1: only the proxy reaches it). A lookup takes well under a millisecond.
- A rebuilt database renamed over the old file is picked up within a minute, no restart needed (build into the same
  `--out` on Linux; on Windows stop the service first, an open file can't be replaced).

systemd (`/etc/systemd/system/tophat-explorer.service`):

```ini
[Unit]
Description=Tophat opening explorer
After=network.target

[Service]
User=www-data
WorkingDirectory=/srv/tophat
Environment=EXPLORER_DB=/srv/explorer/explorer.db PORT=5175 HOST=127.0.0.1
ExecStart=/usr/bin/node explorer/src/serve.ts
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

`systemctl enable --now tophat-explorer`, then route `/api/explorer` to it next to the static site:

```nginx
location /api/explorer {
    proxy_pass http://127.0.0.1:5175;
}
```

```caddy
handle /api/explorer* {
    reverse_proxy 127.0.0.1:5175
}
```

## Development

- `npm run dev` (the Nuxt dev server) answers `/api/explorer` itself from `data/explorer/explorer.db` (or env
  `EXPLORER_DB`): `client/server/api/explorer.get.ts`, same code (`src/db.ts`). Build one from a slice:
  `curl -r 0-314572799 -o slice.pgn.zst https://database.lichess.org/standard/lichess_db_standard_rated_2026-10.pgn.zst`
  then `node explorer/src/build.ts slice.pgn.zst` (~40 s).
- `client/e2e/explorer-ux.spec.ts` runs when that database exists.
- Tests: `npx vitest run` here (tests against a naive reference count, through run files, the merge and the CLI);
  the key and blob format are in `shared/src/explorerCodec.ts` (and its tests).

### The database

`positions(key INTEGER PRIMARY KEY, data BLOB)` and `meta(name, value)`. `key` = FNV-1a 64 of the FEN's first four
fields (`explorerKey`) as a signed 64-bit integer; `data` = per bucket with games: the bucket's index, the byte
length, then its moves (most played first): the move in 2 bytes (from | to << 6 | promotion << 12; castling
king-to-square, e1g1) and White's wins, draws, Black's wins as varints. Hash collisions are not checked: at 64 bits
and ~10M positions they are negligible. `meta.format` changes when this does; readers refuse other formats.
