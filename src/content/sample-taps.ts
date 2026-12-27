export const LINEAR_TAPS = 2;
export const CUBIC_TAPS = 4;

export type SampleTaps = {
  readonly indices: Int32Array;
  readonly weights: Float64Array;
};

export function createSampleTaps(dimensions: number): SampleTaps {
  return {
    indices: new Int32Array(dimensions * CUBIC_TAPS),
    weights: new Float64Array(dimensions * CUBIC_TAPS),
  };
}

export function setLinearTaps(
  taps: SampleTaps,
  dimension: number,
  coordinate: number,
  size: number,
): void {
  const base = dimension * CUBIC_TAPS;
  const low = Math.floor(coordinate);
  const high = low < size - 1 ? low + 1 : low;
  const fraction = high === low ? 0 : coordinate - low;
  taps.indices[base] = low;
  taps.indices[base + 1] = high;
  taps.weights[base] = 1 - fraction;
  taps.weights[base + 1] = fraction;
}

export function setCubicTaps(
  taps: SampleTaps,
  dimension: number,
  coordinate: number,
  size: number,
): void {
  const base = dimension * CUBIC_TAPS;
  const segment = Math.min(Math.floor(coordinate), size - 2);
  const t = coordinate - segment;
  const before = (-t * t * t + 2 * t * t - t) / 2;
  const start = (3 * t * t * t - 5 * t * t + 2) / 2;
  const end = (-3 * t * t * t + 4 * t * t + t) / 2;
  const after = (t * t * t - t * t) / 2;
  const first = Math.max(0, Math.min(segment - 1, size - CUBIC_TAPS));
  for (let tap = 0; tap < CUBIC_TAPS; tap++) taps.indices[base + tap] = first + tap;
  const weights = taps.weights;
  if (segment === 0) {
    weights[base] = start + 3 * before;
    weights[base + 1] = end - 3 * before;
    weights[base + 2] = after + before;
    weights[base + 3] = 0;
    return;
  }
  if (segment === size - 2) {
    weights[base] = 0;
    weights[base + 1] = before + after;
    weights[base + 2] = start - 3 * after;
    weights[base + 3] = end + 3 * after;
    return;
  }
  weights[base] = before;
  weights[base + 1] = start;
  weights[base + 2] = end;
  weights[base + 3] = after;
}
