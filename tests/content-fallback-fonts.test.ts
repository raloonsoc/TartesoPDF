import { describe, expect, test } from 'bun:test';
import type { Surface } from '../src/raster/surface.ts';
import { openDocument } from '../src/render/open-document.ts';
import { createRecordingTarget } from './content-fixtures.ts';
import { buildTextPdf, type EmbeddedFontSpec, interpretTextPdf } from './text-fixtures.ts';
import { buildType0Pdf, type Type0FontSpec } from './type0-fixtures.ts';

const STANDARD_TEXT_FONTS = [
  'Courier',
  'Courier-Bold',
  'Courier-Oblique',
  'Courier-BoldOblique',
  'Helvetica',
  'Helvetica-Bold',
  'Helvetica-Oblique',
  'Helvetica-BoldOblique',
  'Times-Roman',
  'Times-Bold',
  'Times-Italic',
  'Times-BoldItalic',
] as const;

const ASCII_TEXT = String.fromCharCode(...Array.from({ length: 95 }, (_, index) => 32 + index));
const ASCII_HEX = Array.from({ length: 95 }, (_, index) => (32 + index).toString(16))
  .map((value) => value.padStart(2, '0'))
  .join('');

function standardFont(name: string, overrides: Partial<EmbeddedFontSpec> = {}): EmbeddedFontSpec {
  return {
    name,
    programEntry: 'none',
    encoding: null,
    omitWidths: true,
    ...overrides,
  };
}

function renderFonts(
  fonts: readonly EmbeddedFontSpec[],
  content: string,
  options: { mediaBox?: string; longSide?: number } = {},
) {
  const mediaBox = options.mediaBox ?? '[0 0 300 400]';
  const document = openDocument(buildTextPdf({ fonts, content, mediaBox }));
  const result = document.renderPage(0, options.longSide ?? 300);
  return { document, result };
}

function renderSingleFontText(
  name: string,
  content: string,
  overrides: Partial<EmbeddedFontSpec> = {},
  options: { mediaBox?: string; longSide?: number } = {},
) {
  return renderFonts([standardFont(name, overrides)], content, options);
}

function interpretFonts(fonts: readonly EmbeddedFontSpec[], content: string) {
  const recording = createRecordingTarget();
  const { document, report } = interpretTextPdf(buildTextPdf({ fonts, content }), recording.target);
  return { recording, document, report };
}

function isWhite(pixels: Uint8ClampedArray, index: number): boolean {
  return (
    (pixels[index] ?? 255) === 255 &&
    (pixels[index + 1] ?? 255) === 255 &&
    (pixels[index + 2] ?? 255) === 255
  );
}

function countInk(surface: Surface): number {
  let count = 0;
  for (let index = 0; index < surface.pixels.length; index += 4) {
    if (!isWhite(surface.pixels, index)) count += 1;
  }
  return count;
}

function hasInkInColumns(surface: Surface, left: number, right: number): boolean {
  const start = Math.max(0, Math.floor(left));
  const end = Math.min(surface.width, Math.ceil(right));
  if (end <= start) return false;
  for (let y = 0; y < surface.height; y++) {
    for (let x = start; x < end; x++) {
      if (!isWhite(surface.pixels, (y * surface.width + x) * 4)) return true;
    }
  }
  return false;
}

