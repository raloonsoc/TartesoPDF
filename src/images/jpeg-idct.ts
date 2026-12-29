const BLOCK_SIZE = 8;
const BLOCK_AREA = 64;
const HALF = 0.5;
const INV_SQRT_TWO = Math.SQRT1_2;
const LEVEL_SHIFT = 128;
const MAX_SAMPLE = 255;

const COS_1 = Math.cos(Math.PI / 16) / 2;
const COS_2 = Math.cos((2 * Math.PI) / 16) / 2;
const COS_3 = Math.cos((3 * Math.PI) / 16) / 2;
const COS_4 = HALF * INV_SQRT_TWO;
const COS_5 = Math.cos((5 * Math.PI) / 16) / 2;
const COS_6 = Math.cos((6 * Math.PI) / 16) / 2;
const COS_7 = Math.cos((7 * Math.PI) / 16) / 2;

const REDUCED_BASES: readonly Float64Array[] = [1, 2, 4, 8].map(createBasis);
const WHOLE_SAMPLES = new Uint8Array(BLOCK_AREA);
const TEMP = new Float64Array(BLOCK_AREA);
const ROW = new Float64Array(BLOCK_SIZE);

function createBasis(points: number): Float64Array {
  const basis = new Float64Array(points * points);
  for (let output = 0; output < points; output++) {
    for (let frequency = 0; frequency < points; frequency++) {
      const scale = frequency === 0 ? INV_SQRT_TWO : 1;
      basis[output * points + frequency] =
        HALF * scale * Math.cos(((2 * output + 1) * frequency * Math.PI) / (2 * points));
    }
  }
  return basis;
}

export function idctBlock(
  coefficients: Int16Array,
  offset: number,
  quantization: Uint16Array,
  destination: Uint8Array,
  destinationStride: number,
  destinationX: number,
  destinationY: number,
): void {
  let hasAc = false;
  for (let index = 1; index < BLOCK_AREA; index++) {
    if ((coefficients[offset + index] ?? 0) !== 0) {
      hasAc = true;
      break;
    }
  }
  if (!hasAc) {
    const dc = (coefficients[offset] ?? 0) * (quantization[0] ?? 0);
    const value = clamp(Math.round(dc / 8 + LEVEL_SHIFT));
    for (let y = 0; y < BLOCK_SIZE; y++) {
      const row = (destinationY + y) * destinationStride + destinationX;
      for (let x = 0; x < BLOCK_SIZE; x++) destination[row + x] = value;
    }
    return;
  }
  const variesAcross = transformColumns(coefficients, offset, quantization);
  for (let y = 0; y < BLOCK_SIZE; y++) {
    const row = (destinationY + y) * destinationStride + destinationX;
    const at = y * BLOCK_SIZE;
    if (!variesAcross) {
      const value = clamp(Math.round((TEMP[at] ?? 0) * COS_4 + LEVEL_SHIFT));
      for (let x = 0; x < BLOCK_SIZE; x++) destination[row + x] = value;
      continue;
    }
    transform(
      ROW,
      0,
      1,
      TEMP[at] ?? 0,
      TEMP[at + 1] ?? 0,
      TEMP[at + 2] ?? 0,
      TEMP[at + 3] ?? 0,
      TEMP[at + 4] ?? 0,
      TEMP[at + 5] ?? 0,
      TEMP[at + 6] ?? 0,
      TEMP[at + 7] ?? 0,
    );
    for (let x = 0; x < BLOCK_SIZE; x++) {
      destination[row + x] = clamp(Math.round((ROW[x] ?? 0) + LEVEL_SHIFT));
    }
  }
}

function transformColumns(
  coefficients: Int16Array,
  offset: number,
  quantization: Uint16Array,
): boolean {
  let across = 0;
  for (let column = 0; column < BLOCK_SIZE; column++) {
    const at = offset + column;
    const a0 = coefficients[at] ?? 0;
    const a1 = coefficients[at + 8] ?? 0;
    const a2 = coefficients[at + 16] ?? 0;
    const a3 = coefficients[at + 24] ?? 0;
    const a4 = coefficients[at + 32] ?? 0;
    const a5 = coefficients[at + 40] ?? 0;
    const a6 = coefficients[at + 48] ?? 0;
    const a7 = coefficients[at + 56] ?? 0;
    const lower = a1 | a2 | a3 | a4 | a5 | a6 | a7;
    if (column > 0) across |= a0 | lower;
    const c0 = a0 * (quantization[column] ?? 0);
    if (lower === 0) {
      const flat = c0 * COS_4;
      for (let y = column; y < BLOCK_AREA; y += BLOCK_SIZE) TEMP[y] = flat;
      continue;
    }
    transform(
      TEMP,
      column,
      BLOCK_SIZE,
      c0,
      a1 * (quantization[column + 8] ?? 0),
      a2 * (quantization[column + 16] ?? 0),
      a3 * (quantization[column + 24] ?? 0),
      a4 * (quantization[column + 32] ?? 0),
      a5 * (quantization[column + 40] ?? 0),
      a6 * (quantization[column + 48] ?? 0),
      a7 * (quantization[column + 56] ?? 0),
    );
  }
  return across !== 0;
}

