import { describe, expect, test } from 'bun:test';
import { openDocument } from '../src/render/open-document.ts';
import { inkBounds } from './surface-ink.ts';
import { buildTextPdf, type EmbeddedFontSpec } from './text-fixtures.ts';
import { buildType0Pdf } from './type0-fixtures.ts';

const PAGE = 100;
const SIZE = 80;

function measure(bytes: Uint8Array) {
  const document = openDocument(bytes);
  const result = document.renderPage(0, PAGE);
  let ink = 0;
  for (let index = 0; index < result.surface.pixels.length; index += 4) {
    ink += 255 - (result.surface.pixels[index] ?? 255);
  }
  const box = inkBounds(result.surface, { left: 0, right: PAGE, top: 0, bottom: PAGE });
  const middle =
    box === undefined
      ? undefined
      : inkBounds(result.surface, {
          left: box.left + (box.right - box.left) * 0.35,
          right: box.right - (box.right - box.left) * 0.35,
          top: box.top + (box.bottom - box.top) * 0.35,
          bottom: box.bottom - (box.bottom - box.top) * 0.35,
        });
  return {
    ink,
    filledCentre: middle !== undefined,
    pixels: Buffer.from(result.surface.pixels),
    problems: result.problemCount,
    text: document
      .pageText(0)
      .glyphs.map((item) => item.text)
      .join(''),
  };
}

function simple(name: string, code: number, overrides: Partial<EmbeddedFontSpec> = {}) {
  return measure(
    buildTextPdf({
      fonts: [{ name, programEntry: 'none', flags: 4, omitWidths: true, ...overrides }],
      content: `BT /F1 ${SIZE} Tf 10 20 Td <${code.toString(16).padStart(2, '0')}> Tj ET`,
      mediaBox: `[0 0 ${PAGE} ${PAGE}]`,
    }),
  );
}

function composite(name: string, code: number, unicode: number | undefined) {
  const hex = (value: number) => value.toString(16).padStart(4, '0');
  return measure(
    buildType0Pdf({
      fonts: [
        {
          name,
          encoding: 'Identity-H',
          ...(unicode === undefined
            ? {}
            : { toUnicode: `1 beginbfchar\n<${hex(code)}> <${hex(unicode)}>\nendbfchar` }),
          descendant: { program: { entry: 'none' }, cidFontExtra: '/DW 1000' },
        },
      ],
      content: `BT /F1 ${SIZE} Tf 10 20 Td <${hex(code)}> Tj ET`,
      mediaBox: `[0 0 ${PAGE} ${PAGE}]`,
    }),
  );
}

const SAMPLES: readonly (readonly [string, readonly number[]])[] = [
  ['Wingdings', [0x6c, 0x6e, 0x71, 0x76, 0xa7, 0xa8, 0xd8, 0xfc, 0xfd, 0xfe]],
  ['Wingdings-Regular', [0x6f]],
  ['Wingdings#202', [0x52, 0x53, 0x54, 0xa3]],
  ['Wingdings3', [0x75, 0x7d]],
  ['ABCDEF+Webdings', [0x61, 0x63, 0x67]],
  ['Marlett', [0x30, 0x31, 0x32, 0x36, 0x61, 0x62, 0x68, 0x69, 0x72]],
];

