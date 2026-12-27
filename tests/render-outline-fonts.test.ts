import { describe, expect, test } from 'bun:test';
import type { Surface } from '../src/raster/surface.ts';
import { openDocument } from '../src/render/open-document.ts';
import { buildCff, cffOp, cffProgram, wrapOtto } from './cff-builder.ts';
import { buildTextPdf, type EmbeddedFontSpec } from './text-fixtures.ts';
import { buildType1, type1Op, type1Program } from './type1-builder.ts';
import { inkBounds } from './surface-ink.ts';

const BLACK = [0, 0, 0, 255] as const;
const WHITE = [255, 255, 255, 255] as const;
const RED = [255, 0, 0, 255] as const;

const CFF_EMPTY = cffProgram([cffOp(14)]);
const CFF_SQUARE = cffProgram([
  500,
  0,
  0,
  cffOp(21),
  500,
  0,
  cffOp(5),
  0,
  500,
  cffOp(5),
  -500,
  0,
  cffOp(5),
  cffOp(14),
]);
const CFF_TRIANGLE = cffProgram([
  600,
  0,
  0,
  cffOp(21),
  500,
  0,
  cffOp(5),
  -250,
  500,
  cffOp(5),
  cffOp(14),
]);

const T1_EMPTY = type1Program([0, 300, type1Op(13), type1Op(14)]);
const T1_SQUARE = type1Program([
  0,
  500,
  type1Op(13),
  0,
  0,
  type1Op(21),
  500,
  0,
  type1Op(5),
  0,
  500,
  type1Op(5),
  -500,
  0,
  type1Op(5),
  type1Op(9),
  type1Op(14),
]);
const T1_TRIANGLE = type1Program([
  0,
  600,
  type1Op(13),
  0,
  0,
  type1Op(21),
  500,
  0,
  type1Op(5),
  -250,
  500,
  type1Op(5),
  type1Op(9),
  type1Op(14),
]);

function cffBytes(
  glyphs = [
    { name: '.notdef', charstring: CFF_EMPTY },
    { name: 'A', charstring: CFF_SQUARE },
    { name: 'B', charstring: CFF_TRIANGLE },
  ],
): Uint8Array {
  return buildCff({
    glyphs,
    defaultWidthX: 500,
    nominalWidthX: 0,
    encoding: { kind: 'format0', codes: [65, 66] },
  });
}

