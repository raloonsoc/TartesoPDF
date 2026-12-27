import { expect, test } from 'bun:test';
import { drawImage, type RasterImage } from '../src/raster/draw-image.ts';
import { RasterError } from '../src/raster/raster-error.ts';
import { createSurface, type Surface } from '../src/raster/surface.ts';
import { workLimit } from './work-limit.ts';

const WHITE = { red: 255, green: 255, blue: 255 };

test('cada dibujo de la misma imagen consume el presupuesto compartido incluso al girarla', () => {
  const image = solidImage(1, 1, 0, 0, 0);
  const surface = createSurface(2, 2, WHITE);
  const aligned = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const rotated = { a: 1, b: 1, c: -1, d: 1, e: 1, f: 0 };
  const budget = workLimit(21);
  drawImage(surface, image, aligned, budget);
  expect(() => drawImage(surface, image, rotated, budget)).toThrow(RasterError);
  expect(() => drawImage(surface, image, aligned, budget)).toThrow(RasterError);
});

function solidImage(
  width: number,
  height: number,
  red: number,
  green: number,
  blue: number,
): RasterImage {
  const row = new Uint8Array(width * 3);
  for (let x = 0; x < width; x++) {
    row[x * 3] = red;
    row[x * 3 + 1] = green;
    row[x * 3 + 2] = blue;
  }
  return {
    width,
    height,
    rows() {
      let index = 0;
      return {
        next() {
          if (index >= height) return { done: true, value: undefined };
          index += 1;
          return { done: false, value: row };
        },
      };
    },
  };
}

function pixel(surface: Surface, x: number, y: number): readonly number[] {
  const index = (y * surface.width + x) * 4;
  return [
    surface.pixels[index] ?? -1,
    surface.pixels[index + 1] ?? -1,
    surface.pixels[index + 2] ?? -1,
  ];
}

function rgbaImage(width: number, height: number, row: Uint8Array): RasterImage {
  return {
    width,
    height,
    format: 'rgba-premultiplied',
    rows() {
      let index = 0;
      return {
        next() {
          if (index >= height) return { done: true, value: undefined };
          index += 1;
          return { done: false, value: row };
        },
      };
    },
  };
}

test('dibuja una imagen girada 45 grados en el camino afín general', () => {
  const surface = createSurface(32, 32, WHITE);
  const angle = Math.PI / 4;
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const scale = 4;
  drawImage(surface, solidImage(4, 4, 20, 60, 200), {
    a: cosine * scale,
    b: sine * scale,
    c: -sine * scale,
    d: cosine * scale,
    e: 16 - (cosine * 4 * scale) / 2 + (sine * 4 * scale) / 2,
    f: 16 - (sine * 4 * scale) / 2 - (cosine * 4 * scale) / 2,
  });
  expect(pixel(surface, 16, 16)).toEqual([20, 60, 200]);
  expect(pixel(surface, 1, 1)).toEqual([255, 255, 255]);
});

test('una matriz de imagen singular lanza RasterError', () => {
  const surface = createSurface(4, 4, WHITE);
  expect(() =>
    drawImage(surface, solidImage(2, 2, 0, 0, 0), {
      a: 1,
      b: 2,
      c: 2,
      d: 4,
      e: 0,
      f: 0,
    }),
  ).toThrow(RasterError);
});

test('el camino afín general interseca el polígono real con cada celda', () => {
  const surface = createSurface(4, 4, WHITE);
  drawImage(surface, solidImage(1, 1, 0, 0, 0), {
    a: 2,
    b: 2,
    c: -2,
    d: 2,
    e: 2,
    f: 0,
  });
  for (const [x, y] of [
    [0, 0],
    [3, 0],
    [0, 3],
    [3, 3],
  ] as const) {
    expect(pixel(surface, x, y)).toEqual([255, 255, 255]);
  }
  for (const [x, y] of [
    [1, 1],
    [2, 1],
    [1, 2],
    [2, 2],
  ] as const) {
    expect(pixel(surface, x, y)).toEqual([0, 0, 0]);
  }
  for (const [x, y] of [
    [1, 0],
    [2, 0],
    [0, 1],
    [0, 2],
    [3, 1],
    [3, 2],
    [1, 3],
    [2, 3],
  ] as const) {
    const [red = -1] = pixel(surface, x, y);
    expect(Math.abs(red - 128)).toBeLessThanOrEqual(1);
  }
});

