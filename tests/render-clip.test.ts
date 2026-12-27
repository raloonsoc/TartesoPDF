import { describe, expect, test } from 'bun:test';
import type { Surface } from '../src/raster/surface.ts';
import { MAX_CLIP_OPERATIONS } from '../src/raster/clip.ts';
import { openDocument } from '../src/render/open-document.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';
import {
  BAR_GLYPH,
  buildTextPdf,
  EMPTY_GLYPH,
  type EmbeddedFontSpec,
  SQUARE_GLYPH,
  TRIANGLE_GLYPH,
} from './text-fixtures.ts';
import type { TestCmap } from './truetype-builder.ts';

const encoder = new TextEncoder();
const WHITE = [255, 255, 255, 255] as const;
const BLACK = [0, 0, 0, 255] as const;
const RED = [255, 0, 0, 255] as const;
const GREEN = [0, 255, 0, 255] as const;
const BLUE = [0, 0, 255, 255] as const;

type PageOptions = {
  readonly width?: number;
  readonly height?: number;
  readonly resources?: string;
  readonly extraObjects?: readonly (readonly [number, PdfFixture])[];
};

function buildContentPdf(content: string, options: PageOptions = {}): Uint8Array {
  const width = options.width ?? 100;
  const height = options.height ?? 100;
  const resources = options.resources === undefined ? '' : ` /Resources ${options.resources}`;
  const objects = new Map<number, PdfFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, `<< /Type /Page /MediaBox [0 0 ${width} ${height}]${resources} /Contents 4 0 R >>`],
    [4, { dictionary: '', data: encoder.encode(content) }],
  ]);
  for (const [number, object] of options.extraObjects ?? []) objects.set(number, object);
  return buildClassicPdf(objects, '/Root 1 0 R');
}

function pixel(surface: Surface, x: number, y: number): readonly number[] {
  const index = (y * surface.width + x) * 4;
  return [
    surface.pixels[index] ?? -1,
    surface.pixels[index + 1] ?? -1,
    surface.pixels[index + 2] ?? -1,
    surface.pixels[index + 3] ?? -1,
  ];
}

function pdfPixel(surface: Surface, x: number, y: number): readonly number[] {
  return pixel(surface, Math.floor(x), surface.height - 1 - Math.floor(y));
}

function expectRgb(
  surface: Surface,
  x: number,
  y: number,
  expected: readonly [number, number, number, number],
  tolerance = 1,
): void {
  const actual = pixel(surface, x, y);
  expect(Math.abs((actual[0] ?? -1) - expected[0])).toBeLessThanOrEqual(tolerance);
  expect(Math.abs((actual[1] ?? -1) - expected[1])).toBeLessThanOrEqual(tolerance);
  expect(Math.abs((actual[2] ?? -1) - expected[2])).toBeLessThanOrEqual(tolerance);
  expect(actual[3]).toBe(expected[3]);
}

function expectPdfRgb(
  surface: Surface,
  x: number,
  y: number,
  expected: readonly [number, number, number, number],
  tolerance = 1,
): void {
  const actual = pdfPixel(surface, x, y);
  expect(Math.abs((actual[0] ?? -1) - expected[0])).toBeLessThanOrEqual(tolerance);
  expect(Math.abs((actual[1] ?? -1) - expected[1])).toBeLessThanOrEqual(tolerance);
  expect(Math.abs((actual[2] ?? -1) - expected[2])).toBeLessThanOrEqual(tolerance);
  expect(actual[3]).toBe(expected[3]);
}

const BASE_CMAP: TestCmap = {
  platform: 3,
  encoding: 1,
  format: 4,
  mappings: [
    [0x41, 1],
    [0x42, 2],
    [0x43, 3],
  ],
};

