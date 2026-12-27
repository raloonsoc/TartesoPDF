import { describe, expect, test } from 'bun:test';
import type { Surface } from '../src/raster/surface.ts';
import { openDocument } from '../src/render/open-document.ts';
import { BAR_GLYPH, EMPTY_GLYPH, SQUARE_GLYPH, TRIANGLE_GLYPH } from './text-fixtures.ts';
import { buildTrueTypeFont } from './truetype-builder.ts';
import { buildCidCff, cffOp, cffProgram } from './cff-builder.ts';
import { buildType0Pdf, type Type0FontSpec } from './type0-fixtures.ts';

const BLACK = [0, 0, 0, 255] as const;
const WHITE = [255, 255, 255, 255] as const;

function trueTypeBytes(): Uint8Array {
  return buildTrueTypeFont({
    glyphs: [EMPTY_GLYPH, SQUARE_GLYPH, TRIANGLE_GLYPH, BAR_GLYPH],
    unitsPerEm: 1000,
    advances: [500, 600, 700, 800],
  });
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

function render(font: Type0FontSpec, content: string, mediaBox = '[0 0 200 200]', longSide = 200) {
  const document = openDocument(buildType0Pdf({ fonts: [font], content, mediaBox }));
  const result = document.renderPage(0, longSide);
  return { document, result };
}

const CFF_EMPTY = cffProgram([cffOp(14)]);
const CFF_CALL_SUBR = cffProgram([0, 0, cffOp(21), -107, cffOp(10), cffOp(14)]);
const CFF_SQUARE_SUBR = cffProgram([
  500,
  0,
  cffOp(5),
  0,
  500,
  cffOp(5),
  -500,
  0,
  cffOp(5),
  cffOp(11),
]);

function cidCffBytes(): Uint8Array {
  return buildCidCff({
    glyphs: [CFF_EMPTY, CFF_CALL_SUBR],
    cids: [0, 5],
    fdSelect: [0, 0],
    fontDicts: [{ localSubrs: [CFF_SQUARE_SUBR], defaultWidthX: 500 }],
  });
}

describe('Dibujo de fuentes compuestas', () => {
  test('CIDFontType2 con CIDToGIDMap stream elige el glifo correcto y conserva el texto', () => {
    const cmap = `
      1 begincodespacerange <0000> <FFFF> endcodespacerange
      2 begincidchar <0005> 5 <0006> 6 endcidchar
    `;
    const mapping = Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 1);
    const font: Type0FontSpec = {
      name: 'DrawnMapFont',
      encoding: { data: cmap },
      toUnicode: '2 beginbfchar <0005> <0041> <0006> <0042> endbfchar',
      descendant: {
        subtype: 'CIDFontType2',
        program: { entry: 'FontFile2', bytes: trueTypeBytes() },
        cidToGidMap: mapping,
        cidFontExtra: '/W [5 [600] 6 [700]]',
      },
    };
    const { document, result } = render(font, 'BT /F1 100 Tf 20 100 Td <00050006> Tj ET');
    expect(result.problemCount).toBe(0);
    // CID 5 -> GID 2 (triángulo): base de x=20 a x=80 y vértice en (50,150).
    expect(pixel(result.surface, 25, 55)).toEqual(WHITE);
    expect(pixel(result.surface, 50, 75)).toEqual(BLACK);
    // CID 6 -> GID 1 (cuadrado) desplazado 60: x=80 a x=130.
    expect(pixel(result.surface, 90, 75)).toEqual(BLACK);
    expect(pixel(result.surface, 100, 55)).toEqual(BLACK);
    expect(pixel(result.surface, 145, 55)).toEqual(WHITE);
    const items = document.pageText(0).glyphs;
    expect(items.map((item) => item.text)).toEqual(['A', 'B']);
    expect(items[0]?.x).toBeCloseTo(20);
    expect(items[0]?.width).toBeCloseTo(60);
    expect(items[1]?.x).toBeCloseTo(80);
    expect(items[1]?.width).toBeCloseTo(70);
  });

  test('CIDFontType2 con Identity dibuja y pageText conserva Unicode multibyte', () => {
    const cmap = `
      2 begincodespacerange
        <41> <5A>
        <8140> <9FFC>
      endcodespacerange
      3 begincidchar
        <41> 1
        <8140> 2
        <42> 1
      endcidchar
    `;
    const font: Type0FontSpec = {
      name: 'MixedRenderFont',
      encoding: { data: cmap },
      toUnicode: `
        3 beginbfchar
        <41> <0041>
        <8140> <4E2D>
        <42> <00660069>
        endbfchar
      `,
      descendant: {
        subtype: 'CIDFontType2',
        program: { entry: 'FontFile2', bytes: trueTypeBytes() },
        cidFontExtra: '/W [1 [600] 2 [700]]',
      },
    };
    const { document, result } = render(font, 'BT /F1 10 Tf 50 100 Td <41814042> Tj ET');
    expect(result.problemCount).toBe(0);
    const items = document.pageText(0).glyphs;
    expect(items.map((item) => item.text)).toEqual(['A', '中', 'fi']);
    expect(items.map((item) => item.x)).toEqual([50, 56, 63]);
    expect(items.map((item) => item.y)).toEqual([100, 100, 100]);
    expect(items.map((item) => item.width)).toEqual([6, 7, 6]);
  });

  test('CIDFontType0 con CFF CID-keyed dibuja el glifo elegido por charset y FDSelect', () => {
    const font: Type0FontSpec = {
      name: 'DrawnCidCffFont',
      encoding: 'Identity-H',
      toUnicode: '2 beginbfchar <0005> <0058> <0009> <0059> endbfchar',
      descendant: {
        subtype: 'CIDFontType0',
        program: { entry: 'FontFile3', bytes: cidCffBytes(), subtype: 'CIDFontType0C' },
        cidFontExtra: '/W [5 [500] 9 [600]]',
      },
    };
    const { document, result } = render(font, 'BT /F1 100 Tf 20 100 Td <0005> Tj ET');
    expect(result.problemCount).toBe(0);
    expect(pixel(result.surface, 45, 75)).toEqual(BLACK);
    expect(pixel(result.surface, 72, 90)).toEqual(WHITE);
    const items = document.pageText(0).glyphs;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ text: 'X', x: 20, y: 100, width: 50 });
  });

  test('las métricas verticales desplazan el glifo con el vector de origen', () => {
    const cmap = `
      /CMapName /Vertical def
      /WMode 1 def
      1 begincodespacerange <0000> <FFFF> endcodespacerange
      1 begincidchar <0001> 1 endcidchar
    `;
    const font: Type0FontSpec = {
      name: 'VerticalDrawFont',
      encoding: { data: cmap },
      descendant: {
        subtype: 'CIDFontType2',
        program: { entry: 'FontFile2', bytes: trueTypeBytes() },
        cidFontExtra: '/W [1 [500]] /DW2 [800 -1000]',
      },
    };
    const { result } = render(font, 'BT /F1 100 Tf 70 210 Td <0001> Tj ET', '[0 0 300 300]', 300);
    expect(result.problemCount).toBe(0);
    // Origen del glifo: x = 70 - 0.25*100 = 45, y = 210 - 0.8*100 = 130.
    expect(pixel(result.surface, 60, 150)).toEqual(BLACK);
    expect(pixel(result.surface, 30, 220)).toEqual(WHITE);
  });

  test('un programa truncado anota un problema pero el resto de la página se dibuja', () => {
    const cmap = `
      1 begincodespacerange <41> <41> endcodespacerange
      1 begincidchar <41> 1 endcidchar
    `;
    const font: Type0FontSpec = {
      name: 'BrokenCffFont',
      encoding: { data: cmap },
      toUnicode: '1 beginbfchar <41> <0041> endbfchar',
      descendant: {
        subtype: 'CIDFontType0',
        program: {
          entry: 'FontFile3',
          bytes: cidCffBytes().subarray(0, 8),
          subtype: 'CIDFontType0C',
        },
        cidFontExtra: '/W [1 [500]]',
      },
    };
    const { document, result } = render(
      font,
      '1 0 0 rg 10 10 20 20 re f BT /F1 10 Tf 50 100 Td <41> Tj ET',
      '[0 0 100 100]',
      100,
    );
    expect(result.problemCount).toBe(1);
    expect(pixel(result.surface, 20, 80)).toEqual([255, 0, 0, 255]);
    expect(pixel(result.surface, 55, 45)).toEqual(WHITE);
    expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual(['A']);
  });
});
