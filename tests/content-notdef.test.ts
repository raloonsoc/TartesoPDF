import { describe, expect, test } from 'bun:test';
import { buildCidCff, cffOp, cffProgram } from './cff-builder.ts';
import { showSimple, showType0, SQUARE, text, TRIANGLE } from './damaged-font-fixtures.ts';
import { type EmbeddedFontSpec, SQUARE_GLYPH } from './text-fixtures.ts';
import { buildTrueTypeFont } from './truetype-builder.ts';
import type { Type0DescendantSpec } from './type0-fixtures.ts';

const PROGRAM = buildTrueTypeFont({ glyphs: [SQUARE_GLYPH, SQUARE_GLYPH] });

function simpleFont(overrides: Partial<EmbeddedFontSpec> = {}): EmbeddedFontSpec {
  return {
    subtype: 'TrueType',
    flags: 4,
    encoding: null,
    glyphs: [SQUARE_GLYPH, SQUARE_GLYPH],
    cmaps: [{ platform: 3, encoding: 0, format: 4, mappings: [[0xf041, 1]] }],
    ...overrides,
  };
}

function composite(descendant: Partial<Type0DescendantSpec>, codes: string): readonly boolean[] {
  return showType0(
    {
      encoding: 'Identity-H',
      descendant: {
        subtype: 'CIDFontType2',
        program: { entry: 'FontFile2', bytes: PROGRAM },
        ...descendant,
      },
    },
    text(codes),
  ).drawn;
}

describe('glifo 0 de una fuente TrueType simple', () => {
  test('dibuja un código con ancho que la fuente no asigna a otro glifo', () => {
    expect(showSimple(simpleFont(), text('(AB)')).drawn).toEqual([true, true]);
  });

  test('dibuja un código de espacio cuando /ToUnicode dice que es una letra', () => {
    const toUnicode = `
1 begincodespacerange <00> <FF> endcodespacerange
1 beginbfchar
<20> <00E4>
endbfchar
`;
    expect(showSimple(simpleFont({ toUnicode }), text('( )')).drawn).toEqual([true]);
  });

  test('no dibuja un espacio, un salto de línea, un ancho nulo ni /.notdef', () => {
    expect(showSimple(simpleFont(), text('( \\n)')).drawn).toEqual([false, false]);
    expect(showSimple(simpleFont({ widths: { 66: 0 } }), text('(B)')).drawn).toEqual([false]);
    expect(showSimple(simpleFont({ omitWidths: true }), text('(B)')).drawn).toEqual([false]);
    const named = simpleFont({ encoding: '<< /Differences [66 /.notdef] >>' });
    expect(showSimple(named, text('(B)')).drawn).toEqual([false]);
  });
});

describe('glifo 0 de una fuente compuesta', () => {
  test('dibuja el que elige el /CIDToGIDMap del fichero', () => {
    const cidToGidMap = Uint8Array.of(0, 0, 0, 0, 0, 1);
    expect(composite({ cidToGidMap }, '<000100020000>')).toEqual([true, true, true]);
  });

  test('no dibuja un CID que el /CIDToGIDMap no alcanza', () => {
    expect(composite({ cidToGidMap: Uint8Array.of(0, 0) }, '<0005>')).toEqual([false]);
  });

  test('en una CFF CID-keyed dibuja el CID 0 y no uno que falta en el charset', () => {
    const bytes = buildCidCff({
      glyphs: [TRIANGLE, SQUARE],
      cids: [0, 1],
      fdSelect: [0, 0],
      fontDicts: [{ defaultWidthX: 500 }],
    });
    const descendant = {
      subtype: 'CIDFontType0' as const,
      program: { entry: 'FontFile3' as const, bytes },
    };
    expect(composite(descendant, '<000000010007>')).toEqual([true, true, false]);
  });

  test('no dibuja el glifo 0 cuando /ToUnicode dice que el código es un espacio', () => {
    const shown = showType0(
      {
        encoding: 'Identity-H',
        descendant: {
          subtype: 'CIDFontType2',
          program: { entry: 'FontFile2', bytes: PROGRAM },
        },
        toUnicode: `
1 begincodespacerange <0000> <FFFF> endcodespacerange
1 beginbfchar
<0000> <0020>
endbfchar
`,
      },
      text('<0000>'),
    );
    expect(shown.drawn).toEqual([false]);
  });

  test('un glifo 0 vacío sigue sin dibujar nada', () => {
    const empty = buildCidCff({
      glyphs: [cffProgram([cffOp(14)])],
      cids: [0],
      fdSelect: [0],
      fontDicts: [{}],
    });
    expect(
      composite(
        { subtype: 'CIDFontType0', program: { entry: 'FontFile3', bytes: empty } },
        '<0000>',
      ),
    ).toEqual([false]);
  });
});
