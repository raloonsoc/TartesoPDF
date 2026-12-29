import { expect, test } from 'bun:test';
import type { DrawImage } from '../src/content/draw-target.ts';
import { encodeGrayJpeg } from './cold/jpeg-encoder.ts';
import { interpretContent } from './content-fixtures.ts';
import { openPage } from './page-fixtures.ts';
import type { PdfFixture } from './pdf-builder.ts';

const SIDE = 64;
const TOLERANCE = 2;
const GRAY = `/Type /XObject /Subtype /Image /Width ${SIDE} /Height ${SIDE} /ColorSpace /DeviceGray /BitsPerComponent 8`;
const SAMPLES = Uint8Array.from({ length: SIDE * SIDE }, (_, index) => {
  const x = index % SIDE;
  const y = Math.floor(index / SIDE);
  return 40 + 2 * x + y;
});
const PHOTO = encodeGrayJpeg(SAMPLES, SIDE, SIDE);

type Extra = readonly [number, PdfFixture];

function drawn(entries: string, extra: readonly Extra[] = [], before = ''): DrawImage | undefined {
  const photo: Extra = [4, { dictionary: `${GRAY} /Filter /DCTDecode ${entries}`, data: PHOTO }];
  const { recording, report } = interpretContent({
    contents: `${before} 10 0 0 10 0 0 cm /Im Do`,
    resources: '<< /XObject << /Im 4 0 R >> /ExtGState << /T 6 0 R >> >>',
    extraObjects: [photo, ...extra],
  });
  expect(report.problemCount).toBe(0);
  return recording.images[0]?.image;
}

function mask(fill: number, last = fill): Extra {
  const data = new Uint8Array(SIDE * SIDE).fill(fill);
  data[data.length - 1] = last;
  return [5, { dictionary: GRAY, data }];
}

test('una foto ofrece versiones reducidas y su caché devuelve siempre la misma', () => {
  const image = drawn('');
  const half = image?.averaged?.(1);

  expect(half).toMatchObject({ width: 32, height: 32, format: 'rgb' });
  expect(image?.averaged?.(1)).toBe(half);
  expect(half?.rows().next().value?.length).toBe(32 * 3);
});

test('una máscara suave llena no cambia la foto', () => {
  const image = drawn('/SMask 5 0 R', [mask(255)]);

  expect(image?.format).toBe('rgb');
  expect(image?.averaged?.(1)?.width).toBe(32);
});

test('una máscara suave con una sola muestra distinta se aplica', () => {
  const image = drawn('/SMask 5 0 R', [mask(255, 254)]);

  expect(image?.format).toBe('rgba-premultiplied');
  expect(image?.averaged).toBeUndefined();
});

test('una función de transferencia no se salta con la versión reducida', () => {
  const invert: Extra = [6, '<< /TR << /FunctionType 2 /Domain [0 1] /C0 [1] /C1 [0] /N 1 >> >>'];

  const image = drawn('', [invert], '/T gs');

  expect(image?.averaged).toBeUndefined();
  expect(image?.rows().next().value?.[0]).toBeGreaterThan(200);
});

test('una foto dibujada a un cuarto de su tamaño muestra la media de sus píxeles', () => {
  const { surface, problems } = openPage({
    content: '16 0 0 16 20 30 cm /Im Do',
    resources: '<< /XObject << /Im 10 0 R >> >>',
    objects: [[10, { dictionary: `${GRAY} /Filter /DCTDecode`, data: PHOTO }]],
  }).renderPage(0, 100);

  expect(problems).toEqual([]);
  for (const [x, y] of [
    [0, 0],
    [5, 3],
    [15, 15],
  ] as const) {
    const row = surface.height - 30 - 16 + y;
    const actual = surface.pixels[(row * surface.width + 20 + x) * 4] ?? -1;
    const expected = 40 + 2 * (4 * x + 1.5) + 4 * y + 1.5;
    expect(Math.abs(actual - expected)).toBeLessThanOrEqual(TOLERANCE);
  }
});
