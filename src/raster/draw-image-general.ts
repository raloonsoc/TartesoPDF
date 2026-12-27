import { clipCoverageAt, type Clip } from './clip-region.ts';
import type { PaintOptions } from './composite.ts';
import {
  MAX_BUFFERED_SOURCE_BYTES,
  MAX_IMAGE_DRAW_WORK,
  type ImageDrawBudget,
  chargeImageWork,
  type RasterImage,
  type RasterMatrix,
  imageChannels,
} from './image-draw-types.ts';
import { blendPixel, type StencilInk } from './image-draw-pixels.ts';
import { RasterError } from './raster-error.ts';
import type { Surface } from './surface.ts';

const MAX_CHANNEL = 255;
const HALF = 0.5;
const EDGE_EPSILON = 1e-9;
const FULL_COVERAGE = 1 - 1e-9;
const MAX_POLYGON_VERTICES = 16;

const SCRATCH_A_X = new Float64Array(MAX_POLYGON_VERTICES);
const SCRATCH_A_Y = new Float64Array(MAX_POLYGON_VERTICES);
const SCRATCH_B_X = new Float64Array(MAX_POLYGON_VERTICES);
const SCRATCH_B_Y = new Float64Array(MAX_POLYGON_VERTICES);
const SCRATCH_C_X = new Float64Array(MAX_POLYGON_VERTICES);
const SCRATCH_C_Y = new Float64Array(MAX_POLYGON_VERTICES);
const SCRATCH_D_X = new Float64Array(MAX_POLYGON_VERTICES);
const SCRATCH_D_Y = new Float64Array(MAX_POLYGON_VERTICES);

