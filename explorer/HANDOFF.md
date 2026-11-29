# Explorer handoff: production status and the full-history plan (2026-11-29)

Where the opening explorer stands in production, what was measured, and the plan agreed for the next step: a
database built from **all** of Lichess' rated games (2013 → now) instead of one month. Numbers marked *measured* come
from the October 2026 build on the production VPS; *estimated* ones are extrapolations to check before relying on them.

## 1. Production today

The production VPS (4 vCPU AMD EPYC 2.0 GHz, 7.8 GB RAM, 145 GB disk, Node 22.22.1) serves the explorer since
2026-11-28.

- **Node 22, not 24.** The repo's `engines` says `>=24`, but Node 22.22 runs these files fine (type stripping and
  `node:sqlite` are built in; `node:sqlite` prints an ExperimentalWarning, silenced with
  `--disable-warning=ExperimentalWarning`). The system Node was not upgraded because another app on the VPS uses it.
- **Service:** `/etc/systemd/system/tophat-explorer.service`, user `www-data`, `127.0.0.1:5175`,
  `WorkingDirectory=/var/www/tophat`, `EXPLORER_DB=/srv/explorer/explorer.db`.
- **nginx:** `location /api/explorer { proxy_pass http://127.0.0.1:5175; }` in `/etc/nginx/sites-available/tophat`
  (backup of the previous config: `/root/tophat.nginx.bak-2026-11-28`).
- **Client deploy:** `git pull && npm run build` in `/var/www/tophat` (`nuxt generate` writes
  `client/.output/public`, which nginx serves).
- **Database:** October 2026 only. `https://tophat.pro/api/explorer/health` shows how it was built.
- **Left on disk:** the October dump (`/srv/explorer/dumps/`, 31 GB, kept for rebuilds), the 300 MB sample
  (`/srv/explorer/slice/`), the build script and logs (`/srv/explorer/run-build.sh`, `build.log`, `download.log`) and
  the previous client build (`/var/www/tophat-output.bak-2026-11-28`). The sample and the old client build can go.

## 2. Measurements (October 2026, production VPS)

| Step | Measured |
|---|---|
| Download, 30.98 GB | 2 h 25 min (~3.6 MB/s on average). A test on 2026-11-29 got 21 MB/s on one connection and 23.6 MB/s on four: the speed depends on Lichess' load, not on a per-connection limit. |
| Count, 4 workers, `--mem 4000` | 1 h 11 min, 22.2k games/s (≈5.5k games/s per core), 52 run files, 15.5 GB |
| Merge | 47 min, mostly one core |
| Total build | 1 h 58 min, peak RSS 4.31 GB |
| Result | 95.40M games, 60.19M counted (rated blitz/rapid/classical), 1.74G plies → 6.06M positions, 15.18M position×bucket rows, 63.85M moves, **454.5 MB** |

On Node 22, the 300 MB sample reproduces the README's numbers exactly (606.8k games, 53.5k positions, 144.2k rows).

**Where the count's time goes.** A CPU profile of one worker on a 70 MB slice (5.4k games/s):

- `pgn.ts`: 41%. `game()` 21.5%, which includes the hash table insert (inlined); `positionHash` 9.9%; `sanMoves`
  3.9%; `line` 3.7%.
- chessops: 32%. `parseSan` 5.9%, plus the attack tables, `play`, `makeCastlingFen` and so on.
- zstd decompression (node:zlib): 7%. `writeRun`: 5.7%. Garbage collection: 3.8%.

The `zstd` CLI decompresses ~250 MB/s on one VPS core. A game is ~2.34 KB of PGN, so that's ~9 µs per game against
~180 µs per game for the whole count. **About 95% of the time is reading the game text, replaying the moves and
hashing positions, not decompression.**

**What the 454 MB is made of:**

