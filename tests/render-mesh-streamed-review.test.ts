import { describe, expect, test } from 'bun:test';
import { constants, deflateSync } from 'node:zlib';
import type { Surface } from '../src/raster/surface.ts';
import { openDocument } from '../src/render/open-document.ts';
import {
  createSecurityFixture,
  buildClassicEncryptedPdf,
  type EncryptedObjectFixture,
} from './encryption-fixtures.ts';
import {
  bytesOf,
  meshDictionary,
  packRecords,
  patch,
  type Point,
  rectangleBoundary,
  renderMesh,
  vertex,
} from './mesh-fixtures.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

const ABOVE_VERTEX_LIMIT = (1 << 18) + 2;
const ABOVE_BYTE_LIMIT_TRIANGLES = 1 << 20;
const PATCH_LIMIT = 1 << 14;
const SLOW_TEST_MILLISECONDS = 60_000;
const FLATE = { Filter: '/FlateDecode' };
const WHITE = [255, 255, 255];
const encoder = new TextEncoder();

const TRIANGLE = packRecords([
  vertex(0, [10, 10], [255, 0, 0]),
  vertex(0, [90, 10], [255, 0, 0]),
  vertex(0, [10, 90], [255, 0, 0]),
]);

const NOTHING = packRecords([
  vertex(0, [1, 1], [0, 0, 0]),
  vertex(0, [1, 1], [0, 0, 0]),
  vertex(0, [1, 1], [0, 0, 0]),
]);

function joined(parts: readonly Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function repeated(record: Uint8Array, times: number): Uint8Array {
  const result = new Uint8Array(record.length * times);
  for (let index = 0; index < times; index++) result.set(record, index * record.length);
  return result;
}

function rgbAt(surface: Surface, x: number, y: number): number[] {
  const offset = ((surface.height - 1 - y) * surface.width + x) * 4;
  return [...surface.pixels.subarray(offset, offset + 3)];
}

function pageObjects(
  side: number,
  resources: string,
  content: string,
  extra: readonly (readonly [number, PdfFixture])[],
): Map<number, PdfFixture> {
  return new Map<number, PdfFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [
      3,
      `<< /Type /Page /MediaBox [0 0 ${side} ${side}] /Resources ${resources} /Contents 4 0 R >>`,
    ],
    [4, { dictionary: '', data: encoder.encode(content) }],
    ...extra,
  ]);
}

function render(side: number, objects: Map<number, PdfFixture>) {
  return openDocument(buildClassicPdf(objects, '/Root 1 0 R')).renderPage(0, side);
}

describe('caché del lienzo de una malla grande', () => {
  const dictionary = meshDictionary(4, {
    ...FLATE,
    ColorSpace: '/CS',
    Function: '<< /FunctionType 2 /Domain [0 1] /N 1 /C0 [1 0 0] /C1 [1 0 0] >>',
    Decode: '[0 255 0 255 0 1]',
  });
  const data = deflateSync(
    joined([
      packRecords(
        [
          [0, 10, 10, 0],
          [0, 90, 10, 255],
          [0, 10, 90, 128],
        ].map((record) => bytesOf(record)),
      ),
      repeated(Uint8Array.from([0, 1, 1, 0]), ABOVE_VERTEX_LIMIT),
    ]),
  );
  const form = (space: string): PdfFixture => ({
    dictionary: `/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Resources << /ColorSpace << /CS ${space} >> /Shading << /Sh 10 0 R >> >>`,
    data: encoder.encode('/Sh sh'),
  });
  const draw = (content: string) =>
    render(
      100,
      pageObjects(100, '<< /XObject << /F1 11 0 R /F2 12 0 R >> >>', content, [
        [10, { dictionary, data }],
        [11, form('/DeviceRGB')],
        [12, form('[/Lab << /WhitePoint [0.95 1 1.09] /Range [-128 127 -128 127] >>]')],
      ]),
    );

  test('cada formulario pinta la función con su espacio de color', () => {
    const alone = draw('/F2 Do');
    const both = draw('/F1 Do /F2 Do');
    expect(both.problems).toEqual([]);
    expect(rgbAt(alone.surface, 30, 30)).not.toEqual([255, 0, 0]);
    expect(both.surface.pixels).toEqual(alone.surface.pixels);
  });
});

