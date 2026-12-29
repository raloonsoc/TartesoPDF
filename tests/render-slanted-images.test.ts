import { expect, test } from 'bun:test';
import type { PdfFixture } from './pdf-builder.ts';
import { renderSpec } from './page-fixtures.ts';

const COLOR = [200, 100, 50] as const;
const TOLERANCE = 1;

function plainPhoto(width: number, height: number): PdfFixture {
  const data = new Uint8Array(width * height * COLOR.length);
  for (let index = 0; index < data.length; index += COLOR.length) data.set(COLOR, index);
  return photo(width, height, data);
}

function photo(width: number, height: number, data: Uint8Array): PdfFixture {
  return {
    dictionary: `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8`,
    data,
  };
}

test.each([
  ['casi plana de lado', 765, 381, '1.5 .0001 0 1.5 0 98.5', [0]],
  ['reducida cien veces', 800, 500, '8 .0008 0 5 0 95', [1, 3, 6]],
] as const)('una foto lisa %s conserva su color', (_, width, height, matrix, columns) => {
  const page = renderSpec({
    content: `q ${matrix} cm /Im Do Q`,
    resources: '<< /XObject << /Im 10 0 R >> >>',
    objects: [[10, plainPhoto(width, height)]],
  });
  expect(page.problems).toEqual([]);
  for (const column of columns) {
    const color = page.colorAt(column, 99);
    for (const [channel, value] of COLOR.entries()) {
      expect(Math.abs((color[channel] ?? 0) - value)).toBeLessThanOrEqual(TOLERANCE);
    }
  }
});

test('una trama fina muy reducida conserva su gris medio', () => {
  const [width, height] = [1536, 320];
  const data = new Uint8Array(width * height * COLOR.length);
  for (let pixel = 0; pixel < width * height; pixel++) {
    if (pixel % 3 === 0) data.fill(255, pixel * COLOR.length, (pixel + 1) * COLOR.length);
  }
  const page = renderSpec({
    content: 'q 8 .00008 0 5 0 95 cm /Im Do Q',
    resources: '<< /XObject << /Im 10 0 R >> >>',
    objects: [[10, photo(width, height, data)]],
  });
  for (const column of [0, 2, 4, 6]) {
    expect(Math.abs((page.colorAt(column, 97)[0] ?? 0) - 85)).toBeLessThanOrEqual(TOLERANCE);
  }
});

test.each(['.0000000000000000000000000000000000000001', '.0000000001', '.00001'])(
  'una foto inclinada %s píxeles se dibuja y conserva su color',
  (slant) => {
    const page = renderSpec({
      content: `q 8 ${slant} 1 8 20 20 cm /Im Do Q`,
      resources: '<< /XObject << /Im 10 0 R >> >>',
      objects: [[10, plainPhoto(32, 32)]],
    });
    expect(page.problems).toEqual([]);
    for (const [channel, value] of COLOR.entries()) {
      const drawn = page.colorAt(24, 24)[channel] ?? 0;
      expect(Math.abs(drawn - value)).toBeLessThanOrEqual(TOLERANCE);
    }
  },
);