const TEXT_FONT: EmbeddedFontSpec = {
  name: 'ClipTextFont',
  glyphs: [EMPTY_GLYPH, SQUARE_GLYPH, TRIANGLE_GLYPH, BAR_GLYPH],
  advances: [500, 900, 800, 700],
  cmaps: [BASE_CMAP],
  encoding: '/WinAnsiEncoding',
  firstChar: 0,
  lastChar: 255,
  defaultWidth: 500,
  widths: { 65: 500, 66: 300, 67: 200 },
};

function renderText(content: string) {
  const document = openDocument(
    buildTextPdf({ fonts: [TEXT_FONT], content, mediaBox: '[0 0 200 200]' }),
  );
  const result = document.renderPage(0, 200);
  return { document, result };
}

function buildImagePdf(options: {
  readonly width?: number;
  readonly height?: number;
  readonly dictionary: string;
  readonly data: Uint8Array;
  readonly content: string;
  readonly extraObjects?: readonly (readonly [number, PdfFixture])[];
}): Uint8Array {
  const width = options.width ?? 40;
  const height = options.height ?? 40;
  const objects = new Map<number, PdfFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [
      3,
      `<< /Type /Page /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Im 4 0 R >> >> /Contents 5 0 R >>`,
    ],
    [
      4,
      {
        dictionary: `/Type /XObject /Subtype /Image ${options.dictionary}`,
        data: options.data,
      },
    ],
    [5, { dictionary: '', data: encoder.encode(options.content) }],
  ]);
  for (const [number, object] of options.extraObjects ?? []) objects.set(number, object);
  return buildClassicPdf(objects, '/Root 1 0 R');
}

