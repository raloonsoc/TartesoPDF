const ALPHA = -1.586134342059924;
const BETA = -0.052980118572961;
const GAMMA = 0.882911075530934;
const DELTA = 0.443506852043971;
const SCALE = 1.230174104914001;

export type Grid = {
  readonly width: number;
  readonly height: number;
  readonly x0: number;
  readonly y0: number;
};

type Charge = (samples: number) => void;

export function synthesizeReversible(
  data: Int32Array,
  { width, height, x0, y0 }: Grid,
  charge: Charge,
): void {
  const evenColumn = x0 & 1;
  if (width > 1) {
    for (let row = 0; row < height; row++) {
      charge(width);
      const start = row * width;
      updateEven(data, start, 1, width, evenColumn);
      predictOdd(data, start, 1, width, evenColumn ^ 1);
    }
  } else if (evenColumn === 1) {
    for (let row = 0; row < height; row++) data[row] = (data[row] ?? 0) / 2;
  }
  const evenRow = y0 & 1;
  if (height === 1) {
    if (evenRow === 1) {
      for (let x = 0; x < width; x++) data[x] = (data[x] ?? 0) / 2;
    }
    return;
  }
  for (let row = evenRow; row < height; row += 2) {
    charge(width);
    const above = (row === 0 ? 1 : row - 1) * width;
    const below = (row === height - 1 ? height - 2 : row + 1) * width;
    const start = row * width;
    for (let x = 0; x < width; x++) {
      const sum = (data[above + x] ?? 0) + (data[below + x] ?? 0);
      data[start + x] = (data[start + x] ?? 0) - ((sum + 2) >> 2);
    }
  }
  for (let row = evenRow ^ 1; row < height; row += 2) {
    charge(width);
    const above = (row === 0 ? 1 : row - 1) * width;
    const below = (row === height - 1 ? height - 2 : row + 1) * width;
    const start = row * width;
    for (let x = 0; x < width; x++) {
      const sum = (data[above + x] ?? 0) + (data[below + x] ?? 0);
      data[start + x] = (data[start + x] ?? 0) + (sum >> 1);
    }
  }
}

function updateEven(
  data: Int32Array,
  start: number,
  stride: number,
  length: number,
  first: number,
): void {
  for (let index = first; index < length; index += 2) {
    const before = data[start + (index === 0 ? 1 : index - 1) * stride] ?? 0;
    const after = data[start + (index === length - 1 ? length - 2 : index + 1) * stride] ?? 0;
    const at = start + index * stride;
    data[at] = (data[at] ?? 0) - ((before + after + 2) >> 2);
  }
}

function predictOdd(
  data: Int32Array,
  start: number,
  stride: number,
  length: number,
  first: number,
): void {
  for (let index = first; index < length; index += 2) {
    const before = data[start + (index === 0 ? 1 : index - 1) * stride] ?? 0;
    const after = data[start + (index === length - 1 ? length - 2 : index + 1) * stride] ?? 0;
    const at = start + index * stride;
    data[at] = (data[at] ?? 0) + ((before + after) >> 1);
  }
}

export function synthesizeIrreversible(
  data: Float32Array,
  { width, height, x0, y0 }: Grid,
  charge: Charge,
): void {
  const evenColumn = x0 & 1;
  if (width > 1) {
    for (let row = 0; row < height; row++) {
      charge(width);
      const start = row * width;
      for (let x = 0; x < width; x++) {
        data[start + x] =
          (data[start + x] ?? 0) * (((x + evenColumn) & 1) === 0 ? SCALE : 1 / SCALE);
      }
      liftRow(data, start, width, evenColumn, DELTA);
      liftRow(data, start, width, evenColumn ^ 1, GAMMA);
      liftRow(data, start, width, evenColumn, BETA);
      liftRow(data, start, width, evenColumn ^ 1, ALPHA);
    }
  } else if (evenColumn === 1) {
    for (let row = 0; row < height; row++) data[row] = (data[row] ?? 0) / 2;
  }
  const evenRow = y0 & 1;
  if (height === 1) {
    if (evenRow === 1) {
      for (let x = 0; x < width; x++) data[x] = (data[x] ?? 0) / 2;
    }
    return;
  }
  for (let row = 0; row < height; row++) {
    charge(width);
    const factor = ((row + evenRow) & 1) === 0 ? SCALE : 1 / SCALE;
    const start = row * width;
    for (let x = 0; x < width; x++) data[start + x] = (data[start + x] ?? 0) * factor;
  }
  liftColumns(data, width, height, evenRow, DELTA, charge);
  liftColumns(data, width, height, evenRow ^ 1, GAMMA, charge);
  liftColumns(data, width, height, evenRow, BETA, charge);
  liftColumns(data, width, height, evenRow ^ 1, ALPHA, charge);
}

function liftRow(
  data: Float32Array,
  start: number,
  length: number,
  first: number,
  factor: number,
): void {
  for (let index = first; index < length; index += 2) {
    const before = data[start + (index === 0 ? 1 : index - 1)] ?? 0;
    const after = data[start + (index === length - 1 ? length - 2 : index + 1)] ?? 0;
    data[start + index] = (data[start + index] ?? 0) - factor * (before + after);
  }
}

function liftColumns(
  data: Float32Array,
  width: number,
  height: number,
  first: number,
  factor: number,
  charge: Charge,
): void {
  for (let row = first; row < height; row += 2) {
    charge(width);
    const above = (row === 0 ? 1 : row - 1) * width;
    const below = (row === height - 1 ? height - 2 : row + 1) * width;
    const start = row * width;
    for (let x = 0; x < width; x++) {
      const sum = (data[above + x] ?? 0) + (data[below + x] ?? 0);
      data[start + x] = (data[start + x] ?? 0) - factor * sum;
    }
  }
}
