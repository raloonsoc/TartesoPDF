import { describe, expect, test } from 'bun:test';
import { buildCff, buildCidCff } from './cff-builder.ts';
import { createRecordingTarget } from './content-fixtures.ts';
import {
  BROKEN,
  EMPTY,
  SQUARE,
  TO_UNICODE,
  TRIANGLE,
  UNREADABLE,
  breakCharsetOffset,
  cff,
  namedCff,
  showSimple,
  showType0,
  text,
  withoutWidths,
} from './damaged-font-fixtures.ts';
import { buildTextPdf, EMPTY_GLYPH, interpretTextPdf, SQUARE_GLYPH } from './text-fixtures.ts';
import { buildTrueTypeFont } from './truetype-builder.ts';

describe('glifos rotos', () => {
  test('cuestan solo ese glifo y avisan una vez por fuente', () => {
    const shown = showSimple(
      {
        subtype: 'Type1',
        programEntry: 'FontFile3',
        programBytes: cff(),
        encoding: '/WinAnsiEncoding',
        widths: { 65: 600, 66: 700, 67: 800 },
        toUnicode: TO_UNICODE,
      },
      `${text('(ABCBB)')} ${text('(BC)')}`,
    );
    expect(shown.drawn).toEqual([true, false, true, false, false, false, true]);
    expect(shown.text).toBe('ABCBBBC');
    expect(shown.offsets.slice(0, 4)).toEqual([0, 6, 13, 21]);
    expect(shown.problems).toHaveLength(1);
    expect(shown.problems[0]).toContain('glifos ilegibles');
  });

  test('varios glifos rotos de una fuente compuesta dan un solo aviso', () => {
    const shown = showType0(
      {
        encoding: 'Identity-H',
        descendant: {
          subtype: 'CIDFontType0',
          program: {
            entry: 'FontFile3',
            bytes: buildCidCff({
              glyphs: [EMPTY, BROKEN, BROKEN, SQUARE],
              cids: [0, 1, 2, 3],
              fdSelect: [0, 0, 0, 0],
              fontDicts: [{ defaultWidthX: 500 }],
            }),
          },
        },
      },
      text('<0001000200030001>'),
    );
    expect(shown.drawn).toEqual([false, false, true, false]);
    expect(shown.problems).toHaveLength(1);
  });
});

describe('avance de un glifo ilegible', () => {
  test('usa el ancho del charstring cuando llegó a leerse', () => {
    const shown = showSimple(withoutWidths(namedCff(BROKEN)), text('(ABC)'));
    expect(shown.drawn).toEqual([true, false, true]);
    expect(shown.offsets).toEqual([0, 5, 10]);
  });

  test('usa /MissingWidth cuando no hay ningún ancho', () => {
    const shown = showSimple(withoutWidths(namedCff(UNREADABLE)), text('(ABC)'));
    expect(shown.offsets).toEqual([0, 5, 11.5]);
  });

  test('usa hmtx en un OpenType CFF', () => {
    const program = buildTrueTypeFont({
      glyphs: [EMPTY_GLYPH, SQUARE_GLYPH, SQUARE_GLYPH, SQUARE_GLYPH],
      advances: [500, 500, 700, 500],
      container: 'otto',
      omitTables: ['glyf', 'loca'],
      tableOverrides: { 'CFF ': namedCff(UNREADABLE) },
    });
    const shown = showSimple(withoutWidths(program), text('(ABC)'));
    expect(shown.offsets).toEqual([0, 5, 12]);
  });
});

