import { expect, test } from 'bun:test';
import { PathVerb, type Matrix, type Path, transformPath } from '../src/raster/path.ts';
import { fillSpeck } from '../src/raster/speck.ts';
import type { StrokeStyle } from '../src/raster/stroke.ts';
import {
  createPageSurface,
  createSurface,
  type Color,
  type Surface,
} from '../src/raster/surface.ts';
import { strokeThin, THIN_PATH_VERBS } from '../src/raster/thin-stroke.ts';
import { fillPath } from '../src/raster/fill.ts';

const SIZE = 16;
const WHITE: Color = { red: 255, green: 255, blue: 255 };
const BLACK: Color = { red: 0, green: 0, blue: 0 };
const IDENTITY: Matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
function createWhitePage(width: number, height: number): Surface {
  const page = createPageSurface(width, height);
  page.pixels.fill(255);
  return page;
}

const STYLE: StrokeStyle = {
  width: 1 / 32,
  cap: 'butt',
  join: 'miter',
  miterLimit: 10,
  dash: { lengths: [], phase: 0 },
};

function path(verbs: number[], points: number[]): Path {
  return { verbs: Uint8Array.from(verbs), points: Float64Array.from(points) };
}

function repeated(times: number, x0: number, y0: number, x1: number, y1: number): Path {
  const verbs: number[] = [];
  const points: number[] = [];
  for (let index = 0; index < times; index++) {
    verbs.push(PathVerb.move, PathVerb.line);
    points.push(x0, y0, x1, y1);
  }
  return path(verbs, points);
}

function ink(surface: Surface, column: number, row: number): number {
  return 255 - (surface.pixels[(row * surface.width + column) * 4] ?? 0);
}

test('un trazo finísimo suma sus tramos y se reparte entre las filas que toca', () => {
  const surface = createSurface(SIZE, SIZE, WHITE);
  const times = 60_000;
  const width = 1 / 81_920;
  const shape = repeated(times, 2, 6, 10, 6);

  expect(strokeThin(surface, shape, { ...STYLE, width }, IDENTITY, BLACK)).toBe(true);
  const expected = Math.round(times * (width / 2) * 255);
  expect(ink(surface, 5, 5)).toBe(expected);
  expect(ink(surface, 5, 6)).toBe(expected);
  expect(ink(surface, 1, 5)).toBe(0);
  expect(ink(surface, 10, 5)).toBe(0);
  expect(ink(surface, 5, 7)).toBe(0);
});

test('un trazo grueso, discontinuo, curvo o corto va por el camino general', () => {
  const surface = createSurface(SIZE, SIZE, WHITE);
  const long = repeated(THIN_PATH_VERBS, 2, 6, 10, 6);
  const curve = path(
    [PathVerb.move, ...new Array<number>(THIN_PATH_VERBS).fill(PathVerb.cubic)],
    new Array<number>(THIN_PATH_VERBS * 6 + 2).fill(1),
  );

  expect(strokeThin(surface, long, { ...STYLE, width: 1 }, IDENTITY, BLACK)).toBe(false);
  expect(
    strokeThin(surface, long, { ...STYLE, dash: { lengths: [1], phase: 0 } }, IDENTITY, BLACK),
  ).toBe(false);
  expect(strokeThin(surface, curve, STYLE, IDENTITY, BLACK)).toBe(false);
  expect(strokeThin(surface, repeated(2, 2, 6, 10, 6), STYLE, IDENTITY, BLACK)).toBe(false);
  expect(surface.pixels.every((value) => value === 255)).toBe(true);
});

test('una mancha menor que un píxel deja tanta tinta como su área', () => {
  const surface = createWhitePage(SIZE, SIZE);
  const square = path(
    [PathVerb.move, PathVerb.line, PathVerb.line, PathVerb.line, PathVerb.close],
    [0, 0, 1, 0, 1, 1, 0, 1],
  );
  const scale: Matrix = { a: 0.5, b: 0, c: 0, d: 0.5, e: 3.25, f: 3.25 };

  expect(fillSpeck(surface, square, scale, BLACK)).toBe(true);
  expect(ink(surface, 3, 3)).toBe(Math.round(0.25 * 255));
});

