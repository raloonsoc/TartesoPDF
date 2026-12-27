import { describe, expect, test } from 'bun:test';
import { openDocument } from '../src/render/open-document.ts';
import { inkBounds } from './surface-ink.ts';
import { buildTextPdf, type EmbeddedFontSpec } from './text-fixtures.ts';

const PAGE_WIDTH = 600;
const PAGE_HEIGHT = 100;
const BASELINE = 30;
const FONT_SIZE = 40;
const LINE = 'Tahoma AgWi';
const UNIFORM_WIDTH = 600;

const WIDTHS = Object.fromEntries(
  Array.from({ length: 95 }, (_, index) => [32 + index, UNIFORM_WIDTH]),
);

function officeFont(name: string, overrides: Partial<EmbeddedFontSpec> = {}): EmbeddedFontSpec {
  return {
    name,
    programEntry: 'none',
    encoding: '/WinAnsiEncoding',
    flags: 32,
    firstChar: 32,
    lastChar: 126,
    widths: WIDTHS,
    ...overrides,
  };
}

function renderLine(font: EmbeddedFontSpec, text = LINE) {
  const document = openDocument(
    buildTextPdf({
      fonts: [font],
      content: `BT /F1 ${FONT_SIZE} Tf 10 ${BASELINE} Td (${text}) Tj ET`,
      mediaBox: `[0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}]`,
    }),
  );
  const result = document.renderPage(0, PAGE_WIDTH);
  return { result, items: document.pageText(0).glyphs };
}

function pixelsOf(name: string, overrides: Partial<EmbeddedFontSpec> = {}) {
  return Buffer.from(renderLine(officeFont(name, overrides)).result.surface.pixels);
}

const SAME_AS_STANDARD: Readonly<Record<string, readonly string[]>> = {
  Helvetica: [
    'Tahoma',
    'Verdana',
    'Calibri',
    'SegoeUI',
    'Segoe#20UI',
    'TrebuchetMS',
    'ComicSansMS',
    'LucidaSans',
    'CenturyGothic',
    'SimHei',
    'MS-Gothic',
  ],
  'Helvetica-Bold': ['ABCDEF+Tahoma,Bold', 'Verdana-Bold', 'Calibri,Bold'],
  'Helvetica-BoldOblique': ['Calibri-BoldItalic', 'Verdana,BoldItalic'],
  'Times-Roman': [
    'Cambria',
    'Georgia',
    'Garamond',
    'BookAntiqua',
    'Book#20Antiqua',
    'PalatinoLinotype-Roman',
    'CenturySchoolbook',
    'Century',
    'LucidaBright',
    'MS-Mincho',
    'SimSun',
  ],
  'Times-Italic': ['Georgia-Italic', 'Cambria,Italic'],
  Courier: ['Consolas', 'LucidaConsole', 'LucidaSansTypewriter', 'Monaco', 'DejaVuSansMono'],
};

describe('Familias de oficina sin programa incrustado', () => {
  test('una línea con Tahoma dibuja todos los glifos, conserva avances y texto', () => {
    const { result, items } = renderLine(officeFont('Tahoma'));
    expect(result.problemCount).toBe(0);
    expect(items.map((item) => item.text).join('')).toBe(LINE);
    for (const [index, item] of items.entries()) {
      expect(item.x).toBeCloseTo(10 + index * 24, 6);
      expect(item.width).toBeCloseTo(24, 6);
      if (item.text === ' ') continue;
      const box = { left: item.x, right: item.x + item.width, top: 0, bottom: PAGE_HEIGHT };
      expect(inkBounds(result.surface, box)).toBeDefined();
    }
  });

  for (const [standard, names] of Object.entries(SAME_AS_STANDARD)) {
    test(`las familias equivalentes a ${standard} se dibujan como ella`, () => {
      const expected = pixelsOf(standard);
      for (const name of names) {
        expect({ name, equal: pixelsOf(name).equals(expected) }).toEqual({ name, equal: true });
      }
    });
  }

  test('el descriptor decide el estilo cuando el nombre no dice nada', () => {
    expect(pixelsOf('Tahoma', { fontWeight: 700 }).equals(pixelsOf('Helvetica-Bold'))).toBe(true);
    expect(pixelsOf('Cambria', { italicAngle: -12 }).equals(pixelsOf('Times-Italic'))).toBe(true);
    expect(pixelsOf('FuenteRara', { flags: 2 }).equals(pixelsOf('Times-Roman'))).toBe(true);
    expect(pixelsOf('FuenteRara', { flags: 1 }).equals(pixelsOf('Courier'))).toBe(true);
  });
});

