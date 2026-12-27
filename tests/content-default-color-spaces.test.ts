import { describe, expect, test } from 'bun:test';
import { interpretContent } from './content-fixtures.ts';
import { grayProfile, profileStream, rgbProfile } from './icc-builder.ts';
import { form, openPage, stream } from './page-fixtures.ts';
import type { PdfFixture } from './pdf-builder.ts';

const encoder = new TextEncoder();
const LINEAR_GRAY = '/DefaultGray [/ICCBased 10 0 R]';
const ADOBE_RGB = '/DefaultRGB [/ICCBased 11 0 R]';
const RED_CMYK = '/DefaultCMYK [/DeviceN [/a /b /c /d] /DeviceRGB 12 0 R]';
const ALL = `${LINEAR_GRAY} ${ADOBE_RGB} ${RED_CMYK}`;
const CONVERTED_GRAY = [124, 124, 124];
const CONVERTED_RGB = [170, 102, 43];
const CONVERTED_CMYK = [255, 0, 0];

const DEFAULTS: readonly (readonly [number, PdfFixture])[] = [
  [10, profileStream(grayProfile({ kind: 'curv', values: [] }), 1)],
  [11, profileStream(rgbProfile(), 3)],
  [
    12,
    {
      dictionary: '/FunctionType 4 /Domain [0 1 0 1 0 1 0 1] /Range [0 1 0 1 0 1]',
      data: encoder.encode('{ pop pop pop pop 1 0 0 }'),
    },
  ],
];

type Options = {
  readonly spaces?: string;
  readonly resources?: string;
  readonly objects?: readonly (readonly [number, PdfFixture])[];
};

function run(contents: string, options: Options = {}) {
  const { spaces = ALL, resources = '', objects = [] } = options;
  const { recording, report } = interpretContent({
    contents,
    resources: `<< /ColorSpace << ${spaces} >> ${resources} >>`,
    extraObjects: [...DEFAULTS, ...objects],
  });
  const colors = [...recording.fills, ...recording.strokes].map(({ color }) => [
    color.red,
    color.green,
    color.blue,
  ]);
  const pixels = recording.images.map(({ image }) => {
    const row = image.rows().next();
    return row.done === true ? [] : [...row.value.subarray(0, 3)];
  });
  return { colors, pixels, problems: report.problems };
}

const BOX = '0 0 1 1 re f ';
const LINE = '0 0 m 1 1 l S ';

function image(space: string, samples: readonly number[]): PdfFixture {
  return {
    dictionary: `/Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace ${space}`,
    data: Uint8Array.from(samples),
  };
}