describe('ventana del lienzo', () => {
  const data = deflateSync(joined([TRIANGLE, repeated(NOTHING, ABOVE_VERTEX_LIMIT / 3)]));

  test(
    'un recorte pequeño en una página enorme dibuja la malla',
    () => {
      const result = render(
        4500,
        pageObjects(4500, '<< /Shading << /Sh1 10 0 R >> >>', '30 30 45 45 re W n /Sh1 sh', [
          [10, { dictionary: meshDictionary(4, FLATE), data }],
        ]),
      );
      expect(result.problems).toEqual([]);
      expect(rgbAt(result.surface, 40, 40)).toEqual([255, 0, 0]);
    },
    SLOW_TEST_MILLISECONDS,
  );

  test(
    'un recorte de un píxel no paga los píxeles de fuera',
    () => {
      const stacked = deflateSync(repeated(TRIANGLE, 100_000));
      const result = render(
        1000,
        pageObjects(100, '<< /Shading << /Sh1 10 0 R >> >>', '30 30 0.1 0.1 re W n /Sh1 sh', [
          [10, { dictionary: meshDictionary(4, FLATE), data: stacked }],
        ]),
      );
      expect(result.problems).toEqual([]);
      expect(rgbAt(result.surface, 300, 300)).toEqual([255, 0, 0]);
    },
    SLOW_TEST_MILLISECONDS,
  );

  test(
    'un recorte en una zona vacía no hace dibujar después lo que no se pide',
    () => {
      const stacked = deflateSync(repeated(TRIANGLE, 90_000));
      const bytes = buildClassicPdf(
        pageObjects(
          100,
          '<< /Shading << /Sh1 10 0 R >> >>',
          'q 95 95 1 1 re W n /Sh1 sh Q q 20 20 1 1 re W n /Sh1 sh Q 0 0 1 rg 50 0 10 10 re f',
          [[10, { dictionary: meshDictionary(4, FLATE), data: stacked }]],
        ),
        '/Root 1 0 R',
      );
      const result = openDocument(bytes, { page: { maxWork: 30_000_000 } }).renderPage(0, 100);
      expect(result.problems).toEqual([]);
      expect(rgbAt(result.surface, 20, 20)).toEqual([255, 0, 0]);
      expect(rgbAt(result.surface, 95, 95)).toEqual(WHITE);
      expect(rgbAt(result.surface, 55, 5)).toEqual([0, 0, 255]);
    },
    SLOW_TEST_MILLISECONDS,
  );

  test('un recorte que no cabe en el lienzo anterior se dibuja entero', () => {
    const result = renderMesh({
      dictionary: meshDictionary(4, FLATE),
      data,
      content:
        'q 15 15 5 5 re W n /Sh1 sh Q q 15 60 5 5 re W n /Sh1 sh Q q 60 15 5 5 re W n /Sh1 sh Q',
    });
    expect(result.problems).toEqual([]);
    for (const [x, y] of [
      [17, 17],
      [17, 62],
      [62, 17],
    ] as const) {
      expect(rgbAt(result.surface, x, y)).toEqual([255, 0, 0]);
    }
    expect(rgbAt(result.surface, 40, 40)).toEqual(WHITE);
  });
});

describe('subdivisión de los parches a los dos lados del tope', () => {
  const colors = [
    [0, 0, 0],
    [255, 0, 0],
    [255, 255, 0],
    [0, 255, 0],
  ];
  const curved: Point[] = [
    [10, 10],
    [0, 35],
    [40, 60],
    [10, 90],
    [35, 70],
    [60, 100],
    [90, 90],
    [70, 60],
    [100, 40],
    [90, 10],
    [60, 30],
    [35, 0],
  ];
  const tiny = patch(0, rectangleBoundary(1, 1, 0), colors);
  const patches = (count: number) =>
    renderMesh({
      dictionary: meshDictionary(6, FLATE),
      data: deflateSync(
        packRecords([patch(0, curved, colors), ...Array.from({ length: count - 1 }, () => tiny)]),
      ),
    });

  test('un parche más no cambia el dibujo', () => {
    const below = patches(PATCH_LIMIT);
    const above = patches(PATCH_LIMIT + 1);
    expect(below.problems).toEqual([]);
    expect(above.problems).toEqual([]);
    expect(above.surface.pixels).toEqual(below.surface.pixels);
  });
});

