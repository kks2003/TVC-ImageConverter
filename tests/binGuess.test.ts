import { describe, expect, it } from 'vitest';
import { guessBinLayout, sizeForMode } from '../services/binGuess';
import { binByteSize, decodeTVCBin, encodeEditorBin } from '../services/bmpEncoder';

describe('BIN of unknown size', () => {
  it('reads the mode from the file name and the height from the size', () => {
    expect(guessBinLayout(6400, 'tvc-image_edit_16c_2026-12-05_100sor.bin', 'tvc-4')).toEqual({ mode: 'tvc-16', width: 128, height: 100 });
    expect(guessBinLayout(6400, 'x_2c.bin', 'tvc-16')).toEqual({ mode: 'tvc-2', width: 512, height: 100 });
    expect(guessBinLayout(1600, 'logo_4c_96x40.bin', 'tvc-16')).toEqual({ mode: 'tvc-4', width: 96, height: 40 });
    expect(guessBinLayout(3000, 'logo_256k_60x100.bin.zx7', 'tvc-16')).toEqual({ mode: 'tvc256k', width: 60, height: 100 });
  });
  it('falls back to the current mode', () => {
    expect(guessBinLayout(6400, 'whatever.bin', 'tvc-4')).toEqual({ mode: 'tvc-4', width: 256, height: 100 });
    expect(sizeForMode('tvc256k', 10)).toEqual({ width: 256, height: 1 });
  });
  it('byte sizes per mode', () => {
    expect(binByteSize('tvc-16', 128, 100)).toBe(6400);
    expect(binByteSize('tvc-2', 512, 240)).toBe(15360);
    expect(binByteSize('tvc-16', 127, 1)).toBe(64); // partial byte rounds up
  });
  it('decodes a custom-size image and round-trips through the encoder', () => {
    for (const [mode, w, colors] of [['tvc-16', 128, undefined], ['tvc-4', 96, [0, 4, 13, 14]], ['tvc-2', 64, [1, 13]], ['tvc256k', 60, undefined]] as const) {
      const h = 37;
      const pal = colors ?? Array.from({ length: 15 }, (_, i) => i);
      const idx = Uint8Array.from({ length: w * h }, (_, i) => pal[(i * 7 + (i >> 3)) % pal.length]);
      const bin = encodeEditorBin(w, h, idx, null, mode, colors as number[] | undefined);
      expect(bin.length).toBe(binByteSize(mode, w, h));
      const d = decodeTVCBin(bin.buffer as ArrayBuffer, mode, colors as number[] | undefined, w, h);
      expect([d.width, d.height]).toEqual([w, h]);
      expect(Array.from(d.indices)).toEqual(Array.from(idx));
    }
  });
});
