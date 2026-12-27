import { describe, expect, test } from 'bun:test';
import { interpretContent } from './content-fixtures.ts';
import {
  ADOBE_GAMMA,
  ADOBE_PRIMARIES,
  buildProfile,
  type CurveFixture,
  curveTag,
  grayProfile,
  matrixTags,
  profileStream,
  rgbProfile,
  SRGB_CURVE,
  SRGB_PRIMARIES,
  xyzTag,
} from './icc-builder.ts';
import type { PdfFixture } from './pdf-builder.ts';

const encoder = new TextEncoder();

type Rgb = readonly [number, number, number];

function fill(profile: PdfFixture, operands: string) {
  const { recording, report } = interpretContent({
    contents: `/P cs ${operands} sc 0 0 1 1 re f`,
    resources: '<< /ColorSpace << /P [/ICCBased 10 0 R] >> >>',
    extraObjects: [[10, profile]],
  });
  const [color] = recording.fills.map((call): Rgb => {
    const { red, green, blue } = call.color;
    return [red, green, blue];
  });
  return { color, problems: report.problems };
}

function gray(curve: CurveFixture, level: number, version = 2) {
  return fill(profileStream(grayProfile(curve, version), 1), `${level}`);
}

describe('perfiles ICC de matriz y curvas', () => {
  test.each([
    ['0.2 0.6 0.4', [0, 154, 99]],
    ['0.6 0.4 0.2', [170, 102, 43]],
    ['0.6 0.6 0.6', [154, 154, 154]],
    ['1 1 1', [255, 255, 255]],
    ['0 0 0', [0, 0, 0]],
  ] as const)('convierte %s en Adobe RGB a sRGB', (operands, expected) => {
    const result = fill(profileStream(rgbProfile(), 3), operands);

    expect(result.problems).toEqual([]);
    expect(result.color).toEqual(expected);
  });

  test('usa la matriz aunque el perfil traiga además una tabla', () => {
    const profile = buildProfile({
      tags: [...matrixTags(ADOBE_PRIMARIES, ADOBE_GAMMA), ['A2B0', new Uint8Array(32)]],
    });

    expect(fill(profileStream(profile, 3), '0.6 0.4 0.2').color).toEqual([170, 102, 43]);
  });

  test.each([
    ['curv identidad', { kind: 'curv', values: [] }, 0.2, 124],
    ['curv gamma 2', { kind: 'curv', values: [512] }, 0.5, 137],
    ['curv tabla en un punto', { kind: 'curv', values: [0, 13107, 65535] }, 0.5, 124],
    ['curv tabla entre puntos', { kind: 'curv', values: [0, 13107, 65535] }, 0.25, 89],
    ['para 0', { kind: 'para', type: 0, parameters: [2] }, 0.5, 137],
    ['para 1 sobre el umbral', { kind: 'para', type: 1, parameters: [2, 2, -1] }, 0.75, 137],
    ['para 1 bajo el umbral', { kind: 'para', type: 1, parameters: [2, 2, -1] }, 0.25, 0],
    ['para 2 sobre el umbral', { kind: 'para', type: 2, parameters: [2, 1, -0.5, 0.25] }, 1, 188],
    ['para 2 bajo el umbral', { kind: 'para', type: 2, parameters: [2, 1, -0.5, 0.25] }, 0.25, 137],
    ['para 3 potencia', { kind: 'para', type: 3, parameters: [2, 1, 0, 0.4, 0.4] }, 0.5, 137],
    ['para 3 lineal', { kind: 'para', type: 3, parameters: [2, 1, 0, 0.4, 0.4] }, 0.25, 89],
    [
      'para 4 potencia',
      { kind: 'para', type: 4, parameters: [2, 1, 0, 0.4, 0.4, 0.25, 0.1] },
      0.5,
      188,
    ],
    [
      'para 4 lineal',
      { kind: 'para', type: 4, parameters: [2, 1, 0, 0.4, 0.4, 0.25, 0.1] },
      0.25,
      124,
    ],
  ] as const)('gris: %s', (_name, curve, level, expected) => {
    for (const version of [2, 4]) {
      const result = gray(curve, level, version);

      expect(result.problems).toEqual([]);
      expect(result.color).toEqual([expected, expected, expected]);
    }
  });

  test('convierte la base de un Indexed y el alternativo de Separation y DeviceN', () => {
    const tint: PdfFixture = {
      dictionary: '/FunctionType 4 /Domain [0 1] /Range [0 1 0 1 0 1]',
      data: encoder.encode('{ pop 0.6 0.4 0.2 }'),
    };
    const { recording, report } = interpretContent({
      contents:
        '/I cs 0 sc 0 0 1 1 re f /S cs 1 sc 0 0 1 1 re f /D cs 1 sc 0 0 1 1 re f /Q cs 0.6 0.4 0.2 /T scn 0 0 1 1 re f',
      resources:
        '<< /ColorSpace << /I [/Indexed [/ICCBased 10 0 R] 0 <996633>] /S [/Separation /x [/ICCBased 10 0 R] 11 0 R] /D [/DeviceN [/x] [/ICCBased 10 0 R] 11 0 R] /Q [/Pattern [/ICCBased 10 0 R]] >> /Pattern << /T 12 0 R >> >>',
      extraObjects: [
        [10, profileStream(rgbProfile(), 3)],
        [11, tint],
        [
          12,
          {
            dictionary:
              '/PatternType 1 /PaintType 2 /TilingType 1 /BBox [0 0 1 1] /XStep 1 /YStep 1',
            data: encoder.encode('0 0 1 1 re f'),
          },
        ],
      ],
    });
    const colors = recording.fills.map((call) => [
      call.color.red,
      call.color.green,
      call.color.blue,
    ]);

    expect(report.problems).toEqual([]);
    expect(colors.slice(0, 3)).toEqual([
      [170, 102, 43],
      [170, 102, 43],
      [170, 102, 43],
    ]);
  });
});