describe('daños en una malla grande', () => {
  const large = joined([TRIANGLE, repeated(NOTHING, ABOVE_BYTE_LIMIT_TRIANGLES)]);

  test(
    'un Flate sin sus cuatro últimos bytes dibuja y avisa',
    () => {
      const compressed = deflateSync(large);
      const result = renderMesh({
        dictionary: meshDictionary(4, FLATE),
        data: compressed.subarray(0, compressed.length - 4),
      });
      expect(result.problems.join(' ')).toContain('truncado o dañado');
      expect(rgbAt(result.surface, 30, 30)).toEqual([255, 0, 0]);
    },
    SLOW_TEST_MILLISECONDS,
  );

  test(
    'un Flate roto al final conserva lo que se pudo leer',
    () => {
      const last = packRecords([
        vertex(0, [50, 50], [0, 0, 255]),
        vertex(0, [90, 50], [0, 0, 255]),
        vertex(0, [50, 90], [0, 0, 255]),
      ]);
      const whole = deflateSync(joined([large, last]), { finishFlush: constants.Z_FULL_FLUSH });
      const result = renderMesh({
        dictionary: meshDictionary(4, FLATE),
        data: joined([whole, Uint8Array.from([0xff, 0xff, 0xff, 0xff])]),
      });
      expect(result.problems.join(' ')).toContain('truncado o dañado');
      expect(rgbAt(result.surface, 60, 60)).toEqual([0, 0, 255]);
    },
    SLOW_TEST_MILLISECONDS,
  );

  test(
    'un Flate con bytes detrás no avisa',
    () => {
      const result = renderMesh({
        dictionary: meshDictionary(4, FLATE),
        data: joined([deflateSync(large), Uint8Array.from([13, 10, 32, 32])]),
      });
      expect(result.problems).toEqual([]);
    },
    SLOW_TEST_MILLISECONDS,
  );

  test(
    'una fila PNG con etiqueta no válida dibuja las anteriores y avisa',
    () => {
      const rowBytes = 18;
      const rows = large.length / rowBytes;
      const predicted = new Uint8Array(rows * (rowBytes + 1));
      for (let row = 0; row < rows; row++) {
        const data = large.subarray(row * rowBytes, (row + 1) * rowBytes);
        predicted.set(data, row * (rowBytes + 1) + 1);
      }
      predicted[(rows - 1) * (rowBytes + 1)] = 5;
      const result = renderMesh({
        dictionary: meshDictionary(4, {
          ...FLATE,
          DecodeParms: `<< /Predictor 12 /Columns ${rowBytes} >>`,
        }),
        data: deflateSync(predicted),
      });
      expect(result.problems.join(' ')).toContain('etiqueta PNG 5');
      expect(rgbAt(result.surface, 30, 30)).toEqual([255, 0, 0]);
    },
    SLOW_TEST_MILLISECONDS,
  );
});

test('una malla grande cifrada con /Crypt explícito se lee a trozos', () => {
  const security = createSecurityFixture({ family: 'r4-aes', streamFilter: 'Identity' });
  const data = deflateSync(joined([repeated(NOTHING, ABOVE_VERTEX_LIMIT / 3), TRIANGLE]));
  const objects = new Map<number, EncryptedObjectFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [
      3,
      '<< /Type /Page /MediaBox [0 0 100 100] /Resources << /Shading << /Sh1 10 0 R >> >> /Contents 4 0 R >>',
    ],
    [4, { dictionary: '', data: encoder.encode('/Sh1 sh') }],
    [
      10,
      {
        dictionary: `${meshDictionary(4)} /Filter [/Crypt /FlateDecode] /DecodeParms [<< /Name /StdCF >> null]`,
        data,
        cryptFilter: 'StdCF',
      },
    ],
  ]);
  const result = openDocument(buildClassicEncryptedPdf(security, objects)).renderPage(0, 100);
  expect(result.problems).toEqual([]);
  expect(rgbAt(result.surface, 30, 30)).toEqual([255, 0, 0]);
});
