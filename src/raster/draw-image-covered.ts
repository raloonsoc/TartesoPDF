import type { WorkCharge } from './coverage.ts';
import { type Clip, clipCoverageAt } from './clip-region.ts';
import type { PaintOptions } from './composite.ts';
import { footprintAreaWithin, setPixelFootprint } from './image-cell-area.ts';
import { blendPixel, type StencilInk } from './image-draw-pixels.ts';
import {
  bufferRows,
  checkImageWork,
  deviceBounds,
  type ImagePlane,
  imageChannels,
  imageExtent,
  MAX_BUFFERED_SOURCE_BYTES,
  MAX_IMAGE_DRAW_WORK,
  type RasterImage,
  type RasterMatrix,
} from './image-draw-types.ts';
import {
  firstSegment,
  lastSegment,
  type MergedAxis,
  mergeAxes,
  mergeWindows,
} from './image-grid.ts';
import { RasterError } from './raster-error.ts';
import { reducePlane } from './reduce-plane.ts';
import type { Surface } from './surface.ts';

const MAX_CHANNEL = 255;
const FULL_COVERAGE = 1 - 1e-9;
const SPAN_EPSILON = 1e-12;

export type Orientation = 'straight' | 'swapped' | 'oblique';

type Sampler = {
  readonly columns: MergedAxis;
  readonly rows: MergedAxis;
  readonly image: ImagePlane;
  readonly plane: ImagePlane;
  readonly width: number;
  readonly height: number;
  readonly channels: number;
  readonly charge: WorkCharge | undefined;
  red: number;
  green: number;
  blue: number;
  alpha: number;
  area: number;
  colors: Uint8Array;
  values: Uint8Array;
};

type Spans = {
  readonly low: number;
  readonly start: Float64Array;
  readonly end: Float64Array;
  readonly coverage: Float64Array;
  readonly first: Int32Array;
  readonly last: Int32Array;
  readonly total: number;
};

type Target = {
  readonly surface: Surface;
  readonly clip: Clip | undefined;
  readonly paint: PaintOptions | undefined;
  readonly ink: StencilInk | undefined;
  readonly bounds: ReturnType<typeof deviceBounds>;
};

export function drawCovered(
  surface: Surface,
  image: RasterImage,
  source: ImagePlane,
  matrix: RasterMatrix,
  orientation: Orientation,
  charge?: WorkCharge,
  clip?: Clip,
  paint?: PaintOptions,
  ink?: StencilInk,
): void {
  const extent = imageExtent(image);
  const placed: RasterMatrix = {
    ...matrix,
    e: matrix.e + matrix.a * extent.left + matrix.c * extent.top,
    f: matrix.f + matrix.b * extent.left + matrix.d * extent.top,
  };
  const bounds = deviceBounds(surface, extent.width, extent.height, placed, clip);
  if (bounds.minimumX >= bounds.maximumX || bounds.minimumY >= bounds.maximumY) return;
  const plane =
    source.extent === undefined
      ? reducePlane(
          source,
          image,
          Math.hypot(matrix.a, matrix.b) * extent.width,
          Math.hypot(matrix.c, matrix.d) * extent.height,
          charge,
        )
      : source;
  const axisWork = image.width + plane.width + image.height + plane.height;
  checkImageWork(axisWork);
  charge?.(axisWork);
  const sampler: Sampler = {
    ...mergeGrids(image, plane),
    image,
    plane,
    width: extent.width,
    height: extent.height,
    channels: imageChannels(image),
    charge,
    red: 0,
    green: 0,
    blue: 0,
    alpha: 0,
    area: 0,
    colors: new Uint8Array(0),
    values: new Uint8Array(0),
  };
  const target = { surface, clip, paint, ink, bounds };
  if (orientation === 'oblique') {
    drawOblique(target, sampler, placed);
    return;
  }
  drawStraight(target, sampler, placed, orientation === 'swapped');
}

function mergeGrids(
  image: ImagePlane,
  plane: ImagePlane,
): { readonly columns: MergedAxis; readonly rows: MergedAxis } {
  if (image.extent === undefined && plane.extent === undefined) {
    return {
      columns: mergeAxes(image.width, plane.width),
      rows: mergeAxes(image.height, plane.height),
    };
  }
  const first = imageExtent(image);
  const second = imageExtent(plane);
  return {
    columns: mergeWindows(
      { size: image.width, start: first.left, length: first.width },
      { size: plane.width, start: second.left, length: second.width },
    ),
    rows: mergeWindows(
      { size: image.height, start: first.top, length: first.height },
      { size: plane.height, start: second.top, length: second.height },
    ),
  };
}

