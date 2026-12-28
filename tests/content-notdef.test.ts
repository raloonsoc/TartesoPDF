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
  const named = { encoding: '/WinAnsiEncoding' };
  const mapped = (code: string, target: string) => `
1 begincodespacerange <00> <FF> endcodespacerange
1 beginbfchar
<${code}> <${target}>
endbfchar
`;

  test('dibuja una letra con ancho que la fuente no asigna a otro glifo', () => {
    const shown = showSimple(simpleFont(named), text('(AB)'));
    expect(shown.drawn).toEqual([true, true]);
    expect(shown.text).toBe('AB');
  });

  test('dibuja un código de espacio cuando /ToUnicode dice que es una letra', () => {
    const shown = showSimple(simpleFont({ toUnicode: mapped('20', '00E4') }), text('( )'));
    expect(shown.drawn).toEqual([true]);
    expect(shown.text).toBe('ä');
  });

  test('no dibuja los espacios ni los controles según la codificación efectiva', () => {
    const differences = simpleFont({ encoding: '<< /Differences [66 /space] >>' });
    expect(showSimple(differences, text('(B)')).drawn).toEqual([false]);
    const macRoman = simpleFont({ encoding: '/MacRomanEncoding' });
    expect(showSimple(macRoman, text('<CA>')).drawn).toEqual([false]);
    expect(showSimple(simpleFont(named), text('( \\n)')).drawn).toEqual([false, false]);
    expect(showSimple(macRoman, text('<0001>')).drawn).toEqual([false, false]);
    expect(showSimple(simpleFont(), text('<0001>')).drawn).toEqual([false, false]);
    const control = simpleFont({ ...named, toUnicode: mapped('42', '0001') });
    expect(showSimple(control, text('(B)')).drawn).toEqual([false]);
  });

  test('ante la duda deja el hueco', () => {
    expect(showSimple(simpleFont(), text('(B)')).drawn).toEqual([false]);
    const unknown = simpleFont({ encoding: '<< /Differences [66 /g77] >>' });
    expect(showSimple(unknown, text('(B)')).drawn).toEqual([false]);
  });

  test('no dibuja un ancho nulo ni /.notdef', () => {
    const narrow = simpleFont({ ...named, widths: { 66: 0 } });
    expect(showSimple(narrow, text('(B)')).drawn).toEqual([false]);
    const absent = simpleFont({ ...named, omitWidths: true });
    expect(showSimple(absent, text('(B)')).drawn).toEqual([false]);
    const notdef = simpleFont({ encoding: '<< /Differences [66 /.notdef] >>' });
    expect(showSimple(notdef, text('(B)')).drawn).toEqual([false]);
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

describe('código que el CMap no asigna', () => {
  const cmap = `
1 begincodespacerange <00> <FF> endcodespacerange
1 begincidchar
<41> 1
endcidchar
`;

  test('no dibuja el glifo 0', () => {
    const shown = showType0(
      {
        encoding: { data: cmap },
        descendant: { subtype: 'CIDFontType2', program: { entry: 'FontFile2', bytes: PROGRAM } },
      },
      text('<4142>'),
    );
    expect(shown.drawn).toEqual([true, false]);
  });
});
