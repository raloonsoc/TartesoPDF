import type { Samples } from './jpx-tile-component.ts';

const RED_FROM_V = 1.402;
const GREEN_FROM_U = 0.34413;
const GREEN_FROM_V = 0.71414;
const BLUE_FROM_U = 1.772;

export function inverseColorTransform(buffers: readonly Samples[]): void {
  const [first, second, third] = buffers;
  if (first === undefined || second === undefined || third === undefined) return;
  if (first instanceof Int32Array) {
    for (let index = 0; index < first.length; index++) {
      const u = second[index] ?? 0;
      const v = third[index] ?? 0;
      const green = (first[index] ?? 0) - ((u + v) >> 2);
      first[index] = v + green;
      second[index] = green;
      third[index] = u + green;
    }
    return;
  }
  for (let index = 0; index < first.length; index++) {
    const luma = first[index] ?? 0;
    const u = second[index] ?? 0;
    const v = third[index] ?? 0;
    first[index] = luma + RED_FROM_V * v;
    second[index] = luma - GREEN_FROM_U * u - GREEN_FROM_V * v;
    third[index] = luma + BLUE_FROM_U * u;
  }
}
