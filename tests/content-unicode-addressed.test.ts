import { describe, expect, test } from 'bun:test';
import { createRecordingTarget } from './content-fixtures.ts';
import { text } from './damaged-font-fixtures.ts';
import { EMPTY_GLYPH, interpretTextPdf, SQUARE_GLYPH } from './text-fixtures.ts';
import { buildTrueTypeFont } from './truetype-builder.ts';
import { buildType0Pdf } from './type0-fixtures.ts';
import { buildCff, cffOp, cffProgram } from './cff-builder.ts';

const GLYPHS = 40;
const advances = Array.from({ length: GLYPHS }, (_, glyph) => 300 + glyph * 10);
const inked = (glyph: number) => glyph > 20;

function charstring(glyph: number): Uint8Array {
  const width = advances[glyph] ?? 0;
  if (!inked(glyph)) return cffProgram([width, cffOp(14)]);
  const side = glyph * 10;
  return cffProgram([width, 0, 0, cffOp(21), side, 0, cffOp(5), 0, side, cffOp(5), cffOp(14)]);
}

const PROGRAM = buildTrueTypeFont({
  glyphs: advances.map((_, glyph) => (glyph === 0 ? EMPTY_GLYPH : SQUARE_GLYPH)),
  advances,
  container: 'otto',
  omitTables: ['glyf', 'loca'],
  cmaps: [
    {
      platform: 3,
      encoding: 1,
      format: 4,
      mappings: Array.from({ length: 20 }, (_, index) => [0x41 + index, 21 + index] as const),
    },
  ],
  tableOverrides: {
    'CFF ': buildCff({
      glyphs: advances.map((_, glyph) => ({
        name: glyph === 0 ? '.notdef' : `glyph${glyph}`,
        charstring: charstring(glyph),
      })),
    }),
  },
});

const TO_UNICODE = `
1 begincodespacerange <0000> <FFFF> endcodespacerange
1 beginbfrange
<0001> <0014> <0041>
endbfrange
endcmap
`;

function drawn(widths: readonly number[]): boolean | undefined {
  const recording = createRecordingTarget();
  const bytes = buildType0Pdf({
    fonts: [
      {
        encoding: 'Identity-H',
        toUnicode: TO_UNICODE,
        descendant: {
          subtype: 'CIDFontType0',
          program: { entry: 'FontFile3', bytes: PROGRAM },
          cidFontExtra: `/W [1 [${widths.join(' ')}]]`,
        },
      },
    ],
    content: text('<0001>'),
  });
  interpretTextPdf(bytes, recording.target);
  return recording.runs[0]?.font.outline(1, 2) !== undefined;
}

describe('OpenType CFF sin CID propios', () => {
  test('usa el cmap Unicode cuando /W casa con esos glifos y no con el CID', () => {
    expect(drawn(advances.slice(21, 40).concat(500))).toBe(true);
  });

  test('toma el CID como glifo cuando /W no lo desmiente', () => {
    expect(drawn(advances.slice(1, 21))).toBe(false);
    expect(drawn(advances.slice(21, 29))).toBe(false);
  });
});

describe('un CID sin camino Unicode en una OpenType CFF direccionada por Unicode', () => {
  function shown(destination: string) {
    const recording = createRecordingTarget();
    const bytes = buildType0Pdf({
      fonts: [
        {
          encoding: 'Identity-H',
          toUnicode: TO_UNICODE.replace('endcmap', `1 beginbfchar <001E> ${destination} endbfchar`),
          descendant: {
            subtype: 'CIDFontType0',
            program: { entry: 'FontFile3', bytes: PROGRAM },
            cidFontExtra: `/W [1 [${advances.slice(21, 40).join(' ')}]]`,
          },
        },
      ],
      content: text('<001E>'),
    });
    interpretTextPdf(bytes, recording.target);
    const font = recording.runs[0]?.font;
    return { side: (font?.outline(30, 2)?.points[2] ?? 0) * 1000, unicode: font?.unicode(30, 2) };
  }

  test('usa el CID cuando el carácter no está en el cmap', () => {
    const result = shown('<4E00>');
    expect(result.side).toBeCloseTo(300);
    expect(result.unicode).toBe('一');
  });

  test('usa el CID cuando /ToUnicode da varios caracteres', () => {
    const result = shown('<00410042>');
    expect(result.side).toBeCloseTo(300);
    expect(result.unicode).toBe('AB');
  });
});
