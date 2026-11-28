// Sizes for layout A (layouts/BoardFirstLayout.vue) from the content box of its <main> (CSS px, padding excluded).
// Two arrangements; the one with the bigger board wins (ties: wide):
// - 'stack': board column = players, board, move controls, eval graph; one side column next to it
//   (summary, verdict, "Moves here", move list) — narrow screens (1280×720).
// - 'wide': the controls and graph leave the board column, so the board takes the full height; two side columns:
//   this move (summary, verdict, "Moves here", and at its bottom the controls + graph, next to the board) and the
//   move list. Short, wide laptop screens: their width goes to the panels instead of empty background.
// The side columns are zoomed as a whole (z: text, glyphs, buttons) in proportion to the height, up to MAX_Z; the
// player bars by a milder zp. When width is short the zoom drops (down to 1) before the board shrinks.

// col: the board column's height (players + board, + the controls under it in 'stack'). The side columns are held to
// it, so on a tall screen where the board stops at MAX_BOARD they don't run on below it (the block is centred instead).
export type FitA = { mode: 'stack' | 'wide'; board: number; z: number; zp: number; col: number };

const GAP = 20; // gap-5 between the columns
const EVAL = 36; // eval bar + its gap, left of the board
const BAR = 36; // a player bar (h-9) at zoom 1
const BARS_GAP = 8; // board column: 2 × (gap-2 − mt-1)
const CONTROLS = 112; // stack: nav (36) + graph (52) + 3 × gap-2 (24) under the board
export const COL_A = 380; // the side column (stack) / the "this move" column (wide), at zoom 1
export const COL_B = 280; // the move list column (wide), at zoom 1
const MIN_BOARD = 300;
const MAX_BOARD = 780;
const MAX_Z = 1.25;
// zoom per px of height: the column next to the board must still hold everything in it at its minimum heights.
const H_PER_Z = { stack: 680, wide: 620 }; // wide: the controls in two rows (44 + 8 + 44)

const round2 = (x: number) => Math.round(x * 100) / 100;

function fit(mode: FitA['mode'], w: number, h: number): FitA {
  const cols = mode === 'wide' ? COL_A + GAP + COL_B : COL_A;
  const under = mode === 'wide' ? 0 : CONTROLS;
  const zpOf = (z: number) => 1 + (z - 1) * 0.5;
  let z = Math.min(MAX_Z, Math.max(1, h / H_PER_Z[mode]));
  const byHeight = (zz: number) => Math.min(MAX_BOARD, h - 2 * BAR * zpOf(zz) - BARS_GAP - under);
  // width left for the columns with a full-height board; short → they give up zoom first
  z = Math.floor(Math.min(z, Math.max(1, (w - EVAL - GAP - byHeight(z)) / cols)) * 100) / 100;
  const board = Math.max(MIN_BOARD, Math.floor(Math.min(byHeight(z), w - EVAL - GAP - cols * z)));
  const zp = round2(zpOf(z));
  const col = Math.min(h, Math.ceil(board + 2 * BAR * zp + BARS_GAP + under));
  return { mode, board, z: round2(z), zp, col };
}

export function fitLayoutA(w: number, h: number): FitA {
  const wide = fit('wide', w, h);
  const stack = fit('stack', w, h);
  return wide.board >= stack.board ? wide : stack;
}
