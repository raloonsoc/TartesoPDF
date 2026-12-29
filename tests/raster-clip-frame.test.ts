import { describe, expect, test } from 'bun:test';
import { intersectPathClip } from '../src/raster/clip.ts';
import { type Clip, clipCoverageAt, isSolidInside } from '../src/raster/clip-region.ts';
import { type Path, PathVerb } from '../src/raster/path.ts';
import { drawImage } from '../src/raster/draw-image.ts';
import { createPageSurface } from '../src/raster/surface.ts';

type Box = readonly [left: number, top: number, right: number, bottom: number];

const SURFACE = { width: 40, height: 60 };
const TOLERANCE = 1 / 512;
const OUTER: Box = [2.25, 3.5, 30.75, 55.25];
const INNER: Box = [5.5, 3.75, 29, 50.5];

function polygon(...points: readonly (readonly [number, number])[]): Path {
  const verbs = points.map((_, index) => (index === 0 ? PathVerb.move : PathVerb.line));
  return {
    verbs: Uint8Array.from([...verbs, PathVerb.close]),
    points: Float64Array.from(points.flat()),
  };
}

function box([left, top, right, bottom]: Box): Path {
  return polygon([left, top], [right, top], [right, bottom], [left, bottom]);
}

function clipTo(base: Clip | undefined, path: Path, reusable = false): Clip {
  return intersectPathClip(SURFACE, base, path, 'nonzero', undefined, reusable).clip;
}

function share(low: number, high: number, cell: number): number {
  return Math.max(0, Math.min(high, cell + 1) - Math.max(low, cell));
}

function boxCoverage([left, top, right, bottom]: Box, x: number, y: number): number {
  return share(left, right, x) * share(top, bottom, y);
}

function expectCoverage(clip: Clip, expected: (x: number, y: number) => number): void {
  for (let y = 0; y < SURFACE.height; y++) {
    for (let x = 0; x < SURFACE.width; x++) {
      const difference = Math.abs(clipCoverageAt(clip, x, y) - expected(x, y));
      if (difference > TOLERANCE)
        expect([x, y, clipCoverageAt(clip, x, y)]).toEqual([x, y, expected(x, y)]);
    }
  }
}

describe('recortes rectangulares con bordes a medio píxel', () => {
  test('guardan tres filas y cubren lo mismo que el rectángulo entero', () => {
    const clip = clipTo(undefined, box(OUTER));
    expect(clip.mask?.length).toBe(29 * 3);
    expectCoverage(clip, (x, y) => boxCoverage(OUTER, x, y));
  });

  test('siguen siendo compactos al cortarse con otro rectángulo', () => {
    const clip = clipTo(clipTo(undefined, box(OUTER)), box(INNER));
    expect(clip.mask?.length).toBe(24 * 3);
    expectCoverage(clip, (x, y) => boxCoverage(OUTER, x, y) * boxCoverage(INNER, x, y));
  });

  test.each([1, 2, 3])('valen también con %d filas', (height) => {
    const low: Box = [2.5, 4.25, 20.5, 3.75 + height];
    expectCoverage(clipTo(undefined, box(low)), (x, y) => boxCoverage(low, x, y));
  });

  test.each([false, true])('se cortan con un trazado cualquiera (reutilizable: %p)', (reusable) => {
    const triangle = polygon([1, 1], [38, 20], [6, 58]);
    const alone = clipTo(undefined, triangle);
    const clip = clipTo(clipTo(undefined, box(OUTER)), triangle, reusable);
    expectCoverage(clip, (x, y) => boxCoverage(OUTER, x, y) * clipCoverageAt(alone, x, y));
  });

  test('recortan una imagen girada un cuarto de vuelta', () => {
    const surface = createPageSurface(SURFACE.width, SURFACE.height);
    surface.pixels.fill(255);
    const black = { width: 1, height: 1, rows: () => [new Uint8Array(3)].values() };
    const quarterTurn = { a: 0, b: 60, c: 40, d: 0, e: 0, f: 0 };
    drawImage(surface, black, quarterTurn, undefined, clipTo(undefined, box(OUTER)));
    for (let y = 0; y < SURFACE.height; y++) {
      for (let x = 0; x < SURFACE.width; x++) {
        const red = surface.pixels[(y * SURFACE.width + x) * 4] ?? Number.NaN;
        expect(Math.abs(red - 255 * (1 - boxCoverage(OUTER, x, y)))).toBeLessThanOrEqual(1);
      }
    }
  });

  test('solo son macizos lejos de sus bordes a medio píxel', () => {
    const clip = clipTo(undefined, box(OUTER));
    expect(isSolidInside(clip, 3, 4, 30, 55)).toBe(true);
    expect(isSolidInside(clip, 2, 4, 30, 55)).toBe(false);
    expect(isSolidInside(clip, 3, 3, 30, 55)).toBe(false);
    expect(isSolidInside(clip, 3, 4, 31, 55)).toBe(false);
    expect(isSolidInside(clip, 3, 4, 30, 56)).toBe(false);
  });
});
