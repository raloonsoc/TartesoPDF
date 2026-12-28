import type { StrokeStyle } from './stroke.ts';

export type DashPattern = {
  readonly lengths: readonly number[];
  readonly ends: Float64Array;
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
  const ends = new Float64Array(repeated.length);
  let total = 0;
  for (let index = 0; index < repeated.length; index++) {
    total += repeated[index] ?? 0;
    ends[index] = total;
  }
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
    ends,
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
  { lengths, ends, total }: DashPattern,
  index: number,
  remaining: number,
  length: number,
): DashState {
  const position = ((ends[index] ?? 0) - remaining + (length % total)) % total;
  const found = firstEnding(ends, position || total, true);
  const end = ends[found] ?? 0;
  if (end === (position || total) && (lengths[found] ?? 0) > 0) {
    const next = (found + 1) % lengths.length;
    return { index: next, remaining: lengths[next] ?? 0 };
  }
  return { index: found, remaining: (lengths[found] ?? 0) === 0 ? 0 : end - position };
}

export function inkBefore({ ends, total }: DashPattern, index: number, remaining: number): boolean {
  const position = ((ends[index] ?? 0) - remaining) % total;
  return firstEnding(ends, position || total, true) % 2 === 0;
}

export function inkAfter({ ends, total }: DashPattern, index: number, remaining: number): boolean {
  const position = ((ends[index] ?? 0) - remaining) % total;
  return firstEnding(ends, position, false) % 2 === 0;
}

function firstEnding(ends: Float64Array, position: number, inclusive: boolean): number {
  let low = 0;
  let high = ends.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    const end = ends[middle] ?? 0;
    if (end > position || (inclusive && end === position)) high = middle;
    else low = middle + 1;
  }
  return low;
}

export function inkFraction(
  { lengths, total }: DashPattern,
  cap: StrokeStyle['cap'],
  width: number,
): number {
  let ink = 0;
  for (let index = 0; index + 1 < lengths.length; index += 2) {
    ink += (lengths[index] ?? 0) + capInk(lengths[index + 1] ?? 0, cap, width);
  }
  return Math.min(1, ink / total);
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
