import { describe, expect, test } from 'bun:test';
import { BLEND_MODES } from '../src/raster/blend.ts';
import { intersectPathClip } from '../src/raster/clip.ts';
import { type Clip, clipCoverageAt } from '../src/raster/clip-region.ts';
import { compositePixel, type PaintOptions } from '../src/raster/composite.ts';
import { compositeOverPaper } from '../src/raster/paper.ts';
import { rasterizeEdges } from '../src/raster/coverage.ts';
import { buildPathEdges } from '../src/raster/edges.ts';
import { fillPath, type FillRule } from '../src/raster/fill.ts';
import { type Path, PathVerb } from '../src/raster/path.ts';
import { type Color, createTransparentSurface, type Surface } from '../src/raster/surface.ts';

const CHANNELS = 4;
const MAX = 255;
const CASES = 600;

type Random = () => number;
type Point = readonly [number, number];

function seeded(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function between(random: Random, low: number, high: number): number {
  return low + Math.floor(random() * (high - low + 1));
}

function pick<T>(random: Random, values: readonly [T, ...T[]]): T {
  return values[Math.floor(random() * values.length)] ?? values[0];
}

function polygons(shapes: readonly (readonly Point[])[]): Path {
  const verbs: number[] = [];
  const points: number[] = [];
  for (const shape of shapes) {
    for (const [index, [x, y]] of shape.entries()) {
      verbs.push(index === 0 ? PathVerb.move : PathVerb.line);
      points.push(x, y);
    }
    verbs.push(PathVerb.close);
  }
  return { verbs: Uint8Array.from(verbs), points: Float64Array.from(points) };
}

function rectangle(left: number, top: number, right: number, bottom: number): Path {
  return polygons([
    [
      [left, top],
      [right, top],
      [right, bottom],
      [left, bottom],
    ],
  ]);
}

function randomCoordinate(random: Random, size: number): number {
  const value = random() * (size + 20) - 10;
  return random() < 0.4 ? Math.round(value) : value;
}

function randomPath(random: Random, width: number, height: number): Path {
  if (random() < 0.3) {
    return rectangle(
      randomCoordinate(random, width),
      randomCoordinate(random, height),
      randomCoordinate(random, width),
      randomCoordinate(random, height),
    );
  }
  const shapes: Point[][] = [];
  const count = between(random, 1, 3);
  for (let shape = 0; shape < count; shape++) {
    const corners = between(random, 3, 8);
    const points: Point[] = [];
    for (let corner = 0; corner < corners; corner++) {
      points.push([randomCoordinate(random, width), randomCoordinate(random, height)]);
    }
    shapes.push(points);
  }
  return polygons(shapes);
}

function randomClip(random: Random, width: number, height: number): Clip | undefined {
  const kind = random();
  if (kind < 0.3) return undefined;
  const size = { width, height };
  let clip = intersectPathClip(
    size,
    undefined,
    rectangle(between(random, -5, width / 2), between(random, -5, height / 2), width, height),
    'nonzero',
  ).clip;
  if (kind < 0.45) return clip;
  const layers = between(random, 1, 3);
  for (let layer = 0; layer < layers; layer++) {
    clip = intersectPathClip(size, clip, randomPath(random, width, height), 'even-odd').clip;
  }
  return clip;
}

function randomPaint(random: Random, pixels: number): PaintOptions | undefined {
  const kind = random();
  if (kind < 0.4) return undefined;
  const simple: PaintOptions = {
    opacity: 1,
    blendMode: 'normal',
    softMask: undefined,
    knockout: undefined,
  };
  if (kind < 0.5) return simple;
  if (kind < 0.65) return { ...simple, shape: new Uint8ClampedArray(pixels) };
  if (kind < 0.7) return { ...simple, coverageMask: new Uint8ClampedArray(pixels) };
  if (kind < 0.8) return { ...simple, opacity: random() };
  if (kind < 0.9)
    return { ...simple, blendMode: pick(random, ['multiply', 'screen', ...BLEND_MODES]) };
  return { ...simple, knockout: { surface: undefined }, shape: new Uint8ClampedArray(pixels) };
}

function randomSurface(random: Random, width: number, height: number): Surface {
  const surface = createTransparentSurface(width, height);
  const kind = random();
  if (kind < 0.3) return surface;
  for (let offset = 0; offset < surface.pixels.length; offset += CHANNELS) {
    surface.pixels[offset] = between(random, 0, MAX);
    surface.pixels[offset + 1] = between(random, 0, MAX);
    surface.pixels[offset + 2] = between(random, 0, MAX);
    surface.pixels[offset + 3] = kind < 0.6 ? MAX : pick(random, [0, MAX, between(random, 1, 254)]);
  }
  return surface;
}

function copyOf(surface: Surface): Surface {
  return { ...surface, pixels: surface.pixels.slice() };
}

function copyPaint(paint: PaintOptions | undefined): PaintOptions | undefined {
  if (paint === undefined) return undefined;
  return {
    ...paint,
    ...(paint.shape === undefined ? {} : { shape: paint.shape.slice() }),
    ...(paint.coverageMask === undefined ? {} : { coverageMask: paint.coverageMask.slice() }),
  };
}

function composePixelByPixel(
  surface: Surface,
  path: Path,
  rule: FillRule,
  color: Color,
  clip: Clip | undefined,
  paint: PaintOptions | undefined,
): void {
  const { width, height } = surface;
  rasterizeEdges(
    buildPathEdges(path, height),
    rule === 'even-odd',
    width,
    height,
    {
      writeRow(row, rowArea, rowCover, startColumn, endColumn) {
        let running = 0;
        for (let column = startColumn; column < endColumn; column++) {
          running += rowCover[column] ?? 0;
          const coverage = Math.min(running + (rowArea[column] ?? 0), 1);
          if (!(coverage > 0)) continue;
          const clipped =
            clip === undefined ? coverage : coverage * clipCoverageAt(clip, column, row);
          if (!(clipped > 0)) continue;
          compositePixel(
            surface,
            column,
            row,
            color.red / MAX,
            color.green / MAX,
            color.blue / MAX,
            1,
            clipped,
            paint,
            clipped,
            coverage,
          );
        }
      },
    },
    clip?.top ?? 0,
    clip?.bottom ?? height,
    undefined,
    surface.stripes,
  );
}

describe('relleno por tramos', () => {
  test('da los mismos bytes que componer píxel a píxel', () => {
    for (let seed = 1; seed <= CASES; seed++) {
      const random = seeded(seed);
      const width = between(random, 1, 140);
      const height = between(random, 1, 60);
      const base = randomSurface(random, width, height);
      const striped =
        random() < 0.2 ? { ...base, stripes: { index: 1, count: 2, offset: 3 } } : base;
      const path = randomPath(random, width, height);
      const rule: FillRule = random() < 0.5 ? 'nonzero' : 'even-odd';
      const color = {
        red: between(random, 0, MAX),
        green: between(random, 0, MAX),
        blue: between(random, 0, MAX),
      };
      const clip = randomClip(random, width, height);
      const paint = randomPaint(random, width * height);
      const expected = copyOf(striped);
      const expectedPaint = copyPaint(paint);
      composePixelByPixel(expected, path, rule, color, clip, expectedPaint);
      const drawn = copyOf(striped);
      const drawnPaint = copyPaint(paint);
      fillPath(drawn, path, rule, color, clip, drawnPaint);
      expect({ seed, pixels: drawn.pixels }).toEqual({ seed, pixels: expected.pixels });
      expect({ seed, shape: drawnPaint?.shape }).toEqual({ seed, shape: expectedPaint?.shape });
      expect({ seed, coverage: drawnPaint?.coverageMask }).toEqual({
        seed,
        coverage: expectedPaint?.coverageMask,
      });
    }
  });

  test('llena hasta los bordes de la superficie y del recorte', () => {
    const color = { red: 10, green: 20, blue: 30 };
    for (const width of [1, 7, 16, 63, 200]) {
      const surface = createTransparentSurface(width, 3);
      fillPath(surface, rectangle(-4, -4, width + 4, 7), 'nonzero', color);
      for (let offset = 0; offset < surface.pixels.length; offset += CHANNELS) {
        expect([...surface.pixels.slice(offset, offset + CHANNELS)]).toEqual([10, 20, 30, MAX]);
      }
    }
    const clipped = createTransparentSurface(100, 3);
    const clip = intersectPathClip(clipped, undefined, rectangle(5, 0, 90, 3), 'nonzero').clip;
    fillPath(clipped, rectangle(-4, -4, 104, 7), 'nonzero', color, clip);
    for (let column = 0; column < 100; column++) {
      expect(clipped.pixels[column * CHANNELS + 3]).toBe(column >= 5 && column < 90 ? MAX : 0);
    }
  });

  test('deja el hueco de un camino que se cruza consigo mismo con par-impar', () => {
    const surface = createTransparentSurface(120, 1);
    const outer: Point[] = [
      [0, 0],
      [120, 0],
      [120, 1],
      [0, 1],
    ];
    const inner: Point[] = [
      [40, 0],
      [80, 0],
      [80, 1],
      [40, 1],
    ];
    fillPath(surface, polygons([outer, inner]), 'even-odd', { red: 1, green: 2, blue: 3 });
    for (let column = 0; column < 120; column++) {
      expect(surface.pixels[column * CHANNELS + 3]).toBe(column < 40 || column >= 80 ? MAX : 0);
    }
  });
});

function normalOver(backdrop: readonly number[], color: readonly number[], alpha: number) {
  const [red = 0, green = 0, blue = 0, under = 0] = backdrop;
  const channels = [red, green, blue];
  if (alpha >= 1) return [...color, MAX];
  if (under === MAX) {
    return [
      ...channels.map((value, index) => Math.round(value + ((color[index] ?? 0) - value) * alpha)),
      MAX,
    ];
  }
  if (under === 0) return [...color, Math.round(alpha * MAX)];
  const below = under / MAX;
  const result = alpha + below * (1 - alpha);
  const bytes = channels.map((value, index) => {
    const source = (color[index] ?? 0) / MAX;
    const premultiplied =
      alpha * (1 - below) * source + alpha * below * source + (1 - alpha) * below * (value / MAX);
    return Math.round(Math.min(premultiplied * (1 / result), 1) * MAX);
  });
  return [...bytes, Math.round(result * MAX)];
}

describe('composición con pintura simple', () => {
  test('sigue la fórmula normal sobre fondos opacos, vacíos y a medias', () => {
    const random = seeded(7);
    for (let index = 0; index < 20000; index++) {
      const under = pick(random, [0, MAX, between(random, 1, 254)]);
      const backdrop = [between(random, 0, MAX), between(random, 0, MAX), 90, under];
      const color = [between(random, 0, MAX), 17, between(random, 0, MAX)];
      const coverage = pick(random, [1, random(), random() / 200]);
      const alpha = pick(random, [1, random()]);
      const effective = coverage * alpha;
      if (!(effective > 0)) continue;
      const surface = createTransparentSurface(1, 1);
      surface.pixels.set(backdrop);
      const previous = between(random, 0, MAX);
      const shape = Uint8ClampedArray.of(previous);
      compositePixel(
        surface,
        0,
        0,
        (color[0] ?? 0) / MAX,
        (color[1] ?? 0) / MAX,
        (color[2] ?? 0) / MAX,
        alpha,
        coverage,
        { opacity: 1, blendMode: 'normal', softMask: undefined, knockout: undefined, shape },
      );
      expect([...surface.pixels]).toEqual(normalOver(backdrop, color, effective));
      const covered = effective + (previous / MAX) * (1 - effective);
      expect(shape[0]).toBe(Math.round(covered * MAX));
    }
  });
});

describe('papel bajo la página', () => {
  test('da los mismos bytes que mezclar cada píxel con el papel', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const random = seeded(seed);
      const surface = randomSurface(random, between(random, 1, 90), between(random, 1, 40));
      for (let offset = 0; offset < surface.pixels.length; offset += CHANNELS * 3) {
        surface.pixels[offset + 3] = 0;
      }
      const paper = { red: between(random, 0, MAX), green: MAX, blue: between(random, 0, MAX) };
      const expected = surface.pixels.slice();
      for (let offset = 0; offset < expected.length; offset += CHANNELS) {
        const alpha = (expected[offset + 3] ?? 0) / MAX;
        for (const [channel, under] of [paper.red, paper.green, paper.blue].entries()) {
          const over = expected[offset + channel] ?? 0;
          expected[offset + channel] = Math.round(over * alpha + under * (1 - alpha));
        }
        expected[offset + 3] = MAX;
      }
      compositeOverPaper(surface, paper);
      expect({ seed, pixels: surface.pixels }).toEqual({ seed, pixels: expected });
    }
  });

  test('compone igual una vista que no empieza en un múltiplo de cuatro bytes', () => {
    const paper = { red: 9, green: 8, blue: 7 };
    const buffer = new ArrayBuffer(1 + 40 * CHANNELS);
    const surface = { width: 40, height: 1, pixels: new Uint8ClampedArray(buffer, 1) };
    fillPath(surface, rectangle(0, 0, 30, 1), 'nonzero', { red: 1, green: 2, blue: 3 });
    compositeOverPaper(surface, paper);
    expect([...surface.pixels.slice(0, 4)]).toEqual([1, 2, 3, MAX]);
    expect([...surface.pixels.slice(39 * CHANNELS)]).toEqual([9, 8, 7, MAX]);
    expect(new Uint8Array(buffer)[0]).toBe(0);
  });

  test('redondea los canales del papel que no son enteros', () => {
    const surface = createTransparentSurface(1, 1);
    compositeOverPaper(surface, { red: 1.75, green: 2.9, blue: 3.5 });
    expect([...surface.pixels]).toEqual([2, 3, 4, MAX]);
  });
});
