import { expect, test } from 'bun:test';
import { CosDocument } from '../src/cos/document.ts';
import { PdfError } from '../src/cos/pdf-error.ts';
import { RasterError } from '../src/raster/raster-error.ts';
import type { Surface } from '../src/raster/surface.ts';
import { DocumentError, openDocument, PageError } from '../src/render/open-document.ts';
import { buildClassicPdf, buildCompressedPdf } from './pdf-builder.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const CATALOG = '<< /Type /Catalog /Pages 2 0 R >>';
const WHITE = [255, 255, 255, 255] as const;
const RED = [255, 0, 0, 255] as const;
const GREEN = [0, 255, 0, 255] as const;
const BLUE = [0, 0, 255, 255] as const;
const YELLOW = [255, 255, 0, 255] as const;

type FixturePage = {
  readonly page: string;
  readonly content?: string;
  readonly raw?: boolean;
};

function buildPdf(pages: readonly FixturePage[]): Uint8Array {
  const objects = new Map<number, string | { dictionary: string; data: Uint8Array }>();
  objects.set(1, CATALOG);
  const kids: string[] = [];
  let next = 3;
  for (const fixture of pages) {
    const pageNumber = next;
    next += 1;
    kids.push(`${pageNumber} 0 R`);
    if (fixture.raw === true) {
      objects.set(pageNumber, fixture.page);
      continue;
    }
    if (fixture.content === undefined) {
      objects.set(pageNumber, `<< ${fixture.page} >>`);
      continue;
    }
    const contentNumber = next;
    next += 1;
    objects.set(contentNumber, { dictionary: '', data: encoder.encode(fixture.content) });
    objects.set(pageNumber, `<< ${fixture.page} /Contents ${contentNumber} 0 R >>`);
  }
  objects.set(2, `<< /Type /Pages /Kids [${kids.join(' ')}] >>`);
  return buildClassicPdf(objects, '/Root 1 0 R');
}

function pixel(surface: Surface, x: number, y: number): readonly [number, number, number, number] {
  const index = (y * surface.width + x) * 4;
  return [
    surface.pixels[index] ?? -1,
    surface.pixels[index + 1] ?? -1,
    surface.pixels[index + 2] ?? -1,
    surface.pixels[index + 3] ?? -1,
  ];
}

function threePages(): Map<number, string> {
  return new Map([
    [1, CATALOG],
    [2, '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] >>'],
    [3, '<< /Type /Page >>'],
    [4, '<< /Type /Page >>'],
    [5, '<< /Type /Page /MediaBox [0 0 300 400] >>'],
  ]);
}

test('abre un PDF clásico de tres páginas', () => {
  expect(openDocument(buildClassicPdf(threePages(), '/Root 1 0 R')).pageCount).toBe(3);
});

test('abre un PDF comprimido de tres páginas', () => {
  expect(openDocument(buildCompressedPdf(threePages(), '/Root 1 0 R')).pageCount).toBe(3);
});

test('no sustituye el catálogo al superar la profundidad máxima en su contenido', () => {
  const objects = threePages();
  objects.set(1, '['.repeat(257) + ']'.repeat(257));
  objects.set(6, CATALOG);
  expect(() => openDocument(buildClassicPdf(objects, '/Root 1 0 R'))).toThrow(/Profundidad máxima/);
});

test('reconstruye una xref legible con la entrada del catálogo desplazada', () => {
  const original = decoder.decode(buildClassicPdf(threePages(), '/Root 1 0 R'));
  const marker = '\n1 1\n';
  const start = original.indexOf(marker) + marker.length;
  const offset = Number(original.slice(start, start + 10));
  const shifted = String(offset + 1).padStart(10, '0');
  const damaged = encoder.encode(original.slice(0, start) + shifted + original.slice(start + 10));
  expect(() =>
    CosDocument.open(damaged).resolve({ kind: 'reference', objectNumber: 1, generation: 0 }),
  ).toThrow(PdfError);
  expect(openDocument(damaged).pageCount).toBe(3);
});