export function drawGeneral(
  surface: Surface,
  image: RasterImage,
  matrix: RasterMatrix,
  budget?: ImageDrawBudget,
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
  const cornersX = [
    matrix.e,
    matrix.a * width + matrix.e,
    matrix.a * width + matrix.c * height + matrix.e,
    matrix.c * height + matrix.e,
  ];
  const cornersY = [
    matrix.f,
    matrix.b * width + matrix.f,
    matrix.b * width + matrix.d * height + matrix.f,
    matrix.d * height + matrix.f,
  ];
  const minimumX = Math.max(0, clip?.left ?? 0, Math.floor(Math.min(...cornersX)));
  const maximumX = Math.min(
    surface.width,
    clip?.right ?? surface.width,
    Math.ceil(Math.max(...cornersX)),
  );
  const minimumY = Math.max(0, clip?.top ?? 0, Math.floor(Math.min(...cornersY)));
  const maximumY = Math.min(
    surface.height,
    clip?.bottom ?? surface.height,
    Math.ceil(Math.max(...cornersY)),
  );
  if (minimumX >= maximumX || minimumY >= maximumY) return;
  const cellsU = Math.min(width, Math.ceil(Math.abs(inverse.a) + Math.abs(inverse.c)) + 1);
  const cellsV = Math.min(height, Math.ceil(Math.abs(inverse.b) + Math.abs(inverse.d)) + 1);
  const destinationPixels = (maximumX - minimumX) * (maximumY - minimumY);
  const estimatedWork = destinationPixels * cellsU * cellsV;
  chargeImageWork(estimatedWork + width * height, budget);
  const sourceBytes = width * height * channels;
  if (!Number.isSafeInteger(sourceBytes) || sourceBytes > MAX_BUFFERED_SOURCE_BYTES) {
    throw new RasterError('La imagen rotada o inclinada supera el tope de memoria intermedia');
  }
  const source = new Uint8Array(sourceBytes);
  const iterator = image.rows();
  for (let y = 0; y < height; y++) {
    const next = iterator.next();
    if (next.done) throw new RasterError('La imagen no entrega todas sus filas');
    if (next.value.length < width * channels) {
      throw new RasterError('Una fila de imagen tiene menos píxeles de los declarados');
    }
    source.set(next.value.subarray(0, width * channels), y * width * channels);
  }
  const absDeterminant = Math.abs(determinant);
  let work = 0;
  for (let y = minimumY; y < maximumY; y++) {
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
      if (maxU <= 0 || minU >= width || maxV <= 0 || minV >= height) continue;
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
      let totalArea = 0;
      let sumRed = 0;
      let sumGreen = 0;
      let sumBlue = 0;
      let sumAlpha = 0;
      for (let sourceY = firstY; sourceY <= lastY; sourceY++) {
        for (let sourceX = firstX; sourceX <= lastX; sourceX++) {
          prepareCellPolygon(u0, v0, u1, v1, u2, v2, u3, v3);
          let count = clipPolygon(
            SCRATCH_A_X,
            SCRATCH_A_Y,
            4,
            0,
            sourceX,
            true,
            SCRATCH_B_X,
            SCRATCH_B_Y,
          );
          if (count < 3) continue;
          count = clipPolygon(
            SCRATCH_B_X,
            SCRATCH_B_Y,
            count,
            0,
            sourceX + 1,
            false,
            SCRATCH_C_X,
            SCRATCH_C_Y,
          );
          if (count < 3) continue;
          count = clipPolygon(
            SCRATCH_C_X,
            SCRATCH_C_Y,
            count,
            1,
            sourceY,
            true,
            SCRATCH_D_X,
            SCRATCH_D_Y,
          );
          if (count < 3) continue;
          count = clipPolygon(
            SCRATCH_D_X,
            SCRATCH_D_Y,
            count,
            1,
            sourceY + 1,
            false,
            SCRATCH_A_X,
            SCRATCH_A_Y,
          );
          if (count < 3) continue;
          const area = polygonArea(count);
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

function prepareCellPolygon(
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  u2: number,
  v2: number,
  u3: number,
  v3: number,
): void {
  SCRATCH_A_X[0] = u0;
  SCRATCH_A_Y[0] = v0;
  SCRATCH_A_X[1] = u1;
  SCRATCH_A_Y[1] = v1;
  SCRATCH_A_X[2] = u2;
  SCRATCH_A_Y[2] = v2;
  SCRATCH_A_X[3] = u3;
  SCRATCH_A_Y[3] = v3;
}

function clipPolygon(
  inX: Float64Array,
  inY: Float64Array,
  count: number,
  axis: 0 | 1,
  value: number,
  keepGreater: boolean,
  outX: Float64Array,
  outY: Float64Array,
): number {
  if (count <= 0) return 0;
  let outCount = 0;
  let previousX = inX[count - 1] ?? 0;
  let previousY = inY[count - 1] ?? 0;
  let previousCoordinate = axis === 0 ? previousX : previousY;
  let previousInside = keepGreater ? previousCoordinate >= value : previousCoordinate <= value;
  for (let index = 0; index < count; index++) {
    const currentX = inX[index] ?? 0;
    const currentY = inY[index] ?? 0;
    const currentCoordinate = axis === 0 ? currentX : currentY;
    const currentInside = keepGreater ? currentCoordinate >= value : currentCoordinate <= value;
    if (currentInside !== previousInside) {
      const denominator = currentCoordinate - previousCoordinate;
      if (denominator !== 0) {
        const fraction = (value - previousCoordinate) / denominator;
        const intersectX = previousX + (currentX - previousX) * fraction;
        const intersectY = previousY + (currentY - previousY) * fraction;
        if (outCount < MAX_POLYGON_VERTICES) {
          outX[outCount] = axis === 0 ? value : intersectX;
          outY[outCount] = axis === 0 ? intersectY : value;
          outCount += 1;
        }
      }
    }
    if (currentInside && outCount < MAX_POLYGON_VERTICES) {
      outX[outCount] = currentX;
      outY[outCount] = currentY;
      outCount += 1;
    }
    previousX = currentX;
    previousY = currentY;
    previousCoordinate = currentCoordinate;
    previousInside = currentInside;
  }
  return outCount;
}

function polygonArea(count: number): number {
  let twiceArea = 0;
  let previousX = SCRATCH_A_X[count - 1] ?? 0;
  let previousY = SCRATCH_A_Y[count - 1] ?? 0;
  for (let index = 0; index < count; index++) {
    const currentX = SCRATCH_A_X[index] ?? 0;
    const currentY = SCRATCH_A_Y[index] ?? 0;
    twiceArea += previousX * currentY - currentX * previousY;
    previousX = currentX;
    previousY = currentY;
  }
  return Math.abs(twiceArea) * HALF;
}
