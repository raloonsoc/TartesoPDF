import type { Matrix } from '../content/matrix.ts';
import type { PixelWindow } from '../raster/mesh.ts';
import type { PixelSource } from '../raster/paint-source.ts';
import { pixelWords } from '../raster/pixel-words.ts';
import type { Surface } from '../raster/surface.ts';

const CHANNELS = 4;
const MAX_CHANNEL = 255;
const MIN_COPIED_RUN = 16;

export type TileGrid = {
  readonly inverse: Matrix;
  readonly originU: number;
  readonly originV: number;
  readonly xStep: number;
  readonly yStep: number;
};

export function createTileSource(tile: Surface, grid: TileGrid): PixelSource {
  const { pixels, width, height } = tile;
  const { inverse, originU, originV, xStep, yStep } = grid;
  const { a, b, c, d, e, f } = inverse;
  const scaleX = width / xStep;
  const scaleY = height / yStep;
  const positionAt = (x: number, y: number): number => {
    const u = a * x + c * y + e - originU;
    const v = b * x + d * y + f - originV;
    const column = Math.floor((u - Math.floor(u / xStep) * xStep) * scaleX);
    const row = Math.floor((yStep - v + Math.floor(v / yStep) * yStep) * scaleY);
    return clampIndex(row, height) * width + clampIndex(column, width);
  };
  const sample: PixelSource['sample'] = (x, y, out) => {
    readPixel(pixels, positionAt(x, y), out);
  };
  const words = pixelWords(pixels);
  if (words === undefined) return { sample };
  if (b === 0 && c === 0) {
    const columnAt = (x: number): number => positionAt(x + 0.5, 0.5) % width;
    const lineAt = (row: number): number => {
      const start = positionAt(0.5, row + 0.5);
      return start - (start % width);
    };
    return { sample, readRow: createStraightReader(words, columnAt, lineAt) };
  }
  return {
    sample,
    readRow(row, from, output) {
      const y = row + 0.5;
      for (let index = 0; index < output.length; index++) {
        output[index] = words[positionAt(from + index + 0.5, y)] ?? 0;
      }
    },
  };
}

type ColumnRuns = {
  readonly from: number;
  readonly to: number;
  readonly columns: Int32Array;
  readonly ends: Int32Array;
};

function createStraightReader(
  words: Int32Array,
  columnAt: (x: number) => number,
  lineAt: (row: number) => number,
): NonNullable<PixelSource['readRow']> {
  let runs = measureRuns(0, 0, columnAt);
  return (row, from, output) => {
    const to = from + output.length;
    if (from < runs.from || to > runs.to) {
      const known = runs.to > runs.from;
      runs = measureRuns(
        known ? Math.min(from, runs.from) : from,
        known ? Math.max(to, runs.to) : to,
        columnAt,
      );
    }
    const { columns, ends } = runs;
    const line = lineAt(row);
    const last = to - runs.from;
    let cell = from - runs.from;
    while (cell < last) {
      const start = line + (columns[cell] ?? 0);
      const length = Math.min(ends[cell] ?? last, last) - cell;
      const target = cell + runs.from - from;
      if (length >= MIN_COPIED_RUN) output.set(words.subarray(start, start + length), target);
      else
        for (let index = 0; index < length; index++)
          output[target + index] = words[start + index] ?? 0;
      cell += length;
    }
  };
}

function measureRuns(from: number, to: number, columnAt: (x: number) => number): ColumnRuns {
  const count = to - from;
  const columns = new Int32Array(count);
  const ends = new Int32Array(count);
  for (let cell = 0; cell < count; cell++) columns[cell] = columnAt(from + cell);
  let end = count;
  for (let cell = count - 1; cell >= 0; cell--) {
    ends[cell] = end;
    if (cell > 0 && columns[cell] !== (columns[cell - 1] ?? 0) + 1) end = cell;
  }
  return { from, to, columns, ends };
}

export function createWindowSource(surface: Surface, { left, top }: PixelWindow): PixelSource {
  const { pixels, width, height } = surface;
  const sample: PixelSource['sample'] = (x, y, out) => {
    const column = Math.floor(x) - left;
    const row = Math.floor(y) - top;
    if (column < 0 || row < 0 || column >= width || row >= height) {
      out.fill(0);
      return;
    }
    readPixel(pixels, row * width + column, out);
  };
  const words = pixelWords(pixels);
  if (words === undefined) return { sample };
  return {
    sample,
    readRow(row, from, output) {
      const first = Math.max(0, left - from);
      const last = Math.min(output.length, left + width - from);
      if (row < top || row >= top + height || last <= first) {
        output.fill(0);
        return;
      }
      output.fill(0, 0, first);
      output.fill(0, last);
      const line = (row - top) * width + from - left;
      output.set(words.subarray(line + first, line + last), first);
    },
  };
}

function clampIndex(index: number, size: number): number {
  if (index < 0) return 0;
  return index >= size ? size - 1 : index;
}

function readPixel(pixels: Uint8ClampedArray, position: number, out: Float64Array): void {
  const offset = position * CHANNELS;
  out[0] = (pixels[offset] ?? 0) / MAX_CHANNEL;
  out[1] = (pixels[offset + 1] ?? 0) / MAX_CHANNEL;
  out[2] = (pixels[offset + 2] ?? 0) / MAX_CHANNEL;
  out[3] = (pixels[offset + 3] ?? 0) / MAX_CHANNEL;
}