| Part | Size |
|---|---|
| Move codes (2 bytes × 63.85M moves) | 128 MB |
| Win/draw/loss counts (varints, ~3 bytes per move) | 192 MB |
| Per-bucket headers | 30 MB |
| SQLite overhead and keys (~17 bytes per position) | ~104 MB |

Moves by games played (in their position and bucket):

| Games | Moves | Share |
|---|---|---|
| under 5 | 48.76M | 76% |
| 5–19 | 11.98M | 19% |
| 20–99 | 2.53M | 4% |
| 100–999 | 0.52M | 0.8% |
| 1000 or more | 53k | 0.1% |

The 5-game minimum applies to the position and bucket, not to each move, so rare moves stay. `zstd -19` compresses
the whole file to 225 MB.

**Where the data is thin.** Games per bucket in one month:

| Bucket | Start position | Dragon after 6.Nc3 g6 (ply 10) |
|---|---|---|
| 0 | 4.51M | 238 |
| 1000 | 6.18M | 779 |
| 1200 | 8.99M | 2,033 |
| 1400 | 11.55M | 4,905 |
| 1600 | 12.23M | 10,203 |
| 1800 | 9.78M | 15,677 |
| 2000 | 4.86M | 15,343 |
| 2200 | 1.84M | 9,590 |
| 2500 | 0.27M | 1,157 |

More months help mostly the lowest and highest buckets and the deeper positions.

