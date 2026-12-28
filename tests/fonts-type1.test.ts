import { describe, expect, test } from 'bun:test';
import { FontError } from '../src/fonts/font-error.ts';
import { type Outline, PathVerb } from '../src/fonts/outline.ts';
import { runType1Charstring } from '../src/fonts/type-1-charstring.ts';
import { parseType1 } from '../src/fonts/type1.ts';
import { buildType1, type1Op, type1Program } from './type1-builder.ts';

const SQUARE = type1Program([
  0,
  500,
  type1Op(13),
  0,
  0,
  type1Op(21),
  500,
  0,
  type1Op(5),
  0,
  500,
  type1Op(5),
  -500,
  0,
  type1Op(5),
  type1Op(9),
  type1Op(14),
]);
const TRIANGLE = type1Program([
  0,
  600,
  type1Op(13),
  0,
  0,
  type1Op(21),
  500,
  0,
  type1Op(5),
  0,
  500,
  type1Op(5),
  type1Op(9),
  type1Op(14),
]);
const EMPTY = type1Program([0, 300, type1Op(13), type1Op(14)]);

function values(outline: Outline): { verbs: number[]; points: number[] } {
  return { verbs: [...outline.verbs], points: [...outline.points] };
}

function run(
  charstring: Uint8Array,
  localSubrs: readonly Uint8Array[] = [],
): ReturnType<typeof runType1Charstring> {
  return runType1Charstring(charstring, { localSubrs });
}

