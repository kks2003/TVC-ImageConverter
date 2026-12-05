import { BIN_DEFAULT_WIDTH, BIN_PIXELS_PER_BYTE, TVCEditorMode } from './bmpEncoder';

export interface BinLayoutGuess { mode: TVCEditorMode; width: number; height: number }

// Best first guess for a raw BIN of unknown size: mode and size from this
// app's file names when present ("_16c", "_4c", "_2c", "_256k", and the
// "_WxH" the logo save adds), otherwise the editor's current mode; the
// height is whatever the byte count gives at that width.
export const guessBinLayout = (byteLength: number, fileName: string, currentMode: TVCEditorMode): BinLayoutGuess => {
  const name = fileName.toLowerCase();
  const m = name.match(/_(16c|4c|2c|256k)(?=[_.])/);
  const mode: TVCEditorMode = m
    ? ({ '16c': 'tvc-16', '4c': 'tvc-4', '2c': 'tvc-2', '256k': 'tvc256k' } as const)[m[1] as '16c' | '4c' | '2c' | '256k']
    : currentMode;
  const size = name.match(/_(\d{1,4})x(\d{1,4})(?=[_.])/);
  if (size) {
    const width = +size[1], height = +size[2];
    if (width > 0 && height > 0) return { mode, width, height };
  }
  return { mode, ...sizeForMode(mode, byteLength) };
};

// Full-screen width of the mode, and as many rows as the bytes fill (at least 1).
export const sizeForMode = (mode: TVCEditorMode, byteLength: number) => {
  const width = BIN_DEFAULT_WIDTH[mode];
  const stride = Math.ceil(width / BIN_PIXELS_PER_BYTE[mode]);
  return { width, height: Math.max(1, Math.floor(byteLength / stride)) };
};
