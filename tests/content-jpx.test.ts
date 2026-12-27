import { describe, expect, test } from 'bun:test';
import { fromBase64 } from './ccitt-fixtures.ts';
import { openDocument } from '../src/render/open-document.ts';
import { interpretContent } from './content-fixtures.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';
import { channelDefinitions, enumeratedColor, jp2 } from './jpx-builder.ts';
import {
  BYPASS,
  QUAD_IRREVERSIBLE,
  QUAD_REVERSIBLE,
  RLCP,
  SIXTEEN_BITS,
  UNTRANSFORMED,
} from './jpx-fixtures.ts';

const COLORS = [
  [255, 0, 0],
  [0, 255, 0],
  [0, 0, 255],
  [200, 150, 50],
];

type Extra = [number, { dictionary: string; data: Uint8Array }];

const encoder = new TextEncoder();

function drawJpx(
  data: Uint8Array,
  entries = '',
  width = 32,
  height = 24,
  objects: Extra[] = [],
  filter = '/Filter /JPXDecode',
) {
  const { recording, report } = interpretContent({
    contents: '/Im Do',
    resources: '<< /XObject << /Im 4 0 R >> >>',
    extraObjects: [
      [
        4,
        {
          dictionary: `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} ${filter} ${entries}`,
          data,
        },
      ],
      ...objects,
    ],
  });
  const image = recording.images[0]?.image;
  const rows: number[][] = [];
  const iterator = image?.rows();
  for (let next = iterator?.next(); next !== undefined && !next.done; next = iterator?.next()) {
    rows.push([...next.value]);
  }
  return { image, rows, problems: report.problems };
}

function quadrantPixel(rows: number[][], quadrant: number): number[] {
  const x = quadrant % 2 === 0 ? 7 : 24;
  const y = quadrant < 2 ? 5 : 18;
  return rows[y]?.slice(x * 3, x * 3 + 3) ?? [];
}

describe('imágenes JPXDecode', () => {
  test('la transformada reversible 5/3 da sus colores exactos sin /ColorSpace', () => {
    const { rows, problems } = drawJpx(fromBase64(QUAD_REVERSIBLE));

    expect(problems).toEqual([]);
    expect(rows).toHaveLength(24);
    for (const [quadrant, color] of COLORS.entries()) {
      expect(quadrantPixel(rows, quadrant)).toEqual(color);
    }
  });

  test('la transformada irreversible 9/7 da sus colores conocidos', () => {
    const { rows, problems } = drawJpx(fromBase64(QUAD_IRREVERSIBLE));

    expect(problems).toEqual([]);
    for (const [quadrant, color] of COLORS.entries()) {
      const pixel = quadrantPixel(rows, quadrant);
      for (const [channel, value] of color.entries()) {
        expect(Math.abs((pixel[channel] ?? -100) - value)).toBeLessThanOrEqual(3);
      }
    }
  });
});

function value(x: number, y: number, component = 0): number {
  return ((x * 7 + y * 11 + component * 60) ^ (x >> 3)) & 255;
}

const GRAY = fromBase64(BYPASS);
const RGB = fromBase64(UNTRANSFORMED);
const ALPHA = jp2(RGB, enumeratedColor(17), channelDefinitions([0, 0, 1], [1, 1, 0]));
const RAW_GRAY = '/Type /XObject /Subtype /Image /ColorSpace /DeviceGray /BitsPerComponent 8';