describe('Recortes con W, W* y Q', () => {
  test('W entra en vigor después de f y no recorta el relleno de ese mismo path', () => {
    const content = '0 0 60 60 re 40 0 60 60 re W* 1 0 0 rg f ' + '0 0 100 100 re 0 0 1 rg f';
    const result = openDocument(buildContentPdf(content)).renderPage(0, 100);
    expect(result.problemCount).toBe(0);
    expectPdfRgb(result.surface, 10, 30, BLUE);
    expectPdfRgb(result.surface, 50, 30, RED);
    expectPdfRgb(result.surface, 80, 30, BLUE);
    expectPdfRgb(result.surface, 30, 80, WHITE);
  });

  test('W n aplica el recorte sin pintar el path', () => {
    const result = openDocument(
      buildContentPdf('0 0 50 50 re W n 1 0 0 rg 0 0 100 100 re f'),
    ).renderPage(0, 100);
    expect(result.problemCount).toBe(0);
    expectPdfRgb(result.surface, 10, 10, RED);
    expectPdfRgb(result.surface, 60, 10, WHITE);
    expectPdfRgb(result.surface, 10, 60, WHITE);
  });

  test('W* con regla even-odd deja fuera el solape de dos subpaths', () => {
    const result = openDocument(
      buildContentPdf('0 0 80 80 re 20 20 40 40 re W* n 0 0 1 rg 0 0 100 100 re f'),
    ).renderPage(0, 100);
    expect(result.problemCount).toBe(0);
    expectPdfRgb(result.surface, 10, 10, BLUE);
    expectPdfRgb(result.surface, 50, 50, WHITE);
    expectPdfRgb(result.surface, 90, 90, WHITE);
  });

  test('Q deshace el recorte y los q/Q anidados restauran el nivel correcto', () => {
    const nested = openDocument(
      buildContentPdf(
        'q 0 0 50 50 re W n ' +
          'q 0 0 25 25 re W n ' +
          '1 0 0 rg 0 0 100 100 re f ' +
          'Q ' +
          '0 1 0 rg 0 0 100 100 re f ' +
          'Q ' +
          '0 0 1 rg 70 70 10 10 re f',
      ),
    ).renderPage(0, 100);
    expect(nested.problemCount).toBe(0);
    expectPdfRgb(nested.surface, 10, 10, GREEN);
    expectPdfRgb(nested.surface, 40, 40, GREEN);
    expectPdfRgb(nested.surface, 60, 60, WHITE);
    expectPdfRgb(nested.surface, 72, 72, BLUE);

    const innerOnly = openDocument(
      buildContentPdf('q 0 0 50 50 re W n q 0 0 25 25 re W n 1 0 0 rg 0 0 100 100 re f Q Q'),
    ).renderPage(0, 100);
    expectPdfRgb(innerOnly.surface, 10, 10, RED);
    expectPdfRgb(innerOnly.surface, 40, 10, WHITE);
    expectPdfRgb(innerOnly.surface, 60, 60, WHITE);
  });

  test('un CTM posterior no altera el recorte ya fijado', () => {
    const result = openDocument(
      buildContentPdf('q 0 0 30 30 re W n 2 0 0 2 0 0 cm 1 0 0 rg 0 0 100 100 re f Q'),
    ).renderPage(0, 100);
    expect(result.problemCount).toBe(0);
    expectPdfRgb(result.surface, 10, 10, RED);
    expectPdfRgb(result.surface, 40, 40, WHITE);

    const midPath = openDocument(
      buildContentPdf('0 0 30 30 re W 2 0 0 2 0 0 cm n 1 0 0 rg 0 0 100 100 re f'),
    ).renderPage(0, 100);
    expect(midPath.problemCount).toBe(0);
    expectPdfRgb(midPath.surface, 10, 10, RED);
    expectPdfRgb(midPath.surface, 40, 40, WHITE);
  });

  test('dos recortes solapados solo dejan pintar en su intersección antialias', () => {
    const result = openDocument(
      buildContentPdf('0 0 5.5 10 re W n 0 0 10 4.5 re W n 0 0 10 10 re f', {
        width: 10,
        height: 10,
      }),
    ).renderPage(0, 10);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 5, 5, [191, 191, 191, 255], 1);
    expectRgb(result.surface, 4, 5, [128, 128, 128, 255], 1);
    expectRgb(result.surface, 5, 6, [128, 128, 128, 255], 1);
    expectRgb(result.surface, 4, 6, [0, 0, 0, 255], 1);
    expectRgb(result.surface, 5, 4, [255, 255, 255, 255], 1);
    expectRgb(result.surface, 6, 6, [255, 255, 255, 255], 1);
  });

  test('un recorte vacío o sin intersección deja la página sin pintar', () => {
    const emptyPath = openDocument(buildContentPdf('W n 1 0 0 rg 0 0 100 100 re f')).renderPage(
      0,
      100,
    );
    expectPdfRgb(emptyPath.surface, 50, 50, WHITE);

    const disjoint = openDocument(
      buildContentPdf('0 0 40 40 re W n 60 60 30 30 re W n 1 0 0 rg 0 0 100 100 re f'),
    ).renderPage(0, 100);
    expectPdfRgb(disjoint.surface, 20, 20, WHITE);
    expectPdfRgb(disjoint.surface, 70, 70, WHITE);

    const outside = openDocument(
      buildContentPdf('120 120 20 20 re W n 1 0 0 rg 0 0 100 100 re f'),
    ).renderPage(0, 100);
    expectPdfRgb(outside.surface, 50, 50, WHITE);
  });

  test('el recorte se aplica a trazos', () => {
    const result = openDocument(
      buildContentPdf('0 0 50 100 re W n 4 w 0 50 m 100 50 l S'),
    ).renderPage(0, 100);
    expect(result.problemCount).toBe(0);
    expectPdfRgb(result.surface, 20, 50, BLACK);
    expectPdfRgb(result.surface, 70, 50, WHITE);
  });

  test('Q devuelve la memoria de las máscaras temporales al presupuesto de recortes', () => {
    const previous = 'q 0.25 0.25 1023 1023 re W n Q '.repeat(17);
    const content = `${previous}0.25 0.25 1023 1023 re W n 0 0 1024 1024 re f`;
    const result = openDocument(buildContentPdf(content, { width: 1024, height: 1024 })).renderPage(
      0,
      1024,
    );
    expect(result.problemCount).toBe(0);
    expectPdfRgb(result.surface, 512, 512, BLACK);
  });

  test('un recorte que excede el presupuesto impide pintar fuera de él hasta Q', () => {
    const previous = '0 0 100 100 re W n '.repeat(MAX_CLIP_OPERATIONS);
    const content = `${previous}q 0 0 5 5 re W n 0 0 100 100 re f Q 1 0 0 rg 60 60 20 20 re f`;
    const result = openDocument(buildContentPdf(content)).renderPage(0, 100);
    expect(result.problemCount).toBe(1);
    expectPdfRgb(result.surface, 40, 40, WHITE);
    expectPdfRgb(result.surface, 70, 70, RED);
  });

  test('el recorte se corta por el tope de operaciones y anota problemas', () => {
    const content = '0 0 10 10 re W n '.repeat(MAX_CLIP_OPERATIONS + 3);
    const result = openDocument(buildContentPdf(content, { width: 40, height: 40 })).renderPage(
      0,
      40,
    );
    expect(result.problemCount).toBe(3);
    expect(result.problems[0]).toContain('tope');
  });

  test('los q/Q en exceso no desincronizan el recorte y Q lo elimina', () => {
    const content = `${'q '.repeat(260)}0 0 10 10 re W n ${'Q '.repeat(260)}1 0 0 rg 0 0 40 40 re f`;
    const result = openDocument(buildContentPdf(content, { width: 40, height: 40 })).renderPage(
      0,
      40,
    );
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 20, 20, RED);
  });
});

