import React, { useRef, useEffect, useState, useCallback } from 'react';
import {
  ArrowLeft, Pencil, Minus, Square, Circle, PaintBucket,
  ZoomIn, ZoomOut, Download, FolderOpen, Grid3x3, LayoutGrid, Crop, RotateCcw, Undo2, Redo2, Eye, EyeOff, Languages,
  FlipHorizontal, FlipVertical, ArrowUp, ArrowDown, ArrowRight, Check, X as XIcon, Type, Stamp, Copy, ClipboardPaste, Eraser, Move, Layers as LayersIcon, Plus, Trash2, Merge, ChevronUp, ChevronDown
} from 'lucide-react';
import { EMPTY_PIXEL, Layer, LayerSnapshot, compositeLayers, mergeDown, newEmptyLayer, restoreLayers, snapshotLayers } from './services/editorLayers';
import { rasterizeText, TextFont } from './services/textRaster';
import { normalizeBmp, decodeTVCBmp, decodeTVCBmpAs, guessBmpLayout, readBmpInfo, bmpColorStats, usesOnlyTvcColors, nearestIndexForRgb, decodeTVCBin, BIN_SIZES, BIN_PIXELS_PER_BYTE, binByteSize, DecodedTVCImage, TVCEditorMode } from './services/bmpEncoder';
import { guessBinLayout, sizeForMode } from './services/binGuess';
import { decompressZX7 } from './services/zx7';

// --- Types -------------------------------------------------------------

export type EditorTool = 'pencil' | 'eraser' | 'move' | 'line' | 'rect' | 'rect-filled' | 'ellipse' | 'fill' | 'select' | 'text';

export interface PixelEditorLabels {
  back?: string;
  tools?: string;
  pencil?: string;
  line?: string;
  rectangle?: string;
  rectangleFilled?: string;
  ellipse?: string;
  fill?: string;
  thickness?: string;
  colors?: string;
  primaryColor?: string;
  secondaryColor?: string;
  transparent?: string;
  zoom?: string;
  resetView?: string;
  grid?: string;
  transparencyToggle?: string;
  checkerFill?: string;
  select?: string;
  selectConfirm?: string;
  selectCancel?: string;
  selectHint?: string;
  flipHorizontal?: string;
  flipVertical?: string;
  scrollUp?: string;
  scrollDown?: string;
  scrollLeft?: string;
  scrollRight?: string;
  recolorSlot?: string;
  recolorHint?: string;
  preview?: string;
  save?: string;
  saveBmp11?: string;
  saveBmp21?: string;
  saveBin?: string;
  saveBinZx7?: string;
  open?: string;
  openHint?: string;
  panHint?: string;
  sizeMismatch?: string;
  unsavedChangesWarning?: string;
  cancel?: string;
  discardAndBack?: string;
  resetWarning?: string;
  resetConfirm?: string;
  unrecognizedFile?: string;
  openError?: string;
  binSizeMismatchTitle?: string;
  binSizeMismatchHint?: string;
  load?: string;
  binWidth?: string;
  binHeight?: string;
  binNeeded?: string;
  binExact?: string;
  binExtra?: string;
  binMissing?: string;
  bmpPickerTitle?: string;
  colorMapTitle?: string;
  colorMapHint?: string;
  colorMapMore?: string;
  colorMapTooMany?: string;
  colorNames?: string[];
  mode16?: string;
  mode4?: string;
  mode2?: string;
  bmpDoubled?: string;
  bmpResult?: string;
  text?: string;
  textPlaceholder?: string;
  textSize?: string;
  textFont?: string;
  textBold?: string;
  textHint?: string;
  textPixelFont?: string;
  stamp?: string;
  copy?: string;
  paste?: string;
  eraser?: string;
  moveLayer?: string;
  layers?: string;
  layerBase?: string;
  layerName?: string;
  addLayer?: string;
  deleteLayer?: string;
  mergeDown?: string;
  moveLayerUp?: string;
  moveLayerDown?: string;
  layerVisibility?: string;
}

export interface PixelEditorProps {
  width: number;               // logical width, in TVC pixels (128/256/512 depending on mode)
  height: number;               // logical height (240)
  pixelAspectX: number;         // 2 for tvc-16 (2:1 hardware pixels), 1 for everything else
  palette: string[];            // 15 hex colors, FIXED_PALETTE order
  initialIndices: Uint8Array;   // values 0..14 = palette color, 15 = transparent marker (tvc-16/tvc256k only)
  mode: TVCEditorMode;
  activeColors?: number[];      // tvc-4/tvc-2 only: which FIXED_PALETTE indices (2 or 4) are selectable
  filenameBase: string;
  labels?: PixelEditorLabels;
  lang?: string;
  onLangChange?: (lang: string) => void;
  onBack: () => void;
  onSaveBMP: (ratio: number, indices: Uint8Array, mask: Uint8Array) => void;
  onSaveBIN: (indices: Uint8Array, mask: Uint8Array, activeColors?: number[]) => void;
  onSaveBINZX7: (indices: Uint8Array, mask: Uint8Array, activeColors?: number[]) => void;
  onImageLoaded: (decoded: DecodedTVCImage) => void;
  initialFile?: File | null;    // opened as soon as the editor starts ("open file for editing" on the start page)
}

// --- Constants -----------------------------------------------------------

const TRANSPARENT_INDEX = 15;
// Display-only marker checkerboard for the "transparent" slot - not part of
// the real TVC palette, so it never looks like a mixed-up real color while
// editing. The actual exported pixel is IRGB index 8 (near-black), handled
// by the mask, not by this color.
const TRANSPARENT_DISPLAY_A = { r: 255, g: 0, b: 170 };
const TRANSPARENT_DISPLAY_B = { r: 30, g: 30, b: 30 };

const ZOOM_LEVELS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64];

const LANGUAGE_OPTIONS = ['hu', 'en', 'pl', 'de', 'ru', 'uk', 'es', 'sk', 'ro'];

// Picks a starting zoom index based on the image's native (zoom=1) display
// width. Formats that are already wide enough on their own (currently just
// tvc-2, natively 512px wide) open at 1:1; the smaller ~256px-native
// formats (tvc-16/tvc256k/tvc-4) open pre-zoomed to a fixed, comfortably
// visible size instead of a cramped 1:1.
const getDefaultZoomIdx = (w: number, pixelAspectX: number): number => {
  const nativeDisplayWidth = w * pixelAspectX;
  return nativeDisplayWidth >= 400 ? 0 : 3; // ZOOM_LEVELS[0] = 1x, ZOOM_LEVELS[3] = 4x
};
const GRID_MIN_ZOOM = 8; // px per logical pixel before grid lines appear

const hexToRgb = (hex: string) => {
  const h = hex.replace('#', '');
  return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
};

const clampInt = (v: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(v)));

// Keyboard shortcuts must not fire while the user types into a text box
// (e.g. the text tool's input).
const isTypingTarget = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.isContentEditable || el.tagName === 'TEXTAREA' ||
    (el.tagName === 'INPUT' && !['range', 'checkbox', 'radio', 'button'].includes((el as HTMLInputElement).type)));

// --- Drawing primitives (operate directly on the index buffer) ---------

const setPx = (buf: Uint8Array, w: number, h: number, x: number, y: number, color: number) => {
  if (x < 0 || y < 0 || x >= w || y >= h) return;
  buf[y * w + x] = color;
};


// Checkerboard ("pepita") fill. Rather than teaching every drawing
// primitive about two colors, the shape is drawn once using a reserved
// index that can never be a real palette entry (valid indices are 0-15),
// then every pixel still holding that marker is resolved to one of the two
// colors by its parity. This keeps line/rect/ellipse/fill/pencil behaviour
// identical and automatically covers any tool added later.
const CHECKER_SENTINEL = 255;

const resolveChecker = (buf: Uint8Array, w: number, colorA: number, colorB: number) => {
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] !== CHECKER_SENTINEL) continue;
    const x = i % w;
    const y = (i / w) | 0;
    buf[i] = ((x + y) % 2 === 0) ? colorA : colorB;
  }
};

const drawThickPixel = (buf: Uint8Array, w: number, h: number, x: number, y: number, color: number, thickness: number) => {
  const half = Math.floor((thickness - 1) / 2);
  for (let dy = 0; dy < thickness; dy++) {
    for (let dx = 0; dx < thickness; dx++) {
      setPx(buf, w, h, x - half + dx, y - half + dy, color);
    }
  }
};

const drawLine = (buf: Uint8Array, w: number, h: number, x0: number, y0: number, x1: number, y1: number, color: number, thickness: number) => {
  let cx = x0, cy = y0;
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  // Safety cap so a pathological input can never hang the tab.
  for (let i = 0; i < w * h + (Math.max(Math.abs(dx), Math.abs(dy)) + 4); i++) {
    drawThickPixel(buf, w, h, cx, cy, color, thickness);
    if (cx === x1 && cy === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; cx += sx; }
    if (e2 <= dx) { err += dx; cy += sy; }
  }
};

const drawRectOutline = (buf: Uint8Array, w: number, h: number, x0: number, y0: number, x1: number, y1: number, color: number, thickness: number) => {
  const left = Math.min(x0, x1), right = Math.max(x0, x1);
  const top = Math.min(y0, y1), bottom = Math.max(y0, y1);
  drawLine(buf, w, h, left, top, right, top, color, thickness);
  drawLine(buf, w, h, left, bottom, right, bottom, color, thickness);
  drawLine(buf, w, h, left, top, left, bottom, color, thickness);
  drawLine(buf, w, h, right, top, right, bottom, color, thickness);
};

const drawRectFilled = (buf: Uint8Array, w: number, h: number, x0: number, y0: number, x1: number, y1: number, color: number) => {
  const left = Math.min(x0, x1), right = Math.max(x0, x1);
  const top = Math.min(y0, y1), bottom = Math.max(y0, y1);
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) setPx(buf, w, h, x, y, color);
  }
};

const drawEllipseOutline = (buf: Uint8Array, w: number, h: number, x0: number, y0: number, x1: number, y1: number, color: number, thickness: number) => {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const rx = Math.max(1, Math.abs(x1 - x0) / 2), ry = Math.max(1, Math.abs(y1 - y0) / 2);
  const steps = Math.max(24, Math.ceil(2 * Math.PI * Math.max(rx, ry)));
  let prevX = Math.round(cx + rx), prevY = Math.round(cy);
  for (let i = 1; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const px = Math.round(cx + rx * Math.cos(a));
    const py = Math.round(cy + ry * Math.sin(a));
    drawLine(buf, w, h, prevX, prevY, px, py, color, thickness);
    prevX = px; prevY = py;
  }
};

const floodFill = (buf: Uint8Array, w: number, h: number, startX: number, startY: number, newColor: number) => {
  const startIdx = startY * w + startX;
  const target = buf[startIdx];
  if (target === newColor) return;
  const stack: number[] = [startIdx];
  const visited = new Uint8Array(w * h);
  while (stack.length > 0) {
    const idx = stack.pop()!;
    if (visited[idx]) continue;
    if (buf[idx] !== target) continue;
    visited[idx] = 1;
    buf[idx] = newColor;
    const x = idx % w, y = (idx / w) | 0;
    if (x > 0) stack.push(idx - 1);
    if (x < w - 1) stack.push(idx + 1);
    if (y > 0) stack.push(idx - w);
    if (y < h - 1) stack.push(idx + w);
  }
};

// --- Component -----------------------------------------------------------

