import { expect, test } from 'bun:test';

import { type Matrix, type Path, PathVerb } from '../src/raster/path.ts';
import { strokePath } from '../src/raster/stroke.ts';
import { type Color, createSurface, type Surface } from '../src/raster/surface.ts';
import { fillTiny } from '../src/raster/tiny.ts';

const SIDE = 48;
const FOREIGN_ROW = 20;
const WHITE: Color = { red: 255, green: 255, blue: 255 };
const BLACK: Color = { red: 0, green: 0, blue: 0 };
const IDENTITY: Matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

function striped(): Surface {
  return { ...createSurface(SIDE, SIDE, WHITE), stripes: { index: 0, count: 2, offset: 0 } };
}

function paintedRows(surface: Surface): boolean[] {
  return [4, FOREIGN_ROW, 36].map((row) => surface.pixels[(row * SIDE + 5) * 4] !== 255);
}

test('las formas diminutas solo escriben en las franjas propias', () => {
  const surface = striped();

  for (const row of [4, FOREIGN_ROW, 36]) {
    const square: Path = {
      verbs: Uint8Array.of(PathVerb.move, PathVerb.line, PathVerb.line, PathVerb.line, 4),
      points: Float64Array.of(5, row, 6, row, 6, row + 1, 5, row + 1),
    };
    expect(fillTiny(surface, square, IDENTITY, BLACK)).toBe(true);
  }

  expect(paintedRows(surface)).toEqual([true, false, true]);
});

test('un trazo enorme solo escribe en las franjas propias', () => {
  const repeats = (1 << 21) + 16;
  const verbs = new Uint8Array(repeats + 2).fill(PathVerb.line);
  verbs[0] = PathVerb.move;
  const points = new Float64Array(verbs.length * 2);
  for (let index = 0; index < verbs.length; index++) points.set([5.5, 0], index * 2);
  points.set([5.5, SIDE], (verbs.length - 1) * 2);
  const surface = striped();

  strokePath(
    surface,
    { verbs, points },
    { width: 3, cap: 'butt', join: 'miter', miterLimit: 10, dash: { lengths: [], phase: 0 } },
    IDENTITY,
    BLACK,
  );

  expect(paintedRows(surface)).toEqual([true, false, true]);
}, 30_000);
