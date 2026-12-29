import {
  CELLS_AFTER_EXTENT,
  CELLS_BEFORE_EXTENT,
  type Extents,
  collectExtents,
  measureExtents,
  MAX_EXTENT_COLUMNS,
  MAX_EXTENT_ROWS,
  MAX_ROW_EXTENTS,
  uniformRowCoverage,
} from './clip-extents.ts';
import { CHARGE_BATCH } from './clip-budget.ts';
import { cutSolid, maskShape, ROW_FIELDS, SOLID_RUNS } from './clip-mask.ts';
import { type Clip, emptyClip } from './clip-region.ts';
import { rasterizeEdges, type WorkCharge } from './coverage.ts';
import type { Edges } from './edge-list.ts';

const FULL_COVERAGE = 1 - 1e-6;
const NEGLIGIBLE_COVERAGE = 1 / 1024;
const SHORT_SPAN = 64;
const BLOCK_GAP = 4;
const MAX_BLOCKS = 32;

export type NarrowedRegion = {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
};

type Narrowing = {
  readonly mask: Float32Array;
  readonly rows: Int32Array;
  readonly maskLeft: number;
  readonly maskTop: number;
  readonly maskWidth: number;
  readonly region: NarrowedRegion;
  readonly chargeWork: WorkCharge;
  work: number;
};

export function narrowMaskClip(
  base: Clip & { readonly mask: Float32Array },
  edges: Edges,
  evenOdd: boolean,
  region: NarrowedRegion,
  surfaceWidth: number,
  surfaceHeight: number,
  chargeWork: WorkCharge,
): Clip {
  const shape = maskShape(base.mask, base.maskWidth);
  const narrowing: Narrowing = {
    mask: base.mask,
    rows: shape.rows,
    maskLeft: base.maskLeft,
    maskTop: base.maskTop,
    maskWidth: base.maskWidth,
    region,
    chargeWork,
    work: 0,
  };
  const size = measureExtents(edges, region.top, region.bottom, surfaceWidth);
  chargeWork(region.bottom - region.top + edges.count);
  const extents =
    size.rowCount > MAX_EXTENT_ROWS || size.columnCount > MAX_EXTENT_COLUMNS
      ? undefined
      : collectExtents(edges, region.top, region.bottom, surfaceWidth, size.rowCount, chargeWork);
  const blocks = pendingRows(narrowing, extents, evenOdd);
  for (const block of blocks) {
    sweepRows(narrowing, edges, evenOdd, surfaceWidth, surfaceHeight, block, extents);
  }
  chargeWork(narrowing.work);
  return narrowedClip(narrowing);
}

type RowBlock = {
  readonly first: number;
  end: number;
};

let pendingFlags = new Uint8Array(0);

function pendingRows(
  narrowing: Narrowing,
  extents: Extents | undefined,
  evenOdd: boolean,
): readonly RowBlock[] {
  const { region } = narrowing;
  const height = region.bottom - region.top;
  if (pendingFlags.length < height) pendingFlags = new Uint8Array(height);
  const blocks: RowBlock[] = [];
  let block: RowBlock | undefined;
  for (let row = region.top; row < region.bottom; row++) {
    pendingFlags[row - region.top] = 0;
    const [low, high] = rowSpan(narrowing, row);
    if (low >= high) {
      emptyRow(narrowing, row, low, high);
      continue;
    }
    const uniform =
      extents === undefined
        ? undefined
        : uniformRowCoverage(extents, row - region.top, low, high, evenOdd);
    if (uniform === 1) continue;
    if (uniform === 0) {
      emptyRow(narrowing, row, low, high);
      continue;
    }
    pendingFlags[row - region.top] = 1;
    if (block !== undefined && (row - block.end < BLOCK_GAP || blocks.length >= MAX_BLOCKS)) {
      block.end = row + 1;
      continue;
    }
    block = { first: row, end: row + 1 };
    blocks.push(block);
  }
  return blocks;
}

