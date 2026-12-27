import { describe, expect, test } from 'bun:test';
import { buildClassicPdf } from './pdf-builder.ts';
import { PdfError } from '../src/cos/pdf-error.ts';
import type { Surface } from '../src/raster/surface.ts';
import { openDocument, PageError } from '../src/render/open-document.ts';
import {
  BAR_GLYPH,
  buildTextPdf,
  EMPTY_GLYPH,
  type EmbeddedFontSpec,
  SQUARE_GLYPH,
  TRIANGLE_GLYPH,
} from './text-fixtures.ts';
import { inkBounds } from './surface-ink.ts';

const BLACK = [0, 0, 0, 255] as const;
const WHITE = [255, 255, 255, 255] as const;
const RED = [255, 0, 0, 255] as const;
const GREEN = [0, 255, 0, 255] as const;

const BASE_CMAP_MAPPINGS: readonly (readonly [number, number])[] = [
  [0x41, 1],
  [0x42, 2],
  [0x43, 3],
  [0xe9, 1],
  [0xf3, 2],
  [0x20ac, 3],
];

const BASE_FONT: EmbeddedFontSpec = {
  name: 'TextFont',
  glyphs: [EMPTY_GLYPH, SQUARE_GLYPH, TRIANGLE_GLYPH, BAR_GLYPH],
  advances: [500, 900, 800, 700],
  cmaps: [{ platform: 3, encoding: 1, format: 4, mappings: BASE_CMAP_MAPPINGS }],
  encoding: '/WinAnsiEncoding',
  firstChar: 0,
  lastChar: 255,
  defaultWidth: 500,
  widths: { 32: 250, 65: 500, 66: 300, 67: 200, 233: 400, 243: 350, 128: 600 },
};

function pixel(surface: Surface, x: number, y: number): readonly [number, number, number, number] {
  const index = (y * surface.width + x) * 4;
  return [
    surface.pixels[index] ?? -1,
    surface.pixels[index + 1] ?? -1,
    surface.pixels[index + 2] ?? -1,
    surface.pixels[index + 3] ?? -1,
  ];
}

function renderFont(
  font: EmbeddedFontSpec,
  content: string,
  options: { mediaBox?: string; longSide?: number } = {},
) {
  const spec: {
    fonts: readonly EmbeddedFontSpec[];
    content: string;
    mediaBox?: string;
  } = { fonts: [font], content };
  if (options.mediaBox !== undefined) spec.mediaBox = options.mediaBox;
  const document = openDocument(buildTextPdf(spec));
  return {
    document,
    result: document.renderPage(0, options.longSide ?? 200),
  };
}

function textOf(document: ReturnType<typeof openDocument>): {
  readonly text: readonly (string | undefined)[];
  readonly items: ReturnType<ReturnType<typeof openDocument>['pageText']>['glyphs'];
} {
  const items = document.pageText(0).glyphs;
  return { text: items.map((item) => item.text), items };
}

const SUBSTITUTE_GLYPH_BOX = { left: 45, right: 70, top: 30, bottom: 55 };

