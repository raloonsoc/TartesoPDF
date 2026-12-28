import type { RasterSoftMask } from './composite.ts';

export function writeMaskRow(
  weights: Float32Array,
  mask: RasterSoftMask,
  left: number,
  row: number,
): void {
  weights.fill(mask.outside ?? 0);
  if (row < mask.top || row >= mask.top + mask.height) return;
  const from = Math.max(left, mask.left);
  const to = Math.min(left + weights.length, mask.left + mask.width);
  if (to <= from) return;
  const start = (row - mask.top) * mask.width - mask.left;
  weights.set(mask.values.subarray(start + from, start + to), from - left);
}

export function multiplyMaskRow(
  weights: Float32Array,
  mask: RasterSoftMask,
  left: number,
  row: number,
  count: number,
): void {
  const { values, width, outside = 0 } = mask;
  const inside = row >= mask.top && row < mask.top + mask.height;
  const from = inside ? clampIndex(mask.left - left, count) : count;
  const to = inside ? clampIndex(mask.left + width - left, count) : count;
  for (let index = 0; index < from; index++) weights[index] = (weights[index] ?? 0) * outside;
  const start = (row - mask.top) * width + left - mask.left;
  for (let index = from; index < to; index++) {
    weights[index] = (weights[index] ?? 0) * (values[start + index] ?? 0);
  }
  for (let index = to; index < count; index++) weights[index] = (weights[index] ?? 0) * outside;
}

function clampIndex(index: number, count: number): number {
  return Math.max(0, Math.min(count, index));
}
