import { describe, expect, test } from 'bun:test';
import { fromBase64 } from './ccitt-fixtures.ts';
import { interpretContent } from './content-fixtures.ts';
import { box, concatBytes, jp2, uint } from './jpx-builder.ts';
import { QUAD_REVERSIBLE } from './jpx-fixtures.ts';

const RED_SAMPLES = 0;
const GREEN_SAMPLES = 1;
const BLUE_SAMPLES = 2;
const OCHRE_SAMPLES = 3;

function codestream(): Uint8Array {
  const file = fromBase64(QUAD_REVERSIBLE);
  const start = file.findIndex((byte, index) => byte === 0xff && file[index + 1] === 0x4f);
  return file.subarray(start);
}

function cielab(...parameters: readonly number[]): Uint8Array {
  const words = parameters.map((value) => Uint8Array.from(uint(value, 4)));
  return jp2(codestream(), box('colr', [1, 0, 0], uint(14, 4), concatBytes(...words)));
}

function ranges(
  [lightness, lightnessOffset]: readonly [number, number],
  [a, aOffset]: readonly [number, number],
  [b, bOffset]: readonly [number, number],
  illuminant = 0x00443530,
): readonly number[] {
  return [lightness, lightnessOffset, a, aOffset, b, bOffset, illuminant];
}

const GRAYS = ranges([100, 0], [0, 0], [0, 0]);

function draw(data: Uint8Array, entries = '') {
  const { recording, report } = interpretContent({
    contents: '/Im Do',
    resources: '<< /XObject << /Im 4 0 R >> >>',
    extraObjects: [
      [
        4,
        {
          dictionary: `/Type /XObject /Subtype /Image /Width 32 /Height 24 /Filter /JPXDecode ${entries}`,
          data,
        },
      ],
    ],
  });
  const rows: number[][] = [];
  const iterator = recording.images[0]?.image.rows();
  for (let next = iterator?.next(); next !== undefined && !next.done; next = iterator?.next()) {
    rows.push([...next.value]);
  }
  const pixel = (quadrant: number) => {
    const x = quadrant % 2 === 0 ? 7 : 24;
    const y = quadrant < 2 ? 5 : 18;
    return rows[y]?.slice(x * 3, x * 3 + 3) ?? [];
  };
  return { pixel, problems: report.problems };
}

function expectColor(actual: readonly number[], expected: readonly number[]): void {
  expect(actual).toHaveLength(expected.length);
  for (const [channel, value] of expected.entries()) {
    expect(Math.abs((actual[channel] ?? -9) - value)).toBeLessThanOrEqual(1);
  }
}

describe('JPEG 2000 en CIELab', () => {
  test('sin parámetros usa los rangos y desplazamientos de la norma', () => {
    const { pixel, problems } = draw(cielab());
    expect(problems).toEqual([]);
    expectColor(pixel(RED_SAMPLES), [0, 255, 255]);
    expectColor(pixel(BLUE_SAMPLES), [0, 37, 0]);
    expectColor(pixel(OCHRE_SAMPLES), [194, 187, 255]);
  });

  test('usa los rangos que declara la imagen', () => {
    const { pixel } = draw(cielab(...GRAYS));
    expectColor(pixel(RED_SAMPLES), [255, 255, 255]);
    expectColor(pixel(GREEN_SAMPLES), [0, 0, 0]);
    expectColor(pixel(OCHRE_SAMPLES), [194, 194, 194]);
  });

  test('resta el desplazamiento declarado', () => {
    const { pixel } = draw(cielab(...ranges([100, 55], [0, 0], [0, 0])));
    expectColor(pixel(RED_SAMPLES), [194, 194, 194]);
  });

  test.each([
    ['D65', 0x00443635],
    ['6500 K', 0x43540000 + 6500],
  ])('adapta desde el iluminante %s', (_, illuminant) => {
    const { pixel } = draw(cielab(...ranges([100, 0], [170, 128], [200, 96], illuminant)));
    expectColor(pixel(OCHRE_SAMPLES), [185, 188, 255]);
  });

  test('con /ColorSpace en el diccionario manda este', () => {
    const { pixel, problems } = draw(
      cielab(),
      '/ColorSpace [/Lab << /WhitePoint [0.9505 1 1.089] >>]',
    );
    expect(problems).toEqual([]);
    expectColor(pixel(RED_SAMPLES), [0, 255, 255]);
    expectColor(pixel(GREEN_SAMPLES), [0, 0, 149]);
  });
});