function type1Bytes(
  glyphs = [
    { name: '.notdef', charstring: T1_EMPTY },
    { name: 'A', charstring: T1_SQUARE },
    { name: 'B', charstring: T1_TRIANGLE },
  ],
  encoding: readonly (readonly [number, string])[] = [
    [65, 'A'],
    [66, 'B'],
  ],
): Uint8Array {
  return buildType1({ glyphs, encoding });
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

function cffFont(overrides: Partial<EmbeddedFontSpec> = {}): EmbeddedFontSpec {
  return {
    name: 'CffFont',
    subtype: 'Type1',
    programEntry: 'FontFile3',
    programBytes: cffBytes(),
    encoding: '/WinAnsiEncoding',
    firstChar: 0,
    lastChar: 255,
    defaultWidth: 500,
    widths: { 65: 600, 66: 600 },
    ...overrides,
  };
}

function type1Font(overrides: Partial<EmbeddedFontSpec> = {}): EmbeddedFontSpec {
  return {
    name: 'Type1Font',
    subtype: 'Type1',
    programEntry: 'FontFile',
    programBytes: type1Bytes(),
    firstChar: 0,
    lastChar: 255,
    defaultWidth: 500,
    widths: { 65: 600, 66: 600 },
    ...overrides,
  };
}

const SUBSTITUTE_GLYPH_BOX = { left: 45, right: 70, top: 30, bottom: 55 };

describe('Dibujo con fuentes CFF Type1C incrustadas', () => {
  test('dibuja los glifos, respeta /Widths PDF y conserva el Unicode perezoso', () => {
    const document = openDocument(
      buildTextPdf({
        fonts: [cffFont()],
        content: 'BT /F1 100 Tf 20 100 Td (AB) Tj ET',
        mediaBox: '[0 0 200 200]',
      }),
    );
    const result = document.renderPage(0, 200);
    expect(result.problemCount).toBe(0);
    expect(pixel(result.surface, 45, 75)).toEqual(BLACK);
    expect(pixel(result.surface, 95, 75)).toEqual(BLACK);
    expect(pixel(result.surface, 72, 90)).toEqual(WHITE);
    expect(pixel(result.surface, 25, 110)).toEqual(WHITE);
    const items = document.pageText(0).glyphs;
    expect(items.map((item) => item.text)).toEqual(['A', 'B']);
    expect(items[0]).toMatchObject({ x: 20, y: 100, width: 60 });
    expect(items[1]).toMatchObject({ x: 80, y: 100, width: 60 });
  });

  test('dibuja glifos CFF dentro de una tabla CFF de fuente OpenType OTTO', () => {
    const font = cffFont({ programBytes: wrapOtto(cffBytes()) });
    const document = openDocument(
      buildTextPdf({
        fonts: [font],
        content: 'BT /F1 100 Tf 20 100 Td (AB) Tj ET',
        mediaBox: '[0 0 200 200]',
      }),
    );
    const result = document.renderPage(0, 200);
    expect(result.problemCount).toBe(0);
    expect(pixel(result.surface, 45, 75)).toEqual(BLACK);
    expect(pixel(result.surface, 95, 75)).toEqual(BLACK);
    expect(pixel(result.surface, 72, 90)).toEqual(WHITE);
    const items = document.pageText(0).glyphs;
    expect(items.map((item) => item.text)).toEqual(['A', 'B']);
    expect(items[0]).toMatchObject({ x: 20, y: 100, width: 60 });
    expect(items[1]).toMatchObject({ x: 80, y: 100, width: 60 });
  });

  test('una tabla CFF OpenType truncada se aísla como un problema de fuente', () => {
    const cff = cffBytes();
    const font = cffFont({
      programBytes: wrapOtto(cff, {
        data: cff.subarray(0, 20),
        declaredLength: cff.length,
      }),
    });
    const document = openDocument(
      buildTextPdf({
        fonts: [font],
        content: '1 0 0 rg 10 10 20 20 re f BT /F1 20 Tf 50 50 Td (A) Tj ET',
        mediaBox: '[0 0 100 100]',
      }),
    );
    const result = document.renderPage(0, 100);
    expect(result.problemCount).toBe(1);
    expect(pixel(result.surface, 20, 80)).toEqual(RED);
    expect(inkBounds(result.surface, SUBSTITUTE_GLYPH_BOX)).toBeDefined();
    expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual(['A']);
  });

  test('sin /Encoding PDF usa la codificación incorporada de la CFF', () => {
    const programBytes = buildCff({
      glyphs: [
        { name: '.notdef', charstring: CFF_EMPTY },
        { name: 'A', charstring: CFF_SQUARE },
        { name: 'B', charstring: CFF_TRIANGLE },
      ],
      defaultWidthX: 500,
      nominalWidthX: 0,
      encoding: { kind: 'format0', codes: [90, 91] },
    });
    const font = cffFont({ programBytes, encoding: null });
    const document = openDocument(
      buildTextPdf({
        fonts: [font],
        content: 'BT /F1 100 Tf 20 100 Td <5A5B> Tj ET',
        mediaBox: '[0 0 200 200]',
      }),
    );
    const result = document.renderPage(0, 200);
    expect(result.problemCount).toBe(0);
    expect(pixel(result.surface, 45, 75)).toEqual(BLACK);
    expect(pixel(result.surface, 95, 75)).toEqual(BLACK);
    expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual(['A', 'B']);
  });

  test('sin /Widths toma los avances de la charstring CFF', () => {
    const font = cffFont({ omitWidths: true });
    const document = openDocument(
      buildTextPdf({
        fonts: [font],
        content: 'BT /F1 10 Tf 10 20 Td (AB) Tj ET',
      }),
    );
    const items = document.pageText(0).glyphs;
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ text: 'A', x: 10, width: 5 });
    expect(items[1]).toMatchObject({ text: 'B', x: 15, width: 6 });
  });

  test('aplica /Differences PDF sobre la codificación incorporada de la CFF', () => {
    const font = cffFont({
      encoding: '<< /BaseEncoding /WinAnsiEncoding /Differences [65 /B] >>',
    });
    const document = openDocument(
      buildTextPdf({
        fonts: [font],
        content: 'BT /F1 100 Tf 20 100 Td (A) Tj ET',
        mediaBox: '[0 0 200 200]',
      }),
    );
    const result = document.renderPage(0, 200);
    expect(result.problemCount).toBe(0);
    expect(pixel(result.surface, 45, 75)).toEqual(BLACK);
    expect(pixel(result.surface, 72, 75)).toEqual(WHITE);
    expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual(['B']);
  });

  test('un glifo CFF roto cuesta ese glifo y no la fuente ni el texto', () => {
    const broken = cffProgram([500, 0, 0, cffOp(21), 10, cffOp(5)]);
    const font = cffFont({
      programBytes: cffBytes([
        { name: '.notdef', charstring: CFF_EMPTY },
        { name: 'A', charstring: broken },
        { name: 'B', charstring: CFF_TRIANGLE },
      ]),
    });
    const document = openDocument(
      buildTextPdf({
        fonts: [font],
        content: 'BT /F1 100 Tf 20 100 Td (AB) Tj ET',
        mediaBox: '[0 0 200 200]',
      }),
    );
    const result = document.renderPage(0, 200);
    expect(result.problemCount).toBe(1);
    expect(pixel(result.surface, 45, 75)).toEqual(WHITE);
    expect(pixel(result.surface, 95, 75)).toEqual(BLACK);
    expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual(['A', 'B']);
  });

  test('un programa CFF falso aísla el error y el resto de la página se dibuja', () => {
    const font = cffFont({ programBytes: Uint8Array.of(1, 2, 3, 4) });
    const document = openDocument(
      buildTextPdf({
        fonts: [font],
        content: '1 0 0 rg 10 10 20 20 re f BT /F1 20 Tf 50 50 Td (A) Tj ET',
        mediaBox: '[0 0 100 100]',
      }),
    );
    const result = document.renderPage(0, 100);
    expect(result.problemCount).toBe(1);
    expect(pixel(result.surface, 20, 80)).toEqual(RED);
    expect(inkBounds(result.surface, SUBSTITUTE_GLYPH_BOX)).toBeDefined();
    expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual(['A']);
  });
});

