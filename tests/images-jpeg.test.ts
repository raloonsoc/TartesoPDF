import { expect, test } from 'bun:test';
import { ImageError } from '../src/images/image-error.ts';
import { decodeJpeg } from '../src/images/jpeg.ts';
import {
  bytesFromBase64,
  CMYK_BASELINE,
  CMYK_PROGRESSIVE,
  GRAY_BASELINE,
  PROGRESSIVE_RGB_420,
  PROGRESSIVE_SMOOTH_420,
  RESTART_RGB,
  ycckWhiteBaseline,
} from './jpeg-fixtures.ts';

function decodeRows(base64: string): { width: number; height: number; rows: Uint8Array[] } {
  const image = decodeJpeg(bytesFromBase64(base64));
  const iterator = image.rows();
  const rows: Uint8Array[] = [];
  for (let next = iterator.next(); !next.done; next = iterator.next()) rows.push(next.value);
  return { width: image.width, height: image.height, rows };
}

function pixel(
  image: { width: number; rows: readonly Uint8Array[] },
  components: number,
  x: number,
  y: number,
): readonly number[] {
  const row = image.rows[y] ?? new Uint8Array(0);
  return [...row.subarray(x * components, (x + 1) * components)];
}

test('decodifica un JPEG gris baseline con sus dos tonos conocidos', () => {
  const image = decodeRows(GRAY_BASELINE);
  expect(image.width).toBe(16);
  expect(image.height).toBe(16);
  expect(image.rows).toHaveLength(16);
  expect(pixel(image, 1, 2, 8)[0]).toBeCloseTo(32, -1);
  expect(pixel(image, 1, 12, 8)[0]).toBeCloseTo(224, -1);
});

test('un JPEG progresivo en color con submuestreo 4:2:0 conserva sus colores', () => {
  const image = decodeRows(PROGRESSIVE_RGB_420);
  expect(image.width).toBe(32);
  expect(image.height).toBe(32);
  const red = pixel(image, 3, 6, 6);
  const green = pixel(image, 3, 26, 6);
  const blue = pixel(image, 3, 6, 26);
  const yellow = pixel(image, 3, 26, 26);
  expect(Math.abs((red[0] ?? 0) - 255)).toBeLessThanOrEqual(8);
  expect(red[1]).toBeLessThanOrEqual(8);
  expect(red[2]).toBeLessThanOrEqual(8);
  expect(Math.abs((green[1] ?? 0) - 255)).toBeLessThanOrEqual(8);
  expect(green[0]).toBeLessThanOrEqual(8);
  expect(green[2]).toBeLessThanOrEqual(8);
  expect(Math.abs((blue[2] ?? 0) - 255)).toBeLessThanOrEqual(8);
  expect(blue[0]).toBeLessThanOrEqual(8);
  expect(blue[1]).toBeLessThanOrEqual(8);
  expect(Math.abs((yellow[0] ?? 0) - 255)).toBeLessThanOrEqual(8);
  expect(Math.abs((yellow[1] ?? 0) - 255)).toBeLessThanOrEqual(8);
  expect(yellow[2]).toBeLessThanOrEqual(8);
});

test('un JPEG progresivo con degradado y ejecuciones EOB conserva la imagen', () => {
  const image = decodeRows(PROGRESSIVE_SMOOTH_420);
  expect(image.width).toBe(40);
  expect(image.height).toBe(24);
  for (const [x, y] of [
    [0, 0],
    [39, 0],
    [0, 23],
    [39, 23],
    [20, 12],
  ] as const) {
    const expectedRed = Math.round((255 * x) / 39);
    const expectedGreen = Math.round((255 * y) / 23);
    const actual = pixel(image, 3, x, y);
    expect(Math.abs((actual[0] ?? 0) - expectedRed)).toBeLessThanOrEqual(15);
    expect(Math.abs((actual[1] ?? 0) - expectedGreen)).toBeLessThanOrEqual(15);
    expect(Math.abs((actual[2] ?? 0) - 128)).toBeLessThanOrEqual(15);
  }
});

