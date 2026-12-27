import { describe, expect, test } from 'bun:test';
import { type ColorSpace, DEVICE_GRAY, unitRanges } from '../src/content/color-space.ts';
import { createConvertedRows } from '../src/content/image-color-rows.ts';
import { interpretContent } from './content-fixtures.ts';
import { buildFlatJpeg } from './jpeg-flat.ts';
import type { PdfFixture } from './pdf-builder.ts';

const encoder = new TextEncoder();
const D65 = '/WhitePoint [0.9505 1 1.089]';
const LAB = `[/Lab << ${D65} /Range [-128 127 -128 127] >>]`;
const INVERT = '<< /FunctionType 2 /Domain [0 1] /N 1 /C0 [1] /C1 [0] >>';

function imageRows(
  image: string,
  data: Uint8Array,
  extraObjects: readonly (readonly [number, PdfFixture])[] = [],
) {
  const { recording, report } = interpretContent({
    contents: '/Im Do',
    resources: '<< /XObject << /Im 4 0 R >> >>',
    extraObjects: [
      [4, { dictionary: `/Type /XObject /Subtype /Image ${image}`, data }],
      ...extraObjects,
    ],
  });
  const rows: number[][] = [];
  const source = recording.images[0]?.image;
  const iterator = source?.rows();
  for (let next = iterator?.next(); next !== undefined && !next.done; next = iterator?.next()) {
    rows.push([...next.value]);
  }
  return { rows, problems: report.problems };
}

describe('imágenes Indexed', () => {
  const palette = '[/Indexed /DeviceRGB 3 <000000 FF0000 00FF00 0000FF>]';

  test.each([
    { bits: 1, data: [0b01000000], width: 2, expected: [0, 0, 0, 255, 0, 0] },
    { bits: 2, data: [0b00011011], width: 4, expected: [0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255] },
    { bits: 4, data: [0x32], width: 2, expected: [0, 0, 255, 0, 255, 0] },
    { bits: 8, data: [1, 200], width: 2, expected: [255, 0, 0, 0, 0, 255] },
  ])('no escala las muestras de $bits bits', ({ bits, data, width, expected }) => {
    const result = imageRows(
      `/Width ${width} /Height 1 /BitsPerComponent ${bits} /ColorSpace ${palette}`,
      Uint8Array.from(data),
    );

    expect(result.problems).toEqual([]);
    expect(result.rows).toEqual([[...expected]]);
  });

  test('aplica /Decode antes de buscar en la tabla y respeta las filas', () => {
    const result = imageRows(
      `/Width 2 /Height 2 /BitsPerComponent 2 /Decode [3 0] /ColorSpace ${palette}`,
      Uint8Array.of(0b00010000, 0b10110000),
    );

    expect(result.rows).toEqual([
      [0, 0, 255, 0, 255, 0],
      [255, 0, 0, 0, 0, 0],
    ]);
  });
});