function loadPlanes(sampler: Sampler, samplingWork: number): void {
  const { image, plane, channels } = sampler;
  const loadWork = image.width * image.height + plane.width * plane.height;
  checkImageWork(samplingWork + loadWork);
  sampler.charge?.(loadWork);
  const bytes = image.width * image.height * channels + plane.width * plane.height;
  if (!Number.isSafeInteger(bytes) || bytes > MAX_BUFFERED_SOURCE_BYTES) {
    throw new RasterError('La imagen con máscara supera el tope de memoria intermedia');
  }
  sampler.colors = bufferRows(image.rows(), image.width * channels, image.height);
  sampler.values = bufferRows(plane.rows(), plane.width, plane.height);
}

function drawStraight(
  target: Target,
  sampler: Sampler,
  matrix: RasterMatrix,
  swapped: boolean,
): void {
  const { width, height, columns, rows } = sampler;
  const { minimumX, maximumX, minimumY, maximumY } = target.bounds;
  const across = swapped
    ? createSpans(columns, matrix.f, matrix.b * width, minimumY, maximumY)
    : createSpans(columns, matrix.e, matrix.a * width, minimumX, maximumX);
  const down = swapped
    ? createSpans(rows, matrix.e, matrix.c * height, minimumX, maximumX)
    : createSpans(rows, matrix.f, matrix.d * height, minimumY, maximumY);
  const samplingWork = across.total * down.total;
  loadPlanes(sampler, samplingWork);
  const rowWork = Math.ceil(samplingWork / (maximumY - minimumY));
  for (let y = minimumY; y < maximumY; y++) {
    sampler.charge?.(rowWork);
    for (let x = minimumX; x < maximumX; x++) {
      const column = (swapped ? y : x) - across.low;
      const row = (swapped ? x : y) - down.low;
      const coverage = (across.coverage[column] ?? 0) * (down.coverage[row] ?? 0);
      if (coverage <= 0) continue;
      sampleRectangle(sampler, across, column, down, row);
      emitPixel(target, sampler, x, y, coverage);
    }
  }
}

function createSpans(
  axis: MergedAxis,
  offset: number,
  extent: number,
  low: number,
  high: number,
): Spans {
  const count = high - low;
  const start = new Float64Array(count);
  const end = new Float64Array(count);
  const coverage = new Float64Array(count);
  const first = new Int32Array(count);
  const last = new Int32Array(count);
  let total = 0;
  for (let index = 0; index < count; index++) {
    const near = (low + index - offset) / extent;
    const far = (low + index + 1 - offset) / extent;
    const from = Math.max(0, Math.min(near, far));
    const to = Math.min(1, Math.max(near, far));
    if (to - from <= SPAN_EPSILON) continue;
    start[index] = from;
    end[index] = to;
    coverage[index] = (to - from) / Math.abs(far - near);
    first[index] = firstSegment(axis, from);
    last[index] = lastSegment(axis, to);
    total += (last[index] ?? 0) - (first[index] ?? 0) + 1;
  }
  return { low, start, end, coverage, first, last, total };
}

function sampleRectangle(
  sampler: Sampler,
  across: Spans,
  column: number,
  down: Spans,
  row: number,
): void {
  const { columns, rows } = sampler;
  const left = across.start[column] ?? 0;
  const right = across.end[column] ?? 0;
  const top = down.start[row] ?? 0;
  const bottom = down.end[row] ?? 0;
  for (let j = down.first[row] ?? 0; j <= (down.last[row] ?? 0); j++) {
    const height = Math.min(rows.edges[j + 1] ?? 0, bottom) - Math.max(rows.edges[j] ?? 0, top);
    if (!(height > 0)) continue;
    for (let i = across.first[column] ?? 0; i <= (across.last[column] ?? 0); i++) {
      const width =
        Math.min(columns.edges[i + 1] ?? 0, right) - Math.max(columns.edges[i] ?? 0, left);
      if (width > 0) addCell(sampler, i, j, width * height);
    }
  }
}

