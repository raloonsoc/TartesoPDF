import { expect, test } from 'bun:test';
import type { Surface } from '../src/raster/surface.ts';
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

const encoder = new TextEncoder();
const WHITE = [255, 255, 255, 255] as const;
const RED = [255, 0, 0, 255] as const;
const BLUE = [0, 0, 255, 255] as const;
const YELLOW = [255, 255, 0, 255] as const;

const TEXT_FONT: EmbeddedFontSpec = {
  name: 'FormRenderFont',
  glyphs: [EMPTY_GLYPH, SQUARE_GLYPH, TRIANGLE_GLYPH, BAR_GLYPH],
  advances: [500, 900, 800, 700],
  cmaps: [
    {
      platform: 3,
      encoding: 1,
      format: 4,
      mappings: [
        [0x41, 1],
        [0x42, 2],
        [0x43, 3],
      ],
    },
  ],
  encoding: '/WinAnsiEncoding',
  firstChar: 0,
  lastChar: 255,
  defaultWidth: 500,
  widths: { 65: 500, 66: 300, 67: 200 },
};

function formFixture(content: string, extra = ''): PdfFixture {
  return {
    dictionary: `/Type /XObject /Subtype /Form /BBox [0 0 100 100]${extra}`,
    data: encoder.encode(content),
  };
}

