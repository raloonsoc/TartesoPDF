import { describe, expect, test } from 'bun:test';
import { openDocument } from '../src/render/open-document.ts';
import { inkBounds } from './surface-ink.ts';
import { EMPTY_GLYPH, SQUARE_GLYPH } from './text-fixtures.ts';
import { buildTrueTypeFont } from './truetype-builder.ts';
import { buildType0Pdf, type Type0FontSpec } from './type0-fixtures.ts';

const PAGE_WIDTH = 400;
const PAGE_HEIGHT = 400;
const SIZE = 50;

function cjkFont(
  ordering: string,
  encoding: string,
  overrides: Partial<Type0FontSpec['descendant']> = {},
): Type0FontSpec {
  return {
    name: 'FuenteCJK',
    encoding,
    descendant: {
      subtype: 'CIDFontType0',
      ordering,
      program: { entry: 'none' },
      cidFontExtra: '/DW 1000',
      ...overrides,
    },
  };
}

function render(font: Type0FontSpec, content: string) {
  const document = openDocument(
    buildType0Pdf({
      fonts: [font],
      content,
      mediaBox: `[0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}]`,
    }),
  );
  const result = document.renderPage(0, PAGE_WIDTH);
  return { result, items: document.pageText(0).glyphs };
}

function cellPixels(
  surface: ReturnType<typeof render>['result']['surface'],
  left: number,
  width: number,
): string {
  const rows: string[] = [];
  for (let y = 0; y < surface.height; y++) {
    const start = (y * surface.width + left) * 4;
    rows.push(surface.pixels.slice(start, start + width * 4).join(','));
  }
  return rows.join(';');
}

const SAMPLES: readonly (readonly [string, string, string, string, string])[] = [
  ['japonés con UniJIS-UCS2-H', 'Japan1', 'UniJIS-UCS2-H', '65E5672C8A9E', '日本語'],
  ['japonés con 90ms-RKSJ-H', 'Japan1', '90ms-RKSJ-H', '93FA967B8CEA', '日本語'],
  ['japonés con EUC-H', 'Japan1', 'EUC-H', 'C6FCCBDCB8EC', '日本語'],
  ['chino simplificado con GBK-EUC-H', 'GB1', 'GBK-EUC-H', 'D6D0CEC4D7D6', '中文字'],
  ['chino tradicional con ETen-B5-H', 'CNS1', 'ETen-B5-H', 'A4A4A4E5A672', '中文字'],
  ['coreano con KSCms-UHC-H', 'Korea1', 'KSCms-UHC-H', 'C7D1B1DBC0DA', '한글자'],
  ['coreano con UniKS-UTF16-H', 'Korea1', 'UniKS-UTF16-H', 'D55CAE00C790', '한글자'],
];

describe('Fuentes CJK sin programa incrustado', () => {
  for (const [title, ordering, encoding, hex, text] of SAMPLES) {
    test(`dibuja ${title} con sus avances y su texto`, () => {
      const { result, items } = render(
        cjkFont(ordering, encoding),
        `BT /F1 ${SIZE} Tf 20 200 Td <${hex}> Tj ET`,
      );
      expect(result.problemCount).toBe(0);
      expect(items.map((item) => item.text).join('')).toBe(text);
      const cells = new Set<string>();
      for (const [index, item] of items.entries()) {
        expect(item.x).toBeCloseTo(20 + index * SIZE, 6);
        expect(item.width).toBeCloseTo(SIZE, 6);
        const box = { left: item.x, right: item.x + SIZE, top: 0, bottom: PAGE_HEIGHT };
        expect(inkBounds(result.surface, box)).toBeDefined();
        cells.add(cellPixels(result.surface, 20 + index * SIZE, SIZE));
      }
      expect(cells.size).toBe(3);
    });
  }

  test('Identity-H obtiene el texto y el glifo a partir del CID de la colección', () => {
    const byCid = render(cjkFont('Japan1', 'Identity-H'), 'BT /F1 50 Tf 20 200 Td <0022> Tj ET');
    const byCode = render(
      cjkFont('Japan1', 'UniJIS-UCS2-H'),
      'BT /F1 50 Tf 20 200 Td <0041> Tj ET',
    );
    expect(byCid.items[0]?.text).toBe('A');
    expect(Buffer.from(byCid.result.surface.pixels)).toEqual(
      Buffer.from(byCode.result.surface.pixels),
    );
  });

  test('/W manda en el avance y un CID fuera de rango queda vacío sin fallar', () => {
    const { result, items } = render(
      cjkFont('Japan1', 'Identity-H', { cidFontExtra: '/DW 700 /W [65000 [300]]' }),
      'BT /F1 50 Tf 20 200 Td <FDE8FFFF> Tj ET',
    );
    expect(result.problemCount).toBe(0);
    expect(items.map((item) => [item.text, item.x, item.width])).toEqual([
      [undefined, 20, 15],
      [undefined, 35, 35],
    ]);
    const box = { left: 0, right: PAGE_WIDTH, top: 0, bottom: PAGE_HEIGHT };
    expect(inkBounds(result.surface, box)).toBeUndefined();
  });

  test('la escritura vertical coloca cada glifo bajo el anterior y TJ actúa en Y', () => {
    const { result, items } = render(
      cjkFont('Japan1', 'UniJIS-UCS2-V'),
      'BT /F1 50 Tf 200 350 Td [<65E5> 1000 <672C>] TJ <8A9E> Tj ET',
    );
    expect(result.problemCount).toBe(0);
    expect(items.map((item) => item.text).join('')).toBe('日本語');
    expect(items.map((item) => item.x)).toEqual([175, 175, 175]);
    const origins = [306, 206, 156];
    for (const [index, item] of items.entries()) {
      expect(item.y).toBeCloseTo(origins[index] ?? Number.NaN, 6);
      const top = PAGE_HEIGHT - (item.y + SIZE);
      const box = { left: item.x, right: item.x + SIZE, top, bottom: top + SIZE + 8 };
      expect(inkBounds(result.surface, box)).toBeDefined();
    }
    expect(inkBounds(result.surface, { left: 0, right: 170, top: 0, bottom: 400 })).toBeUndefined();
    expect(
      inkBounds(result.surface, { left: 230, right: 400, top: 0, bottom: 400 }),
    ).toBeUndefined();
  });

  test('una fuente con programa y CMap predefinido recupera el texto de la colección', () => {
    const { result, items } = render(
      cjkFont('Japan1', '90ms-RKSJ-H', {
        subtype: 'CIDFontType2',
        program: {
          entry: 'FontFile2',
          bytes: buildTrueTypeFont({
            glyphs: [EMPTY_GLYPH, SQUARE_GLYPH],
            unitsPerEm: 1000,
            advances: [500, 600],
          }),
        },
      }),
      'BT /F1 50 Tf 20 200 Td <93FA> Tj ET',
    );
    expect(result.problemCount).toBe(0);
    expect(items.map((item) => item.text)).toEqual(['日']);
  });

  test('un programa dañado se sustituye por la fuente de su colección', () => {
    const { result, items } = render(
      cjkFont('Japan1', '90ms-RKSJ-H', {
        program: { entry: 'FontFile3', bytes: new Uint8Array([1, 2, 3]) },
      }),
      'BT /F1 50 Tf 20 200 Td <93FA> Tj ET',
    );
    expect(result.problemCount).toBe(1);
    expect(items.map((item) => item.text)).toEqual(['日']);
    const box = { left: 20, right: 70, top: 0, bottom: PAGE_HEIGHT };
    expect(inkBounds(result.surface, box)).toBeDefined();
  });
});

