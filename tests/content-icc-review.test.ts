import { describe, expect, spyOn, test } from 'bun:test';
import { createProfileRows } from '../src/content/profile-transform.ts';
import { CosDocument } from '../src/cos/document.ts';
import { interpretContent } from './content-fixtures.ts';
import {
  type CurveFixture,
  grayProfile,
  profileStream,
  rgbProfile,
  SRGB_CURVE,
  SRGB_PRIMARIES,
} from './icc-builder.ts';
import { form, openPage, stream } from './page-fixtures.ts';
import type { PdfFixture } from './pdf-builder.ts';

const LAB_ALTERNATE = '/Alternate [/Lab << /WhitePoint [0.9642 1 0.8249] >>]';
const ADOBE_BROWN = [170, 102, 43];
const PLAIN_BROWN = [153, 102, 51];
const LINEAR: CurveFixture = { kind: 'curv', values: [] };

function image(entries: string, data: readonly number[]): PdfFixture {
  return {
    dictionary: `/Type /XObject /Subtype /Image /Height 1 ${entries}`,
    data: Uint8Array.from(data),
  };
}

function draw(
  contents: string,
  resources: string,
  extraObjects: readonly (readonly [number, PdfFixture])[] = [],
) {
  const { recording, report } = interpretContent({ contents, resources, extraObjects });
  return {
    fills: recording.fills.map(({ color }) => [color.red, color.green, color.blue]),
    images: recording.images.map((call) => {
      const row = call.image.rows().next();
      return row.done === true ? [] : [...row.value];
    }),
    problems: report.problems,
  };
}

describe('el tope de perfiles por página', () => {
  const ids = Array.from({ length: 65 }, (_, index) => index);
  const spaces = ids.map((index) => `/P${index} [/ICCBased ${10 + index} 0 R]`).join(' ');
  const selectAll = ids.map((index) => `/P${index} cs`).join(' ');
  const paint = '0.6 0.4 0.2 sc 0 0 100 100 re f';

  function twoPages(shared: boolean, first: string, second: string, extraSpaces = '') {
    const own = `<< /ColorSpace << /P64 [/ICCBased 74 0 R] ${extraSpaces} >> >>`;
    return openPage({
      resources: '6 0 R',
      content: first,
      objects: [
        [2, '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>'],
        [
          5,
          `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources ${shared ? '6 0 R' : own} /Contents 7 0 R >>`,
        ],
        [6, `<< /ColorSpace << ${spaces} ${extraSpaces} >> >>`],
        [7, stream(second)],
        ...ids.map((index) => [10 + index, profileStream(rgbProfile(), 3)] as const),
      ],
    });
  }

  function renderColors(document: ReturnType<typeof openPage>, order: readonly number[]) {
    return order.map((page) => {
      const { surface, problems } = document.renderPage(page, 100);
      return { page, color: [...surface.pixels.subarray(0, 3)], problems: problems.length };
    });
  }

  const expected = [
    { page: 0, color: PLAIN_BROWN, problems: 1 },
    { page: 1, color: ADOBE_BROWN, problems: 0 },
  ] as const;

  test.each([
    ['compartidos', true, [0, 1, 0]],
    ['compartidos', true, [1, 0, 1]],
    ['separados', false, [0, 1, 0]],
    ['separados', false, [1, 0, 1]],
  ] as const)('no depende del orden con recursos %s (%#)', (_name, shared, order) => {
    const document = twoPages(shared, `${selectAll} ${paint}`, `/P64 cs ${paint}`);

    expect(renderColors(document, order)).toEqual(order.map((page) => expected[page]));
  });

  test('tampoco conserva un espacio por defecto que cayó por el tope', () => {
    const second = '0.6 0.4 0.2 rg 0 0 100 100 re f';
    const document = twoPages(
      true,
      `${selectAll.replace('/P64 cs', '')} ${second}`,
      second,
      '/DefaultRGB [/ICCBased 74 0 R]',
    );

    expect(renderColors(document, [0, 1])).toEqual([expected[0], expected[1]]);
  });
});