const PixelEditor: React.FC<PixelEditorProps> = ({
  width, height, pixelAspectX, palette, initialIndices, mode, activeColors,
  labels = {}, lang = 'en', onLangChange, onBack, onSaveBMP, onSaveBIN, onSaveBINZX7, onImageLoaded, initialFile
}) => {
  const l = labels;
  const supportsTransparency = mode === 'tvc-16' || mode === 'tvc256k';
  // The set of palette indices selectable in this session: all 15 for the
  // 16-color modes, or just the active subset for tvc-4/tvc-2. Mutable for
  // tvc-4/tvc-2 - see handleChangeActiveColor (lets the user reassign which
  // real color occupies each of the 2/4 slots).
  const [selectableColors, setSelectableColors] = useState<number[]>(() =>
    supportsTransparency
      ? palette.map((_, i) => i)
      : (activeColors && activeColors.length > 0 ? activeColors : palette.map((_, i) => i).slice(0, mode === 'tvc-4' ? 4 : 2))
  );
  const [recolorSlot, setRecolorSlot] = useState<number | null>(null);

  // Layers: [0] is the base image, upper ones start empty (see-through).
  const layersRef = useRef<Layer[]>([{ id: 0, name: '', visible: true, buffer: new Uint8Array(initialIndices) }]);
  const activeLayerRef = useRef(0);
  const nextLayerId = useRef(1);
  const [, setLayersVersion] = useState(0); // re-render the layer panel
  // Every tool works on bufferRef.current, which is always the active layer.
  const bufferRef = useRef({
    get current(): Uint8Array { return layersRef.current[activeLayerRef.current].buffer; },
    set current(v: Uint8Array) { layersRef.current[activeLayerRef.current].buffer = v; },
  }).current;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const openFileInputRef = useRef<HTMLInputElement>(null);

  const [zoomIdx, setZoomIdx] = useState(() => getDefaultZoomIdx(width, pixelAspectX));
  const zoom = ZOOM_LEVELS[zoomIdx];
  const [tool, setTool] = useState<EditorTool>('pencil');
  const [thickness, setThickness] = useState(1);
  const [primaryColor, setPrimaryColor] = useState(selectableColors[0] ?? 0);   // left click
  const [secondaryColor, setSecondaryColor] = useState(supportsTransparency ? TRANSPARENT_INDEX : (selectableColors[1] ?? selectableColors[0] ?? 0)); // right click
  const [showGrid, setShowGrid] = useState(true);
  const [showTransparencyOverlay, setShowTransparencyOverlay] = useState(true);
  const [checkerFill, setCheckerFill] = useState(false);
  const [hoverPixel, setHoverPixel] = useState<{ x: number; y: number } | null>(null);
  const [showBackConfirm, setShowBackConfirm] = useState(false);
  const [, forceRender] = useState(0); // bump to re-render UI bits that read bufferRef (e.g. after undo-less edits, not the canvas itself)

  const snapshotBeforeLift = useRef<Uint8Array | null>(null);
  const drawState = useRef<{
    active: boolean;
    button: number;
    tool: EditorTool;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
  } | null>(null);
  const panState = useRef<{ startClientX: number; startClientY: number; startScrollLeft: number; startScrollTop: number } | null>(null);
  // Move tool: drags the whole active layer (contents shifted, edges cleared).
  const moveState = useRef<{ startX: number; startY: number; dx: number; dy: number; orig: Uint8Array; empty: number } | null>(null);

  // --- Undo / Redo (snapshot-based, capped history) ---
  const UNDO_LIMIT = 20;
  // Snapshots hold every layer, so adding/removing/merging layers undoes too.
  const undoStack = useRef<LayerSnapshot[]>([]);
  const redoStack = useRef<LayerSnapshot[]>([]);
  const takeSnapshot = (activeOverride?: Uint8Array) => snapshotLayers(layersRef.current, activeLayerRef.current, activeOverride);
  const applySnapshot = (snap: LayerSnapshot) => {
    const r = restoreLayers(snap);
    layersRef.current = r.layers;
    activeLayerRef.current = Math.min(r.active, r.layers.length - 1);
    setLayersVersion(v => v + 1);
  };
  const [, setHistoryTick] = useState(0); // bumps to re-render undo/redo button enabled-state

  const pushUndo = useCallback(() => {
    undoStack.current.push(takeSnapshot());
    if (undoStack.current.length > UNDO_LIMIT) undoStack.current.shift();
    redoStack.current = [];
    setHistoryTick(t => t + 1);
  }, []);

  const isDirty = useCallback(() => undoStack.current.length > 0, []);

  const nativeW = width * pixelAspectX;
  const nativeH = height;

  const colorRgb = useCallback((idx: number) => {
    if (idx === TRANSPARENT_INDEX) return null; // handled specially (checkerboard)
    return hexToRgb(palette[idx]);
  }, [palette]);

  // --- Redraw main canvas from the index buffer ---
  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const imgData = ctx.createImageData(nativeW, nativeH);
    const data = imgData.data;
    const layers = layersRef.current;
    const buf = layers.length === 1 && layers[0].visible ? layers[0].buffer : compositeLayers(layers, width * height);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = buf[y * width + x];
        let r: number, g: number, b: number;
        if (idx === TRANSPARENT_INDEX) {
          if (showTransparencyOverlay) {
            const isA = (x + y) % 2 === 0;
            const c = isA ? TRANSPARENT_DISPLAY_A : TRANSPARENT_DISPLAY_B;
            r = c.r; g = c.g; b = c.b;
          } else {
            r = 0; g = 0; b = 0;
          }
        } else {
          const c = colorRgb(idx) ?? { r: 0, g: 0, b: 0 };
          r = c.r; g = c.g; b = c.b;
        }
        for (let ax = 0; ax < pixelAspectX; ax++) {
          const nx = x * pixelAspectX + ax;
          const di = (y * nativeW + nx) * 4;
          data[di] = r; data[di + 1] = g; data[di + 2] = b; data[di + 3] = 255;
        }
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }, [width, height, pixelAspectX, nativeW, nativeH, colorRgb, showTransparencyOverlay]);

  const redrawPreview = useCallback(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    // Reuse the already-rendered main canvas as the source for a cheap scaled copy.
    const src = canvasRef.current;
    if (!src) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
  }, []);

  useEffect(() => {
    redraw();
    redrawPreview();
    // Defensive redundant redraw on the next frame - guards against any
    // first-paint timing glitch where the canvas context wasn't fully
    // ready at the moment of the synchronous draw above.
    const raf = requestAnimationFrame(() => { redraw(); redrawPreview(); });
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [redraw]);

  const commitRedraw = useCallback(() => {
    redraw();
    redrawPreview();
  }, [redraw, redrawPreview]);

  const handleUndo = useCallback(() => {
    if (undoStack.current.length === 0) return;
    redoStack.current.push(takeSnapshot());
    applySnapshot(undoStack.current.pop()!);
    commitRedraw();
    setHistoryTick(t => t + 1);
  }, [commitRedraw]);

  const handleRedo = useCallback(() => {
    if (redoStack.current.length === 0) return;
    undoStack.current.push(takeSnapshot());
    applySnapshot(redoStack.current.pop()!);
    commitRedraw();
    setHistoryTick(t => t + 1);
  }, [commitRedraw]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || isTypingTarget(e.target)) return;
      if (e.key === 'z' || e.key === 'Z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo(); else handleUndo();
      } else if (e.key === 'y' || e.key === 'Y') {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo]);

  // --- Coordinate mapping ---
  const clientToPixel = useCallback((e: { clientX: number; clientY: number }) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const cssX = e.clientX - rect.left;
    const cssY = e.clientY - rect.top;
    const x = Math.floor(cssX / zoom / pixelAspectX);
    const y = Math.floor(cssY / zoom);
    if (x < 0 || y < 0 || x >= width || y >= height) return null;
    return { x, y };
  }, [zoom, pixelAspectX, width, height]);

  // --- Overlay (live shape preview while dragging) ---
  const clearOverlay = useCallback(() => {
    const c = overlayCanvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    ctx?.clearRect(0, 0, c.width, c.height);
  }, []);

  const drawOverlayPreview = useCallback((x0: number, y0: number, x1: number, y1: number, rawColorIdx: number, currentTool: EditorTool, thick: number) => {
    const temp = new Uint8Array(bufferRef.current);
    const colorIdx = checkerFill ? CHECKER_SENTINEL : rawColorIdx;
    if (currentTool === 'line') drawLine(temp, width, height, x0, y0, x1, y1, colorIdx, thick);
    else if (currentTool === 'rect') drawRectOutline(temp, width, height, x0, y0, x1, y1, colorIdx, thick);
    else if (currentTool === 'rect-filled') drawRectFilled(temp, width, height, x0, y0, x1, y1, colorIdx);
    else if (currentTool === 'ellipse') drawEllipseOutline(temp, width, height, x0, y0, x1, y1, colorIdx, thick);
    if (checkerFill) resolveChecker(temp, width, primaryColor, secondaryColor);

    const c = overlayCanvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const imgData = ctx.createImageData(nativeW, nativeH);
    const data = imgData.data;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        if (temp[i] === bufferRef.current[i]) continue; // only paint changed pixels
        const idx = temp[i];
        let r: number, g: number, b: number;
        if (idx === TRANSPARENT_INDEX) {
          if (showTransparencyOverlay) {
            const isA = (x + y) % 2 === 0;
            const cc = isA ? TRANSPARENT_DISPLAY_A : TRANSPARENT_DISPLAY_B;
            r = cc.r; g = cc.g; b = cc.b;
          } else {
            r = 0; g = 0; b = 0;
          }
        } else {
          const cc = colorRgb(idx) ?? { r: 0, g: 0, b: 0 };
          r = cc.r; g = cc.g; b = cc.b;
        }
        for (let ax = 0; ax < pixelAspectX; ax++) {
          const nx = x * pixelAspectX + ax;
          const di = (y * nativeW + nx) * 4;
          data[di] = r; data[di + 1] = g; data[di + 2] = b; data[di + 3] = 255;
        }
      }
    }
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.putImageData(imgData, 0, 0);
  }, [width, height, pixelAspectX, nativeW, colorRgb, showTransparencyOverlay]);

  // --- Mouse handlers ---
  useEffect(() => {
    // Leaving the select tool with something still floating would strand it,
    // so place it down rather than silently discarding the move.
    if (tool !== 'select' && floatSel) commitFloat();
    clearOverlay();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool]);


  // --- Rectangular select / float / move ---
  // Lifting a selection copies the region into a "floating" layer and
  // blanks the source area. While floating you can re-grab and re-position
  // it any number of times; nothing is written back into the image until
  // you commit (Enter, the check button, or clicking outside it). Cancel
  // (Esc) puts it back where it came from. Only the commit pushes undo, so
  // one undo removes the whole cut-and-move as a single step.
  // A lifted selection (or placed text / pasted clip) floating above the
  // image until committed. `opaque`, when present, marks which pixels are
  // part of it; the rest let the image show through (used for text).
  const [floatSel, setFloatSel] = useState<{ x: number; y: number; w: number; h: number; data: Uint8Array; origX: number; origY: number; opaque?: Uint8Array } | null>(null);
  const floatSelRef = useRef<typeof floatSel>(null);
  floatSelRef.current = floatSel;
  const clipboardRef = useRef<{ w: number; h: number; data: Uint8Array; opaque?: Uint8Array } | null>(null);
  const [hasClip, setHasClip] = useState(false);
  const [textValue, setTextValue] = useState('TVC');
  // 16-colour mode defaults to the readable Sniper-TVC 3x5 pixel font at 1x.
  const [textSize, setTextSize] = useState(mode === 'tvc-16' ? 6 : 12);
  const [textFont, setTextFont] = useState<TextFont>(mode === 'tvc-16' ? 'pixel' : 'mono');
  const [textBold, setTextBold] = useState(true);
  const selDragRef = useRef<{ mode: 'marquee' | 'move'; startX: number; startY: number; curX: number; curY: number; grabDX: number; grabDY: number } | null>(null);
  const blankIdx = selectableColors[0] ?? 0;

  const drawSelOverlay = useCallback((fs: typeof floatSel, marquee?: { x0: number; y0: number; x1: number; y1: number }) => {
    const c = overlayCanvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);

    if (fs) {
      const imgData = ctx.createImageData(nativeW, nativeH);
      const d = imgData.data;
      for (let yy = 0; yy < fs.h; yy++) {
        const ty = fs.y + yy;
        if (ty < 0 || ty >= height) continue;
        for (let xx = 0; xx < fs.w; xx++) {
          const tx = fs.x + xx;
          if (tx < 0 || tx >= width) continue;
          if (fs.opaque && !fs.opaque[yy * fs.w + xx]) continue;
          const idx = fs.data[yy * fs.w + xx];
          if (idx === EMPTY_PIXEL) continue; // see-through part of an upper layer
          let r: number, g: number, b: number;
          if (idx === TRANSPARENT_INDEX) {
            if (showTransparencyOverlay) {
              const cc = (tx + ty) % 2 === 0 ? TRANSPARENT_DISPLAY_A : TRANSPARENT_DISPLAY_B;
              r = cc.r; g = cc.g; b = cc.b;
            } else { r = 0; g = 0; b = 0; }
          } else {
            const cc = colorRgb(idx) || { r: 0, g: 0, b: 0 };
            r = cc.r; g = cc.g; b = cc.b;
          }
          for (let ax = 0; ax < pixelAspectX; ax++) {
            const di = (ty * nativeW + (tx * pixelAspectX + ax)) * 4;
            d[di] = r; d[di + 1] = g; d[di + 2] = b; d[di + 3] = 255;
          }
        }
      }
      ctx.putImageData(imgData, 0, 0);
    }

    const box = fs
      ? { x: fs.x, y: fs.y, w: fs.w, h: fs.h }
      : marquee
        ? { x: Math.min(marquee.x0, marquee.x1), y: Math.min(marquee.y0, marquee.y1), w: Math.abs(marquee.x1 - marquee.x0) + 1, h: Math.abs(marquee.y1 - marquee.y0) + 1 }
        : null;
    if (box) {
      ctx.save();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(box.x * pixelAspectX + 0.5, box.y + 0.5, box.w * pixelAspectX - 1, box.h - 1);
      ctx.restore();
    }
  }, [nativeW, nativeH, width, height, pixelAspectX, colorRgb, showTransparencyOverlay]);

  const stampFloat = (fs: NonNullable<typeof floatSel>) => {
    const buf = bufferRef.current;
    for (let yy = 0; yy < fs.h; yy++) {
      const ty = fs.y + yy;
      if (ty < 0 || ty >= height) continue;
      for (let xx = 0; xx < fs.w; xx++) {
        const tx = fs.x + xx;
        if (tx < 0 || tx >= width) continue;
        if (fs.opaque && !fs.opaque[yy * fs.w + xx]) continue;
        if (fs.data[yy * fs.w + xx] === EMPTY_PIXEL) continue;
        buf[ty * width + tx] = fs.data[yy * fs.w + xx];
      }
    }
  };

  // Side effects live outside setState updaters (React may run updaters
  // twice in development, which used to record two undo steps).
  // Set while placed text floats on its own new layer: the state before the
  // layer was added, so commit records one undo step and Esc removes the layer.
  const textLayerUndo = useRef<LayerSnapshot | null>(null);

  const commitFloat = useCallback(() => {
    const prev = floatSelRef.current;
    if (!prev) return;
    // Undo snapshot taken here (not at lift time) so the entire
    // cut-and-move collapses into one undoable step.
    undoStack.current.push(textLayerUndo.current ?? takeSnapshot(snapshotBeforeLift.current ?? undefined));
    textLayerUndo.current = null;
    if (undoStack.current.length > UNDO_LIMIT) undoStack.current.shift();
    redoStack.current = [];
    snapshotBeforeLift.current = null;
    stampFloat(prev);
    floatSelRef.current = null;
    setFloatSel(null);
    commitRedraw();
    setHistoryTick(t => t + 1);
    clearOverlay();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commitRedraw, clearOverlay, width, height]);

  const cancelFloat = useCallback(() => {
    if (!floatSelRef.current) return;
    if (textLayerUndo.current) {
      applySnapshot(textLayerUndo.current); // drops the text's new layer too
      textLayerUndo.current = null;
      snapshotBeforeLift.current = null;
    } else if (snapshotBeforeLift.current) {
      bufferRef.current = new Uint8Array(snapshotBeforeLift.current);
      snapshotBeforeLift.current = null;
    }
    floatSelRef.current = null;
    setFloatSel(null);
    commitRedraw();
    clearOverlay();
  }, [commitRedraw, clearOverlay]);

  // Commits whatever is floating right now (synchronously) as one undo step.
  const commitFloatNow = () => {
    const fs = floatSelRef.current;
    if (!fs) return;
    undoStack.current.push(textLayerUndo.current ?? takeSnapshot(snapshotBeforeLift.current ?? undefined));
    textLayerUndo.current = null;
    if (undoStack.current.length > UNDO_LIMIT) undoStack.current.shift();
    redoStack.current = [];
    snapshotBeforeLift.current = null;
    stampFloat(fs);
    floatSelRef.current = null;
  };

  // Puts new floating content on the canvas (text, pasted clip).
  // keepTool: placed text stays under the text tool (no toolbar change, so the
  // canvas doesn't jump); other floats switch to the select tool.
  const startFloat = (fs: NonNullable<typeof floatSel>, keepTool = false) => {
    commitFloatNow();
    snapshotBeforeLift.current = new Uint8Array(bufferRef.current);
    floatSelRef.current = fs;
    setFloatSel(fs);
    if (!keepTool) setTool('select');
    commitRedraw();
    drawSelOverlay(fs);
    setHistoryTick(t => t + 1);
  };

  // Stamp: leave a copy of the floating selection at its current place and
  // keep it floating, so it can be moved and stamped again. Everything up to
  // the final Enter is still one undo step (Esc removes the stamps too).
  const stampHere = useCallback(() => {
    const fs = floatSelRef.current;
    if (!fs) return;
    stampFloat(fs);
    commitRedraw();
    drawSelOverlay(fs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commitRedraw, drawSelOverlay, width, height]);

  const copyFloat = () => {
    const fs = floatSelRef.current;
    if (!fs) return;
    clipboardRef.current = { w: fs.w, h: fs.h, data: new Uint8Array(fs.data), opaque: fs.opaque ? new Uint8Array(fs.opaque) : undefined };
    setHasClip(true);
  };

  const pasteClip = () => {
    const clip = clipboardRef.current;
    if (!clip) return;
    const cur = floatSelRef.current;
    const at = cur ? { x: cur.x + 4, y: cur.y + 4 } : hoverPixel ?? { x: 0, y: 0 };
    startFloat({ x: at.x, y: at.y, w: clip.w, h: clip.h, data: new Uint8Array(clip.data), opaque: clip.opaque ? new Uint8Array(clip.opaque) : undefined, origX: at.x, origY: at.y });
  };

  // Ghost of the text under the cursor while the text tool is active.
  const textPreview = React.useMemo(
    () => (tool === 'text' ? rasterizeText(textValue, textSize, textFont, textBold, pixelAspectX) : null),
    [tool, textValue, textSize, textFont, textBold, pixelAspectX]);
  const showTextGhost = (px: { x: number; y: number } | null) => {
    if (!textPreview || !px || floatSelRef.current) { if (!floatSelRef.current) clearOverlay(); return; }
    const r = textPreview;
    drawSelOverlay({ x: px.x, y: px.y, w: r.w, h: r.h, data: new Uint8Array(r.w * r.h).fill(primaryColor), opaque: r.opaque, origX: px.x, origY: px.y });
  };
  useEffect(() => { if (tool !== 'text' && !floatSelRef.current) clearOverlay(); }, [tool, clearOverlay]);

  const placeText = (x: number, y: number, colorIdx: number) => {
    const r = rasterizeText(textValue, textSize, textFont, textBold, pixelAspectX);
    if (!r) return;
    const data = new Uint8Array(r.w * r.h).fill(colorIdx);
    // Leave the text box so Enter / arrows / S act on the placed text.
    if (isTypingTarget(document.activeElement)) (document.activeElement as HTMLElement).blur();
    // Every text gets its own layer (named after the text), above the active
    // one, so it can be moved, hidden or deleted later on its own.
    if (floatSelRef.current) { commitFloatNow(); setFloatSel(null); clearOverlay(); }
    const before = takeSnapshot();
    const id = nextLayerId.current++;
    const at = activeLayerRef.current + 1;
    const name = textValue.replace(/\s+/g, ' ').trim().slice(0, 24);
    layersRef.current = [...layersRef.current.slice(0, at), { ...newEmptyLayer(id, name, width * height) }, ...layersRef.current.slice(at)];
    activeLayerRef.current = at;
    setLayersVersion(v => v + 1);
    startFloat({ x, y, w: r.w, h: r.h, data, opaque: r.opaque, origX: x, origY: y }, true);
    textLayerUndo.current = before;
  };

  useEffect(() => {
    if (!floatSel) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      if ((e.key === 's' || e.key === 'S') && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); stampHere(); return; }
      if (e.key === 'Enter') { e.preventDefault(); commitFloat(); }
      else if (e.key === 'Escape') { e.preventDefault(); cancelFloat(); }
      else if (e.key.startsWith('Arrow')) {
        e.preventDefault();
        const dx = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
        const dy = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
        setFloatSel(prev => {
          if (!prev) return prev;
          const moved = { ...prev, x: prev.x + dx, y: prev.y + dy };
          floatSelRef.current = moved;
          drawSelOverlay(moved);
          return moved;
        });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [floatSel, commitFloat, cancelFloat, drawSelOverlay, stampHere]);

  // Ctrl/Cmd+C copies the floating selection, Ctrl/Cmd+V pastes the copy as a
  // new floating selection.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || isTypingTarget(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === 'c' && floatSelRef.current) { e.preventDefault(); copyFloat(); }
      else if (k === 'v' && clipboardRef.current) { e.preventDefault(); pasteClip(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button === 1) {
      e.preventDefault();
      panState.current = {
        startClientX: e.clientX, startClientY: e.clientY,
        startScrollLeft: containerRef.current?.scrollLeft ?? 0,
        startScrollTop: containerRef.current?.scrollTop ?? 0
      };
      return;
    }
    if (e.button !== 0 && e.button !== 2) return;
    const px = clientToPixel(e);
    if (!px) return;
    const isEraser = tool === 'eraser';
    // The eraser clears to see-through on upper layers, to the background
    // colour on the base layer.
    const eraseValue = activeLayerRef.current > 0 ? EMPTY_PIXEL : blankIdx;
    const colorIdx = isEraser ? eraseValue : e.button === 0 ? primaryColor : secondaryColor;

    // Defensive: guarantee no leftover preview pixels from a previous,
    // possibly-interrupted stroke are still sitting on the overlay canvas.
    clearOverlay();

    if (tool === 'text') {
      // Pressing on the floating text drags it; anywhere else places the
      // current text there (the previous one is committed first).
      const fs = floatSelRef.current;
      if (fs && px.x >= fs.x && px.x < fs.x + fs.w && px.y >= fs.y && px.y < fs.y + fs.h) {
        selDragRef.current = { mode: 'move', startX: px.x, startY: px.y, curX: px.x, curY: px.y, grabDX: px.x - fs.x, grabDY: px.y - fs.y };
        return;
      }
      if (fs) { commitFloat(); }
      placeText(px.x, px.y, colorIdx);
      return;
    }

    if (tool === 'move') {
      if (floatSelRef.current) { commitFloat(); }
      pushUndo();
      moveState.current = { startX: px.x, startY: px.y, dx: 0, dy: 0, orig: new Uint8Array(bufferRef.current), empty: activeLayerRef.current > 0 ? EMPTY_PIXEL : blankIdx };
      return;
    }

    if (tool === 'select') {
      if (floatSel) {
        const inside = px.x >= floatSel.x && px.x < floatSel.x + floatSel.w && px.y >= floatSel.y && px.y < floatSel.y + floatSel.h;
        if (inside) {
          selDragRef.current = { mode: 'move', startX: px.x, startY: px.y, curX: px.x, curY: px.y, grabDX: px.x - floatSel.x, grabDY: px.y - floatSel.y };
          return;
        }
        commitFloat();
        return; // this click only commits; drag a fresh marquee with the next one
      }
      selDragRef.current = { mode: 'marquee', startX: px.x, startY: px.y, curX: px.x, curY: px.y, grabDX: 0, grabDY: 0 };
      drawSelOverlay(null, { x0: px.x, y0: px.y, x1: px.x, y1: px.y });
      return;
    }

    // With checker fill on, the clicked button decides which color lands on
    // the even squares, so left/right click give mirrored patterns.
    const useChecker = checkerFill && !isEraser;
    const drawIdx = useChecker ? CHECKER_SENTINEL : colorIdx;
    const ckA = e.button === 0 ? primaryColor : secondaryColor;
    const ckB = e.button === 0 ? secondaryColor : primaryColor;

    if (tool === 'fill') {
      pushUndo();
      floodFill(bufferRef.current, width, height, px.x, px.y, drawIdx);
      if (useChecker) resolveChecker(bufferRef.current, width, ckA, ckB);
      commitRedraw();
      return;
    }
    if (tool === 'pencil' || isEraser) {
      pushUndo();
      drawThickPixel(bufferRef.current, width, height, px.x, px.y, drawIdx, thickness);
      if (useChecker) resolveChecker(bufferRef.current, width, ckA, ckB);
      commitRedraw();
    }
    drawState.current = { active: true, button: e.button, tool, startX: px.x, startY: px.y, lastX: px.x, lastY: px.y };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientToPixel, tool, primaryColor, secondaryColor, thickness, width, height, commitRedraw, pushUndo, clearOverlay, floatSel, commitFloat, drawSelOverlay, checkerFill, textValue, textSize, textFont, textBold, blankIdx]);

  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    if (panState.current) {
      const dx = e.clientX - panState.current.startClientX;
      const dy = e.clientY - panState.current.startClientY;
      if (containerRef.current) {
        containerRef.current.scrollLeft = panState.current.startScrollLeft - dx;
        containerRef.current.scrollTop = panState.current.startScrollTop - dy;
      }
      return;
    }
    const px = clientToPixel(e);
    setHoverPixel(px);

    const mv = moveState.current;
    if (mv) {
      if (!px) return;
      const dx = px.x - mv.startX, dy = px.y - mv.startY;
      if (dx === mv.dx && dy === mv.dy) return;
      mv.dx = dx; mv.dy = dy;
      const dst = new Uint8Array(mv.orig.length).fill(mv.empty);
      for (let y = 0; y < height; y++) {
        const sy = y - dy;
        if (sy < 0 || sy >= height) continue;
        for (let x = 0; x < width; x++) {
          const sx = x - dx;
          if (sx >= 0 && sx < width) dst[y * width + x] = mv.orig[sy * width + sx];
        }
      }
      bufferRef.current = dst;
      commitRedraw();
      return;
    }
    if (tool === 'text' && !selDragRef.current && !drawState.current) showTextGhost(px);

    const sd = selDragRef.current;
    if (sd) {
      if (!px) return;
      if (sd.mode === 'marquee') {
        sd.curX = px.x; sd.curY = px.y;
        drawSelOverlay(null, { x0: sd.startX, y0: sd.startY, x1: px.x, y1: px.y });
      } else if (floatSelRef.current) {
        const cur = floatSelRef.current;
        const nx = px.x - sd.grabDX, ny = px.y - sd.grabDY;
        if (nx !== cur.x || ny !== cur.y) {
          const moved = { ...cur, x: nx, y: ny };
          floatSelRef.current = moved;
          setFloatSel(moved);
          drawSelOverlay(moved);
        }
      }
      return;
    }

    const ds = drawState.current;
    if (!ds || !ds.active) return;
    if (!px) return;
    const colorIdx = ds.button === 0 ? primaryColor : secondaryColor;

    if (ds.tool === 'eraser') {
      if (px.x !== ds.lastX || px.y !== ds.lastY) {
        drawLine(bufferRef.current, width, height, ds.lastX, ds.lastY, px.x, px.y, activeLayerRef.current > 0 ? EMPTY_PIXEL : blankIdx, thickness);
        ds.lastX = px.x; ds.lastY = px.y;
        commitRedraw();
      }
    } else if (ds.tool === 'pencil') {
      if (px.x !== ds.lastX || px.y !== ds.lastY) {
        drawLine(bufferRef.current, width, height, ds.lastX, ds.lastY, px.x, px.y, checkerFill ? CHECKER_SENTINEL : colorIdx, thickness);
        if (checkerFill) resolveChecker(bufferRef.current, width, ds.button === 0 ? primaryColor : secondaryColor, ds.button === 0 ? secondaryColor : primaryColor);
        ds.lastX = px.x; ds.lastY = px.y;
        commitRedraw();
      }
    } else {
      drawOverlayPreview(ds.startX, ds.startY, px.x, px.y, colorIdx, ds.tool, thickness);
      ds.lastX = px.x; ds.lastY = px.y;
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientToPixel, primaryColor, secondaryColor, thickness, width, height, commitRedraw, drawOverlayPreview, floatSel, drawSelOverlay, checkerFill, blankIdx, tool, textPreview]);

  const endDraw = useCallback(() => {
    panState.current = null;
    if (moveState.current) { moveState.current = null; return; }

    const sd = selDragRef.current;
    if (sd) {
      selDragRef.current = null;
      if (sd.mode === 'marquee') {
        const x0 = Math.min(sd.startX, sd.curX), y0 = Math.min(sd.startY, sd.curY);
        const w = Math.abs(sd.curX - sd.startX) + 1, h = Math.abs(sd.curY - sd.startY) + 1;
        if (w < 1 || h < 1) { clearOverlay(); return; }
        // Remember the pre-lift image so Esc can restore it and so commit
        // can record the whole operation as one undo step.
        snapshotBeforeLift.current = new Uint8Array(bufferRef.current);
        const data = new Uint8Array(w * h);
        const buf = bufferRef.current;
        for (let yy = 0; yy < h; yy++)
          for (let xx = 0; xx < w; xx++) {
            data[yy * w + xx] = buf[(y0 + yy) * width + (x0 + xx)];
            buf[(y0 + yy) * width + (x0 + xx)] = activeLayerRef.current > 0 ? EMPTY_PIXEL : blankIdx;
          }
        const fs = { x: x0, y: y0, w, h, data, origX: x0, origY: y0 };
        floatSelRef.current = fs;
        setFloatSel(fs);
        commitRedraw();
        drawSelOverlay(fs);
      }
      return;
    }

    const ds = drawState.current;
    if (!ds || !ds.active) return;
    const colorIdx = ds.button === 0 ? primaryColor : secondaryColor;
    const drawIdx = checkerFill ? CHECKER_SENTINEL : colorIdx;
    if (ds.tool === 'eraser') { drawState.current = null; return; }
    if (ds.tool !== 'pencil') pushUndo();
    if (ds.tool === 'line') drawLine(bufferRef.current, width, height, ds.startX, ds.startY, ds.lastX, ds.lastY, drawIdx, thickness);
    else if (ds.tool === 'rect') drawRectOutline(bufferRef.current, width, height, ds.startX, ds.startY, ds.lastX, ds.lastY, drawIdx, thickness);
    else if (ds.tool === 'rect-filled') drawRectFilled(bufferRef.current, width, height, ds.startX, ds.startY, ds.lastX, ds.lastY, drawIdx);
    else if (ds.tool === 'ellipse') drawEllipseOutline(bufferRef.current, width, height, ds.startX, ds.startY, ds.lastX, ds.lastY, drawIdx, thickness);
    if (checkerFill) resolveChecker(bufferRef.current, width, ds.button === 0 ? primaryColor : secondaryColor, ds.button === 0 ? secondaryColor : primaryColor);
    drawState.current = null;
    clearOverlay();
    commitRedraw();
  }, [width, height, primaryColor, secondaryColor, thickness, clearOverlay, commitRedraw, pushUndo, drawSelOverlay, blankIdx, checkerFill]);

  const handleWheel = useCallback((e: React.WheelEvent) => {
    e.preventDefault();
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const cursorX = e.clientX - rect.left + container.scrollLeft;
    const cursorY = e.clientY - rect.top + container.scrollTop;
    const oldZoom = zoom;

    setZoomIdx(prevIdx => {
      const newIdx = clampInt(prevIdx + (e.deltaY < 0 ? 1 : -1), 0, ZOOM_LEVELS.length - 1);
      const newZoom = ZOOM_LEVELS[newIdx];
      if (newZoom !== oldZoom) {
        requestAnimationFrame(() => {
          if (!containerRef.current) return;
          const ratio = newZoom / oldZoom;
          containerRef.current.scrollLeft = cursorX * ratio - (e.clientX - rect.left);
          containerRef.current.scrollTop = cursorY * ratio - (e.clientY - rect.top);
        });
      }
      return newIdx;
    });
  }, [zoom]);

  // --- Open (load a previously-exported BMP or BIN directly, no conversion) ---
  // Shown when a BIN's size matches no full-screen format: pick the mode and
  // the image size (e.g. a cropped logo), pre-filled with a best guess.
  const [binPicker, setBinPicker] = useState<{ buffer: ArrayBuffer; selected: TVCEditorMode; width: number; height: number } | null>(null);
  // Same for a BMP of non-standard size whose mode the file name doesn't say.
  const [bmpPicker, setBmpPicker] = useState<{ buffer: ArrayBuffer; selected: TVCEditorMode; doubled: boolean } | null>(null);
  const confirmBmpPicker = () => {
    if (!bmpPicker) return;
    setBmpPicker(null);
    continueBmp(bmpPicker.buffer, bmpPicker.selected, bmpPicker.doubled);
  };

  // A 24-bit BMP not saved with TVC colours: ask which TVC colour each of its
  // colours should become (nearest pre-selected). Otherwise load it directly.
  const COLOR_MAP_ROWS = 64;
  const [colorMapDlg, setColorMapDlg] = useState<{
    buffer: ArrayBuffer; mode: TVCEditorMode; doubled: boolean;
    colors: { rgb: number; count: number; idx: number }[]; more: number; total: number;
  } | null>(null);
  const continueBmp = (buffer: ArrayBuffer, m: TVCEditorMode, doubled: boolean, preDecoded?: DecodedTVCImage) => {
    const stats = readBmpInfo(buffer)?.bpp === 24 ? bmpColorStats(buffer) : null;
    if (stats && !usesOnlyTvcColors(stats, palette)) {
      const total = stats.reduce((a, c) => a + c.count, 0);
      setColorMapDlg({
        buffer, mode: m, doubled, total,
        colors: stats.slice(0, COLOR_MAP_ROWS).map((c) => ({ ...c, idx: nearestIndexForRgb(c.rgb, palette) })),
        more: Math.max(0, stats.length - COLOR_MAP_ROWS),
      });
      return;
    }
    const d = preDecoded ?? decodeTVCBmpAs(buffer, palette, m, doubled);
    if (d) onImageLoaded(d); else alert(l.openError || 'Could not read the file.');
  };
  const confirmColorMap = () => {
    if (!colorMapDlg) return;
    const map = new Map(colorMapDlg.colors.map((c) => [c.rgb, c.idx] as [number, number]));
    const d = decodeTVCBmpAs(colorMapDlg.buffer, palette, colorMapDlg.mode, colorMapDlg.doubled, map);
    setColorMapDlg(null);
    if (d) onImageLoaded(d); else alert(l.openError || 'Could not read the file.');
  };
  const openBinPicker = (buffer: ArrayBuffer, fileName: string) => {
    const g = guessBinLayout(buffer.byteLength, fileName, mode);
    setBinPicker({ buffer, selected: g.mode, width: g.width, height: g.height });
  };

  const handleOpenClick = () => openFileInputRef.current?.click();
  const handleOpenFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (openFileInputRef.current) openFileInputRef.current.value = '';
    if (file) openFile(file);
  };

  const openFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      let buffer = reader.result as ArrayBuffer;
      const bytes = new Uint8Array(buffer);

      if (bytes[0] === 0x42 && bytes[1] === 0x4D) { // "BM" magic
        // Other programs' paletted BMPs: use their real colours (see normalizeBmp).
        buffer = normalizeBmp(buffer);
        // Pass the current mode as a hint: a 256-wide 24bpp BMP is
        // inherently ambiguous between "tvc-16, pre-doubled" and "tvc-4,
        // native" - trust the session you're already in.
        const decoded = decodeTVCBmp(buffer, palette, mode);
        if (decoded) {
          // Same layout, but let the user map colours if they aren't TVC ones.
          const info = readBmpInfo(buffer);
          continueBmp(buffer, decoded.mode, decoded.mode === 'tvc-16' && !!info && info.width === decoded.width * 2, decoded);
          return;
        }
        // Any other size (e.g. a cropped logo): the size is in the header;
        // the mode comes from the file name, or is asked with a best guess.
        const guess = guessBmpLayout(buffer, file.name, palette, mode);
        if (guess) {
          if (guess.certain) {
            if (readBmpInfo(buffer)) { continueBmp(buffer, guess.mode, guess.doubled); return; }
          } else {
            setBmpPicker({ buffer, selected: guess.mode, doubled: guess.doubled });
            return;
          }
        }
        alert(l.unrecognizedFile || 'Unrecognized BMP: only uncompressed 4-bit or 24-bit BMPs can be opened.');
        return;
      }

      // tvc-16, tvc-4, and tvc-2 all produce exactly the same 15360-byte
      // size - genuinely indistinguishable by size alone. Prefer the
      // editor's current mode/active colors when it matches (by far the
      // most common case: reloading your own work).
      if (buffer.byteLength === BIN_SIZES[mode]) { onImageLoaded(decodeTVCBin(buffer, mode, activeColors)); return; }
      if (mode !== 'tvc256k' && buffer.byteLength === BIN_SIZES['tvc256k']) { onImageLoaded(decodeTVCBin(buffer, 'tvc256k')); return; }

      // Doesn't match - it might be ZX7-compressed. Only trust the
      // decompression if it lands exactly on a known BIN size.
      try {
        const decompressed = decompressZX7(bytes);
        const db = decompressed.buffer as ArrayBuffer;
        if (decompressed.length === BIN_SIZES[mode]) { onImageLoaded(decodeTVCBin(db, mode, activeColors)); return; }
        if (mode !== 'tvc256k' && decompressed.length === BIN_SIZES['tvc256k']) { onImageLoaded(decodeTVCBin(db, 'tvc256k')); return; }
        // Any other size: trust the decompression when it's a known size or
        // the file says it's ZX7.
        if (decompressed.length === 15360 || decompressed.length === 30720 || (file.name.toLowerCase().endsWith('.zx7') && decompressed.length > 0)) {
          openBinPicker(db, file.name.replace(/\.zx7$/i, ''));
          return;
        }
      } catch {
        // not valid ZX7 data - fall through
      }

      // Size doesn't match any known resolution exactly - ask, pre-selecting our best guess.
      openBinPicker(buffer, file.name);
    };
    reader.onerror = () => alert(l.openError || 'Could not read the file.');
    reader.readAsArrayBuffer(file);
  };

  const initialFileOpened = useRef(false);
  useEffect(() => {
    if (initialFile && !initialFileOpened.current) { initialFileOpened.current = true; openFile(initialFile); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFile]);

  const confirmBinPicker = () => {
    if (!binPicker) return;
    const w = clampInt(binPicker.width, 1, 2048), h = clampInt(binPicker.height, 1, 2048);
    onImageLoaded(decodeTVCBin(binPicker.buffer, binPicker.selected, binPicker.selected === mode ? activeColors : undefined, w, h));
    setBinPicker(null);
  };

  const [showResetConfirm, setShowResetConfirm] = useState(false);

  // Reassigns which real palette color occupies a given tvc-4/tvc-2 slot.
  // Existing pixels drawn with the old color are remapped to the new one,
  // so the image keeps looking the same number of distinct colors.
  const handleChangeActiveColor = (slotIdx: number, newGlobalIdx: number) => {
    const oldGlobal = selectableColors[slotIdx];
    if (oldGlobal === newGlobalIdx) { setRecolorSlot(null); return; }
    pushUndo();
    for (const layer of layersRef.current) {
      const buf = layer.buffer;
      for (let i = 0; i < buf.length; i++) {
        if (buf[i] === oldGlobal) buf[i] = newGlobalIdx;
      }
    }
    setSelectableColors(prev => prev.map((c, i) => i === slotIdx ? newGlobalIdx : c));
    if (primaryColor === oldGlobal) setPrimaryColor(newGlobalIdx);
    if (secondaryColor === oldGlobal) setSecondaryColor(newGlobalIdx);
    commitRedraw();
    setRecolorSlot(null);
  };

  // --- Whole-image transforms (flip / wrap-around scroll) ---
  // Scrolling wraps: pixels pushed off one edge reappear on the opposite
  // side, so nothing is ever lost and you can nudge artwork into position
  // freely. All of these push an undo snapshot first.
  const applyTransform = (fn: (src: Uint8Array, dst: Uint8Array) => void) => {
    pushUndo();
    const src = bufferRef.current;
    const dst = new Uint8Array(src.length);
    fn(src, dst);
    bufferRef.current = dst;
    commitRedraw();
    forceRender(n => n + 1);
  };

  const flipHorizontal = () => applyTransform((src, dst) => {
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        dst[y * width + x] = src[y * width + (width - 1 - x)];
  });

  const flipVertical = () => applyTransform((src, dst) => {
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        dst[y * width + x] = src[(height - 1 - y) * width + x];
  });

  const scrollBy = (dx: number, dy: number) => applyTransform((src, dst) => {
    for (let y = 0; y < height; y++) {
      const sy = ((y - dy) % height + height) % height;
      for (let x = 0; x < width; x++) {
        const sx = ((x - dx) % width + width) % width;
        dst[y * width + x] = src[sy * width + sx];
      }
    }
  });

  // --- Layers ---
  // Each operation first places any floating selection, and records one undo step.
  const layerOp = (fn: () => void) => {
    if (floatSelRef.current) { commitFloatNow(); setFloatSel(null); clearOverlay(); }
    pushUndo();
    fn();
    setLayersVersion(v => v + 1);
    commitRedraw();
  };
  const addLayer = () => layerOp(() => {
    const id = nextLayerId.current++;
    const at = activeLayerRef.current + 1;
    layersRef.current = [...layersRef.current.slice(0, at), newEmptyLayer(id, '', width * height), ...layersRef.current.slice(at)];
    activeLayerRef.current = at;
  });
  const deleteLayer = () => {
    if (activeLayerRef.current === 0) return;
    layerOp(() => {
      const at = activeLayerRef.current;
      layersRef.current = layersRef.current.filter((_, i) => i !== at);
      activeLayerRef.current = at - 1;
    });
  };
  const mergeActiveDown = () => {
    if (activeLayerRef.current === 0) return;
    layerOp(() => {
      const at = activeLayerRef.current;
      layersRef.current = mergeDown(layersRef.current, at);
      activeLayerRef.current = at - 1;
    });
  };
  const moveLayer = (dir: 1 | -1) => {
    const at = activeLayerRef.current, to = at + dir;
    if (at === 0 || to < 1 || to >= layersRef.current.length) return; // the base stays at the bottom
    layerOp(() => {
      const next = layersRef.current.slice();
      [next[at], next[to]] = [next[to], next[at]];
      layersRef.current = next;
      activeLayerRef.current = to;
    });
  };
  const selectLayer = (i: number) => {
    if (i === activeLayerRef.current) return;
    if (floatSelRef.current) { commitFloat(); }
    activeLayerRef.current = i;
    setLayersVersion(v => v + 1);
  };
  const toggleLayerVisible = (i: number) => {
    layersRef.current = layersRef.current.map((l, j) => j === i ? { ...l, visible: !l.visible } : l);
    setLayersVersion(v => v + 1);
    commitRedraw();
  };
  const layerLabel = (layer: Layer, index: number) =>
    index === 0 ? (l.layerBase || 'Background') : layer.name ? `"${layer.name}"` : `${l.layerName || 'Layer'} ${layer.id}`;

  const performReset = () => {
    pushUndo();
    layersRef.current = [{ id: 0, name: '', visible: true, buffer: new Uint8Array(initialIndices) }];
    activeLayerRef.current = 0;
    setLayersVersion(v => v + 1);
    commitRedraw();
    forceRender(n => n + 1);
    setShowResetConfirm(false);
  };

  // Derive export mask + indices (transparent marker -> mask=1, underlying index -> 0)
  const buildExportData = (): { indices: Uint8Array; mask: Uint8Array } => {
    // Exports what is shown: all visible layers flattened.
    const layers = layersRef.current;
    const buf = layers.length === 1 ? layers[0].buffer : compositeLayers(layers, width * height);
    const indices = new Uint8Array(buf.length);
    const mask = new Uint8Array(buf.length);
    for (let i = 0; i < buf.length; i++) {
      if (buf[i] === TRANSPARENT_INDEX) { indices[i] = 0; mask[i] = 1; }
      else { indices[i] = buf[i]; mask[i] = 0; }
    }
    return { indices, mask };
  };

  const cssW = nativeW * zoom;
  const cssH = nativeH * zoom;
  const gridCellW = pixelAspectX * zoom;
  const gridVisible = showGrid && zoom >= GRID_MIN_ZOOM / Math.max(1, pixelAspectX === 2 ? 1.4 : 1);

  return (
    <div className="h-screen bg-slate-950 text-slate-200 flex flex-col overflow-hidden">
      {/* Top toolbar */}
      <div className="border-b border-slate-800/60 bg-slate-900/70 backdrop-blur-md sticky top-0 z-40">
        <div className="max-w-[1600px] mx-auto px-3 h-14 flex items-center gap-3">
          <button onClick={() => { if (isDirty()) setShowBackConfirm(true); else onBack(); }} className="flex items-center space-x-1.5 text-sm font-medium text-slate-200 hover:text-white shrink-0">
            <ArrowLeft size={18} />
            <span>{l.back || 'Back to converter'}</span>
          </button>
          <div className="w-px h-7 bg-slate-800 shrink-0" />

          {/* Tools */}
          <div className="flex items-center gap-1.5 shrink-0">
            {([
              ['pencil', Pencil, l.pencil || 'Pencil'],
              ['eraser', Eraser, l.eraser || 'Eraser'],
              ['line', Minus, l.line || 'Line'],
              ['rect', Square, l.rectangle || 'Rectangle'],
              ['rect-filled', Square, l.rectangleFilled || 'Filled rectangle'],
              ['ellipse', Circle, l.ellipse || 'Ellipse'],
              ['fill', PaintBucket, l.fill || 'Fill'],
              ['select', Crop, l.select || 'Select / move a rectangular area'],
              ['text', Type, l.text || 'Text'],
              ['move', Move, l.moveLayer || 'Move the active layer'],
            ] as [EditorTool, typeof Pencil, string][]).map(([id, Icon, title]) => (
              <button
                key={id}
                onClick={() => setTool(id)}
                title={title}
                className={`p-2.5 rounded-lg ${tool === id ? 'bg-blue-600 text-white' : 'bg-slate-800/60 text-slate-300 hover:text-white hover:bg-slate-800'} ${id === 'rect-filled' ? 'relative' : ''}`}
              >
                <Icon size={19} fill={id === 'rect-filled' ? 'currentColor' : 'none'} />
              </button>
            ))}
          </div>
          {floatSel && (
            <>
              <div className="w-px h-7 bg-slate-800 shrink-0" />
              <div className="flex items-center gap-1.5 shrink-0">
                <button onClick={commitFloat} title={l.selectConfirm || 'Place here (Enter)'} className="p-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white"><Check size={18} /></button>
                <button onClick={cancelFloat} title={l.selectCancel || 'Cancel move (Esc)'} className="p-2.5 rounded-lg bg-slate-800/60 hover:bg-slate-800 text-slate-300 hover:text-white"><XIcon size={18} /></button>
                <button onClick={stampHere} title={l.stamp || 'Stamp a copy here and keep moving (S)'} className="p-2.5 rounded-lg bg-slate-800/60 hover:bg-slate-800 text-slate-300 hover:text-white"><Stamp size={18} /></button>
                <button onClick={copyFloat} title={l.copy || 'Copy (Ctrl+C)'} className="p-2.5 rounded-lg bg-slate-800/60 hover:bg-slate-800 text-slate-300 hover:text-white"><Copy size={18} /></button>
              </div>
            </>
          )}
          {hasClip && (
            <button onClick={pasteClip} title={l.paste || 'Paste (Ctrl+V)'} className="p-2.5 rounded-lg bg-slate-800/60 hover:bg-slate-800 text-slate-300 hover:text-white shrink-0"><ClipboardPaste size={18} /></button>
          )}
          <div className="w-px h-7 bg-slate-800 shrink-0" />

          {/* Undo / Redo */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={handleUndo}
              disabled={undoStack.current.length === 0}
              title="Undo (Ctrl+Z)"
              className="p-2.5 rounded-lg bg-slate-800/60 hover:bg-slate-800 text-slate-300 hover:text-white disabled:opacity-30 disabled:pointer-events-none"
            ><Undo2 size={18} /></button>
            <button
              onClick={handleRedo}
              disabled={redoStack.current.length === 0}
              title="Redo (Ctrl+Y)"
              className="p-2.5 rounded-lg bg-slate-800/60 hover:bg-slate-800 text-slate-300 hover:text-white disabled:opacity-30 disabled:pointer-events-none"
            ><Redo2 size={18} /></button>
          </div>
          <div className="w-px h-7 bg-slate-800 shrink-0" />

          {/* Thickness */}
          <div className="flex items-center gap-2 shrink-0">
            <span className="text-sm font-medium text-slate-300">{l.thickness || 'Size'}</span>
            <input
              type="range" min={1} max={8} value={thickness}
              onChange={e => setThickness(parseInt(e.target.value))}
              className="w-20 accent-blue-500"
            />
            <span className="text-sm font-mono text-slate-200 w-4">{thickness}</span>
          </div>
          <div className="w-px h-7 bg-slate-800 shrink-0" />

          {/* Zoom */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button onClick={() => setZoomIdx(i => clampInt(i - 1, 0, ZOOM_LEVELS.length - 1))} className="p-2 rounded-lg bg-slate-800/60 hover:bg-slate-800 text-slate-300 hover:text-white"><ZoomOut size={17} /></button>
            <span className="text-sm font-mono text-slate-200 w-10 text-center">{zoom}x</span>
            <button onClick={() => setZoomIdx(i => clampInt(i + 1, 0, ZOOM_LEVELS.length - 1))} className="p-2 rounded-lg bg-slate-800/60 hover:bg-slate-800 text-slate-300 hover:text-white"><ZoomIn size={17} /></button>
            <button
              onClick={() => setCheckerFill(v => !v)}
              title={l.checkerFill || 'Checkerboard fill: draw with primary + secondary in a checker pattern'}
              className={`p-2 rounded-lg ${checkerFill ? 'bg-blue-600 text-white' : 'bg-slate-800/60 text-slate-300'} hover:text-white`}
            >
              <LayoutGrid size={17} />
            </button>
            <button onClick={() => setShowGrid(g => !g)} title={l.grid || 'Pixel grid'} className={`p-2 rounded-lg ${showGrid ? 'bg-slate-700 text-white' : 'bg-slate-800/60 text-slate-300'} hover:text-white`}><Grid3x3 size={17} /></button>
            {supportsTransparency && (
              <button
                onClick={() => setShowTransparencyOverlay(v => !v)}
                title={l.transparencyToggle || 'Show/hide the transparent-color highlight on the canvas'}
                className={`p-2 rounded-lg ${showTransparencyOverlay ? 'bg-slate-700 text-white' : 'bg-slate-800/60 text-slate-300'} hover:text-white`}
              >
                {showTransparencyOverlay ? <Eye size={17} /> : <EyeOff size={17} />}
              </button>
            )}
            <div className="w-px h-7 bg-slate-800 shrink-0" />
            <button onClick={flipHorizontal} title={l.flipHorizontal || 'Flip horizontally'} className="p-2 rounded-lg bg-slate-800/60 hover:bg-slate-800 text-slate-300 hover:text-white"><FlipHorizontal size={17} /></button>
            <button onClick={flipVertical} title={l.flipVertical || 'Flip vertically'} className="p-2 rounded-lg bg-slate-800/60 hover:bg-slate-800 text-slate-300 hover:text-white"><FlipVertical size={17} /></button>
            <div className="w-px h-7 bg-slate-800 shrink-0" />
            <button onClick={() => scrollBy(0, -1)} title={l.scrollUp || 'Scroll up (wraps around)'} className="p-2 rounded-lg bg-slate-800/60 hover:bg-slate-800 text-slate-300 hover:text-white"><ArrowUp size={17} /></button>
            <button onClick={() => scrollBy(0, 1)} title={l.scrollDown || 'Scroll down (wraps around)'} className="p-2 rounded-lg bg-slate-800/60 hover:bg-slate-800 text-slate-300 hover:text-white"><ArrowDown size={17} /></button>
            <button onClick={() => scrollBy(-1, 0)} title={l.scrollLeft || 'Scroll left (wraps around)'} className="p-2 rounded-lg bg-slate-800/60 hover:bg-slate-800 text-slate-300 hover:text-white"><ArrowLeft size={17} /></button>
            <button onClick={() => scrollBy(1, 0)} title={l.scrollRight || 'Scroll right (wraps around)'} className="p-2 rounded-lg bg-slate-800/60 hover:bg-slate-800 text-slate-300 hover:text-white"><ArrowRight size={17} /></button>
            <div className="w-px h-7 bg-slate-800 shrink-0" />
            <button onClick={() => setShowResetConfirm(true)} title="Reset" className="p-2 rounded-lg bg-slate-800/60 hover:bg-slate-800 text-slate-300 hover:text-white"><RotateCcw size={17} /></button>
          </div>

          <div className="flex-1" />
          {onLangChange && (
            <div className="relative flex items-center bg-slate-900 border border-slate-700/70 rounded-lg px-2 py-1 text-slate-200 hover:text-white transition-colors focus-within:ring-2 focus-within:ring-blue-500/50 focus-within:border-blue-500/50 shrink-0">
              <Languages size={13} className="text-blue-400 mr-1.5 flex-shrink-0" />
              <select
                value={lang}
                onChange={e => onLangChange(e.target.value)}
                className="bg-slate-900 text-slate-200 font-bold text-[11px] font-mono uppercase focus:outline-none cursor-pointer pr-1 py-0.5 appearance-none"
              >
                {LANGUAGE_OPTIONS.map(code => (
                  <option key={code} value={code} className="bg-slate-900 text-slate-100 font-semibold">{code.toUpperCase()}</option>
                ))}
              </select>
            </div>
          )}
          <input ref={openFileInputRef} type="file" accept=".bmp,.bin,.zx7" className="hidden" onChange={handleOpenFileChange} />
        </div>
        {tool === 'text' && (
          <div className="max-w-[1600px] mx-auto px-3 py-2 flex flex-wrap items-center gap-3 border-t border-slate-800/60 text-sm" data-testid="text-options">
            <Type size={16} className="text-blue-400 shrink-0" />
            <input
              type="text"
              value={textValue}
              onChange={e => setTextValue(e.target.value)}
              placeholder={l.textPlaceholder || 'Text to place'}
              className="bg-slate-900 border border-slate-700 rounded-md px-2 py-1 w-56 text-slate-100 focus:outline-none focus:border-blue-500"
            />
            <label className="flex items-center gap-1.5 text-slate-300">
              {l.textSize || 'Size'}
              <input
                type="number" min={6} max={64} value={textSize}
                onChange={e => setTextSize(clampInt(parseInt(e.target.value) || 12, 6, 64))}
                className="bg-slate-900 border border-slate-700 rounded-md px-1.5 py-1 w-16 text-slate-100 font-mono"
              />
              <span className="text-slate-500 text-xs">px</span>
            </label>
            <label className="flex items-center gap-1.5 text-slate-300">
              {l.textFont || 'Font'}
              <select value={textFont} onChange={e => setTextFont(e.target.value as TextFont)} className="bg-slate-900 border border-slate-700 rounded-md px-1.5 py-1 text-slate-100">
                <option value="pixel">{l.textPixelFont || 'Pixel 3×5 (TVC)'}</option>
                <option value="mono">Mono</option>
                <option value="sans">Sans</option>
              </select>
            </label>
            <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
              <input type="checkbox" checked={textBold} onChange={e => setTextBold(e.target.checked)} className="accent-blue-500" />
              {l.textBold || 'Bold'}
            </label>
            <span className="text-slate-500 text-xs">{l.textHint || 'Click on the image to place it (left: primary, right: secondary colour), then drag it and press Enter.'}</span>
          </div>
        )}
      </div>

      <div className="flex-1 flex overflow-hidden min-h-0">
        {/* Left side panel */}
        <div className="w-64 shrink-0 min-h-0 border-r border-slate-800/60 bg-slate-900/60 p-3 flex flex-col gap-3 overflow-y-auto">
          {/* Preview */}
          <div>
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-300 mb-1">{l.preview || 'Preview'}</div>
            <div className="bg-black rounded border border-slate-800 flex items-center justify-center p-1">
              <canvas
                ref={previewCanvasRef}
                width={Math.min(150, width * pixelAspectX)}
                height={Math.round(Math.min(150, width * pixelAspectX) * (height / (width * pixelAspectX)))}
                style={{ imageRendering: 'pixelated', width: '100%', height: 'auto' }}
              />
            </div>
          </div>

          {/* Open */}
          <button
            onClick={handleOpenClick}
            title={l.openHint || 'Open a previously exported BMP, BIN, or BIN.ZX7 file, without conversion'}
            className="flex items-center justify-center space-x-1.5 text-xs py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 font-medium"
          >
            <FolderOpen size={13} /><span>{l.open || 'Open'}</span>
          </button>

          {/* Colors */}
          <div>
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-300 mb-1">{l.colors || 'Colors'}</div>
            <div className="flex items-center gap-2 mb-1.5">
              <div className="flex flex-col items-center">
                <div
                  className="w-8 h-8 rounded border-2 border-white/80 shadow"
                  style={primaryColor === TRANSPARENT_INDEX
                    ? { background: `repeating-conic-gradient(#ff00aa 0% 25%, #1e1e1e 0% 50%) 0 / 6px 6px` }
                    : { backgroundColor: palette[primaryColor] }}
                  title={l.primaryColor || 'Primary (left click)'}
                />
                <span className="text-[10px] font-semibold text-slate-300">L</span>
              </div>
              <div className="flex flex-col items-center">
                <div
                  className="w-8 h-8 rounded border-2 border-white/40 shadow"
                  style={secondaryColor === TRANSPARENT_INDEX
                    ? { background: `repeating-conic-gradient(#ff00aa 0% 25%, #1e1e1e 0% 50%) 0 / 6px 6px` }
                    : { backgroundColor: palette[secondaryColor] }}
                  title={l.secondaryColor || 'Secondary (right click)'}
                />
                <span className="text-[10px] font-semibold text-slate-300">R</span>
              </div>
              {/* Mode and size of the image being edited */}
              <div className="ml-auto text-right leading-tight" data-testid="editor-format" title={`${width}×${height}${pixelAspectX === 2 ? ' (2:1)' : ''}`}>
                <div className="text-[11px] font-semibold text-slate-200">
                  {mode === 'tvc-16' ? (l.mode16 || '16 colors') : mode === 'tvc-4' ? (l.mode4 || '4 colors') : mode === 'tvc-2' ? (l.mode2 || '2 colors') : 'TVC256k++'}
                </div>
                <div className="text-[11px] font-mono text-emerald-400">{width}×{height}</div>
                <div className="text-[10px] text-slate-500">{pixelAspectX === 2 ? '2:1' : '1:1'}</div>
              </div>
            </div>
            <div className={`grid gap-1.5 ${supportsTransparency || mode === 'tvc-4' ? 'grid-cols-4' : 'grid-cols-2'}`}>
              {selectableColors.map((i, slotIdx) => (
                <button
                  key={slotIdx}
                  onClick={() => setPrimaryColor(i)}
                  onContextMenu={e => { e.preventDefault(); setSecondaryColor(i); }}
                  className={`relative w-full aspect-square rounded border-2 ${primaryColor === i ? 'ring-2 ring-blue-400 border-blue-400' : secondaryColor === i ? 'ring-2 ring-amber-400 border-amber-400' : 'border-slate-700'}`}
                  style={{ backgroundColor: palette[i] }}
                >
                  {!supportsTransparency && (
                    <span
                      role="button"
                      onClick={e => { e.stopPropagation(); setRecolorSlot(slotIdx); }}
                      title={l.recolorSlot || 'Change this color'}
                      className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-slate-900 border border-slate-600 flex items-center justify-center text-slate-300 hover:text-white hover:border-slate-400"
                    >
                      <Pencil size={9} />
                    </span>
                  )}
                </button>
              ))}
              {supportsTransparency && (
                <button
                  onClick={() => setPrimaryColor(TRANSPARENT_INDEX)}
                  onContextMenu={e => { e.preventDefault(); setSecondaryColor(TRANSPARENT_INDEX); }}
                  title={l.transparent || 'Transparent'}
                  className={`w-full aspect-square rounded border-2 ${primaryColor === TRANSPARENT_INDEX ? 'ring-2 ring-blue-400 border-blue-400' : secondaryColor === TRANSPARENT_INDEX ? 'ring-2 ring-amber-400 border-amber-400' : 'border-slate-700'}`}
                  style={{ background: `repeating-conic-gradient(#ff00aa 0% 25%, #1e1e1e 0% 50%) 0 / 6px 6px` }}
                />
              )}
            </div>
            {recolorSlot !== null && (
              <div className="mt-2 p-2 rounded border border-slate-700 bg-slate-800/80">
                <div className="text-[10px] text-slate-400 mb-1.5">{l.recolorHint || 'Pick a new color for this slot:'}</div>
                <div className="grid grid-cols-5 gap-1">
                  {palette.map((hex, i) => (
                    <button
                      key={i}
                      onClick={() => handleChangeActiveColor(recolorSlot, i)}
                      className={`w-full aspect-square rounded border ${selectableColors[recolorSlot] === i ? 'ring-2 ring-blue-400 border-blue-400' : 'border-slate-700'}`}
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
                <button onClick={() => setRecolorSlot(null)} className="mt-1.5 text-[10px] text-slate-500 hover:text-slate-300 underline">
                  {l.cancel || 'Cancel'}
                </button>
              </div>
            )}
          </div>

          <div className="flex-1" />

          {/* Layers */}
          <div data-testid="layers-panel">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-300 flex items-center gap-1.5"><LayersIcon size={13} />{l.layers || 'Layers'}</span>
              <div className="flex items-center gap-0.5">
                <button onClick={addLayer} title={l.addLayer || 'New layer'} className="p-1 rounded hover:bg-slate-800 text-slate-300 hover:text-white"><Plus size={14} /></button>
                <button onClick={() => moveLayer(1)} disabled={activeLayerRef.current === 0 || activeLayerRef.current === layersRef.current.length - 1} title={l.moveLayerUp || 'Move layer up'} className="p-1 rounded hover:bg-slate-800 text-slate-300 hover:text-white disabled:opacity-30 disabled:pointer-events-none"><ChevronUp size={14} /></button>
                <button onClick={() => moveLayer(-1)} disabled={activeLayerRef.current <= 1} title={l.moveLayerDown || 'Move layer down'} className="p-1 rounded hover:bg-slate-800 text-slate-300 hover:text-white disabled:opacity-30 disabled:pointer-events-none"><ChevronDown size={14} /></button>
                <button onClick={mergeActiveDown} disabled={activeLayerRef.current === 0} title={l.mergeDown || 'Merge into the layer below'} className="p-1 rounded hover:bg-slate-800 text-slate-300 hover:text-white disabled:opacity-30 disabled:pointer-events-none"><Merge size={14} /></button>
                <button onClick={deleteLayer} disabled={activeLayerRef.current === 0} title={l.deleteLayer || 'Delete layer'} className="p-1 rounded hover:bg-slate-800 text-slate-300 hover:text-rose-400 disabled:opacity-30 disabled:pointer-events-none"><Trash2 size={14} /></button>
              </div>
            </div>
            <div className="flex flex-col gap-1">
              {layersRef.current.map((layer, i) => ({ layer, i })).reverse().map(({ layer, i }) => (
                <div
                  key={layer.id}
                  data-layer-index={i}
                  onClick={() => selectLayer(i)}
                  className={`flex items-center gap-2 px-2 py-1 rounded border cursor-pointer text-xs ${i === activeLayerRef.current ? 'border-blue-500 bg-blue-600/15 text-white' : 'border-slate-800 bg-slate-950/40 text-slate-300 hover:border-slate-600'}`}
                >
                  <button
                    onClick={(e) => { e.stopPropagation(); toggleLayerVisible(i); }}
                    title={l.layerVisibility || 'Show / hide'}
                    className="text-slate-400 hover:text-white"
                  >
                    {layer.visible ? <Eye size={13} /> : <EyeOff size={13} />}
                  </button>
                  <span className={`truncate ${layer.visible ? '' : 'opacity-50 line-through'}`}>{layerLabel(layer, i)}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Save */}
          <div>
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-300 mb-1">{l.save || 'Save'}</div>
            <div className="grid grid-cols-1 gap-1.5">
              <button
                onClick={() => { const { indices, mask } = buildExportData(); onSaveBMP(1, indices, mask); }}
                className="flex items-center justify-center space-x-1.5 text-xs py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-100 font-medium"
              >
                <Download size={13} /><span>{l.saveBmp11 || 'BMP (1:1)'}</span>
              </button>
              {mode === 'tvc-16' && (
                <button
                  onClick={() => { const { indices, mask } = buildExportData(); onSaveBMP(2, indices, mask); }}
                  className="flex items-center justify-center space-x-1.5 text-xs py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-100 font-medium"
                >
                  <Download size={13} /><span>{l.saveBmp21 || 'BMP (2:1)'}</span>
                </button>
              )}
              <button
                onClick={() => { const { indices, mask } = buildExportData(); onSaveBIN(indices, mask, selectableColors); }}
                className="flex items-center justify-center space-x-1.5 text-xs py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-100 font-medium"
              >
                <Download size={13} /><span>{l.saveBin || 'BIN'}</span>
              </button>
              <button
                onClick={() => { const { indices, mask } = buildExportData(); onSaveBINZX7(indices, mask, selectableColors); }}
                className="flex items-center justify-center space-x-1.5 text-xs py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-100 font-medium"
              >
                <Download size={13} /><span>{l.saveBinZx7 || 'BIN (ZX7)'}</span>
              </button>
            </div>
          </div>

          <div className="text-[11px] text-slate-400 leading-snug border-t border-slate-800 pt-2">
            {l.panHint || 'Scroll to zoom. Middle-click drag (or the scrollbars) to pan. Left click = primary color, right click = secondary color.'}
          </div>
        </div>

        {/* Canvas viewport */}
        <div
          ref={containerRef}
          className="flex-1 min-w-0 min-h-0 overflow-auto bg-[#0a0a0f] relative"
          style={{
            backgroundImage: 'linear-gradient(45deg, #14141c 25%, transparent 25%), linear-gradient(-45deg, #14141c 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #14141c 75%), linear-gradient(-45deg, transparent 75%, #14141c 75%)',
            backgroundSize: '20px 20px',
            backgroundPosition: '0 0, 0 10px, 10px -10px, -10px 0px'
          }}
          onWheel={handleWheel}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={endDraw}
          onMouseLeave={() => { setHoverPixel(null); endDraw(); if (tool === 'text' && !floatSelRef.current) clearOverlay(); }}
          onContextMenu={e => e.preventDefault()}
        >
          <div className="relative inline-block m-8" style={{ width: cssW, height: cssH }}>
            <canvas
              ref={canvasRef}
              width={nativeW}
              height={nativeH}
              style={{ width: cssW, height: cssH, imageRendering: 'pixelated' }}
              className="absolute top-0 left-0 shadow-2xl"
            />
            <canvas
              ref={overlayCanvasRef}
              width={nativeW}
              height={nativeH}
              style={{ width: cssW, height: cssH, imageRendering: 'pixelated' }}
              className="absolute top-0 left-0 pointer-events-none"
            />
            {gridVisible && (
              <div
                className="absolute top-0 left-0 pointer-events-none"
                style={{
                  width: cssW, height: cssH,
                  backgroundImage: `linear-gradient(to right, rgba(255,255,255,0.18) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.18) 1px, transparent 1px)`,
                  backgroundSize: `${gridCellW}px ${zoom}px`
                }}
              />
            )}
            {hoverPixel && (() => {
              // Preview the exact footprint the brush would paint. Mirrors
              // drawThickPixel's geometry (a thickness x thickness square
              // anchored by half = floor((thickness-1)/2)), so what the
              // outline covers is what a click actually changes. Tools that
              // ignore the thickness slider (filled rect, bucket, select)
              // keep the plain single-pixel cursor.
              const usesThickness = tool === 'pencil' || tool === 'line' || tool === 'rect' || tool === 'ellipse';
              const t = usesThickness ? thickness : 1;
              const half = Math.floor((t - 1) / 2);
              return (
                <div
                  className="absolute pointer-events-none border border-white mix-blend-difference"
                  style={{
                    left: (hoverPixel.x - half) * gridCellW,
                    top: (hoverPixel.y - half) * zoom,
                    width: gridCellW * t,
                    height: zoom * t
                  }}
                />
              );
            })()}
          </div>
        </div>
      </div>

      {colorMapDlg && (() => {
        const dlg = colorMapDlg;
        const withTransparent = dlg.mode === 'tvc-16' || dlg.mode === 'tvc256k';
        const choices = [...palette.map((_, i) => i), ...(withTransparent ? [TRANSPARENT_INDEX] : [])];
        const limit = dlg.mode === 'tvc-4' ? 4 : dlg.mode === 'tvc-2' ? 2 : 0;
        const used = new Set(dlg.colors.map((c) => c.idx)).size;
        const hex = (rgb: number) => '#' + rgb.toString(16).padStart(6, '0').toUpperCase();
        const swatchStyle = (i: number) => i === TRANSPARENT_INDEX
          ? { background: 'repeating-conic-gradient(#ff00aa 0% 25%, #1e1e1e 0% 50%) 0 / 6px 6px' }
          : { backgroundColor: palette[i] };
        return (
          <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4" data-testid="color-map">
            <div className="bg-slate-900 border border-slate-700 rounded-xl p-5 w-full max-w-xl shadow-2xl flex flex-col max-h-[90vh]">
              <p className="text-sm text-slate-200 font-medium">{l.colorMapTitle || "This BMP doesn't use the TVC colours. Choose a TVC colour for each of its colours:"}</p>
              <p className="text-xs text-slate-500 mt-1 mb-3">{l.colorMapHint || 'The nearest colour is pre-selected. Colours are listed by how many pixels use them.'}</p>
              <div className="overflow-y-auto pr-1 flex flex-col gap-1.5">
                {dlg.colors.map((c, ci) => (
                  <div key={c.rgb} className="flex items-center gap-2" data-color-row={hex(c.rgb)}>
                    <div className="w-7 h-7 rounded border border-white/30 shrink-0" style={{ backgroundColor: hex(c.rgb) }} title={hex(c.rgb)} />
                    <div className="w-20 shrink-0 leading-tight">
                      <div className="text-[11px] font-mono text-slate-300">{hex(c.rgb)}</div>
                      <div className="text-[10px] text-slate-500">{((c.count / dlg.total) * 100).toFixed(c.count / dlg.total < 0.01 ? 2 : 1)}%</div>
                    </div>
                    <span className="text-slate-600">→</span>
                    <div className="flex flex-wrap gap-0.5">
                      {choices.map((i) => (
                        <button
                          key={i}
                          data-choice={i}
                          onClick={() => setColorMapDlg((d) => d && { ...d, colors: d.colors.map((x, xi) => xi === ci ? { ...x, idx: i } : x) })}
                          title={i === TRANSPARENT_INDEX ? (l.transparent || 'Transparent') : (l.colorNames?.[i] || palette[i])}
                          className={`w-5 h-5 rounded-sm ${c.idx === i ? 'ring-2 ring-blue-400 ring-offset-1 ring-offset-slate-900' : 'border border-black/40'}`}
                          style={swatchStyle(i)}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              {dlg.more > 0 && <p className="text-xs text-slate-500 mt-2">{(l.colorMapMore || '{n} more rarely used colours get the nearest TVC colour.').replace('{n}', String(dlg.more))}</p>}
              {limit > 0 && used > limit && <p className="text-xs text-amber-400 mt-2" data-testid="color-map-warning">{(l.colorMapTooMany || 'This mode can show {limit} colours at once, {used} are chosen now.').replace('{limit}', String(limit)).replace('{used}', String(used))}</p>}
              <div className="flex justify-end gap-2 mt-4">
                <button onClick={() => setColorMapDlg(null)} className="px-3 py-1.5 text-xs rounded bg-slate-800 hover:bg-slate-700 text-slate-200">{l.cancel || 'Cancel'}</button>
                <button onClick={confirmColorMap} className="px-3 py-1.5 text-xs rounded bg-blue-600 hover:bg-blue-500 text-white">{l.load || 'Load'}</button>
              </div>
            </div>
          </div>
        );
      })()}

      {bmpPicker && (() => {
        const info = readBmpInfo(bmpPicker.buffer)!;
        const is16 = bmpPicker.selected === 'tvc-16';
        const outW = is16 && bmpPicker.doubled ? Math.floor(info.width / 2) : info.width;
        const modes: [TVCEditorMode, string][] = [['tvc-16', `${l.mode16 || '16 colors'} (2:1)`], ['tvc-4', l.mode4 || '4 colors'], ['tvc-2', l.mode2 || '2 colors'], ['tvc256k', '256k']];
        return (
          <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4" data-testid="bmp-picker">
            <div className="bg-slate-900 border border-slate-700 rounded-xl p-5 max-w-sm shadow-2xl">
              <p className="text-sm text-slate-200 mb-4 font-medium">
                {(l.bmpPickerTitle || 'Image size: {w}×{h}. Which mode should it open as?').replace('{w}', String(info.width)).replace('{h}', String(info.height))}
              </p>
              <div className="grid grid-cols-2 gap-2 mb-3">
                {modes.map(([m, label]) => (
                  <button
                    key={m}
                    data-mode={m}
                    onClick={() => setBmpPicker(p => p && { ...p, selected: m })}
                    className={`px-3 py-2 rounded border text-xs ${bmpPicker.selected === m ? 'border-blue-500 bg-blue-500/10 text-white' : 'border-slate-700 text-slate-400 hover:border-slate-600'}`}
                  >{label}</button>
                ))}
              </div>
              {is16 && (
                <label className="flex items-center gap-2 text-xs text-slate-300 mb-3 cursor-pointer">
                  <input type="checkbox" checked={bmpPicker.doubled} onChange={e => setBmpPicker(p => p && { ...p, doubled: e.target.checked })} className="accent-blue-500" data-testid="bmp-doubled" />
                  {l.bmpDoubled || 'Saved with 2:1 pixels (every TVC pixel is 2 BMP pixels wide)'}
                </label>
              )}
              <p className="text-xs text-slate-400 mb-4" data-testid="bmp-result">
                {(l.bmpResult || 'In the editor: {w}×{h} TVC pixels').replace('{w}', String(outW)).replace('{h}', String(info.height))}
              </p>
              <div className="flex justify-end gap-2">
                <button onClick={() => setBmpPicker(null)} className="px-3 py-1.5 text-xs rounded bg-slate-800 hover:bg-slate-700 text-slate-200">{l.cancel || 'Cancel'}</button>
                <button onClick={confirmBmpPicker} className="px-3 py-1.5 text-xs rounded bg-blue-600 hover:bg-blue-500 text-white">{l.load || 'Load'}</button>
              </div>
            </div>
          </div>
        );
      })()}

      {binPicker && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-xl p-5 max-w-sm shadow-2xl">
            <p className="text-sm text-slate-200 mb-1 font-medium">
              {l.binSizeMismatchTitle || "This file's size doesn't exactly match a known resolution."}
            </p>
            <p className="text-xs text-slate-500 mb-4">
              {(l.binSizeMismatchHint || 'File size: {size} bytes. Pick which resolution to interpret it as (best guess pre-selected):').replace('{size}', String(binPicker.buffer.byteLength))}
            </p>
            <div className="flex flex-col gap-2 mb-4">
              <button
                onClick={() => setBinPicker(p => p && { ...p, selected: 'tvc-16', ...sizeForMode('tvc-16', p.buffer.byteLength) })}
                className={`text-left px-3 py-2 rounded border text-xs ${binPicker.selected === 'tvc-16' ? 'border-blue-500 bg-blue-500/10 text-white' : 'border-slate-700 text-slate-400 hover:border-slate-600'}`}
              >
                {l.mode16 || '16 colors'} - 128×240 (2:1) <span className="text-slate-600">- {BIN_SIZES['tvc-16']} bytes</span>
              </button>
              <button
                onClick={() => setBinPicker(p => p && { ...p, selected: 'tvc-4', ...sizeForMode('tvc-4', p.buffer.byteLength) })}
                className={`text-left px-3 py-2 rounded border text-xs ${binPicker.selected === 'tvc-4' ? 'border-blue-500 bg-blue-500/10 text-white' : 'border-slate-700 text-slate-400 hover:border-slate-600'}`}
              >
                {l.mode4 || '4 colors'} - 256×240 (1:1) <span className="text-slate-600">- {BIN_SIZES['tvc-4']} bytes</span>
              </button>
              <button
                onClick={() => setBinPicker(p => p && { ...p, selected: 'tvc-2', ...sizeForMode('tvc-2', p.buffer.byteLength) })}
                className={`text-left px-3 py-2 rounded border text-xs ${binPicker.selected === 'tvc-2' ? 'border-blue-500 bg-blue-500/10 text-white' : 'border-slate-700 text-slate-400 hover:border-slate-600'}`}
              >
                {l.mode2 || '2 colors'} - 512×240 (1:1) <span className="text-slate-600">- {BIN_SIZES['tvc-2']} bytes</span>
              </button>
              <button
                onClick={() => setBinPicker(p => p && { ...p, selected: 'tvc256k', ...sizeForMode('tvc256k', p.buffer.byteLength) })}
                className={`text-left px-3 py-2 rounded border text-xs ${binPicker.selected === 'tvc256k' ? 'border-blue-500 bg-blue-500/10 text-white' : 'border-slate-700 text-slate-400 hover:border-slate-600'}`}
              >
                256k - 256×240 (1:1) <span className="text-slate-600">- {BIN_SIZES['tvc256k']} bytes</span>
              </button>
            </div>
            <div className="flex items-center gap-3 mb-2 text-xs text-slate-300" data-testid="bin-size">
              <label className="flex items-center gap-1.5">
                {l.binWidth || 'Width'}
                <input
                  type="number" min={1} max={2048} step={BIN_PIXELS_PER_BYTE[binPicker.selected]} value={binPicker.width}
                  onChange={e => setBinPicker(p => p && { ...p, width: parseInt(e.target.value) || 1 })}
                  className="bg-slate-950 border border-slate-700 rounded px-1.5 py-1 w-20 font-mono text-slate-100"
                  data-dim="w"
                />
              </label>
              <span className="text-slate-500">×</span>
              <label className="flex items-center gap-1.5">
                {l.binHeight || 'Height'}
                <input
                  type="number" min={1} max={2048} value={binPicker.height}
                  onChange={e => setBinPicker(p => p && { ...p, height: parseInt(e.target.value) || 1 })}
                  className="bg-slate-950 border border-slate-700 rounded px-1.5 py-1 w-20 font-mono text-slate-100"
                  data-dim="h"
                />
              </label>
            </div>
            {(() => {
              const need = binByteSize(binPicker.selected, Math.max(1, binPicker.width), Math.max(1, binPicker.height));
              const diff = binPicker.buffer.byteLength - need;
              return (
                <p className={`text-xs mb-4 ${diff === 0 ? 'text-emerald-400' : 'text-amber-400'}`} data-testid="bin-size-status">
                  {(l.binNeeded || 'This size needs {need} bytes:').replace('{need}', String(need))}{' '}
                  {diff === 0
                    ? (l.binExact || 'matches the file exactly.')
                    : diff > 0
                      ? (l.binExtra || 'the file is {n} bytes longer, the rest is ignored.').replace('{n}', String(diff))
                      : (l.binMissing || 'the file is {n} bytes shorter, the missing part stays empty.').replace('{n}', String(-diff))}
                </p>
              );
            })()}
            <div className="flex justify-end gap-2">
              <button onClick={() => setBinPicker(null)} className="px-3 py-1.5 text-xs rounded bg-slate-800 hover:bg-slate-700 text-slate-200">
                {l.cancel || 'Cancel'}
              </button>
              <button onClick={confirmBinPicker} className="px-3 py-1.5 text-xs rounded bg-blue-600 hover:bg-blue-500 text-white">
                {l.load || 'Load'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showBackConfirm && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-xl p-5 max-w-sm shadow-2xl">
            <p className="text-sm text-slate-200 mb-4">
              {l.unsavedChangesWarning || 'You have unsaved changes that will be lost if you leave without saving.'}
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setShowBackConfirm(false)}
                className="px-3 py-1.5 text-xs rounded bg-slate-800 hover:bg-slate-700 text-slate-200"
              >
                {l.cancel || 'Cancel'}
              </button>
              <button
                onClick={() => { setShowBackConfirm(false); onBack(); }}
                className="px-3 py-1.5 text-xs rounded bg-red-700 hover:bg-red-600 text-white"
              >
                {l.discardAndBack || 'Discard and go back'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showResetConfirm && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-xl p-5 max-w-sm shadow-2xl">
            <p className="text-sm text-slate-200 mb-4">
              {l.resetWarning || 'This resets the image to how it was when you opened it, discarding every edit you made. This can be undone (Ctrl+Z).'}
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setShowResetConfirm(false)}
                className="px-3 py-1.5 text-xs rounded bg-slate-800 hover:bg-slate-700 text-slate-200"
              >
                {l.cancel || 'Cancel'}
              </button>
              <button
                onClick={performReset}
                className="px-3 py-1.5 text-xs rounded bg-red-700 hover:bg-red-600 text-white"
              >
                {l.resetConfirm || 'Reset'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default PixelEditor;

// --- Helper for the "Open" flow: decode a PNG at the exact target
// resolution directly into an index buffer, with no resizing or dithering.
// Returns null (and the caller should show `sizeMismatch`) if the file's
// dimensions don't match.
export const decodePngToIndices = (
  img: HTMLImageElement,
  width: number,
  height: number,
  palette: string[]
): Uint8Array | null => {
  if (img.width !== width || img.height !== height) return null;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, width, height).data;

  const paletteRgb = palette.map(hexToRgb);
  const indices = new Uint8Array(width * height);

  for (let i = 0; i < width * height; i++) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2], a = data[i * 4 + 3];
    if (a < 128) { indices[i] = TRANSPARENT_INDEX; continue; }
    let best = 0, bestDist = Infinity;
    for (let p = 0; p < paletteRgb.length; p++) {
      const pc = paletteRgb[p];
      const d = (r - pc.r) ** 2 + (g - pc.g) ** 2 + (b - pc.b) ** 2;
      if (d < bestDist) { bestDist = d; best = p; }
    }
    indices[i] = best;
  }
  return indices;
};
