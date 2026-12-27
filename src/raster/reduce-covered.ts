import type { WorkCharge } from './coverage.ts';
import {
  imageChannels,
  type ImagePlane,
  MAX_BUFFERED_SOURCE_BYTES,
  MAX_IMAGE_DRAW_WORK,
  type RasterImage,
} from './image-draw-types.ts';
import { type MergedAxis, mergeGrids } from './image-grid.ts';
import { RasterError } from './raster-error.ts';
import {
  knownReduction,
  planeRows,
  rememberReduction,
  type ReductionCache,
} from './reduce-plane.ts';

const MAX_CHANNEL = 255;
const RGBA_CHANNELS = 4;

const coveredReductions: ReductionCache = new WeakMap();

type CellAxis = {
  readonly count: number;
  readonly image: Int32Array;
  readonly coverage: Int32Array;
  readonly cell: Int32Array;
  readonly weight: Float64Array;
};

type Cursor = {
  readonly rows: Iterator<Uint8Array>;
  readonly rowBytes: number;
  bytesRead: number;
  index: number;
  row: Uint8Array;
};

export function reduceCovered(
  image: RasterImage,
  coverage: ImagePlane,
  width: number,
  height: number,
  charge?: WorkCharge,
): RasterImage | undefined {
  const known = knownReduction(coveredReductions, image, width, height);
  if (known !== undefined) return known.image;
  const sourceChannels = imageChannels(image);
  const channels = sourceChannels === 1 ? 1 : RGBA_CHANNELS;
  if (width * height * channels > MAX_BUFFERED_SOURCE_BYTES) return undefined;
  const grids = mergeGrids(image, coverage);
  const across = cellAxis(grids.columns, width);
  const down = cellAxis(grids.rows, height);
  if (across.count * down.count > MAX_IMAGE_DRAW_WORK) return undefined;
  const data = new Uint8Array(width * height * channels);
  const sums = new Float64Array(width * channels);
  const shown = new Float64Array(width);
  const complete = withCursor(image, image.width * sourceChannels, (colors) =>
    withCursor(coverage, coverage.width, (masks) => {
      for (let segment = 0; segment < down.count; segment++) {
        const readBefore = colors.bytesRead + masks.bytesRead;
        const row = advance(colors, down.image[segment] ?? 0, charge);
        const mask = advance(masks, down.coverage[segment] ?? 0, charge);
        if (row === undefined || mask === undefined) return false;
        const alreadyCharged = colors.bytesRead + masks.bytesRead - readBefore;
        charge?.(Math.max(0, across.count - alreadyCharged));
        addSegments(sums, shown, row, mask, across, down.weight[segment] ?? 0, sourceChannels);
        const y = down.cell[segment] ?? 0;
        if (segment + 1 < down.count && down.cell[segment + 1] === y) continue;
        writeRow(data, y * width * channels, sums, shown, sourceChannels);
        sums.fill(0);
        shown.fill(0);
      }
      return true;
    }),
  );
  if (!complete) return undefined;
  const reduced: RasterImage = {
    width,
    height,
    format: channels === 1 ? 'stencil' : 'rgba-premultiplied',
    rows: () => planeRows(data, width * channels, height),
  };
  rememberReduction(coveredReductions, image, { image: reduced, validRows: height });
  return reduced;
}

function cellAxis(merged: MergedAxis, cells: number): CellAxis {
  const capacity = merged.count + cells;
  const image = new Int32Array(capacity);
  const coverage = new Int32Array(capacity);
  const cell = new Int32Array(capacity);
  const weight = new Float64Array(capacity);
  let count = 0;
  let current = 0;
  let position = 0;
  for (let segment = 0; segment < merged.count; segment++) {
    const end = merged.edges[segment + 1] ?? 0;
    while (position < end) {
      const boundary = (current + 1) / cells;
      const stop = Math.min(end, boundary);
      if (stop > position) {
        image[count] = merged.image[segment] ?? 0;
        coverage[count] = merged.coverage[segment] ?? 0;
        cell[count] = current;
        weight[count] = (stop - position) * cells;
        count += 1;
        position = stop;
      }
      if (stop === boundary) current += 1;
    }
  }
  return { count, image, coverage, cell, weight };
}

function withCursor(
  plane: ImagePlane,
  rowBytes: number,
  use: (cursor: Cursor) => boolean,
): boolean {
  const rows = plane.rows();
  try {
    return use({ rows, rowBytes, bytesRead: 0, index: -1, row: new Uint8Array(0) });
  } finally {
    rows.return?.();
  }
}

function advance(
  cursor: Cursor,
  index: number,
  charge: WorkCharge | undefined,
): Uint8Array | undefined {
  while (cursor.index < index) {
    charge?.(cursor.rowBytes);
    const next = cursor.rows.next();
    if (next.done) return undefined;
    if (next.value.length < cursor.rowBytes) {
      throw new RasterError('Una fila de imagen tiene menos píxeles de los declarados');
    }
    cursor.row = next.value;
    cursor.index += 1;
    cursor.bytesRead += cursor.rowBytes;
  }
  return cursor.row;
}

function addSegments(
  sums: Float64Array,
  shown: Float64Array,
  row: Uint8Array,
  mask: Uint8Array,
  across: CellAxis,
  rowWeight: number,
  sourceChannels: number,
): void {
  const channels = sourceChannels === 1 ? 1 : RGBA_CHANNELS;
  for (let segment = 0; segment < across.count; segment++) {
    const value = mask[across.coverage[segment] ?? 0] ?? 0;
    if (value === 0) continue;
    const weight = (value / MAX_CHANNEL) * (across.weight[segment] ?? 0) * rowWeight;
    const cell = across.cell[segment] ?? 0;
    const source = (across.image[segment] ?? 0) * sourceChannels;
    shown[cell] = (shown[cell] ?? 0) + weight;
    for (let channel = 0; channel < sourceChannels; channel++) {
      const target = cell * channels + channel;
      sums[target] = (sums[target] ?? 0) + (row[source + channel] ?? 0) * weight;
    }
  }
}

function writeRow(
  data: Uint8Array,
  offset: number,
  sums: Float64Array,
  shown: Float64Array,
  sourceChannels: number,
): void {
  for (let index = 0; index < sums.length; index++) {
    data[offset + index] = Math.round(sums[index] ?? 0);
  }
  if (sourceChannels !== 3) return;
  for (let cell = 0; cell < shown.length; cell++) {
    data[offset + cell * RGBA_CHANNELS + 3] = Math.round((shown[cell] ?? 0) * MAX_CHANNEL);
  }
}