describe('Recortes de texto Tr 4 a 7', () => {
  test('cada modo conserva su pintado correspondiente', () => {
    const fill = renderText('BT /F1 100 Tf 4 Tr 1 0 0 rg 20 100 Td (A) Tj ET').result;
    expect(fill.problemCount).toBe(0);
    expectPdfRgb(fill.surface, 45, 125, RED);
    expectPdfRgb(fill.surface, 100, 125, WHITE);

    const stroke = renderText('BT /F1 100 Tf 5 Tr 0 1 0 RG 4 w 20 100 Td (A) Tj ET').result;
    expect(stroke.problemCount).toBe(0);
    expectPdfRgb(stroke.surface, 45, 149, GREEN);
    expectPdfRgb(stroke.surface, 45, 125, WHITE);

    const both = renderText('BT /F1 100 Tf 6 Tr 1 0 0 rg 0 1 0 RG 4 w 20 100 Td (A) Tj ET').result;
    expect(both.problemCount).toBe(0);
    expectPdfRgb(both.surface, 45, 125, RED);
    expectPdfRgb(both.surface, 45, 149, GREEN);

    const invisible = renderText(
      'BT /F1 100 Tf 7 Tr 1 0 0 rg 0 1 0 RG 4 w 20 100 Td (A) Tj ET',
    ).result;
    expect(invisible.problemCount).toBe(0);
    expectPdfRgb(invisible.surface, 45, 125, WHITE);
    expectPdfRgb(invisible.surface, 45, 149, WHITE);
  });

  test.each([4, 5, 6, 7] as const)(
    'Tr %i aplica el recorte al terminar el objeto de texto y conserva pageText',
    (mode) => {
      const { document, result } = renderText(
        `BT /F1 100 Tf ${mode} Tr 20 100 Td (A) Tj ET 0 0 1 rg 0 0 200 200 re f`,
      );
      expect(result.problemCount).toBe(0);
      expectPdfRgb(result.surface, 45, 125, BLUE);
      expectPdfRgb(result.surface, 100, 125, WHITE);
      expect(document.pageText(0).map((item) => item.text)).toEqual(['A']);
    },
  );

  test('los glifos de un mismo objeto de texto se acumulan sin intersecarse', () => {
    const { result } = renderText(
      'BT /F1 100 Tf 7 Tr 20 100 Td (A) Tj 30 0 Td (A) Tj ET ' + '0 0 1 rg 0 0 200 200 re f',
    );
    expect(result.problemCount).toBe(0);
    expectPdfRgb(result.surface, 25, 125, BLUE);
    expectPdfRgb(result.surface, 60, 125, BLUE);
    expectPdfRgb(result.surface, 95, 125, BLUE);
    expectPdfRgb(result.surface, 15, 125, WHITE);
    expectPdfRgb(result.surface, 105, 125, WHITE);
  });

  test('el recorte de texto no se aplica hasta ET', () => {
    const { result } = renderText('BT /F1 100 Tf 20 100 Td 7 Tr (A) Tj 0 Tr 120 0 Td (A) Tj ET');
    expect(result.problemCount).toBe(0);
    expectPdfRgb(result.surface, 165, 125, BLACK);
    expectPdfRgb(result.surface, 100, 125, WHITE);
    expectPdfRgb(result.surface, 25, 125, WHITE);
  });

  test('dos objetos de texto intersecan sus recortes', () => {
    const { result } = renderText(
      'BT /F1 100 Tf 7 Tr 20 100 Td (A) Tj ET ' +
        'BT /F1 100 Tf 7 Tr 50 100 Td (A) Tj ET ' +
        '0 0 1 rg 0 0 200 200 re f',
    );
    expect(result.problemCount).toBe(0);
    expectPdfRgb(result.surface, 60, 125, BLUE);
    expectPdfRgb(result.surface, 25, 125, WHITE);
    expectPdfRgb(result.surface, 95, 125, WHITE);
  });

  test('la matriz de texto girada transforma el recorte de texto', () => {
    const { result } = renderText(
      'BT /F1 100 Tf 7 Tr 0 1 -1 0 100 100 Tm (A) Tj ET ' + '0 0 1 rg 0 0 200 200 re f',
    );
    expect(result.problemCount).toBe(0);
    expectPdfRgb(result.surface, 75, 125, BLUE);
    expectPdfRgb(result.surface, 25, 125, WHITE);
    expectPdfRgb(result.surface, 75, 175, WHITE);
  });
});