describe('charset recuperado', () => {
  const glyphs = Array.from({ length: 36 }, (_, glyph) => ({
    name: glyph === 0 ? '.notdef' : `glyph${String(glyph).padStart(5, '0')}`,
    charstring: glyph === 1 ? SQUARE : glyph === 34 ? TRIANGLE : EMPTY,
  }));

  test('el cmap manda sobre los nombres inventados', () => {
    const program = buildTrueTypeFont({
      glyphs: [EMPTY_GLYPH, SQUARE_GLYPH],
      cmaps: [{ platform: 3, encoding: 1, format: 4, mappings: [[0x41, 1]] }],
      container: 'otto',
      omitTables: ['glyf', 'loca'],
      tableOverrides: { 'CFF ': breakCharsetOffset(buildCff({ glyphs })) },
    });
    const recording = createRecordingTarget();
    const bytes = buildTextPdf({ fonts: [{ programBytes: program }], content: text('(A)') });
    interpretTextPdf(bytes, recording.target);
    const run = recording.runs[0];
    expect(run?.font.outline(65, 1)?.points).toHaveLength(8);
    expect(run?.font.unicode(65, 1)).toBe('A');
  });
});

describe('un aviso por fuente', () => {
  test('el daño de un INDEX y sus glifos ilegibles dan un solo aviso', () => {
    const bytes = namedCff(SQUARE);
    const entry = 1 + EMPTY.length;
    const start = bytes.findIndex(
      (byte, index) =>
        byte === 1 && bytes[index + 1] === entry && bytes[index + 2] === entry + SQUARE.length,
    );
    bytes[start + 2] = 250;
    bytes[start + 3] = 251;
    const shown = showSimple(withoutWidths(bytes), text('(ABC)'));
    expect(shown.drawn).toContain(false);
    expect(shown.problems).toHaveLength(1);
  });
});

describe('avance y orden de consulta', () => {
  test('no depende de haber pedido antes el contorno', () => {
    const recording = createRecordingTarget();
    const bytes = buildTextPdf({
      fonts: [withoutWidths(namedCff(UNREADABLE))],
      content: text('(A)'),
    });
    interpretTextPdf(bytes, recording.target);
    const font = recording.runs[0]?.font;
    expect(font?.outline(65, 1)).toBeDefined();
    const broken = buildTrueTypeFont({
      glyphs: [EMPTY_GLYPH, SQUARE_GLYPH, SQUARE_GLYPH, SQUARE_GLYPH],
      advances: [500, 500, 700, 500],
      container: 'otto',
      omitTables: ['glyf', 'loca'],
      tableOverrides: { 'CFF ': namedCff(UNREADABLE) },
    });
    const second = createRecordingTarget();
    const other = buildTextPdf({ fonts: [withoutWidths(broken)], content: text('(A)') });
    interpretTextPdf(other, second.target);
    const hinted = second.runs[0]?.font;
    expect(hinted?.outline(66, 1)).toBeUndefined();
    expect(hinted?.advance(66, 1)).toBe(0.7);
  });

  test('respeta un avance cero de hmtx', () => {
    const program = buildTrueTypeFont({
      glyphs: [EMPTY_GLYPH, SQUARE_GLYPH, SQUARE_GLYPH, SQUARE_GLYPH],
      advances: [500, 500, 0, 500],
      container: 'otto',
      omitTables: ['glyf', 'loca'],
      tableOverrides: { 'CFF ': namedCff(UNREADABLE) },
    });
    const shown = showSimple(withoutWidths(program), text('(ABC)'));
    expect(shown.offsets).toEqual([0, 5, 5]);
  });
});

describe('códigos sin nombre útil', () => {
  test('se buscan en el cmap y conservan su texto', () => {
    const program = buildTrueTypeFont({
      glyphs: [EMPTY_GLYPH, SQUARE_GLYPH],
      cmaps: [{ platform: 3, encoding: 1, format: 4, mappings: [[0xe9, 1]] }],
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
    const shown = showSimple({ programBytes: program, flags: 32 }, text('<E9>'));
    expect(shown.drawn).toEqual([true]);
    expect(shown.text).toBe('é');
  });

  test('en un TrueType el texto sigue al glifo elegido por el cmap', () => {
    const program = buildTrueTypeFont({
      glyphs: [EMPTY_GLYPH, SQUARE_GLYPH],
      cmaps: [{ platform: 3, encoding: 1, format: 4, mappings: [[0xe9, 1]] }],
    });
    const shown = showSimple({ programBytes: program, flags: 32 }, text('<E9>'));
    expect(shown.drawn).toEqual([true]);
    expect(shown.text).toBe('é');
  });
});
