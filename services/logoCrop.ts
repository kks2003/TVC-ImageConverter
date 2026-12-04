// "Logo save": trims empty columns (X) and/or rows (Y) around the image
// before export. A pixel is empty when it has the background colour or is
// masked as transparent.

export interface CropBox { x: number; y: number; w: number; h: number }

// Pixels per byte in the TVC video RAM layout; BIN rows must start and end
// on a byte, so X crops are widened to these boundaries.
export const bytePixelAlign = (mode: 'tvc-16' | 'tvc-4' | 'tvc-2' | 'tvc256k'): number =>
  mode === 'tvc-2' ? 8 : mode === 'tvc-4' ? 4 : 2;

// Bounding box of the non-empty pixels, trimmed only along the requested
// axes. Returns null when every pixel is empty.
export const findContentBox = (
  indices: Uint8Array, mask: Uint8Array | null, w: number, h: number, bgIndex: number,
  cropX: boolean, cropY: boolean, alignX = 1,
): CropBox | null => {
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (indices[i] === bgIndex || (mask && mask[i] === 1)) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;
  let x0 = 0, x1 = w - 1, y0 = 0, y1 = h - 1;
  if (cropX) {
    x0 = Math.floor(minX / alignX) * alignX;
    x1 = Math.min(w - 1, Math.ceil((maxX + 1) / alignX) * alignX - 1);
  }
  if (cropY) { y0 = minY; y1 = maxY; }
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
};

// Copies the box out of a w-wide image with `channels` values per pixel.
export const cropPixels = <T extends Uint8Array | Uint8ClampedArray>(src: T, w: number, box: CropBox, channels = 1): T => {
  const out = new (src.constructor as { new (n: number): T })(box.w * box.h * channels);
  for (let y = 0; y < box.h; y++) {
    const from = ((box.y + y) * w + box.x) * channels;
    out.set(src.subarray(from, from + box.w * channels) as never, y * box.w * channels);
  }
  return out;
};

// Index (from `candidates`) of the palette colour nearest to `hex` - the same
// mapping the converter uses for the composition background.
export const nearestPaletteIndex = (hex: string, palette: string[], candidates: number[]): number => {
  const p = (h: string) => [1, 3, 5].map((o) => parseInt(h.slice(o, o + 2), 16));
  const [r, g, b] = p(hex);
  let best = candidates[0] ?? 0, bestD = Infinity;
  for (const i of candidates) {
    const [pr, pg, pb] = p(palette[i]);
    const d = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2;
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
};
