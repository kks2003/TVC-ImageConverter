export type TextFont = 'mono' | 'sans' | 'pixel';

const FONT_FAMILY: Record<'mono' | 'sans', string> = {
  mono: "'JetBrains Mono', ui-monospace, monospace",
  sans: "Inter, system-ui, sans-serif",
};

export interface RasterText {
  w: number;
  h: number;
  opaque: Uint8Array; // 1 = glyph pixel, w*h
}

// Renders `text` with a browser font and thresholds it onto the TVC pixel
// grid. `pixelAspectX` is the width of one TVC pixel in square pixels (2 in
// the 16-colour mode), so letters keep their shape on screen instead of
// coming out twice as wide. Returns null for empty/blank text.
export const rasterizeText = (
  text: string, sizePx: number, font: TextFont, bold: boolean, pixelAspectX = 1,
): RasterText | null => {
  if (!text.trim()) return null;
  if (font === 'pixel') return rasterizePixelFont(text, Math.max(1, Math.round(sizePx / 6)));
  const fontSpec = `${bold ? 700 : 400} ${sizePx}px ${FONT_FAMILY[font]}`;
  const probe = document.createElement('canvas').getContext('2d');
  if (!probe) return null;
  probe.font = fontSpec;
  const lines = text.split('\n');
  // Measure real ink extents so accents above capitals (Á, Ő...) and
  // descenders are never clipped.
  const metrics = lines.map((l) => probe.measureText(l || ' '));
  const ascent = Math.ceil(Math.max(sizePx * 0.8, ...metrics.map((m) => m.actualBoundingBoxAscent || 0)));
  const descent = Math.ceil(Math.max(sizePx * 0.2, ...metrics.map((m) => m.actualBoundingBoxDescent || 0)));
  const lineH = ascent + descent + 1;
  const sqW = Math.ceil(Math.max(...metrics.map((m) => Math.max(m.width, (m.actualBoundingBoxRight || 0) + (m.actualBoundingBoxLeft || 0))))) + 4;
  // Draw at square-pixel resolution, then merge each run of `pixelAspectX`
  // square pixels into one TVC pixel (lit if any part is inked), so thin
  // strokes and accents survive the 2:1 pixels of the 16-colour mode.
  const sw = sqW + (sqW % pixelAspectX ? pixelAspectX - (sqW % pixelAspectX) : 0);
  const w = Math.max(1, sw / pixelAspectX);
  const h = lineH * lines.length + 2;

  const canvas = document.createElement('canvas');
  canvas.width = sw;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.font = fontSpec;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#fff';
  lines.forEach((line, i) => ctx.fillText(line, 2, 1 + ascent + i * lineH));
  const sq = ctx.getImageData(0, 0, sw, h).data;
  const alpha = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let a = 0;
    for (let k = 0; k < pixelAspectX; k++) a = Math.max(a, sq[(y * sw + x * pixelAspectX + k) * 4 + 3]);
    alpha[(y * w + x) * 4 + 3] = a;
  }

  // Threshold, then trim empty borders.
  let minX = w, minY = h, maxX = -1, maxY = -1;
  const full = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (alpha[(y * w + x) * 4 + 3] >= 128) {
      full[y * w + x] = 1;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;
  const tw = maxX - minX + 1, th = maxY - minY + 1;
  const opaque = new Uint8Array(tw * th);
  for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) opaque[y * tw + x] = full[(y + minY) * w + (x + minX)];
  return { w: tw, h: th, opaque };
};