function transform(
  out: Float64Array,
  at: number,
  step: number,
  c0: number,
  c1: number,
  c2: number,
  c3: number,
  c4: number,
  c5: number,
  c6: number,
  c7: number,
): void {
  const sum = (c0 + c4) * COS_4;
  const difference = (c0 - c4) * COS_4;
  const outer = c2 * COS_2 + c6 * COS_6;
  const inner = c2 * COS_6 - c6 * COS_2;
  const even0 = sum + outer;
  const even1 = difference + inner;
  const even2 = difference - inner;
  const even3 = sum - outer;
  const odd0 = c1 * COS_1 + c3 * COS_3 + c5 * COS_5 + c7 * COS_7;
  const odd1 = c1 * COS_3 - c3 * COS_7 - c5 * COS_1 - c7 * COS_5;
  const odd2 = c1 * COS_5 - c3 * COS_1 + c5 * COS_7 + c7 * COS_3;
  const odd3 = c1 * COS_7 - c3 * COS_5 + c5 * COS_3 - c7 * COS_1;
  out[at] = even0 + odd0;
  out[at + step] = even1 + odd1;
  out[at + 2 * step] = even2 + odd2;
  out[at + 3 * step] = even3 + odd3;
  out[at + 4 * step] = even3 - odd3;
  out[at + 5 * step] = even2 - odd2;
  out[at + 6 * step] = even1 - odd1;
  out[at + 7 * step] = even0 - odd0;
}

export function idctAveragedBlock(
  values: Int16Array,
  offset: number,
  quantization: Uint16Array,
  pointsX: number,
  pointsY: number,
  destination: Uint8Array,
  destinationStride: number,
  destinationX: number,
  destinationY: number,
): void {
  idctBlock(values, offset, quantization, WHOLE_SAMPLES, BLOCK_SIZE, 0, 0);
  const across = BLOCK_SIZE / pointsX;
  const down = BLOCK_SIZE / pointsY;
  for (let y = 0; y < pointsY; y++) {
    const row = (destinationY + y) * destinationStride + destinationX;
    for (let x = 0; x < pointsX; x++) {
      let sum = 0;
      for (let v = y * down; v < (y + 1) * down; v++) {
        for (let u = x * across; u < (x + 1) * across; u++) {
          sum += WHOLE_SAMPLES[v * BLOCK_SIZE + u] ?? 0;
        }
      }
      destination[row + x] = Math.round(sum / (across * down));
    }
  }
}

export function idctReducedBlock(
  values: Int16Array,
  offset: number,
  quantization: Uint16Array,
  pointsX: number,
  pointsY: number,
  destination: Uint8Array,
  destinationStride: number,
  destinationX: number,
  destinationY: number,
): void {
  const across = REDUCED_BASES[31 - Math.clz32(pointsX)];
  const down = REDUCED_BASES[31 - Math.clz32(pointsY)];
  if (across === undefined || down === undefined) return;
  const temp = TEMP;
  for (let column = 0; column < pointsX; column++) {
    for (let y = 0; y < pointsY; y++) {
      let sum = 0;
      for (let v = 0; v < pointsY; v++) {
        const coefficient = values[offset + v * pointsX + column] ?? 0;
        if (coefficient === 0) continue;
        sum +=
          (down[y * pointsY + v] ?? 0) * coefficient * (quantization[v * BLOCK_SIZE + column] ?? 0);
      }
      temp[y * pointsX + column] = sum;
    }
  }
  for (let y = 0; y < pointsY; y++) {
    const row = (destinationY + y) * destinationStride + destinationX;
    for (let x = 0; x < pointsX; x++) {
      let sum = 0;
      for (let u = 0; u < pointsX; u++) {
        sum += (across[x * pointsX + u] ?? 0) * (temp[y * pointsX + u] ?? 0);
      }
      destination[row + x] = clamp(Math.round(sum + LEVEL_SHIFT));
    }
  }
}

function clamp(value: number): number {
  if (value < 0) return 0;
  if (value > MAX_SAMPLE) return MAX_SAMPLE;
  return value;
}
