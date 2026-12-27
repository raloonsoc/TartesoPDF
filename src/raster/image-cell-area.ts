const HALF = 0.5;
const MAX_POLYGON_VERTICES = 16;

const FOOTPRINT_X = new Float64Array(4);
const FOOTPRINT_Y = new Float64Array(4);
const SCRATCH_A_X = new Float64Array(MAX_POLYGON_VERTICES);
const SCRATCH_A_Y = new Float64Array(MAX_POLYGON_VERTICES);
const SCRATCH_B_X = new Float64Array(MAX_POLYGON_VERTICES);
const SCRATCH_B_Y = new Float64Array(MAX_POLYGON_VERTICES);
const SCRATCH_C_X = new Float64Array(MAX_POLYGON_VERTICES);
const SCRATCH_C_Y = new Float64Array(MAX_POLYGON_VERTICES);
const SCRATCH_D_X = new Float64Array(MAX_POLYGON_VERTICES);
const SCRATCH_D_Y = new Float64Array(MAX_POLYGON_VERTICES);

export function setPixelFootprint(
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  u2: number,
  v2: number,
  u3: number,
  v3: number,
): void {
  FOOTPRINT_X[0] = u0;
  FOOTPRINT_Y[0] = v0;
  FOOTPRINT_X[1] = u1;
  FOOTPRINT_Y[1] = v1;
  FOOTPRINT_X[2] = u2;
  FOOTPRINT_Y[2] = v2;
  FOOTPRINT_X[3] = u3;
  FOOTPRINT_Y[3] = v3;
}

export function footprintAreaWithin(
  left: number,
  right: number,
  top: number,
  bottom: number,
): number {
  let count = clipPolygon(FOOTPRINT_X, FOOTPRINT_Y, 4, 0, left, true, SCRATCH_B_X, SCRATCH_B_Y);
  if (count < 3) return 0;
  count = clipPolygon(SCRATCH_B_X, SCRATCH_B_Y, count, 0, right, false, SCRATCH_C_X, SCRATCH_C_Y);
  if (count < 3) return 0;
  count = clipPolygon(SCRATCH_C_X, SCRATCH_C_Y, count, 1, top, true, SCRATCH_D_X, SCRATCH_D_Y);
  if (count < 3) return 0;
  count = clipPolygon(SCRATCH_D_X, SCRATCH_D_Y, count, 1, bottom, false, SCRATCH_A_X, SCRATCH_A_Y);
  return count < 3 ? 0 : polygonArea(count);
}

function clipPolygon(
  inX: Float64Array,
  inY: Float64Array,
  count: number,
  axis: 0 | 1,
  value: number,
  keepGreater: boolean,
  outX: Float64Array,
  outY: Float64Array,
): number {
  if (count <= 0) return 0;
  let outCount = 0;
  let previousX = inX[count - 1] ?? 0;
  let previousY = inY[count - 1] ?? 0;
  let previousCoordinate = axis === 0 ? previousX : previousY;
  let previousInside = keepGreater ? previousCoordinate >= value : previousCoordinate <= value;
  for (let index = 0; index < count; index++) {
    const currentX = inX[index] ?? 0;
    const currentY = inY[index] ?? 0;
    const currentCoordinate = axis === 0 ? currentX : currentY;
    const currentInside = keepGreater ? currentCoordinate >= value : currentCoordinate <= value;
    if (currentInside !== previousInside) {
      const denominator = currentCoordinate - previousCoordinate;
      if (denominator !== 0) {
        const fraction = (value - previousCoordinate) / denominator;
        const intersectX = previousX + (currentX - previousX) * fraction;
        const intersectY = previousY + (currentY - previousY) * fraction;
        if (outCount < MAX_POLYGON_VERTICES) {
          outX[outCount] = axis === 0 ? value : intersectX;
          outY[outCount] = axis === 0 ? intersectY : value;
          outCount += 1;
        }
      }
    }
    if (currentInside && outCount < MAX_POLYGON_VERTICES) {
      outX[outCount] = currentX;
      outY[outCount] = currentY;
      outCount += 1;
    }
    previousX = currentX;
    previousY = currentY;
    previousCoordinate = currentCoordinate;
    previousInside = currentInside;
  }
  return outCount;
}

function polygonArea(count: number): number {
  let twiceArea = 0;
  const originX = SCRATCH_A_X[0] ?? 0;
  const originY = SCRATCH_A_Y[0] ?? 0;
  let previousX = (SCRATCH_A_X[count - 1] ?? 0) - originX;
  let previousY = (SCRATCH_A_Y[count - 1] ?? 0) - originY;
  for (let index = 0; index < count; index++) {
    const currentX = (SCRATCH_A_X[index] ?? 0) - originX;
    const currentY = (SCRATCH_A_Y[index] ?? 0) - originY;
    twiceArea += previousX * currentY - currentX * previousY;
    previousX = currentX;
    previousY = currentY;
  }
  return Math.abs(twiceArea) * HALF;
}
