import { describe, expect, test } from 'bun:test';
import { drawImage, type RasterImage } from '../src/raster/draw-image.ts';
import { reducedImageSize } from '../src/raster/image-fit.ts';
import { reduceImage } from '../src/raster/reduce-plane.ts';
import { createSurface, type Surface } from '../src/raster/surface.ts';

const WHITE = { red: 255, green: 255, blue: 255 };
const PLANE_WIDTH = 8191;
const PLANE_HEIGHT = 1021;
const SIDE = 8;

type CountedImage = { readonly image: RasterImage; readonly reads: () => number };

function blackThroughPlane(row: Uint8Array): CountedImage {
  let reads = 0;
  const black = new Uint8Array(3);
  const image: RasterImage = {
    width: 1,
    height: 1,
    rows: () => [black][Symbol.iterator](),
    coverage: {
      width: PLANE_WIDTH,
      height: PLANE_HEIGHT,
      rows() {
        reads += 1;
        return Array.from({ length: PLANE_HEIGHT }, () => row)[Symbol.iterator]();
      },
    },
  };
  return { image, reads: () => reads };
}

function red(surface: Surface, x: number, y: number): number {
  return surface.pixels[(y * surface.width + x) * 4] ?? -1;
}

test('una máscara enorme dibujada pequeña se lee una vez aunque se repita', () => {
  const { image, reads } = blackThroughPlane(new Uint8Array(PLANE_WIDTH).fill(255));
  const surface = createSurface(SIDE * 3, SIDE, WHITE);
  for (let copy = 0; copy < 3; copy++) {
    drawImage(surface, image, { a: SIDE, b: 0, c: 0, d: SIDE, e: copy * SIDE, f: 0 });
  }
  expect(reads()).toBe(1);
  for (let x = 0; x < SIDE * 3; x++) expect(red(surface, x, SIDE - 1)).toBe(0);
});

test('una máscara enorme conserva sus bordes y su promedio al reducirla', () => {
  const row = new Uint8Array(PLANE_WIDTH);
  for (let x = 0; x < PLANE_WIDTH; x++) {
    const position = x / PLANE_WIDTH;
    if (position < 0.5) row[x] = 255;
    else if (position < 0.75) row[x] = x % 2 === 0 ? 255 : 0;
  }
  for (const matrix of [
    { a: SIDE, b: 0, c: 0, d: SIDE, e: 0, f: 0 },
    { a: SIDE, b: 1e-3, c: -1e-3, d: SIDE, e: 0, f: 0 },
  ]) {
    const { image } = blackThroughPlane(row);
    const surface = createSurface(SIDE, SIDE, WHITE);
    drawImage(surface, image, matrix);
    expect(red(surface, 3, 4)).toBeLessThanOrEqual(2);
    expect(Math.abs(red(surface, 5, 4) - 127.5)).toBeLessThanOrEqual(2);
    expect(red(surface, 6, 4)).toBeGreaterThanOrEqual(254);
    expect(red(surface, 7, 4)).toBe(255);
  }
});

test('una máscara reducida no deja ver los colores que tapaba', () => {
  const columns = 2048;
  const colors = new Uint8Array(columns * 3);
  for (let x = 1; x < columns; x += 2) colors[x * 3] = 255;
  const planeRow = new Uint8Array(columns * 2);
  for (let x = 0; x < planeRow.length; x++) planeRow[x] = x % 4 < 2 ? 255 : 0;
  const planeHeight = 1024;
  const image: RasterImage = {
    width: columns,
    height: 1,
    rows: () => [colors][Symbol.iterator](),
    coverage: {
      width: planeRow.length,
      height: planeHeight,
      rows: () => Array.from({ length: planeHeight }, () => planeRow)[Symbol.iterator](),
    },
  };
  const surface = createSurface(SIDE, SIDE, WHITE);
  drawImage(surface, image, { a: SIDE / columns, b: 0, c: 0, d: SIDE, e: 0, f: 0 });
  const [first, second, third] = surface.pixels;
  expect(second).toBe(third ?? -1);
  expect(Math.abs((first ?? -1) - 127.5)).toBeLessThanOrEqual(1);
  expect(Math.abs((second ?? -1) - 127.5)).toBeLessThanOrEqual(1);
});

describe('reducción de una imagen por filas', () => {
  const rows = (values: readonly (readonly number[])[]) => () =>
    values.map((row) => Uint8Array.from(row))[Symbol.iterator]();

  test('promedia cada canal por separado', () => {
    const image = {
      width: 2,
      height: 2,
      rows: rows([
        [10, 20, 30, 30, 40, 50],
        [50, 60, 70, 70, 80, 90],
      ]),
    };

    const { image: reduced, validRows } = reduceImage(image, 1, 1);

    expect([...(reduced.rows().next().value ?? [])]).toEqual([40, 50, 60]);
    expect(validRows).toBe(1);
  });

  test('rechaza un tamaño que no cabe antes de reservarlo y de leer filas', () => {
    let opened = 0;
    const image = {
      width: 65_535,
      height: 65_535,
      rows: () => {
        opened += 1;
        return rows([])();
      },
    };

    expect(() => reduceImage(image, 65_535, 65_535)).toThrow('tope');
    expect(opened).toBe(0);
  });

  test('si faltan filas, promedia las que hay y repite la última', () => {
    const image = {
      width: 1,
      height: 4,
      rows: rows([
        [8, 8, 8],
        [10, 10, 10],
      ]),
    };

    const { image: reduced, validRows } = reduceImage(image, 1, 4);

    expect([...(reduced.rows().next().value ?? [])]).toEqual([8, 8, 8]);
    expect(validRows).toBe(2);
  });
});

test('si ningún tamaño se puede dibujar, no propone ninguno', () => {
  const surface = { ...createSurface(1, 1, WHITE), width: 50_000, height: 50_000 };
  const image: RasterImage = { width: 400, height: 400, rows: () => [][Symbol.iterator]() };
  const rotated = { a: 100, b: 100, c: -100, d: 100, e: 25_000, f: 0 };

  expect(reducedImageSize(surface, image, rotated)).toBeUndefined();
});
