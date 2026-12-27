const BLOCK_SIZE = 8;
const BLOCK_AREA = 64;
const HALF = 0.5;
const INV_SQRT_TWO = Math.SQRT1_2;
const LEVEL_SHIFT = 128;
const MAX_SAMPLE = 255;

const BASIS = createBasis(BLOCK_SIZE);
const REDUCED_BASES: readonly Float64Array[] = [1, 2, 4, 8].map(createBasis);
const TEMP = new Float64Array(BLOCK_AREA);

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
  const dc = (coefficients[offset] ?? 0) * (quantization[0] ?? 0);
  let hasAc = false;
  for (let index = 1; index < BLOCK_AREA; index++) {
    if ((coefficients[offset + index] ?? 0) !== 0) {
      hasAc = true;
      break;
    }
  }
  if (!hasAc) {
    const value = clamp(Math.round(dc / 8 + LEVEL_SHIFT));
    for (let y = 0; y < BLOCK_SIZE; y++) {
      const row = (destinationY + y) * destinationStride + destinationX;
      for (let x = 0; x < BLOCK_SIZE; x++) destination[row + x] = value;
    }
    return;
  }
  const temp = TEMP;
  for (let column = 0; column < BLOCK_SIZE; column++) {
    for (let y = 0; y < BLOCK_SIZE; y++) {
      let sum = 0;
      for (let v = 0; v < BLOCK_SIZE; v++) {
        const coefficient = coefficients[offset + v * BLOCK_SIZE + column] ?? 0;
        if (coefficient === 0) continue;
        sum +=
          (BASIS[y * BLOCK_SIZE + v] ?? 0) *
          coefficient *
          (quantization[v * BLOCK_SIZE + column] ?? 0);
      }
      temp[y * BLOCK_SIZE + column] = sum;
    }
  }
  for (let y = 0; y < BLOCK_SIZE; y++) {
    const row = (destinationY + y) * destinationStride + destinationX;
    for (let x = 0; x < BLOCK_SIZE; x++) {
      let sum = 0;
      for (let u = 0; u < BLOCK_SIZE; u++) {
        const value = temp[y * BLOCK_SIZE + u] ?? 0;
        if (value === 0) continue;
        sum += (BASIS[x * BLOCK_SIZE + u] ?? 0) * value;
      }
      destination[row + x] = clamp(Math.round(sum + LEVEL_SHIFT));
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