test('decodifica un JPEG baseline con marcadores de reinicio', () => {
  const image = decodeRows(RESTART_RGB);
  expect(image.width).toBe(32);
  expect(image.height).toBe(16);
  const left = pixel(image, 3, 6, 8);
  const right = pixel(image, 3, 26, 8);
  expect(Math.abs((left[0] ?? 0) - 200)).toBeLessThanOrEqual(10);
  expect(Math.abs((left[1] ?? 0) - 40)).toBeLessThanOrEqual(10);
  expect(Math.abs((left[2] ?? 0) - 20)).toBeLessThanOrEqual(10);
  expect(Math.abs((right[0] ?? 0) - 20)).toBeLessThanOrEqual(10);
  expect(Math.abs((right[1] ?? 0) - 60)).toBeLessThanOrEqual(10);
  expect(Math.abs((right[2] ?? 0) - 220)).toBeLessThanOrEqual(10);
});

test('decodifica CMYK Adobe en cuatro componentes sin invertir en el módulo de imágenes', () => {
  const image = decodeRows(CMYK_BASELINE);
  const cyan = pixel(image, 4, 3, 3);
  const black = pixel(image, 4, 12, 12);
  expect(Math.abs((cyan[3] ?? 0) - 255)).toBeLessThanOrEqual(12);
  expect(Math.abs((black[3] ?? 0) - 0)).toBeLessThanOrEqual(12);
  expect(Math.abs((cyan[0] ?? 0) - 0)).toBeLessThanOrEqual(12);
});

test('decodifica un JPEG progresivo CMYK de cuatro componentes', () => {
  const image = decodeRows(CMYK_PROGRESSIVE);
  expect(image.width).toBe(16);
  expect(image.height).toBe(16);
  expect(image.rows).toHaveLength(16);
  const cyan = pixel(image, 4, 3, 3);
  const black = pixel(image, 4, 12, 12);
  expect(cyan[0]).toBeLessThanOrEqual(15);
  expect(cyan[3]).toBeGreaterThanOrEqual(240);
  expect(black[3]).toBeLessThanOrEqual(15);
});

test('rechaza un JPEG progresivo que supera el tope de coeficientes antes de reservar', () => {
  const bytes = bytesFromBase64(PROGRESSIVE_RGB_420);
  let offset = 2;
  while (offset + 1 < bytes.length && !(bytes[offset] === 0xff && bytes[offset + 1] === 0xc2)) {
    offset += 1;
  }
  const modified = bytes.slice();
  modified[offset + 5] = 0x40;
  modified[offset + 6] = 0x00;
  modified[offset + 7] = 0x40;
  modified[offset + 8] = 0x00;
  const image = decodeJpeg(modified);
  expect(() => image.rows().next()).toThrow(ImageError);
});

test('un JPEG baseline truncado a mitad del scan lanza ImageError', () => {
  const truncated = bytesFromBase64(GRAY_BASELINE).subarray(0, 220);
  expect(() => {
    const image = decodeJpeg(truncated);
    const iterator = image.rows();
    while (!iterator.next().done) {}
  }).toThrow(ImageError);
});

test('decodifica YCCK con APP14 Adobe transform 2 a CMYK con C, M e Y complementados', () => {
  const image = decodeJpeg(ycckWhiteBaseline());
  expect(image.width).toBe(8);
  expect(image.height).toBe(8);
  expect(image.components).toBe(4);
  const row = image.rows().next();
  expect(row.done).toBe(false);
  expect([...(row.value?.subarray(0, 4) ?? [])]).toEqual([0, 0, 0, 255]);
});

test('un JPEG truncado lanza ImageError y no infinito', () => {
  const truncated = bytesFromBase64(PROGRESSIVE_RGB_420).subarray(0, 120);
  expect(() => {
    const image = decodeJpeg(truncated);
    const iterator = image.rows();
    while (!iterator.next().done) {}
  }).toThrow(ImageError);
});

test('rechaza dimensiones desmesuradas antes de reservar', () => {
  const bytes = bytesFromBase64(GRAY_BASELINE);
  let offset = 2;
  while (offset + 1 < bytes.length && !(bytes[offset] === 0xff && bytes[offset + 1] === 0xc0)) {
    offset += 1;
  }
  const modified = bytes.slice();
  modified[offset + 5] = 0xff;
  modified[offset + 6] = 0xff;
  modified[offset + 7] = 0xff;
  modified[offset + 8] = 0xff;
  expect(() => decodeJpeg(modified)).toThrow(ImageError);
});
