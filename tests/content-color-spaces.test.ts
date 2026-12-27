import { describe, expect, spyOn, test } from 'bun:test';
import { CosDocument } from '../src/cos/document.ts';
import { interpretContent } from './content-fixtures.ts';
import { buildProfile } from './icc-builder.ts';
import type { PdfFixture } from './pdf-builder.ts';

const encoder = new TextEncoder();
const D65 = '/WhitePoint [0.9505 1 1.089]';
const CMYK_RED = '0 1 1 0 k 0 0 1 1 re f ';
const SRGB_MATRIX = '[0.4124 0.2126 0.0193 0.3576 0.7152 0.1192 0.1805 0.0722 0.9505]';

type Rgb = readonly [number, number, number];

function fills(
  spaces: string,
  contents: string,
  extraObjects: readonly (readonly [number, PdfFixture])[] = [],
) {
  const { recording, report } = interpretContent({
    contents,
    resources: `<< /ColorSpace << ${spaces} >> >>`,
    extraObjects,
  });
  return {
    colors: recording.fills.map(({ color }): Rgb => [color.red, color.green, color.blue]),
    problems: report.problems,
  };
}

function paint(space: string, components: string): string {
  return `/${space} cs ${components} sc 0 0 1 1 re f `;
}

function calculator(inputs: number, outputs: number, program: string): PdfFixture {
  const domain = '0 1 '.repeat(inputs);
  const range = '0 1 '.repeat(outputs);
  return {
    dictionary: `/FunctionType 4 /Domain [${domain}] /Range [${range}]`,
    data: encoder.encode(program),
  };
}

describe('espacios CIE', () => {
  test('CalGray aplica su gamma y lleva su blanco al blanco de sRGB', () => {
    const result = fills(
      `/Linear [/CalGray << ${D65} >>] /Gamma [/CalGray << /WhitePoint [0.9642 1 0.8249] /Gamma 2 >>]`,
      paint('Linear', '0.25') + paint('Gamma', '0.5') + paint('Gamma', '1') + paint('Gamma', '0'),
    );

    expect(result.problems).toEqual([]);
    expect(result.colors).toEqual([
      [137, 137, 137],
      [137, 137, 137],
      [255, 255, 255],
      [0, 0, 0],
    ]);
  });

  test('CalRGB aplica gamma y matriz antes de pasar a sRGB', () => {
    const result = fills(
      `/Cal [/CalRGB << ${D65} /Gamma [2 2 2] /Matrix ${SRGB_MATRIX} >>]`,
      paint('Cal', '0.5 1 0'),
    );

    expect(result.problems).toEqual([]);
    expect(result.colors).toEqual([[137, 255, 0]]);
  });

  test('Lab usa su punto blanco y recorta a y b a /Range', () => {
    const result = fills(
      `/L [/Lab << ${D65} /Range [-128 127 -128 127] >>] ` +
        `/D50 [/Lab << /WhitePoint [0.9642 1 0.8249] >>] /Narrow [/Lab << ${D65} /Range [0 0 0 0] >>]`,
      paint('L', '50 0 0') +
        paint('L', '50 40 30') +
        paint('D50', '50 0 0') +
        paint('Narrow', '50 40 30'),
    );

    expect(result.problems).toEqual([]);
    expect(result.colors).toEqual([
      [119, 119, 119],
      [191, 88, 70],
      [119, 119, 119],
      [119, 119, 119],
    ]);
  });

  test('cs deja en Lab el color inicial negro', () => {
    const result = fills(`/L [/Lab << ${D65} >>]`, '1 0 0 rg /L cs 0 0 1 1 re f');

    expect(result.colors).toEqual([[0, 0, 0]]);
  });

  test('un CalRGB sin punto blanco válido se trata como DeviceRGB', () => {
    const result = fills('/Bad [/CalRGB << >>]', paint('Bad', '0.5 0.5 0.5'));

    expect(result.colors).toEqual([[128, 128, 128]]);
  });
});