// --- Pixel 3x5 font -------------------------------------------------------
// The 3x5 bitmap font (plus one row for accents) from the Sniper-TVC game
// (github.com/kks2003/Sniper-TVC, tools/gen.py). Upper case only: lower case
// is drawn in upper case. On the 16-colour mode's 2:1 pixels each glyph
// looks about square, so it stays readable at the smallest size.
const PIXEL_FONT: Record<string, string[]> = {
  ' ': ['...', '...', '...', '...', '...'],
  '0': ['###', '#.#', '#.#', '#.#', '###'],
  '1': ['.#.', '##.', '.#.', '.#.', '###'],
  '2': ['##.', '..#', '.#.', '#..', '###'],
  '3': ['##.', '..#', '.#.', '..#', '##.'],
  '4': ['#.#', '#.#', '###', '..#', '..#'],
  '5': ['###', '#..', '##.', '..#', '##.'],
  '6': ['.##', '#..', '###', '#.#', '###'],
  '7': ['###', '..#', '.#.', '.#.', '.#.'],
  '8': ['###', '#.#', '###', '#.#', '###'],
  '9': ['###', '#.#', '###', '..#', '##.'],
  'A': ['.#.', '#.#', '###', '#.#', '#.#'],
  'B': ['##.', '#.#', '##.', '#.#', '##.'],
  'C': ['.##', '#..', '#..', '#..', '.##'],
  'D': ['##.', '#.#', '#.#', '#.#', '##.'],
  'E': ['###', '#..', '##.', '#..', '###'],
  'F': ['###', '#..', '##.', '#..', '#..'],
  'G': ['.##', '#..', '#.#', '#.#', '.##'],
  'H': ['#.#', '#.#', '###', '#.#', '#.#'],
  'I': ['###', '.#.', '.#.', '.#.', '###'],
  'J': ['..#', '..#', '..#', '#.#', '.#.'],
  'K': ['#.#', '#.#', '##.', '#.#', '#.#'],
  'L': ['#..', '#..', '#..', '#..', '###'],
  'M': ['#.#', '###', '###', '#.#', '#.#'],
  'N': ['##.', '#.#', '#.#', '#.#', '#.#'],
  'O': ['.#.', '#.#', '#.#', '#.#', '.#.'],
  'P': ['##.', '#.#', '##.', '#..', '#..'],
  'Q': ['.#.', '#.#', '#.#', '##.', '.##'],
  'R': ['##.', '#.#', '##.', '#.#', '#.#'],
  'S': ['.##', '#..', '.#.', '..#', '##.'],
  'T': ['###', '.#.', '.#.', '.#.', '.#.'],
  'U': ['#.#', '#.#', '#.#', '#.#', '###'],
  'V': ['#.#', '#.#', '#.#', '#.#', '.#.'],
  'W': ['#.#', '#.#', '###', '###', '#.#'],
  'X': ['#.#', '#.#', '.#.', '#.#', '#.#'],
  'Y': ['#.#', '#.#', '.#.', '.#.', '.#.'],
  'Z': ['###', '..#', '.#.', '#..', '###'],
  ':': ['...', '.#.', '...', '.#.', '...'],
  '/': ['..#', '..#', '.#.', '#..', '#..'],
  '-': ['...', '...', '###', '...', '...'],
  '!': ['.#.', '.#.', '.#.', '...', '.#.'],
  '.': ['...', '...', '...', '...', '.#.'],
  ',': ['...', '...', '...', '.#.', '#..'],
  '?': ['##.', '..#', '.#.', '...', '.#.'],
  '(': ['..#', '.#.', '.#.', '.#.', '..#'],
  ')': ['#..', '.#.', '.#.', '.#.', '#..'],
  '+': ['...', '.#.', '###', '.#.', '...'],
  '=': ['...', '###', '...', '###', '...'],
  '{': ['...', '#.#', '###', '###', '.#.'],
  '}': ['.#.', '###', '###', '###', '###'],
  '|': ['.#.', '#.#', '#.#', '#.#', '###'],
  '*': ['#.#', '.#.', '###', '.#.', '#.#'],
  "'": ['.#.', '.#.', '...', '...', '...'],
};
// Accented capitals: base letter + accent row. Ő/Ű get the double mark.
const PIXEL_ACCENTS: Record<string, [string, string]> = {
  'Á': ['A', '..#'], 'É': ['E', '..#'], 'Í': ['I', '..#'], 'Ó': ['O', '..#'],
  'Ö': ['O', '#.#'], 'Ő': ['O', '#.#'], 'Ú': ['U', '..#'], 'Ü': ['U', '#.#'], 'Ű': ['U', '#.#'],
};
export const PIXEL_FONT_GLYPH_H = 6; // accent row + 5 rows

// Rows of one glyph (6 strings of '.'/'#', width 3); unknown characters are blank.
export const pixelGlyph = (ch: string): string[] => {
  const up = ch.toUpperCase();
  const acc = PIXEL_ACCENTS[up];
  if (acc) return [acc[1], ...PIXEL_FONT[acc[0]]];
  return ['...', ...(PIXEL_FONT[up] ?? PIXEL_FONT[' '])];
};

// Renders text with the pixel font directly on the TVC pixel grid, every font
// pixel `scale` x `scale` TVC pixels, 1 pixel (scaled) between letters and lines.
export const rasterizePixelFont = (text: string, scale = 1): RasterText | null => {
  if (!text.trim()) return null;
  const s = Math.max(1, Math.floor(scale));
  const lines = text.split('\n');
  const cols = Math.max(...lines.map((l) => Array.from(l).length));
  const w = Math.max(1, (cols * 4 - 1) * s), lineH = (PIXEL_FONT_GLYPH_H + 1) * s;
  const h = lines.length * lineH - s;
  const full = new Uint8Array(w * h);
  lines.forEach((line, li) => {
    Array.from(line).forEach((ch, ci) => {
      pixelGlyph(ch).forEach((row, ry) => {
        for (let rx = 0; rx < 3; rx++) {
          if (row[rx] !== '#') continue;
          for (let dy = 0; dy < s; dy++) for (let dx = 0; dx < s; dx++) {
            full[(li * lineH + ry * s + dy) * w + ci * 4 * s + rx * s + dx] = 1;
          }
        }
      });
    });
  });
  return trimOpaque(full, w, h);
};

// Crops a w*h opaque map to its set pixels.
const trimOpaque = (full: Uint8Array, w: number, h: number): RasterText | null => {
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!full[y * w + x]) continue;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  if (maxX < 0) return null;
  const tw = maxX - minX + 1, th = maxY - minY + 1;
  const opaque = new Uint8Array(tw * th);
  for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) opaque[y * tw + x] = full[(y + minY) * w + (x + minX)];
  return { w: tw, h: th, opaque };
};