test('cuenta las páginas rotas', () => {
  const bytes = buildClassicPdf(
    new Map([
      [1, CATALOG],
      [2, '<< /Type /Pages /Kids [3 0 R 4 0 R] >>'],
      [3, '42'],
      [4, '<< /Type /Page >>'],
    ]),
    '/Root 1 0 R',
  );
  expect(openDocument(bytes).pageCount).toBe(2);
});

test('rechaza bytes que no son un PDF con la causa original', () => {
  let caught: unknown;
  try {
    openDocument(encoder.encode('esto no es un pdf'));
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(DocumentError);
  if (caught instanceof DocumentError) expect(caught.cause).toBeInstanceOf(PdfError);
});

const CORNER_CONTENT =
  '1 0 0 rg 100 50 100 80 re f ' +
  '0 1 0 rg 300 50 100 80 re f ' +
  '0 0 1 rg 100 170 100 80 re f ' +
  '1 1 0 rg 300 170 100 80 re f';

const ROTATION_CASES = [
  {
    rotation: 0,
    width: 300,
    height: 200,
    samples: [
      [50, 160, RED],
      [250, 160, GREEN],
      [50, 40, BLUE],
      [250, 40, YELLOW],
    ],
    center: [150, 100],
  },
  {
    rotation: 90,
    width: 200,
    height: 300,
    samples: [
      [40, 50, RED],
      [40, 250, GREEN],
      [160, 50, BLUE],
      [160, 250, YELLOW],
    ],
    center: [100, 150],
  },
  {
    rotation: 180,
    width: 300,
    height: 200,
    samples: [
      [250, 40, RED],
      [50, 40, GREEN],
      [250, 160, BLUE],
      [50, 160, YELLOW],
    ],
    center: [150, 100],
  },
  {
    rotation: 270,
    width: 200,
    height: 300,
    samples: [
      [160, 250, RED],
      [160, 50, GREEN],
      [40, 250, BLUE],
      [40, 50, YELLOW],
    ],
    center: [100, 150],
  },
] as const;

for (const expected of ROTATION_CASES) {
  test(`dibuja una caja desplazada con /Rotate ${expected.rotation}`, () => {
    const bytes = buildPdf([
      {
        page: `/Type /Page /MediaBox [100 50 400 250] /Rotate ${expected.rotation}`,
        content: CORNER_CONTENT,
      },
    ]);
    const result = openDocument(bytes).renderPage(0, 300);

    expect(result.surface.width).toBe(expected.width);
    expect(result.surface.height).toBe(expected.height);
    for (const [x, y, color] of expected.samples) {
      expect(pixel(result.surface, x, y)).toEqual(color);
    }
    const [centerX, centerY] = expected.center;
    expect(pixel(result.surface, centerX, centerY)).toEqual(WHITE);
    expect(result.problemCount).toBe(0);
  });
}

test('respeta un CropBox menor que el MediaBox', () => {
  const bytes = buildPdf([
    {
      page: '/Type /Page /MediaBox [0 0 600 800] /CropBox [100 100 500 500]',
      content: '0 0 1 rg 0 0 80 80 re f 1 0 0 rg 100 100 100 100 re f',
    },
  ]);
  const result = openDocument(bytes).renderPage(0, 200);

  expect(result.widthPoints).toBe(400);
  expect(result.heightPoints).toBe(400);
  expect(result.surface.width).toBe(200);
  expect(result.surface.height).toBe(200);
  expect(pixel(result.surface, 25, 175)).toEqual(RED);
  expect(pixel(result.surface, 0, 0)).toEqual(WHITE);
  expect(pixel(result.surface, 175, 175)).toEqual(WHITE);
});

test('un operador desconocido entre dos rectángulos no impide ver los dos', () => {
  const bytes = buildPdf([
    {
      page: '/Type /Page /MediaBox [0 0 100 100]',
      content: '1 0 0 rg 0 0 50 100 re f operadorRaro ' + '0 1 0 rg 50 0 50 100 re f',
    },
  ]);
  const result = openDocument(bytes).renderPage(0, 100);

  expect(pixel(result.surface, 25, 50)).toEqual(RED);
  expect(pixel(result.surface, 75, 50)).toEqual(GREEN);
  expect(result.problemCount).toBe(1);
  expect(result.problems[0]).toContain('operadorRaro');
});

test('una página rota da PageError y las demás se dibujan', () => {
  const bytes = buildPdf([
    { page: '42', raw: true },
    {
      page: '/Type /Page /MediaBox [0 0 100 100]',
      content: '1 0 0 rg 0 0 100 100 re f',
    },
    {
      page: '/Type /Page /MediaBox [0 0 100 100]',
      content: '0 0 1 rg 0 0 100 100 re f',
    },
  ]);
  const document = openDocument(bytes);

  expect(document.pageCount).toBe(3);
  let caught: unknown;
  try {
    document.renderPage(0, 100);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(PageError);
  if (caught instanceof PageError) expect(caught.cause).toBeInstanceOf(PdfError);
  expect(pixel(document.renderPage(1, 100).surface, 50, 50)).toEqual(RED);
  expect(pixel(document.renderPage(2, 100).surface, 50, 50)).toEqual(BLUE);
});

test('un RasterError también sale como PageError con causa', () => {
  const bytes = buildPdf([
    {
      page: '/Type /Page /MediaBox [0 0 100 100]',
      content: '1 0 0 rg 0 0 100 100 re f',
    },
  ]);
  const document = openDocument(bytes);

  let caught: unknown;
  try {
    document.renderPage(0, 100_000_000);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(PageError);
  if (caught instanceof PageError) expect(caught.cause).toBeInstanceOf(RasterError);
});

test('una página sin contenido sale blanca', () => {
  const bytes = buildPdf([{ page: '/Type /Page /MediaBox [0 0 100 50]' }]);
  const result = openDocument(bytes).renderPage(0, 100);

  expect(result.widthPoints).toBe(100);
  expect(result.heightPoints).toBe(50);
  expect(result.surface.width).toBe(100);
  expect(result.surface.height).toBe(50);
  expect(result.problemCount).toBe(0);
  for (let y = 0; y < result.surface.height; y += 1) {
    for (let x = 0; x < result.surface.width; x += 1) {
      expect(pixel(result.surface, x, y)).toEqual(WHITE);
    }
  }
});

test('un trazo con cm de escala desigual cae en su sitio', () => {
  const bytes = buildPdf([
    {
      page: '/Type /Page /MediaBox [0 0 100 100]',
      content: '1 0 0 RG 4 w 2 0 0 1 0 0 cm 10 20 m 10 80 l S',
    },
  ]);
  const result = openDocument(bytes).renderPage(0, 100);

  expect(pixel(result.surface, 20, 50)).toEqual(RED);
  expect(pixel(result.surface, 10, 50)).toEqual(WHITE);
  expect(pixel(result.surface, 30, 50)).toEqual(WHITE);
  expect(pixel(result.surface, 20, 15)).toEqual(WHITE);
});

test('aplica UserUnit al tamaño en puntos y a la matriz de la página', () => {
  const bytes = buildPdf([
    {
      page: '/Type /Page /MediaBox [0 0 100 50] /UserUnit 2',
      content: '1 0 0 rg 0 0 100 50 re f',
    },
  ]);
  const result = openDocument(bytes).renderPage(0, 400);

  expect(result.widthPoints).toBe(200);
  expect(result.heightPoints).toBe(100);
  expect(result.surface.width).toBe(400);
  expect(result.surface.height).toBe(200);
  expect(pixel(result.surface, 200, 100)).toEqual(RED);
});