describe('Dibujo con fuentes Type 1 incrustadas', () => {
  test('dibuja, usa la codificación incorporada si no hay /Encoding y toma /Widths PDF', () => {
    const document = openDocument(
      buildTextPdf({
        fonts: [type1Font()],
        content: 'BT /F1 100 Tf 20 100 Td (AB) Tj ET',
        mediaBox: '[0 0 200 200]',
      }),
    );
    const result = document.renderPage(0, 200);
    expect(result.problemCount).toBe(0);
    expect(pixel(result.surface, 45, 75)).toEqual(BLACK);
    expect(pixel(result.surface, 95, 75)).toEqual(BLACK);
    expect(pixel(result.surface, 72, 90)).toEqual(WHITE);
    const items = document.pageText(0).glyphs;
    expect(items.map((item) => item.text)).toEqual(['A', 'B']);
    expect(items[0]).toMatchObject({ x: 20, width: 60 });
    expect(items[1]).toMatchObject({ x: 80, width: 60 });
  });

  test('sin /Encoding PDF usa la tabla de códigos incorporada del programa Type 1', () => {
    const font = type1Font({
      programBytes: type1Bytes(
        [
          { name: '.notdef', charstring: T1_EMPTY },
          { name: 'A', charstring: T1_SQUARE },
          { name: 'B', charstring: T1_TRIANGLE },
        ],
        [
          [90, 'A'],
          [91, 'B'],
        ],
      ),
    });
    const document = openDocument(
      buildTextPdf({
        fonts: [font],
        content: 'BT /F1 100 Tf 20 100 Td <5A5B> Tj ET',
        mediaBox: '[0 0 200 200]',
      }),
    );
    const result = document.renderPage(0, 200);
    expect(result.problemCount).toBe(0);
    expect(pixel(result.surface, 45, 75)).toEqual(BLACK);
    expect(pixel(result.surface, 95, 75)).toEqual(BLACK);
    expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual(['A', 'B']);
  });

  test('sin /Widths toma los avances de la charstring Type 1', () => {
    const font = type1Font({ omitWidths: true });
    const document = openDocument(
      buildTextPdf({
        fonts: [font],
        content: 'BT /F1 10 Tf 10 20 Td (AB) Tj ET',
      }),
    );
    const items = document.pageText(0).glyphs;
    expect(items[0]).toMatchObject({ text: 'A', x: 10, width: 5 });
    expect(items[1]).toMatchObject({ text: 'B', x: 15, width: 6 });
  });

  test('aplica /Differences y /WinAnsiEncoding al nombre del glifo Type 1', () => {
    const font = type1Font({
      encoding: '<< /BaseEncoding /WinAnsiEncoding /Differences [65 /B] >>',
    });
    const document = openDocument(
      buildTextPdf({
        fonts: [font],
        content: 'BT /F1 100 Tf 20 100 Td (A) Tj ET',
        mediaBox: '[0 0 200 200]',
      }),
    );
    const result = document.renderPage(0, 200);
    expect(result.problemCount).toBe(0);
    expect(pixel(result.surface, 45, 75)).toEqual(BLACK);
    expect(pixel(result.surface, 72, 75)).toEqual(WHITE);
    expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual(['B']);
  });

  test('un glifo Type 1 roto se aísla, se anota y el resto sigue dibujándose', () => {
    const broken = type1Program([0, 500, type1Op(13), 0, 0, type1Op(21), 2]);
    const font = type1Font({
      programBytes: type1Bytes([
        { name: '.notdef', charstring: T1_EMPTY },
        { name: 'A', charstring: broken },
        { name: 'B', charstring: T1_TRIANGLE },
      ]),
    });
    const document = openDocument(
      buildTextPdf({
        fonts: [font],
        content: 'BT /F1 100 Tf 20 100 Td (AB) Tj ET',
        mediaBox: '[0 0 200 200]',
      }),
    );
    const result = document.renderPage(0, 200);
    expect(result.problemCount).toBe(1);
    expect(pixel(result.surface, 45, 75)).toEqual(WHITE);
    expect(pixel(result.surface, 95, 75)).toEqual(BLACK);
    expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual(['A', 'B']);
  });

  test('un eexec corrupto no impide dibujar el resto de la página', () => {
    const font = type1Font({ programBytes: new TextEncoder().encode('%!PS-AdobeFont\n') });
    const document = openDocument(
      buildTextPdf({
        fonts: [font],
        content: '1 0 0 rg 10 10 20 20 re f BT /F1 20 Tf 50 50 Td (A) Tj ET',
        mediaBox: '[0 0 100 100]',
      }),
    );
    const result = document.renderPage(0, 100);
    expect(result.problemCount).toBe(1);
    expect(pixel(result.surface, 20, 80)).toEqual(RED);
    expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual(['A']);
  });

  test('sin /Widths un glifo roto avanza el ancho que su charstring declaró', () => {
    const broken = type1Program([0, 500, type1Op(13), 0, 0, type1Op(21), 2]);
    const font = type1Font({
      omitWidths: true,
      programBytes: type1Bytes([
        { name: '.notdef', charstring: T1_EMPTY },
        { name: 'A', charstring: broken },
        { name: 'B', charstring: T1_TRIANGLE },
      ]),
    });
    const document = openDocument(
      buildTextPdf({
        fonts: [font],
        content: 'BT /F1 10 Tf 10 20 Td (AB) Tj ET',
      }),
    );
    const items = document.pageText(0).glyphs;
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ text: 'A', x: 10, width: 5 });
    expect(items[1]).toMatchObject({ text: 'B', x: 15, width: 6 });
  });
});