describe('ICCBased', () => {
  const data = buildProfile({ space: 'none', tags: [] });
  const profile = (dictionary: string): PdfFixture => ({ dictionary, data });

  test('usa /Alternate cuando tiene los componentes de /N, también Lab', () => {
    const result = fills(
      '/Lab4 [/ICCBased 10 0 R] /Gray [/ICCBased 11 0 R]',
      paint('Lab4', '50 40 30') + paint('Gray', '0.25'),
      [
        [10, profile(`/N 3 /Alternate [/Lab << ${D65} >>] /Range [0 100 -128 127 -128 127]`)],
        [11, profile(`/N 1 /Alternate [/CalGray << ${D65} >>]`)],
      ],
    );

    expect(result.problems).toEqual([]);
    expect(result.colors).toEqual([
      [191, 88, 70],
      [137, 137, 137],
    ]);
  });

  test('ignora un /Alternate que contradice /N y usa /Alternate si falta /N', () => {
    const result = fills(
      '/Wrong [/ICCBased 10 0 R] /NoN [/ICCBased 11 0 R]',
      paint('Wrong', '0 0 1') + paint('NoN', '0 1 1 0') + CMYK_RED,
      [
        [10, profile('/N 3 /Alternate /DeviceCMYK')],
        [11, profile('/Alternate /DeviceCMYK')],
      ],
    );

    expect(result.problems).toEqual([]);
    const [wrong, missing, red] = result.colors;
    expect(wrong).toEqual([0, 0, 255]);
    expect(missing).toEqual(red);
  });
});

describe('ICCBased conserva su identidad', () => {
  const profile = (dictionary: string): PdfFixture => ({ dictionary, data: new Uint8Array(0) });

  test('con /N 4 empieza en 0 0 0 0, no en el negro de DeviceCMYK', () => {
    const result = fills('/C [/ICCBased 10 0 R]', '/C cs 0 0 1 1 re f', [[10, profile('/N 4')]]);

    expect(result.colors).toEqual([[255, 255, 255]]);
  });

  test('el color inicial se recorta a /Range', () => {
    const result = fills('/C [/ICCBased 10 0 R]', '/C cs 0 0 1 1 re f', [
      [10, profile('/N 1 /Range [0.2 1]')],
    ]);

    expect(result.colors).toEqual([[51, 51, 51]]);
  });

  test('recorta con su /Range y después con el de su alternativo Lab', () => {
    const result = fills('/C [/ICCBased 10 0 R]', paint('C', '100 120 120'), [
      [
        10,
        profile(
          `/N 3 /Range [0 50 -128 127 -128 127] /Alternate [/Lab << ${D65} /Range [0 0 0 0] >>]`,
        ),
      ],
    ]);

    expect(result.colors).toEqual([[119, 119, 119]]);
  });
});

