import { describe, expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { createRecordingTarget } from './content-fixtures.ts';
import { text } from './damaged-font-fixtures.ts';
import { buildTextPdf, interpretTextPdf, SQUARE_GLYPH } from './text-fixtures.ts';
import { buildTrueTypeFont } from './truetype-builder.ts';
import { buildType0Pdf } from './type0-fixtures.ts';

const PROGRAM = buildTrueTypeFont({
  glyphs: [SQUARE_GLYPH, SQUARE_GLYPH],
  cmaps: [{ platform: 3, encoding: 1, format: 4, mappings: [[0x41, 1]] }],
});

function withWrongChecksum(bytes: Uint8Array): Uint8Array {
  const deflated = new Uint8Array(deflateSync(bytes));
  deflated[deflated.length - 1] = (deflated.at(-1) ?? 0) ^ 0xff;
  return deflated;
}

function shown(data: Uint8Array, length1: number) {
  const recording = createRecordingTarget();
  const bytes = buildTextPdf({
    fonts: [
      {
        subtype: 'TrueType',
        programEntry: 'FontFile2',
        programBytes: data,
        programDictionary: `/Filter /FlateDecode /Length1 ${length1}`,
      },
    ],
    content: text('(A)'),
  });
  const { report } = interpretTextPdf(bytes, recording.target);
  const run = recording.runs[0];
  return { outline: run?.font.outline(65, 1), problems: report.problems };
}

describe('programa TrueType con el Flate dañado', () => {
  test('se usa cuando lo recuperado mide lo que declara /Length1', () => {
    const result = shown(withWrongChecksum(PROGRAM), PROGRAM.length);
    expect(result.outline?.points).toHaveLength(8);
    expect(result.problems.length).toBeGreaterThan(0);
  });

  test('se rechaza cuando falta una parte', () => {
    const result = shown(withWrongChecksum(PROGRAM), PROGRAM.length + 1);
    expect(result.outline?.points).not.toHaveLength(8);
    expect(result.problems.join()).toContain('Flate');
  });
});

describe('/ToUnicode con el Flate dañado', () => {
  const complete = `
1 begincodespacerange <00> <FF> endcodespacerange
1 beginbfchar
<41> <005A>
endbfchar
endcmap
`;

  function unicode(cmap: string): string | undefined {
    const recording = createRecordingTarget();
    const bytes = buildTextPdf({
      fonts: [
        {
          subtype: 'TrueType',
          programBytes: PROGRAM,
          toUnicode: {
            dictionary: '/Filter /FlateDecode',
            data: withWrongChecksum(new TextEncoder().encode(cmap)),
          },
        },
      ],
      content: text('(A)'),
    });
    interpretTextPdf(bytes, recording.target);
    return recording.runs[0]?.font.unicode(65, 1);
  }

  test('se usa cuando lo recuperado llega hasta endcmap', () => {
    expect(unicode(complete)).toBe('Z');
  });

  test('se rechaza cuando no llega', () => {
    expect(unicode(complete.replace('endcmap', ''))).not.toBe('Z');
  });

  test('un endcmap dentro de un comentario no prueba nada', () => {
    expect(unicode(complete.replace('endcmap', '% endcmap'))).not.toBe('Z');
  });

  test('un resto ilegible rechaza el CMap sin colgarse', () => {
    for (const tail of ['<', '(', ')', '>']) {
      expect(unicode(`${complete.replace('endcmap', '')}${tail}`)).not.toBe('Z');
      expect(unicode(`${complete}${tail}`)).not.toBe('Z');
    }
  });

  test('un endcmap dentro de un procedimiento no cierra el CMap', () => {
    for (const cmap of ['{ endcmap }', '{ { } endcmap }', '{ endcmap', '} endcmap']) {
      expect(unicode(complete.replace('endcmap', cmap))).not.toBe('Z');
    }
    expect(unicode(complete.replace('endcmap', '{ } endcmap'))).toBe('Z');
  });

  test('una fuente compuesta lo trata igual y las dos avisan del daño', () => {
    const composite = complete.replace('<00> <FF>', '<0000> <FFFF>').replace('<41>', '<0001>');
    function shown(cmap: string) {
      const recording = createRecordingTarget();
      const bytes = buildType0Pdf({
        fonts: [
          {
            encoding: 'Identity-H',
            toUnicode: {
              dictionary: '/Filter /FlateDecode',
              data: withWrongChecksum(new TextEncoder().encode(cmap)),
            },
            descendant: {
              subtype: 'CIDFontType2',
              program: { entry: 'FontFile2', bytes: PROGRAM },
            },
          },
        ],
        content: text('<0001>'),
      });
      const { report } = interpretTextPdf(bytes, recording.target);
      const unicode = recording.runs[0]?.font.unicode(1, 2);
      return { unicode, problems: report.problems.join() };
    }
    expect(shown(composite).unicode).toBe('Z');
    expect(shown(composite).problems).toContain('/ToUnicode');
    expect(shown(composite.replace('endcmap', '')).unicode).toBeUndefined();
    const simple = createRecordingTarget();
    const bytes = buildTextPdf({
      fonts: [
        {
          subtype: 'TrueType',
          programBytes: PROGRAM,
          toUnicode: {
            dictionary: '/Filter /FlateDecode',
            data: withWrongChecksum(new TextEncoder().encode(complete)),
          },
        },
      ],
      content: text('(A)'),
    });
    const { report } = interpretTextPdf(bytes, simple.target);
    expect(simple.runs[0]?.font.unicode(65, 1)).toBe('Z');
    expect(report.problems.join()).toContain('/ToUnicode');
  });
});