function rowSpan(narrowing: Narrowing, row: number): readonly [number, number] {
  const { rows, maskLeft, maskTop, region } = narrowing;
  const field = (row - maskTop) * ROW_FIELDS;
  return [
    Math.max(maskLeft + (rows[field] ?? 0), region.left),
    Math.min(maskLeft + (rows[field + 1] ?? 0), region.right),
  ];
}

function sweepRows(
  narrowing: Narrowing,
  edges: Edges,
  evenOdd: boolean,
  surfaceWidth: number,
  surfaceHeight: number,
  { first, end }: RowBlock,
  extents: Extents | undefined,
): void {
  const { region } = narrowing;
  let nextRow = first;
  const skipTo = (row: number): void => {
    for (; nextRow < row; nextRow++) {
      if (pendingFlags[nextRow - region.top] !== 1) continue;
      emptyRow(narrowing, nextRow, ...rowSpan(narrowing, nextRow));
    }
  };
  rasterizeEdges(
    edges,
    evenOdd,
    surfaceWidth,
    surfaceHeight,
    {
      writeRow(row, rowArea, rowCover, startColumn, endColumn) {
        if (row < first || row >= end) return;
        skipTo(row);
        nextRow = row + 1;
        if (pendingFlags[row - region.top] !== 1) return;
        narrowRow(narrowing, row, rowArea, rowCover, startColumn, endColumn, extents);
        spend(narrowing, 1);
      },
    },
    first,
    end,
    narrowing.chargeWork,
  );
  skipTo(end);
}

function narrowRow(
  narrowing: Narrowing,
  row: number,
  rowArea: Float64Array,
  rowCover: Float64Array,
  startColumn: number,
  endColumn: number,
  extents: Extents | undefined,
): void {
  const { maskLeft, region } = narrowing;
  const field = (row - narrowing.maskTop) * ROW_FIELDS;
  const [low, high] = rowSpan(narrowing, row);
  if (low >= high) {
    emptyRow(narrowing, row, low, high);
    return;
  }
  const rowStart = (row - narrowing.maskTop) * narrowing.maskWidth - maskLeft;
  let index = 0;
  let end = 0;
  if (extents !== undefined) {
    index = extents.offsets[row - region.top] ?? 0;
    end = extents.ends[row - region.top] ?? 0;
  }
  const whole = extents === undefined || end - index > MAX_ROW_EXTENTS;
  let running = 0;
  let cursor = startColumn;
  applyUniform(narrowing, field, rowStart, low, Math.min(startColumn, high), 0);
  while (cursor < endColumn) {
    let from = cursor;
    let to = endColumn;
    if (!whole) {
      if (index >= end) break;
      from = Math.max(cursor, (extents.starts[index] ?? 0) - CELLS_BEFORE_EXTENT);
      to = Math.min(endColumn, (extents.stops[index] ?? 0) + CELLS_AFTER_EXTENT);
      index++;
    }
    if (to <= from) continue;
    applyUniform(narrowing, field, rowStart, Math.max(cursor, low), Math.min(from, high), running);
    for (let column = from; column < to; column++) {
      running += rowCover[column] ?? 0;
      if (column < low || column >= high) continue;
      applyCell(narrowing, field, rowStart, column, running + (rowArea[column] ?? 0));
    }
    spend(narrowing, to - from);
    cursor = to;
  }
  applyUniform(
    narrowing,
    field,
    rowStart,
    Math.max(cursor, low),
    Math.min(endColumn, high),
    running,
  );
  applyUniform(narrowing, field, rowStart, Math.max(endColumn, low), high, 0);
  trimRow(narrowing, field, rowStart, low, high);
}

function applyCell(
  narrowing: Narrowing,
  field: number,
  rowStart: number,
  column: number,
  coverage: number,
): void {
  if (coverage >= FULL_COVERAGE) return;
  const { mask } = narrowing;
  const index = rowStart + column;
  const value = mask[index] ?? 0;
  const combined = value * coverage;
  mask[index] = combined > NEGLIGIBLE_COVERAGE ? combined : 0;
  cutSolid(narrowing.rows, field, column - narrowing.maskLeft, column + 1 - narrowing.maskLeft);
}