test('la mancha descuenta los huecos y sigue las curvas', () => {
  const surface = createWhitePage(SIZE, SIZE);
  const ring = path(
    [
      PathVerb.move,
      PathVerb.line,
      PathVerb.line,
      PathVerb.line,
      PathVerb.close,
      PathVerb.move,
      PathVerb.line,
      PathVerb.line,
      PathVerb.line,
      PathVerb.close,
    ],
    [0, 0, 1, 0, 1, 1, 0, 1, 0.25, 0.25, 0.25, 0.75, 0.75, 0.75, 0.75, 0.25],
  );
  const parabola = path([PathVerb.move, PathVerb.quadratic, PathVerb.close], [0, 0, 0.5, 1, 1, 0]);

  expect(fillSpeck(surface, ring, { ...IDENTITY, e: 2, f: 2 }, BLACK)).toBe(true);
  expect(fillSpeck(surface, parabola, { ...IDENTITY, e: 6, f: 6 }, BLACK)).toBe(true);
  expect(ink(surface, 2, 2)).toBe(Math.round(0.75 * 255));
  expect(ink(surface, 6, 6)).toBe(Math.round((1 / 3) * 255));
});

test('una mancha a caballo entre píxeles reparte su área y una mayor que un píxel no es mancha', () => {
  const surface = createWhitePage(SIZE, SIZE);
  const square = path(
    [PathVerb.move, PathVerb.line, PathVerb.line, PathVerb.line, PathVerb.close],
    [0, 0, 1, 0, 1, 1, 0, 1],
  );

  expect(fillSpeck(surface, square, { ...IDENTITY, e: 3.5, f: 3.5 }, BLACK)).toBe(true);
  for (const [column, row] of [
    [3, 3],
    [4, 3],
    [3, 4],
    [4, 4],
  ] as const) {
    expect(ink(surface, column, row)).toBe(Math.round(0.25 * 255));
  }
  expect(fillSpeck(surface, square, { ...IDENTITY, a: 2, e: 8, f: 8 }, BLACK)).toBe(false);
});

function rectangle(x0: number, y0: number, x1: number, y1: number, clockwise = false): number[] {
  return clockwise ? [x0, y0, x0, y1, x1, y1, x1, y0] : [x0, y0, x1, y0, x1, y1, x0, y1];
}

function polygons(...corners: number[][]): Path {
  const verbs = corners.flatMap(() => [
    PathVerb.move,
    PathVerb.line,
    PathVerb.line,
    PathVerb.line,
    PathVerb.close,
  ]);
  return path(verbs, corners.flat());
}

test('la mancha nunca pinta distinto del camino general por la orientación o los solapes', () => {
  const shapes = [
    polygons(rectangle(0, 0, 0.5, 1), rectangle(0.5, 0, 1, 1, true)),
    polygons(rectangle(0, 0, 0.75, 1), rectangle(0.25, 0, 1, 1)),
    polygons(rectangle(0, 0, 0.75, 1), rectangle(0.25, 0, 1, 1, true)),
    polygons(rectangle(0, 0, 1, 1), rectangle(0.25, 0.25, 0.75, 0.75)),
    polygons(rectangle(0, 0, 1, 1), rectangle(0.25, 0.25, 0.75, 0.75, true)),
    polygons(rectangle(0, 0, 1, 1), rectangle(0, 0, 1, 1)),
    polygons(rectangle(0, 0, 1, 1), rectangle(0, 0, 0.5, 1, true)),
    polygons([0, 0, 1, 1, 1, 0, 0, 1]),
    polygons([0, 0, 1, 0, 0, 1, 0.75, 0.75]),
  ];
  const matrix: Matrix = { ...IDENTITY, e: 3, f: 3 };

  for (const [index, shape] of shapes.entries()) {
    const speck = createWhitePage(SIZE, SIZE);
    const general = createWhitePage(SIZE, SIZE);
    fillPath(general, transformPath(shape, matrix), 'nonzero', BLACK);
    if (!fillSpeck(speck, shape, matrix, BLACK)) continue;
    expect([index, ink(speck, 3, 3)]).toEqual([index, ink(general, 3, 3)]);
  }
});

