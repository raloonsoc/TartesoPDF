import type { WorkCharge } from './coverage.ts';
import { type Clip, clipCoverageAt } from './clip-region.ts';
import type { PaintOptions } from './composite.ts';
import {
  checkImageWork,
  type RasterImage,
  type RasterMatrix,
  imageChannels,
  imageExtent,
} from './image-draw-types.ts';
import { blendPixel, resampleAlignedRow, type StencilInk } from './image-draw-pixels.ts';
import { RasterError } from './raster-error.ts';
import { paintsRow, type Surface } from './surface.ts';

const CHANNELS = 4;
const EDGE_EPSILON = 1e-9;

type AxisAlignedLayout = {
  readonly innerLow: number;
  readonly outerLow: number;
  readonly innerHigh: number;
  readonly outerHigh: number;
  readonly swapped: boolean;
  readonly innerSlope: number;
  readonly innerIntercept: number;
  readonly outerSlope: number;
  readonly outerIntercept: number;
};

export function drawAligned(
  surface: Surface,
  image: RasterImage,
  matrix: RasterMatrix,
  swapped: boolean,
  charge?: WorkCharge,
  clip?: Clip,
  paint?: PaintOptions,
  ink?: StencilInk,
): void {
  const width = image.width;
  const height = image.height;
  const extent = imageExtent(image);
  const bottom = extent.top + extent.height;
  const layout = createLayout(surface, width, height, matrix, swapped, clip);
  const innerCount = layout.innerHigh - layout.innerLow;
  const outerLineCount = layout.outerHigh - layout.outerLow;
  if (innerCount <= 0 || outerLineCount <= 0) return;
  checkImageWork(alignedWork(width, height, innerCount, outerLineCount));
  const innerStart = new Float64Array(innerCount);
  const innerEnd = new Float64Array(innerCount);
  const innerPixelStart = new Int32Array(innerCount);
  const innerPixelEnd = new Int32Array(innerCount);
  const innerCoverage = new Float64Array(innerCount);
  prepareInnerIntervals(
    layout,
    extent.left,
    extent.left + extent.width,
    innerStart,
    innerEnd,
    innerPixelStart,
    innerPixelEnd,
    innerCoverage,
  );
  const channels = imageChannels(image);
  const iterator = image.rows();
  const accumulator = new Float32Array(innerCount * CHANNELS);
  const bufferA = new Float32Array(innerCount * CHANNELS);
  const bufferB = new Float32Array(innerCount * CHANNELS);
  let scratch = bufferA;
  let nextSourceRow = 0;
  let sharedIndex = -1;
  let sharedRow: Float32Array | null = null;
  const descending = layout.outerSlope < 0;
  let neededRows = 0;
  for (let step = 0; step < outerLineCount; step++) {
    const outerCoordinate = descending ? layout.outerHigh - 1 - step : layout.outerLow + step;
    const first = layout.outerSlope * outerCoordinate + layout.outerIntercept;
    const second = layout.outerSlope * (outerCoordinate + 1) + layout.outerIntercept;
    const low = Math.min(first, second);
    const high = Math.max(first, second);
    const fullLength = high - low;
    const clippedLow = Math.max(extent.top, low);
    const clippedHigh = Math.min(bottom, high);
    if (clippedHigh - clippedLow <= EDGE_EPSILON || fullLength <= 0) continue;
    const outerCoverage = (clippedHigh - clippedLow) / fullLength;
    const firstRow = Math.floor(clippedLow);
    const lastRow = Math.min(height - 1, Math.ceil(clippedHigh) - 1);
    const verticalLength = clippedHigh - clippedLow;
    if (!swapped && !paintsRow(surface, outerCoordinate)) {
      charge?.(3 * innerCount * CHANNELS);
      neededRows = Math.max(neededRows, lastRow + 1);
      continue;
    }
    if (sharedIndex >= 0 && sharedIndex < firstRow) {
      sharedIndex = -1;
      sharedRow = null;
    }
    while (nextSourceRow < firstRow) {
      if (sharedIndex === nextSourceRow) {
        nextSourceRow += 1;
        continue;
      }
      charge?.(width);
      const skipped = iterator.next();
      if (skipped.done) throw new RasterError('La imagen no entrega todas sus filas');
      nextSourceRow += 1;
    }
    accumulator.fill(0);
    charge?.(3 * innerCount * CHANNELS);
    let lastRowData: Float32Array | null = null;
    for (let rowIndex = firstRow; rowIndex <= lastRow; rowIndex++) {
      const overlap = Math.min(rowIndex + 1, clippedHigh) - Math.max(rowIndex, clippedLow);
      if (overlap <= 0) continue;
      const weight = overlap / verticalLength;
      charge?.(width + 4 * innerCount + innerCount * CHANNELS);
      let resampled: Float32Array;
      if (rowIndex === sharedIndex && sharedRow !== null) {
        resampled = sharedRow;
      } else {
        if (rowIndex < nextSourceRow) {
          throw new RasterError('Faltan filas de imagen para dibujar');
        }
        while (nextSourceRow < rowIndex) {
          const skipped = iterator.next();
          if (skipped.done) throw new RasterError('La imagen no entrega todas sus filas');
          nextSourceRow += 1;
        }
        const next = iterator.next();
        if (next.done) throw new RasterError('La imagen no entrega todas sus filas');
        nextSourceRow += 1;
        let target = scratch;
        if (target === sharedRow) target = sharedRow === bufferA ? bufferB : bufferA;
        resampleAlignedRow(
          next.value,
          width,
          channels,
          innerStart,
          innerEnd,
          innerPixelStart,
          innerPixelEnd,
          innerCount,
          target,
        );
        resampled = target;
      }
      for (let index = 0; index < accumulator.length; index++) {
        accumulator[index] = (accumulator[index] ?? 0) + (resampled[index] ?? 0) * weight;
      }
      if (rowIndex === lastRow) lastRowData = resampled;
    }
    if (lastRowData !== null) {
      const previousShared = sharedRow;
      sharedIndex = lastRow;
      sharedRow = lastRowData;
      if (lastRowData !== previousShared) {
        scratch = lastRowData === bufferA ? bufferB : bufferA;
      }
    } else {
      sharedIndex = -1;
      sharedRow = null;
    }
    writeAccumulatedLine(
      surface,
      layout,
      outerCoordinate,
      innerCount,
      innerCoverage,
      outerCoverage,
      accumulator,
      clip,
      paint,
      ink,
    );
  }
  while (nextSourceRow < neededRows) {
    charge?.(width);
    if (iterator.next().done) throw new RasterError('La imagen no entrega todas sus filas');
    nextSourceRow += 1;
  }
}