describe('Dibujo de texto con TrueType incrustado', () => {
  test('coloca cada glifo según /Widths y no según los avances de la fuente', () => {
    const { document, result } = renderFont(BASE_FONT, 'BT /F1 100 Tf 20 100 Td (ABC) Tj ET', {
      mediaBox: '[0 0 200 200]',
    });
    expect(result.problemCount).toBe(0);
    expect(result.surface.width).toBe(200);
    expect(result.surface.height).toBe(200);
    expect(pixel(result.surface, 45, 75)).toEqual(BLACK);
    expect(pixel(result.surface, 60, 55)).toEqual(BLACK);
    expect(pixel(result.surface, 95, 90)).toEqual(BLACK);
    expect(pixel(result.surface, 72, 90)).toEqual(WHITE);
    expect(pixel(result.surface, 105, 55)).toEqual(BLACK);
    expect(pixel(result.surface, 85, 55)).toEqual(WHITE);
    expect(textOf(document).text).toEqual(['A', 'B', 'C']);
  });

  test('Tr 1 traza el contorno del texto', () => {
    const { result } = renderFont(BASE_FONT, 'BT /F1 20 Tf 4 w 0 0 0 RG 1 Tr 20 20 Td (A) Tj ET', {
      mediaBox: '[0 0 100 100]',
      longSide: 100,
    });
    expect(result.problemCount).toBe(0);
    expect(pixel(result.surface, 25, 80)).toEqual(BLACK);
    expect(pixel(result.surface, 25, 75)).toEqual(WHITE);
  });

  test('con la tirada invisible no se piden contornos', () => {
    const font: EmbeddedFontSpec = {
      ...BASE_FONT,
      programBytes: Uint8Array.of(0, 1, 0, 0),
    };
    const { document, result } = renderFont(font, 'BT /F1 100 Tf 3 Tr (A) Tj ET', {
      mediaBox: '[0 0 200 200]',
    });
    expect(result.problemCount).toBe(0);
    expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual(['A']);
  });

  test('un glifo roto cuesta ese glifo y no la fuente', () => {
    const font: EmbeddedFontSpec = {
      ...BASE_FONT,
      glyphs: [EMPTY_GLYPH, { kind: 'raw', data: Uint8Array.of(255) }, TRIANGLE_GLYPH, BAR_GLYPH],
    };
    const { document, result } = renderFont(font, 'BT /F1 100 Tf 20 100 Td (AB) Tj ET', {
      mediaBox: '[0 0 200 200]',
    });
    expect(result.problemCount).toBe(1);
    expect(pixel(result.surface, 45, 75)).toEqual(WHITE);
    expect(pixel(result.surface, 95, 90)).toEqual(BLACK);
    expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual(['A', 'B']);
  });

  test('sin /Widths usa los avances de la fuente', () => {
    const font: EmbeddedFontSpec = {
      ...BASE_FONT,
      omitWidths: true,
    };
    const document = openDocument(
      buildTextPdf({ fonts: [font], content: 'BT /F1 10 Tf 10 20 Td (AB) Tj ET' }),
    );
    const items = document.pageText(0).glyphs;
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ text: 'A', x: 10, y: 20, width: 9 });
    expect(items[1]).toMatchObject({ text: 'B', x: 19, y: 20, width: 8 });
  });

  test('un código fuera de /Widths usa /MissingWidth', () => {
    const font: EmbeddedFontSpec = {
      ...BASE_FONT,
      firstChar: 65,
      lastChar: 65,
      widths: { 65: 500 },
      missingWidth: 1000,
    };
    const document = openDocument(
      buildTextPdf({ fonts: [font], content: 'BT /F1 10 Tf (AB) Tj ET' }),
    );
    const items = document.pageText(0).glyphs;
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ text: 'A', x: 0, width: 5 });
    expect(items[1]).toMatchObject({ text: 'B', x: 5, width: 10 });
  });

  test('sin /MissingWidth el código fuera de /Widths avanza cero', () => {
    const font: EmbeddedFontSpec = {
      ...BASE_FONT,
      firstChar: 65,
      lastChar: 65,
      widths: { 65: 500 },
    };
    const document = openDocument(
      buildTextPdf({ fonts: [font], content: 'BT /F1 10 Tf (AB) Tj ET' }),
    );
    const items = document.pageText(0).glyphs;
    expect(items[1]).toMatchObject({ text: 'B', x: 5, width: 0 });
  });
});

