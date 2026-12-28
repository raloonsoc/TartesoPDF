import { CHARGE_BATCH } from './clip-budget.ts';
import type { WorkCharge } from './coverage.ts';
import type { Edges } from './edge-list.ts';

export const MAX_EXTENT_ROWS = 1 << 21;
export const MAX_EXTENT_COLUMNS = 1 << 23;
export const MAX_ROW_EXTENTS = 64;

export const CELLS_BEFORE_EXTENT = 1;
export const CELLS_AFTER_EXTENT = 2;

export type Extents = {
  offsets: Int32Array;
  ends: Int32Array;
  starts: Int32Array;
  stops: Int32Array;
  windings: Int8Array;
};

const scratch: Extents = {
  offsets: new Int32Array(0),
  ends: new Int32Array(0),
  starts: new Int32Array(0),
  stops: new Int32Array(0),
  windings: new Int8Array(0),
};

export type ExtentSize = {
  readonly rowCount: number;
  readonly columnCount: number;
};

export function measureExtents(
  edges: Edges,
  top: number,
  bottom: number,
  width: number,
): ExtentSize {
  let rowCount = 0;
  let columnCount = 0;
  for (let edge = 0; edge < edges.count; edge++) {
    const first = Math.max(top, Math.floor(edges.y0[edge] ?? 0));
    const last = Math.min(bottom, Math.ceil(edges.y1[edge] ?? 0));
    if (last <= first) continue;
    const span = Math.abs((edges.x1[edge] ?? 0) - (edges.x0[edge] ?? 0));
    rowCount += last - first;
    columnCount += Math.min(span, (last - first) * width) + (last - first);
  }
  return { rowCount, columnCount };
}

export function collectExtents(
  edges: Edges,
  top: number,
  bottom: number,
  width: number,
  total: number,
  charge: WorkCharge,
): Extents {
  const height = bottom - top;
  reserve(height, total);
  const { offsets, ends } = scratch;
  offsets.fill(0, 0, height + 1);
  for (let edge = 0; edge < edges.count; edge++) {
    const first = Math.max(top, Math.floor(edges.y0[edge] ?? 0));
    const last = Math.min(bottom, Math.ceil(edges.y1[edge] ?? 0));
    for (let row = first; row < last; row++) {
      offsets[row - top + 1] = (offsets[row - top + 1] ?? 0) + 1;
    }
  }
  for (let row = 0; row < height; row++) {
    offsets[row + 1] = (offsets[row + 1] ?? 0) + (offsets[row] ?? 0);
    ends[row] = offsets[row] ?? 0;
  }
  let work = 0;
  for (let edge = 0; edge < edges.count; edge++) {
    const x0 = edges.x0[edge] ?? 0;
    const y0 = edges.y0[edge] ?? 0;
    const x1 = edges.x1[edge] ?? 0;
    const y1 = edges.y1[edge] ?? 0;
    const slope = (x1 - x0) / (y1 - y0);
    const first = Math.max(top, Math.floor(y0));
    const last = Math.min(bottom, Math.ceil(y1));
    for (let row = first; row < last; row++) {
      const above = x0 + (Math.max(y0, row) - y0) * slope;
      const below = x0 + (Math.min(y1, row + 1) - y0) * slope;
      const left = Math.min(above, below);
      const right = Math.max(above, below);
      let start = Math.floor(left);
      let stop = Math.floor(Math.max(right, 0)) + 1;
      if (!(start > 0)) start = 0;
      if (!(stop < width)) stop = width;
      if (start > width - 1) start = width - 1;
      const winding = y0 <= row && y1 >= row + 1 ? (edges.direction[edge] ?? 0) : 0;
      const slot = insertExtent(offsets[row - top] ?? 0, ends[row - top] ?? 0, start);
      scratch.starts[slot] = start;
      scratch.stops[slot] = stop;
      scratch.windings[slot] = winding;
      ends[row - top] = (ends[row - top] ?? 0) + 1;
      if (++work < CHARGE_BATCH) continue;
      charge(work);
      work = 0;
    }
  }
  charge(work);
  return scratch;
}

function insertExtent(first: number, end: number, start: number): number {
  if (end - first >= MAX_ROW_EXTENTS) return end;
  const { starts, stops, windings } = scratch;
  let index = end;
  while (index > first && (starts[index - 1] ?? 0) > start) {
    starts[index] = starts[index - 1] ?? 0;
    stops[index] = stops[index - 1] ?? 0;
    windings[index] = windings[index - 1] ?? 0;
    index--;
  }
  return index;
}

export function uniformRowCoverage(
  extents: Extents,
  row: number,
  low: number,
  high: number,
  evenOdd: boolean,
): 0 | 1 | undefined {
  const index = extents.offsets[row] ?? 0;
  const end = extents.ends[row] ?? 0;
  if (end - index > MAX_ROW_EXTENTS) return undefined;
  let winding = 0;
  for (let extent = index; extent < end; extent++) {
    if ((extents.starts[extent] ?? 0) >= high) continue;
    if ((extents.stops[extent] ?? 0) > low) return undefined;
    const direction = extents.windings[extent] ?? 0;
    if (direction === 0) return undefined;
    winding += direction;
  }
  const inside = evenOdd ? (winding & 1) !== 0 : winding !== 0;
  return inside ? 1 : 0;
}

function reserve(height: number, total: number): void {
  if (scratch.offsets.length < height + 1) {
    scratch.offsets = new Int32Array(height + 1);
    scratch.ends = new Int32Array(height + 1);
  }
  if (scratch.starts.length < total) {
    scratch.starts = new Int32Array(total);
    scratch.stops = new Int32Array(total);
    scratch.windings = new Int8Array(total);
  }
}
