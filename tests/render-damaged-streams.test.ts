import { expect, test } from 'bun:test';
import { constants, deflateSync } from 'node:zlib';
import { openDocument } from '../src/render/open-document.ts';
import type { RenderPageResult } from '../src/render/render-page.ts';
import { buildClassicPdf, buildCompressedPdf, type PdfFixture } from './pdf-builder.ts';

const encoder = new TextEncoder();
const CATALOG = '<< /Type /Catalog /Pages 2 0 R >>';
const PAGES = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
const SIDE = 100;
const RED = [255, 0, 0, 255];
const BLACK = [0, 0, 0, 255];
const WHITE = [255, 255, 255, 255];
const FIRST_SQUARE = '1 0 0 rg 0 50 50 50 re f\n';
const FILLER = '0 0 m '.repeat(400);

function truncated(data: Uint8Array, kept: number): Uint8Array {
  return deflateSync(data, { level: 0 }).subarray(0, kept);
}

function damagedContent(dictionary = ''): PdfFixture {
  const content = encoder.encode(`${FIRST_SQUARE}${FILLER}0 0 50 50 re f\n`);
  return { dictionary: `${dictionary} /Filter /FlateDecode`, data: truncated(content, 200) };
}

function render(resources: string, contents: PdfFixture, extra?: PdfFixture): RenderPageResult {
  const objects = new Map<number, PdfFixture>([
    [1, CATALOG],
    [2, PAGES],
    [
      3,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources << ${resources} >> >>`,
    ],
    [4, contents],
  ]);
  if (extra !== undefined) objects.set(5, extra);
  return openDocument(buildClassicPdf(objects, '/Root 1 0 R')).renderPage(0, SIDE);
}

function pixel(result: RenderPageResult, x: number, y: number): number[] {
  const start = (y * result.surface.width + x) * 4;
  return [...result.surface.pixels.subarray(start, start + 4)];
}

function text(content: string): PdfFixture {
  return { dictionary: '', data: encoder.encode(content) };
}

test('un content stream truncado ejecuta lo que se pudo leer y anota el problema', () => {
  const result = render('', damagedContent());

  expect(pixel(result, 25, 25)).toEqual(RED);
  expect(pixel(result, 25, 75)).toEqual(WHITE);
  expect(result.problems.join('\n')).toContain('Flate está truncado o dañado');
});

test('un formulario truncado dibuja lo que se pudo leer', () => {
  const result = render(
    '/XObject << /F 5 0 R >>',
    text('/F Do'),
    damagedContent('/Type /XObject /Subtype /Form /BBox [0 0 100 100]'),
  );

  expect(pixel(result, 25, 25)).toEqual(RED);
  expect(result.problems.join('\n')).toContain('Flate está truncado o dañado');
});

test('un content stream sin bloque final pero vaciado no anota ningún problema', () => {
  const data = deflateSync(encoder.encode(FIRST_SQUARE), { finishFlush: constants.Z_SYNC_FLUSH });
  const result = render('', { dictionary: '/Filter /FlateDecode', data });

  expect(pixel(result, 25, 25)).toEqual(RED);
  expect(result.problemCount).toBe(0);
});

test('una imagen truncada dibuja sus filas válidas y deja ver el papel en las demás', () => {
  const size = 40;
  const data = truncated(new Uint8Array(size * size), 7 + size * (size / 2));
  const result = render('/XObject << /I 5 0 R >>', text('q 100 0 0 100 0 0 cm /I Do Q'), {
    dictionary: `/Type /XObject /Subtype /Image /Width ${size} /Height ${size} /BitsPerComponent 8 /ColorSpace /DeviceGray /Filter /FlateDecode`,
    data,
  });

  expect(pixel(result, 50, 20)).toEqual(BLACK);
  expect(pixel(result, 50, 80)).toEqual(WHITE);
  expect(result.problems.join('\n')).toContain('Flate está truncado o dañado');
});

test('un stream de objetos truncado no se acepta a medias', () => {
  const bytes = buildCompressedPdf(
    new Map([
      [1, CATALOG],
      [2, PAGES],
      [3, '<< /Type /Page /Parent 2 0 R >>'],
    ]),
    '/Root 1 0 R',
  );
  const source = Buffer.from(bytes);
  const start = source.indexOf('stream\n', source.indexOf('/ObjStm')) + 'stream\n'.length;
  const end = source.indexOf('\nendstream', start);
  source.fill(0xff, end - 12, end);

  expect(() => openDocument(source)).toThrow();
});

test('una imagen truncada con máscara suave tampoco pinta las filas que faltan', () => {
  const size = 40;
  const image = `/Type /XObject /Subtype /Image /Width ${size} /Height ${size} /BitsPerComponent 8 /ColorSpace /DeviceGray`;
  const objects = new Map<number, PdfFixture>([
    [1, CATALOG],
    [2, PAGES],
    [
      3,
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources << /XObject << /I 5 0 R >> >> >>',
    ],
    [4, text('q 100 0 0 100 0 0 cm /I Do Q')],
    [
      5,
      {
        dictionary: `${image} /SMask 6 0 R /Filter /FlateDecode`,
        data: truncated(new Uint8Array(size * size), 7 + size * (size / 2)),
      },
    ],
    [6, { dictionary: image, data: new Uint8Array(size * size).fill(255) }],
  ]);

  const result = openDocument(buildClassicPdf(objects, '/Root 1 0 R')).renderPage(0, SIDE);

  expect(pixel(result, 50, 20)).toEqual(BLACK);
  expect(pixel(result, 50, 80)).toEqual(WHITE);
});

test('el glifo truncado de una fuente Type3 pinta lo que se pudo leer', () => {
  const content = encoder.encode(`1000 0 d0 0 0 500 500 re f\n${FILLER}`);
  const result = render(
    '/Font << /T << /Type /Font /Subtype /Type3 /FontBBox [0 0 1000 1000] /FontMatrix [0.001 0 0 0.001 0 0] /FirstChar 65 /LastChar 65 /Widths [1000] /Encoding << /Differences [65 /a] >> /CharProcs << /a 5 0 R >> >> >>',
    text('1 0 0 rg BT /T 100 Tf 0 0 Td (A) Tj ET'),
    { dictionary: '/Filter /FlateDecode', data: truncated(content, 200) },
  );

  expect(pixel(result, 25, 75)).toEqual(RED);
  expect(result.problems.join('\n')).toContain('Flate está truncado o dañado');
});

test('la apariencia truncada de una anotación dibuja lo que se pudo leer', () => {
  const objects = new Map<number, PdfFixture>([
    [1, CATALOG],
    [2, PAGES],
    [
      3,
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Annots [<< /Type /Annot /Subtype /Square /Rect [0 0 100 100] /AP << /N 4 0 R >> >>] >>',
    ],
    [4, damagedContent('/Type /XObject /Subtype /Form /BBox [0 0 100 100]')],
  ]);

  const result = openDocument(buildClassicPdf(objects, '/Root 1 0 R')).renderPage(0, SIDE);

  expect(pixel(result, 25, 25)).toEqual(RED);
  expect(result.problems.join('\n')).toContain('Flate está truncado o dañado');
});

const IMAGE_SIDE = 40;

function grayImage(width: number, height: number, extra = ''): string {
  return `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /BitsPerComponent 8 /ColorSpace /DeviceGray ${extra}`;
}

function halfImage(extra: string): PdfFixture {
  const pixels = new Uint8Array(IMAGE_SIDE * IMAGE_SIDE);
  return {
    dictionary: `${grayImage(IMAGE_SIDE, IMAGE_SIDE, extra)} /Filter /FlateDecode`,
    data: truncated(pixels, 7 + IMAGE_SIDE * (IMAGE_SIDE / 2)),
  };
}

function renderImage(image: PdfFixture, mask: PdfFixture): RenderPageResult {
  const objects = new Map<number, PdfFixture>([
    [1, CATALOG],
    [2, PAGES],
    [
      3,
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources << /XObject << /I 5 0 R >> >> >>',
    ],
    [4, text('q 100 0 0 100 0 0 cm /I Do Q')],
    [5, image],
    [6, mask],
  ]);
  return openDocument(buildClassicPdf(objects, '/Root 1 0 R')).renderPage(0, SIDE);
}

test.each([4, 80])(
  'una imagen truncada no pinta las filas que faltan con una máscara suave de %d filas',
  (rows) => {
    const result = renderImage(halfImage('/SMask 6 0 R'), {
      dictionary: grayImage(2, rows),
      data: new Uint8Array(2 * rows).fill(255),
    });

    expect(pixel(result, 50, 20)).toEqual(BLACK);
    expect(pixel(result, 50, 80)).toEqual(WHITE);
  },
);

test.each(['[0 1]', '[1 0]'])(
  'las filas que faltan de una máscara suave son transparentes con /Decode %s',
  (decode) => {
    const opaque = decode === '[0 1]' ? 255 : 0;
    const samples = new Uint8Array(IMAGE_SIDE * IMAGE_SIDE).fill(opaque);
    const result = renderImage(
      {
        dictionary: grayImage(IMAGE_SIDE, IMAGE_SIDE, '/SMask 6 0 R'),
        data: new Uint8Array(IMAGE_SIDE * IMAGE_SIDE),
      },
      {
        dictionary: `${grayImage(IMAGE_SIDE, IMAGE_SIDE, `/Decode ${decode}`)} /Filter /FlateDecode`,
        data: truncated(samples, 7 + IMAGE_SIDE * (IMAGE_SIDE / 2)),
      },
    );

    expect(pixel(result, 50, 20)).toEqual(BLACK);
    expect(pixel(result, 50, 80)).toEqual(WHITE);
  },
);

test('una imagen con predictor y un byte sobrante conserva todas sus filas', () => {
  const columns = 40;
  const rows = 20;
  const data = new Uint8Array(rows * (columns + 1) + 1);
  const result = renderImage(
    {
      dictionary: `${grayImage(columns, rows)} /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns ${columns} >>`,
      data: deflateSync(data),
    },
    text(''),
  );

  expect(pixel(result, 50, 20)).toEqual(BLACK);
  expect(pixel(result, 50, 80)).toEqual(BLACK);
  expect(result.problemCount).toBe(0);
});

test('estirar una máscara de otra altura no descarta parte de una fila válida', () => {
  const result = renderImage(
    {
      dictionary: `${grayImage(1, 2, '/SMask 6 0 R')} /Filter /FlateDecode`,
      data: truncated(new Uint8Array(2), 8),
    },
    { dictionary: grayImage(1, 3), data: new Uint8Array(3).fill(255) },
  );

  expect(pixel(result, 50, 45)).toEqual(BLACK);
  expect(pixel(result, 50, 55)).toEqual(WHITE);
});