test('la intersección polígono-celda mide una cizalla con áreas fraccionarias', () => {
  const surface = createSurface(5, 3, WHITE);
  drawImage(surface, solidImage(1, 1, 0, 0, 0), {
    a: 2,
    b: 0,
    c: 1,
    d: 1,
    e: 1,
    f: 1,
  });
  for (const [x, y] of [
    [0, 0],
    [4, 0],
    [0, 1],
    [4, 1],
    [0, 2],
    [4, 2],
  ] as const) {
    expect(pixel(surface, x, y)).toEqual([255, 255, 255]);
  }
  const [left = -1] = pixel(surface, 1, 1);
  const [middle = -1] = pixel(surface, 2, 1);
  const [right = -1] = pixel(surface, 3, 1);
  expect(Math.abs(left - 128)).toBeLessThanOrEqual(1);
  expect(middle).toBe(0);
  expect(Math.abs(right - 128)).toBeLessThanOrEqual(1);
});

test('compone alfa premultiplicada en el camino afín general', () => {
  const surface = createSurface(4, 4, WHITE);
  drawImage(surface, rgbaImage(1, 1, Uint8Array.of(128, 0, 0, 128)), {
    a: 2,
    b: 2,
    c: -2,
    d: 2,
    e: 2,
    f: 0,
  });
  const [red = -1, green = -1, blue = -1] = pixel(surface, 1, 1);
  expect(red).toBe(255);
  expect(Math.abs(green - 127)).toBeLessThanOrEqual(1);
  expect(Math.abs(blue - 127)).toBeLessThanOrEqual(1);
});

test('compone alfa premultiplicada al promediar y al orientar', () => {
  const surface = createSurface(1, 1, WHITE);
  const row = Uint8Array.of(255, 0, 0, 255, 0, 0, 0, 0);
  drawImage(surface, rgbaImage(2, 1, row), { a: 0.5, b: 0, c: 0, d: 1, e: 0, f: 0 });
  expect(pixel(surface, 0, 0)).toEqual([255, 128, 128]);

  const rotated = createSurface(2, 2, WHITE);
  drawImage(rotated, rgbaImage(2, 1, row), {
    a: 0,
    b: 1,
    c: -2,
    d: 0,
    e: 2,
    f: 0,
  });
  expect(pixel(rotated, 0, 0)).toEqual([255, 0, 0]);
  expect(pixel(rotated, 1, 0)).toEqual([255, 0, 0]);
  expect(pixel(rotated, 0, 1)).toEqual([255, 255, 255]);
  expect(pixel(rotated, 1, 1)).toEqual([255, 255, 255]);
});

test('una imagen alta reducida a una fila se promedia sin acumular filas', () => {
  const height = 65535;
  const surface = createSurface(32, 1, WHITE);
  const image: RasterImage = {
    width: 1,
    height,
    rows() {
      let index = 0;
      return {
        next() {
          if (index >= height) return { done: true, value: undefined };
          const value = index % 2 === 0 ? 255 : 0;
          index += 1;
          return { done: false, value: Uint8Array.of(value, value, value) };
        },
      };
    },
  };
  drawImage(surface, image, { a: 32, b: 0, c: 0, d: 1 / height, e: 0, f: 0 });
  const [red = -1] = pixel(surface, 16, 0);
  expect(Math.abs(red - 128)).toBeLessThanOrEqual(1);
});

test('rechaza antes de pedir filas una imagen cuyo coste supera el presupuesto', () => {
  const surface = createSurface(4, 4, WHITE);
  let rowsCalled = false;
  const image: RasterImage = {
    width: 65535,
    height: 65535,
    rows() {
      rowsCalled = true;
      throw new Error('No se deben pedir filas');
    },
  };
  expect(() =>
    drawImage(surface, image, { a: 4 / 65535, b: 0, c: 0, d: 4 / 65535, e: 0, f: 0 }),
  ).toThrow(RasterError);
  expect(rowsCalled).toBe(false);
});

