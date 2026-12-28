export type MaskShape = {
  readonly rows: Int32Array;
};

export const SOLID_RUNS = 4;
export const ROW_FIELDS = 2 + SOLID_RUNS * 2;

const shapes = new WeakMap<Float32Array, MaskShape>();

export function maskShape(mask: Float32Array, maskWidth: number): MaskShape {
  const known = shapes.get(mask);
  if (known !== undefined) return known;
  const height = mask.length / maskWidth;
  const rows = new Int32Array(height * ROW_FIELDS);
  for (let row = 0; row < height; row++) {
    scanRow(mask, row * maskWidth, maskWidth, rows, row * ROW_FIELDS);
  }
  const shape = { rows };
  shapes.set(mask, shape);
  return shape;
}

export function cutSolid(rows: Int32Array, field: number, from: number, to: number): void {
  for (let run = field + 2; run < field + ROW_FIELDS; run += 2) {
    const start = rows[run] ?? 0;
    const end = rows[run + 1] ?? 0;
    if (end <= start) return;
    if (to <= start) return;
    if (from >= end) continue;
    if (from > start) rows[run + 1] = from;
    if (to >= end) {
      if (from > start) continue;
      removeRun(rows, field, run);
      run -= 2;
      continue;
    }
    if (from <= start) {
      rows[run] = to;
      return;
    }
    insertRun(rows, field, to, end);
    return;
  }
}

function removeRun(rows: Int32Array, field: number, run: number): void {
  const last = field + ROW_FIELDS - 2;
  for (let other = run; other < last; other++) rows[other] = rows[other + 2] ?? 0;
  rows[last] = 0;
  rows[last + 1] = 0;
}

function insertRun(rows: Int32Array, field: number, start: number, end: number): void {
  const limit = field + ROW_FIELDS;
  if ((rows[limit - 1] ?? 0) > (rows[limit - 2] ?? 0)) {
    let shortest = field + 2;
    for (let other = field + 4; other < limit; other += 2) {
      if (runLength(rows, other) < runLength(rows, shortest)) shortest = other;
    }
    if (runLength(rows, shortest) >= end - start) return;
    removeRun(rows, field, shortest);
  }
  let target = field + 2;
  while ((rows[target + 1] ?? 0) > (rows[target] ?? 0) && (rows[target] ?? 0) < start) target += 2;
  for (let other = limit - 1; other > target + 1; other--) rows[other] = rows[other - 2] ?? 0;
  rows[target] = start;
  rows[target + 1] = end;
}

function runLength(rows: Int32Array, run: number): number {
  return (rows[run + 1] ?? 0) - (rows[run] ?? 0);
}

function scanRow(
  mask: Float32Array,
  base: number,
  width: number,
  rows: Int32Array,
  field: number,
): void {
  let start = width;
  let end = 0;
  let runStart = 0;
  let run = field + 2;
  for (let column = 0; column <= width; column++) {
    const value = column < width ? (mask[base + column] ?? 0) : 0;
    if (value > 0) {
      if (start === width) start = column;
      end = column + 1;
    }
    if (value >= 1) continue;
    if (column > runStart) {
      if (run < field + ROW_FIELDS) {
        rows[run] = runStart;
        rows[run + 1] = column;
        run += 2;
      } else {
        insertRun(rows, field, runStart, column);
      }
    }
    runStart = column + 1;
  }
  rows[field] = start;
  rows[field + 1] = end;
}