describe('pageText', () => {
  test('devuelve una frase en orden con texto, posición y ancho', () => {
    const document = openDocument(
      buildTextPdf({
        fonts: [BASE_FONT],
        content: 'BT /F1 10 Tf 50 100 Td (AB C) Tj ET',
      }),
    );
    const items = document.pageText(0).glyphs;
    expect(items.map((item) => item.text)).toEqual(['A', 'B', ' ', 'C']);
    expect(items.map((item) => item.x)).toEqual([50, 55, 58, 60.5]);
    expect(items.map((item) => item.y)).toEqual([100, 100, 100, 100]);
    expect(items.map((item) => item.width)).toEqual([5, 3, 2.5, 2]);
  });

  test('con WinAnsi recupera tildes y Euro', () => {
    const document = openDocument(
      buildTextPdf({
        fonts: [BASE_FONT],
        content: 'BT /F1 12 Tf 10 20 Td <E980> Tj ET',
      }),
    );
    const items = document.pageText(0).glyphs;
    expect(items.map((item) => item.text)).toEqual(['é', '€']);
    expect(items[0]?.x).toBeCloseTo(10);
    expect(items[0]?.y).toBeCloseTo(20);
    expect(items[0]?.width).toBeCloseTo(4.8);
    expect(items[1]?.x).toBeCloseTo(14.8);
    expect(items[1]?.y).toBeCloseTo(20);
    expect(items[1]?.width).toBeCloseTo(7.2);
  });

  test('aplica /Differences al nombre y al glifo del código', () => {
    const font: EmbeddedFontSpec = {
      ...BASE_FONT,
      encoding: '<< /BaseEncoding /WinAnsiEncoding /Differences [65 /C 66 /A] >>',
    };
    const { document, result } = renderFont(font, 'BT /F1 100 Tf 20 100 Td (AB) Tj ET', {
      mediaBox: '[0 0 200 200]',
    });
    expect(result.problemCount).toBe(0);
    expect(pixel(result.surface, 25, 75)).toEqual(BLACK);
    expect(pixel(result.surface, 45, 75)).toEqual(WHITE);
    expect(pixel(result.surface, 60, 55)).toEqual(WHITE);
    expect(pixel(result.surface, 72, 55)).toEqual(BLACK);
    expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual(['C', 'A']);
  });

  test('sin /Encoding y no simbólica usa StandardEncoding para Unicode y glifos', () => {
    const font: EmbeddedFontSpec = { ...BASE_FONT, encoding: null };
    const { document, result } = renderFont(font, 'BT /F1 100 Tf 20 100 Td (AB) Tj ET', {
      mediaBox: '[0 0 200 200]',
    });
    expect(result.problemCount).toBe(0);
    expect(pixel(result.surface, 45, 75)).toEqual(BLACK);
    expect(pixel(result.surface, 95, 90)).toEqual(BLACK);
    expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual(['A', 'B']);
  });

  test('usa /ToUnicode con bfchar, bfrange, arrays y destinos de varios caracteres', () => {
    const toUnicode = [
      '/CIDInit /ProcSet findresource begin',
      '12 dict begin',
      'begincmap',
      '1 begincodespacerange',
      '<00> <FF>',
      'endcodespacerange',
      '2 beginbfchar',
      '<41> <00580059>',
      '<42> <00660069>',
      'endbfchar',
      '3 beginbfrange',
      '<43> <45> <0061>',
      '<46> <47> [<00670068> <0069006A>]',
      '<48> <49> <00660069>',
      'endbfrange',
      'endcmap',
      'end',
      'end',
    ].join('\n');
    const font: EmbeddedFontSpec = { ...BASE_FONT, toUnicode };
    const document = openDocument(
      buildTextPdf({
        fonts: [font],
        content: 'BT /F1 10 Tf <414243444546474849> Tj ET',
      }),
    );
    expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual([
      'XY',
      'fi',
      'a',
      'b',
      'c',
      'gh',
      'ij',
      'fi',
      'fj',
    ]);
  });

  test('el texto invisible con Tr 3 no se dibuja pero se recupera', () => {
    const { document, result } = renderFont(BASE_FONT, 'BT /F1 12 Tf 10 20 Td 3 Tr (AB) Tj ET', {
      mediaBox: '[0 0 100 100]',
      longSide: 100,
    });
    expect(result.problemCount).toBe(0);
    for (let y = 0; y < result.surface.height; y++) {
      for (let x = 0; x < result.surface.width; x++) {
        expect(pixel(result.surface, x, y)).toEqual(WHITE);
      }
    }
    const items = document.pageText(0).glyphs;
    expect(items.map((item) => item.text)).toEqual(['A', 'B']);
    expect(items[0]?.x).toBeCloseTo(10);
    expect(items[0]?.y).toBeCloseTo(20);
    expect(items[0]?.width).toBeCloseTo(6);
    expect(items[1]?.x).toBeCloseTo(16);
    expect(items[1]?.y).toBeCloseTo(20);
    expect(items[1]?.width).toBeCloseTo(3.6);
  });

  test('con una Tm girada y escalada, el origen se transforma y el ancho se mide en usuario', () => {
    const document = openDocument(
      buildTextPdf({
        fonts: [BASE_FONT],
        content: 'BT /F1 10 Tf 0 1 -1 0 100 200 Tm (A) Tj ET',
      }),
    );
    const [item] = document.pageText(0).glyphs;
    expect(item).toMatchObject({ text: 'A', x: 100, y: 200, width: 5 });
  });

  test('un /ToUnicode roto no produce problemas al dibujar y permite recuperar el nombre', () => {
    const font: EmbeddedFontSpec = {
      ...BASE_FONT,
      toUnicode: { dictionary: '/Filter /FlateDecode', data: Uint8Array.of(0, 1, 2, 3) },
    };
    const document = openDocument(
      buildTextPdf({
        fonts: [font],
        content: 'BT /F1 100 Tf 20 100 Td (A) Tj ET',
        mediaBox: '[0 0 200 200]',
      }),
    );
    const rendered = document.renderPage(0, 200);
    expect(rendered.problemCount).toBe(0);
    expect(pixel(rendered.surface, 45, 75)).toEqual(BLACK);
    expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual(['A']);
  });
});