test('la mancha sigue aceptando huecos y piezas separadas', () => {
  const surface = createWhitePage(SIZE, SIZE);
  const separate = polygons(rectangle(0, 0, 0.25, 1), rectangle(0.5, 0, 1, 1, true));
  const holed = polygons(rectangle(0, 0, 1, 1), rectangle(0.25, 0.25, 0.75, 0.75, true));

  expect(fillSpeck(surface, separate, { ...IDENTITY, e: 2, f: 2 }, BLACK)).toBe(true);
  expect(fillSpeck(surface, holed, { ...IDENTITY, e: 5, f: 5 }, BLACK)).toBe(true);
});

test('la mancha no acepta contornos que se cruzan sin que lo delaten sus vértices', () => {
  const plus = [rectangle(0, 0.01, 1, 0.49), rectangle(0.01, 0, 0.49, 1)];
  const curved = path(
    [
      PathVerb.move,
      PathVerb.cubic,
      PathVerb.close,
      PathVerb.move,
      PathVerb.line,
      PathVerb.line,
      PathVerb.line,
      PathVerb.close,
    ],
    [0, 0, 0, 1, 1, 1, 1, 0, ...rectangle(0.08, 0.42, 0.11, 0.49)],
  );
  const loop = path([PathVerb.move, PathVerb.cubic, PathVerb.close], [0, 0, 1, 1, 0, 1, 1, 0]);
  const shapes = [
    polygons(...plus),
    polygons(rectangle(0, 0.01, 1, 0.49), rectangle(0.01, 0, 0.49, 1, true)),
    curved,
    loop,
  ];

  for (const [index, shape] of shapes.entries()) {
    const surface = createWhitePage(SIZE, SIZE);

    expect([index, fillSpeck(surface, shape, { ...IDENTITY, e: 3, f: 3 }, BLACK)]).toEqual([
      index,
      false,
    ]);
  }
});

function disc(radius: number, clockwise: boolean): number[] {
  const corners: readonly (readonly [number, number])[] = [
    [1, 1],
    [-1, 1],
    [-1, -1],
    [1, -1],
  ];
  const ring = clockwise ? [...corners].reverse() : corners;
  const at = (index: number): readonly [number, number] => ring[index % 4] ?? [0, 0];
  const middle = (index: number): number[] => [
    0.5 + ((at(index)[0] + at(index + 1)[0]) / 2) * radius,
    0.5 + ((at(index)[1] + at(index + 1)[1]) / 2) * radius,
  ];
  const curves = ring.flatMap((_corner, index) => [
    0.5 + at(index + 1)[0] * radius,
    0.5 + at(index + 1)[1] * radius,
    ...middle(index + 1),
  ]);
  return [...middle(0), ...curves];
}

test('la mancha acepta un anillo de curvas como el de una letra', () => {
  const ringVerbs = [
    PathVerb.move,
    PathVerb.quadratic,
    PathVerb.quadratic,
    PathVerb.quadratic,
    PathVerb.quadratic,
    PathVerb.close,
  ];
  const shape = path([...ringVerbs, ...ringVerbs], [...disc(0.5, false), ...disc(0.25, true)]);
  const surface = createWhitePage(SIZE, SIZE);

  expect(fillSpeck(surface, shape, { ...IDENTITY, e: 3, f: 3 }, BLACK)).toBe(true);
  expect(ink(surface, 3, 3)).toBeGreaterThan(Math.round(0.5 * 255));
  expect(ink(surface, 3, 3)).toBeLessThan(Math.round(0.75 * 255));
});

function expectSameInk(shape: Path, matrix: Matrix): void {
  const speck = createWhitePage(2, 2);
  const general = createWhitePage(2, 2);
  fillPath(general, transformPath(shape, matrix), 'nonzero', BLACK);

  expect(fillSpeck(speck, shape, matrix, BLACK)).toBe(true);
  expect([...speck.pixels]).toEqual([...general.pixels]);
}

