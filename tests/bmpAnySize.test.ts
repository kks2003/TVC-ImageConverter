import { describe, expect, it } from 'vitest';
import { decodeTVCBmpAs, encodeBMP, encodeBMP4bpp, guessBmpLayout, readBmpInfo } from '../services/bmpEncoder';
import { FIXED_PALETTE } from '../services/palette';

const rgbaOf = (idx: Uint8Array) => {
  const out = new Uint8ClampedArray(idx.length * 4);
  idx.forEach((p, i) => { const h = FIXED_PALETTE[p]; out.set([parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16), 255], i * 4); });
  return out;
};
const pattern = (w: number, h: number, colors: number[]) => Uint8Array.from({ length: w * h }, (_, i) => colors[(i * 5 + (i >> 4)) % colors.length]);
const ALL = Array.from({ length: 15 }, (_, i) => i);

describe('BMP of any size', () => {
  it('reads the header', async () => {
    const buf = await encodeBMP(96, 40, rgbaOf(pattern(96, 40, ALL)), 1).arrayBuffer();
    expect(readBmpInfo(buf)).toMatchObject({ width: 96, height: 40, bpp: 24 });
    expect(readBmpInfo(new ArrayBuffer(10))).toBeNull();
  });

  it('16 colours, 1:1 and 2:1 BMP, round-trip at a custom size', async () => {
    const idx = pattern(70, 33, ALL);
    for (const ratio of [1, 2]) {
      const buf = await encodeBMP(70, 33, rgbaOf(idx), ratio).arrayBuffer();
      const d = decodeTVCBmpAs(buf, FIXED_PALETTE, 'tvc-16', ratio === 2)!;
      expect([d.width, d.height, d.pixelAspectX, d.mode]).toEqual([70, 33, 2, 'tvc-16']);
      expect(Array.from(d.indices)).toEqual(Array.from(idx));
    }
  });

  it('4 and 2 colours keep their active colours', async () => {
    for (const [mode, colors] of [['tvc-4', [0, 4, 13, 14]], ['tvc-2', [1, 13]]] as const) {
      const idx = pattern(64, 21, [...colors]);
      const buf = await encodeBMP(64, 21, rgbaOf(idx), 1).arrayBuffer();
      const d = decodeTVCBmpAs(buf, FIXED_PALETTE, mode)!;
      expect(d.activeColors).toEqual([...colors]);
      expect(Array.from(d.indices)).toEqual(Array.from(idx));
    }
  });

  it('4-bit (TVC256k) BMP of a custom size, incl. odd width', async () => {
    const idx = pattern(37, 19, ALL);
    const buf = await encodeBMP4bpp(37, 19, idx).arrayBuffer();
    const d = decodeTVCBmpAs(buf, FIXED_PALETTE, 'tvc-16')!; // 4-bit is always 256k
    expect([d.width, d.height, d.mode]).toEqual([37, 19, 'tvc256k']);
    expect(Array.from(d.indices)).toEqual(Array.from(idx));
  });

  it('guesses the layout from the file name, else from the content', async () => {
    const idx16 = pattern(48, 20, ALL);
    const b11 = await encodeBMP(48, 20, rgbaOf(idx16), 1).arrayBuffer();
    const b21 = await encodeBMP(48, 20, rgbaOf(idx16), 2).arrayBuffer();
    expect(guessBmpLayout(b21, 'logo_16c_48x20_2_1.bmp', FIXED_PALETTE, 'tvc-4')).toEqual({ mode: 'tvc-16', doubled: true, certain: true });
    expect(guessBmpLayout(b11, 'logo_16c_48x20_1_1.bmp', FIXED_PALETTE, 'tvc-4')).toEqual({ mode: 'tvc-16', doubled: false, certain: true });
    expect(guessBmpLayout(b21, 'pic.bmp', FIXED_PALETTE, 'tvc-16')).toEqual({ mode: 'tvc-16', doubled: true, certain: false });
    const b4 = await encodeBMP(40, 10, rgbaOf(pattern(40, 10, [0, 4, 13, 14])), 1).arrayBuffer();
    expect(guessBmpLayout(b4, 'logo_4c_40x10.bmp', FIXED_PALETTE, 'tvc-16')).toEqual({ mode: 'tvc-4', doubled: false, certain: true });
    expect(guessBmpLayout(b4, 'x.bmp', FIXED_PALETTE, 'tvc-16')!.mode).toBe('tvc-4');
    const k = await encodeBMP4bpp(30, 10, pattern(30, 10, ALL)).arrayBuffer();
    expect(guessBmpLayout(k, 'x.bmp', FIXED_PALETTE, 'tvc-16')).toEqual({ mode: 'tvc256k', doubled: false, certain: true });
  });
});

