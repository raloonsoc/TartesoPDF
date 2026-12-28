import type { WorkCharge } from './coverage.ts';
import {
  type AlignedDrawing,
  type AxisAlignedLayout,
  createScriptLines,
  type InnerSpans,
  type LineSlot,
} from './aligned-lines.ts';
import type { Clip } from './clip-region.ts';
import type { PaintOptions } from './composite.ts';
import {
  checkImageWork,
  type RasterImage,
  type RasterMatrix,
  imageChannels,
  imageExtent,
} from './image-draw-types.ts';
import type { StencilInk } from './image-draw-pixels.ts';
import { createModuleLines } from './image-module.ts';
import { RasterError } from './raster-error.ts';
import { paintsRow, type Surface } from './surface.ts';

const CHANNELS = 4;
const EDGE_EPSILON = 1e-9;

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
  const spans = prepareSpans(layout, innerCount, extent.left, extent.left + extent.width);
  const drawing: AlignedDrawing = {
    surface,
    layout,
    spans,
    sourceWidth: width,
    channels: imageChannels(image),
    clip,
    paint,
    ink,
  };
  const lines = createModuleLines(drawing) ?? createScriptLines(drawing);
  const iterator = image.rows();
  let nextSourceRow = 0;
  let sharedIndex = -1;
  let sharedSlot: LineSlot = 0;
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
    charge?.(3 * innerCount * CHANNELS);
    let begins = true;
    for (let rowIndex = firstRow; rowIndex <= lastRow; rowIndex++) {
      const overlap = Math.min(rowIndex + 1, clippedHigh) - Math.max(rowIndex, clippedLow);
      if (overlap <= 0) continue;
      const weight = overlap / verticalLength;
      charge?.(width + 4 * innerCount + innerCount * CHANNELS);
      if (rowIndex !== sharedIndex) {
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
        sharedSlot = sharedSlot === 0 ? 1 : 0;
        lines.resample(next.value, sharedSlot);
        sharedIndex = rowIndex;
      }
      lines.accumulate(sharedSlot, weight, begins);
      begins = false;
    }
    if (!begins) lines.write(outerCoordinate, outerCoverage);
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

function prepareSpans(
  layout: AxisAlignedLayout,
  count: number,
  from: number,
  to: number,
): InnerSpans {
  const spans: InnerSpans = {
    count,
    start: new Float64Array(count),
    end: new Float64Array(count),
    pixelStart: new Int32Array(count),
    pixelEnd: new Int32Array(count),
    coverage: new Float64Array(count),
  };
  const { start, end, pixelStart, pixelEnd, coverage } = spans;
  const { innerLow, innerSlope, innerIntercept } = layout;
  for (let index = 0; index < count; index++) {
    const coordinate = innerLow + index;
    const first = innerSlope * coordinate + innerIntercept;
    const second = innerSlope * (coordinate + 1) + innerIntercept;
    const low = Math.min(first, second);
    const high = Math.max(first, second);
    const fullLength = high - low;
    const clippedLow = Math.max(from, low);
    const clippedHigh = Math.min(to, high);
    if (clippedHigh - clippedLow <= EDGE_EPSILON || fullLength <= 0) continue;
    start[index] = clippedLow;
    end[index] = clippedHigh;
    pixelStart[index] = Math.floor(clippedLow);
    pixelEnd[index] = Math.ceil(clippedHigh);
    coverage[index] = (clippedHigh - clippedLow) / fullLength;
  }
  return spans;
}