describe('rango y /Decode de un perfil admitido', () => {
  const resources = '<< /ColorSpace << /P [/ICCBased 10 0 R] >> /XObject << /I 11 0 R >> >>';
  const pixel = image('/Width 1 /BitsPerComponent 8 /ColorSpace [/ICCBased 10 0 R]', PLAIN_BROWN);

  test.each([
    ['de Adobe RGB', rgbProfile(), ADOBE_BROWN],
    ['equivalente a sRGB', rgbProfile(SRGB_PRIMARIES, SRGB_CURVE), PLAIN_BROWN],
  ])('no hereda el de un alternativo Lab: perfil %s', (_name, profile, expected) => {
    const result = draw('/P cs 0.6 0.4 0.2 sc 0 0 1 1 re f /I Do', resources, [
      [10, profileStream(profile, 3, LAB_ALTERNATE)],
      [11, pixel],
    ]);

    expect(result.fills).toEqual([expected]);
    expect(result.images).toEqual([expected]);
  });

  const narrowGray = profileStream(grayProfile(LINEAR), 1, '/Range [0.1 0.9]');
  const defaults = '/DefaultGray [/ICCBased 10 0 R]';

  test('en una imagen DeviceGray remapeada las muestras pasan sin cambiar y se recortan', () => {
    const result = draw(
      '0 g 0 0 1 1 re f 0.2 g 0 0 1 1 re f /I Do',
      `<< /ColorSpace << ${defaults} >> /XObject << /I 11 0 R >> >>`,
      [
        [10, narrowGray],
        [11, image('/Width 3 /BitsPerComponent 8 /ColorSpace /DeviceGray', [0, 51, 255])],
      ],
    );

    expect(result.fills).toEqual([
      [89, 89, 89],
      [124, 124, 124],
    ]);
    expect(result.images).toEqual([[89, 89, 89, 124, 124, 124, 243, 243, 243]]);
  });

  test('la tabla de un Indexed sobre DeviceGray remapeado pasa sin cambiar', () => {
    const result = draw(
      '/I cs 0 sc 0 0 1 1 re f',
      `<< /ColorSpace << ${defaults} /I [/Indexed /DeviceGray 0 <33>] >> >>`,
      [[10, narrowGray]],
    );

    expect(result.fills).toEqual([[124, 124, 124]]);
  });
});

describe('unos recursos de color rotos', () => {
  const red = [255, 0, 0];

  test.each([
    ['un /ColorSpace que se referencia a sí mismo', '20 0 R'],
    ['un /ColorSpace que es un número', '42'],
    ['un /ColorSpace que es un array', '[1 2]'],
    ['un /DefaultRGB que se referencia a sí mismo', '<< /DefaultRGB 20 0 R >>'],
    ['un /DefaultRGB que no existe', '<< /DefaultRGB 99 0 R >>'],
  ])('no quitan los dibujos con %s', (_name, spaces) => {
    const result = draw(
      '/DeviceRGB cs 1 0 0 sc 0 0 1 1 re f 1 0 0 rg 0 0 1 1 re f /I Do',
      `<< /ColorSpace ${spaces} /XObject << /I 11 0 R >> >>`,
      [
        [20, '20 0 R'],
        [11, image('/Width 1 /BitsPerComponent 8 /ColorSpace /DeviceRGB', red)],
      ],
    );

    expect(result.fills).toEqual([red, red]);
    expect(result.images).toEqual([red]);
  });
});