describe('Ajuste horizontal de la sustituta', () => {
  function singleGlyph(character: string, width: number) {
    const code = character.charCodeAt(0);
    const { result } = renderLine(
      officeFont('Tahoma', { firstChar: code, lastChar: code, widths: { [code]: width } }),
      character,
    );
    const box = { left: 0, right: PAGE_WIDTH, top: 0, bottom: PAGE_HEIGHT };
    const bounds = inkBounds(result.surface, box);
    return bounds === undefined ? 0 : bounds.right - bounds.left;
  }

  test('estrecha el glifo que no cabe en el avance del PDF', () => {
    expect(singleGlyph('W', 500)).toBeLessThanOrEqual(21);
  });

  test('no ensancha el glifo más estrecho que su avance', () => {
    expect(singleGlyph('A', 2000)).toBe(singleGlyph('A', 667));
  });
});

describe('Fuentes desconocidas sin programa incrustado', () => {
  const SYMBOLIC = 4;
  const TO_UNICODE = '1 beginbfchar <01> <0041> endbfchar';

  test('se dibujan con Liberation Sans y sin problemas', () => {
    const sans = pixelsOf('Helvetica');
    expect(pixelsOf('NombreRaro').equals(sans)).toBe(true);
    expect(pixelsOf('NombreRaro', { omitDescriptor: true }).equals(sans)).toBe(true);
    expect(renderLine(officeFont('NombreRaro')).result.problemCount).toBe(0);
  });

  test('una simbólica con codificación se dibuja', () => {
    expect(pixelsOf('NombreRaro', { flags: SYMBOLIC }).equals(pixelsOf('Helvetica'))).toBe(true);
  });

  test('una simbólica sin codificación ni /ToUnicode no se dibuja y avisa', () => {
    const { result } = renderLine(officeFont('NombreRaro', { flags: SYMBOLIC, encoding: null }));
    expect(result.problemCount).toBe(1);
    const box = { left: 0, right: PAGE_WIDTH, top: 0, bottom: PAGE_HEIGHT };
    expect(inkBounds(result.surface, box)).toBeUndefined();
  });

  test('sin codificación, el glifo sale del carácter que declara /ToUnicode', () => {
    const font = officeFont('NombreRaro', {
      flags: SYMBOLIC,
      encoding: null,
      toUnicode: TO_UNICODE,
      firstChar: 1,
      lastChar: 1,
      widths: { 1: UNIFORM_WIDTH },
    });
    const { result, items } = renderLine(font, '\\001');
    expect(result.problemCount).toBe(0);
    expect(items.map((item) => item.text)).toEqual(['A']);
    expect(Buffer.from(result.surface.pixels)).toEqual(
      Buffer.from(renderLine(officeFont('Helvetica'), 'A').result.surface.pixels),
    );
  });

  test('una familia conocida simbólica y sin codificación usa la estándar', () => {
    const font = officeFont('Helvetica', { flags: SYMBOLIC, encoding: null });
    expect(Buffer.from(renderLine(font).result.surface.pixels)).toEqual(pixelsOf('Helvetica'));
    expect(
      renderLine(font)
        .items.map((item) => item.text)
        .join(''),
    ).toBe(LINE);
  });

  test('una fuente de pictogramas no se dibuja con letras y avisa', () => {
    for (const name of ['Wingdings', 'Wingdings-Regular', 'ABCDEF+Webdings', 'Marlett']) {
      const { result } = renderLine(officeFont(name));
      const box = { left: 0, right: PAGE_WIDTH, top: 0, bottom: PAGE_HEIGHT };
      expect({ name, problems: result.problemCount }).toEqual({ name, problems: 1 });
      expect(inkBounds(result.surface, box)).toBeUndefined();
    }
  });
});
