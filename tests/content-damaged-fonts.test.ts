import { describe, expect, test } from 'bun:test';
import { buildCff, wrapOtto } from './cff-builder.ts';
import {
  EMPTY,
  SQUARE,
  TO_UNICODE,
  TYPE0_TO_UNICODE,
  cff,
  showSimple,
  showType0,
  text,
} from './damaged-font-fixtures.ts';
import { EMPTY_GLYPH, SQUARE_GLYPH } from './text-fixtures.ts';
import { buildTrueTypeFont } from './truetype-builder.ts';

describe('programas de fuente mal declarados', () => {
  test('dibuja un OpenType CFF declarado como TrueType', () => {
    const shown = showSimple(
      { programBytes: wrapOtto(cff()), encoding: '/WinAnsiEncoding', toUnicode: TO_UNICODE },
      text('(AC)'),
    );
    expect(shown.drawn).toEqual([true, true]);
    expect(shown.text).toBe('AC');
    expect(shown.problems).toEqual([]);
  });

  test('dibuja un CFF suelto declarado como TrueType y recupera sus nombres', () => {
    const shown = showSimple({ programBytes: cff() }, text('(AC)'));
    expect(shown.drawn).toEqual([true, true]);
    expect(shown.text).toBe('AC');
  });

  test('dibuja un TrueType declarado como CFF', () => {
    const program = buildTrueTypeFont({ glyphs: [EMPTY_GLYPH, SQUARE_GLYPH] });
    const shown = showSimple(
      { subtype: 'Type1', programEntry: 'FontFile3', programBytes: program, flags: 4 },
      text('<01>'),
    );
    expect(shown.drawn).toEqual([true]);
    expect(shown.problems).toEqual([]);
  });

  test('usa el cmap de un OpenType cuyo CFF no tiene nombres reconocibles', () => {
    const program = buildTrueTypeFont({
      glyphs: [EMPTY_GLYPH, SQUARE_GLYPH],
      cmaps: [{ platform: 3, encoding: 1, format: 4, mappings: [[0x41, 1]] }],
      container: 'otto',
      omitTables: ['glyf', 'loca'],
      tableOverrides: {
        'CFF ': buildCff({
          glyphs: [
            { name: '.notdef', charstring: EMPTY },
            { name: 'glyph00001', charstring: SQUARE },
          ],
        }),
      },
    });
    const shown = showSimple({ programBytes: program, encoding: '/WinAnsiEncoding' }, text('(A)'));
    expect(shown.drawn).toEqual([true]);
    expect(shown.problems).toEqual([]);
    expect(showSimple({ programBytes: program }, text('(A)')).text).toBe('A');
  });

  test('dibuja un OpenType CFF en una CIDFontType2 según su /CIDToGIDMap', () => {
    const shown = showType0(
      {
        encoding: 'Identity-H',
        descendant: {
          program: { entry: 'FontFile2', bytes: wrapOtto(cff()) },
          cidToGidMap: Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1),
        },
        toUnicode: TYPE0_TO_UNICODE,
      },
      text('<0007>'),
    );
    expect(shown.drawn).toEqual([true]);
    expect(shown.problems).toEqual([]);
  });

  test('dibuja un CFF no CID en una CIDFontType0', () => {
    const shown = showType0(
      {
        encoding: 'Identity-H',
        descendant: {
          subtype: 'CIDFontType0',
          program: { entry: 'FontFile3', bytes: cff(), subtype: 'CIDFontType0C' },
        },
      },
      text('<0001>'),
    );
    expect(shown.drawn).toEqual([true]);
  });

  test('dibuja un TrueType en una CIDFontType0', () => {
    const shown = showType0(
      {
        encoding: 'Identity-H',
        descendant: {
          subtype: 'CIDFontType0',
          program: {
            entry: 'FontFile3',
            bytes: buildTrueTypeFont({ glyphs: [EMPTY_GLYPH, SQUARE_GLYPH] }),
          },
        },
      },
      text('<0001>'),
    );
    expect(shown.drawn).toEqual([true]);
  });
});