describe('imágenes en línea de glifos Type 3', () => {
  const font =
    '<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1000 1000] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /a 21 0 R >> /Encoding << /Differences [97 /a] >> /FirstChar 97 /LastChar 97 /Widths [1000] >>';
  const glyph = stream(
    '1000 0 d0 1000 0 0 1000 0 0 cm BI /W 1 /H 1 /BPC 8 /CS /RGB /L 7 /F /AHx ID 996633> EI',
  );
  const inside = (space: string) =>
    form(
      'BT /F 10 Tf (a) Tj ET',
      `/BBox [0 0 100 100] /Resources << /Font << /F 20 0 R >> /ColorSpace << /DefaultRGB ${space} >> >>`,
    );

  test.each([
    ['/A Do /B Do', [ADOBE_BROWN, PLAIN_BROWN]],
    ['/B Do /A Do', [PLAIN_BROWN, ADOBE_BROWN]],
  ])('cada formulario recibe su conversión con %s', (contents, expected) => {
    const result = draw(contents, '<< /XObject << /A 22 0 R /B 23 0 R >> >>', [
      [20, font],
      [21, glyph],
      [22, inside('[/ICCBased 24 0 R]')],
      [23, inside('/DeviceRGB')],
      [24, profileStream(rgbProfile(), 3)],
    ]);

    expect(result.problems).toEqual([]);
    expect(result.images).toEqual(expected);
  });
});

describe('curvas difíciles', () => {
  function sample(curve: CurveFixture) {
    return draw(
      `/P cs ${1 / 65535} sc 0 0 1 1 re f /I Do`,
      '<< /ColorSpace << /P [/ICCBased 10 0 R] >> /XObject << /I 11 0 R >> >>',
      [
        [10, profileStream(grayProfile(curve), 1)],
        [11, image('/Width 1 /BitsPerComponent 16 /ColorSpace [/ICCBased 10 0 R]', [0, 1])],
      ],
    );
  }

  test.each([
    ['curv', { kind: 'curv', values: [64] }],
    ['para', { kind: 'para', type: 0, parameters: [0.25] }],
  ] as const)('una gamma %s de 0,25 es exacta junto al negro', (_name, curve) => {
    const result = sample(curve);

    expect(result.fills).toEqual([[71, 71, 71]]);
    expect(result.images).toEqual([[71, 71, 71]]);
  });

  test.each([
    ['potencia', { kind: 'para', type: 1, parameters: [32767, 32767, 0] }],
    [
      'potencia desde su umbral',
      { kind: 'para', type: 4, parameters: [32767, 32767, 0, 0, 0.5, 0, 0] },
    ],
  ] as const)('una %s que desborda rechaza el perfil con aviso', (_name, curve) => {
    const result = draw(
      '/P cs 0.6 sc 0 0 1 1 re f',
      '<< /ColorSpace << /P [/ICCBased 10 0 R] >> >>',
      [[10, profileStream(grayProfile(curve), 1)]],
    );

    expect(result.fills).toEqual([[153, 153, 153]]);
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toContain('Perfil ICC');
  });

  test('un valor finito fuera de gama se recorta sin aviso', () => {
    const result = draw(
      '/P cs 0.6 sc 0 0 1 1 re f',
      '<< /ColorSpace << /P [/ICCBased 10 0 R] >> >>',
      [[10, profileStream(grayProfile({ kind: 'para', type: 2, parameters: [2, 1, 0, 9] }), 1)]],
    );

    expect(result.fills).toEqual([[255, 255, 255]]);
    expect(result.problems).toEqual([]);
  });
});