describe('Indexed', () => {
  test('lee la tabla de una cadena, redondea y recorta el índice a /hival', () => {
    const result = fills(
      '/I [/Indexed /DeviceRGB 2 <FF0000 00FF00 0000FF>]',
      paint('I', '1') + paint('I', '2') + paint('I', '9') + paint('I', '-4') + paint('I', '0.6'),
    );

    expect(result.problems).toEqual([]);
    expect(result.colors).toEqual([
      [0, 255, 0],
      [0, 0, 255],
      [0, 0, 255],
      [255, 0, 0],
      [0, 255, 0],
    ]);
  });

  test('lee la tabla de un stream y rellena con ceros la que se queda corta', () => {
    const result = fills(
      '/I [/Indexed /DeviceRGB 3 10 0 R]',
      `/I cs 0 0 1 1 re f ${paint('I', '1')}${paint('I', '3')}`,
      [[10, { dictionary: '', data: Uint8Array.of(10, 20, 30, 40) }]],
    );

    expect(result.problems).toEqual([]);
    expect(result.colors).toEqual([
      [10, 20, 30],
      [40, 0, 0],
      [0, 0, 0],
    ]);
  });

  test('escala los bytes de la tabla a los rangos de una base Lab', () => {
    const result = fills(
      `/I [/Indexed [/Lab << ${D65} /Range [-128 127 -128 127] >>] 0 <FF8080>]`,
      paint('I', '0'),
    );

    expect(result.problems).toEqual([]);
    expect(result.colors).toEqual([[255, 255, 255]]);
  });

  test('admite como base un espacio con nombre de los recursos', () => {
    const result = fills(
      '/I [/Indexed /Base 0 <000000FF>] /Base /DeviceCMYK',
      `${paint('I', '0')}0 0 0 1 k 0 0 1 1 re f`,
    );

    const [indexed, black] = result.colors;
    expect(indexed).toEqual(black);
  });

  test.each([
    ['base Indexed', '[/Indexed [/Indexed /DeviceGray 0 <00>] 0 <00>]'],
    ['base Pattern', '[/Indexed /Pattern 0 <00>]'],
    ['sin tabla', '[/Indexed /DeviceGray 0]'],
    ['hival no numérico', '[/Indexed /DeviceGray /x <00>]'],
    ['base que es él mismo', '10 0 R'],
  ])('rechaza un Indexed con %s sin parar la página', (_name, space) => {
    const result = fills(`/I ${space}`, `${paint('I', '0')} 1 0 0 rg 0 0 1 1 re f`, [
      [10, '[/Indexed 10 0 R 0 <00>]'],
    ]);

    expect(result.problems).toHaveLength(1);
    expect(result.colors).toEqual([[255, 0, 0]]);
  });
});

describe('Separation y DeviceN', () => {
  const spot = '<< /FunctionType 2 /Domain [0 1] /N 1 /C0 [0 0 0 0] /C1 [0 1 1 0] >>';

  test('Separation convierte el tinte por su función al espacio alternativo', () => {
    const result = fills(
      `/S [/Separation /Rojo /DeviceCMYK ${spot}]`,
      `/S cs 0 0 1 1 re f ${paint('S', '0.5')}${paint('S', '0')}${CMYK_RED}0 0.5 0.5 0 k 0 0 1 1 re f`,
    );

    expect(result.problems).toEqual([]);
    const [full, half, none, red, lightRed] = result.colors;
    expect(full).toEqual(red);
    expect(half).toEqual(lightRed);
    expect(none).toEqual([255, 255, 255]);
  });

  test('por decisión, como los jueces, Separation /All usa su función de tinte', () => {
    const result = fills(
      '/S [/Separation /All /DeviceGray << /FunctionType 2 /Domain [0 1] /N 1 /C0 [1] /C1 [0] >>]',
      paint('S', '0.25') + paint('S', '1'),
    );

    expect(result.problems).toEqual([]);
    expect(result.colors).toEqual([
      [191, 191, 191],
      [0, 0, 0],
    ]);
  });

  test('Separation /None y DeviceN de solo /None no pintan', () => {
    const result = fills(
      `/S [/Separation /None /DeviceCMYK ${spot}] /D [/DeviceN [/None /None] /DeviceGray 10 0 R]`,
      `${paint('S', '1')}${paint('D', '1 1')}1 0 0 rg 0 0 1 1 re f`,
      [[10, calculator(2, 1, '{ pop }')]],
    );

    expect(result.problems).toEqual([]);
    expect(result.colors).toEqual([[255, 0, 0]]);
  });

  test('DeviceN de seis componentes usa una función de tipo 4', () => {
    const result = fills(
      '/D [/DeviceN [/A /B /C /D /E /F] /DeviceRGB 10 0 R]',
      `/D cs 0 0 1 1 re f ${paint('D', '0.2 0.4 0.6 0.8 1 0')}`,
      [[10, calculator(6, 3, '{ 6 3 roll pop pop pop }')]],
    );

    expect(result.problems).toEqual([]);
    expect(result.colors).toEqual([
      [255, 255, 255],
      [204, 255, 0],
    ]);
  });

  test('NChannel con 32 componentes se trata como DeviceN', () => {
    const names = Array.from({ length: 32 }, (_, index) => `/T${index}`).join(' ');
    const components = Array.from({ length: 32 }, (_, index) => (index === 31 ? 0.2 : 0)).join(' ');
    const result = fills(
      `/D [/DeviceN [${names}] /DeviceGray 10 0 R << /Subtype /NChannel >>]`,
      paint('D', components),
      [[10, calculator(32, 1, `{ ${'exch pop '.repeat(31)}}`)]],
    );

    expect(result.problems).toEqual([]);
    expect(result.colors).toEqual([[51, 51, 51]]);
  });

  test('admite como alternativa Lab', () => {
    const result = fills(
      `/S [/Separation /Tinta [/Lab << ${D65} >>] << /FunctionType 2 /Domain [0 1] /N 1 /C0 [100 0 0] /C1 [50 40 30] >>]`,
      paint('S', '1'),
    );

    expect(result.problems).toEqual([]);
    expect(result.colors).toEqual([[191, 88, 70]]);
  });

  test.each([
    ['función con otra aridad', `[/Separation /X /DeviceRGB ${spot}]`],
    ['alternativa Separation', `[/Separation /X [/Separation /Y /DeviceCMYK ${spot}] ${spot}]`],
    ['33 componentes', `[/DeviceN [${'/A '.repeat(33)}] /DeviceGray 10 0 R]`],
    ['sin función', '[/Separation /X /DeviceGray]'],
  ])('rechaza %s sin parar la página', (_name, space) => {
    const result = fills(`/S ${space}`, `${paint('S', '1')} 1 0 0 rg 0 0 1 1 re f`, [
      [10, calculator(1, 1, '{ }')],
    ]);

    expect(result.problems).toHaveLength(1);
    expect(result.colors).toEqual([[255, 0, 0]]);
  });
});

