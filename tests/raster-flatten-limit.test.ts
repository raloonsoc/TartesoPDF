import { describe, expect, test } from 'bun:test';

import { fillPath } from '../src/raster/fill.ts';
import { flattenPath } from '../src/raster/flatten.ts';
import { type Path, PathVerb } from '../src/raster/path.ts';
import { createSurface, type Color } from '../src/raster/surface.ts';

const SIZE = 12;
const WHITE: Color = { red: 255, green: 255, blue: 255 };
const BLACK: Color = { red: 0, green: 0, blue: 0 };
const SEGMENT_LIMIT = 1 << 23;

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
