import { describe, expect, test } from 'bun:test';
import { parseFontProgram } from '../src/fonts/font-program.ts';
import { parseCff } from '../src/fonts/cff.ts';
import { parseDict } from '../src/fonts/cff-index.ts';
import { FontError } from '../src/fonts/font-error.ts';
import type { OutlineFont } from '../src/fonts/outline-font.ts';
import { type Outline, PathVerb } from '../src/fonts/outline.ts';
import { runType2Charstring } from '../src/fonts/type-2-charstring.ts';
import { buildCff, cffOp, cffProgram, wrapOtto } from './cff-builder.ts';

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
const TRIANGLE = cffProgram([600, 0, 0, cffOp(21), 500, 0, cffOp(5), 0, 500, cffOp(5), cffOp(14)]);

function values(outline: Outline): { verbs: number[]; points: number[] } {
  return { verbs: [...outline.verbs], points: [...outline.points] };
}

function type2(
  charstring: Uint8Array,
  options: {
    localSubrs?: readonly Uint8Array[];
    globalSubrs?: readonly Uint8Array[];
    defaultWidthX?: number;
    nominalWidthX?: number;
  } = {},
) {
  return runType2Charstring(charstring, {
    localSubrs: options.localSubrs ?? [],
    globalSubrs: options.globalSubrs ?? [],
    defaultWidthX: options.defaultWidthX ?? 0,
    nominalWidthX: options.nominalWidthX ?? 0,
  });
}

function expectOnlyFontErrors(bytes: Uint8Array): void {
  try {
    const font = parseCff(bytes);
    for (let glyph = 0; glyph < font.glyphCount; glyph++) font.outline(glyph);
  } catch (error) {
    expect(error).toBeInstanceOf(FontError);
  }
}

function parseOutline(bytes: Uint8Array): OutlineFont {
  const program = parseFontProgram(bytes);
  if (program.kind !== 'outline') throw new Error('Se esperaba una CFF');
  return program.font;
}

