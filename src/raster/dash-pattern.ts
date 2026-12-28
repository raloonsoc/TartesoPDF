import type { StrokeStyle } from './stroke.ts';

export const FULL_INK = 255;

export type DashPattern = {
  readonly lengths: readonly number[];
  readonly total: number;
  readonly startIndex: number;
  readonly startRemaining: number;
  readonly onCount: number;
};

type DashState = {
  readonly index: number;
  readonly remaining: number;
};

export function preparePattern(lengths: readonly number[], phase: number): DashPattern | undefined {
  if (lengths.length === 0 || !Number.isFinite(phase)) return undefined;
  if (lengths.some((length) => !Number.isFinite(length) || length < 0)) return undefined;
  const repeated = lengths.length % 2 === 1 ? [...lengths, ...lengths] : [...lengths];
  let total = 0;
  for (const length of repeated) total += length;
  if (!Number.isFinite(total) || !(total > 0)) return undefined;

  let offset = phase % total;
  if (offset < 0) offset += total;
  let startIndex = 0;
  let startRemaining = repeated[0] ?? 0;
  while (offset > 0) {
    if (startRemaining > offset) {
      startRemaining -= offset;
      break;
    }
    offset -= startRemaining;
    startIndex = (startIndex + 1) % repeated.length;
    startRemaining = repeated[startIndex] ?? 0;
  }
  return {
    lengths: repeated,
    total,
    startIndex,
    startRemaining,
    onCount: repeated.length / 2,
  };
}

export function countDashes(length: number, pattern: DashPattern): number {
  const { lengths, total, onCount, startIndex, startRemaining } = pattern;
  let dashes = Math.floor(length / total) * onCount;
  let left = length % total;
  let index = startIndex;
  let remaining = startRemaining;
  for (let step = 0; step <= lengths.length && left > 0; step++) {
    if (index % 2 === 0) dashes++;
    left -= remaining;
    index = (index + 1) % lengths.length;
    remaining = lengths[index] ?? 0;
  }
  return dashes;
}

export function skipLength(
  { lengths, total }: DashPattern,
  startIndex: number,
  startRemaining: number,
  length: number,
): DashState {
  let left = length % total;
  let index = startIndex;
  let remaining = startRemaining;
  for (let step = 0; step <= lengths.length && left >= remaining; step++) {
    left -= remaining;
    index = (index + 1) % lengths.length;
    remaining = lengths[index] ?? 0;
  }
  return { index, remaining: remaining - left };
}

export function inkLevel(
  { lengths, total }: DashPattern,
  cap: StrokeStyle['cap'],
  width: number,
): number {
  let ink = 0;
  for (let index = 0; index + 1 < lengths.length; index += 2) {
    ink += (lengths[index] ?? 0) + capInk(lengths[index + 1] ?? 0, cap, width);
  }
  return Math.round(Math.min(1, ink / total) * FULL_INK);
}

function capInk(gap: number, cap: StrokeStyle['cap'], width: number): number {
  if (cap === 'butt' || gap === 0) return 0;
  if (cap === 'square') return Math.min(gap, width);
  if (gap >= width) return (Math.PI / 4) * width;
  const radius = width / 2;
  const halfGap = gap / 2;
  const height = Math.sqrt(radius * radius - halfGap * halfGap);
  return (gap * height + 2 * radius * radius * Math.asin(halfGap / radius)) / width;
}