describe('parseType1', () => {
  test('aplica a los contornos la inclinación que declara /FontMatrix', () => {
    const font = parseType1(
      buildType1({
        matrix: '0.001 0 0.000167 0.001 0.01 0',
        glyphs: [
          { name: '.notdef', charstring: EMPTY },
          { name: 'A', charstring: SQUARE },
        ],
      }),
    );
    const glyph = font.glyphForEncodingCode(65);
    const { points } = values(font.outline(glyph));
    expect(points.slice(0, 4)).toEqual([10, 0, 510, 0]);
    expect(points[4]).toBeCloseTo(593.5, 3);
    expect(points[5]).toBeCloseTo(500, 3);
    expect(font.advanceWidth(glyph)).toBe(500);
  });

  test('estirar una /FontMatrix en horizontal no encoge la altura', () => {
    const font = parseType1(
      buildType1({
        matrix: '0.00085 0 0 0.001 0 0',
        glyphs: [
          { name: '.notdef', charstring: EMPTY },
          { name: 'A', charstring: SQUARE },
        ],
      }),
    );
    const { points } = values(font.outline(font.glyphForEncodingCode(65)));
    expect((points[2] ?? 0) / font.unitsPerEm).toBeCloseTo(0.425, 3);
    expect((points[5] ?? 0) / font.unitsPerEm).toBeCloseTo(0.5, 3);
  });

  test('ignora una /FontMatrix degenerada o desmesurada', () => {
    for (const matrix of [
      '0.001 0 0.001 0 0 0',
      '0.001 0 90 0.001 0 0',
      '0.001 0 0 0.001 9000000 0',
      '0.001 0 0 0.001 0 9000000',
    ]) {
      const font = parseType1(
        buildType1({
          matrix,
          glyphs: [
            { name: '.notdef', charstring: EMPTY },
            { name: 'A', charstring: SQUARE },
          ],
        }),
      );
      const { points } = values(font.outline(font.glyphForEncodingCode(65)));
      expect(points.slice(0, 6)).toEqual([0, 0, 500, 0, 500, 500]);
    }
  });

  test('ignora la /FontMatrix cuyo primer término no sirve para las unidades por em', () => {
    for (const matrix of ['0.00001 0 0 0.001 0 0', '0.1 0 0 0.001 0 0', '0 0.001 -0.001 0 0 0']) {
      const font = parseType1(
        buildType1({
          matrix,
          glyphs: [
            { name: '.notdef', charstring: EMPTY },
            { name: 'A', charstring: SQUARE },
          ],
        }),
      );
      const { points } = values(font.outline(font.glyphForEncodingCode(65)));
      expect(font.unitsPerEm).toBe(1000);
      expect(points.slice(0, 6)).toEqual([0, 0, 500, 0, 500, 500]);
    }
  });

  test('un primer término negativo refleja el contorno y conserva el avance', () => {
    const font = parseType1(
      buildType1({
        matrix: '-0.001 0 0 0.001 0 0',
        glyphs: [
          { name: '.notdef', charstring: EMPTY },
          { name: 'A', charstring: SQUARE },
        ],
      }),
    );
    const glyph = font.glyphForEncodingCode(65);
    const { points } = values(font.outline(glyph));
    expect(points[2]).toBe(-500);
    expect(points[5]).toBe(500);
    expect(font.advanceWidth(glyph)).toBe(500);
  });

  test('una entrada sin nombre no oculta los demás glifos de la fuente', () => {
    const font = parseType1(
      buildType1({
        glyphs: [
          { name: '.notdef', charstring: EMPTY },
          { name: '', charstring: TRIANGLE },
          { name: 'A', charstring: SQUARE },
        ],
      }),
    );
    expect(font.glyphForName('')).toBeUndefined();
    expect(font.advanceWidth(font.glyphForEncodingCode(65))).toBe(500);
  });

  test('lee charstrings y subrutinas en claro con lenIV negativo', () => {
    const font = parseType1(
      buildType1({
        lenIV: -1,
        glyphs: [
          { name: '.notdef', charstring: EMPTY },
          {
            name: 'A',
            charstring: type1Program([
              0,
              500,
              type1Op(13),
              0,
              0,
              type1Op(21),
              0,
              type1Op(10),
              type1Op(14),
            ]),
          },
        ],
        subrs: [type1Program([40, 50, type1Op(5), type1Op(11)])],
      }),
    );
    expect(font.advanceWidth(1)).toBe(500);
    expect(values(font.outline(1)).points).toEqual([0, 0, 40, 50]);
  });

  test('no analiza como glifos los datos posteriores a closefile', () => {
    const font = parseType1(
      buildType1({
        glyphs: [{ name: '.notdef', charstring: EMPTY }],
        encryptedSuffix: 'currentfile closefile\n/A 100 RD x',
      }),
    );
    expect(font.glyphCount).toBe(1);
  });

  test('lee eexec binario, lenIV, Subrs, CharStrings, avances y contorno', () => {
    const subr = type1Program([100, 0, type1Op(5), type1Op(11)]);
    const main = type1Program([
      0,
      500,
      type1Op(13),
      0,
      0,
      type1Op(21),
      0,
      type1Op(10),
      0,
      100,
      type1Op(5),
      type1Op(9),
      type1Op(14),
    ]);
    const bytes = buildType1({
      glyphs: [
        { name: '.notdef', charstring: EMPTY },
        { name: 'A', charstring: main },
        { name: 'B', charstring: TRIANGLE },
      ],
      subrs: [subr],
      encoding: [
        [65, 'A'],
        [66, 'B'],
      ],
    });
    const font = parseType1(bytes);
    expect(font.unitsPerEm).toBe(1000);
    expect(font.glyphCount).toBe(3);
    expect(font.glyphForName('A')).toBe(1);
    expect(font.glyphForName('B')).toBe(2);
    expect(font.glyphName(1)).toBe('A');
    expect(font.glyphForEncodingCode(65)).toBe(1);
    expect(font.glyphForEncodingCode(67)).toBe(0);
    expect(font.encodingNameForCode(66)).toBe('B');
    expect(font.advanceWidth(0)).toBe(300);
    expect(font.advanceWidth(1)).toBe(500);
    expect(font.advanceWidth(2)).toBe(600);
    expect(values(font.outline(1))).toEqual({
      verbs: [PathVerb.move, PathVerb.line, PathVerb.line, PathVerb.close],
      points: [0, 0, 100, 0, 100, 100],
    });
    expect(values(font.outline(2)).points).toEqual([0, 0, 500, 0, 500, 500]);
    expect(values(font.outline(99))).toEqual({ verbs: [], points: [] });
  });

  test('usa la codificación incorporada del programa Type 1 sin /Encoding PDF', () => {
    const bytes = buildType1({
      glyphs: [
        { name: '.notdef', charstring: EMPTY },
        { name: 'A', charstring: SQUARE },
        { name: 'B', charstring: TRIANGLE },
      ],
      encoding: [
        [90, 'A'],
        [91, 'B'],
      ],
    });
    const font = parseType1(bytes);
    expect(font.glyphForEncodingCode(90)).toBe(1);
    expect(font.glyphForEncodingCode(91)).toBe(2);
    expect(font.glyphForEncodingCode(65)).toBe(0);
    expect(font.encodingNameForCode(90)).toBe('A');
    expect(font.glyphForName('A')).toBe(1);
  });

  test('desempaqueta un programa PFB con segmentos ASCII y binario', () => {
    const bytes = buildType1({
      glyphs: [
        { name: '.notdef', charstring: EMPTY },
        { name: 'A', charstring: SQUARE },
      ],
    });
    const marker = new TextEncoder().encode('currentfile eexec\n');
    let markerIndex = -1;
    for (let index = 0; index + marker.length <= bytes.length; index++) {
      let found = true;
      for (let offset = 0; offset < marker.length; offset++) {
        if (bytes[index + offset] !== marker[offset]) {
          found = false;
          break;
        }
      }
      if (found) {
        markerIndex = index;
        break;
      }
    }
    expect(markerIndex).toBeGreaterThan(-1);
    const asciiEnd = markerIndex + marker.length;
    const ascii = bytes.subarray(0, asciiEnd);
    const binary = bytes.subarray(asciiEnd);
    const header = (segmentType: number, length: number) =>
      Uint8Array.of(
        0x80,
        segmentType,
        length & 0xff,
        (length >> 8) & 0xff,
        (length >> 16) & 0xff,
        (length >> 24) & 0xff,
      );
    const pfb = new Uint8Array(ascii.length + binary.length + 14);
    let position = 0;
    for (const part of [
      header(1, ascii.length),
      ascii,
      header(2, binary.length),
      binary,
      Uint8Array.of(0x80, 3),
    ]) {
      pfb.set(part, position);
      position += part.length;
    }
    const font = parseType1(pfb);
    const withoutPadding = new Uint8Array(pfb.length + 4);
    withoutPadding.set(pfb.subarray(0, -2));
    withoutPadding.set(header(1, 532), pfb.length - 2);
    expect(values(parseType1(withoutPadding).outline(1)).points).toEqual([
      0, 0, 500, 0, 500, 500, 0, 500,
    ]);
    expect(() => parseType1(pfb.subarray(0, -3))).toThrow(FontError);
    expect(font.glyphForEncodingCode(65)).toBe(1);
    expect(values(font.outline(1)).points).toEqual([0, 0, 500, 0, 500, 500, 0, 500]);
  });

  test('admite eexec hexadecimal, lenIV 0 y encoding StandardEncoding', () => {
    const bytes = buildType1({
      glyphs: [
        { name: '.notdef', charstring: EMPTY },
        { name: 'A', charstring: SQUARE },
      ],
      lenIV: 0,
      hexEexec: true,
    });
    const font = parseType1(bytes);
    expect(font.glyphForEncodingCode(65)).toBe(1);
    expect(font.encodingNameForCode(65)).toBe('A');
    expect(font.advanceWidth(1)).toBe(500);
    expect(values(font.outline(1)).points).toEqual([0, 0, 500, 0, 500, 500, 0, 500]);
  });

  test('usa FontMatrix para escalar los avances', () => {
    const bytes = buildType1({
      glyphs: [
        { name: '.notdef', charstring: EMPTY },
        { name: 'A', charstring: SQUARE },
      ],
      matrix: '0.002 0 0 0.002 0 0',
    });
    const font = parseType1(bytes);
    expect(font.unitsPerEm).toBe(500);
    expect(font.advanceWidth(1) / font.unitsPerEm).toBe(1);
  });

  test('cada prefijo truncado falla con FontError o deja una fuente que solo lanza FontError', () => {
    const bytes = buildType1({
      glyphs: [
        { name: '.notdef', charstring: EMPTY },
        { name: 'A', charstring: SQUARE },
      ],
      subrs: [type1Program([type1Op(11)])],
    });
    for (let length = 0; length < bytes.length; length++) {
      let font: ReturnType<typeof parseType1> | undefined;
      try {
        font = parseType1(bytes.subarray(0, length));
      } catch (error) {
        expect(error).toBeInstanceOf(FontError);
        continue;
      }
      if (font === undefined) continue;
      for (let glyph = 0; glyph < font.glyphCount; glyph++) {
        font.advanceWidth(glyph);
        try {
          font.outline(glyph);
        } catch (error) {
          expect(error).toBeInstanceOf(FontError);
        }
      }
    }
  });

  test('rechaza programas sin eexec, vacíos, con lenIV absurdo o basura', () => {
    expect(() => parseType1(new Uint8Array(0))).toThrow(FontError);
    expect(() => parseType1(new TextEncoder().encode('%!PS-AdobeFont-1.0\n'))).toThrow(FontError);
    expect(() => parseType1(new TextEncoder().encode('currentfile eexec\n'))).toThrow(FontError);
    const bytes = buildType1({
      glyphs: [
        { name: '.notdef', charstring: EMPTY },
        { name: 'A', charstring: SQUARE },
      ],
    });
    let found = false;
    for (let index = 0; index < bytes.length; index++) {
      if (bytes[index] === 0x65 && bytes[index + 1] === 0x65) {
        found = true;
        break;
      }
    }
    expect(found).toBe(true);
    expect(() =>
      parseType1(
        buildType1({
          glyphs: [
            { name: '.notdef', charstring: EMPTY },
            { name: 'A', charstring: SQUARE },
          ],
          encryptedPrefix: '',
        }).subarray(0, 90),
      ),
    ).toThrow(FontError);
  });

  test.each([0, 20])(
    'seac termina el glifo y compensa el margen lateral de %i del acento',
    (asb) => {
      const accent = type1Program([
        asb,
        100,
        type1Op(13),
        0,
        0,
        type1Op(21),
        100,
        0,
        type1Op(5),
        0,
        100,
        type1Op(5),
        -100,
        0,
        type1Op(5),
        type1Op(9),
        type1Op(14),
      ]);
      const composed = type1Program([
        0,
        500,
        type1Op(13),
        asb,
        100,
        200,
        65,
        194,
        type1Op(6, true),
      ]);
      const bytes = buildType1({
        glyphs: [
          { name: '.notdef', charstring: EMPTY },
          { name: 'A', charstring: SQUARE },
          { name: 'acute', charstring: accent },
          { name: 'Aacute', charstring: composed },
        ],
      });
      const font = parseType1(bytes);
      expect(font.glyphForName('Aacute')).toBe(3);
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
    },
  );

  test('un glifo roto solo rompe ese glifo y un ciclo de seac se detecta', () => {
    const bad = type1Program([0, 500, type1Op(13), 2]);
    const bytes = buildType1({
      glyphs: [
        { name: '.notdef', charstring: EMPTY },
        { name: 'A', charstring: bad },
        { name: 'B', charstring: TRIANGLE },
      ],
    });
    const font = parseType1(bytes);
    expect(() => font.outline(1)).toThrow(FontError);
    expect(values(font.outline(2)).points).toEqual([0, 0, 500, 0, 500, 500]);
    const selfSeac = type1Program([0, 500, type1Op(13), 0, 0, 0, 65, 194, type1Op(6, true)]);
    const cyclic = parseType1(
      buildType1({
        glyphs: [
          { name: '.notdef', charstring: EMPTY },
          { name: 'A', charstring: selfSeac },
          { name: 'acute', charstring: SQUARE },
        ],
      }),
    );
    expect(() => cyclic.outline(1)).toThrow(FontError);
  });
});

