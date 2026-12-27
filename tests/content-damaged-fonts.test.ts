import { describe, expect, test } from 'bun:test';
import type { GlyphRun } from '../src/content/draw-target.ts';
import { buildCff, buildCidCff, cffOp, cffProgram, wrapOtto } from './cff-builder.ts';
import { createRecordingTarget } from './content-fixtures.ts';
import {
  type EmbeddedFontSpec,
  EMPTY_GLYPH,
  interpretTextPdf,
  SQUARE_GLYPH,
  buildTextPdf,
} from './text-fixtures.ts';
import { buildTrueTypeFont } from './truetype-builder.ts';
import { buildType0Pdf, type Type0FontSpec } from './type0-fixtures.ts';

const EMPTY = cffProgram([cffOp(14)]);
const SQUARE = cffProgram([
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
const BROKEN = cffProgram([500, 0, 0, cffOp(21), 500, 0, cffOp(5)]);
const TO_UNICODE = `
1 begincodespacerange <00> <FF> endcodespacerange
3 beginbfchar
<41> <0041>
<42> <0042>
<43> <0043>
endbfchar
`;
const TYPE0_TO_UNICODE = `
1 begincodespacerange <0000> <FFFF> endcodespacerange
1 beginbfchar
<0001> <0041>
endbfchar
`;

function cff(): Uint8Array {
  return buildCff({
    glyphs: [
      { name: '.notdef', charstring: EMPTY },
      { name: 'A', charstring: SQUARE },
      { name: 'B', charstring: BROKEN },
      { name: 'C', charstring: SQUARE },
    ],
  });
}

type Shown = {
  readonly drawn: readonly boolean[];
  readonly text: string;
  readonly offsets: readonly number[];
  readonly problems: readonly string[];
};

function describeRuns(runs: readonly GlyphRun[], problems: () => readonly string[]): Shown {
  const drawn: boolean[] = [];
  const offsets: number[] = [];
  let text = '';
  for (const run of runs) {
    for (let index = 0; index < run.codes.length; index++) {
      const code = run.codes[index] ?? 0;
      const length = run.codeLengths[index] ?? 1;
      drawn.push(run.font.outline(code, length) !== undefined);
      text += run.font.unicode(code, length) ?? '?';
      offsets.push(run.offsets[index] ?? 0);
    }
  }
  return { drawn, text, offsets, problems: problems() };
}

function showSimple(font: EmbeddedFontSpec, content: string): Shown {
  const recording = createRecordingTarget();
  const bytes = buildTextPdf({ fonts: [font], content });
  const { report } = interpretTextPdf(bytes, recording.target);
  return describeRuns(recording.runs, () => report.problems);
}

function showType0(font: Type0FontSpec, content: string): Shown {
  const recording = createRecordingTarget();
  const bytes = buildType0Pdf({ fonts: [font], content });
  const { report } = interpretTextPdf(bytes, recording.target);
  return describeRuns(recording.runs, () => report.problems);
}

function text(codes: string): string {
  return `BT /F1 10 Tf ${codes} Tj ET`;
}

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

  test('sin sustitución posible conserva el texto y avisa', () => {
    const shown = showSimple(
      { name: 'Rarísima', flags: 32, programBytes: garbage, toUnicode: TO_UNICODE },
      text('(AC)'),
    );
    expect(shown.drawn).toEqual([false, false]);
    expect(shown.text).toBe('AC');
    expect(shown.problems).toHaveLength(1);
  });
});
