import { describe, expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { type ContentOptions, interpretContent } from './content-fixtures.ts';
import { encodeAscii85, encodeLzw } from './filter-fixtures.ts';
import { bytesFromBase64, GRAY_BASELINE } from './jpeg-fixtures.ts';

const encoder = new TextEncoder();
const FILL = '\n0 0 10 10 re f';
const GRAY = Uint8Array.from(encoder.encode(' EI Q\n'));

function join(...chunks: (string | Uint8Array)[]): Uint8Array {
  return Buffer.concat(
    chunks.map((chunk) => (typeof chunk === 'string' ? encoder.encode(chunk) : chunk)),
  );
}

function hex(data: Uint8Array): string {
  return `${Buffer.from(data).toString('hex')}>`;
}

function draw(
  dictionary: string,
  data: string | Uint8Array,
  options: Omit<ContentOptions, 'contents'> = {},
  separator = ' ',
  end = '\nEI',
) {
  const contents = join(`BI ${dictionary} ID${separator}`, data, end, FILL);
  const { recording, report } = interpretContent({ ...options, contents });
  return { recording, report };
}

function expectImage(
  result: ReturnType<typeof draw>,
  width: number,
  expected: readonly number[],
): void {
  expect(result.report.problems).toEqual([]);
  expect(result.recording.calls).toEqual(['drawImage', 'fill']);
  const image = result.recording.images[0]?.image;
  expect(image?.width).toBe(width);
  expect([...(image?.rows().next().value ?? [])]).toEqual([...expected]);
}

const grayAsRgb = (data: Uint8Array) => [...data].flatMap((level) => [level, level, level]);

describe('imágenes en línea', () => {
  test.each([
    ['un espacio', ' '],
    ['un salto de línea', '\n'],
    ['CR y LF', '\r\n'],
  ])('dibuja datos sin filtro que contienen EI tras %s', (_description, separator) => {
    const result = draw('/W 6 /H 1 /CS /G /BPC 8', GRAY, {}, separator);
    expectImage(result, 6, grayAsRgb(GRAY));
  });

  test.each([
    ['AHx', '/AHx', encoder.encode(hex(GRAY))],
    ['A85', '/A85', encodeAscii85(GRAY)],
    ['LZW', '/LZW', encodeLzw(GRAY)],
    ['Fl', '/Fl', deflateSync(GRAY)],
    ['Fl sin comprimir, con EI dentro', '/Fl', deflateSync(GRAY, { level: 0 })],
    ['RL', '/RL', join(Uint8Array.of(GRAY.length - 1), GRAY, Uint8Array.of(128))],
    ['A85 y Fl encadenados', '[/A85 /Fl]', encodeAscii85(deflateSync(GRAY))],
    ['nombres completos', '[/ASCIIHexDecode /FlateDecode]', encoder.encode(hex(deflateSync(GRAY)))],
  ])('decodifica el filtro %s', (_description, filter, data) => {
    expectImage(draw(`/W 6 /H 1 /CS /G /BPC 8 /F ${filter}`, data), 6, grayAsRgb(GRAY));
  });

  test('decodifica DCT detrás de ASCII85', () => {
    const data = encodeAscii85(bytesFromBase64(GRAY_BASELINE));
    const result = draw('/W 16 /H 16 /CS /G /BPC 8 /F [/A85 /DCT]', data);
    expect(result.report.problems).toEqual([]);
    expect(result.recording.calls).toEqual(['drawImage', 'fill']);
  });

  test('aplica el predictor de /DP', () => {
    const data = deflateSync(Uint8Array.of(1, 10, 1, 1));
    const result = draw('/W 3 /H 1 /CS /G /BPC 8 /F /Fl /DP << /Predictor 11 /Columns 3 >>', data);
    expectImage(result, 3, grayAsRgb(Uint8Array.of(10, 11, 12)));
  });

  test.each([
    ['/RGB', Uint8Array.of(255, 0, 0), [255, 0, 0]],
    ['/CMYK', Uint8Array.of(0, 255, 255, 0), [255, 0, 0]],
    ['/DeviceGray', Uint8Array.of(9), [9, 9, 9]],
  ])('admite el espacio de color %s', (space, data, expected) => {
    expectImage(draw(`/W 1 /H 1 /CS ${space} /BPC 8`, data), 1, expected);
  });

  test('toma de los recursos un espacio de color con nombre', () => {
    const data = Uint8Array.of(32, 69, 73, 32, 7, 8);
    const result = draw('/W 2 /H 1 /CS /Mio /BPC 8', data, {
      resources: '<< /ColorSpace << /Mio [/CalRGB << /WhitePoint [1 1 1] >>] >> >>',
    });
    expectImage(result, 2, [...data]);
  });

  test('admite EI pegado al fin del filtro', () => {
    const result = draw('/W 1 /H 1 /CS /G /BPC 8 /F /AHx', '41>', {}, ' ', 'EI');
    expectImage(result, 1, [65, 65, 65]);
  });

  test('sin fin de filtro busca un EI seguido de contenido válido', () => {
    const data = join(' EI ', Uint8Array.of(0, 200, 41, 62), ' x');
    const result = draw('/W 8 /H 1 /IM true /F /CCF', data);
    expect(result.recording.calls).toEqual(['fill']);
    expect(result.report.problems).toHaveLength(1);
  });

  test.each([
    ['una máscara', '/W 8 /H 1 /IM true'],
    ['menos datos que los declarados', '/W 80 /H 80 /CS /G /BPC 8'],
    ['sin /H', '/W 1 /CS /G /BPC 8'],
    ['dimensiones desmesuradas', '/W 100000000 /H 100000000 /CS /G /BPC 8'],
  ])('con %s cuesta solo la imagen', (_description, dictionary) => {
    const result = draw(dictionary, 'a');
    expect(result.recording.calls).toEqual(['fill']);
    expect(result.report.problems).toHaveLength(1);
  });

  test('anota una imagen sin EI', () => {
    const { report } = interpretContent({ contents: 'BI /W 1 ID abc' });
    expect(report.problems).toEqual(['Imagen en línea sin EI']);
  });

  test('la extracción de texto la salta sin decodificarla', () => {
    const { recording, report } = interpretContent(
      { contents: 'BI /W 1 /H 1 /CS /G /BPC 8 ID a EI' },
      undefined,
      { drawImages: false },
    );
    expect(report.problems).toEqual([]);
    expect(recording.images).toEqual([]);
  });

  test('muchos EI sin contenido válido detrás no disparan el tiempo', () => {
    const contents = 'BI /F /CCF ID a EI zz '.repeat(5000);
    const { report } = interpretContent({ contents: contents + FILL });
    expect(report.problemCount).toBeGreaterThan(0);
  });
});