describe('Recortes con imágenes y máscaras', () => {
  const RED_BLUE_IMAGE = '/Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8';
  const RED_BLUE_DATA = Uint8Array.of(255, 0, 0, 0, 0, 255);

  test('recorta una imagen alineada', () => {
    const result = openDocument(
      buildImagePdf({
        dictionary: RED_BLUE_IMAGE,
        data: RED_BLUE_DATA,
        content: '0 0 20 40 re W n 40 0 0 40 0 0 cm /Im Do',
      }),
    ).renderPage(0, 40);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 10, 20, RED);
    expectRgb(result.surface, 30, 20, WHITE);
  });

  test('recorta una imagen girada', () => {
    const result = openDocument(
      buildImagePdf({
        dictionary: RED_BLUE_IMAGE,
        data: RED_BLUE_DATA,
        content: '0 0 20 40 re W n q 0 40 -40 0 40 0 cm /Im Do Q',
      }),
    ).renderPage(0, 40);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 10, 5, BLUE);
    expectRgb(result.surface, 10, 30, RED);
    expectRgb(result.surface, 30, 5, WHITE);
    expectRgb(result.surface, 30, 30, WHITE);
  });

  test('recorta una imagen con máscara suave', () => {
    const result = openDocument(
      buildImagePdf({
        width: 40,
        height: 40,
        dictionary: '/Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 6 0 R',
        data: Uint8Array.of(255, 0, 0, 255, 0, 0),
        content: '0 0 1 rg 0 0 40 40 re f 20 0 20 40 re W n q 40 0 0 40 0 0 cm /Im Do Q',
        extraObjects: [
          [
            6,
            {
              dictionary:
                '/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8',
              data: Uint8Array.of(0, 128),
            },
          ],
        ],
      }),
    ).renderPage(0, 40);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 10, 20, [0, 0, 255, 255], 1);
    expectRgb(result.surface, 30, 20, [128, 0, 127, 255], 2);
  });
});
