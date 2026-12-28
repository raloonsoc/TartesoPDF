import { describe, expect, test } from 'bun:test';
import { createRecordingTarget } from './content-fixtures.ts';
import { text } from './damaged-font-fixtures.ts';
import { buildTextPdf, interpretTextPdf, SQUARE_GLYPH } from './text-fixtures.ts';
import type { TestGlyph } from './truetype-builder.ts';

const TRIANGLE_GLYPH: TestGlyph = {
  kind: 'simple',
  contours: [
    [
      { x: 0, y: 0, onCurve: true },
      { x: 500, y: 0, onCurve: true },
      { x: 250, y: 500, onCurve: true },
    ],
  ],
};

function toUnicode(codePoint: string): string {
  return `
1 begincodespacerange <00> <FF> endcodespacerange
1 beginbfchar
<41> <${codePoint}>
endbfchar
`;
}

function corners(options: { name: string; toUnicode?: string }): number | undefined {
  const recording = createRecordingTarget();
  const bytes = buildTextPdf({
    fonts: [
      {
        subtype: 'TrueType',
        glyphs: [SQUARE_GLYPH, SQUARE_GLYPH, TRIANGLE_GLYPH],
        cmaps: [
          { platform: 1, encoding: 0, format: 0, mappings: [[0x41, 1]] },
          { platform: 3, encoding: 1, format: 4, mappings: [[0x5f00, 2]] },
        ],
        encoding: `<< /Differences [65 /${options.name}] >>`,
        ...(options.toUnicode === undefined ? {} : { toUnicode: options.toUnicode }),
      },
    ],
    content: text('(A)'),
  });
  interpretTextPdf(bytes, recording.target);
  const outline = recording.runs[0]?.font.outline(65, 1);
  return outline === undefined ? undefined : outline.points.length / 2;
}

describe('nombres de glifo con el índice en la fuente TrueType', () => {
  test('siguen el índice cuando /ToUnicode y el cmap Unicode dan el mismo glifo', () => {
    expect(corners({ name: 'g2', toUnicode: toUnicode('5F00') })).toBe(3);
  });

  test('sin ese acuerdo manda el cmap de la fuente', () => {
    expect(corners({ name: 'g2' })).toBe(4);
    expect(corners({ name: 'g2', toUnicode: toUnicode('0041') })).toBe(4);
    expect(corners({ name: 'g2', toUnicode: toUnicode('5F000041') })).toBe(4);
    expect(corners({ name: 'g7', toUnicode: toUnicode('5F00') })).toBe(4);
    expect(corners({ name: 'glyph2', toUnicode: toUnicode('5F00') })).toBe(4);
  });
});
