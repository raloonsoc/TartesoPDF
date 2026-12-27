import { expect, test } from 'bun:test';
import { drawImage, type RasterImage } from '../src/raster/draw-image.ts';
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
