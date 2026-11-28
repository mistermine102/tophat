// The data frames of a .zst file, found without decompressing it. Lichess' dumps are written by pzstd: the text is cut
// into 32 MiB pieces, each compressed as its own zstd frame (so any frame decompresses alone), each frame preceded
// by a 12-byte skippable frame holding its compressed size. Node's streaming decoder rejects skippable frames; we
// skip them and decompress frame by frame. Other .zst files work too (the block headers are walked to find a frame's
// end), but a file that is one big frame gives one frame: no parallelism. A frame cut off at the end of the file (a
// slice made with `curl -r 0-N`) is left out.
import fs from 'node:fs';

const ZSTD_MAGIC = 0xfd2fb528;
const isSkippable = (magic: number) => (magic & 0xfffffff0) >>> 0 === 0x184d2a50;

export interface FrameIndex {
  /** Byte offset of each data frame in the file. */
  offsets: number[];
  /** Compressed size of each data frame. */
  sizes: number[];
  /** Whether the file ends in a cut-off frame (left out). */
  truncated: boolean;
  fileSize: number;
}

export function indexFrames(path: string): FrameIndex {
  const fd = fs.openSync(path, 'r');
  try {
    const fileSize = fs.fstatSync(fd).size;
    const head = Buffer.alloc(32);
    const offsets: number[] = [];
    const sizes: number[] = [];
    let p = 0;
    let hint = -1; // pzstd: the next data frame's size, from the skippable frame before it
    while (p + 8 <= fileSize) {
      const n = fs.readSync(fd, head, 0, 32, p);
      const magic = head.readUInt32LE(0);
      if (isSkippable(magic)) {
        const len = head.readUInt32LE(4);
        hint = len === 4 && n >= 12 ? head.readUInt32LE(8) : -1;
        p += 8 + len;
        continue;
      }
      if (magic !== ZSTD_MAGIC) throw new Error(`${path}: not a zstd frame at byte ${p}`);
      const size = hint > 0 && hintOk(fd, p + hint, fileSize) ? hint : walkFrame(fd, head, p, fileSize);
      hint = -1;
      if (size < 0 || p + size > fileSize) return { offsets, sizes, truncated: true, fileSize };
      offsets.push(p);
      sizes.push(size);
      p += size;
    }
    return { offsets, sizes, truncated: p < fileSize, fileSize };
  } finally {
    fs.closeSync(fd);
  }
}

/** A pzstd size hint is trusted when the frame it gives ends at the end of the file or where another frame starts. */
function hintOk(fd: number, end: number, fileSize: number): boolean {
  if (end === fileSize) return true;
  if (end + 4 > fileSize) return false;
  const b = Buffer.alloc(4);
  fs.readSync(fd, b, 0, 4, end);
  const m = b.readUInt32LE(0);
  return m === ZSTD_MAGIC || isSkippable(m);
}

/** A frame's compressed size from its header and block headers; -1 if the file ends inside it. */
function walkFrame(fd: number, head: Buffer, p: number, fileSize: number): number {
  const fhd = head[4]!;
  const fcs = fhd >> 6;
  const single = (fhd >> 5) & 1;
  const checksum = (fhd >> 2) & 1;
  const dict = fhd & 3;
  let q = p + 5 + (single ? 0 : 1) + [0, 1, 2, 4][dict]! + [single ? 1 : 0, 2, 4, 8][fcs]!;
  const bh = Buffer.alloc(3);
  for (let last = 0; !last; ) {
    if (q + 3 > fileSize) return -1;
    fs.readSync(fd, bh, 0, 3, q);
    const h = bh[0]! | (bh[1]! << 8) | (bh[2]! << 16);
    q += 3;
    last = h & 1;
    q += ((h >> 1) & 3) === 1 ? 1 : h >>> 3; // an RLE block holds one byte
  }
  q += checksum ? 4 : 0;
  return q > fileSize ? -1 : q - p;
}
