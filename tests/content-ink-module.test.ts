import { expect, test } from 'bun:test';
import { writeCmykRgb, writeCmykRow } from '../src/content/device-cmyk.ts';

const LEVELS = [0, 1, 31, 32, 63, 64, 100, 127, 128, 159, 191, 192, 223, 224, 254, 255];
const MAX_LEVEL = 255;
const LONG_ROW = 40_000;

function colorByColor(row: Uint8Array): Uint8Array {
  const rgb = new Float64Array(3);
  const expected = new Uint8Array((row.length / 4) * 3);
  for (let pixel = 0; pixel < row.length / 4; pixel++) {
    const [cyan = 0, magenta = 0, yellow = 0, black = 0] = row.subarray(4 * pixel);
    writeCmykRgb(cyan / MAX_LEVEL, magenta / MAX_LEVEL, yellow / MAX_LEVEL, black / MAX_LEVEL, rgb);
    for (const [channel, value] of rgb.entries()) {
      expected[3 * pixel + channel] = Math.round(value * MAX_LEVEL);
    }
  }
  return expected;
}

function converted(row: Uint8Array): Uint8Array {
  const output = new Uint8Array((row.length / 4) * 3);
  writeCmykRow(row, output, row.length / 4);
  return output;
}

test('una fila de tintas da el mismo color que cada tinta por separado', () => {
  const row = Uint8Array.from(
    LEVELS.flatMap((cyan) =>
      LEVELS.flatMap((magenta) =>
        LEVELS.flatMap((yellow) => LEVELS.flatMap((black) => [cyan, magenta, yellow, black])),
      ),
    ),
  );

  expect(converted(row)).toEqual(colorByColor(row));
});

test('una fila más larga que la memoria del módulo se convierte entera', () => {
  const row = Uint8Array.from({ length: 4 * LONG_ROW }, (_, index) => (index * 2_654_435) >>> 13);

  expect(converted(row)).toEqual(colorByColor(row));
});

test('una fila vacía no escribe nada', () => {
  expect(converted(new Uint8Array(0))).toEqual(new Uint8Array(0));
});