export function alignedWork(
  width: number,
  height: number,
  innerCount: number,
  outerCount: number,
): number {
  return (
    height * (width + 4 * innerCount) +
    (height + 2 * outerCount) * innerCount * CHANNELS +
    outerCount * innerCount * CHANNELS
  );
}

function createLayout(
  surface: Surface,
  width: number,
  height: number,
  matrix: RasterMatrix,
  swapped: boolean,
  clip: Clip | undefined,
): AxisAlignedLayout {
  if (!swapped) {
    const innerMin = Math.min(matrix.e, matrix.e + matrix.a * width);
    const innerMax = Math.max(matrix.e, matrix.e + matrix.a * width);
    const outerMin = Math.min(matrix.f, matrix.f + matrix.d * height);
    const outerMax = Math.max(matrix.f, matrix.f + matrix.d * height);
    return {
      innerLow: Math.max(0, clip?.left ?? 0, Math.floor(innerMin)),
      innerHigh: Math.min(surface.width, clip?.right ?? surface.width, Math.ceil(innerMax)),
      outerLow: Math.max(0, clip?.top ?? 0, Math.floor(outerMin)),
      outerHigh: Math.min(surface.height, clip?.bottom ?? surface.height, Math.ceil(outerMax)),
      swapped: false,
      innerSlope: 1 / matrix.a,
      innerIntercept: -matrix.e / matrix.a,
      outerSlope: 1 / matrix.d,
      outerIntercept: -matrix.f / matrix.d,
    };
  }
  const innerMin = Math.min(matrix.f, matrix.f + matrix.b * width);
  const innerMax = Math.max(matrix.f, matrix.f + matrix.b * width);
  const outerMin = Math.min(matrix.e, matrix.e + matrix.c * height);
  const outerMax = Math.max(matrix.e, matrix.e + matrix.c * height);
  return {
    innerLow: Math.max(0, clip?.top ?? 0, Math.floor(innerMin)),
    innerHigh: Math.min(surface.height, clip?.bottom ?? surface.height, Math.ceil(innerMax)),
    outerLow: Math.max(0, clip?.left ?? 0, Math.floor(outerMin)),
    outerHigh: Math.min(surface.width, clip?.right ?? surface.width, Math.ceil(outerMax)),
    swapped: true,
    innerSlope: 1 / matrix.b,
    innerIntercept: -matrix.f / matrix.b,
    outerSlope: 1 / matrix.c,
    outerIntercept: -matrix.e / matrix.c,
  };
}