function surfaceHash(surface: Surface): number {
  let hash = 2166136261;
  for (let index = 0; index < surface.pixels.length; index++) {
    hash ^= surface.pixels[index] ?? 0;
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function pageText(fonts: readonly EmbeddedFontSpec[], content: string) {
  return openDocument(buildTextPdf({ fonts, content })).pageText(0).glyphs;
}

function singleAdvance(name: string, character: string, overrides: Partial<EmbeddedFontSpec> = {}) {
  const items = pageText(
    [standardFont(name, overrides)],
    `BT /F1 10 Tf 10 20 Td (${character}) Tj ET`,
  );
  expect(items).toHaveLength(1);
  return items[0]?.width ?? Number.NaN;
}

function buildFallbackType0(overrides: Partial<Type0FontSpec> = {}): Type0FontSpec {
  return {
    name: 'Helvetica',
    encoding: 'Identity-H',
    toUnicode: '2 beginbfchar <0001> <0041> <0002> <0042> endbfchar',
    descendant: {
      subtype: 'CIDFontType2',
      program: { entry: 'none' },
      cidFontExtra: '/DW 800 /W [1 [500]]',
    },
    ...overrides,
  };
}

function renderType0(
  font: Type0FontSpec,
  content: string,
  mediaBox = '[0 0 200 100]',
  longSide = 200,
) {
  const document = openDocument(buildType0Pdf({ fonts: [font], content, mediaBox }));
  const result = document.renderPage(0, longSide);
  return { document, result };
}

describe('Fuentes estándar sin incrustar: dibujo completo', () => {
  for (const name of STANDARD_TEXT_FONTS) {
    test(`${name} dibuja todo el ASCII imprimible sin solapar glifos`, () => {
      const { document, result } = renderSingleFontText(
        name,
        `BT /F1 20 Tf 10 25 Td <${ASCII_HEX}> Tj ET`,
        { encoding: '/WinAnsiEncoding' },
        { mediaBox: '[0 0 1200 100]', longSide: 1200 },
      );
      expect(result.problemCount).toBe(0);
      expect(result.surface.width).toBe(1200);
      expect(result.surface.height).toBe(100);
      const items = document.pageText(0).glyphs;
      expect(items).toHaveLength(95);
      expect(items.map((item) => item.text).join('')).toBe(ASCII_TEXT);
      for (const [index, item] of items.entries()) {
        expect(item.width).toBeGreaterThan(0);
        if (item.text !== ' ') {
          expect(hasInkInColumns(result.surface, item.x, item.x + item.width)).toBe(true);
        }
        const next = items[index + 1];
        if (next !== undefined) expect(next.x).toBeCloseTo(item.x + item.width, 5);
      }
    });
  }

  test('Helvetica, Times y Courier usan sus medidas estándar al milésimo', () => {
    const cases: readonly (readonly [string, readonly number[], readonly number[]])[] = [
      ['Helvetica', [10, 17.22, 22.78, 25, 27.22], [7.22, 5.56, 2.22, 2.22, 5.56]],
      ['Times-Roman', [10, 17.22, 21.66, 24.44, 27.22], [7.22, 4.44, 2.78, 2.78, 5]],
      ['Courier', [10, 16, 22, 28, 34], [6, 6, 6, 6, 6]],
    ];
    for (const [name, xs, widths] of cases) {
      const { document } = renderSingleFontText(name, 'BT /F1 10 Tf 10 50 Td (Hello) Tj ET');
      const items = document.pageText(0).glyphs;
      expect(items.map((item) => item.text).join('')).toBe('Hello');
      for (const [index, item] of items.entries()) {
        expect(item.x).toBeCloseTo(xs[index] ?? Number.NaN, 5);
        expect(item.width).toBeCloseTo(widths[index] ?? Number.NaN, 5);
      }
    }
  });

  test('separa las palabras cuando /Differences deja el espacio en /.notdef', () => {
    const items = pageText(
      [
        standardFont('Times-Roman', {
          encoding: '<< /Type /Encoding /Differences [32 /.notdef] >>',
        }),
      ],
      'BT /F1 10 Tf 10 20 Td (a b) Tj ET',
    );
    const last = items.at(-1);
    expect(last?.x).toBeCloseTo(10 + 4.44 + 2.5, 5);
  });

  test('no dibuja un /.notdef explícito aunque /ToUnicode le asigne texto', () => {
    const overrides = {
      encoding: '<< /Type /Encoding /Differences [65 /.notdef] >>',
      toUnicode: '1 beginbfchar <41> <0058> endbfchar',
    };
    const { document, result } = renderSingleFontText(
      'Helvetica',
      'BT /F1 40 Tf 10 25 Td (A) Tj ET',
      overrides,
    );
    expect(countInk(result.surface)).toBe(0);
    expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual(['X']);
  });

  test('estrecha el glifo de Times que no cabe en su avance estándar', () => {
    const { result } = renderSingleFontText(
      'Times-Roman',
      'BT /F1 100 Tf 10 50 Td (+) Tj ET',
      {},
      { mediaBox: '[0 0 200 200]', longSide: 200 },
    );
    expect(hasInkInColumns(result.surface, 10, 66.4)).toBe(true);
    expect(hasInkInColumns(result.surface, 68, 200)).toBe(false);
  });

  test('dibuja con todas las fuentes estándar en una misma página', () => {
    const lines = ['Helvetica', 'Times-Roman', 'Courier'].map(
      (_, index) =>
        `/F${index + 1} 18 Tf 1 0 0 1 10 ${320 - index * 30} Tm (Sin incrustar ${index}) Tj`,
    );
    const { document, result } = renderFonts(
      [standardFont('Helvetica'), standardFont('Times-Roman'), standardFont('Courier')],
      `BT ${lines.join(' ')} ET`,
      { mediaBox: '[0 0 300 400]', longSide: 400 },
    );
    expect(result.problemCount).toBe(0);
    const items = document.pageText(0).glyphs;
    expect(items.map((item) => item.text).join('')).toBe(
      'Sin incrustar 0Sin incrustar 1Sin incrustar 2',
    );
    for (let line = 0; line < 3; line++) {
      const lineItems = items.slice(line * 15, (line + 1) * 15);
      const startX = Math.min(...lineItems.map((item) => item.x));
      const endX = Math.max(...lineItems.map((item) => item.x + item.width));
      const baseline = 320 - line * 30;
      const rows = surfaceRows(result.surface, baseline, 18);
      expect(hasInkInRows(result.surface, rows.top, rows.bottom, startX, endX)).toBe(true);
    }
  });
});

function surfaceRows(surface: Surface, baseline: number, fontSize: number) {
  const top = Math.max(0, Math.floor(surface.height - (baseline + fontSize)));
  const bottom = Math.min(surface.height, Math.ceil(surface.height - (baseline - fontSize * 0.3)));
  return { top, bottom };
}

function hasInkInRows(
  surface: Surface,
  top: number,
  bottom: number,
  left: number,
  right: number,
): boolean {
  for (let y = top; y < bottom; y++) {
    for (
      let x = Math.max(0, Math.floor(left));
      x < Math.min(surface.width, Math.ceil(right));
      x++
    ) {
      if (!isWhite(surface.pixels, (y * surface.width + x) * 4)) return true;
    }
  }
  return false;
}

describe('Métricas explícitas y sustitutas', () => {
  test('/Widths manda sobre las medidas de la sustituta', () => {
    const { document, result } = renderSingleFontText(
      'Helvetica',
      'BT /F1 10 Tf 10 50 Td (AB) Tj ET',
      {
        omitWidths: false,
        firstChar: 65,
        lastChar: 66,
        widths: { 65: 1000, 66: 300 },
      },
    );
    expect(result.problemCount).toBe(0);
    const items = document.pageText(0).glyphs;
    expect(items[0]).toMatchObject({ text: 'A', x: 10, width: 10 });
    expect(items[1]).toMatchObject({ text: 'B', x: 20, width: 3 });
  });

  test('/MissingWidth se usa para códigos fuera de /Widths', () => {
    const { document } = renderSingleFontText('Helvetica', 'BT /F1 10 Tf 0 20 Td (AB) Tj ET', {
      omitWidths: false,
      firstChar: 65,
      lastChar: 65,
      widths: { 65: 500 },
      missingWidth: 1000,
    });
    const items = document.pageText(0).glyphs;
    expect(items[0]).toMatchObject({ text: 'A', x: 0, width: 5 });
    expect(items[1]).toMatchObject({ text: 'B', x: 5, width: 10 });
  });

  test('/MissingWidth explícito manda aunque no haya /Widths', () => {
    const { document, result } = renderSingleFontText(
      'Helvetica',
      'BT /F1 10 Tf 0 20 Td (Hi) Tj ET',
      { missingWidth: 1000 },
    );
    expect(result.problemCount).toBe(0);
    const items = document.pageText(0).glyphs;
    expect(items[0]).toMatchObject({ text: 'H', x: 0, width: 10 });
    expect(items[1]).toMatchObject({ text: 'i', x: 10, width: 10 });
  });

  test('sin /Widths ni /MissingWidth avanza con la sustituta escalada al milésimo', () => {
    const { document, result } = renderSingleFontText(
      'Helvetica',
      'BT /F1 10 Tf 0 20 Td (AiW) Tj ET',
    );
    expect(result.problemCount).toBe(0);
    const items = document.pageText(0).glyphs;
    expect(items.map((item) => item.width)).toEqual([6.67, 2.22, 9.44]);
    expect(items[1]?.x).toBeCloseTo(6.67);
    expect(items[2]?.x).toBeCloseTo(8.89);
  });

  test('los avances sin anchos coinciden con /Widths cuando el PDF declara las estándar', () => {
    const withoutWidths = pageText(
      [standardFont('Times-Roman')],
      'BT /F1 10 Tf 10 20 Td (Hello) Tj ET',
    );
    const withWidths = pageText(
      [
        standardFont('Times-Roman', {
          omitWidths: false,
          firstChar: 72,
          lastChar: 111,
          widths: {
            72: 722,
            101: 444,
            108: 278,
            111: 500,
          },
        }),
      ],
      'BT /F1 10 Tf 10 20 Td (Hello) Tj ET',
    );
    expect(withWidths.map((item) => item.x)).toEqual(withoutWidths.map((item) => item.x));
    expect(withWidths.map((item) => item.width)).toEqual(withoutWidths.map((item) => item.width));
  });
});

describe('Alias, estilos y descriptor', () => {
  test('los alias comunes producen los avances del estilo correcto', () => {
    expect(singleAdvance('ArialMT', 'A')).toBeCloseTo(6.67);
    expect(singleAdvance('Arial-BoldMT', 'A')).toBeCloseTo(7.22);
    expect(singleAdvance('ABCDEF+Helvetica', 'i')).toBeCloseTo(2.22);
    expect(singleAdvance('TimesNewRomanPSMT', 'A')).toBeCloseTo(7.22);
    expect(singleAdvance('TimesNewRomanPS-ItalicMT', 'A')).toBeCloseTo(6.11);
    expect(singleAdvance('TimesNewRomanPS-BoldMT', 'W')).toBeCloseTo(10);
    expect(singleAdvance('TimesNewRomanPS-BoldItalicMT', 'W')).toBeCloseTo(8.89);
    expect(singleAdvance('CourierNewPSMT', 'W')).toBeCloseTo(6);
    expect(singleAdvance('CourierNewPS-BoldMT', 'W')).toBeCloseTo(6);
  });

  test('cada familia dibuja cuatro estilos distintos', () => {
    const families: readonly (readonly string[])[] = [
      ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique'],
      ['Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic'],
      ['Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique'],
    ];
    for (const family of families) {
      const hashes: number[] = [];
      for (const name of family) {
        const { result } = renderSingleFontText(
          name,
          'BT /F1 100 Tf 20 30 Td (Aa) Tj ET',
          {},
          { mediaBox: '[0 0 200 200]', longSide: 200 },
        );
        expect(result.problemCount).toBe(0);
        expect(countInk(result.surface)).toBeGreaterThan(0);
        hashes.push(surfaceHash(result.surface));
      }
      expect(new Set(hashes).size).toBe(4);
    }
  });

  test('el descriptor elige negrita, cursiva y familia por nombre o banderas', () => {
    expect(singleAdvance('Helvetica', 'A', { fontWeight: 700 })).toBeCloseTo(7.22);
    expect(singleAdvance('Times-Roman', 'A', { flags: 64, italicAngle: -15 })).toBeCloseTo(6.11);
    expect(
      singleAdvance('Desconocida', 'A', { descriptorFontName: 'Times-Italic', flags: 32 }),
    ).toBeCloseTo(6.11);
    expect(singleAdvance('Desconocida', 'i', { flags: 1 })).toBeCloseTo(6);
    expect(singleAdvance('Desconocida', 'i', { flags: 2 })).toBeCloseTo(2.78);
  });

  test('una fuente incrustada con nombre estándar sigue usando su programa', () => {
    const embedded: EmbeddedFontSpec = {
      name: 'Helvetica',
      glyphs: [
        { kind: 'empty' },
        {
          kind: 'simple',
          contours: [
            [
              { x: 0, y: 0 },
              { x: 500, y: 0 },
              { x: 500, y: 500 },
              { x: 0, y: 500 },
            ],
          ],
        },
      ],
      advances: [500, 900],
      cmaps: [{ platform: 3, encoding: 1, format: 4, mappings: [[0x41, 1]] }],
      encoding: '/WinAnsiEncoding',
      firstChar: 65,
      lastChar: 65,
      widths: { 65: 500 },
    };
    const { document, result } = renderFonts([embedded], 'BT /F1 100 Tf 20 100 Td (A) Tj ET', {
      mediaBox: '[0 0 200 200]',
      longSide: 200,
    });
    expect(result.problemCount).toBe(0);
    expect(document.pageText(0).glyphs[0]).toMatchObject({ text: 'A', x: 20, width: 50 });
    const pixel = (x: number, y: number) => {
      const index = (y * result.surface.width + x) * 4;
      return [
        result.surface.pixels[index],
        result.surface.pixels[index + 1],
        result.surface.pixels[index + 2],
      ];
    };
    expect(pixel(45, 75)).toEqual([0, 0, 0]);
    expect(pixel(72, 90)).toEqual([255, 255, 255]);
  });
});

describe('Codificaciones, Differences y ToUnicode', () => {
  test('WinAnsi dibuja tildes, signos y Euro con la sustituta', () => {
    const { document, result } = renderSingleFontText(
      'Helvetica',
      'BT /F1 20 Tf 10 20 Td <80E9F1> Tj ET',
      { encoding: '/WinAnsiEncoding' },
      { mediaBox: '[0 0 200 100]', longSide: 200 },
    );
    expect(result.problemCount).toBe(0);
    const items = document.pageText(0).glyphs;
    expect(items.map((item) => item.text)).toEqual([
      String.fromCodePoint(0x20ac),
      String.fromCodePoint(0x00e9),
      String.fromCodePoint(0x00f1),
    ]);
    for (const item of items) {
      expect(hasInkInColumns(result.surface, item.x, item.x + item.width)).toBe(true);
    }
  });

  test('/Differences cambia el glifo dibujado y su Unicode', () => {
    const differences = renderSingleFontText(
      'Helvetica',
      'BT /F1 80 Tf 10 10 Td (A) Tj ET',
      {
        encoding: '<< /BaseEncoding /WinAnsiEncoding /Differences [65 /B] >>',
      },
      { mediaBox: '[0 0 100 100]', longSide: 100 },
    );
    const control = renderSingleFontText(
      'Helvetica',
      'BT /F1 80 Tf 10 10 Td (B) Tj ET',
      {},
      { mediaBox: '[0 0 100 100]', longSide: 100 },
    );
    expect(differences.result.problemCount).toBe(0);
    expect(differences.document.pageText(0).glyphs.map((item) => item.text)).toEqual(['B']);
    expect(surfaceHash(differences.result.surface)).toBe(surfaceHash(control.result.surface));
  });

  test('sin /Encoding usa StandardEncoding con sus comillas tipográficas', () => {
    const { document, result } = renderSingleFontText(
      'Helvetica',
      'BT /F1 20 Tf 10 20 Td <2760> Tj ET',
      {},
      { mediaBox: '[0 0 200 100]', longSide: 200 },
    );
    expect(result.problemCount).toBe(0);
    expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual([
      String.fromCodePoint(0x2019),
      String.fromCodePoint(0x2018),
    ]);
    expect(countInk(result.surface)).toBeGreaterThan(0);
  });

  test('/ToUnicode cambia solo el texto y no el glifo elegido por /Encoding', () => {
    const mapped = renderSingleFontText(
      'Helvetica',
      'BT /F1 80 Tf 10 10 Td (A) Tj ET',
      {
        toUnicode: '1 beginbfchar <41> <0058> endbfchar',
      },
      { mediaBox: '[0 0 100 100]', longSide: 100 },
    );
    const control = renderSingleFontText(
      'Helvetica',
      'BT /F1 80 Tf 10 10 Td (A) Tj ET',
      {},
      { mediaBox: '[0 0 100 100]', longSide: 100 },
    );
    expect(mapped.result.problemCount).toBe(0);
    expect(mapped.document.pageText(0).glyphs.map((item) => item.text)).toEqual(['X']);
    expect(surfaceHash(mapped.result.surface)).toBe(surfaceHash(control.result.surface));
  });

  test('un nombre desconocido en /Differences no dibuja ni inventa texto', () => {
    const { document, result } = renderSingleFontText(
      'Helvetica',
      'BT /F1 80 Tf 10 10 Td (A) Tj ET',
      {
        encoding: '<< /BaseEncoding /WinAnsiEncoding /Differences [65 /NoExiste] >>',
      },
      { mediaBox: '[0 0 100 100]', longSide: 100 },
    );
    expect(result.problemCount).toBe(0);
    expect(countInk(result.surface)).toBe(0);
    const items = document.pageText(0).glyphs;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ text: undefined, width: 0 });
  });
});

