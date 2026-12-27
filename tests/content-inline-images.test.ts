import { describe, expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { createPageImageState, loadInlineImage } from '../src/content/image-cache.ts';
import type { PdfObject } from '../src/cos/objects.ts';
import { buildContentPage, type ContentOptions, interpretContent } from './content-fixtures.ts';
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

  test('sin dibujar imágenes salta los datos comprimidos sin construir la imagen', () => {
    const contents = join(
      'BI /W 1000 /H 1000 /CS /G /BPC 8 /F /Fl ID ',
      deflateSync(GRAY),
      '\nEI',
      FILL,
    );
    const { recording, report } = interpretContent({ contents }, undefined, { drawImages: false });
    expect(report.problems).toEqual([]);
    expect(recording.calls).toEqual(['fill']);
  });

  test('muchos EI sin contenido válido detrás no disparan el tiempo', () => {
    const contents = 'BI /F /CCF ID a EI zz '.repeat(5000);
    const { recording, report } = interpretContent({ contents: contents + FILL });
    expect(report.problemCount).toBeGreaterThan(0);
    expect(recording.calls).toEqual(['fill']);
  });

  test('con CR y LF tras ID lee el LF como dato si así EI queda separado', () => {
    expectImage(draw('/W 1 /H 1 /BPC 8 /CS /G', '', {}, '\r\n', ' EI'), 1, [10, 10, 10]);
  });

  test('con CR y LF tras ID da al filtro el LF si así EI queda donde toca', () => {
    const data = join('abcdefghijk', Uint8Array.of(128));
    const result = draw('/W 11 /H 1 /CS /G /BPC 8 /F /RL', data, {}, '\r\n', ' EI');
    expectImage(result, 11, grayAsRgb(encoder.encode('abcdefghijk')));
  });

  test.each([
    ['sin filtro', '', GRAY],
    ['con Flate', '/F /Fl', deflateSync(GRAY)],
  ])('con CR y LF tras ID y antes de EI, %s, no toca los datos', (_description, filter, data) => {
    const result = draw(`/W 6 /H 1 /CS /G /BPC 8 ${filter}`, data, {}, '\r\n', '\r\nEI');
    expectImage(result, 6, grayAsRgb(GRAY));
  });

  test.each([
    ['W', '1', 'Width', '2', 'A'],
    ['H', '1', 'Height', '2', 'A'],
    ['CS', '/G', 'ColorSpace', '/RGB', 'A'],
    ['BPC', '8', 'BitsPerComponent', '4', 'A'],
    ['D', '[0 1]', 'Decode', '[1 0]', 'A'],
    ['IM', 'false', 'ImageMask', 'true', 'A'],
    ['F', '/AHx', 'Filter', '/Fl', '41>'],
  ])(
    '/%s gana a su nombre completo en cualquier orden',
    (short, shortValue, full, fullValue, data) => {
      const entries = new Map([
        ['W', '1'],
        ['H', '1'],
        ['CS', '/G'],
        ['BPC', '8'],
      ]);
      entries.delete(short);
      const rest = [...entries].map(([key, value]) => `/${key} ${value}`).join(' ');
      const first = `/${short} ${shortValue}`;
      const second = `/${full} ${fullValue}`;
      for (const pair of [`${first} ${second}`, `${second} ${first}`]) {
        const result = draw(`${rest} ${pair}`, data);
        expectImage(result, 1, [65, 65, 65]);
        expect(result.recording.images[0]?.image.height).toBe(1);
      }
    },
  );

  test('/DP gana a /DecodeParms en cualquier orden', () => {
    const first = '/DP << /Predictor 11 >>';
    const second = '/DecodeParms << /Predictor 3 >>';
    for (const pair of [`${first} ${second}`, `${second} ${first}`]) {
      const data = deflateSync(Uint8Array.of(0, 65));
      expectImage(draw(`/W 1 /H 1 /CS /G /F /Fl ${pair}`, data), 1, [65, 65, 65]);
    }
  });

  test('mide una imagen Flate de más de 1 MiB codificado con un EI falso dentro', () => {
    const result = draw('/W 1024 /H 1024 /CS /G /BPC 8 /F /Fl', bigStored(1024 * 1024));
    expect(result.report.problems).toEqual([]);
    expect(result.recording.calls).toEqual(['drawImage', 'fill']);
  });

  test.each([
    ['sin medidor', 'BI /F /CCF ID a EI '],
    ['con los datos dañados', 'BI /W 1 /H 1 /CS /G /F /Fl ID zz EI '],
  ])('muchas imágenes %s no impiden medir las siguientes', (_description, broken) => {
    const contents = join(
      broken.repeat(40),
      'BI /W 64 /H 1 /CS /G /F /Fl ID ',
      bigStored(64),
      '\nEI',
      FILL,
    );
    const { recording } = interpretContent({ contents });
    expect(recording.calls).toEqual(['drawImage', 'fill']);
  });

  test('al agotar el presupuesto de medida no ejecuta lo que queda del stream', () => {
    const broken = 'BI /W 60000 /H 30000 /CS /G /F /Fl ID x EI ';
    const { recording, report } = interpretContent({ contents: broken.repeat(5) + FILL });
    expect(recording.calls).toEqual([]);
    expect(report.problems.at(-1)).toContain('presupuesto');
  });

  test('salta los datos de una imagen Indexed de los recursos aunque no la dibuje', () => {
    const result = draw('/W 6 /H 1 /CS /Pal /BPC 8', GRAY, {
      resources: '<< /ColorSpace << /Pal [/Indexed /DeviceRGB 1 <000000ffffff>] >> >>',
    });
    expect(result.report.problems.filter((problem) => !problem.includes('Indexed'))).toEqual([]);
    expect(result.recording.calls.filter((call) => call === 'fill')).toHaveLength(1);
  });

  test('no gasta presupuesto de caché en imágenes que no guarda', () => {
    const { document } = buildContentPage({ contents: '' });
    const stream = document.createInlineStream(
      {
        kind: 'dictionary',
        entries: new Map<string, PdfObject>([
          ['Subtype', { kind: 'name', value: 'Image' }],
          ['Width', 1],
          ['Height', 1],
          ['ColorSpace', { kind: 'name', value: 'DeviceGray' }],
        ]),
      },
      Uint8Array.of(9),
    );
    const state = createPageImageState();
    loadInlineImage(document, undefined, stream, state);
    expect(state.cachedBytes).toBe(0);
  });
});

function bigStored(length: number): Uint8Array {
  const raw = new Uint8Array(length).fill(128);
  raw.set(encoder.encode(' EI 0 0 1 1 re f %').subarray(0, length), 8);
  return deflateSync(raw, { level: 0 });
}
