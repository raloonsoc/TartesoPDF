import { describe, expect, test } from 'bun:test';
import { parseFontProgram } from '../src/fonts/font-program.ts';
import { parseCff } from '../src/fonts/cff.ts';
import { FontError } from '../src/fonts/font-error.ts';
import { type Outline, PathVerb } from '../src/fonts/outline.ts';
import { buildCidCff, cffOp, cffProgram, wrapOtto } from './cff-builder.ts';

const EMPTY = cffProgram([cffOp(14)]);
const CALL_LOCAL_SUBR = cffProgram([0, 0, cffOp(21), -107, cffOp(10), cffOp(14)]);
const SQUARE_SUBR = cffProgram([500, 0, cffOp(5), 0, 500, cffOp(5), -500, 0, cffOp(5), cffOp(11)]);
const TRIANGLE_SUBR = cffProgram([500, 0, cffOp(5), -250, 500, cffOp(5), cffOp(11)]);

function values(outline: Outline): { verbs: number[]; points: number[] } {
  return { verbs: [...outline.verbs], points: [...outline.points] };
}

function cidCff(
  options: { readonly charsetFormat?: 0 | 1 | 2; readonly fdSelectFormat?: 0 | 3 } = {},
) {
  return buildCidCff({
    glyphs: [EMPTY, CALL_LOCAL_SUBR, CALL_LOCAL_SUBR, EMPTY],
    cids: options.charsetFormat === undefined ? [0, 5, 9, 12] : [0, 5, 6, 7],
    fdSelect: [0, 0, 1, 1],
    fontDicts: [
      { localSubrs: [SQUARE_SUBR], defaultWidthX: 400, nominalWidthX: 0 },
      { localSubrs: [TRIANGLE_SUBR], defaultWidthX: 600, nominalWidthX: 300 },
    ],
    ...(options.charsetFormat !== undefined ? { charsetFormat: options.charsetFormat } : {}),
    ...(options.fdSelectFormat !== undefined ? { fdSelectFormat: options.fdSelectFormat } : {}),
  });
}

describe('CFF CID-keyed con ROS, FDArray, FDSelect y Subrs locales', () => {
  test('mapea CIDs por charset y elige los Subrs locales de cada Font DICT', () => {
    const font = parseCff(cidCff());
    expect(font.isCidKeyed).toBe(true);
    expect(font.glyphCount).toBe(4);
    expect(font.glyphForName('A')).toBeUndefined();
    expect(font.glyphForEncodingCode(65)).toBe(0);
    expect(font.glyphForCid(0)).toBe(0);
    expect(font.glyphForCid(5)).toBe(1);
    expect(font.glyphForCid(9)).toBe(2);
    expect(font.glyphForCid(12)).toBe(3);
    expect(font.glyphForCid(6)).toBeUndefined();
    expect(font.advanceWidth(1)).toBe(400);
    expect(font.advanceWidth(2)).toBe(600);
    expect(values(font.outline(1))).toEqual({
      verbs: [PathVerb.move, PathVerb.line, PathVerb.line, PathVerb.line, PathVerb.close],
      points: [0, 0, 500, 0, 500, 500, 0, 500],
    });
    expect(values(font.outline(2))).toEqual({
      verbs: [PathVerb.move, PathVerb.line, PathVerb.line, PathVerb.close],
      points: [0, 0, 500, 0, 250, 500],
    });
    expect(values(font.outline(99))).toEqual({ verbs: [], points: [] });
  });

  test('admite FDSelect formato 3 y charset formatos 1 y 2', () => {
    for (const charsetFormat of [0, 1, 2] as const) {
      for (const fdSelectFormat of [0, 3] as const) {
        const font = parseCff(cidCff({ charsetFormat, fdSelectFormat }));
        expect(font.glyphForCid(5)).toBe(1);
        expect(font.glyphForCid(6)).toBe(2);
        expect(font.glyphForCid(7)).toBe(3);
        expect(values(font.outline(1)).points).toEqual([0, 0, 500, 0, 500, 500, 0, 500]);
        expect(values(font.outline(2)).points).toEqual([0, 0, 500, 0, 250, 500]);
      }
    }
  });

  test('lee una CFF CID-keyed envuelta en un contenedor OpenType OTTO', () => {
    const program = parseFontProgram(wrapOtto(cidCff()));
    if (program.kind !== 'outline') throw new Error('Se esperaba una CFF');
    const { font } = program;
    expect(font.isCidKeyed).toBe(true);
    expect(font.glyphForCid(9)).toBe(2);
    expect(values(font.outline(2)).points).toEqual([0, 0, 500, 0, 250, 500]);
  });

  test('cada prefijo truncado de la CFF CID solo lanza FontError', () => {
    const bytes = cidCff({ fdSelectFormat: 3 });
    for (let length = 0; length < bytes.length; length++) {
      try {
        const font = parseCff(bytes.subarray(0, length));
        for (let glyph = 0; glyph < font.glyphCount; glyph++) font.outline(glyph);
      } catch (error) {
        expect(error).toBeInstanceOf(FontError);
      }
    }
    expect(parseCff(bytes).glyphForCid(9)).toBe(2);
  });

  test('un ciclo de Subrs locales en un Font DICT lanza FontError', () => {
    const selfRecursive = cffProgram([-107, cffOp(10), cffOp(11)]);
    const font = parseCff(
      buildCidCff({
        glyphs: [EMPTY, CALL_LOCAL_SUBR],
        cids: [0, 5],
        fdSelect: [0, 0],
        fontDicts: [{ localSubrs: [selfRecursive], defaultWidthX: 500 }],
      }),
    );
    expect(() => font.outline(1)).toThrow(FontError);
  });
});