describe('imágenes JPXDecode dentro del PDF', () => {
  test('/ColorSpace manda sobre el espacio del JP2 y /BitsPerComponent no cuenta', () => {
    const data = jp2(RGB, enumeratedColor(18));

    const { rows, problems } = drawJpx(data, '/ColorSpace /DeviceRGB /BitsPerComponent 1', 16, 12);

    expect(problems).toEqual([]);
    expect(rows[0]?.slice(0, 3)).toEqual([value(0, 0, 0), value(0, 0, 1), value(0, 0, 2)]);
  });

  test('las dimensiones del códec mandan sobre /Width y /Height', () => {
    const { image, rows } = drawJpx(GRAY, '', 7, 900);

    expect([image?.width, image?.height]).toEqual([40, 32]);
    expect(rows).toHaveLength(32);
    expect(rows[5]?.[9]).toBe(value(3, 5));
  });

  test('/Decode invierte las muestras', () => {
    const { rows } = drawJpx(GRAY, '/Decode [1 0]');

    expect(rows[2]?.[3]).toBe(255 - value(1, 2));
  });

  test('un /ColorSpace Indexed usa las muestras como índices', () => {
    const lookup = Array.from({ length: 256 }, (_, index) =>
      [index, 0, 255 - index].map((channel) => channel.toString(16).padStart(2, '0')).join(''),
    ).join('');

    const { rows } = drawJpx(GRAY, `/ColorSpace [/Indexed /DeviceRGB 255 <${lookup}>]`);

    expect(rows[0]?.slice(3, 6)).toEqual([value(1, 0), 0, 255 - value(1, 0)]);
  });

  test('reduce las muestras de 16 bits a la salida', () => {
    const { rows } = drawJpx(fromBase64(SIXTEEN_BITS));

    expect(rows[1]?.[3]).toBe(Math.round((((1601 + 2003) % 65536) / 65535) * 255));
  });

  test('/Mask por rango de color deja transparentes las muestras del rango', () => {
    const { image, rows } = drawJpx(GRAY, `/Mask [${value(1, 0)} ${value(1, 0)}]`);

    expect(image?.format).toBe('rgba-premultiplied');
    expect(rows[0]?.slice(4, 8)).toEqual([0, 0, 0, 0]);
    expect(rows[0]?.slice(8, 12)).toEqual([value(2, 0), value(2, 0), value(2, 0), 255]);
  });

  test.each([
    ['sin /SMaskInData', ''],
    ['con /SMaskInData 0', '/SMaskInData 0'],
  ])('%s el canal de opacidad no se usa', (_name, entries) => {
    const { image } = drawJpx(ALPHA, entries);

    expect(image?.format).toBe('rgb');
  });

  test('/SMaskInData 1 aplica la opacidad que indica cdef', () => {
    const { image, rows } = drawJpx(ALPHA, '/SMaskInData 1');
    const alpha = value(2, 1, 1);
    const level = Math.round((value(2, 1, 0) * alpha) / 255);

    expect(image?.format).toBe('rgba-premultiplied');
    expect(rows[1]?.slice(8, 12)).toEqual([level, level, level, alpha]);
  });

  test('/SMaskInData 2 toma los colores como premezclados con la opacidad', () => {
    const { rows } = drawJpx(ALPHA, '/SMaskInData 2');
    const alpha = value(2, 1, 1);
    const level = Math.min(value(2, 1, 0), alpha);

    expect(rows[1]?.slice(8, 12)).toEqual([level, level, level, alpha]);
  });

  test('una /SMask explícita gana a la opacidad del fichero', () => {
    const mask: Extra = [
      5,
      { dictionary: `${RAW_GRAY} /Width 16 /Height 12`, data: new Uint8Array(192).fill(255) },
    ];

    const { rows } = drawJpx(ALPHA, '/SMaskInData 1 /SMask 5 0 R', 16, 12, [mask]);

    expect(rows[1]?.[11]).toBe(255);
  });

  test('una imagen JPXDecode sirve de /SMask', () => {
    const mask: Extra = [
      5,
      { dictionary: `${RAW_GRAY} /Width 40 /Height 32 /Filter /JPXDecode`, data: GRAY },
    ];
    const black = new Uint8Array(40 * 32);

    const { rows, problems } = drawJpx(
      black,
      '/ColorSpace /DeviceGray /BitsPerComponent 8 /SMask 5 0 R',
      40,
      32,
      [mask],
      '',
    );

    expect(problems).toEqual([]);
    expect(rows[3]?.[4 * 2 + 3]).toBe(value(2, 3));
  });

  test('una imagen JPXDecode sirve de /Mask y pinta donde la muestra es cero', () => {
    const mask: Extra = [
      5,
      {
        dictionary:
          '/Type /XObject /Subtype /Image /ImageMask true /Width 40 /Height 32 /Filter /JPXDecode',
        data: GRAY,
      },
    ];

    const { rows, problems } = drawJpx(
      new Uint8Array(40 * 32).fill(200),
      '/ColorSpace /DeviceGray /BitsPerComponent 8 /Mask 5 0 R',
      40,
      32,
      [mask],
      '',
    );

    expect(problems).toEqual([]);
    const alphas = [0, 1, 2, 3, 30].map((x) => rows[0]?.[x * 4 + 3]);
    expect(alphas).toEqual([0, 1, 2, 3, 30].map((x) => (value(x, 0) < 128 ? 255 : 0)));
  });

  test('un codestream truncado se dibuja y anota el problema', () => {
    const whole = fromBase64(RLCP);

    const { rows, problems } = drawJpx(whole.subarray(0, 700));

    expect(rows).toHaveLength(32);
    expect(problems).toHaveLength(1);
  });

  test('un fichero que no es JPEG 2000 cuesta solo esa imagen', () => {
    const { image, problems } = drawJpx(encoder.encode('no soy una imagen'));

    expect(image).toBeUndefined();
    expect(problems).toHaveLength(1);
  });
});

describe('presupuesto de página con JPEG 2000', () => {
  test('agotarlo al decodificar deja la página parcial', () => {
    const content = encoder.encode('1 0 0 rg 0 90 10 10 re f /Im Do');
    const bytes = buildClassicPdf(
      new Map<number, PdfFixture>([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [
          3,
          '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /XObject << /Im 5 0 R >> >> /Contents 4 0 R >>',
        ],
        [4, { dictionary: '', data: content }],
        [
          5,
          {
            dictionary: '/Type /XObject /Subtype /Image /Width 40 /Height 32 /Filter /JPXDecode',
            data: GRAY,
          },
        ],
      ]),
      '/Root 1 0 R',
    );

    const result = openDocument(bytes, { page: { maxWork: 20_000 } }).renderPage(0, 100);

    expect(result.problems.join(' ')).toContain('presupuesto de trabajo');
    expect(result.problems.join(' ')).not.toContain('Imagen /Im');
    expect([...result.surface.pixels.subarray(0, 3)]).toEqual([255, 0, 0]);
  });
});