function buildRenderPdf(options: {
  readonly content: string;
  readonly resources: string;
  readonly extraObjects?: readonly (readonly [number, PdfFixture])[];
  readonly width?: number;
  readonly height?: number;
}): Uint8Array {
  const width = options.width ?? 100;
  const height = options.height ?? 100;
  const objects = new Map<number, PdfFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [
      3,
      `<< /Type /Page /MediaBox [0 0 ${width} ${height}] /Resources ${options.resources} /Contents 4 0 R >>`,
    ],
    [4, { dictionary: '', data: encoder.encode(options.content) }],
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

function expectPdfPixel(
  surface: Surface,
  x: number,
  y: number,
  expected: readonly [number, number, number, number],
  tolerance = 1,
): void {
  const actual = pixel(surface, Math.floor(x), surface.height - 1 - Math.floor(y));
  expect(Math.abs((actual[0] ?? -1) - expected[0])).toBeLessThanOrEqual(tolerance);
  expect(Math.abs((actual[1] ?? -1) - expected[1])).toBeLessThanOrEqual(tolerance);
  expect(Math.abs((actual[2] ?? -1) - expected[2])).toBeLessThanOrEqual(tolerance);
  expect(actual[3]).toBe(expected[3]);
}

test('dibuja un form anidado y usado tres veces en los tres sitios', () => {
  const bytes = buildRenderPdf({
    content:
      'q 1 0 0 1 5 5 cm /Outer Do Q ' +
      'q 1 0 0 1 40 5 cm /Outer Do Q ' +
      'q 1 0 0 1 75 5 cm /Outer Do Q',
    resources: '<< /XObject << /Outer 5 0 R >> >>',
    extraObjects: [
      [
        5,
        {
          dictionary:
            '/Type /XObject /Subtype /Form /BBox [0 0 10 10] /Resources << /XObject << /Inner 6 0 R >> >>',
          data: encoder.encode('/Inner Do'),
        },
      ],
      [
        6,
        {
          dictionary: '/Type /XObject /Subtype /Form /BBox [0 0 10 10]',
          data: encoder.encode('1 0 0 rg 0 0 10 10 re f'),
        },
      ],
    ],
  });
  const result = openDocument(bytes).renderPage(0, 100);

  expect(result.problemCount).toBe(0);
  expectPdfPixel(result.surface, 10, 10, RED);
  expectPdfPixel(result.surface, 45, 10, RED);
  expectPdfPixel(result.surface, 80, 10, RED);
  expectPdfPixel(result.surface, 25, 10, WHITE);
  expectPdfPixel(result.surface, 60, 10, WHITE);
  expectPdfPixel(result.surface, 92, 10, WHITE);
});

test('el /BBox del form recorta aunque /Matrix lo desplace y escale', () => {
  const bytes = buildRenderPdf({
    content: '/Fm Do',
    resources: '<< /XObject << /Fm 5 0 R >> >>',
    extraObjects: [
      [
        5,
        {
          dictionary: '/Type /XObject /Subtype /Form /BBox [0 0 10 10] /Matrix [2 0 0 2 20 30]',
          data: encoder.encode('1 0 0 rg 0 0 100 100 re f'),
        },
      ],
    ],
  });
  const result = openDocument(bytes).renderPage(0, 100);

  expect(result.problemCount).toBe(0);
  expectPdfPixel(result.surface, 30, 40, RED);
  expectPdfPixel(result.surface, 25, 35, RED);
  expectPdfPixel(result.surface, 15, 40, WHITE);
  expectPdfPixel(result.surface, 45, 40, WHITE);
  expectPdfPixel(result.surface, 30, 25, WHITE);
  expectPdfPixel(result.surface, 30, 55, WHITE);
});

test('el color del llamador se hereda dentro del form', () => {
  const bytes = buildRenderPdf({
    content: '1 0 0 rg /Fm Do',
    resources: '<< /XObject << /Fm 5 0 R >> >>',
    extraObjects: [[5, formFixture('0 0 20 20 re f')]],
  });
  const result = openDocument(bytes).renderPage(0, 100);

  expect(result.problemCount).toBe(0);
  expectPdfPixel(result.surface, 10, 10, RED);
  expectPdfPixel(result.surface, 30, 10, WHITE);
});

test('el estado y el q sin cerrar de un form no sobreviven a Do', () => {
  const bytes = buildRenderPdf({
    content: '0 0 1 rg /Fm Do 0 0 30 30 re f',
    resources: '<< /XObject << /Fm 5 0 R >> >>',
    extraObjects: [[5, formFixture('q 1 0 0 rg 50 0 20 20 re f')]],
  });
  const result = openDocument(bytes).renderPage(0, 100);

  expect(result.problemCount).toBe(0);
  expectPdfPixel(result.surface, 10, 10, BLUE);
  expectPdfPixel(result.surface, 60, 10, RED);
  expectPdfPixel(result.surface, 10, 50, WHITE);
});

test('el q sin cerrar de un form no desalinea el recorte de la página', () => {
  const bytes = buildRenderPdf({
    content: 'q 0 0 40 40 re W n /Fm Do 0 0 1 rg 0 0 100 100 re f Q ' + '1 1 0 rg 70 70 20 20 re f',
    resources: '<< /XObject << /Fm 5 0 R >> >>',
    extraObjects: [[5, formFixture('q 0 1 0 rg 0 0 100 100 re f')]],
  });
  const result = openDocument(bytes).renderPage(0, 100);

  expect(result.problemCount).toBe(0);
  expectPdfPixel(result.surface, 20, 20, BLUE);
  expectPdfPixel(result.surface, 60, 20, WHITE);
  expectPdfPixel(result.surface, 80, 80, YELLOW);
});

test('un Q de más dentro de un form no deshace el recorte del llamador', () => {
  const bytes = buildRenderPdf({
    content: 'q 0 0 40 40 re W n /Fm Do 0 0 1 rg 0 0 100 100 re f Q',
    resources: '<< /XObject << /Fm 5 0 R >> >>',
    extraObjects: [[5, formFixture('Q 1 0 0 rg 0 0 100 100 re f')]],
  });
  const result = openDocument(bytes).renderPage(0, 100);

  expect(result.problemCount).toBe(1);
  expectPdfPixel(result.surface, 20, 20, BLUE);
  expectPdfPixel(result.surface, 60, 20, WHITE);
});

test('el recorte que hace un form dentro de su BBox no se queda en la página', () => {
  const bytes = buildRenderPdf({
    content: 'q 0 0 40 40 re W n /Fm Do 0 0 1 rg 0 0 40 40 re f Q',
    resources: '<< /XObject << /Fm 5 0 R >> >>',
    extraObjects: [[5, formFixture('0 0 10 10 re W n 0 1 0 rg 0 0 100 100 re f')]],
  });
  const result = openDocument(bytes).renderPage(0, 100);

  expect(result.problemCount).toBe(0);
  expectPdfPixel(result.surface, 5, 5, BLUE);
  expectPdfPixel(result.surface, 30, 30, BLUE);
  expectPdfPixel(result.surface, 50, 50, WHITE);
});

test('dibuja texto de un form sin /Resources con la fuente de la página y el color heredado', () => {
  const document = openDocument(
    buildTextPdf({
      fonts: [TEXT_FONT],
      content: '1 0 0 rg /Fm Do',
      mediaBox: '[0 0 200 200]',
      resourcesExtra: '/XObject << /Fm 20 0 R >>',
      extraObjects: [
        [
          20,
          {
            dictionary: '/Type /XObject /Subtype /Form /BBox [0 0 200 200]',
            data: encoder.encode('BT /F1 100 Tf 0 0 Td (A) Tj ET'),
          },
        ],
      ],
    }),
  );
  const result = document.renderPage(0, 200);

  expect(result.problemCount).toBe(0);
  expectPdfPixel(result.surface, 25, 25, RED);
  expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual(['A']);
});