describe('Symbol y ZapfDingbats sin incrustar', () => {
  test('Symbol usa su codificación integrada para dibujar y conservar Unicode', () => {
    const { document, result } = renderSingleFontText(
      'Symbol',
      'BT /F1 20 Tf 10 20 Td <41426162A0> Tj ET',
      { flags: 4 },
      { mediaBox: '[0 0 300 100]', longSide: 300 },
    );
    expect(result.problemCount).toBe(0);
    const items = document.pageText(0).glyphs;
    const expected = String.fromCodePoint(0x0391, 0x0392, 0x03b1, 0x03b2, 0x20ac);
    expect(items.map((item) => item.text).join('')).toBe(expected);
    for (const [index, item] of items.entries()) {
      expect(item.width).toBeGreaterThan(0);
      expect(hasInkInColumns(result.surface, item.x, item.x + item.width)).toBe(true);
      const next = items[index + 1];
      if (next !== undefined) expect(next.x).toBeCloseTo(item.x + item.width, 5);
    }
  });

  test('Symbol aplica /Differences y respeta una codificación PDF explícita', () => {
    const differences = renderSingleFontText(
      'Symbol',
      'BT /F1 80 Tf 10 10 Td (A) Tj ET',
      {
        flags: 4,
        encoding: '<< /Differences [65 /alpha] >>',
      },
      { mediaBox: '[0 0 100 100]', longSide: 100 },
    );
    const control = renderSingleFontText(
      'Symbol',
      'BT /F1 80 Tf 10 10 Td <61> Tj ET',
      { flags: 4 },
      { mediaBox: '[0 0 100 100]', longSide: 100 },
    );
    expect(differences.result.problemCount).toBe(0);
    expect(differences.document.pageText(0).glyphs.map((item) => item.text)).toEqual([
      String.fromCodePoint(0x03b1),
    ]);
    expect(surfaceHash(differences.result.surface)).toBe(surfaceHash(control.result.surface));

    const winAnsi = renderSingleFontText(
      'Symbol',
      'BT /F1 40 Tf 10 20 Td (A) Tj ET',
      { flags: 4, encoding: '/WinAnsiEncoding' },
      { mediaBox: '[0 0 100 100]', longSide: 100 },
    );
    expect(winAnsi.result.problemCount).toBe(0);
    expect(winAnsi.document.pageText(0).glyphs.map((item) => item.text)).toEqual(['A']);
    expect(countInk(winAnsi.result.surface)).toBeGreaterThan(0);
  });

  test('ZapfDingbats usa su codificación integrada y respeta /Differences', () => {
    const { document, result } = renderSingleFontText(
      'ZapfDingbats',
      'BT /F1 20 Tf 10 20 Td <2122232425> Tj ET',
      { flags: 4 },
      { mediaBox: '[0 0 300 100]', longSide: 300 },
    );
    expect(result.problemCount).toBe(0);
    const items = document.pageText(0).glyphs;
    expect(items.map((item) => item.text).join('')).toBe(
      String.fromCodePoint(0x2701, 0x2702, 0x2703, 0x2704, 0x260e),
    );
    for (const item of items) {
      expect(item.width).toBeGreaterThan(0);
      expect(hasInkInColumns(result.surface, item.x, item.x + item.width)).toBe(true);
    }

    const differences = renderSingleFontText(
      'ZapfDingbats',
      'BT /F1 80 Tf 10 10 Td (A) Tj ET',
      {
        flags: 4,
        encoding: '<< /Differences [65 /a4] >>',
      },
      { mediaBox: '[0 0 100 100]', longSide: 100 },
    );
    const control = renderSingleFontText(
      'ZapfDingbats',
      'BT /F1 80 Tf 10 10 Td <25> Tj ET',
      { flags: 4 },
      { mediaBox: '[0 0 100 100]', longSide: 100 },
    );
    expect(differences.result.problemCount).toBe(0);
    expect(differences.document.pageText(0).glyphs.map((item) => item.text)).toEqual([
      String.fromCodePoint(0x260e),
    ]);
    expect(surfaceHash(differences.result.surface)).toBe(surfaceHash(control.result.surface));
  });

  test('Symbol conserva su texto aunque el glifo se elija por ToUnicode del PDF', () => {
    const { recording, report } = interpretFonts(
      [
        standardFont('Symbol', {
          flags: 4,
          toUnicode: '1 beginbfchar <41> <0058> endbfchar',
        }),
      ],
      'BT /F1 20 Tf (A) Tj ET',
    );
    expect(report.problemCount).toBe(0);
    const run = recording.runs[0];
    expect(run).toBeDefined();
    expect(run?.font.unicode(0x41, 1)).toBe('X');
    expect(run?.font.outline(0x41, 1)).toBeDefined();
  });
});

