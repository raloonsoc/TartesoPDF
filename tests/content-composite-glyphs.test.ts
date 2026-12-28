import { describe, expect, test } from 'bun:test';
import { CompositeGlyphs } from '../src/content/composite-glyphs.ts';
import { parseFontProgram } from '../src/fonts/font-program.ts';
import { buildCff, cffOp, cffProgram } from './cff-builder.ts';
import { EMPTY_GLYPH, SQUARE_GLYPH } from './text-fixtures.ts';
import { buildTrueTypeFont } from './truetype-builder.ts';

const GLYPHS = 600;
const width = (glyph: number) => 300 + (glyph % 400);
const CODE_BASE = 0x1000;
const advances = Array.from({ length: GLYPHS }, (_, glyph) => width(glyph));

function program(withMetrics: boolean, shift: number) {
  return parseFontProgram(
    buildTrueTypeFont({
      glyphs: advances.map((_, glyph) => (glyph === 0 ? EMPTY_GLYPH : SQUARE_GLYPH)),
      advances,
      container: 'otto',
      omitTables: withMetrics ? ['glyf', 'loca'] : ['glyf', 'loca', 'hmtx', 'hhea'],
      cmaps: [
        {
          platform: 3,
          encoding: 1,
          format: 4,
          mappings: advances
            .slice(1, GLYPHS - shift)
            .map((_, index) => [CODE_BASE + index + 1, index + 1 + shift] as const),
        },
      ],
      tableOverrides: {
        'CFF ': buildCff({
          glyphs: advances.map((_, glyph) => ({
            name: glyph === 0 ? '.notdef' : `glyph${glyph}`,
            charstring: cffProgram([width(glyph), cffOp(14)]),
          })),
        }),
      },
    }),
  );
}

function select(withMetrics: boolean, shift: number) {
  let interpreted = 0;
  const glyphs = new CompositeGlyphs({
    cidToGidMap: { glyphForCid: (cid) => cid, remaps: () => false },
    texts: { mappedText: (code) => String.fromCodePoint(CODE_BASE + code) },
    metrics: {
      horizontalWidth: (cid) => width(cid + shift) / 1000,
      declaresWidth: () => true,
      verticalMetrics: () => {},
    },
    cidFor: (code) => code,
    advance: (_, glyph) => {
      interpreted++;
      return width(glyph) / 1000;
    },
  });
  return { glyphs, program: program(withMetrics, shift), interpreted: () => interpreted };
}

describe('sondeo de una OpenType CFF sin CID propios', () => {
  test('con hmtx no interpreta ningún contorno para decidir', () => {
    const { glyphs, program: parsed, interpreted } = select(true, 100);
    expect(glyphs.glyphFor(parsed, 7, 2)).toBe(107);
    expect(interpreted()).toBe(0);
  });

  test('sin hmtx para en cuanto la decisión está tomada', () => {
    for (const [shift, glyph] of [
      [100, 107],
      [0, 7],
    ] as const) {
      const { glyphs, program: parsed, interpreted } = select(false, shift);
      expect(glyphs.glyphFor(parsed, 7, 2)).toBe(glyph);
      expect(interpreted()).toBeLessThanOrEqual(64);
    }
  });
});