describe('Formas verticales de la sustituta CJK', () => {
  function glyph(ordering: string, encoding: string, character: string) {
    const hex = character.charCodeAt(0).toString(16).padStart(4, '0');
    const { result, items } = render(
      cjkFont(ordering, encoding),
      `BT /F1 200 Tf 100 200 Td <${hex}> Tj ET`,
    );
    const item = items[0];
    if (item === undefined) throw new Error('Falta el glifo');
    const page = { left: 0, right: PAGE_WIDTH, top: 0, bottom: PAGE_HEIGHT };
    const bounds = inkBounds(result.surface, page);
    if (bounds === undefined) throw new Error(`Sin tinta: ${character}`);
    return {
      text: item.text,
      width: bounds.right - bounds.left,
      height: bounds.bottom - bounds.top,
      left: bounds.left - item.x,
      top: bounds.top - (PAGE_HEIGHT - item.y),
    };
  }

  const horizontal = (character: string) => glyph('Japan1', 'UniJIS-UCS2-H', character);
  const vertical = (character: string) => glyph('Japan1', 'UniJIS-UCS2-V', character);

  for (const character of ['ー', '〜']) {
    test(`${character} se dibuja girada y conserva su texto`, () => {
      const flat = horizontal(character);
      const upright = vertical(character);
      expect(flat.width).toBeGreaterThan(flat.height * 2);
      expect(upright.height).toBeGreaterThan(upright.width * 2);
      expect(upright.text).toBe(character);
    });
  }

  test('la coma y el punto pasan a la esquina superior derecha de la celda', () => {
    for (const character of ['、', '。']) {
      const inCell = vertical(character);
      expect(inCell.left).toBeGreaterThan(-4);
      expect(inCell.top).toBeLessThan(-100);
      expect(inCell.text).toBe(character);
    }
  });

  test('los paréntesis y corchetes se dibujan tumbados', () => {
    for (const character of ['「', '（', '【', '《', '｛']) {
      const flat = horizontal(character);
      const upright = vertical(character);
      expect(flat.height).toBeGreaterThan(flat.width);
      expect(upright.width).toBeGreaterThan(upright.height);
      expect(upright.text).toBe(character);
    }
  });

  test('cada colección aplica sus formas verticales', () => {
    for (const [ordering, prefix] of [
      ['GB1', 'UniGB'],
      ['CNS1', 'UniCNS'],
      ['Korea1', 'UniKS'],
    ] as const) {
      const upright = glyph(ordering, `${prefix}-UCS2-V`, '「');
      expect(upright.width).toBeGreaterThan(upright.height);
    }
  });

  test('con 90ms-RKSJ-V el texto sigue siendo el original', () => {
    const { items } = render(
      cjkFont('Japan1', '90ms-RKSJ-V'),
      'BT /F1 50 Tf 200 350 Td <81418142815B81758176> Tj ET',
    );
    expect(items.map((item) => item.text).join('')).toBe('、。ー「」');
  });
});