describe('Rescates de fuentes', () => {
  test('una fuente simbólica con cmap (3,0) en 0xF000 se dibuja', () => {
    const font: EmbeddedFontSpec = {
      name: 'SymbolFont',
      glyphs: [EMPTY_GLYPH, SQUARE_GLYPH, TRIANGLE_GLYPH, BAR_GLYPH],
      advances: [500, 900, 800, 700],
      cmaps: [
        {
          platform: 3,
          encoding: 0,
          format: 4,
          mappings: [
            [0xf041, 1],
            [0xf042, 2],
          ],
        },
      ],
      flags: 4,
      firstChar: 0,
      lastChar: 255,
      defaultWidth: 500,
      widths: { 65: 500, 66: 300 },
    };
    const { document, result } = renderFont(font, 'BT /F1 100 Tf 20 100 Td (AB) Tj ET', {
      mediaBox: '[0 0 200 200]',
    });
    expect(result.problemCount).toBe(0);
    expect(pixel(result.surface, 45, 75)).toEqual(BLACK);
    expect(pixel(result.surface, 95, 90)).toEqual(BLACK);
    const items = document.pageText(0).glyphs;
    expect(items.map((item) => item.text)).toEqual([undefined, undefined]);
    expect(items.map((item) => item.x)).toEqual([20, 70]);
  });

  test('una fuente sin cmap se apoya en la tabla post', () => {
    const font: EmbeddedFontSpec = {
      name: 'NoCmapFont',
      glyphs: [EMPTY_GLYPH, SQUARE_GLYPH, TRIANGLE_GLYPH, BAR_GLYPH],
      advances: [500, 900, 800, 700],
      post: { version: 2, names: ['.notdef', 'A', 'B', 'C'] },
      encoding: '/WinAnsiEncoding',
      firstChar: 0,
      lastChar: 255,
      defaultWidth: 500,
      widths: { 65: 500, 66: 300 },
    };
    const { document, result } = renderFont(font, 'BT /F1 100 Tf 20 100 Td (AB) Tj ET', {
      mediaBox: '[0 0 200 200]',
    });
    expect(result.problemCount).toBe(0);
    expect(pixel(result.surface, 45, 75)).toEqual(BLACK);
    expect(pixel(result.surface, 95, 90)).toEqual(BLACK);
    expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual(['A', 'B']);
  });

  test('una fuente sin cmap ni post usa el código como glifo', () => {
    const glyphs = Array.from({ length: 66 }, () => EMPTY_GLYPH);
    glyphs[0x41] = SQUARE_GLYPH;
    const font: EmbeddedFontSpec = {
      name: 'IdentityFont',
      glyphs,
      advances: Array.from({ length: 66 }, () => 500),
      encoding: '/WinAnsiEncoding',
      firstChar: 0,
      lastChar: 255,
      defaultWidth: 500,
      widths: { 65: 500 },
    };
    const { result } = renderFont(font, 'BT /F1 100 Tf 20 100 Td (A) Tj ET', {
      mediaBox: '[0 0 200 200]',
    });
    expect(result.problemCount).toBe(0);
    expect(pixel(result.surface, 45, 75)).toEqual(BLACK);
  });

  test('una fuente con /FontFile2 truncado dibuja el resto y anota un problema', () => {
    const font: EmbeddedFontSpec = {
      ...BASE_FONT,
      programBytes: Uint8Array.of(0, 1, 0, 0),
    };
    const document = openDocument(
      buildTextPdf({
        fonts: [font],
        content:
          '1 0 0 rg 10 10 20 20 re f ' +
          'BT /F1 20 Tf 50 50 Td (AB) Tj (A) Tj ET ' +
          '0 1 0 rg 60 10 20 20 re f',
        mediaBox: '[0 0 100 100]',
      }),
    );
    const result = document.renderPage(0, 100);
    expect(result.problemCount).toBe(1);
    expect(result.problems[0]).toBeString();
    expect(pixel(result.surface, 20, 80)).toEqual(RED);
    expect(pixel(result.surface, 70, 80)).toEqual(GREEN);
    expect(inkBounds(result.surface, SUBSTITUTE_GLYPH_BOX)).toBeDefined();
    expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual(['A', 'B', 'A']);
  });

  test('una fuente sin programa y de nombre desconocido avanza, conserva Unicode y se dibuja', () => {
    const font: EmbeddedFontSpec = {
      name: 'NoProgramFont',
      programEntry: 'none',
      encoding: '/WinAnsiEncoding',
      firstChar: 0,
      lastChar: 255,
      defaultWidth: 500,
      widths: { 65: 500, 66: 300 },
    };
    const content = 'BT /F1 12 Tf 10 50 Td (AB) Tj ET '.repeat(100);
    const document = openDocument(
      buildTextPdf({ fonts: [font], content, mediaBox: '[0 0 100 100]' }),
    );
    const result = document.renderPage(0, 100);
    expect(result.problemCount).toBe(0);
    const box = { left: 10, right: 20, top: 35, bottom: 55 };
    expect(inkBounds(result.surface, box)).toBeDefined();
    const items = document.pageText(0).glyphs;
    expect(items).toHaveLength(200);
    expect(items[0]).toMatchObject({ text: 'A', x: 10 });
    expect(items[0]?.width).toBeCloseTo(6);
    expect(items[1]).toMatchObject({ text: 'B', x: 16 });
    expect(items[1]?.width).toBeCloseTo(3.6);
    expect(items[2]).toMatchObject({ text: 'A', x: 10 });
  });

  test.each([
    ['FontFile', { subtype: 'Type1', programEntry: 'FontFile' as const }],
    ['FontFile3', { subtype: 'TrueType', programEntry: 'FontFile3' as const }],
    ['Type3', { subtype: 'Type3', programEntry: 'none' as const }],
  ])('una fuente %s no admitida anota un solo problema', (_name, overrides) => {
    const font: EmbeddedFontSpec = {
      ...BASE_FONT,
      ...overrides,
    };
    const content = 'BT /F1 12 Tf 10 50 Td (AB) Tj ET '.repeat(100);
    const document = openDocument(
      buildTextPdf({ fonts: [font], content, mediaBox: '[0 0 100 100]' }),
    );
    const result = document.renderPage(0, 100);
    expect(result.problemCount).toBe(1);
    expect(pixel(result.surface, 50, 50)).toEqual(WHITE);
    expect(document.pageText(0).glyphs).toHaveLength(200);
  });

  test('una fuente Type0 no se dibuja, no avanza y anota un solo problema', () => {
    const typeZero: EmbeddedFontSpec = { name: 'Type0Font', subtype: 'Type0' };
    const content = 'BT /F1 12 Tf 10 50 Td (AB) Tj ET '.repeat(100);
    const document = openDocument(
      buildTextPdf({ fonts: [typeZero], content, mediaBox: '[0 0 100 100]' }),
    );
    const result = document.renderPage(0, 100);
    expect(result.problemCount).toBe(1);
    expect(pixel(result.surface, 50, 50)).toEqual(WHITE);
    expect(document.pageText(0).glyphs).toEqual([]);
  });

  test('el texto de una fuente no incrustada no consume el tope de problemas', () => {
    const font: EmbeddedFontSpec = {
      name: 'NoProgramFont',
      programEntry: 'none',
      encoding: null,
      flags: 4,
      firstChar: 0,
      lastChar: 255,
      defaultWidth: 500,
      widths: { 65: 500 },
    };
    const document = openDocument(
      buildTextPdf({
        fonts: [font],
        content: 'BT /F1 12 Tf 10 50 Td (AAAA) Tj ET',
      }),
    );
    expect(document.renderPage(0, 100).problemCount).toBe(1);
  });
});

describe('Errores de pageText', () => {
  test('una página inexistente o un índice no entero da PageError', () => {
    const document = openDocument(buildTextPdf({ fonts: [BASE_FONT], content: '' }));
    expect(() => document.pageText(1).glyphs).toThrow(PageError);
    expect(() => document.pageText(-1).glyphs).toThrow(PageError);
    expect(() => document.pageText(0.5).glyphs).toThrow(PageError);
  });

  test('una página rota da PageError con la causa original', () => {
    const bytes = buildClassicPdf(
      new Map([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] >>'],
        [3, '42'],
      ]),
      '/Root 1 0 R',
    );
    const document = openDocument(bytes);
    let caught: unknown;
    try {
      document.pageText(0).glyphs;
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PageError);
    if (caught instanceof PageError) expect(caught.cause).toBeInstanceOf(PdfError);
  });
});