describe('Fuentes de símbolos de Windows sin incrustar', () => {
  for (const [name, codes] of SAMPLES) {
    test(`${name} dibuja sus símbolos como fuente simple sin avisos`, () => {
      for (const code of codes) {
        const { ink, problems } = simple(name, code);
        expect({ code, drawn: ink > 0, problems }).toEqual({ code, drawn: true, problems: 0 });
      }
    });
  }

  test('una casilla marcada tiene la marca dentro y una vacía no', () => {
    const boxes = [
      ['Wingdings', [0xa8, 0x6f], [0xfd, 0xfe]],
      ['Wingdings#202', [0xa3], [0x52, 0x53, 0x54]],
    ] as const;
    for (const [name, empty, checked] of boxes) {
      for (const code of empty) {
        const { ink, filledCentre } = simple(name, code);
        expect({ name, code, drawn: ink > 0, filledCentre }).toEqual({
          name,
          code,
          drawn: true,
          filledCentre: false,
        });
      }
      for (const code of checked) {
        const { filledCentre } = simple(name, code);
        expect({ name, code, filledCentre }).toEqual({ name, code, filledCentre: true });
      }
    }
  });

  test('WinAnsiEncoding no convierte los códigos en letras', () => {
    const plain = simple('Wingdings', 0x71);
    const encoded = simple('Wingdings', 0x71, { encoding: '/WinAnsiEncoding', flags: 32 });
    expect(encoded.pixels).toEqual(plain.pixels);
    expect(encoded.text).toBe('q');
  });

  test('un ToUnicode en la zona privada F0xx da el mismo símbolo y conserva su texto', () => {
    const direct = simple('Wingdings', 0xfe);
    const mapped = simple('Wingdings', 0x01, {
      encoding: '<< /Differences [1 /g1] >>',
      toUnicode: '1 beginbfchar\n<01> <F0FE>\nendbfchar',
    });
    expect(mapped.pixels).toEqual(direct.pixels);
    expect(mapped.text).toBe('\uf0fe');
  });

  test('como Type0 usa el ToUnicode, directo o en la zona privada', () => {
    const direct = simple('Wingdings', 0xfe);
    for (const unicode of [0x00fe, 0xf0fe]) {
      const result = composite('Wingdings', 0x0123, unicode);
      expect(result.problems).toBe(0);
      expect(result.pixels).toEqual(direct.pixels);
      expect(result.text).toBe(String.fromCharCode(unicode));
    }
  });

  test('como Type0 sin ToUnicode entiende los códigos F0xx', () => {
    const result = composite('Wingdings', 0xf0fe, undefined);
    expect(result.problems).toBe(0);
    expect(result.pixels).toEqual(simple('Wingdings', 0xfe).pixels);
  });

  test('el espacio avanza aunque la fuente no declare anchos', () => {
    const line = (hex: string) =>
      measure(
        buildTextPdf({
          fonts: [{ name: 'Wingdings', programEntry: 'none', flags: 4, omitWidths: true }],
          content: `BT /F1 25 Tf 5 40 Td <${hex}> Tj ET`,
          mediaBox: `[0 0 ${PAGE} ${PAGE}]`,
        }),
      );
    expect(line('FC20FC').pixels).not.toEqual(line('FCFC').pixels);
    expect(line('FC20FC').problems).toBe(0);
  });

  test('una familia de nombre parecido no se toma por una de símbolos', () => {
    for (const name of ['WingdingsText', 'Wingdings20', 'WebdingsNext', 'MarlettSans']) {
      const overrides = { encoding: '/WinAnsiEncoding', flags: 32 };
      const result = simple(name, 0x41, overrides);
      const letter = simple('Helvetica', 0x41, overrides);
      expect({ name, letter: result.pixels.equals(letter.pixels) }).toEqual({ name, letter: true });
    }
  });

  test('los sufijos de estilo habituales siguen siendo de símbolos', () => {
    const expected = simple('Wingdings', 0xfe);
    for (const name of [
      'ABCDEF+Wingdings-Regular',
      'WingdingsMT',
      'Wingdings,Bold',
      'Wingdings-BoldItalic',
      'Wingdings-Identity-H',
    ]) {
      expect({ name, equal: simple(name, 0xfe).pixels.equals(expected.pixels) }).toEqual({
        name,
        equal: true,
      });
    }
  });

  test('el espacio no deja tinta ni avisa', () => {
    const { ink, problems } = simple('Wingdings', 0x20);
    expect({ ink, problems }).toEqual({ ink: 0, problems: 0 });
  });

  test('un símbolo sin equivalente avisa y no dibuja otro carácter', () => {
    for (const [name, code] of [
      ['Marlett', 0x6a],
      ['Wingdings', 0x01],
    ] as const) {
      const { ink, problems } = simple(name, code);
      expect({ name, ink, problems }).toEqual({ name, ink: 0, problems: 1 });
    }
  });
});
