import { describe, expect, test } from 'bun:test';
import type { PdfFixture } from './pdf-builder.ts';
import { renderSpec, stream } from './page-fixtures.ts';

const CALCULATOR = '/FunctionType 4 /Domain [0 1] /Range [0 1]';

function exponential(from: number, to: number): string {
  return `<< /FunctionType 2 /Domain [0 1] /C0 [${from}] /C1 [${to}] /N 1 >>`;
}

function grays(length: number, fn: PdfFixture): (column: number) => number {
  const { colorAt, problems } = renderSpec({
    content: '/S sh',
    resources: '<< /Shading << /S 10 0 R >> >>',
    objects: [
      [
        10,
        `<< /ShadingType 2 /ColorSpace /DeviceGray /Coords [0 0 ${length} 0] /Function 11 0 R /Extend [true true] >>`,
      ],
      [11, fn],
    ],
  });
  expect(problems).toEqual([]);
  return (column) => colorAt(column, 50)[0] ?? -1;
}

describe('funciones que una tabla no puede representar', () => {
  test('un escalón se decide en la posición exacta del píxel', () => {
    const gray = grays(5, stream('{ 0.3 lt { 0 } { 1 } ifelse }', CALCULATOR));

    expect(gray(0)).toBe(0);
    expect(gray(1)).toBe(255);
  });

  test('una onda más fina que la tabla conserva cada valor', () => {
    const radians = Math.PI / 180;
    const gray = grays(97, stream('{ 5898240 mul sin 1 add 2 div }', CALCULATOR));

    for (const column of [3, 20, 41, 66, 90]) {
      const angle = ((column + 0.5) / 97) * 5_898_240;
      const expected = ((Math.sin((angle % 360) * radians) + 1) / 2) * 255;
      expect(Math.abs(gray(column) - expected)).toBeLessThanOrEqual(1);
    }
  });

  test('un salto entre dos tramos cae en su píxel', () => {
    const functions = `[${exponential(0, 0.2)} ${exponential(0.8, 1)}]`;
    const gray = grays(
      5,
      `<< /FunctionType 3 /Domain [0 1] /Bounds [0.3] /Encode [0 1 0 1] /Functions ${functions} >>`,
    );

    expect(gray(0)).toBe(17);
    expect(gray(1)).toBe(204);
  });

  test('una función muestreada con dientes finos no se suaviza', () => {
    const samples = Uint8Array.from({ length: 4096 }, (_, index) => (index % 2) * 255);
    const gray = grays(100, {
      dictionary:
        '/FunctionType 0 /Domain [0 1] /Range [0 1] /Size [4096] /BitsPerSample 8 /Order 1',
      data: samples,
    });

    for (const column of [0, 13, 58, 99]) {
      const position = ((column + 0.5) / 100) * 4095;
      const part = position % 2;
      const expected = (part <= 1 ? part : 2 - part) * 255;
      expect(Math.abs(gray(column) - expected)).toBeLessThanOrEqual(1);
    }
  });
});

test('un degradado suave por tramos sigue la recta que describe', () => {
  const functions = `[${exponential(0, 0.5)} ${exponential(0.5, 1)}]`;
  const gray = grays(
    100,
    `<< /FunctionType 3 /Domain [0 1] /Bounds [0.25] /Encode [0 1 0 1] /Functions ${functions} >>`,
  );
  const expected = (t: number) => (t < 0.25 ? 2 * t : 0.5 + ((t - 0.25) / 0.75) * 0.5) * 255;

  for (const column of [0, 12, 24, 25, 60, 99]) {
    expect(Math.abs(gray(column) - expected((column + 0.5) / 100))).toBeLessThanOrEqual(1);
  }
});
