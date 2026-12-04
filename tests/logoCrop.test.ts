import { describe, expect, it } from 'vitest';
import { bytePixelAlign, cropPixels, findContentBox, nearestPaletteIndex } from '../services/logoCrop';
import { FIXED_PALETTE } from '../services/palette';

// 10x6 image, background 0, content 5 at x 3..5, y 2..3
const W = 10, H = 6;
const img = () => { const a = new Uint8Array(W * H); for (let y = 2; y <= 3; y++) for (let x = 3; x <= 5; x++) a[y * W + x] = 5; return a; };

describe('logo crop', () => {
  it('crops X and Y to the content', () => {
    expect(findContentBox(img(), null, W, H, 0, true, true)).toEqual({ x: 3, y: 2, w: 3, h: 2 });
  });
  it('crops only the requested axis', () => {
    expect(findContentBox(img(), null, W, H, 0, false, true)).toEqual({ x: 0, y: 2, w: 10, h: 2 });
    expect(findContentBox(img(), null, W, H, 0, true, false)).toEqual({ x: 3, y: 0, w: 3, h: 6 });
  });
  it('widens X to byte boundaries', () => {
    expect(findContentBox(img(), null, W, H, 0, true, true, 2)).toEqual({ x: 2, y: 2, w: 4, h: 2 });
    expect(findContentBox(img(), null, W, H, 0, true, true, 4)).toEqual({ x: 0, y: 2, w: 8, h: 2 });
    expect(findContentBox(img(), null, W, H, 0, true, true, 8)).toEqual({ x: 0, y: 2, w: 8, h: 2 });
    const edge = new Uint8Array(W * H); edge[W + 9] = 3; // content in the last column
    expect(findContentBox(edge, null, W, H, 0, true, true, 4)).toEqual({ x: 8, y: 1, w: 2, h: 1 }); // clamped to width
  });
  it('treats masked pixels as empty and returns null for an empty image', () => {
    const a = img(); const m = new Uint8Array(W * H); m[2 * W + 3] = 1; m[3 * W + 3] = 1;
    expect(findContentBox(a, m, W, H, 0, true, true)).toEqual({ x: 4, y: 2, w: 2, h: 2 });
    expect(findContentBox(new Uint8Array(W * H), null, W, H, 0, true, true)).toBeNull();
  });
  it('cropPixels copies the box (1 and 4 channels)', () => {
    const box = { x: 3, y: 2, w: 3, h: 2 };
    expect(Array.from(cropPixels(img(), W, box))).toEqual([5, 5, 5, 5, 5, 5]);
    const rgba = new Uint8ClampedArray(W * H * 4).map((_, i) => i % 256);
    const c = cropPixels(rgba, W, box, 4);
    expect(c).toBeInstanceOf(Uint8ClampedArray);
    expect(Array.from(c.slice(0, 4))).toEqual(Array.from(rgba.slice((2 * W + 3) * 4, (2 * W + 3) * 4 + 4)));
  });
  it('alignment per mode and background colour lookup', () => {
    expect([bytePixelAlign('tvc-16'), bytePixelAlign('tvc-4'), bytePixelAlign('tvc-2'), bytePixelAlign('tvc256k')]).toEqual([2, 4, 8, 2]);
    expect(nearestPaletteIndex('#000000', FIXED_PALETTE, FIXED_PALETTE.map((_, i) => i))).toBe(0);
    expect(nearestPaletteIndex('#101010', FIXED_PALETTE, [4, 14])).toBe(4); // nearest among the active colours
  });
});
