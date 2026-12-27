import { describe, expect, test } from 'bun:test';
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
  ])('$name con /Decode invertido da un gris oscuro', ({ transform, samples }) => {
    const result = imageRows(`${image} ${inverted}`, buildFlatJpeg(samples, transform));

    expect(result.problems).toEqual([]);
    expect(result.rows[0]?.slice(0, 3)).toEqual([48, 48, 48]);
  });

  test('/ColorTransform 1 sin marcador Adobe también complementa C, M e Y', () => {
    const result = imageRows(
      `${image} /DecodeParms << /ColorTransform 1 >>`,
      buildFlatJpeg([255, 128, 128, 0]),
    );

    expect(result.rows[0]?.slice(0, 3)).toEqual([255, 255, 255]);
  });
});