describe('imágenes en espacios con función o CIE', () => {
  test('Separation convierte cada muestra por la función de tinte', () => {
    const result = imageRows(
      `/Width 3 /Height 1 /BitsPerComponent 8 /ColorSpace [/Separation /K /DeviceGray ${INVERT}]`,
      Uint8Array.of(0, 51, 255),
    );

    expect(result.problems).toEqual([]);
    expect(result.rows).toEqual([[255, 255, 255, 204, 204, 204, 0, 0, 0]]);
  });

  test('Lab usa su /Decode propio', () => {
    const result = imageRows(
      `/Width 2 /Height 1 /BitsPerComponent 8 /ColorSpace ${LAB}`,
      Uint8Array.of(0, 128, 128, 255, 128, 128),
    );

    expect(result.rows).toEqual([[0, 0, 0, 255, 255, 255]]);
  });

  test('CalGray aplica /Decode y la conversión', () => {
    const result = imageRows(
      `/Width 2 /Height 1 /BitsPerComponent 8 /Decode [0.25 0] /ColorSpace [/CalGray << ${D65} >>]`,
      Uint8Array.of(0, 255),
    );

    expect(result.rows).toEqual([[137, 137, 137, 0, 0, 0]]);
  });

  test('DeviceN con seis componentes y función de tipo 4', () => {
    const result = imageRows(
      '/Width 3 /Height 1 /BitsPerComponent 8 /ColorSpace [/DeviceN [/A /B /C /D /E /F] /DeviceRGB 10 0 R]',
      Uint8Array.of(0, 0, 0, 255, 0, 51, 0, 0, 0, 255, 0, 51, 0, 0, 0, 0, 255, 0),
      [
        [
          10,
          {
            dictionary: `/FunctionType 4 /Domain [${'0 1 '.repeat(6)}] /Range [0 1 0 1 0 1]`,
            data: encoder.encode('{ 6 3 roll pop pop pop }'),
          },
        ],
      ],
    );

    expect(result.problems).toEqual([]);
    expect(result.rows).toEqual([[255, 0, 51, 255, 0, 51, 0, 255, 0]]);
  });

  test('DeviceN de dos componentes reutiliza colores sin confundirlos', () => {
    const result = imageRows(
      '/Width 4 /Height 1 /BitsPerComponent 8 /ColorSpace [/DeviceN [/A /B] /DeviceRGB 10 0 R]',
      Uint8Array.of(0, 255, 255, 0, 0, 255, 255, 0),
      [
        [
          10,
          {
            dictionary: '/FunctionType 4 /Domain [0 1 0 1] /Range [0 1 0 1 0 1]',
            data: encoder.encode('{ 0 }'),
          },
        ],
      ],
    );

    expect(result.rows).toEqual([[0, 255, 0, 255, 0, 0, 0, 255, 0, 255, 0, 0]]);
  });

  test('una imagen en /None queda transparente', () => {
    const result = imageRows(
      `/Width 2 /Height 1 /BitsPerComponent 8 /ColorSpace [/Separation /None /DeviceGray ${INVERT}]`,
      Uint8Array.of(0, 255),
    );

    expect(result.problems).toEqual([]);
    expect(result.rows).toEqual([[0, 0, 0, 0, 0, 0, 0, 0]]);
  });

  test('premultiplica con /SMask en CalGray y deshace /Matte en la base de Indexed', () => {
    const mask = (matte: string): PdfFixture => ({
      dictionary: `/Type /XObject /Subtype /Image /Width 2 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray ${matte}`,
      data: Uint8Array.of(255, 51),
    });
    const gray = imageRows(
      `/Width 2 /Height 1 /BitsPerComponent 8 /SMask 5 0 R /ColorSpace [/CalGray << ${D65} >>]`,
      Uint8Array.of(64, 64),
      [[5, mask('')]],
    );
    const indexed = imageRows(
      '/Width 2 /Height 1 /BitsPerComponent 8 /SMask 5 0 R /ColorSpace [/Indexed /DeviceRGB 1 <FF0000 330000>]',
      Uint8Array.of(0, 1),
      [[5, mask('/Matte [0 0 0]')]],
    );

    expect(gray.rows).toEqual([[137, 137, 137, 255, 27, 27, 27, 51]]);
    expect(indexed.rows).toEqual([[255, 0, 0, 255, 51, 0, 0, 51]]);
  });

  test('una tabla de Indexed rota cuesta la imagen, no la página', () => {
    const result = imageRows(
      '/Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace [/Indexed /DeviceRGB 1]',
      Uint8Array.of(0),
    );

    expect(result.rows).toEqual([]);
    expect(result.problems).toHaveLength(1);
  });
});

describe('imágenes JPEG de cuatro componentes', () => {
  const image = '/Width 8 /Height 8 /BitsPerComponent 8 /ColorSpace /DeviceCMYK /Filter /DCTDecode';
  const inverted = '/Decode [1 0 1 0 1 0 1 0]';

  test.each([
    { name: 'YCCK de Adobe', transform: 2, samples: [0, 128, 128, 48] },
    { name: 'CMYK de Adobe', transform: 0, samples: [255, 255, 255, 48] },
  ])('$name con /Decode invertido da solo tinta negra', ({ transform, samples }) => {
    const result = imageRows(`${image} ${inverted}`, buildFlatJpeg(samples, transform));

    expect(result.problems).toEqual([]);
    const black = interpretContent({ contents: `0 0 0 ${207 / 255} k 0 0 1 1 re f` });
    const color = black.recording.fills[0]?.color;
    expect(result.rows[0]?.slice(0, 3)).toEqual(Object.values(color ?? {}));
  });

  test('/ColorTransform 1 sin marcador Adobe también complementa C, M e Y', () => {
    const result = imageRows(
      `${image} /DecodeParms << /ColorTransform 1 >>`,
      buildFlatJpeg([255, 128, 128, 0]),
    );

    expect(result.rows[0]?.slice(0, 3)).toEqual([255, 255, 255]);
  });
});

