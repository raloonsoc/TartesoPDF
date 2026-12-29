import { describe, expect, test } from 'bun:test';
import { drawImage, type RasterImage, type RasterMatrix } from '../src/raster/draw-image.ts';
import { createSurface, createTransparentSurface, type Surface } from '../src/raster/surface.ts';

const WHITE = { red: 255, green: 255, blue: 255 };
const INK = { red: 200, green: 40, blue: 90 };
const SIDE = 512;
const SAMPLES = 48;

type Format = 'rgb' | 'rgba-premultiplied' | 'stencil';

const CHANNELS = { rgb: 3, 'rgba-premultiplied': 4, stencil: 1 } as const;

function noise(width: number, height: number, format: Format): Uint8Array {
  const channels = CHANNELS[format];
  const bytes = new Uint8Array(width * height * channels);
  let state = 7;
  for (let index = 0; index < bytes.length; index++) {
    state = (state * 1103515245 + 12345) % 2147483648;
    bytes[index] = state >>> 16;
  }
  if (format === 'rgba-premultiplied') {
    for (let index = 0; index < bytes.length; index += 4) {
      const alpha = bytes[index + 3] ?? 0;
      for (let channel = 0; channel < 3; channel++) {
        bytes[index + channel] = Math.min(bytes[index + channel] ?? 0, alpha);
      }
    }
  }
  return bytes;
}

function imageOf(bytes: Uint8Array, width: number, height: number, format: Format): RasterImage {
  const stride = width * CHANNELS[format];
  return {
    width,
    height,
    format,
    rows: () =>
      Array.from({ length: height }, (_, row) =>
        bytes.subarray(row * stride, (row + 1) * stride),
      ).values(),
  };
}

function rotation(degrees: number, scale: number, e: number, f: number): RasterMatrix {
  const angle = (degrees * Math.PI) / 180;
  const cosine = Math.cos(angle) * scale;
  const sine = Math.sin(angle) * scale;
  return { a: cosine, b: sine, c: -sine, d: cosine, e, f };
}

function expectedPixel(
  bytes: Uint8Array,
  width: number,
  height: number,
  format: Format,
  matrix: RasterMatrix,
  x: number,
  y: number,
): number[] {
  const channels = CHANNELS[format];
  const determinant = matrix.a * matrix.d - matrix.b * matrix.c;
  const sum = [0, 0, 0, 0];
  for (let row = 0; row < SAMPLES; row++) {
    for (let column = 0; column < SAMPLES; column++) {
      const across = x + (column + 0.5) / SAMPLES - matrix.e;
      const down = y + (row + 0.5) / SAMPLES - matrix.f;
      const u = Math.floor((matrix.d * across - matrix.c * down) / determinant);
      const v = Math.floor((matrix.a * down - matrix.b * across) / determinant);
      if (u < 0 || v < 0 || u >= width || v >= height) continue;
      const offset = (v * width + u) * channels;
      const alpha = channels === 3 ? 255 : (bytes[channels === 1 ? offset : offset + 3] ?? 0);
      const color =
        channels === 1
          ? [INK.red, INK.green, INK.blue].map((value) => (value * alpha) / 255)
          : [...bytes.subarray(offset, offset + 3)];
      for (const [channel, value] of [...color, alpha].entries()) {
        sum[channel] = (sum[channel] ?? 0) + value;
      }
    }
  }
  const mean = sum.map((value) => value / (SAMPLES * SAMPLES));
  const kept = 255 - (mean[3] ?? 0);
  return mean.slice(0, 3).map((value) => value + kept);
}

function furthest(
  surface: Surface,
  points: readonly (readonly [number, number])[],
  expected: (x: number, y: number) => number[],
): number {
  let distance = 0;
  for (const [x, y] of points) {
    const offset = (y * surface.width + x) * 4;
    for (const [channel, value] of expected(x, y).entries()) {
      distance = Math.max(distance, Math.abs((surface.pixels[offset + channel] ?? 0) - value));
    }
  }
  return distance;
}

function premultiplied({ pixels, width }: Surface, x: number, y: number): number[] {
  const offset = (y * width + x) * 4;
  const alpha = pixels[offset + 3] ?? 0;
  const color = [...pixels.subarray(offset, offset + 3)];
  return [...color.map((value) => (value * alpha) / 255), alpha];
}

const POINTS = Array.from(
  { length: 60 },
  (_, index) => [200 + ((index * 37) % 97), 200 + ((index * 53) % 89)] as const,
);

