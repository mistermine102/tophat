// Counting one chunk (a run of data frames) of a dump. Frames decompress independently, but games run across frame
// (and chunk) boundaries, so: a game belongs to the chunk that holds the newline before its [Event line (the file's
// first game: to the first chunk). A chunk's reader skips text up to its first game, and reads on into the next
// frames until the next game that isn't its own. Every game is counted exactly once, whatever the chunking.
import zlib from 'node:zlib';
import { PgnCounter, type GameStats, type PlySink } from './pgn.ts';

export interface Chunk {
  /** Index of the first frame. */
  first: number;
  /** One past the last frame of the chunk (the reader may go on past it). */
  end: number;
}

/** Decompressed text of frame `i` of the file, or null past the last frame. */
export type FrameSource = (i: number) => Buffer | null;

const SLICE = 4 << 20;
const EVENT = '[Event ';

export function countChunk(frames: FrameSource, chunk: Chunk, maxPly: number, sink: PlySink): GameStats {
  const counter = new PgnCounter(maxPly, sink);
  let stop = Infinity; // offset where the chunk's own text ends (known once its last frame is read)
  // 'in': the chunk's games; 'seek': before its first game; 'partial': before the first newline (the text there
  // continues a line of the previous chunk)
  let state: 'in' | 'seek' | 'partial' = chunk.first === 0 ? 'in' : 'partial';
  let carry = '';
  let carryAt = 0;
  let base = 0;
  for (let f = chunk.first; ; f++) {
    if (f === chunk.end) stop = base;
    const buf = frames(f);
    if (!buf) break;
    for (let pos = 0; pos < buf.length; ) {
      let end = Math.min(pos + SLICE, buf.length);
      if (end < buf.length) {
        const nl = buf.lastIndexOf(10, end - 1);
        if (nl >= pos) end = nl + 1;
      }
      const text = carry + buf.toString('latin1', pos, end);
      const textAt = carry ? carryAt : base + pos;
      let i = 0;
      for (let j = text.indexOf('\n'); j >= 0; i = j + 1, j = text.indexOf('\n', i)) {
        if (state === 'partial') {
          state = 'seek';
          continue;
        }
        if (text.startsWith(EVENT, i)) {
          if (textAt + i - 1 >= stop) return counter.stats;
          state = 'in';
        }
        if (state === 'in') counter.line(text.slice(i, j));
      }
      carry = text.slice(i);
      carryAt = textAt + i;
      pos = end;
    }
    base += buf.length;
  }
  // end of the data: a last line without a newline is cut off (a sliced file) and left out
  return counter.stats;
}

/** Frame reader over a file descriptor and its frame index. */
export function fileFrames(readAt: (buf: Buffer, offset: number) => void, offsets: readonly number[], sizes: readonly number[]): FrameSource {
  return (i) => {
    if (i >= offsets.length) return null;
    const buf = Buffer.allocUnsafe(sizes[i]!);
    readAt(buf, offsets[i]!);
    return zlib.zstdDecompressSync(buf);
  };
}