import { bmpColorStats, usesOnlyTvcColors, nearestIndexForRgb } from '../services/bmpEncoder';

describe('BMP colour mapping', () => {
  const rgba = (cols: number[][]) => new Uint8ClampedArray(cols.flatMap((c) => [...c, 255]));
  it('counts colours, detects non-TVC colours and applies a mapping', async () => {
    // 4x1: two pixels of an off-palette orange, one TVC red, one TVC white
    const buf = await encodeBMP(4, 1, rgba([[250, 130, 20], [250, 130, 20], [255, 0, 0], [255, 255, 255]]), 1).arrayBuffer();
    const stats = bmpColorStats(buf)!;
    expect(stats[0]).toEqual({ rgb: 0xfa8214, count: 2 });
    expect(usesOnlyTvcColors(stats, FIXED_PALETTE)).toBe(false);
    expect(usesOnlyTvcColors(stats.slice(1), FIXED_PALETTE)).toBe(true);
    const map = new Map([[0xfa8214, 13]]); // orange -> yellow
    const d = decodeTVCBmpAs(buf, FIXED_PALETTE, 'tvc-16', false, map)!;
    expect(Array.from(d.indices)).toEqual([13, 13, 5, 14]);
    expect(nearestIndexForRgb(0x020202, FIXED_PALETTE)).toBe(15);
  });
});

import { normalizeBmp, readBmpInfo as info2, decodeTVCBmp } from '../services/bmpEncoder';

// Minimal paletted BMP writer for tests (bottom-up, BI_RGB).
const palettedBmp = (w: number, h: number, bpp: 1 | 4 | 8, pal: number[][], px: (x: number, y: number) => number) => {
  const n = pal.length, row = Math.floor((bpp * w + 31) / 32) * 4, off = 54 + n * 4;
  const buf = new ArrayBuffer(off + row * h), v = new DataView(buf), d = new Uint8Array(buf);
  d[0] = 0x42; d[1] = 0x4d; v.setUint32(2, buf.byteLength, true); v.setUint32(10, off, true); v.setUint32(14, 40, true);
  v.setInt32(18, w, true); v.setInt32(22, h, true); v.setUint16(26, 1, true); v.setUint16(28, bpp, true); v.setUint32(46, n, true);
  pal.forEach((c, i) => { d[54 + i * 4] = c[2]; d[55 + i * 4] = c[1]; d[56 + i * 4] = c[0]; });
  const per = 8 / bpp;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const r = h - 1 - y; d[off + r * row + Math.floor(x / per)] |= px(x, y) << ((per - 1 - (x % per)) * bpp);
  }
  return buf;
};

describe('paletted BMPs from other programs', () => {
  const pal = [[248, 246, 251], [11, 5, 2], [183, 126, 10], [250, 0, 0]];
  it('4-bit with its own palette becomes 24-bit with the real colours', () => {
    const buf = normalizeBmp(palettedBmp(6, 3, 4, pal, (x, y) => (x + y) % 4));
    expect(info2(buf)).toMatchObject({ width: 6, height: 3, bpp: 24 });
    const stats = bmpColorStats(buf)!;
    expect(stats.map((s) => s.rgb).sort()).toEqual([0xf8f6fb, 0x0b0502, 0xb77e0a, 0xfa0000].sort());
    expect(usesOnlyTvcColors(stats, FIXED_PALETTE)).toBe(false); // -> the colour dialog will ask
    // top-left pixel (x=0,y=0) is palette entry 0
    const d = decodeTVCBmpAs(buf, FIXED_PALETTE, 'tvc-16', false, new Map([[0xf8f6fb, 14], [0x0b0502, 0], [0xb77e0a, 9], [0xfa0000, 5]]))!;
    expect(Array.from(d.indices.slice(0, 6))).toEqual([14, 0, 9, 5, 14, 0]);
  });
  it('8-bit and 1-bit are converted too', () => {
    const b8 = normalizeBmp(palettedBmp(5, 2, 8, pal, (x) => x % 4));
    expect(info2(b8)?.bpp).toBe(24);
    const b1 = normalizeBmp(palettedBmp(9, 2, 1, [[0, 0, 0], [255, 255, 255]], (x) => x & 1));
    expect(bmpColorStats(b1)!.length).toBe(2);
    expect(usesOnlyTvcColors(bmpColorStats(b1)!, FIXED_PALETTE)).toBe(true); // black/white are TVC colours
  });
  it("leaves this app's own TVC256k 4-bit export alone", async () => {
    const own = await encodeBMP4bpp(256, 240, pattern(256, 240, ALL)).arrayBuffer();
    expect(normalizeBmp(own)).toBe(own);
    expect(decodeTVCBmp(own, FIXED_PALETTE)!.mode).toBe('tvc256k');
  });
});