describe('imágenes de 16 bits', () => {
  const sample = Uint8Array.of(0, 1);
  const image = '/Width 1 /Height 1 /BitsPerComponent 16 /ColorSpace';

  test('Indexed usa la muestra entera como índice', () => {
    const result = imageRows(`${image} [/Indexed /DeviceRGB 1 <000000FF0000>]`, sample);

    expect(result.rows).toEqual([[255, 0, 0]]);
  });

  test('la función de tinte recibe la muestra con toda su precisión', () => {
    const result = imageRows(`${image} [/Separation /K /DeviceGray 10 0 R]`, sample, [
      [
        10,
        {
          dictionary: '/FunctionType 4 /Domain [0 1] /Range [0 1]',
          data: encoder.encode('{ 0 gt { 1 } { 0 } ifelse }'),
        },
      ],
    ]);

    expect(result.rows).toEqual([[255, 255, 255]]);
  });
});

test('un ICCBased de tres componentes usa su /Range antes de su alternativo', () => {
  const result = imageRows(
    '/Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace [/ICCBased 10 0 R]',
    Uint8Array.of(255, 128, 128),
    [
      [
        10,
        {
          dictionary: '/N 3 /Alternate /DeviceRGB /Range [0 100 -128 127 -128 127]',
          data: new Uint8Array(0),
        },
      ],
    ],
  );

  expect(result.rows).toEqual([[255, 0, 0]]);
});

test('/Decode recorta el resultado de interpolar y no sus extremos', () => {
  const result = imageRows(
    '/Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray /Decode [0 4.04762]',
    Uint8Array.of(63),
  );

  expect(result.rows).toEqual([[255, 255, 255]]);
});

describe('caché de colores de imagen', () => {
  function convert(components: number, pixels: readonly number[][], alphas?: readonly number[]) {
    let evaluations = 0;
    const space: ColorSpace = {
      kind: 'tint',
      components,
      ranges: unitRanges(components),
      alternate: DEVICE_GRAY,
      tints: new Float64Array(components),
      outputs: new Float64Array(1),
      transform: {
        inputCount: components,
        outputCount: 1,
        evaluate(inputs, outputs, offset) {
          evaluations += 1;
          outputs[offset] = inputs[components - 1] ?? 0;
        },
      },
    };
    const masks =
      alphas === undefined
        ? undefined
        : {
            width: pixels.length,
            height: 1,
            matte: new Array<number>(components).fill(0),
            declared: { width: pixels.length, height: 1 },
            rows: () => [Uint8Array.from(alphas)].values(),
          };
    const row = createConvertedRows(
      pixels.length,
      space,
      [...unitRanges(components)],
      [Uint8Array.from(pixels.flat())].values(),
      masks,
    ).next().value;
    return { evaluations, row: [...(row ?? [])] };
  }

  test('con cinco componentes recuerda más de un color y compara todos', () => {
    const first = [0, 0, 0, 0, 255];
    const second = [255, 0, 0, 0, 0];
    const third = [0, 0, 0, 0, 0];
    const result = convert(5, [first, second, first, second, third]);

    expect(result.row).toEqual([255, 255, 255, 0, 0, 0, 255, 255, 255, 0, 0, 0, 0, 0, 0]);
    expect(result.evaluations).toBe(3);
  });

  test('con /Matte también reutiliza colores y distingue el alfa', () => {
    const result = convert(1, [[51], [51], [51], [51]], [255, 51, 255, 51]);

    expect(result.row).toEqual([51, 51, 51, 255, 51, 51, 51, 51, 51, 51, 51, 255, 51, 51, 51, 51]);
    expect(result.evaluations).toBe(2);
  });
});
