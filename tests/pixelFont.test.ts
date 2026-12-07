import { describe, expect, it } from 'vitest';
import { pixelGlyph, rasterizePixelFont } from '../services/textRaster';

const draw = (r: { w: number; h: number; opaque: Uint8Array }) =>
  Array.from({ length: r.h }, (_, y) => Array.from({ length: r.w }, (_, x) => (r.opaque[y * r.w + x] ? '#' : '.')).join(''));

describe('Sniper-TVC pixel font', () => {
  it('glyphs: accent row + 5 rows, lower case as upper, unknown blank', () => {
    expect(pixelGlyph('A')).toEqual(['...', '.#.', '#.#', '###', '#.#', '#.#']);
    expect(pixelGlyph('a')).toEqual(pixelGlyph('A'));
    expect(pixelGlyph('Á')[0]).toBe('..#');
    expect(pixelGlyph('ő')).toEqual(['#.#', '.#.', '#.#', '#.#', '#.#', '.#.']);
    expect(pixelGlyph('€')).toEqual(['...', '...', '...', '...', '...', '...']);
  });
  it('renders text with 1 px letter spacing, trimmed', () => {
    expect(draw(rasterizePixelFont('TV')!)).toEqual([
      '###.#.#',
      '.#..#.#',
      '.#..#.#',
      '.#..#.#',
      '.#...#.',
    ]);
  });
  it('keeps the accent row and scales by whole pixels', () => {
    const r = rasterizePixelFont('É', 2)!;
    expect([r.w, r.h]).toEqual([6, 12]);
    expect(draw(rasterizePixelFont('É')!)[0]).toBe('..#');
  });
  it('multi-line and blank text', () => {
    expect(rasterizePixelFont('A\nB')!.h).toBe(12); // 5 + 1 gap + accent row + 5
    expect(rasterizePixelFont('   ')).toBeNull();
  });
});
