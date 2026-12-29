import type { Bounds } from './clip-bounds.ts';
import type { Rectangle } from './clip-rectangle.ts';
import { type Clip, maskRowStart } from './clip-region.ts';

export function writeRectangleMask(
  mask: Float32Array,
  rows: number,
  bounds: Bounds,
  rectangle: Rectangle,
  base: Clip | undefined,
): void {
  const width = bounds.right - bounds.left;
  const columns = new Float64Array(width);
  for (let index = 0; index < width; index++) {
    columns[index] = overlap(rectangle.left, rectangle.right, bounds.left + index);
  }
  let solidFrom = 0;
  while (solidFrom < width && (columns[solidFrom] ?? 0) < 1) solidFrom += 1;
  let solidTo = solidFrom;
  while (solidTo < width && (columns[solidTo] ?? 0) >= 1) solidTo += 1;
  const weights = base?.mask;
  for (let index = 0; index < rows; index++) {
    const row = index > 0 && index === rows - 1 ? bounds.bottom - 1 : bounds.top + index;
    const height = overlap(rectangle.top, rectangle.bottom, row);
    if (height <= 0) continue;
    const start = index * width;
    const weightsStart = base === undefined ? 0 : maskRowStart(base, row) + bounds.left;
    if (height < 1) {
      weighCells(mask, start, columns, 0, width, height, weights, weightsStart);
      continue;
    }
    weighCells(mask, start, columns, 0, solidFrom, height, weights, weightsStart);
    weighCells(mask, start, columns, solidTo, width, height, weights, weightsStart);
    if (weights === undefined) {
      mask.fill(1, start + solidFrom, start + solidTo);
      continue;
    }
    mask.set(weights.subarray(weightsStart + solidFrom, weightsStart + solidTo), start + solidFrom);
  }
}

function overlap(low: number, high: number, cell: number): number {
  return Math.min(high, cell + 1) - Math.max(low, cell);
}

function weighCells(
  mask: Float32Array,
  start: number,
  columns: Float64Array,
  from: number,
  to: number,
  height: number,
  weights: Float32Array | undefined,
  weightsStart: number,
): void {
  for (let index = from; index < to; index++) {
    const area = (columns[index] ?? 0) * height;
    if (area <= 0) continue;
    mask[start + index] =
      weights === undefined ? area : area * (weights[weightsStart + index] ?? 0);
  }
}