test('una mancha que empieza con una curva cerrada sobre sí misma no desaparece', () => {
  const shape = path(
    [PathVerb.move, PathVerb.cubic, PathVerb.line, PathVerb.line, PathVerb.line, PathVerb.close],
    [0.6, 0.5, 0.6, 0.7, 0.8, 0.3, 0, 0.5, 0, 0.95, 0.95, 0.95, 0.95, 0.5],
  );
  const closed = path(
    [PathVerb.move, PathVerb.cubic, PathVerb.close],
    [0.5, 0.5, 0.9, 0.5, 0.5, 0.9, 0.5, 0.5],
  );

  for (const each of [shape, closed]) {
    const speck = createWhitePage(2, 2);
    const general = createWhitePage(2, 2);
    fillPath(general, each, 'nonzero', BLACK);
    if (!fillSpeck(speck, each, IDENTITY, BLACK)) continue;
    expect(ink(general, 0, 0)).toBeGreaterThan(0);
    expect(Math.abs(ink(speck, 0, 0) - ink(general, 0, 0))).toBeLessThanOrEqual(1);
  }
});

test('un contorno sin área no mueve la tinta de la mancha', () => {
  const verbs = [PathVerb.move, PathVerb.line, PathVerb.line, PathVerb.line, PathVerb.close];
  const shape = path(
    [...verbs, PathVerb.move, PathVerb.line],
    [...rectangle(0.1, 0.1, 0.4, 0.4), 0.95, 0.95, 0.98, 0.98],
  );

  expectSameInk(shape, { ...IDENTITY, e: 0.5, f: 0.5 });
  expectSameInk(path([PathVerb.move, PathVerb.line], [0.1, 0.1, 0.4, 0.4]), IDENTITY);
});

test('la mancha no acepta una curva que hace un bucle dentro de una de sus mitades', () => {
  for (const [endX, endY] of [
    [0.5, 0.91],
    [-0.5, 0.2],
  ] as const) {
    const corners = [0, 0, 0, 1, 1, 1, endX, endY];
    const extended = extendCubic(corners);
    const shape = path(
      [PathVerb.move, PathVerb.cubic, PathVerb.line, PathVerb.line, PathVerb.close],
      [...extended, 9, 9, 9, -9].map((value) => value / 40),
    );

    expect(fillSpeck(createWhitePage(2, 2), shape, IDENTITY, BLACK)).toBe(false);
  }
});

function extendCubic(corners: readonly number[]): number[] {
  const at = (index: number, axis: number): number => corners[index * 2 + axis] ?? 0;
  const mix = (first: number, second: number): number => 2 * second - first;
  return [0, 1, 2, 3].flatMap((order) =>
    [0, 1].map((axis) => {
      let row = [0, 1, 2, 3].map((index) => at(index, axis));
      for (let step = 0; step < order; step++) {
        row = row.slice(1).map((value, index) => mix(row[index] ?? 0, value));
      }
      return row[0] ?? 0;
    }),
  );
}

test.each([1, 0.25])(
  'una forma en L entre dos píxeles no reparte su tinta a partes iguales (escala %d)',
  (scale) => {
    const corners = [0.5, 0, 1.5, 0, 1.5, 0.125, 1, 0.125, 1, 1, 0.5, 1];
    const shape = path(
      [
        PathVerb.move,
        PathVerb.line,
        PathVerb.line,
        PathVerb.line,
        PathVerb.line,
        PathVerb.line,
        PathVerb.close,
      ],
      corners.map((value, index) => (index % 2 === 0 ? 1 + (value - 1) * scale : value * scale)),
    );
    const speck = createWhitePage(SIZE, SIZE);
    if (!fillSpeck(speck, shape, IDENTITY, BLACK)) fillPath(speck, shape, 'nonzero', BLACK);

    expect(Math.abs(ink(speck, 0, 0) - 0.5 * 255 * scale ** 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(ink(speck, 1, 0) - 0.0625 * 255 * scale ** 2)).toBeLessThanOrEqual(1);
  },
);