test('rechaza antes de pedir filas un giro con coste desmesurado', () => {
  const surface = createSurface(4, 4, WHITE);
  let rowsCalled = false;
  const image: RasterImage = {
    width: 20000,
    height: 20000,
    rows() {
      rowsCalled = true;
      throw new Error('No se deben pedir filas');
    },
  };
  expect(() =>
    drawImage(surface, image, {
      a: 1,
      b: 1,
      c: 1,
      d: 1.000001,
      e: 0,
      f: 0,
    }),
  ).toThrow(RasterError);
  expect(rowsCalled).toBe(false);
});

test('el camino afín general también promedia una trama fina girada', () => {
  const surface = createSurface(8, 8, WHITE);
  const width = 16;
  const height = 16;
  const image: RasterImage = {
    width,
    height,
    rows() {
      let y = 0;
      return {
        next() {
          if (y >= height) return { done: true, value: undefined };
          const row = new Uint8Array(width * 3);
          for (let x = 0; x < width; x++) {
            const value = (x + y) % 2 === 0 ? 0 : 255;
            row[x * 3] = value;
            row[x * 3 + 1] = value;
            row[x * 3 + 2] = value;
          }
          y += 1;
          return { done: false, value: row };
        },
      };
    },
  };
  const angle = Math.PI / 4;
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  drawImage(surface, image, {
    a: cosine * 0.5,
    b: sine * 0.5,
    c: -sine * 0.5,
    d: cosine * 0.5,
    e: 4 - (cosine * width * 0.5) / 2 + (sine * height * 0.5) / 2,
    f: 4 - (sine * width * 0.5) / 2 - (cosine * height * 0.5) / 2,
  });
  const [red = -1] = pixel(surface, 4, 4);
  expect(Math.abs(Math.round(red) - 128)).toBeLessThanOrEqual(4);
});

test('una imagen con máscara fuera de la página no prepara sus rejillas', () => {
  const surface = createSurface(2, 2, WHITE);
  const hugePlane = { width: 2 ** 40, height: 1, rows: () => solidImage(1, 1, 0, 0, 0).rows() };
  const image = { ...solidImage(1, 1, 0, 0, 0), coverage: hugePlane };
  const outside = { a: 1, b: 0, c: 0, d: 1, e: 10, f: 10 };
  drawImage(surface, image, outside, workLimit(0));
  expect(pixel(surface, 0, 0)).toEqual([255, 255, 255]);
});

test('las rejillas de una imagen con máscara se cobran antes de reservarlas', () => {
  const surface = createSurface(2, 2, WHITE);
  const hugePlane = { width: 2 ** 40, height: 1, rows: () => solidImage(1, 1, 0, 0, 0).rows() };
  const image = { ...solidImage(1, 1, 0, 0, 0), coverage: hugePlane };
  const visible = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  expect(() => drawImage(surface, image, visible, workLimit(100))).toThrow(RasterError);
});

test('una imagen inclinada con máscara cubre la superficie con ampliaciones enormes', () => {
  const surface = createSurface(4, 4, WHITE);
  const opaqueRow = new Uint8Array([255, 255]);
  const coverage = {
    width: 2,
    height: 1,
    rows: () => [opaqueRow][Symbol.iterator](),
  };
  const image = { ...solidImage(1, 1, 0, 0, 0), coverage };
  drawImage(surface, image, { a: 1e9, b: 5e8, c: 0, d: 1e9, e: -5e8, f: -7.5e8 });
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) expect(pixel(surface, x, y)).toEqual([0, 0, 0]);
  }
});

test('el dibujo de una imagen se cobra por filas', () => {
  const surface = createSurface(100, 100, WHITE);
  const image = solidImage(10, 1000, 0, 0, 0);

  for (const matrix of [
    { a: 10, b: 0, c: 0, d: 0.1, e: 0, f: 0 },
    { a: 7, b: 7, c: -0.05, d: 0.05, e: 50, f: 0 },
  ]) {
    const charges: number[] = [];
    drawImage(surface, image, matrix, (units) => charges.push(units));
    const total = charges.reduce((sum, units) => sum + units, 0);

    expect(Math.max(...charges)).toBeLessThan(total / 5);
  }
});