describe('Type0 sin programa incrustado', () => {
  test('dibuja con /ToUnicode fiable y respeta /W y /DW', () => {
    const font = buildFallbackType0();
    const { document, result } = renderType0(font, 'BT /F1 40 Tf 20 20 Td <00010002> Tj ET');
    expect(result.problemCount).toBe(0);
    const items = document.pageText(0).glyphs;
    expect(items.map((item) => item.text)).toEqual(['A', 'B']);
    expect(items[0]).toMatchObject({ x: 20, width: 20 });
    expect(items[1]).toMatchObject({ x: 40, width: 32 });
    expect(hasInkInColumns(result.surface, 20, 40)).toBe(true);
    expect(hasInkInColumns(result.surface, 40, 72)).toBe(true);
  });

  test('sin /W usa /DW y sin /DW usa mil', () => {
    const dwFont = buildFallbackType0({
      descendant: {
        subtype: 'CIDFontType2',
        program: { entry: 'none' },
        cidFontExtra: '/DW 700',
      },
    });
    const dw = renderType0(dwFont, 'BT /F1 10 Tf 20 20 Td <00010002> Tj ET');
    expect(dw.result.problemCount).toBe(0);
    expect(dw.document.pageText(0).glyphs.map((item) => item.width)).toEqual([7, 7]);
    expect(dw.document.pageText(0).glyphs.map((item) => item.x)).toEqual([20, 27]);

    const defaultDw = buildFallbackType0({
      descendant: {
        subtype: 'CIDFontType2',
        program: { entry: 'none' },
      },
    });
    const deFault = renderType0(defaultDw, 'BT /F1 10 Tf 20 20 Td <00010002> Tj ET');
    expect(deFault.result.problemCount).toBe(0);
    expect(deFault.document.pageText(0).glyphs.map((item) => item.width)).toEqual([10, 10]);
    expect(deFault.document.pageText(0).glyphs.map((item) => item.x)).toEqual([20, 30]);
  });

  test('sin /ToUnicode no inventa CID=Unicode ni dibuja', () => {
    const font: Type0FontSpec = {
      name: 'Helvetica',
      encoding: 'Identity-H',
      descendant: {
        subtype: 'CIDFontType2',
        program: { entry: 'none' },
        cidFontExtra: '/DW 800 /W [1 [500]]',
      },
    };
    const { document, result } = renderType0(font, 'BT /F1 80 Tf 20 20 Td <0041> Tj ET');
    expect(result.problemCount).toBe(1);
    expect(countInk(result.surface)).toBe(0);
    const items = document.pageText(0).glyphs;
    expect(items).toHaveLength(1);
    expect(items[0]?.text).toBeUndefined();
  });

  test('un /ToUnicode de varios caracteres no se dibuja como glifo suelto', () => {
    const font = buildFallbackType0({
      toUnicode: '1 beginbfchar <0001> <00660069> endbfchar',
    });
    const { document, result } = renderType0(font, 'BT /F1 80 Tf 20 20 Td <0001> Tj ET');
    expect(result.problemCount).toBe(0);
    expect(countInk(result.surface)).toBe(0);
    expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual(['fi']);
  });

  test('un /ToUnicode roto aísla el problema y el resto de la página se dibuja', () => {
    const font = buildFallbackType0({
      toUnicode: { dictionary: '/Filter /FlateDecode', data: Uint8Array.of(0, 1, 2, 3) },
    });
    const { document, result } = renderType0(
      font,
      '1 0 0 rg 10 10 20 20 re f BT /F1 10 Tf 50 50 Td <0001> Tj ET',
      '[0 0 100 100]',
      100,
    );
    expect(result.problemCount).toBe(1);
    const index = (80 * result.surface.width + 20) * 4;
    expect([result.surface.pixels[index], result.surface.pixels[index + 1]]).toEqual([255, 0]);
    expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual([undefined]);
  });

  test('sin programa, sin /ToUnicode y con nombre desconocido conserva avances y texto', () => {
    const font: Type0FontSpec = {
      name: 'FuenteDesconocida',
      encoding: 'Identity-H',
      descendant: {
        subtype: 'CIDFontType2',
        program: { entry: 'none' },
        cidFontExtra: '/W [1 [600]]',
      },
    };
    const { document, result } = renderType0(font, 'BT /F1 10 Tf 20 20 Td <0001> Tj ET');
    expect(result.problemCount).toBe(1);
    expect(countInk(result.surface)).toBe(0);
    const items = document.pageText(0).glyphs;
    expect(items[0]).toMatchObject({ text: undefined, x: 20, width: 6 });
  });
});

