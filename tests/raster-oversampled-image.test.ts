import { describe, expect, test } from 'bun:test';
import { drawImage, type RasterImage, type RasterMatrix } from '../src/raster/draw-image.ts';
import { createSurface, type Surface } from '../src/raster/surface.ts';
import { workLimit } from './work-limit.ts';

const WHITE = { red: 255, green: 255, blue: 255 };
const BLACK = { red: 0, green: 0, blue: 0 };
const SOURCE_SIDE = 4096;
const DEVICE_SIDE = 96;
const WORK_MARGIN = 1.25;
const CENTER = 66;
const INK = { kind: 'color', color: BLACK } as const;

type CountedImage = { readonly image: RasterImage; readonly reads: () => number };

function counted(
  side: number,
  channels: 1 | 3,
  sample: (x: number, y: number) => number,
): CountedImage {
  let reads = 0;
  const data = new Uint8Array(side * side * channels);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const start = (y * side + x) * channels;
      data.fill(sample(x, y), start, start + channels);
    }
  }
  const image: RasterImage = {
    width: side,
    height: side,
    format: channels === 1 ? 'stencil' : 'rgb',
    *rows() {
      reads += 1;
      for (let y = 0; y < side; y++) {
        yield data.subarray(y * side * channels, (y + 1) * side * channels);
      }
    },
  };
  return { image, reads: () => reads };
}

function rotated(side: number, device: number): RasterMatrix {
  const scale = device / side;
  const cosine = Math.cos(0.5) * scale;
  const sine = Math.sin(0.5) * scale;
  return { a: cosine, b: sine, c: -sine, d: cosine, e: side * sine + 1, f: 1 };
}

function diagonal(side: number, halfDiagonal: number): RasterMatrix {
  const scale = halfDiagonal / side;
  return { a: scale, b: scale, c: -scale, d: scale, e: halfDiagonal, f: 0 };
}

function red(surface: Surface, x: number, y: number): number {
  return surface.pixels[(y * surface.width + x) * 4] ?? -1;
}

describe('imágenes muy reducidas dibujadas giradas', () => {
  test('una máscara de imagen enorme no paga el recorte de cada píxel de origen', () => {
    const { image } = counted(SOURCE_SIDE, 1, () => 255);
    const surface = createSurface(DEVICE_SIDE * 2, DEVICE_SIDE * 2, WHITE);

    drawImage(
      surface,
      image,
      rotated(SOURCE_SIDE, DEVICE_SIDE),
      workLimit(SOURCE_SIDE * SOURCE_SIDE * WORK_MARGIN),
      undefined,
      undefined,
      INK,
    );

    expect(red(surface, CENTER, CENTER)).toBe(0);
  });

  test('una /SMask enorme de una imagen pequeña no paga el recorte de cada píxel suyo', () => {
    const mask = counted(SOURCE_SIDE, 1, () => 255);
    const image: RasterImage = { ...counted(2, 3, () => 0).image, coverage: mask.image };
    const surface = createSurface(DEVICE_SIDE * 2, DEVICE_SIDE * 2, WHITE);

    drawImage(
      surface,
      image,
      rotated(2, DEVICE_SIDE),
      workLimit(SOURCE_SIDE * SOURCE_SIDE * WORK_MARGIN),
    );

    expect(red(surface, CENTER, CENTER)).toBe(0);
  });

  test('girada 45° conserva el promedio de cada píxel cortado por un borde', () => {
    const side = 2048;
    const { image } = counted(side, 3, (x) => (x < side / 2 ? 0 : 255));
    const surface = createSurface(32, 32, WHITE);

    drawImage(surface, image, diagonal(side, 16));

    for (let x = 4; x < 12; x++) {
      const y = 15 - x + 8;
      expect(Math.abs(red(surface, x + 8, y) - 128)).toBeLessThanOrEqual(2);
      expect(red(surface, x + 8, y - 2)).toBe(0);
      expect(red(surface, x + 8, y + 2)).toBe(255);
    }
  });

  test('repetida a dos tamaños se lee una vez por tamaño y no pierde detalle en el mayor', () => {
    const stripe = 64;
    const { image, reads } = counted(SOURCE_SIDE, 3, (x) =>
      Math.floor(x / stripe) % 2 === 0 ? 0 : 255,
    );
    const small = createSurface(16, 16, WHITE);
    const large = createSurface(256, 256, WHITE);
    const skew = 1e-6;

    for (let pass = 0; pass < 2; pass++) {
      drawImage(small, image, {
        a: 8 / SOURCE_SIDE,
        b: skew,
        c: 0,
        d: 8 / SOURCE_SIDE,
        e: 0,
        f: 0,
      });
      drawImage(large, image, {
        a: 256 / SOURCE_SIDE,
        b: 0,
        c: skew,
        d: 256 / SOURCE_SIDE,
        e: 0,
        f: 0,
      });
    }

    expect(reads()).toBe(2);
    for (let x = 1; x < 255; x += 4) {
      const expected = Math.floor(x / 4) % 2 === 0 ? 0 : 255;
      expect(Math.abs(red(large, x + 1, 100) - expected)).toBeLessThanOrEqual(2);
    }
  });
});
