import type { ChargeWork } from './charge-work.ts';
import { ImageError } from './image-error.ts';
import type { JpxContainer } from './jpx-boxes.ts';
import { createLineReader, type Plane, type PlaneSamples } from './jpx-plane.ts';

export type Channel = {
  readonly plane: Plane;
  readonly depth: number;
  readonly table: Uint16Array | undefined;
};

export type Frame = {
  readonly x0: number;
  readonly y0: number;
  readonly width: number;
  readonly height: number;
};

const RED_FROM_V = 1.402;
const GREEN_FROM_U = 0.344136;
const GREEN_FROM_V = 0.714136;
const BLUE_FROM_U = 1.772;

export function assembleChannels(
  container: JpxContainer,
  planes: readonly Plane[],
  applyPalette: boolean,
): Channel[] {
  const { palette, mapping } = container;
  if (!applyPalette || palette === undefined || mapping === undefined) {
    return planes.map((plane) => ({ plane, depth: plane.depth, table: undefined }));
  }
  return mapping.map(({ component, column }) => {
    const plane = planes[component];
    const entry = column === undefined ? undefined : palette[column];
    if (plane === undefined || (column !== undefined && entry === undefined)) {
      throw new ImageError('JPX: cmap apunta a un canal que no existe');
    }
    return { plane, depth: entry?.depth ?? plane.depth, table: entry?.values };
  });
}

export function createRows(
  frame: Frame,
  channels: readonly Channel[],
  selected: readonly number[],
  luminanceChroma: readonly number[] | undefined,
  chargeWork: ChargeWork | undefined,
): Iterator<Uint8Array | Uint16Array> {
  const picked = selected.map((index) => {
    const channel = channels[index];
    if (channel === undefined) throw new ImageError('JPX: falta un canal de la imagen');
    return channel;
  });
  const depth = Math.max(1, ...picked.map((channel) => channel.depth));
  const maximum = 2 ** depth - 1;
  const columns = picked.map((channel) => sampleColumns(frame, channel.plane));
  const lines = picked.map((channel) => createLineReader(channel.plane));
  const convert =
    luminanceChroma !== undefined &&
    selected.length >= 3 &&
    selected.slice(0, 3).every((index, at) => luminanceChroma[at] === index);
  const stride = picked.length;
  const length = frame.width * stride;
  const row = depth > 8 ? new Uint16Array(length) : new Uint8Array(length);
  let y = 0;
  return {
    next(): IteratorResult<Uint8Array | Uint16Array> {
      if (y >= frame.height) return { done: true, value: undefined };
      chargeWork?.(length);
      for (let at = 0; at < stride; at++) {
        const channel = picked[at];
        const positions = columns[at];
        const line = lines[at];
        if (channel === undefined || positions === undefined || line === undefined) continue;
        writeChannel(row, at, stride, channel, positions, line, frame.y0 + y, maximum);
      }
      if (convert) toRgb(row, stride, maximum);
      y += 1;
      return { done: false, value: row };
    },
  };
}

function sampleColumns(frame: Frame, plane: Plane): Int32Array {
  const last = plane.x1 - plane.x0 - 1;
  const columns = new Int32Array(frame.width);
  for (let x = 0; x < frame.width; x++) {
    const position = Math.floor((frame.x0 + x) / plane.xStep) - plane.x0;
    columns[x] = Math.min(last, Math.max(0, position));
  }
  return columns;
}

function writeChannel(
  row: Uint8Array | Uint16Array,
  offset: number,
  stride: number,
  channel: Channel,
  columns: Int32Array,
  readLine: (line: number) => PlaneSamples,
  y: number,
  maximum: number,
): void {
  const { plane, table, depth } = channel;
  const height = plane.y1 - plane.y0;
  if (height < 1 || plane.x1 <= plane.x0) return;
  const line = Math.min(height - 1, Math.max(0, Math.floor(y / plane.yStep) - plane.y0));
  const samples = readLine(line);
  const scale = maximum / (2 ** depth - 1);
  if (table === undefined && scale === 1) {
    let target = offset;
    for (let x = 0; x < columns.length; x++) {
      row[target] = samples[columns[x] ?? 0] ?? 0;
      target += stride;
    }
    return;
  }
  const last = table === undefined ? 0 : table.length - 1;
  for (let x = 0; x < columns.length; x++) {
    let value = samples[columns[x] ?? 0] ?? 0;
    if (table !== undefined) value = table[Math.min(last, value)] ?? 0;
    row[x * stride + offset] = scale === 1 ? value : Math.round(value * scale);
  }
}

function toRgb(row: Uint8Array | Uint16Array, stride: number, maximum: number): void {
  const center = (maximum + 1) / 2;
  const clamp = (value: number): number =>
    value < 0 ? 0 : value > maximum ? maximum : Math.round(value);
  for (let at = 0; at < row.length; at += stride) {
    const luma = row[at] ?? 0;
    const blue = (row[at + 1] ?? 0) - center;
    const red = (row[at + 2] ?? 0) - center;
    row[at] = clamp(luma + RED_FROM_V * red);
    row[at + 1] = clamp(luma - GREEN_FROM_U * blue - GREEN_FROM_V * red);
    row[at + 2] = clamp(luma + BLUE_FROM_U * blue);
  }
}
