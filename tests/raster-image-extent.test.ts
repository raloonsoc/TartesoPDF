import { describe, expect, test } from 'bun:test';
import { drawImage, type RasterImage, type RasterMatrix } from '../src/raster/draw-image.ts';
import { createSurface } from '../src/raster/surface.ts';

const BLACK = { red: 0, green: 0, blue: 0, alpha: 1 };
const EXTENT = { left: 0, top: 0, width: 2.5, height: 1 };
const PIXELS = [50, 100, 200];
const EXPECTED = [50, 50, 100, 100, 200, 0];

function image(extra: Partial<RasterImage> = {}): RasterImage {
  const row = Uint8Array.from(PIXELS.flatMap((value) => [value, value, value]));
  return { width: PIXELS.length, height: 1, extent: EXTENT, rows: () => [row].values(), ...extra };
}

function draw(source: RasterImage, matrix: RasterMatrix, width: number, height: number) {
  const surface = createSurface(width, height, BLACK);
  drawImage(surface, source, matrix);
  return (x: number, y: number) => surface.pixels[(y * width + x) * 4];
}

describe('dibujo de imágenes con extensión fraccionaria', () => {
  test('reparte solo las columnas de la extensión', () => {
    const at = draw(image(), { a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 }, 6, 2);

    expect([0, 1, 2, 3, 4, 5].map((x) => at(x, 0))).toEqual(EXPECTED);
  });

  test('respeta la extensión con los ejes intercambiados', () => {
    const at = draw(image(), { a: 0, b: 2, c: 2, d: 0, e: 0, f: 0 }, 2, 6);

    expect([0, 1, 2, 3, 4, 5].map((y) => at(0, y))).toEqual(EXPECTED);
  });

  test('respeta la extensión en una imagen oblicua', () => {
    const at = draw(image(), { a: 2, b: 1e-6, c: 0, d: 2, e: 0, f: 0 }, 6, 2);

    expect([0, 1, 2, 3, 4, 5].map((x) => at(x, 0))).toEqual(EXPECTED);
  });

  test('superpone una máscara con su propia rejilla sobre la extensión', () => {
    const coverage = {
      width: 5,
      height: 1,
      rows: () => [Uint8Array.of(255, 255, 0, 255, 255)].values(),
    };

    const at = draw(image({ coverage }), { a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 }, 6, 2);

    expect([0, 1, 2, 3, 4, 5].map((x) => at(x, 0))).toEqual([50, 50, 0, 100, 200, 0]);
  });
});