describe('perfiles equivalentes a sRGB', () => {
  const table = Array.from({ length: 1024 }, (_, index) => {
    const value = index / 1023;
    const linear = value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    return Math.round(linear * 65535);
  });

  test.each([
    ['con curva paramétrica', SRGB_CURVE],
    ['con tabla', { kind: 'curv', values: table }],
  ] as const)('%s no cambia los colores', (_name, curve) => {
    const profile = profileStream(rgbProfile(SRGB_PRIMARIES, curve), 3);

    for (const [operands, expected] of [
      ['0.2 0.6 0.4', [51, 153, 102]],
      ['0.01 0 1', [3, 0, 255]],
    ] as const) {
      const result = fill(profile, operands);

      expect(result.problems).toEqual([]);
      expect(result.color).toEqual(expected);
    }
  });

  test('una gamma 2,2 con primarias de sRGB sí se convierte', () => {
    const gamma = { kind: 'curv', values: [563] } as const;
    const result = fill(profileStream(rgbProfile(SRGB_PRIMARIES, gamma), 3), '0.1 0.1 0.1');

    expect(result.color).not.toEqual([26, 26, 26]);
  });

  test('un gris con la curva de sRGB no cambia', () => {
    expect(gray(SRGB_CURVE, 0.2).color).toEqual([51, 51, 51]);
  });
});

