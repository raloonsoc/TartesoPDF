import { describe, expect, test } from 'bun:test';
import { type Path, PathVerb } from '../src/raster/path.ts';
import { type StrokeStyle, strokePath } from '../src/raster/stroke.ts';
import { createSurface, type Surface } from '../src/raster/surface.ts';

const WHITE = { red: 255, green: 255, blue: 255 };
const BLACK = { red: 0, green: 0, blue: 0 };
const IDENTITY = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
const SIDE = 24;
const SAMPLES = 16;

type Point = readonly [number, number];

const ORIGIN: Point = [0, 0];

function pathOf(points: readonly Point[], closed: boolean): Path {
  const lines = points.slice(1).map(() => PathVerb.line);
  return {
    verbs: Uint8Array.from([PathVerb.move, ...lines, ...(closed ? [PathVerb.close] : [])]),
    points: Float64Array.from(points.flat()),
  };
}

function styleOf(style: Partial<StrokeStyle>): StrokeStyle {
  return {
    width: 1,
    cap: 'butt',
    join: 'miter',
    miterLimit: 10,
    dash: { lengths: [], phase: 0 },
    ...style,
  };
}

function strokeOn(points: readonly Point[], closed: boolean, style: StrokeStyle): Surface {
  const surface = createSurface(SIDE, SIDE, WHITE);
  strokePath(surface, pathOf(points, closed), style, IDENTITY, BLACK);
  return surface;
}

function randomSource(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) / 2 ** 24;
  };
}

function wander(random: () => number, count: number, step: number): Point[] {
  const inside = (value: number): number => Math.min(SIDE - 5, Math.max(5, value));
  const points: Point[] = [[5 + random() * 14, 5 + random() * 14]];
  while (points.length < count) {
    const [x, y] = points[points.length - 1] ?? [0, 0];
    points.push([inside(x + (random() - 0.5) * step), inside(y + (random() - 0.5) * step)]);
  }
  return points;
}

function isNear(x: number, y: number, from: Point, to: Point, radius: number): boolean {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const length = dx * dx + dy * dy;
  const along = length === 0 ? 0 : ((x - from[0]) * dx + (y - from[1]) * dy) / length;
  const nearest = Math.min(1, Math.max(0, along));
  return Math.hypot(x - from[0] - nearest * dx, y - from[1] - nearest * dy) <= radius;
}

function roundStroke(points: readonly Point[], closed: boolean, radius: number): number[] {
  const ends = closed ? [...points.slice(1), points[0] ?? [0, 0]] : points.slice(1);
  return Array.from({ length: SIDE * SIDE }, (_, index) => {
    let inked = 0;
    for (let sample = 0; sample < SAMPLES * SAMPLES; sample++) {
      const x = (index % SIDE) + ((sample % SAMPLES) + 0.5) / SAMPLES;
      const y = Math.floor(index / SIDE) + (Math.floor(sample / SAMPLES) + 0.5) / SAMPLES;
      if (ends.some((end, start) => isNear(x, y, points[start] ?? end, end as Point, radius))) {
        inked += 1;
      }
    }
    return 255 * (1 - inked / (SAMPLES * SAMPLES));
  });
}

function furthest(surface: Surface, expected: readonly number[]): number {
  return Math.max(
    ...expected.map((value, index) => Math.abs((surface.pixels[index * 4] ?? 0) - value)),
  );
}

describe('contorno soldado de un trazo', () => {
  test.each([
    ['abierto y de tramos largos', false, 6, 26, 3],
    ['cerrado y de tramos largos', true, 6, 26, 3],
    ['abierto y más ancho que sus tramos', false, 14, 3, 4],
    ['cerrado y más ancho que sus tramos', true, 14, 3, 4],
  ])('%s: pinta todo lo que toca una pluma redonda', (_name, closed, count, step, width) => {
    const random = randomSource(count + step + (closed ? 1 : 0));
    for (let round = 0; round < 12; round++) {
      const points = wander(random, count, step);
      const surface = strokeOn(points, closed, styleOf({ width, cap: 'round', join: 'round' }));
      expect(furthest(surface, roundStroke(points, closed, width / 2))).toBeLessThan(14);
    }
  });

  test.each(['miter', 'bevel'] as const)(
    'con unión %s, ir y volver por la misma línea pinta lo mismo que ir',
    (join) => {
      const random = randomSource(9);
      for (let round = 0; round < 60; round++) {
        const line = wander(random, 2, 26);
        const once = strokeOn(line, false, styleOf({ width: 2.5, join }));
        const twice = strokeOn(line, true, styleOf({ width: 2.5, join }));
        expect(twice.pixels).toEqual(once.pixels);
      }
    },
  );

  test('con guiones, dar la vuelta sobre la misma línea no pinta lejos de ella', () => {
    const random = randomSource(3);
    for (let round = 0; round < 400; round++) {
      const line = wander(random, 2, 26);
      const [from = ORIGIN, to = ORIGIN] = line;
      const dash = { lengths: [1 + random() * 8, 1 + random() * 4], phase: 0 };
      const surface = strokeOn(line, true, styleOf({ width: 2, dash }));
      const far = Array.from({ length: SIDE * SIDE }, (_, index) => index).filter(
        (index) => !isNear((index % SIDE) + 0.5, Math.floor(index / SIDE) + 0.5, from, to, 2.5),
      );
      expect(far.every((index) => surface.pixels[index * 4] === 255)).toBe(true);
    }
  });

  test('dos tramos en la misma recta pintan lo mismo que uno', () => {
    const style = styleOf({ width: 3, cap: 'square' });
    const split = strokeOn(
      [
        [6, 7],
        [10, 10],
        [18, 16],
      ],
      false,
      style,
    );
    const whole = strokeOn(
      [
        [6, 7],
        [18, 16],
      ],
      false,
      style,
    );
    expect(split.pixels).toEqual(whole.pixels);
  });
});