**All of Lichess** (standard rated, from <https://database.lichess.org>, 2026-11-29):

| Years | Download | Games |
|---|---|---|
| 2013–2019 | 273 GB | 0.98B |
| 2020 | 242 GB | 0.81B |
| 2021 – Oct 2026 | 2,119 GB | 6.53B |
| **All (166 months)** | **2.6 TB** | **8.32B** |

Recent months are ~95M games and ~30 GB each. Every month also has a `.torrent`.

## 3. Shrinking the database (ideas, not done)

Ranked by savings on the October database:

1. **Drop rare moves**, or fold moves under 3–5 games into one "other" entry: ~50% (~240 MB). This is a product
   decision.
2. **1-byte moves:** store a move as its index in the position's sorted list of legal moves (at most 218); the
   server works out the list when it reads the position. ~64 MB (~14%), lossless.
3. **Pack small counts:** most moves have a handful of games, so fit (white, draws, black) in one byte when they are
   small. Roughly 100 MB, lossless.
4. **zstd with a trained dictionary**, per blob or per page: maybe 1.3–2× more.

Options 1–3 together: an estimated ~150 MB for a month. That's a new format (`meta.format` 2) and changes to
`shared/src/explorerCodec.ts` and `src/db.ts`; the HTTP API and the client stay the same.

## 4. The plan: all of Lichess

**Size is not the limit.** Months add into the same positions, so the database grows much more slowly than the
games. An estimated 5–10 GB for all 14 years at `--min-games 5` (to measure with two months). The limits are the
download, the count's speed, and the temporary disk space.

**Temporary disk is the real problem.** An exact count has to keep every distinct (position, bucket, move) until the
end, because a position seen once may reach 5 games years later. The current build keeps every run file until the
final merge. For all of history that's an estimated ~65 billion entries, 0.5–1 TB of temporary files: impossible on
the VPS, and borderline on a 700 GB disk.

### Design

1. **A native counter in Rust**, using `shakmaty`, `pgn-reader` (the Rust originals that chessops was ported from,
   by the main Lichess developer; GPL-3.0, like this repo) and `zstd`.
   - It writes the existing format (`meta.format` 1, FNV-1a 64 of `explorerKey`, the same blob), so `serve.ts` and
     the client don't change.
   - Check: build the sample with both counters and compare the `positions` tables byte for byte.
   - Expected 5–15× faster per core (estimated).
2. **One month at a time.** Count the month exactly (~20 GB of temporary files for a recent month), then merge it,
   in key order, into a running total kept sorted on disk. That merge is one sequential pass over both files.
3. **The rule for each (position, bucket) this month:**
   - Already in the running total: add this month's counts.
   - New, and played at least twice this month: add it.
   - New, and played only once: drop it.
4. **The final database** is written from the running total, applying `--min-games 5`.
5. **Resumable.** A state file lists the months already merged, so rerunning the same command continues.

**Error.** A (position, bucket) is undercounted by at most one game for each month, before the first month it was
played at least twice, in which it was played exactly once. Invisible for anything with hundreds of games; it only
moves positions right at the 5-game cutoff. Temporary disk stays at ~100–150 GB however many years go in (two dumps
of ~30 GB, one month's temporary files of ~20 GB, a running total of a few tens of GB).

**Pipeline.** The downloader fetches month N+1 while the counter does month N, and each dump is deleted once it's
merged.

- A recent month takes ~14 min to download at 300 Mb/s and an estimated 3–6 min to count and merge, so the counter
  is idle most of the time.
- The total is the download time plus the last month and the final database write: ~20.5 h.
- The order of months doesn't matter for correctness. Oldest first makes the error rule above the easiest to reason
  about.

### Where to run it

| | Home PC | VPS |
|---|---|---|
| Download 2.6 TB | ~20 h at 300 Mb/s (37.5 MB/s) | ~35 h at 21 MB/s; ~10 days at the 3.6 MB/s seen during the October download |
| Count, Rust (estimated) | ~3–6 h (decompressing ~19 TB of PGN alone is ~35 min on 12 threads) | ~12–24 h |
| Count, current TypeScript | ~1.5 days (estimated 60–80k games/s) | ~4.5 days |
| Disk | 700 GB free on M.2 | 103 GB free, tight |
| Extra step | upload the database (a few GB) | none |

**Decision: run it on the home PC** (Ryzen 5 3600, 6 cores / 12 threads, 16 GB RAM, 700 GB free on M.2, 300 Mb/s
down) as one command left running for about a day. Then:

1. Upload the database to the VPS.
2. Rename it over `/srv/explorer/explorer.db`; the service picks up a new file within a minute.
3. From then on, the VPS adds each new month itself (an estimated ~1 h per month with the Rust counter).

### Considered and rejected

- **The GPU (RTX 2060).** After the Rust rewrite the bottleneck is the download, which a GPU doesn't help. Replaying
  SAN is branchy and step-by-step, which GPUs are bad at, so it would be weeks of CUDA move generation for maybe a
  few CPU cores' worth of speed. And the counts don't fit in its 6 GB of memory.
- **Download everything first, process after.** 2.6 TB doesn't fit on 700 GB.
- **4-hour batches.** ~540 GB of dumps on disk at once, and an hour of processing left after the download ends.
  Per-month batches avoid both.
- **Splitting the work between the PC and the VPS.** It would save maybe ~8 h once, not worth the coordination.
- **An exact count of everything.** Needs an estimated 0.5–1 TB of temporary disk; the rule above loses only
  borderline positions.
- **Upgrading the VPS's system Node to 24.** Not needed (Node 22 works) and it would affect the other app.

## 5. Next steps

1. **Rust toolchain on the VPS** to build and benchmark the counter there. Waiting for approval.
2. **Write the counter and the month-by-month merge.** Verify them against the TypeScript build on the sample
   (byte-identical `positions`), then benchmark to replace the estimates above with measured numbers.
3. **Build two months** to measure how the database grows, before the full run.
4. **Package it for the home PC.** Still needed: the PC's OS (Windows / Linux / WSL) and the home upload speed, plus
   confirmation that the cutoff approximation is acceptable.
5. **Decide alongside the full build:** `--max-ply` (30, or 40 now that there's far more data), `--min-games`, the
   compact format (section 3), and whether to keep per-year data for a date filter (multiplies the size).
6. **VPS cleanup:** the sample, the old client build, and the October dump once the full-history database is live.