function drawOblique(target: Target, sampler: Sampler, matrix: RasterMatrix): void {
  const { width, height, plane, columns, rows } = sampler;
  const { minimumX, maximumX, minimumY, maximumY } = target.bounds;
  const determinant = matrix.a * matrix.d - matrix.b * matrix.c;
  const uByX = matrix.d / determinant / width;
  const uByY = -matrix.c / determinant / width;
  const uOrigin = (matrix.c * matrix.f - matrix.d * matrix.e) / determinant / width;
  const vByX = -matrix.b / determinant / height;
  const vByY = matrix.a / determinant / height;
  const vOrigin = (matrix.b * matrix.e - matrix.a * matrix.f) / determinant / height;
  const across = cellsPerPixel(columns, Math.abs(uByX) + Math.abs(uByY), width, plane.width);
  const down = cellsPerPixel(rows, Math.abs(vByX) + Math.abs(vByY), height, plane.height);
  loadPlanes(sampler, (maximumX - minimumX) * (maximumY - minimumY) * across * down);
  const footprint = Math.abs(uByX * vByY - uByY * vByX);
  let work = 0;
  for (let y = minimumY; y < maximumY; y++) {
    sampler.charge?.((maximumX - minimumX) * across * down);
    for (let x = minimumX; x < maximumX; x++) {
      const u0 = uByX * x + uByY * y + uOrigin;
      const v0 = vByX * x + vByY * y + vOrigin;
      const u1 = u0 + uByX;
      const v1 = v0 + vByX;
      const u2 = u1 + uByY;
      const v2 = v1 + vByY;
      const u3 = u0 + uByY;
      const v3 = v0 + vByY;
      const left = Math.max(0, Math.min(u0, u1, u2, u3));
      const right = Math.min(1, Math.max(u0, u1, u2, u3));
      const top = Math.max(0, Math.min(v0, v1, v2, v3));
      const bottom = Math.min(1, Math.max(v0, v1, v2, v3));
      if (left >= right || top >= bottom) continue;
      const firstColumn = firstSegment(columns, left);
      const lastColumn = lastSegment(columns, right);
      const firstRow = firstSegment(rows, top);
      const lastRow = lastSegment(rows, bottom);
      work += (lastColumn - firstColumn + 1) * (lastRow - firstRow + 1);
      if (work > MAX_IMAGE_DRAW_WORK) {
        throw new RasterError('Trabajo de dibujo de imagen excesivo');
      }
      setPixelFootprint(u0, v0, u1, v1, u2, v2, u3, v3);
      for (let j = firstRow; j <= lastRow; j++) {
        for (let i = firstColumn; i <= lastColumn; i++) {
          const area = footprintAreaWithin(
            columns.edges[i] ?? 0,
            columns.edges[i + 1] ?? 0,
            rows.edges[j] ?? 0,
            rows.edges[j + 1] ?? 0,
          );
          if (area > 0) addCell(sampler, i, j, area);
        }
      }
      const coverage = Math.min(FULL_COVERAGE, sampler.area / footprint);
      emitPixel(target, sampler, x, y, coverage);
    }
  }
}

function cellsPerPixel(
  axis: MergedAxis,
  extent: number,
  imageSize: number,
  planeSize: number,
): number {
  return Math.min(axis.count, Math.ceil(extent * imageSize) + Math.ceil(extent * planeSize) + 1);
}

function addCell(sampler: Sampler, column: number, row: number, area: number): void {
  const { columns, rows, image, plane, channels, colors, values } = sampler;
  const value =
    values[(rows.coverage[row] ?? 0) * plane.width + (columns.coverage[column] ?? 0)] ?? 0;
  const offset = ((rows.image[row] ?? 0) * image.width + (columns.image[column] ?? 0)) * channels;
  const weight = (value / MAX_CHANNEL) * area;
  sampler.area += area;
  if (channels === 1) {
    sampler.alpha += ((colors[offset] ?? 0) / MAX_CHANNEL) * weight;
    return;
  }
  const opacity = channels === 4 ? (colors[offset + 3] ?? 0) / MAX_CHANNEL : 1;
  sampler.red += (colors[offset] ?? 0) * weight;
  sampler.green += (colors[offset + 1] ?? 0) * weight;
  sampler.blue += (colors[offset + 2] ?? 0) * weight;
  sampler.alpha += opacity * weight;
}

function emitPixel(
  { surface, clip, paint, ink }: Target,
  sampler: Sampler,
  x: number,
  y: number,
  coverage: number,
): void {
  const { red, green, blue, alpha, area } = sampler;
  sampler.red = 0;
  sampler.green = 0;
  sampler.blue = 0;
  sampler.alpha = 0;
  sampler.area = 0;
  if (!(area > 0)) return;
  const clipped = clip === undefined ? coverage : coverage * clipCoverageAt(clip, x, y);
  if (clipped <= 0) return;
  blendPixel(
    surface,
    x,
    y,
    red / area,
    green / area,
    blue / area,
    alpha / area,
    clipped,
    paint,
    ink,
  );
}