describe('espacios de color por defecto', () => {
  test.each([
    ['g', `0.2 g ${BOX}`, CONVERTED_GRAY],
    ['G', `0.2 G ${LINE}`, CONVERTED_GRAY],
    ['rg', `0.6 0.4 0.2 rg ${BOX}`, CONVERTED_RGB],
    ['RG', `0.6 0.4 0.2 RG ${LINE}`, CONVERTED_RGB],
    ['k', `0 0 0 0 k ${BOX}`, CONVERTED_CMYK],
    ['K', `0 0 0 0 K ${LINE}`, CONVERTED_CMYK],
    ['cs DeviceGray', `/DeviceGray cs 0.2 sc ${BOX}`, CONVERTED_GRAY],
    ['CS DeviceRGB', `/DeviceRGB CS 0.6 0.4 0.2 SC ${LINE}`, CONVERTED_RGB],
    ['cs DeviceCMYK', `/DeviceCMYK cs ${BOX}`, CONVERTED_CMYK],
  ])('se aplican con %s', (_name, contents, expected) => {
    const result = run(contents);

    expect(result.problems).toEqual([]);
    expect(result.colors).toEqual([expected]);
  });

  test.each([
    ['la base de un Indexed', '/S [/Indexed /DeviceRGB 0 <996633>]', `/S cs 0 sc ${BOX}`],
    ['el alternativo de un Separation', '/S [/Separation /x /DeviceRGB 20 0 R]', `/S cs ${BOX}`],
    ['el alternativo de un DeviceN', '/S [/DeviceN [/x] /DeviceRGB 20 0 R]', `/S cs ${BOX}`],
    ['la forma en array del espacio', '/S [/DeviceRGB]', `/S cs 0.6 0.4 0.2 sc ${BOX}`],
  ])('se aplican a %s', (_name, spaces, contents) => {
    const tint: PdfFixture = {
      dictionary: '/FunctionType 4 /Domain [0 1] /Range [0 1 0 1 0 1]',
      data: encoder.encode('{ pop 0.6 0.4 0.2 }'),
    };
    const result = run(contents, { spaces: `${ALL} ${spaces}`, objects: [[20, tint]] });

    expect(result.problems).toEqual([]);
    expect(result.colors).toEqual([CONVERTED_RGB]);
  });

  test.each([
    ['con su base declarada', '/P cs'],
    ['sin base declarada', '/Pattern cs'],
  ])('se aplican al color de un patrón sin color %s', (_name, select) => {
    const tiling = stream(
      BOX,
      '/PatternType 1 /PaintType 2 /TilingType 1 /BBox [0 0 1 1] /XStep 1 /YStep 1',
    );
    const { recording, report } = interpretContent({
      contents: `${select} 0.6 0.4 0.2 /T scn ${BOX}`,
      resources: `<< /ColorSpace << ${ALL} /P [/Pattern /DeviceRGB] >> /Pattern << /T 20 0 R >> >>`,
      extraObjects: [...DEFAULTS, [20, tiling]],
    });
    const { color } = recording.fills[0] ?? {};

    expect(report.problems).toEqual([]);
    expect(color).toEqual({ red: 170, green: 102, blue: 43 });
  });

  test.each([
    ['gris', '/DeviceGray', [51], CONVERTED_GRAY],
    ['RGB', '/DeviceRGB', [153, 102, 51], CONVERTED_RGB],
    ['CMYK', '/DeviceCMYK', [0, 0, 0, 0], CONVERTED_CMYK],
  ])('se aplican a las imágenes en %s', (_name, space, samples, expected) => {
    const result = run('/I Do', {
      resources: '/XObject << /I 20 0 R >>',
      objects: [[20, image(space, samples)]],
    });

    expect(result.problems).toEqual([]);
    expect(result.pixels).toEqual([expected]);
  });

  test('se aplican a las imágenes en línea', () => {
    const result = run('BI /W 1 /H 1 /BPC 8 /CS /RGB /F /AHx ID 996633> EI');

    expect(result.problems).toEqual([]);
    expect(result.pixels).toEqual([CONVERTED_RGB]);
  });

  test('una máscara suave de imagen no cambia: sus muestras son opacidad', () => {
    const base = image('/DeviceRGB /SMask 21 0 R', [153, 102, 51]);
    const result = run('/I Do', {
      resources: '/XObject << /I 20 0 R >>',
      objects: [
        [20, base],
        [21, image('/DeviceGray', [255])],
      ],
    });

    expect(result.problems).toEqual([]);
    expect(result.pixels).toEqual([CONVERTED_RGB]);
  });

  test('se aplican a los sombreados', () => {
    const shading =
      '<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 100 0] /Function << /FunctionType 2 /Domain [0 1] /N 1 /C0 [0.6 0.4 0.2] /C1 [0.6 0.4 0.2] >> >>';
    const page = openPage({
      content: '/S sh',
      resources: `<< /ColorSpace << ${ADOBE_RGB} >> /Shading << /S ${shading} >> >>`,
      objects: DEFAULTS,
    });
    const { surface } = page.renderPage(0, 100);

    expect([...surface.pixels.subarray(0, 3)]).toEqual(CONVERTED_RGB);
  });

  test('el color inicial es el de /DefaultGray', () => {
    const spaces = '/DefaultGray [/Separation /x /DeviceRGB 20 0 R]';
    const tint: PdfFixture = {
      dictionary: '/FunctionType 4 /Domain [0 1] /Range [0 1 0 1 0 1]',
      data: encoder.encode('{ pop 1 0 0 }'),
    };
    const result = run(`${BOX}${LINE}`, { spaces, objects: [[20, tint]] });

    expect(result.problems).toEqual([]);
    expect(result.colors).toEqual([CONVERTED_CMYK, CONVERTED_CMYK]);
  });
});

