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
import { withFootprintRows } from './footprint-module.ts';
import type { StencilInk } from './image-draw-pixels.ts';
import { drawRows, inkWord } from './image-rows.ts';
import { RasterError } from './raster-error.ts';
import type { Surface } from './surface.ts';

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
  const rowWork = (maximumX - minimumX) * cellsU * cellsV;
  const bounds = { minimumX, maximumX, minimumY, maximumY };
  withFootprintRows(image, channels, inverse, inkWord(ink), (rows) => {
    drawRows({ surface, bounds, clip, paint, ink }, rows, rowWork, charge);
  });
}
