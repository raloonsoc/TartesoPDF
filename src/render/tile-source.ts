import type { Matrix } from '../content/matrix.ts';
import type { PixelWindow } from '../raster/mesh.ts';
import type { PixelSource } from '../raster/paint-source.ts';
import { pixelWords } from '../raster/pixel-words.ts';
import type { Surface } from '../raster/surface.ts';

const CHANNELS = 4;
const MAX_CHANNEL = 255;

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
  return {
    sample,
    readRow(row, from, output) {
      const y = row + 0.5;
      const count = output.length;
      if (b !== 0) {
        for (let index = 0; index < count; index++) {
          output[index] = words[positionAt(from + index + 0.5, y)] ?? 0;
        }
        return;
      }
      const start = positionAt(from + 0.5, y);
      const line = start - (start % width);
      const offset = c * y + e - originU;
      for (let index = 0; index < count; index++) {
        const u = a * (from + index + 0.5) + offset;
        const column = Math.floor((u - Math.floor(u / xStep) * xStep) * scaleX);
        output[index] = words[line + clampIndex(column, width)] ?? 0;
      }
    },
  };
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
