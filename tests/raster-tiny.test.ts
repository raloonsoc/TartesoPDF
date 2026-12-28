import { expect, test } from 'bun:test';
import { fillPath, type FillRule } from '../src/raster/fill.ts';
import { PathVerb, transformPath, type Matrix, type Path } from '../src/raster/path.ts';
import { strokePath, type StrokeStyle } from '../src/raster/stroke.ts';
import { createSurface, type Color, type Surface } from '../src/raster/surface.ts';
import { fillTiny, strokeTiny } from '../src/raster/tiny.ts';

const SIZE = 8;
const WHITE: Color = { red: 255, green: 255, blue: 255 };
const INK: Color = { red: 30, green: 90, blue: 200 };
const ROUNDS = 4000;
const IDENTITY: Matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

function sequence(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function path(verbs: number[], points: number[]): Path {
  return { verbs: Uint8Array.from(verbs), points: Float64Array.from(points) };
}

function randomMatrix(random: () => number): Matrix {
  const turn = random() < 0.5 ? 0 : random() * Math.PI * 2;
  const scale = 0.005 + random() * 0.01;
  return {
    a: Math.cos(turn) * scale,
    b: Math.sin(turn) * scale,
    c: -Math.sin(turn) * scale,
    d: Math.cos(turn) * scale * (random() < 0.5 ? -1 : 1),
    e: random() * SIZE,
    f: random() * SIZE,
  };
}

function greatestDifference(first: Surface, second: Surface): number {
  let greatest = 0;
  for (let index = 0; index < first.pixels.length; index++) {
    greatest = Math.max(
      greatest,
      Math.abs((first.pixels[index] ?? 0) - (second.pixels[index] ?? 0)),
    );
  }
  return greatest;
}

const STROKE_SHAPES: readonly Path[] = [
  path([PathVerb.move, PathVerb.line], [0, 0, 0, 0]),
  path([PathVerb.move, PathVerb.line], [0, 0, 1, 0]),
  path([PathVerb.move, PathVerb.line], [0, 0, 17, -23]),
];

const FILL_SHAPES: readonly Path[] = [
  path(
    [PathVerb.move, PathVerb.line, PathVerb.line, PathVerb.line, PathVerb.close],
    [0, 0, 34, 0, 34, 34, 0, 34],
  ),
  path(
    [PathVerb.move, PathVerb.line, PathVerb.line, PathVerb.line],
    [0, 0, -34, 0, -20, 30, 0, 34],
  ),
  path([PathVerb.move, PathVerb.line, PathVerb.line], [0, 0, 40, 5, 10, 33]),
];

for (const cap of ['butt', 'round', 'square'] as const) {
  test(`un trazo diminuto con remate ${cap} pinta lo mismo que el camino general`, () => {
    const random = sequence(cap.length);
    const general = createSurface(SIZE, SIZE, WHITE);
    const tiny = createSurface(SIZE, SIZE, WHITE);
    let taken = 0;
    for (let round = 0; round < ROUNDS; round++) {
      const shape = STROKE_SHAPES[round % STROKE_SHAPES.length] ?? path([], []);
      const style: StrokeStyle = {
        width: random() < 0.05 ? 0 : 5 + random() * 40,
        cap,
        join: 'miter',
        miterLimit: 10,
        dash: { lengths: [], phase: 0 },
      };
      const matrix = randomMatrix(random);
      if (!strokeTiny(tiny, shape, style, matrix, INK)) continue;
      taken++;
      strokePath(general, shape, style, matrix, INK);
      expect(greatestDifference(general, tiny)).toBe(0);
      if (round % 16 === 0) {
        general.pixels.fill(255);
        tiny.pixels.fill(255);
      }
    }
    expect(taken).toBeGreaterThan(ROUNDS / 2);
  });
}

for (const rule of ['nonzero', 'even-odd'] as const satisfies readonly FillRule[]) {
  test(`un relleno diminuto ${rule} pinta lo mismo que el camino general`, () => {
    const random = sequence(rule.length);
    const general = createSurface(SIZE, SIZE, WHITE);
    const tiny = createSurface(SIZE, SIZE, WHITE);
    let taken = 0;
    for (let round = 0; round < ROUNDS; round++) {
      const shape = FILL_SHAPES[round % FILL_SHAPES.length] ?? path([], []);
      const matrix = randomMatrix(random);
      if (!fillTiny(tiny, shape, matrix, INK)) continue;
      taken++;
      fillPath(general, transformPath(shape, matrix), rule, INK);
      expect(greatestDifference(general, tiny)).toBe(0);
      if (round % 16 === 0) {
        general.pixels.fill(255);
        tiny.pixels.fill(255);
      }
    }
    expect(taken).toBeGreaterThan(ROUNDS / 2);
  });
}

test('deja al camino general las formas mayores que un píxel, cóncavas o enrevesadas', () => {
  const surface = createSurface(SIZE, SIZE, WHITE);
  const large = path([PathVerb.move, PathVerb.line, PathVerb.line], [0, 0, 3, 0, 3, 3]);
  const bowtie = path(
    [PathVerb.move, PathVerb.line, PathVerb.line, PathVerb.line],
    [1, 1, 1.5, 1.5, 1.5, 1, 1, 1.5],
  );
  const curve = path([PathVerb.move, PathVerb.cubic], [1, 1, 1.2, 1, 1.4, 1.2, 1.4, 1.4]);
  const broken = path([PathVerb.move, PathVerb.line, PathVerb.line], [1, 1, Number.NaN, 1, 1, 1.5]);

  for (const shape of [large, bowtie, curve, broken]) {
    expect(fillTiny(surface, shape, IDENTITY, INK)).toBe(false);
  }
});