function applyUniform(
  narrowing: Narrowing,
  field: number,
  rowStart: number,
  from: number,
  to: number,
  coverage: number,
): void {
  if (to <= from || coverage >= FULL_COVERAGE) return;
  if (coverage <= NEGLIGIBLE_COVERAGE) {
    zero(narrowing.mask, rowStart + from, rowStart + to);
    spend(narrowing, (to - from) >> 4);
    cutSolid(narrowing.rows, field, from - narrowing.maskLeft, to - narrowing.maskLeft);
    return;
  }
  for (let column = from; column < to; column++) {
    applyCell(narrowing, field, rowStart, column, coverage);
  }
  spend(narrowing, to - from);
}

function trimRow(
  narrowing: Narrowing,
  field: number,
  rowStart: number,
  low: number,
  high: number,
): void {
  const { mask, rows, maskLeft } = narrowing;
  let start = low;
  let end = high;
  while (start < end && mask[rowStart + start] === 0) start++;
  while (end > start && mask[rowStart + end - 1] === 0) end--;
  spend(narrowing, start - low + (high - end));
  rows[field] = start - maskLeft;
  rows[field + 1] = end - maskLeft;
}

function spend(narrowing: Narrowing, units: number): void {
  narrowing.work += units;
  if (narrowing.work < CHARGE_BATCH) return;
  const batch = narrowing.work;
  narrowing.work = 0;
  narrowing.chargeWork(batch);
}

function emptyRow(narrowing: Narrowing, row: number, low: number, high: number): void {
  const rowStart = (row - narrowing.maskTop) * narrowing.maskWidth - narrowing.maskLeft;
  if (low < high) {
    zero(narrowing.mask, rowStart + low, rowStart + high);
    spend(narrowing, (high - low) >> 4);
  }
  const field = (row - narrowing.maskTop) * ROW_FIELDS;
  narrowing.rows.fill(0, field, field + ROW_FIELDS);
}

function zero(mask: Float32Array, from: number, to: number): void {
  if (to - from > SHORT_SPAN) {
    mask.fill(0, from, to);
    return;
  }
  for (let index = from; index < to; index++) mask[index] = 0;
}

function narrowedClip(narrowing: Narrowing): Clip {
  const { rows, maskLeft, maskTop, maskWidth, mask, region } = narrowing;
  let left = region.right;
  let right = region.left;
  let top = region.bottom;
  let bottom = region.top;
  for (let row = region.top; row < region.bottom; row++) {
    const field = (row - maskTop) * ROW_FIELDS;
    const start = Math.max(maskLeft + (rows[field] ?? 0), region.left);
    const end = Math.min(maskLeft + (rows[field + 1] ?? 0), region.right);
    if (start >= end) continue;
    if (top > row) top = row;
    bottom = row + 1;
    if (start < left) left = start;
    if (end > right) right = end;
  }
  if (top >= bottom) return emptyClip();
  if (isRectangle(narrowing, left, right, top, bottom)) {
    return {
      left,
      top,
      right,
      bottom,
      maskLeft: 0,
      maskTop: 0,
      maskWidth: 0,
      maskRepeats: 0,
      mask: undefined,
    };
  }
  return { left, top, right, bottom, maskLeft, maskTop, maskWidth, maskRepeats: 0, mask };
}

function isRectangle(
  narrowing: Narrowing,
  left: number,
  right: number,
  top: number,
  bottom: number,
): boolean {
  const { rows, maskLeft, maskTop } = narrowing;
  for (let row = top; row < bottom; row++) {
    const field = (row - maskTop) * ROW_FIELDS;
    let covered = false;
    for (let run = field + 2; run < field + 2 + SOLID_RUNS * 2; run += 2) {
      if (maskLeft + (rows[run] ?? 0) > left) continue;
      if (maskLeft + (rows[run + 1] ?? 0) >= right) covered = true;
    }
    if (!covered) return false;
  }
  return true;
}