describe('recursos de cada contenido', () => {
  const paint = `0.6 0.4 0.2 rg ${BOX}`;

  function inForm(formEntries: string) {
    return run('/F Do', {
      resources: '/XObject << /F 20 0 R >>',
      objects: [[20, form(paint, `/BBox [0 0 1 1] ${formEntries}`)]],
    });
  }

  test('un Form XObject sin recursos hereda los de la página', () => {
    expect(inForm('').colors).toEqual([CONVERTED_RGB]);
  });

  test('un Form XObject con recursos propios usa los suyos', () => {
    expect(inForm('/Resources << >>').colors).toEqual([[153, 102, 51]]);
  });

  test('un patrón de mosaico usa los suyos', () => {
    const tiling = stream(
      paint,
      `/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 1 1] /XStep 1 /YStep 1 /Resources << /ColorSpace << ${ADOBE_RGB} >> >>`,
    );
    const page = openPage({
      content: '/Pattern cs /T scn 0 0 100 100 re f',
      resources: '<< /Pattern << /T 20 0 R >> >>',
      objects: [...DEFAULTS, [20, tiling]],
    });
    const { surface } = page.renderPage(0, 100);

    expect([...surface.pixels.subarray(0, 3)]).toEqual(CONVERTED_RGB);
  });

  test('la apariencia de una anotación usa los suyos', () => {
    const appearance = form(
      paint,
      `/BBox [0 0 1 1] /Resources << /ColorSpace << ${ADOBE_RGB} >> >>`,
    );
    const page = openPage({
      page: '/Annots [<< /Type /Annot /Subtype /Stamp /Rect [0 0 100 100] /AP << /N 20 0 R >> >>]',
      objects: [...DEFAULTS, [20, appearance]],
    });
    const { surface } = page.renderPage(0, 100);

    expect([...surface.pixels.subarray(0, 3)]).toEqual(CONVERTED_RGB);
  });

  test('un glifo Type 3 usa los de su fuente', () => {
    const glyph = stream(`1000 0 d0 ${paint.replace('1 1 re', '1000 1000 re')}`);
    const font = `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1000 1000] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /a 21 0 R >> /Encoding << /Differences [97 /a] >> /FirstChar 97 /LastChar 97 /Widths [1000] /Resources << /ColorSpace << ${ADOBE_RGB} >> >> >>`;
    const result = run('BT /F 1 Tf (a) Tj ET', {
      spaces: '',
      resources: '/Font << /F 20 0 R >>',
      objects: [
        [20, font],
        [21, glyph],
      ],
    });

    expect(result.problems).toEqual([]);
    expect(result.colors).toEqual([CONVERTED_RGB]);
  });
});

describe('espacios por defecto que no se aplican', () => {
  const paint = `0.6 0.4 0.2 rg ${BOX}`;
  const plain = [153, 102, 51];

  test.each([
    ['con otro número de componentes', '/DefaultRGB /DeviceGray'],
    ['Lab', '/DefaultRGB [/Lab << /WhitePoint [0.9505 1 1.089] >>]'],
    ['Indexed', '/DefaultRGB [/Indexed /DeviceRGB 0 <000000>]'],
    ['Pattern', '/DefaultRGB /Pattern'],
    ['que se nombra a sí mismo', '/DefaultRGB /DefaultRGB'],
    ['ilegible', '/DefaultRGB 42'],
  ])('un /DefaultRGB %s se ignora con aviso', (_name, spaces) => {
    const result = run(paint, { spaces });

    expect(result.colors).toEqual([plain]);
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toContain('/DefaultRGB');
  });

  test.each([
    ['DeviceRGB', '/DefaultRGB /DeviceRGB'],
    ['un DeviceN sobre DeviceRGB', '/DefaultRGB [/DeviceN [/a /b /c] /DeviceRGB 20 0 R]'],
  ])('dentro de %s no se vuelve a aplicar', (_name, spaces) => {
    const copy: PdfFixture = {
      dictionary: '/FunctionType 4 /Domain [0 1 0 1 0 1] /Range [0 1 0 1 0 1]',
      data: encoder.encode('{ }'),
    };
    const result = run(paint, { spaces, objects: [[20, copy]] });

    expect(result.problems).toEqual([]);
    expect(result.colors).toEqual([plain]);
  });

  test('el alternativo de un ICCBased no se remapea', () => {
    const result = run(`/P cs 0.6 0.4 0.2 sc ${BOX}`, {
      spaces: `${ADOBE_RGB} /P [/ICCBased 20 0 R]`,
      objects: [[20, profileStream(new Uint8Array(0), 3, '/Alternate /DeviceRGB')]],
    });

    expect(result.colors).toEqual([plain]);
  });
});
