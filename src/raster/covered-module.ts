import { type ImagePlane, type ImageChannels, bufferRows } from './image-draw-types.ts';
import type { MergedAxis } from './image-grid.ts';
import { type ImageRows, MAX_ROW_PIXELS, rowMemory } from './image-rows.ts';
import { pixelOperations, SURFACE_ADDRESS } from './pixel-module.ts';
import { withSourceMemory } from './source-memory.ts';

const PIECE_FIELDS = 3;
const FIELD_BYTES = 4;
const PIECE_BYTES = PIECE_FIELDS * FIELD_BYTES;
const SOURCE_PADDING = 4;

export type Spans = {
  readonly low: number;
  readonly start: Float64Array;
  readonly end: Float64Array;
  readonly coverage: Float64Array;
  readonly first: Int32Array;
  readonly last: Int32Array;
  readonly total: number;
};

export type SpannedAxis = {
  readonly axis: MergedAxis;
  readonly spans: Spans;
  readonly imageStride: number;
  readonly planeStride: number;
};

export type CoveredImage = {
  readonly image: ImagePlane;
  readonly plane: ImagePlane;
  readonly channels: ImageChannels;
  readonly across: SpannedAxis;
  readonly down: SpannedAxis;
  readonly color: number;
};

type PieceTable = {
  readonly starts: Uint32Array;
  readonly weights: Float32Array;
};

export function withCoveredRows(covered: CoveredImage, draw: (rows: ImageRows) => void): void {
  const { image, plane, channels, across, down, color } = covered;
  const colorBytes = image.width * image.height * channels;
  const planeBytes = plane.width * plane.height;
  const planeAt = SURFACE_ADDRESS + colorBytes + SOURCE_PADDING;
  const acrossAt = Math.ceil((planeAt + planeBytes) / FIELD_BYTES) * FIELD_BYTES;
  const downAt = acrossAt + tableBytes(across.spans);
  const end = downAt + tableBytes(down.spans);
  withSourceMemory(end - SURFACE_ADDRESS, (target) => {
    const { buffer } = target.memory;
    const colors = new Uint8Array(buffer, SURFACE_ADDRESS, colorBytes);
    bufferRows(image.rows(), image.width * channels, image.height, colors);
    const values = new Uint8Array(buffer, planeAt, planeBytes);
    bufferRows(plane.rows(), plane.width, plane.height, values);
    writePieces(buffer, acrossAt, across);
    const rows = writePieces(buffer, downAt, down);
    const { cover } = pixelOperations(target);
    const memory = rowMemory(target);
    const acrossPieces = across.spans.total;
    const startsAt = acrossAt + acrossPieces * PIECE_BYTES;
    const weightsAt = startsAt + (across.spans.start.length + 1) * FIELD_BYTES;
    draw({
      colors: memory.colors,
      weights: memory.weights,
      sample(x, y, count) {
        const column = x - across.spans.low;
        const row = y - down.spans.low;
        const first = rows.starts[row] ?? 0;
        cover(
          MAX_ROW_PIXELS,
          count,
          channels,
          colorBytes,
          planeAt,
          planeBytes,
          startsAt + column * FIELD_BYTES,
          acrossAt,
          acrossPieces,
          weightsAt + column * FIELD_BYTES,
          downAt + first * PIECE_BYTES,
          (rows.starts[row + 1] ?? first) - first,
          rows.weights[row] ?? 0,
          color,
        );
      },
    });
  });
}

function tableBytes({ total, start }: Spans): number {
  return total * PIECE_BYTES + (2 * start.length + 1) * FIELD_BYTES;
}

function writePieces(
  buffer: ArrayBuffer,
  address: number,
  { axis, spans, imageStride, planeStride }: SpannedAxis,
): PieceTable {
  const { total } = spans;
  const length = spans.start.length;
  const shares = new Float32Array(buffer, address, total * PIECE_FIELDS);
  const places = new Uint32Array(buffer, address, total * PIECE_FIELDS);
  const starts = new Uint32Array(buffer, address + total * PIECE_BYTES, length + 1);
  const weights = new Float32Array(buffer, starts.byteOffset + starts.byteLength, length);
  let count = 0;
  for (let index = 0; index < length; index++) {
    starts[index] = count;
    const from = spans.start[index] ?? 0;
    const to = spans.end[index] ?? 0;
    weights[index] = spans.coverage[index] ?? 0;
    if (!(to > from)) continue;
    const last = spans.last[index] ?? 0;
    for (let cell = spans.first[index] ?? 0; cell <= last; cell++) {
      const width = Math.min(axis.edges[cell + 1] ?? 0, to) - Math.max(axis.edges[cell] ?? 0, from);
      if (!(width > 0)) continue;
      const field = count * PIECE_FIELDS;
      shares[field] = width / (to - from);
      places[field + 1] = (axis.image[cell] ?? 0) * imageStride;
      places[field + 2] = (axis.coverage[cell] ?? 0) * planeStride;
      count++;
    }
  }
  starts[length] = count;
  return { starts, weights };
}
