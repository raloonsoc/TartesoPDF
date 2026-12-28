import { describe, expect, test } from 'bun:test';

import { fillPath } from '../src/raster/fill.ts';
import { flattenPath } from '../src/raster/flatten.ts';
import { type Matrix, type Path, PathVerb } from '../src/raster/path.ts';
import { type StrokeStyle, strokePath } from '../src/raster/stroke.ts';
import { createSurface, type Color, type Surface } from '../src/raster/surface.ts';

const SIZE = 12;
const WHITE: Color = { red: 255, green: 255, blue: 255 };
const BLACK: Color = { red: 0, green: 0, blue: 0 };
const IDENTITY: Matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
const REPEATS = (1 << 21) + 16;
const SEGMENT_LIMIT = 1 << 23;

function polyline(repeats: number, corners: readonly (readonly [number, number])[]): Path {
  const [first, second, ...rest] = corners;
  const lines = repeats + rest.length;
  const verbs = new Uint8Array(lines + 1).fill(PathVerb.line);
  verbs[0] = PathVerb.move;
  const points = new Float64Array((lines + 1) * 2);
  points.set(first ?? [0, 0], 0);
  for (let index = 1; index <= repeats; index++) points.set(second ?? [0, 0], index * 2);
  for (const [index, corner] of rest.entries()) points.set(corner, (repeats + 1 + index) * 2);
  return { verbs, points };
}

function curves(count: number, offset: number): Path {
  const verbs = new Uint8Array(count + 1).fill(PathVerb.cubic);
  verbs[0] = PathVerb.move;
  const points = new Float64Array(2 + count * 6);
  points.set([offset, offset], 0);
  for (let index = 0; index < count; index++) {
    points.set([offset + 1e7, offset, offset, offset + 1e7, offset, offset], 2 + index * 6);
  }
  return { verbs, points };
}

function stroked(path: Path, dash: readonly number[], alpha?: number): Surface {
  const surface = createSurface(SIZE, SIZE, WHITE);
  const style: StrokeStyle = {
    width: 2,
    cap: 'square',
    join: 'miter',
    miterLimit: 10,
    dash: { lengths: dash, phase: 0 },
  };
  const matrix: Matrix = { ...IDENTITY, e: 2, f: 5 };
  const paint =
    alpha === undefined
      ? undefined
      : { opacity: alpha, blendMode: 'normal' as const, softMask: undefined, knockout: undefined };
  strokePath(surface, path, style, matrix, BLACK, undefined, paint);
  return surface;
}

describe('Trazos enormes', () => {
  const corners = [
    [0, 0],
    [3, 0],
    [8, 0],
    [8, 5],
    [0, 0],
  ] as const;

  for (const [name, dash, alpha] of [
    ['conservan la fase de los guiones', [2, 2], undefined],
    ['aplican el alfa una sola vez', [], 0.5],
    ['conservan las uniones y componen una vez los guiones translúcidos', [3, 1], 0.5],
  ] as const) {
    test(name, () => {
      const huge = stroked(polyline(REPEATS, corners), dash, alpha);
      const short = stroked(polyline(1, corners), dash, alpha);

      expect(Array.from(huge.pixels)).toEqual(Array.from(short.pixels));
    }, 30_000);
  }
});

describe('Curvas que se aplanan en demasiados segmentos', () => {
  test('el aplanado tiene un tope de segmentos', () => {
    const path = curves(20_000, 0);

    const [subpath] = flattenPath(path, 0.1);

    expect((subpath?.points.length ?? 0) / 2).toBeLessThanOrEqual(SEGMENT_LIMIT + 20_001);
  }, 30_000);

  test('rellenar y trazar miran el plazo mientras aplanan', () => {
    const outside = curves(64, -3e7);
    const failure = new Error('plazo');
    const charge = () => {
      throw failure;
    };
    const surface = createSurface(SIZE, SIZE, WHITE);

    expect(() =>
      fillPath(surface, outside, 'nonzero', BLACK, undefined, undefined, charge),
    ).toThrow(failure);
  });
});
