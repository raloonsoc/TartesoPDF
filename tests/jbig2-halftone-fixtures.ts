import { encodeMmr } from './jbig2-coders.ts';
import type { Rows } from './jbig2-fixtures.ts';
import { u16, u32 } from './jbig2-segments.ts';

const CELL = 8;

export function patternData(patterns: readonly Rows[]): number[] {
  const collective = Array.from({ length: CELL }, (_, y) =>
    patterns.flatMap((pattern) => pattern[y] ?? []),
  );
  return [1, CELL, CELL, ...u32(patterns.length - 1), ...encodeMmr(collective, false)];
}

export function halftoneData(grid: {
  readonly width: number;
  readonly height: number;
  readonly patterns: number;
  readonly value: (column: number) => number;
}): number[] {
  const columns = grid.width / CELL;
  const bits = Math.ceil(Math.log2(grid.patterns));
  const planes: number[] = [];
  for (let bit = bits - 1; bit >= 0; bit--) {
    const plane = [Array.from({ length: columns }, (_, column) => (grid.value(column) >> bit) & 1)];
    planes.push(...encodeMmr(plane));
  }
  return [
    ...u32(grid.width),
    ...u32(grid.height),
    ...u32(0),
    ...u32(0),
    0,
    1,
    ...u32(columns),
    ...u32(1),
    ...u32(0),
    ...u32(0),
    ...u16(CELL * 256),
    ...u16(0),
    ...planes,
  ];
}