describe('memoria y trabajo de los perfiles', () => {
  test('la caché del documento está acotada y recalcular no cambia el resultado', () => {
    const count = 50;
    const table = Array.from({ length: 65_536 }, (_, index) => index);
    const profile = rgbProfile(SRGB_PRIMARIES, { kind: 'curv', values: table });
    const ids = Array.from({ length: count }, (_, index) => index);
    const paint = '0.6 0.4 0.2 sc 0 0 100 100 re f';
    const document = openPage({
      resources: `<< /ColorSpace << ${ids.map((index) => `/P${index} [/ICCBased ${10 + index} 0 R]`).join(' ')} >> >>`,
      content: ids.map((index) => `/P${index} cs ${paint}`).join(' '),
      objects: ids.map((index) => [10 + index, profileStream(profile, 3)] as const),
    });
    const read = spyOn(CosDocument.prototype, 'readStream');
    const profileReads = () =>
      read.mock.calls.filter(([source]) => source.dictionary.entries.has('N')).length;

    const colors = [0, 0].map(() => [...document.renderPage(0, 100).surface.pixels.subarray(0, 3)]);
    const reads = profileReads();
    read.mockRestore();

    expect(reads).toBeGreaterThan(count);
    expect(colors[1]).toEqual(colors[0] ?? []);
  });

  test('una página lee una sola vez cada perfil aunque la caché del documento se vacíe', () => {
    const count = 50;
    const table = Array.from({ length: 65_536 }, (_, index) => index);
    const profile = rgbProfile(SRGB_PRIMARIES, { kind: 'curv', values: table });
    const ids = Array.from({ length: count }, (_, index) => index);
    const aliases = Array.from({ length: count * 3 }, (_, index) => index);
    const document = openPage({
      resources: `<< /ColorSpace << ${aliases.map((index) => `/P${index} [/ICCBased ${10 + (index % count)} 0 R]`).join(' ')} >> >>`,
      content: aliases.map((index) => `/P${index} cs`).join(' '),
      objects: ids.map((index) => [10 + index, profileStream(profile, 3)] as const),
    });
    const read = spyOn(CosDocument.prototype, 'readStream');

    document.renderPage(0, 100);
    const reads = read.mock.calls.filter(([source]) => source.dictionary.entries.has('N')).length;
    read.mockRestore();

    expect(reads).toBe(count);
  });

  function rows(maxSample: number, pixels: number) {
    let evaluations = 0;
    let work = 0;
    const curve = (value: number) => {
      evaluations += 1;
      return value;
    };
    const converter = createProfileRows(
      { curves: [curve, curve, curve], matrix: Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1) },
      Float64Array.of(0, 1, 0, 1, 0, 1),
      Float64Array.of(0, 1, 0, 1, 0, 1),
      { maxSample, pixelCount: pixels, chargeWork: (units) => (work += units) },
    );
    const output = new Uint8Array(3);
    converter.convert(Uint16Array.of(0, maxSample, 0), output, 1);
    return { evaluations, work, output: [...output] };
  }

  test('una imagen menor que la tabla se convierte sin prepararla', () => {
    expect(rows(65_535, 1)).toEqual({ evaluations: 3, work: 0, output: [0, 255, 0] });
  });

  test('preparar la tabla se carga al presupuesto', () => {
    const result = rows(255, 100_000);

    expect(result.evaluations).toBe(3 * 256);
    expect(result.work).toBeGreaterThanOrEqual(3 * 256);
  });
});

describe('referencia independiente de Adobe RGB', () => {
  const colors = [
    [255, 0, 0],
    [0, 255, 0],
    [0, 0, 255],
    [128, 128, 128],
    [10, 20, 30],
    [200, 30, 40],
    [240, 200, 10],
    [30, 60, 220],
    [90, 180, 120],
    [3, 2, 1],
  ];
  const reference = [
    [255, 0, 0],
    [0, 255, 0],
    [0, 0, 255],
    [129, 129, 129],
    [0, 12, 24],
    [233, 24, 36],
    [254, 201, 0],
    [0, 57, 225],
    [0, 181, 117],
    [0, 0, 0],
  ];

  test('coincide en no más de un nivel con valores calculados aparte', () => {
    const result = draw('/I Do', '<< /XObject << /I 11 0 R >> >>', [
      [10, profileStream(rgbProfile(), 3)],
      [
        11,
        image(
          `/Width ${colors.length} /BitsPerComponent 8 /ColorSpace [/ICCBased 10 0 R]`,
          colors.flat(),
        ),
      ],
    ]);
    const actual = result.images[0] ?? [];
    const expected = reference.flat();

    expect(actual).toHaveLength(expected.length);
    for (const [index, value] of actual.entries()) {
      expect(Math.abs(value - (expected[index] ?? 0))).toBeLessThanOrEqual(1);
    }
  });
});
