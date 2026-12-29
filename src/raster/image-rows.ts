import type { WorkCharge } from './coverage.ts';
import type { Clip } from './clip-region.ts';
import type { PaintOptions } from './composite.ts';
import { blendPixel, type StencilInk } from './image-draw-pixels.ts';
import type { deviceBounds } from './image-draw-types.ts';
import { type LineMemory, lineMemory, maskRow } from './line-memory.ts';
import { type PixelMemory, pixelMemory, pixelOperations, rowBlendCode } from './pixel-module.ts';
import { packWord } from './pixel-words.ts';
import { RasterError } from './raster-error.ts';
import { multiplyMaskRow } from './soft-mask-row.ts';
import { paintsRow, type Surface } from './surface.ts';

const CHANNELS = 4;
const FULL_COVERAGE = 1 - 1e-9;
export const MAX_ROW_PIXELS = 2048;

export type ImageRows = {
  readonly colors: Float32Array;
  readonly weights: Float32Array;
  sample(x: number, y: number, count: number): void;
};

export type RowTarget = {
  readonly surface: Surface;
  readonly bounds: ReturnType<typeof deviceBounds>;
  readonly clip: Clip | undefined;
  readonly paint: PaintOptions | undefined;
  readonly ink: StencilInk | undefined;
};

type RowBlender = (x: number, y: number, count: number) => void;

export function inkWord(ink: StencilInk | undefined): number {
  if (ink?.kind !== 'color') return 0;
  const { red, green, blue } = ink.color;
  return packWord(red, green, blue, 0);
}

export function rowMemory(target: PixelMemory): LineMemory {
  const memory = lineMemory(target, MAX_ROW_PIXELS, 0);
  if (memory === undefined) {
    throw new RasterError('La fila de la imagen no cabe en el módulo de píxeles');
  }
  return memory;
}

export function drawRows(
  target: RowTarget,
  rows: ImageRows,
  rowWork: number,
  charge: WorkCharge | undefined,
): void {
  const { surface, clip } = target;
  const { minimumX, maximumX, minimumY, maximumY } = target.bounds;
  const blend = createRowBlender(target, rows);
  for (let y = minimumY; y < maximumY; y++) {
    charge?.(rowWork);
    if (!paintsRow(surface, y)) continue;
    for (let x = minimumX; x < maximumX; x += MAX_ROW_PIXELS) {
      const count = Math.min(MAX_ROW_PIXELS, maximumX - x);
      rows.sample(x, y, count);
      if (clip?.mask !== undefined) maskRow(rows.weights, clip, clip.mask, y, x, count);
      blend(x, y, count);
    }
  }
}

function createRowBlender(target: RowTarget, rows: ImageRows): RowBlender {
  return (
    createModuleBlender(target, rows) ?? ((x, y, count) => blendByPixel(target, rows, x, y, count))
  );
}

function createModuleBlender(
  { surface, paint, ink }: RowTarget,
  { colors, weights }: ImageRows,
): RowBlender | undefined {
  const target = pixelMemory(surface);
  const mode = rowBlendCode(paint);
  if (target === undefined || mode === undefined || ink?.kind === 'source') return undefined;
  const line = rowMemory(target);
  const { blendColors } = pixelOperations(target);
  const surfacePixels = surface.width * surface.height;
  const opacity = paint?.opacity ?? 1;
  const softMask = paint?.softMask;
  return (x, y, count) => {
    line.colors.set(colors.subarray(0, count * CHANNELS));
    line.weights.set(weights.subarray(0, count));
    if (softMask !== undefined) multiplyMaskRow(line.weights, softMask, x, y, count);
    blendColors(MAX_ROW_PIXELS, count, surfacePixels, y * surface.width + x, opacity, mode);
  };
}

function blendByPixel(
  { surface, paint, ink }: RowTarget,
  { colors, weights }: ImageRows,
  left: number,
  y: number,
  count: number,
): void {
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