describe('parseCff', () => {
  test('lee charset, codificación, avances y contorno de un cuadrado', () => {
    const bytes = buildCff({
      glyphs: [
        { name: '.notdef', charstring: EMPTY },
        { name: 'A', charstring: SQUARE },
        { name: 'B', charstring: TRIANGLE },
      ],
      defaultWidthX: 400,
      nominalWidthX: 0,
      encoding: { kind: 'format0', codes: [65, 66] },
    });
    const font = parseCff(bytes);
    expect(font.unitsPerEm).toBe(1000);
    expect(font.glyphCount).toBe(3);
    expect(font.glyphForName('A')).toBe(1);
    expect(font.glyphForName('B')).toBe(2);
    expect(font.glyphForName('missing')).toBeUndefined();
    expect(font.glyphName(1)).toBe('A');
    expect(font.glyphForEncodingCode(65)).toBe(1);
    expect(font.glyphForEncodingCode(67)).toBe(0);
    expect(font.encodingNameForCode(66)).toBe('B');
    expect(font.advanceWidth(0)).toBe(400);
    expect(font.advanceWidth(1)).toBe(500);
    expect(font.advanceWidth(2)).toBe(600);
    expect(values(font.outline(1))).toEqual({
      verbs: [PathVerb.move, PathVerb.line, PathVerb.line, PathVerb.line, PathVerb.close],
      points: [0, 0, 500, 0, 500, 500, 0, 500],
    });
    expect(values(font.outline(2)).points).toEqual([0, 0, 500, 0, 500, 500]);
    expect(values(font.outline(99))).toEqual({ verbs: [], points: [] });
  });

  test('acepta nombres propios en el String INDEX y charset formatos 0, 1 y 2', () => {
    for (const charsetFormat of [0, 1, 2] as const) {
      const bytes = buildCff({
        glyphs: [
          { name: '.notdef', charstring: EMPTY },
          { name: 'A', charstring: SQUARE },
          { name: 'B', charstring: TRIANGLE },
          { name: 'customGlyph', charstring: SQUARE },
        ],
        charsetFormat,
      });
      const font = parseCff(bytes);
      expect(font.glyphForName('customGlyph')).toBe(3);
      expect(font.glyphName(3)).toBe('customGlyph');
    }
  });

  test('usa StandardEncoding incorporada cuando no hay codificación propia', () => {
    const bytes = buildCff({
      glyphs: [
        { name: '.notdef', charstring: EMPTY },
        { name: 'A', charstring: SQUARE },
        { name: 'quoteright', charstring: TRIANGLE },
      ],
    });
    const font = parseCff(bytes);
    expect(font.glyphForEncodingCode(65)).toBe(1);
    expect(font.glyphForEncodingCode(0x27)).toBe(2);
    expect(font.encodingNameForCode(65)).toBe('A');
  });

  test('endchar con seac compone el glifo base y el acento CFF', () => {
    const accent = cffProgram([
      0,
      0,
      cffOp(21),
      100,
      0,
      cffOp(5),
      0,
      100,
      cffOp(5),
      -100,
      0,
      cffOp(5),
      cffOp(14),
    ]);
    const composed = cffProgram([100, 200, 65, 194, cffOp(14)]);
    const font = parseCff(
      buildCff({
        glyphs: [
          { name: '.notdef', charstring: EMPTY },
          { name: 'A', charstring: SQUARE },
          { name: 'acute', charstring: accent },
          { name: 'Aacute', charstring: composed },
        ],
        defaultWidthX: 500,
      }),
    );
    expect(font.advanceWidth(3)).toBe(500);
    expect(values(font.outline(3))).toEqual({
      verbs: [
        PathVerb.move,
        PathVerb.line,
        PathVerb.line,
        PathVerb.line,
        PathVerb.close,
        PathVerb.move,
        PathVerb.line,
        PathVerb.line,
        PathVerb.line,
        PathVerb.close,
      ],
      points: [0, 0, 500, 0, 500, 500, 0, 500, 100, 200, 200, 200, 200, 300, 100, 300],
    });
  });

  test('lee una tabla CFF dentro de un contenedor OpenType OTTO y rechaza tablas truncadas', () => {
    const cff = buildCff({
      glyphs: [
        { name: '.notdef', charstring: EMPTY },
        { name: 'A', charstring: SQUARE },
      ],
      encoding: { kind: 'format0', codes: [65] },
    });
    const otto = wrapOtto(cff);
    const font = parseOutline(otto);
    expect(font.glyphCount).toBe(2);
    expect(font.glyphForEncodingCode(65)).toBe(1);
    expect(values(font.outline(1)).points).toEqual([0, 0, 500, 0, 500, 500, 0, 500]);
    const truncatedData = wrapOtto(cff, { data: cff.subarray(0, cff.length - 4) });
    expect(parseOutline(truncatedData).damage).toContain('La Private DICT CFF está truncada');
    expect(() => parseFontProgram(otto.subarray(0, 24))).toThrow(FontError);
    expect(() => parseFontProgram(wrapOtto(cff, { tag: 'glyf' }))).toThrow(FontError);
    const overlong = parseOutline(wrapOtto(cff, { declaredLength: cff.length + 100 }));
    expect(overlong.glyphForName('A')).toBe(1);
  });

  test('acepta reales CFF normales y corta los que superan el tope antes de concatenar', () => {
    const valid = parseDict(Uint8Array.of(30, 0x0a, 0x5f, 20));
    expect(valid.get(20)).toEqual([0.5]);
    const huge = new Uint8Array(1000);
    huge[0] = 30;
    huge.fill(0x11, 1, 999);
    huge[999] = 0xf0;
    const damage: string[] = [];
    expect(parseDict(huge, damage).size).toBe(0);
    expect(damage[0]).toMatch(/largo/);
  });

  test('admite ExpertEncoding y codificaciones propias con rangos', () => {
    const expert = parseCff(
      buildCff({
        glyphs: [
          { name: '.notdef', charstring: EMPTY },
          { name: 'space', charstring: EMPTY },
          { name: 'exclamsmall', charstring: SQUARE },
        ],
        encoding: { kind: 'expert' },
      }),
    );
    expect(expert.glyphForEncodingCode(32)).toBe(1);
    expect(expert.glyphForEncodingCode(33)).toBe(2);
    expect(expert.encodingNameForCode(33)).toBe('exclamsmall');
    const ranged = parseCff(
      buildCff({
        glyphs: [
          { name: '.notdef', charstring: EMPTY },
          { name: 'A', charstring: SQUARE },
          { name: 'B', charstring: TRIANGLE },
          { name: 'C', charstring: EMPTY },
        ],
        encoding: { kind: 'format1', ranges: [[65, 2]] },
      }),
    );
    expect(ranged.glyphForEncodingCode(65)).toBe(1);
    expect(ranged.glyphForEncodingCode(66)).toBe(2);
    expect(ranged.glyphForEncodingCode(67)).toBe(3);
  });

  test('cada prefijo truncado de una CFF solo lanza FontError', () => {
    const bytes = buildCff({
      glyphs: [
        { name: '.notdef', charstring: EMPTY },
        { name: 'A', charstring: SQUARE },
      ],
      localSubrs: [cffProgram([cffOp(11)])],
      encoding: { kind: 'format0', codes: [65] },
    });
    for (let length = 0; length < bytes.length; length++) {
      expectOnlyFontErrors(bytes.subarray(0, length));
    }
    expect(parseCff(bytes).glyphForName('A')).toBe(1);
  });

  test('rechaza cabeceras, índices y offsets falsos sin reservar memoria', () => {
    expect(() => parseCff(new Uint8Array(0))).toThrow(FontError);
    expect(() => parseCff(Uint8Array.of(2, 0, 4, 1))).toThrow(FontError);
    expect(() => parseCff(Uint8Array.of(1, 0, 99, 1))).toThrow(FontError);
    const fakeIndex = Uint8Array.of(1, 0, 4, 1, 0xff, 0xff, 5, 0, 0, 0, 0);
    expect(() => parseCff(fakeIndex)).toThrow(FontError);
    const bytes = buildCff({
      glyphs: [
        { name: '.notdef', charstring: EMPTY },
        { name: 'A', charstring: SQUARE },
      ],
    });
    const corrupted = bytes.slice();
    corrupted[corrupted.length - 1] = 0xff;
    expect(parseCff(corrupted).damage).not.toEqual([]);
  });
});