describe('FontMatrix de una CFF CID-keyed', () => {
  const SIDE = cffProgram([0, 0, cffOp(21), 1000, 0, cffOp(5), cffOp(14)]);

  function emWidths(options: { top?: number; dicts: readonly (number | undefined)[] }): number[] {
    const font = parseCff(
      buildCidCff({
        glyphs: [EMPTY, SIDE, SIDE],
        cids: [0, 1, 2],
        fdSelect: [0, 0, options.dicts.length - 1],
        ...(options.top === undefined ? {} : { topMatrixScale: options.top }),
        fontDicts: options.dicts.map((matrixScale) => ({
          defaultWidthX: 1000,
          ...(matrixScale === undefined ? {} : { matrixScale }),
        })),
      }),
    );
    return [1, 2].flatMap((glyph) => [
      (font.outline(glyph).points[2] ?? 0) / font.unitsPerEm,
      font.advanceWidth(glyph) / font.unitsPerEm,
    ]);
  }

  test('sin matriz en el Top DICT manda la del Font DICT', () => {
    expect(emWidths({ dicts: [0.0005] })).toEqual([0.5, 0.5, 0.5, 0.5]);
  });

  test('cada Font DICT escala sus propios glifos', () => {
    expect(emWidths({ dicts: [0.001, 0.0005] })).toEqual([1, 1, 0.5, 0.5]);
  });

  test('una matriz identidad en el Top DICT se combina con la del Font DICT', () => {
    expect(emWidths({ top: 1, dicts: [0.0005] })).toEqual([0.5, 0.5, 0.5, 0.5]);
  });

  test('la misma matriz repetida en los dos diccionarios no se aplica dos veces', () => {
    expect(emWidths({ top: 0.001, dicts: [0.001] })).toEqual([1, 1, 1, 1]);
  });

  test('sin ninguna matriz la fuente tiene mil unidades por em', () => {
    expect(emWidths({ dicts: [undefined] })).toEqual([1, 1, 1, 1]);
  });
});

describe('FontMatrix completa', () => {
  const BOX = cffProgram([800, 0, 0, cffOp(21), 1000, 0, cffOp(5), 0, 1000, cffOp(5), cffOp(14)]);

  function box(options: { top?: readonly number[]; dict?: readonly number[] }) {
    const font = parseCff(
      buildCidCff({
        glyphs: [EMPTY, BOX],
        cids: [0, 1],
        fdSelect: [0, 0],
        ...(options.top === undefined ? {} : { topMatrixScale: options.top }),
        fontDicts: [options.dict === undefined ? {} : { matrixScale: options.dict }],
      }),
    );
    const em = (value: number) => Math.round((value / font.unitsPerEm) * 1000) / 1000;
    return { points: [...font.outline(1).points].map(em), advance: em(font.advanceWidth(1)) };
  }

  const narrow = { points: [0, 0, 0.5, 0, 0.5, 1], advance: 0.4 };

  test('cada eje lleva su escala, con la del Top DICT o sin ella', () => {
    const top = [0.001, 0, 0, 0.001, 0, 0];
    expect(box({ top, dict: [0.5, 0, 0, 1, 0, 0] })).toEqual(narrow);
    expect(box({ dict: [0.5, 0, 0, 1, 0, 0] })).toEqual(narrow);
    expect(box({ dict: [0.0005, 0, 0, 0.001, 0, 0] })).toEqual(narrow);
  });

  test('una matriz rechazada no altera los glifos de otro Font DICT', () => {
    const font = parseCff(
      buildCidCff({
        glyphs: [EMPTY, BOX],
        cids: [0, 1],
        fdSelect: [0, 1],
        fontDicts: [{ matrixScale: [0.04, 0, 0, 0.04, 1000, 0] }, { matrixScale: 0.001 }],
      }),
    );
    expect(font.unitsPerEm).toBe(1000);
    expect([...font.outline(1).points]).toEqual([0, 0, 1000, 0, 1000, 1000]);
    expect(font.advanceWidth(1)).toBe(800);
  });

  test('dos escalas muy distintas conservan las dos su tamaño', () => {
    const font = parseCff(
      buildCidCff({
        glyphs: [BOX, BOX],
        cids: [0, 1],
        fdSelect: [0, 1],
        fontDicts: [{ matrixScale: 0.04 }, { matrixScale: 0.001 }],
      }),
    );
    const em = (value: number) => value / font.unitsPerEm;
    expect(em(font.outline(1).points[2] ?? 0)).toBeCloseTo(1);
    expect(em(font.advanceWidth(1))).toBeCloseTo(0.8);
  });

  test('la inclinación y el desplazamiento del Font DICT se aplican', () => {
    const slanted = box({ dict: [0.001, 0, 0.0002, 0.001, 0.1, 0] });
    expect(slanted.points).toEqual([0.1, 0, 1.1, 0, 1.3, 1]);
    expect(slanted.advance).toBe(0.8);
  });
});
