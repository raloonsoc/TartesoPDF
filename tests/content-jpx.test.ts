import { describe, expect, test } from 'bun:test';
import { fromBase64 } from './ccitt-fixtures.ts';
import { createImageXObjectSource, findImageXObjectStream } from '../src/content/image-xobject.ts';
import type { JpxBudget } from '../src/images/jpx-budget.ts';
import { openDocument } from '../src/render/open-document.ts';
import { buildContentPage, interpretContent } from './content-fixtures.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';
import { box, channelDefinitions, enumeratedColor, jp2, uint } from './jpx-builder.ts';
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

  test.each([
    ['sin /ColorSpace se ignora', '/Decode [1 0]', value(1, 2)],
    ['sin /ColorSpace se ignora aunque no sea válido', '/Decode [1]', value(1, 2)],
    ['con /ColorSpace invierte', '/ColorSpace /DeviceGray /Decode [1 0]', 255 - value(1, 2)],
  ])('/Decode %s', (_name, entries, expected) => {
    const { rows, problems } = drawJpx(GRAY, entries);

    expect(problems).toEqual([]);
    expect(rows[2]?.[3]).toBe(expected);
  });

  test('una máscara de imagen aplica /Decode', () => {
    const paint = (entries: string) =>
      drawJpx(GRAY, `/ImageMask true ${entries}`, 40, 32).rows[0] ?? [];

    expect(paint('/Decode [1 0]')).toEqual(paint('').map((pixel) => 255 - pixel));
  });

  test('un /SMask sin /ColorSpace ignora /Decode', () => {
    const mask: Extra = [
      5,
      {
        dictionary: '/Subtype /Image /Width 40 /Height 32 /Filter /JPXDecode /Decode [1 0]',
        data: GRAY,
      },
    ];

    const { rows } = drawJpx(
      new Uint8Array(40 * 32).fill(255),
      '/ColorSpace /DeviceGray /BitsPerComponent 8 /SMask 5 0 R',
      40,
      32,
      [mask],
      '',
    );

    expect(rows[0]?.[7]).toBe(value(1, 0));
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

const PALETTE = box(
  'pclr',
  uint(256, 2),
  [3, 7, 7, 7],
  Array.from({ length: 256 }, (_, index) => [index, 255 - index, 7]).flat(),
);
const PALETTED = jp2(
  GRAY,
  enumeratedColor(16),
  PALETTE,
  box('cmap', [0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 1, 2]),
);

describe('paleta y color del JP2 con /ColorSpace', () => {
  test('un /ColorSpace que no es Indexed aplica la paleta', () => {
    const { rows, problems } = drawJpx(PALETTED, '/ColorSpace /DeviceRGB', 40, 32);

    expect(problems).toEqual([]);
    expect(rows[0]?.slice(3, 6)).toEqual([value(1, 0), 255 - value(1, 0), 7]);
  });

  test('como /SMask la opacidad sale de la paleta y no de los índices', () => {
    const inverted = box(
      'pclr',
      uint(256, 2),
      [1, 7],
      Array.from({ length: 256 }, (_, index) => 255 - index),
    );
    const soft = jp2(GRAY, enumeratedColor(17), inverted, box('cmap', [0, 0, 1, 0]));
    const mask: Extra = [
      5,
      { dictionary: `${RAW_GRAY} /Width 40 /Height 32 /Filter /JPXDecode`, data: soft },
    ];

    const { rows } = drawJpx(
      new Uint8Array(40 * 32).fill(255),
      '/ColorSpace /DeviceGray /BitsPerComponent 8 /SMask 5 0 R',
      40,
      32,
      [mask],
      '',
    );

    expect(rows[0]?.[7]).toBe(255 - value(1, 0));
  });

  test.each([
    ['sRGB con un solo canal', jp2(GRAY, enumeratedColor(16)), 40, value(1, 0)],
    ['gris con tres canales', jp2(RGB, enumeratedColor(17)), 16, value(1, 0, 0)],
  ])('un colr %s se ignora y el espacio sale de los canales', (_name, data, width, red) => {
    const { rows, problems } = drawJpx(data, '', width, 32);

    expect(problems).toEqual([]);
    expect(rows[0]?.[3]).toBe(red);
  });
});

describe('transparencia del fichero frente a /Mask', () => {
  test.each([
    [
      'una máscara de imagen',
      '/SMaskInData 1 /Mask 5 0 R',
      [
        5,
        {
          dictionary:
            '/Type /XObject /Subtype /Image /ImageMask true /BitsPerComponent 1 /Width 8 /Height 1',
          data: Uint8Array.of(0x0f),
        },
      ] as Extra,
    ],
    ['un rango de color', '/SMaskInData 1 /Mask [0 255]', undefined],
  ])('/SMaskInData gana a %s', (_name, entries, mask) => {
    const { image, rows } = drawJpx(ALPHA, entries, 16, 12, mask === undefined ? [] : [mask]);

    expect(image?.coverage).toBeUndefined();
    expect(rows[1]?.[11]).toBe(value(2, 1, 1));
  });
});

describe('presupuesto compartido entre la imagen y su máscara', () => {
  const dictionary = '/Type /XObject /Subtype /Image /Width 40 /Height 32 /Filter /JPXDecode';

  function fits(entries: string, capacity: number): boolean {
    const { document } = buildContentPage({
      contents: '',
      resources: '<< /XObject << /Im 4 0 R >> >>',
      extraObjects: [
        [4, { dictionary: `${dictionary} ${entries}`, data: GRAY }],
        [5, { dictionary: `${dictionary} /ColorSpace /DeviceGray`, data: GRAY }],
      ],
    });
    const resources = {
      kind: 'dictionary' as const,
      entries: new Map([
        [
          'XObject',
          {
            kind: 'dictionary' as const,
            entries: new Map([
              ['Im', { kind: 'reference' as const, objectNumber: 4, generation: 0 }],
            ]),
          },
        ],
      ]),
    };
    const stream = findImageXObjectStream(document, resources, 'Im');
    const budget: JpxBudget = { retained: capacity, work: 2 ** 33, chargeWork: undefined };
    try {
      createImageXObjectSource(document, stream, resources, 'Im', budget);
      return true;
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('memoria')) throw error;
      return false;
    }
  }

  test('una imagen que cabe sola deja de caber con una máscara igual', () => {
    let low = 0;
    let high = 1 << 22;
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if (fits('', middle)) high = middle;
      else low = middle;
    }

    expect(fits('', high)).toBe(true);
    expect(fits('/SMask 5 0 R', high)).toBe(false);
  });
});

const FOUR_PALETTE = box(
  'pclr',
  uint(256, 2),
  [4, 7, 7, 7, 7],
  Array.from({ length: 256 }, (_, index) => [index, 255 - index, 7, 30]).flat(),
);
const FOUR_MAPPING = box('cmap', [0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 1, 2, 0, 0, 1, 3]);
const FOUR_COLORS = channelDefinitions([0, 0, 1], [1, 0, 2], [2, 0, 3], [3, 0, 4]);

function fourChannels(space: number, ...boxes: Uint8Array[]): number[][] {
  const data = jp2(GRAY, enumeratedColor(space), FOUR_PALETTE, FOUR_MAPPING, ...boxes);
  return drawJpx(data, '', 40, 32).rows;
}

describe('colr que no cuadra con los canales de color', () => {
  test('cuatro canales declarados como color son CMYK aunque diga sRGB', () => {
    expect(fourChannels(16, FOUR_COLORS)).toEqual(fourChannels(12, FOUR_COLORS));
  });

  test('sin cdef el canal que sobra no cambia el espacio', () => {
    expect(fourChannels(16)[0]?.slice(3, 6)).toEqual([value(1, 0), 255 - value(1, 0), 7]);
  });
});