describe('Charstrings Type 1', () => {
  test('closepath conserva el punto actual para el siguiente rmoveto', () => {
    const program = type1Program([
      0,
      500,
      type1Op(13),
      100,
      0,
      type1Op(21),
      0,
      100,
      type1Op(5),
      100,
      0,
      type1Op(5),
      type1Op(9),
      10,
      10,
      type1Op(21),
      0,
      10,
      type1Op(5),
      type1Op(9),
      type1Op(14),
    ]);
    expect(values(run(program).outline).points).toEqual([
      100, 0, 100, 100, 200, 100, 210, 110, 210, 120,
    ]);
  });

  test('hsbw, sbw, pistas y curvas con controles exactos', () => {
    const charstring = type1Program([
      0,
      500,
      type1Op(13),
      0,
      0,
      type1Op(21),
      0,
      100,
      type1Op(1),
      0,
      50,
      type1Op(3),
      1,
      2,
      3,
      4,
      5,
      6,
      type1Op(2, true),
      1,
      2,
      3,
      4,
      5,
      6,
      type1Op(1, true),
      0,
      10,
      20,
      0,
      20,
      10,
      type1Op(8),
      type1Op(9),
      type1Op(14),
    ]);
    const result = run(charstring);
    expect(result.advanceWidth).toBe(500);
    expect(values(result.outline)).toEqual({
      verbs: [PathVerb.move, PathVerb.cubic, PathVerb.close],
      points: [0, 0, 0, 10, 20, 10, 40, 20],
    });
    const sbw = run(
      type1Program([10, 20, 600, 0, type1Op(7, true), 0, 0, type1Op(21), type1Op(14)]),
    );
    expect(sbw.advanceWidth).toBe(600);
  });

  test('flex Type 1 con OtherSubrs 0, 1 y 2 dibuja dos cúbicas y continúa', () => {
    const subrs = [
      type1Program([
        3,
        0,
        type1Op(16, true),
        type1Op(17, true),
        type1Op(17, true),
        type1Op(33, true),
        type1Op(11),
      ]),
      type1Program([0, 1, type1Op(16, true), type1Op(11)]),
      type1Program([0, 2, type1Op(16, true), type1Op(11)]),
      type1Program([type1Op(11)]),
    ];
    const main = type1Program([
      0,
      500,
      type1Op(13),
      100,
      -10,
      type1Op(21),
      1,
      type1Op(10),
      50,
      0,
      type1Op(21),
      2,
      type1Op(10),
      -35,
      0,
      type1Op(21),
      2,
      type1Op(10),
      10,
      10,
      type1Op(21),
      2,
      type1Op(10),
      25,
      0,
      type1Op(21),
      2,
      type1Op(10),
      25,
      0,
      type1Op(21),
      2,
      type1Op(10),
      10,
      -10,
      type1Op(21),
      2,
      type1Op(10),
      15,
      0,
      type1Op(21),
      2,
      type1Op(10),
      50,
      200,
      -10,
      0,
      type1Op(10),
      0,
      100,
      type1Op(5),
      type1Op(9),
      type1Op(14),
    ]);
    const result = run(main, subrs);
    expect(values(result.outline)).toEqual({
      verbs: [PathVerb.move, PathVerb.cubic, PathVerb.cubic, PathVerb.line, PathVerb.close],
      points: [100, -10, 115, -10, 125, 0, 150, 0, 175, 0, 185, -10, 200, -10, 200, 90],
    });
  });

  test('detecta subrutinas recursivas, ciclos, profundidad y desbordamientos de pila', () => {
    const self = type1Program([0, type1Op(10), type1Op(11)]);
    expect(() => run(type1Program([0, type1Op(10), type1Op(14)]), [self])).toThrow(FontError);
    const chain = Array.from({ length: 40 }, (_, index) =>
      index === 39
        ? type1Program([type1Op(11)])
        : type1Program([index + 1, type1Op(10), type1Op(11)]),
    );
    expect(() => run(type1Program([0, type1Op(10), type1Op(14)]), chain)).toThrow(FontError);
    const overflow = type1Program([
      ...Array.from({ length: 49 }, (_, index) => index + 1),
      type1Op(14),
    ]);
    expect(() => run(overflow)).toThrow(FontError);
    expect(() => run(type1Program([0, type1Op(10), type1Op(14)]))).toThrow(FontError);
  });

  test('rechaza charstrings truncadas, sin endchar, operandos inválidos y operadores desconocidos', () => {
    expect(() => run(type1Program([0, 500, type1Op(13)]))).toThrow(FontError);
    expect(() =>
      run(type1Program([0, 500, type1Op(13), 0, 0, type1Op(21), 10, type1Op(5)])),
    ).toThrow(FontError);
    expect(() => run(type1Program([0, 0, type1Op(21), type1Op(9)]))).toThrow(FontError);
    expect(() =>
      run(type1Program([0, 500, type1Op(13), 0, 0, type1Op(21), type1Op(9), type1Op(14)])),
    ).not.toThrow();
    expect(() => run(Uint8Array.of(0, 0, 21, 255, 1, 2))).toThrow(FontError);
    expect(() => run(Uint8Array.of(0, 0, 21, 2, 14))).toThrow(FontError);
    expect(() =>
      run(type1Program([0, 500, type1Op(13), 2, 1, type1Op(12, true), type1Op(14)])),
    ).not.toThrow();
    expect(() =>
      run(type1Program([0, 500, type1Op(13), 1, 0, type1Op(12, true), type1Op(14)])),
    ).toThrow(FontError);
    expect(() => run(type1Program([0, type1Op(17, true), type1Op(14)]))).toThrow(FontError);
  });
});