describe('loca sin contornos accesibles', () => {
  test.each([0, 4])('una loca de %i bytes usa la sustitución y avisa', (length) => {
    const program = buildTrueTypeFont({
      glyphs: [EMPTY_GLYPH, SQUARE_GLYPH, SQUARE_GLYPH],
      tableOverrides: { loca: new Uint8Array(length) },
    });
    const shown = showSimple(
      { name: 'Arial', programBytes: program, encoding: '/WinAnsiEncoding' },
      text('(AC)'),
    );
    expect(shown.drawn).toEqual([true, true]);
    expect(shown.problems).toHaveLength(1);
    expect(shown.problems[0]).toContain('sustituta');
  });

  test('un glifo usado sin entrada en loca es ilegible y avisa', () => {
    const program = buildTrueTypeFont({
      glyphs: [EMPTY_GLYPH, SQUARE_GLYPH, SQUARE_GLYPH, SQUARE_GLYPH],
      cmaps: [
        {
          platform: 3,
          encoding: 1,
          format: 4,
          mappings: [
            [0x41, 1],
            [0x43, 3],
          ],
        },
      ],
      locaOffsets: [0, 0, 24, 48, 72],
      maxpNumGlyphs: 4,
      tableLengthOverrides: { loca: 6 },
    });
    const shown = showSimple({ programBytes: program, encoding: '/WinAnsiEncoding' }, text('(AC)'));
    expect(shown.drawn).toEqual([true, false]);
    expect(shown.problems).toHaveLength(1);
    expect(shown.problems[0]).toContain('glifos ilegibles');
  });
});

describe('programas irrecuperables', () => {
  const garbage = new TextEncoder().encode('esto no es una fuente');

  test('usa la sustitución estándar y avisa', () => {
    const shown = showSimple(
      {
        name: 'ABCDEF+Arial',
        programBytes: garbage,
        encoding: '/WinAnsiEncoding',
        omitWidths: true,
      },
      text('(AC)'),
    );
    expect(shown.drawn).toEqual([true, true]);
    expect(shown.text).toBe('AC');
    expect(shown.offsets[1]).toBeGreaterThan(0);
    expect(shown.problems).toHaveLength(1);
    expect(shown.problems[0]).toContain('sustituta');
  });

  test('sustituye también una fuente compuesta con /ToUnicode', () => {
    const shown = showType0(
      {
        name: 'Arial',
        encoding: 'Identity-H',
        descendant: { program: { entry: 'FontFile2', bytes: garbage } },
        toUnicode: TYPE0_TO_UNICODE,
      },
      text('<0001>'),
    );
    expect(shown.drawn).toEqual([true]);
    expect(shown.problems[0]).toContain('sustituta');
  });

  test('no anuncia una sustituta que no puede usar en una fuente compuesta', () => {
    const shown = showType0(
      {
        name: 'Arial',
        encoding: 'Identity-H',
        descendant: { program: { entry: 'FontFile2', bytes: garbage } },
      },
      text('<0001>'),
    );
    expect(shown.drawn).toEqual([false]);
    expect(shown.problems).toHaveLength(1);
    expect(shown.problems[0]).not.toContain('sustituta');
  });

  test('una simbólica sin codificación ni /ToUnicode no se sustituye y avisa', () => {
    const shown = showSimple(
      { name: 'Rarísima', flags: 4, encoding: null, programBytes: garbage },
      text('(AC)'),
    );
    expect(shown.drawn).toEqual([false, false]);
    expect(shown.problems).toHaveLength(1);
  });

  test('con un nombre desconocido se sustituye, conserva el texto y avisa', () => {
    const shown = showSimple(
      { name: 'Rarísima', flags: 32, programBytes: garbage, toUnicode: TO_UNICODE },
      text('(AC)'),
    );
    expect(shown.drawn).toEqual([true, true]);
    expect(shown.text).toBe('AC');
    expect(shown.problems).toHaveLength(1);
  });
});
