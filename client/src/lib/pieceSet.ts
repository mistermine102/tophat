// The Tophat piece set: Staunton pieces drawn like the rest of the page (an ink outline, flat two-tone shading, cream
// and chocolate). Each piece is a few chunky planes, each outlined, stacked on one shared base (the king set the
// language; he wears the logo's top hat); inner lines and eyes go on top. The style (outline, shading, colours) is applied here,
// so one change restyles the whole set. The pieces are served to chessground as CSS background images
// (pieceSetCss); roles without a design keep chessground's cburnett art.
//
// Coordinates: a 100×100 square, x = 50 the axis, the pieces standing on the base at y = 74–86.5.

export type Role = 'pawn' | 'knight' | 'bishop' | 'rook' | 'queen' | 'king';
export type PieceColor = 'white' | 'black';

const f = (n: number) => +n.toFixed(2);
type Pt = [number, number];

export interface Design {
  /** Filled, outlined shapes (path data), back to front. */
  parts: string[];
  /** Indexes of parts filled in the accent colour (the king's hat band) instead of the piece colour. */
  accent?: number[];
  /** Inner lines (path data), stroked in the detail colour. */
  lines?: string[];
  /** Small filled marks (eyes, nostrils) in the detail colour. */
  dots?: string[];
  /** Shade offset for this piece (the light comes from the upper left). */
  shade?: Pt;
}

/** A rounded rectangle as path data. */
function rrect(x: number, y: number, w: number, h: number, r: number): string {
  return `M${f(x + r)} ${f(y)}H${f(x + w - r)}A${r} ${r} 0 0 1 ${f(x + w)} ${f(y + r)}V${f(y + h - r)}A${r} ${r} 0 0 1 ${f(x + w - r)} ${f(y + h)}H${f(x + r)}A${r} ${r} 0 0 1 ${f(x)} ${f(y + h - r)}V${f(y + r)}A${r} ${r} 0 0 1 ${f(x + r)} ${f(y)}Z`;
}

// The set's language (the king's): straight-sided planes (trapezoids, wide at the top), a few rounded bars, inner cut
// lines, each part outlined and stacked on one base. No perfect circles: rounded shapes are drawn (an egg, a curled
// brim), so the pieces look drawn rather than put together from shapes.
const BASE = rrect(22, 74, 56, 12.5, 6.25);

/** Moves every point of a path written with M/L/Q/C/Z only. */
function tx(d: string, fn: (p: Pt) => Pt): string {
  return d.replace(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g, (_, x: string, y: string) => fn([+x, +y]).map(f).join(' '));
}

/** Turns a point `deg` degrees about `c`. */
function rotate(deg: number, c: Pt): (p: Pt) => Pt {
  const a = (deg * Math.PI) / 180;
  return ([x, y]) => [c[0] + (x - c[0]) * Math.cos(a) - (y - c[1]) * Math.sin(a), c[1] + (x - c[0]) * Math.sin(a) + (y - c[1]) * Math.cos(a)];
}

// ---------------------------------------------------------------- king

// The Tophat mark's top hat (components/TophatMark.vue), drawn at y = 25 for its brim: a crown a little wider at the
// top, a band (in the accent colour, like the logo's) and a curled brim. Tilted, like the logo's.
const HAT_BRIM_Y = 27;
const hat = (d: string) => tx(tx(d, ([x, y]) => [50 + (x - 50) * 0.98, HAT_BRIM_Y + (y - 25) * 0.98]), rotate(-7, [50, HAT_BRIM_Y]));

// a top hat on a crown (wide at the top), a collar, a body widening to the base
const KING: Design = {
  parts: [
    'M38 52L31 76H69L62 52Z',
    BASE,
    'M31 27H69L62 46H38Z',
    rrect(31.5, 43, 37, 10, 5),
    hat('M39.6 24.5L38 3Q50 1.2 62 3L60.4 24.5Z'),
    hat('M38.85 13.2L61.15 13.2L60.4 24.5L39.6 24.5Z'),
    hat('M25.5 24.2Q50 19.2 74.5 24.2Q74.2 29.2 50 28.6Q25.8 29.2 25.5 24.2Z'),
  ],
  accent: [5],
  lines: ['M34 33H66'],
};

