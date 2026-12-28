import type { WorkCharge } from './coverage.ts';
import type { Clip } from './clip-region.ts';
import type { PaintOptions } from './composite.ts';
import {
  MAX_BUFFERED_SOURCE_BYTES,
  checkImageWork,
  deviceBounds,
  type RasterImage,
  type RasterMatrix,
  imageChannels,
} from './image-draw-types.ts';
import { type FootprintRows, MAX_FOOTPRINT_PIXELS, withFootprintRows } from './footprint-module.ts';
import { blendPixel, type StencilInk } from './image-draw-pixels.ts';
import { lineMemory, maskRow } from './line-memory.ts';
import { pixelMemory, pixelOperations, rowBlendCode } from './pixel-module.ts';
import { packWord } from './pixel-words.ts';
import { RasterError } from './raster-error.ts';
import { multiplyMaskRow } from './soft-mask-row.ts';
import { paintsRow, type Surface } from './surface.ts';

const CHANNELS = 4;
const FULL_COVERAGE = 1 - 1e-9;

type RowTarget = {
  readonly surface: Surface;
  readonly rows: FootprintRows;
  readonly paint: PaintOptions | undefined;
  readonly ink: StencilInk | undefined;
};

type RowBlender = (x: number, y: number, count: number) => void;

export function sourceCells(
  width: number,
  height: number,
  inverse: RasterMatrix,
): { readonly cellsU: number; readonly cellsV: number } {
  return {
    cellsU: Math.min(width, Math.ceil(Math.abs(inverse.a) + Math.abs(inverse.c)) + 1),
    cellsV: Math.min(height, Math.ceil(Math.abs(inverse.b) + Math.abs(inverse.d)) + 1),
  };
}

export function drawGeneral(
  surface: Surface,
  image: RasterImage,
  matrix: RasterMatrix,
  charge?: WorkCharge,
  clip?: Clip,
  paint?: PaintOptions,
  ink?: StencilInk,
): void {
  const width = image.width;
  const height = image.height;
  const channels = imageChannels(image);
  const determinant = matrix.a * matrix.d - matrix.b * matrix.c;
  const inverse: RasterMatrix = {
    a: matrix.d / determinant,
    b: -matrix.b / determinant,
    c: -matrix.c / determinant,
    d: matrix.a / determinant,
    e: (matrix.c * matrix.f - matrix.d * matrix.e) / determinant,
    f: (matrix.b * matrix.e - matrix.a * matrix.f) / determinant,
  };
  const { minimumX, maximumX, minimumY, maximumY } = deviceBounds(
    surface,
    width,
    height,
    matrix,
    clip,
  );
  if (minimumX >= maximumX || minimumY >= maximumY) return;
  const { cellsU, cellsV } = sourceCells(width, height, inverse);
  const destinationPixels = (maximumX - minimumX) * (maximumY - minimumY);
  checkImageWork(destinationPixels * cellsU * cellsV + width * height);
  charge?.(width * height);
  const sourceBytes = width * height * channels;
  if (!Number.isSafeInteger(sourceBytes) || sourceBytes > MAX_BUFFERED_SOURCE_BYTES) {
    throw new RasterError('La imagen rotada o inclinada supera el tope de memoria intermedia');
  }
  const color = ink?.kind === 'color' ? ink.color : undefined;
  const word = color === undefined ? 0 : packWord(color.red, color.green, color.blue, 0);
  const rowWork = (maximumX - minimumX) * cellsU * cellsV;
  withFootprintRows(image, channels, inverse, word, (rows) => {
    const blend = createRowBlender({ surface, rows, paint, ink });
    for (let y = minimumY; y < maximumY; y++) {
      charge?.(rowWork);
      if (!paintsRow(surface, y)) continue;
      for (let x = minimumX; x < maximumX; x += MAX_FOOTPRINT_PIXELS) {
        const count = Math.min(MAX_FOOTPRINT_PIXELS, maximumX - x);
        rows.average(x, y, count);
        if (clip?.mask !== undefined) maskRow(rows.weights, clip, clip.mask, y, x, count);
        blend(x, y, count);
      }
    }
  });
}

function createRowBlender(row: RowTarget): RowBlender {
  return createModuleBlender(row) ?? ((x, y, count) => blendByPixel(row, x, y, count));
}

function createModuleBlender({ surface, rows, paint, ink }: RowTarget): RowBlender | undefined {
  const target = pixelMemory(surface);
  const mode = rowBlendCode(paint);
  if (target === undefined || mode === undefined || ink?.kind === 'source') return undefined;
  const line = lineMemory(target, MAX_FOOTPRINT_PIXELS, 0);
  if (line === undefined) return undefined;
  const { colors, weights } = rows;
  const { blendColors } = pixelOperations(target);
  const surfacePixels = surface.width * surface.height;
  const opacity = paint?.opacity ?? 1;
  const softMask = paint?.softMask;
  return (x, y, count) => {
    line.colors.set(colors.subarray(0, count * CHANNELS));
    line.weights.set(weights.subarray(0, count));
    if (softMask !== undefined) multiplyMaskRow(line.weights, softMask, x, y, count);
    blendColors(MAX_FOOTPRINT_PIXELS, count, surfacePixels, y * surface.width + x, opacity, mode);
  };
}

function blendByPixel(
  { surface, rows, paint, ink }: RowTarget,
  left: number,
  y: number,
  count: number,
): void {
  const { colors, weights } = rows;
  for (let index = 0; index < count; index++) {
    const coverage = weights[index] ?? 0;
    const offset = index * CHANNELS;
    const alpha = colors[offset + 3] ?? 0;
    if (!(coverage > 0) || !(alpha > 0)) continue;
    blendPixel(
      surface,
      left + index,
      y,
      (colors[offset] ?? 0) * alpha,
      (colors[offset + 1] ?? 0) * alpha,
      (colors[offset + 2] ?? 0) * alpha,
      alpha,
      Math.min(coverage, FULL_COVERAGE),
      paint,
      ink,
    );
  }
}