describe('imágenes giradas', () => {
  for (const format of ['rgb', 'rgba-premultiplied', 'stencil'] as const) {
    test.each([
      ['reducida y girada 5°', rotation(5, 0.4, 210, 190)],
      ['girada 33° casi a su tamaño', rotation(33, 0.9, 240, 180)],
      ['ampliada y girada 80°', rotation(80, 6, 300, 100)],
      ['girada 200°', rotation(200, 0.7, 320, 320)],
      ['reflejada e inclinada', { a: 0.6, b: 0.2, c: 0.3, d: -0.5, e: 190, f: 290 }],
      ['casi recta', { a: 0.5, b: 1e-5, c: -1e-5, d: 0.5, e: 200.3, f: 200.7 }],
    ])(`${format}: %s, cada píxel promedia lo que cubre`, (_, matrix) => {
      const width = 150;
      const height = 130;
      const bytes = noise(width, height, format);
      const surface = createSurface(SIDE, SIDE, WHITE);
      const ink = format === 'stencil' ? ({ kind: 'color', color: INK } as const) : undefined;
      drawImage(
        surface,
        imageOf(bytes, width, height, format),
        matrix,
        undefined,
        undefined,
        undefined,
        ink,
      );
      const distance = furthest(surface, POINTS, (x, y) =>
        expectedPixel(bytes, width, height, format, matrix, x, y),
      );
      expect(distance).toBeLessThan(3);
    });
  }

  test('da lo mismo en una superficie pequeña, que no vive en el módulo', () => {
    const bytes = noise(60, 40, 'rgb');
    const image = imageOf(bytes, 60, 40, 'rgb');
    const matrix = rotation(12, 0.8, 20, 10);
    const small = createTransparentSurface(80, 80);
    const large = createTransparentSurface(SIDE, SIDE);
    drawImage(small, image, matrix);
    drawImage(large, image, matrix);
    let distance = 0;
    for (let y = 0; y < 80; y++) {
      for (let x = 0; x < 80; x++) {
        const near = premultiplied(small, x, y);
        const far = premultiplied(large, x, y);
        for (const [channel, value] of near.entries()) {
          distance = Math.max(distance, Math.abs(value - (far[channel] ?? 0)));
        }
      }
    }
    expect(distance).toBeLessThanOrEqual(1);
  });

  test('una fila más ancha que un tramo del módulo se dibuja entera', () => {
    const side = 2600;
    const surface = createSurface(side, 120, WHITE);
    const solid = new Uint8Array(100 * 20 * 3).fill(30);
    drawImage(surface, imageOf(solid, 100, 20, 'rgb'), {
      a: 25,
      b: 0.01,
      c: 0,
      d: 5,
      e: 50,
      f: 10,
    });
    const row = Array.from({ length: 2400 }, (_, x) => surface.pixels[(50 * side + 60 + x) * 4]);
    expect(new Set(row)).toEqual(new Set([30]));
    expect(surface.pixels[(50 * side + 40) * 4]).toBe(255);
    expect(surface.pixels[(50 * side + 2560) * 4]).toBe(255);
  });

  test('una matriz casi singular no se sale de la imagen', () => {
    const surface = createSurface(SIDE, SIDE, WHITE);
    const bytes = noise(20, 20, 'rgb');
    const matrix = { a: 10, b: 10, c: 10, d: 10 + 1e-9, e: 5, f: 5 };
    expect(() => drawImage(surface, imageOf(bytes, 20, 20, 'rgb'), matrix)).not.toThrow();
    expect(surface.pixels[(300 * SIDE + 20) * 4]).toBe(255);
  });
});

describe('una imagen muy ampliada', () => {
  test.each([2000, 200_000, 20_000_000])('de 1 × 1 píxel cubre la página a escala %d', (scale) => {
    const surface = createSurface(SIDE, SIDE, WHITE);
    const matrix = { a: scale, b: 1, c: 0, d: scale, e: -scale / 4, f: -scale / 4 };
    drawImage(surface, imageOf(Uint8Array.of(255, 0, 0), 1, 1, 'rgb'), matrix);

    expect([...surface.pixels.subarray(0, 4)]).toEqual([255, 0, 0, 255]);
    expect([...surface.pixels.subarray(-4)]).toEqual([255, 0, 0, 255]);
  });

  test('no deja huecos en la frontera entre dos de sus píxeles', () => {
    const surface = createSurface(SIDE, SIDE, WHITE);
    const scale = 20_000_000;
    const matrix = { a: scale, b: 1, c: 0, d: scale, e: -scale + SIDE / 2, f: -scale / 4 };
    const image = imageOf(Uint8Array.of(255, 0, 0, 0, 0, 255), 2, 1, 'rgb');
    drawImage(surface, image, matrix);
    const middle = (SIDE / 2) * SIDE;
    const colors = new Set<string>();
    for (let x = 0; x < SIDE; x++) {
      const pixel = (middle + x) * 4;
      colors.add(surface.pixels.subarray(pixel, pixel + 2).join());
    }

    expect(surface.pixels[middle * 4]).toBe(255);
    expect(surface.pixels[(middle + SIDE - 1) * 4 + 2]).toBe(255);
    for (const color of colors) expect(color.endsWith(',0')).toBe(true);
  });
});