describe('perfiles que no se usan', () => {
  const valid = rgbProfile();

  function patched(offset: number, value: number): Uint8Array {
    const bytes = valid.slice();
    new DataView(bytes.buffer).setUint32(offset, value);
    return bytes;
  }

  function withCurve(curve: Uint8Array): Uint8Array {
    const tags = matrixTags(ADOBE_PRIMARIES, ADOBE_GAMMA);
    tags[3] = ['rTRC', curve];
    return buildProfile({ tags });
  }

  function rawCurve(type: string, head: number): Uint8Array {
    const bytes = new Uint8Array(12);
    bytes.set(encoder.encode(type));
    new DataView(bytes.buffer).setUint32(8, head);
    return bytes;
  }

  const hostile: readonly (readonly [string, Uint8Array])[] = [
    ['vacío', new Uint8Array(0)],
    ['cortado en la cabecera', valid.slice(0, 100)],
    ['cortado en las etiquetas', valid.slice(0, 140)],
    ['cortado en los datos', valid.slice(0, valid.length - 8)],
    ['sin la firma acsp', buildProfile({ signature: 'nada', tags: [] })],
    ['de una versión desconocida', buildProfile({ version: 9, tags: [] })],
    ['de canales que no casan con /N', grayProfile(SRGB_CURVE)],
    ['CMYK declarado con /N 3', buildProfile({ space: 'CMYK', tags: [] })],
    ['sin matriz ni tabla', buildProfile({ tags: [] })],
    ['con demasiadas etiquetas', patched(128, 1_000_000)],
    ['con un desplazamiento fuera', patched(136, 0x7fffffff)],
    ['con una longitud fuera', patched(140, 0x7fffffff)],
    ['con una curva de entradas de más', withCurve(rawCurve('curv', 0xffffffff))],
    ['con una curva cortada', withCurve(rawCurve('curv', 40))],
    ['con gamma cero', withCurve(curveTag({ kind: 'curv', values: [0] }))],
    [
      'con un tipo para desconocido',
      withCurve(curveTag({ kind: 'para', type: 7, parameters: [1] })),
    ],
    ['con parámetros de menos', withCurve(curveTag({ kind: 'para', type: 4, parameters: [2] }))],
    ['con un exponente negativo', withCurve(curveTag({ kind: 'para', type: 0, parameters: [-1] }))],
    ['con un tipo de curva ajeno', withCurve(rawCurve('text', 0))],
    [
      'con primarias imposibles',
      buildProfile({
        tags: matrixTags(
          [
            [1000, 0, 0],
            [0, 1000, 0],
            [0, 0, 1000],
          ],
          ADOBE_GAMMA,
        ),
      }),
    ],
    [
      'con primarias nulas',
      buildProfile({
        tags: matrixTags(
          [
            [0, 0, 0],
            [0, 0, 0],
            [0, 0, 0],
          ],
          ADOBE_GAMMA,
        ),
      }),
    ],
    [
      'con una primaria cortada',
      buildProfile({
        tags: [
          ['rXYZ', xyzTag([1, 1, 1]).slice(0, 12)],
          ...matrixTags(ADOBE_PRIMARIES, ADOBE_GAMMA).slice(1),
        ],
      }),
    ],
    ['mayor que el tope', new Uint8Array(5 * 1024 * 1024)],
  ];

  test.each(hostile)('un perfil %s cae al espacio de /N con aviso', (_name, data) => {
    const result = fill(profileStream(data, 3), '0.6 0.4 0.2');

    expect(result.color).toEqual([153, 102, 51]);
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toContain('Perfil ICC');
  });

  test('un perfil dañado cae a su alternativo', () => {
    const { recording } = interpretContent({
      contents: '/P cs 0.5 sc 0 0 1 1 re f',
      resources: '<< /ColorSpace << /P [/ICCBased 10 0 R] >> >>',
      extraObjects: [
        [
          10,
          profileStream(
            new Uint8Array(3),
            1,
            '/Alternate [/CalGray << /WhitePoint [0.9505 1 1.089] >>]',
          ),
        ],
      ],
    });

    expect(recording.fills[0]?.color.red).toBe(188);
  });

  test.each([
    ['RGB de solo tabla', buildProfile({ tags: [['A2B0', new Uint8Array(32)]] })],
    ['RGB con PCS Lab', buildProfile({ pcs: 'Lab ', tags: [['A2B0', new Uint8Array(32)]] })],
    ['Lab', buildProfile({ space: 'Lab ', tags: [] })],
  ] as const)('un perfil %s usa el alternativo sin aviso', (_name, data) => {
    const result = fill(profileStream(data, 3), '0.6 0.4 0.2');

    expect(result.color).toEqual([153, 102, 51]);
    expect(result.problems).toEqual([]);
  });

  test('a partir del tope de perfiles por página usa el alternativo con aviso', () => {
    const count = 80;
    const numbers = Array.from({ length: count }, (_, index) => index);
    const spaces = numbers.map((index) => `/P${index} [/ICCBased ${10 + index} 0 R]`).join(' ');
    const { recording, report } = interpretContent({
      contents: numbers.map((index) => `/P${index} cs 0.6 0.4 0.2 sc 0 0 1 1 re f`).join(' '),
      resources: `<< /ColorSpace << ${spaces} >> >>`,
      extraObjects: numbers.map((index) => [10 + index, profileStream(rgbProfile(), 3)] as const),
    });
    const reds = recording.fills.map((call) => call.color.red);

    expect(reds[0]).toBe(170);
    expect(reds.at(-1)).toBe(153);
    expect(report.problems).toHaveLength(1);
    expect(report.problems[0]).toContain('perfiles ICC');
  });
});