test('los trazos usan el mismo espacio y los patrones sin color también', () => {
  const { recording, report } = interpretContent({
    contents: '/S CS 1 SCN 0 0 m 1 0 l S /P cs 1 /Pat scn 0 0 1 1 re f',
    resources:
      '<< /ColorSpace << /S [/Separation /Rojo /DeviceCMYK << /FunctionType 2 /Domain [0 1] /N 1 /C0 [0 0 0 0] /C1 [0 1 1 0] >>] ' +
      '/P [/Pattern [/Indexed /DeviceRGB 1 <000000 00FF00>]] >> /Pattern << /Pat 10 0 R >> >>',
    extraObjects: [
      [
        10,
        {
          dictionary: '/PatternType 1 /PaintType 2 /TilingType 1 /BBox [0 0 1 1] /XStep 1 /YStep 1',
          data: encoder.encode('0 0 1 1 re f'),
        },
      ],
    ],
  });

  expect(report.problems).toEqual([]);
  const direct = interpretContent({ contents: '0 1 1 0 K 0 0 m 1 0 l S' });
  expect(recording.strokes[0]?.color).toEqual(direct.recording.strokes[0]?.color);
  expect(recording.fills[0]?.color).toEqual({ red: 0, green: 255, blue: 0 });
});

test('cs repetido sobre el mismo nombre no vuelve a compilar su función', () => {
  const reads = spyOn(CosDocument.prototype, 'readStream');
  try {
    const result = fills('/S [/Separation /K /DeviceGray 10 0 R]', paint('S', '1').repeat(20), [
      [10, calculator(1, 1, '{ 1 exch sub }')],
    ]);

    expect(result.colors).toHaveLength(20);
    expect(reads.mock.calls.length).toBeLessThanOrEqual(2);
  } finally {
    reads.mockRestore();
  }
});

test('cs repetido sobre un espacio roto no vuelve a analizar su función', () => {
  const reads = spyOn(CosDocument.prototype, 'readStream');
  try {
    const result = fills('/S [/Separation /K /DeviceGray 10 0 R]', paint('S', '1').repeat(20), [
      [10, calculator(1, 1, '{ for }')],
    ]);

    expect(result.problems.length).toBeGreaterThan(0);
    expect(reads.mock.calls.length).toBeLessThanOrEqual(2);
  } finally {
    reads.mockRestore();
  }
});
