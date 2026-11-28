// Merging one partition of every run file into finished positions: sum the counts, keep a (position, bucket) when
// it was reached at least `minGames` times, encode each position's moves (shared/explorerCodec.ts). A partition that
// doesn't fit the table is done in several passes, each over a contiguous range of keys (by the hash's second byte,
// sized from a count of its records), so positions still come out in key order: rows are inserted in order.
import { hashToKey, moveRecordLength, putMoveRecord, putVarint, varintLength } from '@chess-coach/shared/explorerCodec';
import { CountTable, PARTITIONS, tagBucket, tagCode, type RunFile } from './table.ts';

/** Slots the merge needs at most: the biggest partition in one pass. */
export function mergeSlots(runs: readonly RunFile[]): number {
  let max = 0;
  for (let p = 0; p < PARTITIONS; p++) {
    let n = 0;
    for (const r of runs) n += r.records[p]!;
    max = Math.max(max, n);
  }
  return CountTable.slotsFor(max);
}

export interface MergeStats { positions: number; rows: number; moves: number; entries: number; passes: number }

/** Partitions in the order of the signed 64-bit keys they hold (negative keys, top byte 0x80–0xff, first). */
export const PARTITION_ORDER: number[] = [...Array(PARTITIONS).keys()].map((i) => (i + PARTITIONS / 2) % PARTITIONS);

export function mergePartition(
  runs: readonly RunFile[],
  p: number,
  table: CountTable,
  minGames: number,
  emit: (key: bigint, blob: Uint8Array) => void,
): MergeStats {
  const stats: MergeStats = { positions: 0, rows: 0, moves: 0, entries: 0, passes: 0 };
  let records = 0;
  for (const r of runs) records += r.records[p]!;
  if (!records) return stats;
  // the records bound the distinct entries: a range of keys whose records fit the table can't overflow it
  const fits = (n: number) => CountTable.slotsFor(n) <= table.allocated;
  const ranges: { from: number; to: number; records: number }[] = [];
  if (fits(records)) ranges.push({ from: 0, to: 256, records });
  else {
    // records per value of the hash's second byte, then contiguous ranges of values that fit
    const bins = new Float64Array(256);
    for (const r of runs) r.readPartition(p, () => {}, (hi) => {
      bins[(hi >>> 16) & 0xff]!++;
      return false;
    });
    let from = 0;
    let sum = 0;
    for (let b = 0; b < 256; b++) {
      if (!fits(bins[b]!)) throw new Error(`partition ${p}: ${bins[b]} records in 1/65536 of the keys don't fit the merge table (raise the memory budget)`);
      if (!fits(sum + bins[b]!)) {
        ranges.push({ from, to: b, records: sum });
        from = b;
        sum = 0;
      }
      sum += bins[b]!;
    }
    ranges.push({ from, to: 256, records: sum });
  }
  stats.passes = ranges.length;
  const add = (hi: number, lo: number, tag: number, w: number, d: number, l: number) => table.addCounts(hi, lo, tag, w, d, l);
  for (const { from, to, records: n } of ranges) {
    table.use(CountTable.slotsFor(n));
    const keep = ranges.length === 1 ? undefined : (hi: number) => ((hi >>> 16) & 0xff) >= from && ((hi >>> 16) & 0xff) < to;
    for (const r of runs) r.readPartition(p, add, keep);
    stats.entries += table.size;
    emitSorted(table, minGames, emit, stats);
  }
  return stats;
}

function emitSorted(t: CountTable, minGames: number, emit: (key: bigint, blob: Uint8Array) => void, stats: MergeStats) {
  const { hi, lo, tag, w, d, l } = t;
  let n = 0;
  for (let i = 0; i < t.capacity; i++) if (tag[i] !== 0) t.order[n++] = i;
  const order = t.order.subarray(0, n);
  // by key, bucket, games (most first), move; tag holds tag + 1, so bucket order = tag order's high bits
  order.sort((a, b) => {
    if (hi[a] !== hi[b]) return hi[a]! - hi[b]!;
    if (lo[a] !== lo[b]) return lo[a]! - lo[b]!;
    const ba = tagBucket(tag[a]! - 1);
    const bb = tagBucket(tag[b]! - 1);
    if (ba !== bb) return ba - bb;
    const ga = w[a]! + d[a]! + l[a]!;
    const gb = w[b]! + d[b]! + l[b]!;
    if (ga !== gb) return gb - ga;
    return tag[a]! - tag[b]!;
  });
  const starts: number[] = [];
  const lens: number[] = [];
  for (let i = 0; i < n; ) {
    const H = hi[order[i]!]!;
    const L = lo[order[i]!]!;
    let j = i;
    while (j < n && hi[order[j]!] === H && lo[order[j]!] === L) j++;
    // the position's buckets: [k, m) per bucket; kept if its games reach minGames
    starts.length = 0;
    lens.length = 0;
    let size = 0;
    for (let k = i; k < j; ) {
      const b = tagBucket(tag[order[k]!]! - 1);
      let m = k;
      let games = 0;
      let len = 0;
      while (m < j && tagBucket(tag[order[m]!]! - 1) === b) {
        const s = order[m]!;
        games += w[s]! + d[s]! + l[s]!;
        len += moveRecordLength(w[s]!, d[s]!, l[s]!);
        m++;
      }
      if (games >= minGames) {
        starts.push(k, m);
        lens.push(len);
        size += 1 + varintLength(len) + len;
      }
      k = m;
    }
    if (size) {
      const blob = new Uint8Array(size);
      let pos = 0;
      for (let q = 0; q < lens.length; q++) {
        const k0 = starts[2 * q]!;
        const k1 = starts[2 * q + 1]!;
        blob[pos++] = tagBucket(tag[order[k0]!]! - 1);
        pos = putVarint(blob, pos, lens[q]!);
        for (let k = k0; k < k1; k++) {
          const s = order[k]!;
          pos = putMoveRecord(blob, pos, tagCode(tag[s]! - 1), w[s]!, d[s]!, l[s]!);
        }
        stats.rows++;
        stats.moves += k1 - k0;
      }
      stats.positions++;
      emit(hashToKey(H, L), blob);
    }
    i = j;
  }
}
