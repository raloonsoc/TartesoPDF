import type { WorkCharge } from './coverage.ts';
import { clipCoverageAt, type Clip } from './clip-region.ts';
import type { PaintOptions } from './composite.ts';
import {
  MAX_BUFFERED_SOURCE_BYTES,
  MAX_IMAGE_DRAW_WORK,
  bufferRows,
  checkImageWork,
  deviceBounds,
  type RasterImage,
  type RasterMatrix,
  imageChannels,
  imageExtent,
} from './image-draw-types.ts';
import { footprintAreaWithin, setPixelFootprint } from './image-cell-area.ts';
import { blendPixel, type StencilInk } from './image-draw-pixels.ts';
import { RasterError } from './raster-error.ts';
import { paintsRow, type Surface } from './surface.ts';

const MAX_CHANNEL = 255;
const EDGE_EPSILON = 1e-9;
const FULL_COVERAGE = 1 - 1e-9;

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
  const { left, top, ...extent } = imageExtent(image);
  const right = left + extent.width;
  const bottom = top + extent.height;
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
  const source = bufferRows(image.rows(), width * channels, height);
  const absDeterminant = Math.abs(determinant);
  let work = 0;
  const rowWork = (maximumX - minimumX) * cellsU * cellsV;
  for (let y = minimumY; y < maximumY; y++) {
    charge?.(rowWork);
    for (let x = minimumX; x < maximumX; x++) {
      const u0 = inverse.a * x + inverse.c * y + inverse.e;
      const v0 = inverse.b * x + inverse.d * y + inverse.f;
      const u1 = u0 + inverse.a;
      const v1 = v0 + inverse.b;
      const u2 = u1 + inverse.c;
      const v2 = v1 + inverse.d;
      const u3 = u0 + inverse.c;
      const v3 = v0 + inverse.d;
      const minU = Math.min(u0, u1, u2, u3);
      const maxU = Math.max(u0, u1, u2, u3);
      const minV = Math.min(v0, v1, v2, v3);
      const maxV = Math.max(v0, v1, v2, v3);
      if (maxU <= left || minU >= right || maxV <= top || minV >= bottom) continue;
      const firstX = Math.max(0, Math.floor(minU));
      const lastX = Math.min(width - 1, Math.ceil(maxU) - 1);
      const firstY = Math.max(0, Math.floor(minV));
      const lastY = Math.min(height - 1, Math.ceil(maxV) - 1);
      if (firstX > lastX || firstY > lastY) continue;
      const cells = (lastX - firstX + 1) * (lastY - firstY + 1);
      work += cells;
      if (!Number.isSafeInteger(work) || work > MAX_IMAGE_DRAW_WORK) {
        throw new RasterError('Trabajo de dibujo de imagen excesivo');
      }
      if (!paintsRow(surface, y)) continue;
      let totalArea = 0;
      let sumRed = 0;
      let sumGreen = 0;
      let sumBlue = 0;
      let sumAlpha = 0;
      setPixelFootprint(u0, v0, u1, v1, u2, v2, u3, v3);
      for (let sourceY = firstY; sourceY <= lastY; sourceY++) {
        for (let sourceX = firstX; sourceX <= lastX; sourceX++) {
          const area = footprintAreaWithin(
            Math.max(left, sourceX),
            Math.min(right, sourceX + 1),
            Math.max(top, sourceY),
            Math.min(bottom, sourceY + 1),
          );
          if (area <= EDGE_EPSILON) continue;
          const offset = (sourceY * width + sourceX) * channels;
          totalArea += area;
          if (channels === 1) {
            sumAlpha += ((source[offset] ?? 0) / MAX_CHANNEL) * area;
            continue;
          }
          sumRed += (source[offset] ?? 0) * area;
          sumGreen += (source[offset + 1] ?? 0) * area;
          sumBlue += (source[offset + 2] ?? 0) * area;
          const alpha = channels === 4 ? (source[offset + 3] ?? 0) / MAX_CHANNEL : 1;
          sumAlpha += alpha * area;
        }
      }
      if (totalArea <= EDGE_EPSILON) continue;
      let coverage = Math.min(FULL_COVERAGE, totalArea * absDeterminant);
      if (clip !== undefined) {
        const clipValue = clipCoverageAt(clip, x, y);
        if (clipValue <= 0) continue;
        coverage *= clipValue;
      }
      blendPixel(
        surface,
        x,
        y,
        sumRed / totalArea,
        sumGreen / totalArea,
        sumBlue / totalArea,
        sumAlpha / totalArea,
        coverage,
        paint,
        ink,
      );
    }
  }
}