// ---------------------------------------------------------------- pawn

// the king without his crown, smaller: an egg-shaped head sitting in a dish (the king's crown, small, with its cut
// line), a body widening to a narrower base than the other pieces' (the pawn is the smallest piece)
const PAWN: Design = {
  parts: [
    'M40 56L33 76H67L60 56Z',
    rrect(24, 74, 52, 12.5, 6.25),
    'M50 23.24C58.55 23.24 64.4 29.22 64.4 36.58C64.4 41.64 61.7 45.32 57.65 47.62L42.35 47.62C38.3 45.32 35.6 41.64 35.6 36.58C35.6 29.22 41.45 23.24 50 23.24Z',
    'M32.5 45.5H67.5L61.5 56.5H38.5Z',
  ],
  lines: ['M36 50.5H64'],
};

// ---------------------------------------------------------------- knight

// angular planes: up the chest, in to the throat, the jaw cut, the chin and a square muzzle, the long straight face,
// one pointed ear, then the mane cut into the crest as four tufts flowing back (smaller down the neck) and the back.
// Inside: the cheek, a nostril, the line where the mane meets the neck, an almond eye.
const KNIGHT: Design = {
  parts: [
    'M30 76C31 69 36 62.5 42.5 57.5' + // chest
      'L39.5 53.5L23 60' + // the throat, under the jaw
      'Q16 62.5 13.5 57L11.5 49Q11 45 14 42.5' + // chin, mouth, nose
      'L32 19' + // face
      'L34.5 6L43.5 15.5' + // ear
      'Q53 11.5 61 15.5L56.5 20Q67.5 18.5 72.5 26.5L67.5 29.5Q76.5 32 78.5 41.5L74.5 43.5Q79 49 79 56L76.6 57.5' + // mane
      'C78 63.5 78.4 70 77.5 76Z', // back
    BASE,
  ],
  lines: ['M39.5 53.5C35 47 36 39.5 42 35', 'M15.5 47.5L19.5 45', 'M47 21C55 21 60.5 24 64 28.5'],
  dots: ['M27.5 30.5Q31 26.5 35.5 27Q33.5 31.5 27.5 30.5Z'],
  // flatter light: the long jaw would get a heavy band under it
  shade: [-5, -2],
};

// ---------------------------------------------------------------- the set

export const DESIGNS: Partial<Record<Role, Design>> = {
  pawn: PAWN,
  knight: KNIGHT,
  king: KING,
};

// ---------------------------------------------------------------- style

export interface PieceStyle {
  /** Outline width (in the 100-unit square). */
  outline: number;
  /** Flat shading: a darker crescent on each part's lower right. */
  shading: boolean;
  /** A solid ink "drop" under the piece, like the buttons' shadow. */
  drop: boolean;
  white: PiecePalette;
  black: PiecePalette;
}

export interface PiecePalette {
  fill: string;
  shade: string;
  ink: string;
  /** Inner lines and eyes. */
  detail: string;
  /** The king's hat band (the logo's rust), and its shade. */
  accent: string;
  accentShade: string;
}

const RUST = { accent: '#b4572f', accentShade: '#8f3d1f' };

export const WHITE_PALETTES = {
  paper: { fill: '#fffaf0', shade: '#ecdcbc', ink: '#4a2e1f', detail: '#4a2e1f', ...RUST },
  ivory: { fill: '#fff6e2', shade: '#e6cfa6', ink: '#3b2418', detail: '#3b2418', ...RUST },
} satisfies Record<string, PiecePalette>;

