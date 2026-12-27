import { describe, expect, test } from 'bun:test';
import { adaptationToSrgb, encodeSrgb, multiply3 } from '../src/content/cie-color.ts';
import { interpretContent } from './content-fixtures.ts';
import {
  ADOBE_GAMMA,
  ADOBE_PRIMARIES,
  type CurveFixture,
  grayProfile,
  profileStream,
  rgbProfile,
  SRGB_CURVE,
  SRGB_PRIMARIES,
} from './icc-builder.ts';
import { openPage } from './page-fixtures.ts';
import type { PdfFixture } from './pdf-builder.ts';

const LEVELS = [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 128, 144, 180, 233, 254, 255];
const COLORS = LEVELS.flatMap((red) =>
  LEVELS.flatMap((green) => LEVELS.map((blue) => [red, green, blue])),
);
const GRAY_GAMMA = 2.2;

function decodeImage(
  space: string,
  data: Uint8Array,
  width: number,
  profile: PdfFixture,
  extra = '',
) {
  const { recording, report } = interpretContent({
    contents: '/I Do',
    resources: '<< /XObject << /I 10 0 R >> >>',
    extraObjects: [
      [
        10,
        {
          dictionary: `/Type /XObject /Subtype /Image /Width ${width} /Height 1 /BitsPerComponent 8 /ColorSpace ${space} ${extra}`,
          data,
        },
      ],
      [11, profile],
    ],
  });
  const image = recording.images[0]?.image;
  const row = image?.rows().next();
  return {
    format: image?.format,
    bytes: row?.done === false ? [...row.value] : [],
    problems: report.problems,
  };
}

function adobeExact(samples: readonly number[], maximum: number): number[] {
  const columns = new Float64Array(9);
  for (const [column, xyz] of ADOBE_PRIMARIES.entries()) {
    for (const [row, value] of xyz.entries()) {
      columns[row * 3 + column] = Math.round(value * 65536) / 65536;
    }
  }
  const matrix = multiply3(adaptationToSrgb([0.9642, 1, 0.8249]), columns);
  const linear = samples.map((sample) => (sample / maximum) ** (563 / 256));
  return [0, 1, 2].map((row) =>
    Math.round(
      encodeSrgb(
        linear.reduce((sum, value, index) => sum + (matrix[row * 3 + index] ?? 0) * value, 0),
      ) * 255,
    ),
  );
}

function largestDifference(actual: readonly number[], expected: readonly number[]): number {
  expect(actual).toHaveLength(expected.length);
  return actual.reduce(
    (worst, value, index) => Math.max(worst, Math.abs(value - (expected[index] ?? 0))),
    0,
  );
}

describe('precisión de la conversión por tabla', () => {
  test('en imágenes RGB de 8 bits no se aparta más de un nivel del cálculo exacto', () => {
    const result = decodeImage(
      '[/ICCBased 11 0 R]',
      Uint8Array.from(COLORS.flat()),
      COLORS.length,
      profileStream(rgbProfile(), 3),
    );

    expect(result.problems).toEqual([]);
    expect(result.format).toBe('rgb');
    expect(
      largestDifference(
        result.bytes,
        COLORS.flatMap((color) => adobeExact(color, 255)),
      ),
    ).toBeLessThanOrEqual(1);
  });

  test('en imágenes RGB de 16 bits no se aparta más de un nivel del cálculo exacto', () => {
    const colors = COLORS.map((color) =>
      color.map((level) => level * 256 + 77).map((v) => Math.min(v, 65535)),
    );
    const data = Uint8Array.from(colors.flat().flatMap((value) => [value >> 8, value & 255]));
    const { recording } = interpretContent({
      contents: '/I Do',
      resources: '<< /XObject << /I 10 0 R >> >>',
      extraObjects: [
        [
          10,
          {
            dictionary: `/Type /XObject /Subtype /Image /Width ${colors.length} /Height 1 /BitsPerComponent 16 /ColorSpace [/ICCBased 11 0 R]`,
            data,
          },
        ],
        [11, profileStream(rgbProfile(), 3)],
      ],
    });
    const row = recording.images[0]?.image.rows().next();
    const bytes = row?.done === false ? [...row.value] : [];

    expect(
      largestDifference(
        bytes,
        colors.flatMap((color) => adobeExact(color, 65535)),
      ),
    ).toBeLessThanOrEqual(1);
  });

  test.each([
    ['lineal', { kind: 'curv', values: [] }, 1],
    [
      'de gamma 2,2',
      { kind: 'para', type: 0, parameters: [GRAY_GAMMA] },
      Math.round(GRAY_GAMMA * 65536) / 65536,
    ],
  ] as const)(
    'en imágenes en gris con curva %s no se aparta más de un nivel',
    (_name, curve: CurveFixture, gamma) => {
      const samples = Array.from({ length: 256 }, (_, index) => index);
      const result = decodeImage(
        '[/ICCBased 11 0 R]',
        Uint8Array.from(samples),
        samples.length,
        profileStream(grayProfile(curve), 1),
      );
      const expected = samples.flatMap((sample) => {
        const byte = Math.round(encodeSrgb((sample / 255) ** gamma) * 255);
        return [byte, byte, byte];
      });

      expect(largestDifference(result.bytes, expected)).toBeLessThanOrEqual(1);
    },
  );
});