describe('Entradas hostiles con fuentes sin incrustar', () => {
  test('un descriptor con valores no numéricos y /Widths roto no impide dibujar', () => {
    const { document, result } = renderSingleFontText(
      'Helvetica',
      'BT /F1 20 Tf 10 20 Td (A) Tj ET',
      {
        descriptorExtra: '/FontWeight (mucho) /ItalicAngle []',
        extraEntries: '/Widths 42 /FirstChar (x) /LastChar []',
      },
      { mediaBox: '[0 0 200 100]', longSide: 200 },
    );
    expect(result.problemCount).toBe(0);
    expect(countInk(result.surface)).toBeGreaterThan(0);
    expect(document.pageText(0).glyphs[0]).toMatchObject({ text: 'A', x: 10, width: 13.34 });
  });

  test('un nombre enorme desconocido no provoca excepciones y usa la sans', () => {
    const name = 'Desconocida'.repeat(2000);
    const { document, result } = renderSingleFontText(
      name,
      'BT /F1 20 Tf 10 20 Td (A) Tj ET',
      {},
      { mediaBox: '[0 0 100 100]', longSide: 100 },
    );
    expect(result.problemCount).toBe(0);
    expect(countInk(result.surface)).toBeGreaterThan(0);
    const items = document.pageText(0).glyphs;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ text: 'A', width: 13.34 });
  });

  test('un código sin glifo en Symbol no dibuja ni lanza', () => {
    const { document, result } = renderSingleFontText(
      'Symbol',
      'BT /F1 40 Tf 10 20 Td <FF> Tj ET',
      { flags: 4 },
      { mediaBox: '[0 0 100 100]', longSide: 100 },
    );
    expect(result.problemCount).toBe(0);
    expect(countInk(result.surface)).toBe(0);
    const items = document.pageText(0).glyphs;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ text: undefined, width: 0 });
  });

  test('/Differences con números fuera de rango se ignora sin romper la página', () => {
    const { document, result } = renderSingleFontText(
      'Helvetica',
      'BT /F1 20 Tf 10 20 Td (AC) Tj ET',
      {
        encoding: '<< /BaseEncoding /WinAnsiEncoding /Differences [999999 /Z -5 /B 65 /C 66 /A] >>',
      },
      { mediaBox: '[0 0 200 100]', longSide: 200 },
    );
    expect(result.problemCount).toBe(0);
    expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual(['C', 'C']);
    expect(countInk(result.surface)).toBeGreaterThan(0);
  });

  test('un descriptor con valores enormes se limita a negrita y cursiva', () => {
    const { result } = renderSingleFontText(
      'Helvetica',
      'BT /F1 20 Tf 10 20 Td (A) Tj ET',
      {
        flags: 32,
        fontWeight: Number.MAX_SAFE_INTEGER,
        italicAngle: -1e9,
      },
      { mediaBox: '[0 0 200 100]', longSide: 200 },
    );
    expect(result.problemCount).toBe(0);
    expect(countInk(result.surface)).toBeGreaterThan(0);
    const items = pageText(
      [
        standardFont('Helvetica', {
          flags: 32,
          fontWeight: Number.MAX_SAFE_INTEGER,
          italicAngle: -1e9,
        }),
      ],
      'BT /F1 20 Tf 10 20 Td (A) Tj ET',
    );
    expect(items[0]?.width).toBeCloseTo(0.722 * 20);
  });
});
