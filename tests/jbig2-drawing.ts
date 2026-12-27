import { expect } from 'bun:test';
import { decodeJbig2 } from '../src/images/jbig2.ts';
import { noiseRows, packRows } from './ccitt-fixtures.ts';
import type { Rows } from './jbig2-fixtures.ts';

export const WIDTH = 137;
export const HEIGHT = 64;
export const DRAWING: Rows = noiseRows(WIDTH, HEIGHT);

export function expectDrawing(
  data: Uint8Array,
  globals?: Uint8Array,
  drawing: Rows = DRAWING,
): void {
  const width = drawing[0]?.length ?? 0;
  const result = decodeJbig2(data, globals, width, drawing.length);
  expect(result.problem).toBeUndefined();
  expect([...result.bitmap.data]).toEqual([...packRows(drawing, width)]);
}
