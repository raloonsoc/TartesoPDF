import { expect, test } from 'bun:test';
import type { Clip } from '../src/raster/clip-region.ts';
import { fillGlyph, fillPath } from '../src/raster/fill.ts';
import { type Path, PathVerb, transformPath } from '../src/raster/path.ts';
import { fillInModule, pixelMemory } from '../src/raster/pixel-module.ts';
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
    maskRepeats: 0,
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

test('un rectángulo cuya caja desborda los 32 bits se pinta entero', () => {
  const surface = createPageSurface(SIZE, SIZE);

  expect(fills(surface, rectangle(0, 0, 65_534, 65_536))).toBe(false);
  fillPath(surface, rectangle(0, 0, 65_534, 65_536), 'nonzero', INK);

  expect(pixelAt(surface, 0, 0)).toEqual([200, 100, 50, 255]);
  expect(pixelAt(surface, SIZE - 1, SIZE - 1)).toEqual([200, 100, 50, 255]);
});

test('un rectángulo fino recorrido dos veces respeta la regla de relleno', () => {
  const twice = polygon(0, 0, 0.5, 0, 0.5, 8, 0, 8, 0, 0, 0.5, 0, 0.5, 8, 0, 8);
  const evenOdd = createPageSurface(SIZE, SIZE);
  const nonzero = createPageSurface(SIZE, SIZE);
  fillPath(evenOdd, twice, 'even-odd', INK);
  fillPath(nonzero, twice, 'nonzero', INK);

  expect(pixelAt(evenOdd, 0, 4)[3]).toBe(0);
  expect(pixelAt(nonzero, 0, 4)[3]).toBe(128);
});

test('dos triángulos opuestos dentro de un píxel no se anulan', () => {
  const surface = createPageSurface(SIZE, SIZE);
  fillPath(surface, polygon(0, 0, 1, 1, 0, 1, 1, 0), 'nonzero', INK);

  expect(pixelAt(surface, 0, 0)[3]).toBeGreaterThanOrEqual(127);
  expect(pixelAt(surface, 0, 0)[3]).toBeLessThanOrEqual(128);
});

test('dos contornos iguales y finos no suman su cobertura', () => {
  const surface = createPageSurface(SIZE, SIZE);
  const sliver = rectangle(2, 0, 2.25, 8);
  fillPath(surface, joined(sliver, sliver), 'nonzero', INK);

  expect(pixelAt(surface, 2, 3)[3]).toBe(64);
});

test('un agujero en sentido contrario se vacía y una isla dentro se rellena', () => {
  const surface = createPageSurface(SIZE, SIZE);
  const hole = polygon(1, 1, 1, 7, 7, 7, 7, 1);
  const rings = joined(joined(rectangle(0, 0, 8, 8), hole), rectangle(3, 3, 5, 5));

  expect(fills(surface, rings)).toBe(true);
  expect(pixelAt(surface, 0, 0)[3]).toBe(255);
  expect(pixelAt(surface, 2, 2)[3]).toBe(0);
  expect(pixelAt(surface, 4, 4)[3]).toBe(255);
});

test('un contorno contrario fuera de la muesca que lo rodea se rechaza', () => {
  const surface = createPageSurface(SIZE, SIZE);
  const notched = polygon(0, 0, 8, 0, 8, 2, 2, 2, 2, 6, 8, 6, 8, 8, 0, 8);
  const island = polygon(4, 3, 4, 5, 6, 5, 6, 3);

  expect(fills(surface, joined(notched, island))).toBe(false);
});

test('la letra que se demuestra simple se rellena igual a cualquier tamaño', () => {
  const crossed = polygon(0, 0, 1, 1, 0, 1, 1, 0);
  for (const scale of [1, 4, 0.5, 8]) {
    const matrix = { a: scale, b: 0, c: 0, d: scale, e: 0, f: 0 };
    const glyph = createPageSurface(SIZE, SIZE);
    const path = createPageSurface(SIZE, SIZE);
    fillGlyph(glyph, crossed, matrix, INK, undefined, undefined, undefined);
    fillPath(path, transformPath(crossed, matrix), 'nonzero', INK);

    expect(glyph.pixels).toEqual(path.pixels);
  }
});

test('la superficie no conserva el recorte cuando termina el relleno', () => {
  const surface = createPageSurface(SIZE, SIZE);
  const mask = new Float32Array(SIZE * SIZE).fill(1);
  const clip = {
    left: 0,
    top: 0,
    right: SIZE,
    bottom: SIZE,
    maskLeft: 0,
    maskTop: 0,
    maskWidth: SIZE,
    maskRepeats: 0,
    mask,
  };

  expect(fills(surface, rectangle(0, 0, 4, 4), clip)).toBe(true);
  expect(pixelMemory(surface)?.clip).toBeUndefined();
});