describe('Charstrings Type 2', () => {
  test('salta los bytes de hintmask y cntrmask con pistas implícitas', () => {
    const charstring = cffProgram([
      0,
      100,
      cffOp(1),
      cffOp(19),
      Uint8Array.of(0xaa),
      0,
      0,
      cffOp(21),
      100,
      0,
      cffOp(5),
      0,
      100,
      cffOp(5),
      -100,
      0,
      cffOp(5),
      0,
      50,
      cffOp(3),
      cffOp(20),
      Uint8Array.of(0x55),
      cffOp(14),
    ]);
    const result = type2(charstring, { defaultWidthX: 500 });
    expect(result.advanceWidth).toBe(500);
    expect(values(result.outline)).toEqual({
      verbs: [PathVerb.move, PathVerb.line, PathVerb.line, PathVerb.line, PathVerb.close],
      points: [0, 0, 100, 0, 100, 100, 0, 100],
    });
  });

  test('hintmask con máscara truncada lanza FontError', () => {
    expect(() => type2(cffProgram([0, 100, cffOp(1), cffOp(19)]))).toThrow(FontError);
  });

  test('dibuja flex entre segmentos con los controles exactos', () => {
    const charstring = cffProgram([
      500,
      0,
      0,
      cffOp(21),
      100,
      0,
      cffOp(5),
      10,
      20,
      30,
      40,
      50,
      60,
      70,
      cffOp(34, true),
      0,
      40,
      cffOp(5),
      cffOp(14),
    ]);
    const result = type2(charstring);
    expect(result.advanceWidth).toBe(500);
    expect(values(result.outline)).toEqual({
      verbs: [
        PathVerb.move,
        PathVerb.line,
        PathVerb.cubic,
        PathVerb.cubic,
        PathVerb.line,
        PathVerb.close,
      ],
      points: [0, 0, 100, 0, 110, 0, 130, 30, 170, 30, 220, 30, 280, 0, 350, 0, 350, 40],
    });
  });

  test('flex general, hflex1 y flex1 producen dos cúbicas exactas', () => {
    const flex = type2(
      cffProgram([
        0,
        0,
        cffOp(21),
        10,
        0,
        20,
        0,
        30,
        30,
        40,
        0,
        50,
        0,
        60,
        -30,
        50,
        cffOp(35, true),
        cffOp(14),
      ]),
    );
    expect(values(flex.outline)).toEqual({
      verbs: [PathVerb.move, PathVerb.cubic, PathVerb.cubic, PathVerb.close],
      points: [0, 0, 10, 0, 30, 0, 60, 30, 100, 30, 150, 30, 210, 0],
    });
    const hflex1 = type2(
      cffProgram([0, 0, cffOp(21), 1, 2, 3, 4, 5, 6, 7, 8, 9, cffOp(36, true), cffOp(14)]),
    );
    expect(values(hflex1.outline)).toEqual({
      verbs: [PathVerb.move, PathVerb.cubic, PathVerb.cubic, PathVerb.close],
      points: [0, 0, 1, 2, 4, 6, 9, 6, 15, 6, 22, 14, 31, 0],
    });
    const flex1 = type2(
      cffProgram([
        0,
        0,
        cffOp(21),
        10,
        10,
        10,
        0,
        10,
        0,
        10,
        0,
        10,
        0,
        10,
        cffOp(37, true),
        cffOp(14),
      ]),
    );
    expect(values(flex1.outline)).toEqual({
      verbs: [PathVerb.move, PathVerb.cubic, PathVerb.cubic, PathVerb.close],
      points: [0, 0, 10, 10, 20, 10, 30, 10, 40, 10, 50, 10, 60, 0],
    });
  });

  test('operadores de curvas horizontales, verticales y alternas', () => {
    const hh = type2(cffProgram([0, 0, cffOp(21), 10, 20, 30, 40, cffOp(27), cffOp(14)]));
    expect(values(hh.outline).points).toEqual([0, 0, 10, 0, 30, 30, 70, 30]);
    const hhOdd = type2(cffProgram([0, 0, cffOp(21), 5, 10, 20, 30, 40, cffOp(27), cffOp(14)]));
    expect(values(hhOdd.outline).points).toEqual([0, 0, 10, 5, 30, 35, 70, 35]);
    const vv = type2(cffProgram([0, 0, cffOp(21), 10, 20, 30, 40, cffOp(26), cffOp(14)]));
    expect(values(vv.outline).points).toEqual([0, 0, 0, 10, 20, 40, 20, 80]);
    const vvOdd = type2(cffProgram([0, 0, cffOp(21), 5, 10, 20, 30, 40, cffOp(26), cffOp(14)]));
    expect(values(vvOdd.outline).points).toEqual([0, 0, 5, 10, 25, 40, 25, 80]);
    const hv = type2(cffProgram([0, 0, cffOp(21), 10, 20, 30, 40, cffOp(31), cffOp(14)]));
    expect(values(hv.outline).points).toEqual([0, 0, 10, 0, 30, 30, 30, 70]);
    const vh = type2(cffProgram([0, 0, cffOp(21), 10, 20, 30, 40, cffOp(30), cffOp(14)]));
    expect(values(vh.outline).points).toEqual([0, 0, 0, 10, 20, 40, 60, 40]);
    const hvOdd = type2(cffProgram([0, 0, cffOp(21), 10, 20, 30, 40, 7, cffOp(31), cffOp(14)]));
    expect(values(hvOdd.outline).points).toEqual([0, 0, 10, 0, 30, 30, 37, 70]);
    const vhOdd = type2(cffProgram([0, 0, cffOp(21), 10, 20, 30, 40, 7, cffOp(30), cffOp(14)]));
    expect(values(vhOdd.outline).points).toEqual([0, 0, 0, 10, 20, 40, 60, 47]);
  });

  test('rcurveline, rlinecurve, hlineto y vlineto', () => {
    const curveLine = type2(
      cffProgram([0, 0, cffOp(21), 10, 0, 20, 0, 30, 30, 40, 40, cffOp(24), cffOp(14)]),
    );
    expect(values(curveLine.outline)).toEqual({
      verbs: [PathVerb.move, PathVerb.cubic, PathVerb.line, PathVerb.close],
      points: [0, 0, 10, 0, 30, 0, 60, 30, 100, 70],
    });
    const lineCurve = type2(
      cffProgram([0, 0, cffOp(21), 10, 0, 0, 10, 10, 0, 0, 10, 20, 10, cffOp(25), cffOp(14)]),
    );
    expect(values(lineCurve.outline)).toEqual({
      verbs: [PathVerb.move, PathVerb.line, PathVerb.line, PathVerb.cubic, PathVerb.close],
      points: [0, 0, 10, 0, 10, 10, 20, 10, 20, 20, 40, 30],
    });
    const hline = type2(cffProgram([0, 0, cffOp(21), 10, 20, 30, cffOp(6), cffOp(14)]));
    expect(values(hline.outline).points).toEqual([0, 0, 10, 0, 10, 20, 40, 20]);
    const vline = type2(cffProgram([0, 0, cffOp(21), 10, 20, 30, cffOp(7), cffOp(14)]));
    expect(values(vline.outline).points).toEqual([0, 0, 0, 10, 20, 10, 20, 40]);
  });

  test('subrutinas locales y globales usan el sesgo correcto', () => {
    const local = cffProgram([100, 0, cffOp(5), cffOp(11)]);
    const global = cffProgram([0, 100, cffOp(5), cffOp(11)]);
    const result = type2(
      cffProgram([500, 0, 0, cffOp(21), -107, cffOp(10), -107, cffOp(29), cffOp(14)]),
      { localSubrs: [local], globalSubrs: [global] },
    );
    expect(result.advanceWidth).toBe(500);
    expect(values(result.outline).points).toEqual([0, 0, 100, 0, 100, 100]);
    const bigSubrs = Array.from({ length: 1240 }, () => cffProgram([cffOp(11)]));
    bigSubrs[1131] = cffProgram([0, 0, cffOp(21), 10, 20, cffOp(5), cffOp(11)]);
    const biased = type2(cffProgram([0, cffOp(10), cffOp(14)]), {
      localSubrs: bigSubrs,
    });
    expect(values(biased.outline).points).toEqual([0, 0, 10, 20]);
  });

  test('detecta ciclos de subrutinas, límite de profundidad y pila desbordada', () => {
    const selfCall = cffProgram([-107, cffOp(10), cffOp(11)]);
    expect(() => type2(selfCall, { localSubrs: [selfCall] })).toThrow(FontError);
    const chain = Array.from({ length: 40 }, (_, index) => {
      if (index === 39) return cffProgram([cffOp(11)]);
      return cffProgram([index + 1 - 107, cffOp(10), cffOp(11)]);
    });
    expect(() => type2(cffProgram([-107, cffOp(10), cffOp(14)]), { localSubrs: chain })).toThrow(
      FontError,
    );
    const overflow = cffProgram([
      ...Array.from({ length: 49 }, (_, index) => index + 1),
      cffOp(14),
    ]);
    expect(() => type2(overflow)).toThrow(FontError);
  });

  test('rechaza charstrings truncadas, sin endchar, con operadores inválidos o pila insuficiente', () => {
    expect(() => type2(cffProgram([cffOp(21), 10]))).toThrow(FontError);
    expect(() => type2(cffProgram([5, 10, 0, cffOp(14)]))).toThrow(FontError);
    expect(() => type2(cffProgram([10, 0, 200, cffOp(14)]))).toThrow(FontError);
    expect(() => type2(cffProgram([10, cffOp(5), cffOp(14)]))).toThrow(FontError);
    expect(() => type2(Uint8Array.of(2, 14))).toThrow(FontError);
    expect(() => type2(cffProgram([0, 0, cffOp(21), cffOp(11), cffOp(14)]))).toThrow(FontError);
    expect(() => type2(Uint8Array.of(255, 1, 2))).toThrow(FontError);
    expect(() => type2(cffProgram([cffOp(10), cffOp(14)]), { localSubrs: [] })).toThrow(FontError);
  });

  test('width implícito, explícito y operandos extra antes del primer operador', () => {
    const implicit = type2(cffProgram([cffOp(14)]), { defaultWidthX: 450, nominalWidthX: 300 });
    expect(implicit.advanceWidth).toBe(450);
    const explicit = type2(cffProgram([100, cffOp(14)]), {
      defaultWidthX: 450,
      nominalWidthX: 300,
    });
    expect(explicit.advanceWidth).toBe(400);
    expect(() => type2(cffProgram([10, 0, 0, 0, cffOp(21), cffOp(14)]))).toThrow(FontError);
  });

  test('un operando de más en un desplazamiento posterior al primero no pierde el glifo', () => {
    const clean = type2(
      cffProgram([
        100,
        200,
        cffOp(21),
        50,
        cffOp(6),
        300,
        400,
        cffOp(21),
        60,
        cffOp(22),
        cffOp(14),
      ]),
    );
    const surplus = type2(
      cffProgram([
        100,
        200,
        cffOp(21),
        50,
        cffOp(6),
        74,
        300,
        400,
        cffOp(21),
        74,
        60,
        cffOp(22),
        cffOp(14),
      ]),
    );
    expect(values(surplus.outline)).toEqual(values(clean.outline));
    expect(surplus.outline.verbs.length).toBeGreaterThan(0);
  });

  test('dos operandos de más o uno de menos siguen siendo un glifo roto', () => {
    const start = [100, 200, cffOp(21), 50, cffOp(6)];
    expect(() => type2(cffProgram([...start, 1, 2, 3, 4, cffOp(21), cffOp(14)]))).toThrow(
      FontError,
    );
    expect(() => type2(cffProgram([...start, 1, cffOp(21), cffOp(14)]))).toThrow(FontError);
    expect(() => type2(cffProgram([...start, cffOp(22), cffOp(14)]))).toThrow(FontError);
  });

  test('operadores aritméticos y de pila básicos', () => {
    const result = type2(
      cffProgram([
        10,
        20,
        cffOp(10, true),
        5,
        cffOp(11, true),
        2,
        cffOp(12, true),
        cffOp(18, true),
        cffOp(14),
      ]),
    );
    expect(result.outline.verbs.length).toBe(0);
    expect(() => type2(cffProgram([1, 0, cffOp(12, true), cffOp(14)]))).toThrow(FontError);
  });
});

describe('seac con una FontMatrix inclinada', () => {
  test('transforma la base y el acento una sola vez', () => {
    const font = parseCff(
      buildCff({
        glyphs: [
          { name: '.notdef', charstring: EMPTY },
          { name: 'A', charstring: SQUARE },
          { name: 'grave', charstring: TRIANGLE },
          { name: 'Agrave', charstring: cffProgram([0, 0, 65, 193, cffOp(14)]) },
        ],
        matrix: [0.001, 0, 0.0005, 0.001, 0, 0],
      }),
    );
    const points = [...font.outline(3).points];
    expect(points.slice(0, 8)).toEqual([...font.outline(1).points]);
    expect(points.slice(4, 6)).toEqual([750, 500]);
  });
});