describe('Subrs definidas dos veces', () => {
  const stroke = type1Program([-40, -30, type1Op(5), type1Op(11)]);
  const main = type1Program([
    0,
    500,
    type1Op(13),
    0,
    0,
    type1Op(21),
    0,
    type1Op(10),
    type1Op(9),
    type1Op(14),
  ]);

  test('manda el primer array, como en la construcción para alta resolución', () => {
    const font = parseType1(
      buildType1({
        glyphs: [{ name: 'A', charstring: main }],
        subrs: [stroke],
        lenIV: -1,
        encryptedSuffix: '/Subrs 1 array\ndup 0 1 RD \u000b\nNP\n',
      }),
    );
    expect(values(font.outline(font.glyphForName('A') ?? -1)).points).toEqual([0, 0, -40, -30]);
  });

  test('un primer array vacío no cierra el paso al que trae las subrutinas', () => {
    const cipher = String.fromCharCode(...stroke);
    const font = parseType1(
      buildType1({
        glyphs: [{ name: 'A', charstring: main }],
        lenIV: -1,
        encryptedPrefix: '/Subrs 0 array\n',
        encryptedSuffix: `/Subrs 1 array\ndup 0 ${stroke.length} RD ${cipher}\nNP\n`,
      }),
    );
    expect(values(font.outline(font.glyphForName('A') ?? -1)).points).toEqual([0, 0, -40, -30]);
  });

  test('el segundo array solo aporta los índices que el primero no tiene', () => {
    const other = type1Program([-7, -9, type1Op(5), type1Op(11)]);
    const extra = type1Program([-20, -25, type1Op(5), type1Op(11)]);
    const calls = (index: number) =>
      type1Program([
        0,
        500,
        type1Op(13),
        0,
        0,
        type1Op(21),
        index,
        type1Op(10),
        type1Op(9),
        type1Op(14),
      ]);
    const entry = (index: number, bytes: Uint8Array) =>
      `dup ${index} ${bytes.length} RD ${String.fromCharCode(...bytes)}\nNP\n`;
    const font = parseType1(
      buildType1({
        glyphs: [
          { name: 'A', charstring: calls(0) },
          { name: 'B', charstring: calls(1) },
        ],
        subrs: [stroke],
        lenIV: -1,
        encryptedSuffix: `/Subrs 2 array\n${entry(0, other)}${entry(1, extra)}`,
      }),
    );
    expect(values(font.outline(font.glyphForName('A') ?? -1)).points).toEqual([0, 0, -40, -30]);
    expect(values(font.outline(font.glyphForName('B') ?? -1)).points).toEqual([0, 0, -20, -25]);
  });
});
