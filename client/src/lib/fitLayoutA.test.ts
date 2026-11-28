import { describe, expect, it } from 'vitest';
import { COL_A, COL_B, fitLayoutA } from './fitLayoutA';

// <main>'s content box for a viewport: the header (56px) and main's padding (2 × 16px) off
const main = (w: number, h: number) => fitLayoutA(w - 32, h - 56 - 32);
const used = (f: ReturnType<typeof fitLayoutA>) => 36 + f.board + 20 + (f.mode === 'wide' ? COL_A + 20 + COL_B : COL_A) * f.z;

describe('fitLayoutA', () => {
  it('a short, wide laptop screen: two side columns, a full-height board, the panels zoomed up', () => {
    const f = main(1920, 868);
    expect(f.mode).toBe('wide');
    expect(f.board).toBeGreaterThan(660);
    expect(f.z).toBeGreaterThanOrEqual(1.2);
    expect(used(f)).toBeLessThanOrEqual(1920 - 32);
  });

  it('never wider than the screen; at narrow widths the zoom gives way first', () => {
    for (const [w, h] of [[1024, 700], [1280, 720], [1366, 768], [1536, 754], [1440, 900], [2560, 1300]] as const) {
      const f = main(w, h);
      expect(used(f), `${w}x${h}`).toBeLessThanOrEqual(w - 32 + 1);
      expect(f.board).toBeGreaterThanOrEqual(300);
      expect(f.z).toBeGreaterThanOrEqual(1);
    }
    expect(main(1366, 768).z).toBe(1);
  });

  it('a narrow screen keeps one side column (controls under the board)', () => {
    expect(main(1024, 700).mode).toBe('stack');
  });

  it('the board stops at 780px, the zoom at 1.25', () => {
    const f = main(3840, 2000);
    expect(f.board).toBe(780);
    expect(f.z).toBe(1.25);
  });

  it('a tall screen: the side columns are only as tall as the board column, not the whole screen', () => {
    const f = main(2560, 1313);
    expect(f.board).toBe(780);
    expect(f.col).toBeLessThan(1313 - 56 - 32 - 200);
    expect(f.col).toBeGreaterThanOrEqual(f.board);
    // a laptop: the board fills the height, so do the columns
    const l = main(1920, 868);
    expect(l.col).toBeGreaterThan(868 - 56 - 32 - 4);
  });
});
