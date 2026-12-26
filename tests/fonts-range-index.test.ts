import { describe, expect, test } from 'bun:test';
import {
  buildRangeIndex,
  lookupRangeIndex,
  overlapsRangeIndex,
  type OrderedRange,
} from '../src/fonts/range-index.ts';

function bruteLookup<T extends OrderedRange>(ranges: readonly T[], value: number): T | undefined {
  let best: T | undefined;
  for (const range of ranges) {
    if (value < range.start || value > range.end) continue;
    if (best === undefined || range.order > best.order) best = range;
  }
  return best;
}

describe('Índice de intervalos', () => {
  test('coincide con la fuerza bruta en rangos solapados con cualquier orden', () => {
    const ranges: OrderedRange[] = [];
    let seed = 123456789;
    const next = (): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed;
    };
    for (let order = 0; order < 300; order++) {
      const start = next() % 200;
      const end = start + (next() % 60);
      ranges.push({ start, end, order });
    }
    const index = buildRangeIndex(ranges);
    for (let value = -5; value <= 280; value++) {
      expect(lookupRangeIndex(index, value)).toBe(bruteLookup(ranges, value));
    }
    for (let query = 0; query < 80; query++) {
      const low = (next() % 260) - 5;
      const high = low + (next() % 50);
      const expected = ranges.some(
        (range) => range.start <= high && range.end >= low && low <= high,
      );
      expect(overlapsRangeIndex(index, low, high)).toBe(expected);
    }
    const segments = index.segments;
    for (let position = 1; position < segments.length; position++) {
      const previous = segments[position - 1];
      const current = segments[position];
      if (previous !== undefined && current !== undefined) {
        expect(previous.end).toBeLessThan(current.start);
      }
    }
    expect(segments.length).toBeLessThanOrEqual(ranges.length * 2);
  });

  test('un índice vacío no encuentra nada y varios rangos enormes se resuelven sin expandirse', () => {
    const empty = buildRangeIndex([]);
    expect(lookupRangeIndex(empty, 0)).toBeUndefined();
    expect(overlapsRangeIndex(empty, 0, 100)).toBe(false);
    const huge = buildRangeIndex([
      { start: 0, end: 0xffffffff, order: 0 },
      { start: 0x10000000, end: 0x1fffffff, order: 1 },
      { start: 0x18000000, end: 0x18000010, order: 2 },
    ]);
    expect(huge.segments.length).toBeLessThanOrEqual(6);
    expect(lookupRangeIndex(huge, 0)?.order).toBe(0);
    expect(lookupRangeIndex(huge, 0x10000000)?.order).toBe(1);
    expect(lookupRangeIndex(huge, 0x18000005)?.order).toBe(2);
    expect(lookupRangeIndex(huge, 0x18000011)?.order).toBe(1);
    expect(lookupRangeIndex(huge, 0x20000000)?.order).toBe(0);
    expect(overlapsRangeIndex(huge, 0x18000000, 0x18000000)).toBe(true);
  });
});