function prepareInnerIntervals(
  layout: AxisAlignedLayout,
  from: number,
  to: number,
  innerStart: Float64Array,
  innerEnd: Float64Array,
  innerPixelStart: Int32Array,
  innerPixelEnd: Int32Array,
  innerCoverage: Float64Array,
): void {
  const innerCount = layout.innerHigh - layout.innerLow;
  for (let index = 0; index < innerCount; index++) {
    const coordinate = layout.innerLow + index;
    const first = layout.innerSlope * coordinate + layout.innerIntercept;
    const second = layout.innerSlope * (coordinate + 1) + layout.innerIntercept;
    const low = Math.min(first, second);
    const high = Math.max(first, second);
    const fullLength = high - low;
    const clippedLow = Math.max(from, low);
    const clippedHigh = Math.min(to, high);
    if (clippedHigh - clippedLow <= EDGE_EPSILON || fullLength <= 0) {
      innerCoverage[index] = 0;
      continue;
    }
    innerStart[index] = clippedLow;
    innerEnd[index] = clippedHigh;
    innerPixelStart[index] = Math.floor(clippedLow);
    innerPixelEnd[index] = Math.ceil(clippedHigh);
    innerCoverage[index] = (clippedHigh - clippedLow) / fullLength;
  }
}

function writeAccumulatedLine(
  surface: Surface,
  layout: AxisAlignedLayout,
  outerCoordinate: number,
  innerCount: number,
  innerCoverage: Float64Array,
  outerCoverage: number,
  accumulator: Float32Array,
  clip: Clip | undefined,
  paint: PaintOptions | undefined,
  ink: StencilInk | undefined,
): void {
  for (let index = 0; index < innerCount; index++) {
    const inner = innerCoverage[index] ?? 0;
    if (inner <= 0) continue;
    const offset = index * CHANNELS;
    const innerCoordinate = layout.innerLow + index;
    const x = layout.swapped ? outerCoordinate : innerCoordinate;
    const y = layout.swapped ? innerCoordinate : outerCoordinate;
    if (layout.swapped && !paintsRow(surface, y)) continue;
    let coverage = inner * outerCoverage;
    if (clip !== undefined) {
      const clipValue = clipCoverageAt(clip, x, y);
      if (clipValue <= 0) continue;
      coverage *= clipValue;
    }
    blendPixel(
      surface,
      x,
      y,
      accumulator[offset] ?? 0,
      accumulator[offset + 1] ?? 0,
      accumulator[offset + 2] ?? 0,
      accumulator[offset + 3] ?? 0,
      coverage,
      paint,
      ink,
    );
  }
}