describe('imágenes con perfil ICC', () => {
  const samples = Uint8Array.of(153, 102, 51, 0, 0, 0);

  test('una imagen en Adobe RGB se convierte', () => {
    const result = decodeImage('[/ICCBased 11 0 R]', samples, 2, profileStream(rgbProfile(), 3));

    expect(result.bytes).toEqual([170, 102, 43, 0, 0, 0]);
  });

  test('una imagen con perfil sRGB sale con sus propios bytes', () => {
    const bytes = Uint8Array.from(COLORS.flat());
    const result = decodeImage(
      '[/ICCBased 11 0 R]',
      bytes,
      COLORS.length,
      profileStream(rgbProfile(SRGB_PRIMARIES, SRGB_CURVE), 3),
    );

    expect(result.bytes).toEqual([...bytes]);
  });

  test('respeta /Decode', () => {
    const result = decodeImage(
      '[/ICCBased 11 0 R]',
      Uint8Array.of(102, 153, 204),
      1,
      profileStream(rgbProfile(), 3),
      '/Decode [1 0 1 0 1 0]',
    );

    expect(result.bytes).toEqual([170, 102, 43]);
  });

  test('respeta la transparencia por color clave', () => {
    const result = decodeImage(
      '[/ICCBased 11 0 R]',
      samples,
      2,
      profileStream(rgbProfile(), 3),
      '/Mask [0 0 0 0 0 0]',
    );

    expect(result.format).toBe('rgba-premultiplied');
    expect(result.bytes).toEqual([170, 102, 43, 255, 0, 0, 0, 0]);
  });

  test('un Indexed con base ICC convierte su paleta', () => {
    const result = decodeImage(
      '[/Indexed [/ICCBased 11 0 R] 1 <000000 996633>]',
      Uint8Array.of(1, 0),
      2,
      profileStream(rgbProfile(), 3),
    );

    expect(result.bytes).toEqual([170, 102, 43, 0, 0, 0]);
  });
});

describe('sombreados, mallas y grupos con perfil ICC', () => {
  function pixel(
    content: string,
    resources: string,
    objects: readonly (readonly [number, PdfFixture])[],
  ) {
    const page = openPage({ content, resources, objects });
    const { surface, problems } = page.renderPage(0, 100);
    return { color: [...surface.pixels.subarray(0, 3)], problems };
  }

  const profile: readonly [number, PdfFixture] = [11, profileStream(rgbProfile(), 3)];

  test('un sombreado axial se convierte', () => {
    const result = pixel(
      '/S sh',
      '<< /Shading << /S << /ShadingType 2 /ColorSpace [/ICCBased 11 0 R] /Coords [0 0 100 0] /Function << /FunctionType 2 /Domain [0 1] /N 1 /C0 [0.6 0.4 0.2] /C1 [0.6 0.4 0.2] >> >> >> >>',
      [profile],
    );

    expect(result.problems).toEqual([]);
    expect(result.color).toEqual([170, 102, 43]);
  });

  test('una malla se convierte', () => {
    const vertex = (x: number, y: number) => [0, x, y, 153, 102, 51];
    const mesh: PdfFixture = {
      dictionary:
        '/ShadingType 4 /ColorSpace [/ICCBased 11 0 R] /BitsPerCoordinate 8 /BitsPerComponent 8 /BitsPerFlag 8 /Decode [0 255 0 255 0 1 0 1 0 1]',
      data: Uint8Array.from([...vertex(0, 0), ...vertex(255, 0), ...vertex(0, 255)]),
    };
    const result = pixel('/S sh', '<< /Shading << /S 12 0 R >> >>', [profile, [12, mesh]]);

    expect(result.problems).toEqual([]);
    expect(result.color).toEqual([170, 102, 43]);
  });

  function masked(maskSpace: string, maskProfile: Uint8Array, components: number) {
    const mask: PdfFixture = {
      dictionary: `/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Group << /S /Transparency /CS ${maskSpace} >>`,
      data: new Uint8Array(0),
    };
    return pixel(
      '/G gs 0 g 0 0 100 100 re f',
      '<< /ExtGState << /G << /SMask << /S /Luminosity /G 12 0 R /BC [0.5] >> >> >> >>',
      [
        [11, profileStream(maskProfile, components)],
        [12, mask],
      ],
    );
  }

  test.each([
    ['sRGB', SRGB_CURVE, 127],
    ['lineal', { kind: 'curv', values: [] }, 67],
  ] as const)(
    'la máscara de luminosidad convierte /BC con un perfil de gris %s',
    (_name, curve, expected) => {
      const result = masked('[/ICCBased 11 0 R]', grayProfile(curve), 1);

      expect(result.problems).toEqual([]);
      expect(result.color).toEqual([expected, expected, expected]);
    },
  );

  test('un grupo de transparencia con /CS ICC no cambia los colores', () => {
    const group: PdfFixture = {
      dictionary:
        '/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Group << /S /Transparency /I true /CS [/ICCBased 11 0 R] >>',
      data: new TextEncoder().encode('0.6 0.4 0.2 rg 0 0 100 100 re f'),
    };
    const result = pixel('/F Do', '<< /XObject << /F 12 0 R >> >>', [
      [11, profileStream(rgbProfile(ADOBE_PRIMARIES, ADOBE_GAMMA), 3)],
      [12, group],
    ]);

    expect(result.problems).toEqual([]);
    expect(result.color).toEqual([153, 102, 51]);
  });
});
