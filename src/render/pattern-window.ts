import type { DrawTarget, TilingPaintSource } from '../content/draw-target.ts';
import { interpretTilingPattern } from '../content/interpreter.ts';
import type { Matrix } from '../content/matrix.ts';
import { PdfError } from '../cos/pdf-error.ts';
import type { WorkCharge } from '../raster/coverage.ts';
import type { PixelWindow } from '../raster/mesh.ts';
import type { PixelSource } from '../raster/paint-source.ts';
import { createTransparentSurface } from '../raster/surface.ts';
import type { TilePainter } from './frame-paint.ts';

const PATTERN_CELL_WORK = 1024;
const PATTERN_ROW_WORK = 64;
const WINDOW_PIXEL_WORK = 4;
const STEP_TOLERANCE = 1e-9;
const CHANNELS = 4;
const MAX_CHANNEL = 255;

export function createWindowPixelSource(
  source: TilingPaintSource,
  localMatrix: Matrix,
  inverse: Matrix,
  window: PixelWindow,
  paintTile: TilePainter,
  charge: WorkCharge,
): { readonly cells: PixelSource; readonly opaque: boolean } {
  const width = window.right - window.left;
  const height = window.bottom - window.top;
  if (!(width > 0) || !(height > 0)) {
    const empty: PixelSource = {
      sample(_x, _y, out) {
        out.fill(0);
      },
    };
    return { cells: empty, opaque: true };
  }
  charge(width * height * WINDOW_PIXEL_WORK);
  const surface = createTransparentSurface(width, height);
  let opaque = true;
  paintTile(surface, (target) => {
    opaque = paintPatternCells(source, localMatrix, inverse, window, target, charge);
  });
  const pixels = surface.pixels;
  const { left, top } = window;
  const cells: PixelSource = {
    sample(x, y, out) {
      const column = Math.floor(x) - left;
      const row = Math.floor(y) - top;
      if (column < 0 || row < 0 || column >= width || row >= height) {
        out.fill(0);
        return;
      }
      const offset = (row * width + column) * CHANNELS;
      out[0] = (pixels[offset] ?? 0) / MAX_CHANNEL;
      out[1] = (pixels[offset + 1] ?? 0) / MAX_CHANNEL;
      out[2] = (pixels[offset + 2] ?? 0) / MAX_CHANNEL;
      out[3] = (pixels[offset + 3] ?? 0) / MAX_CHANNEL;
    },
  };
  return { cells, opaque };
}

function paintPatternCells(
  source: TilingPaintSource,
  localMatrix: Matrix,
  inverse: Matrix,
  window: PixelWindow,
  target: DrawTarget,
  charge: WorkCharge,
): boolean {
  const { pattern, baseColor } = source;
  const { bbox, xStep, yStep } = pattern;
  let minU = Number.POSITIVE_INFINITY;
  let minV = Number.POSITIVE_INFINITY;
  let maxU = Number.NEGATIVE_INFINITY;
  let maxV = Number.NEGATIVE_INFINITY;
  for (const x of [window.left, window.right]) {
    for (const y of [window.top, window.bottom]) {
      const u = inverse.a * x + inverse.c * y + inverse.e;
      const v = inverse.b * x + inverse.d * y + inverse.f;
      minU = Math.min(minU, u);
      minV = Math.min(minV, v);
      maxU = Math.max(maxU, u);
      maxV = Math.max(maxV, v);
    }
  }
  const firstColumn = Math.floor((minU - bbox.right) / xStep) + 1;
  const lastColumn = Math.ceil((maxU - bbox.left) / xStep) - 1;
  const firstRow = Math.floor((minV - bbox.top) / yStep) + 1;
  const lastRow = Math.ceil((maxV - bbox.bottom) / yStep) - 1;
  if (lastColumn < firstColumn || lastRow < firstRow) return true;
  if (![firstColumn, lastColumn, firstRow, lastRow].every(Number.isSafeInteger)) {
    throw new PdfError('El paso de un patrón es demasiado pequeño para recorrer sus celdas');
  }
  const origin: Matrix = {
    a: localMatrix.a,
    b: localMatrix.b,
    c: localMatrix.c,
    d: localMatrix.d,
    e: localMatrix.e - window.left,
    f: localMatrix.f - window.top,
  };
  let opaque = true;
  for (let row = firstRow; row <= lastRow; row++) {
    charge(PATTERN_ROW_WORK);
    for (let column = firstColumn; column <= lastColumn; column++) {
      charge(PATTERN_CELL_WORK);
      const matrix = cellMatrix(origin, pattern, column, row);
      opaque = interpretTilingPattern(pattern, target, matrix, baseColor) && opaque;
    }
  }
  return opaque;
}

function cellMatrix(
  matrix: Matrix,
  { bbox, xStep, yStep }: TilingPaintSource['pattern'],
  column: number,
  row: number,
): Matrix {
  const u = column * xStep;
  const v = row * yStep;
  const cell: Matrix = {
    a: matrix.a,
    b: matrix.b,
    c: matrix.c,
    d: matrix.d,
    e: matrix.a * u + matrix.c * v + matrix.e,
    f: matrix.b * u + matrix.d * v + matrix.f,
  };
  if (matrix.b !== 0 || matrix.c !== 0) return cell;
  const horizontal = { low: bbox.left, high: bbox.right, step: xStep, index: column };
  const vertical = { low: bbox.bottom, high: bbox.top, step: yStep, index: row };
  const x = snapToPixels(horizontal, matrix.a, matrix.e);
  const y = snapToPixels(vertical, matrix.d, matrix.f);
  return {
    a: x?.scale ?? cell.a,
    b: cell.b,
    c: cell.c,
    d: y?.scale ?? cell.d,
    e: x?.offset ?? cell.e,
    f: y?.offset ?? cell.f,
  };
}

type CellAxis = {
  readonly low: number;
  readonly high: number;
  readonly step: number;
  readonly index: number;
};

function snapToPixels(
  { low, high, step, index }: CellAxis,
  scale: number,
  offset: number,
): { readonly scale: number; readonly offset: number } | undefined {
  const extent = high - low;
  if (Math.abs(extent - step) > step * STEP_TOLERANCE) return undefined;
  const near = Math.round(scale * (low + index * step) + offset);
  const far = Math.round(scale * (low + (index + 1) * step) + offset);
  if (near === far) return undefined;
  const snapped = (far - near) / extent;
  return { scale: snapped, offset: near - snapped * low };
}