export const BLACK_PALETTES = {
  chocolate: { fill: '#5a3a28', shade: '#3e2617', ink: '#2e1b11', detail: '#f1e4c9', ...RUST },
  ink: { fill: '#3d2519', shade: '#2a170d', ink: '#24140b', detail: '#e9d6b4', ...RUST },
  // a rust body: the band in the cream detail colour instead
  rust: { fill: '#8f3d1f', shade: '#6a2a13', ink: '#3a1d10', detail: '#f6e3c8', accent: '#f6e3c8', accentShade: '#e2c9a6' },
} satisfies Record<string, PiecePalette>;

export const DEFAULT_STYLE: PieceStyle = {
  outline: 4.2,
  shading: true,
  drop: true,
  white: WHITE_PALETTES.paper,
  black: BLACK_PALETTES.chocolate,
};

/** The SVG for one piece, or null when the set has no design for it. */
export function pieceSvg(role: Role, color: PieceColor, style: PieceStyle = DEFAULT_STYLE): string | null {
  const d = DESIGNS[role];
  return d ? designSvg(d, color, style) : null;
}

export function designSvg(d: Design, color: PieceColor, style: PieceStyle = DEFAULT_STYLE): string {
  const p = style[color];
  const w = style.outline;
  const [sx, sy] = d.shade ?? [-4.5, -3.5];
  const defs: string[] = [];
  const out: string[] = [];
  const use = (i: number, attrs = '') => `<use href="#p${i}"${attrs ? ' ' + attrs : ''}/>`;
  d.parts.forEach((part, i) => defs.push(`<path id="p${i}" d="${part}"/>`));
  if (style.drop) {
    // the whole silhouette, outlined and moved down: shows as a solid ink lip under the base
    out.push(`<g transform="translate(0 3.2)" fill="${p.ink}" stroke="${p.ink}" stroke-width="${w}" stroke-linejoin="round">${d.parts.map((_, i) => use(i)).join('')}</g>`);
  }
  d.parts.forEach((_, i) => {
    const [fill, shade] = d.accent?.includes(i) ? [p.accent, p.accentShade] : [p.fill, p.shade];
    out.push(use(i, `fill="${fill}"`));
    if (style.shading) {
      // the part in the shade colour, then again in the fill colour moved towards the light: a crescent on the lower right
      defs.push(`<clipPath id="c${i}">${use(i)}</clipPath>`);
      out.push(`<g clip-path="url(#c${i})">${use(i, `fill="${shade}"`)}${use(i, `fill="${fill}" transform="translate(${sx} ${sy})"`)}</g>`);
    }
    out.push(use(i, `fill="none" stroke="${p.ink}" stroke-width="${w}" stroke-linejoin="round"`));
  });
  for (const l of d.lines ?? []) out.push(`<path d="${l}" fill="none" stroke="${p.detail}" stroke-width="${f(w * 0.72)}" stroke-linecap="round" stroke-linejoin="round"/>`);
  for (const dot of d.dots ?? []) out.push(`<path d="${dot}" fill="${p.detail}"/>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs>${defs.join('')}</defs>${out.join('')}</svg>`;
}

export function svgDataUri(svg: string): string {
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** CSS putting the set's pieces into chessground's <piece> elements under `scope` (other roles stay cburnett). */
export function pieceSetCss(scope: string, style: PieceStyle = DEFAULT_STYLE): string {
  const rules: string[] = [];
  for (const role of Object.keys(DESIGNS) as Role[]) {
    for (const color of ['white', 'black'] as const) {
      const svg = pieceSvg(role, color, style)!;
      rules.push(`html ${scope} piece.${role}.${color} { background-image: url("${svgDataUri(svg)}"); }`);
    }
  }
  return rules.join('\n');
}

/** Puts (or replaces) the set's CSS in the page, in a <style> element with this id. */
export function installPieceSet(id: string, scope: string, style: PieceStyle = DEFAULT_STYLE): void {
  let el = document.getElementById(id) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement('style');
    el.id = id;
    document.head.appendChild(el);
  }
  el.textContent = pieceSetCss(scope, style);
}
