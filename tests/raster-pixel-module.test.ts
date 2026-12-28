import { expect, test } from 'bun:test';
import type { Clip } from '../src/raster/clip-region.ts';
import { fillPath } from '../src/raster/fill.ts';
import { type Path, PathVerb } from '../src/raster/path.ts';
import { fillInModule } from '../src/raster/pixel-module.ts';
import { createPageSurface, type Surface } from '../src/raster/surface.ts';

const IDENTITY = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
const INK = { red: 200, green: 100, blue: 50 };
const SIZE = 8;

function polygon(...points: number[]): Path {
  const verbs = [
    PathVerb.move,
    ...Array(points.length / 2 - 1).fill(PathVerb.line),
    PathVerb.close,
  ];
  return { verbs: Uint8Array.from(verbs), points: Float64Array.from(points) };
}

function rectangle(left: number, top: number, right: number, bottom: number): Path {
  return polygon(left, top, right, top, right, bottom, left, bottom);
}

function joined(first: Path, second: Path): Path {
  return {
    verbs: Uint8Array.from([...first.verbs, ...second.verbs]),
    points: Float64Array.from([...first.points, ...second.points]),
  };
}

function pixelAt(surface: Surface, x: number, y: number): number[] {
  const offset = (y * surface.width + x) * 4;
  return [...surface.pixels.subarray(offset, offset + 4)];
}

function fills(surface: Surface, path: Path, clip?: Clip): boolean {
  return fillInModule(surface, path, IDENTITY, INK, clip, undefined, undefined);
}

test('un rectángulo que tapa media columna deja la mitad de opacidad', () => {
  const surface = createPageSurface(SIZE, SIZE);

  expect(fills(surface, rectangle(1.5, 1, 4, 3))).toBe(true);

  expect(pixelAt(surface, 0, 1)).toEqual([0, 0, 0, 0]);
  expect(pixelAt(surface, 1, 1)).toEqual([200, 100, 50, 128]);
  expect(pixelAt(surface, 3, 2)).toEqual([200, 100, 50, 255]);
  expect(pixelAt(surface, 4, 1)).toEqual([0, 0, 0, 0]);
  expect(pixelAt(surface, 3, 3)).toEqual([0, 0, 0, 0]);
});

test('sobre un fondo opaco mezcla los colores según la cobertura', () => {
  const surface = createPageSurface(SIZE, SIZE);
  surface.pixels.fill(255);

  expect(fills(surface, rectangle(0, 0, 2.5, 1))).toBe(true);

  expect(pixelAt(surface, 2, 0)).toEqual([228, 178, 153, 255]);
});

test('la máscara de recorte multiplica la cobertura', () => {
  const surface = createPageSurface(SIZE, SIZE);
  const mask = Float32Array.from([1, 0.5, 0, 1]);
  const clip = {
    left: 2,
    top: 2,
    right: 4,
    bottom: 4,
    maskLeft: 2,
    maskTop: 2,
    maskWidth: 2,
    mask,
  };

  expect(fills(surface, rectangle(0, 0, SIZE, SIZE), clip)).toBe(true);

  expect(pixelAt(surface, 1, 2)).toEqual([0, 0, 0, 0]);
  expect(pixelAt(surface, 2, 2)).toEqual([200, 100, 50, 255]);
  expect(pixelAt(surface, 3, 2)).toEqual([200, 100, 50, 128]);
  expect(pixelAt(surface, 2, 3)[3]).toBe(0);
  expect(pixelAt(surface, 3, 3)).toEqual([200, 100, 50, 255]);
});

test('solo pinta las filas de su franja', () => {
  const surface = { ...createPageSurface(1, 32), stripes: { index: 1, count: 2, offset: 0 } };

  expect(fills(surface, rectangle(0, 0, 1, 32))).toBe(true);

  expect(pixelAt(surface, 0, 15)[3]).toBe(0);
  expect(pixelAt(surface, 0, 16)[3]).toBe(255);
});

test('los contornos que se solapan se rechazan sin pintar nada', () => {
  const surface = createPageSurface(SIZE, SIZE);
  const overlapped = joined(rectangle(1, 1, 2.6, 4), rectangle(2.4, 1, 5, 4));

  expect(fills(surface, overlapped)).toBe(false);
  expect(surface.pixels.every((value) => value === 0)).toBe(true);

  fillPath(surface, overlapped, 'nonzero', INK);
  expect(pixelAt(surface, 2, 1)).toEqual([200, 100, 50, 255]);
});

test('un path sin punto inicial, sin puntos o fuera de rango se rechaza', () => {
  const surface = createPageSurface(SIZE, SIZE);
  const square = rectangle(1, 1, 3, 3);

  expect(fills(surface, { ...square, verbs: square.verbs.subarray(1) })).toBe(false);
  expect(fills(surface, { ...square, points: square.points.subarray(2) })).toBe(false);
  expect(fills(surface, rectangle(1, 1, Number.NaN, 3))).toBe(false);
  expect(fills(surface, rectangle(-1e9, 1, 1e9, 3))).toBe(false);
  expect(surface.pixels.every((value) => value === 0)).toBe(true);
});

test('un relleno fuera de la página no toca ningún píxel', () => {
  const surface = createPageSurface(SIZE, SIZE);

  expect(fills(surface, rectangle(-20, -20, -10, -10))).toBe(true);
  expect(fills(surface, rectangle(20, 20, 30, 30))).toBe(true);
  expect(surface.pixels.every((value) => value === 0)).toBe(true);
});
