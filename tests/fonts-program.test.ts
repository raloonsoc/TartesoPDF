import { describe, expect, test } from 'bun:test';
import { parseDict, parseIndex } from '../src/fonts/cff-index.ts';
import { FontError } from '../src/fonts/font-error.ts';
import { type FontProgram, parseFontProgram } from '../src/fonts/font-program.ts';
import { buildCff, cffOp, cffProgram, wrapOtto } from './cff-builder.ts';
import { EMPTY_GLYPH, SQUARE_GLYPH, TRIANGLE_GLYPH } from './text-fixtures.ts';
import { buildTrueTypeFont, type BuildTrueTypeOptions } from './truetype-builder.ts';
import { buildType1, type1Op, type1Program } from './type1-builder.ts';

const EMPTY = cffProgram([cffOp(14)]);
const SQUARE = cffProgram([500, 0, 0, cffOp(21), 500, 0, cffOp(5), 0, 500, cffOp(5), cffOp(14)]);
const CFF = buildCff({
  glyphs: [
    { name: '.notdef', charstring: EMPTY },
    { name: 'A', charstring: SQUARE },
  ],
});

function trueType(options: Partial<BuildTrueTypeOptions> = {}): Uint8Array {
  return buildTrueTypeFont({ glyphs: [SQUARE_GLYPH, TRIANGLE_GLYPH], ...options });
}

function drawnVerbs(program: FontProgram, glyph: number): number {
  return program.font.outline(glyph).verbs.length;
}

function type1(): Uint8Array {
  const charstring = type1Program([0, 500, type1Op(13), type1Op(14)]);
  return buildType1({ glyphs: [{ name: '.notdef', charstring }] });
}

function pfb(bytes: Uint8Array): Uint8Array {
  const output = new Uint8Array(bytes.length + 8);
  output.set([0x80, 1, bytes.length & 0xff, (bytes.length >> 8) & 0xff, 0, 0]);
  output.set(bytes, 6);
  output.set([0x80, 3], bytes.length + 6);
  return output;
}

function patch(bytes: Uint8Array, find: readonly number[], replace: readonly number[]): Uint8Array {
  const output = bytes.slice();
  const start = output.findIndex((_, index) =>
    find.every((byte, position) => output[index + position] === byte),
  );
  if (start < 0) throw new Error('No se encontró la secuencia que parchear');
  output.set(replace, start);
  return output;
}

describe('detección del formato por la firma', () => {
  test.each([
    ['TrueType', trueType(), 'truetype'],
    ['versión true', trueType({ container: 'true' }), 'truetype'],
    ['colección ttcf', trueType({ container: 'ttcf' }), 'truetype'],
    ['OpenType CFF', wrapOtto(CFF), 'outline'],
    ['CFF suelto', CFF, 'outline'],
    ['Type 1 en texto', type1(), 'outline'],
    ['PFB', pfb(type1()), 'outline'],
  ] as const)('reconoce %s', (_name, bytes, kind) => {
    expect(parseFontProgram(bytes).kind).toBe(kind);
  });

  test('rechaza lo que no es una fuente', () => {
    expect(() => parseFontProgram(new TextEncoder().encode('hola'))).toThrow(FontError);
    expect(() => parseFontProgram(new Uint8Array(0))).toThrow(FontError);
  });
});

describe('sfnt dañado', () => {
  test('deduce el número de glifos sin maxp o con maxp corta', () => {
    for (const bytes of [
      trueType({ omitTables: ['maxp'] }),
      trueType({ tableOverrides: { maxp: new Uint8Array(2) } }),
    ]) {
      expect(drawnVerbs(parseFontProgram(bytes), 1)).toBeGreaterThan(0);
    }
  });

  test('deduce las métricas sin hhea', () => {
    const program = parseFontProgram(trueType({ advances: [500, 600], omitTables: ['hhea'] }));
    expect(program.font.advanceWidth(1)).toBe(600);
  });

  test('recorta las métricas cuando hmtx es corta', () => {
    const program = parseFontProgram(
      trueType({ advances: [500, 600], tableOverrides: { hmtx: Uint8Array.of(1, 244, 0, 0) } }),
    );
    expect(program.font.advanceWidth(1)).toBe(500);
  });

  test('recorta las tablas cuya longitud se pasa del fichero', () => {
    const program = parseFontProgram(trueType({ tableLengthOverrides: { loca: 999_999 } }));
    expect(drawnVerbs(program, 1)).toBeGreaterThan(0);
  });

  test('lee los registros que caben de un directorio truncado', () => {
    const bytes = trueType();
    bytes[5] = 200;
    expect(drawnVerbs(parseFontProgram(bytes), 0)).toBeGreaterThan(0);
  });

  test('deduce un formato de loca inválido', () => {
    const head = new Uint8Array(54);
    head[18] = 0x03;
    head[19] = 0xe8;
    head[51] = 9;
    for (const locaFormat of ['short', 'long'] as const) {
      const bytes = trueType({ locaFormat, tableOverrides: { head } });
      expect(drawnVerbs(parseFontProgram(bytes), 1)).toBeGreaterThan(0);
    }
  });

  test('dibuja el último glifo cuando a loca le falta su entrada final', () => {
    const program = parseFontProgram(
      trueType({
        glyphs: [EMPTY_GLYPH, TRIANGLE_GLYPH],
        locaFormat: 'long',
        tableOverrides: { loca: new Uint8Array(8) },
      }),
    );
    expect(program.font.glyphCount).toBe(2);
    expect(drawnVerbs(program, 1)).toBeGreaterThan(0);
  });

  test('lee un glifo cuyo desplazamiento final decrece', () => {
    const program = parseFontProgram(
      trueType({ glyphs: [SQUARE_GLYPH, TRIANGLE_GLYPH], locaOffsets: [0, 200, 0] }),
    );
    expect(drawnVerbs(program, 0)).toBeGreaterThan(0);
  });

  test('avisa del glifo que no tiene entrada en loca', () => {
    const program = parseFontProgram(trueType({ maxpNumGlyphs: 4, locaFormat: 'short' }));
    expect(() => program.font.outline(3)).toThrow(FontError);
  });
});

describe('CFF dañado', () => {
  const damaged = (bytes: Uint8Array) => {
    const program = parseFontProgram(bytes);
    if (program.kind !== 'outline') throw new Error('Se esperaba una CFF');
    return program.font;
  };

  test('un número real vacío en el Private DICT se queda en su valor por defecto', () => {
    const bytes = patch(CFF, [29, 0, 0, 0, 0, 20], [30, 0xff, 139, 139, 139, 20]);
    const font = damaged(bytes);
    expect(font.outline(1).verbs.length).toBeGreaterThan(0);
    expect(font.damage.length).toBe(1);
  });

  test('un operador reservado del Top DICT no impide leer el resto', () => {
    const bytes = patch(CFF, [29, 0, 0, 0, 0, 16], [22, 139, 139, 139, 139, 16]);
    expect(damaged(bytes).glyphForName('A')).toBe(1);
  });

  test('un charset fuera del fichero deja el predefinido', () => {
    const start = CFF.findIndex((byte, index) => byte === 29 && CFF[index + 5] === 15);
    const bytes = patch(CFF, [...CFF.subarray(start, start + 6)], [29, 0, 1, 0, 0, 15]);
    expect(damaged(bytes).outline(1).verbs.length).toBeGreaterThan(0);
  });

  test('una codificación fuera del fichero deja la estándar', () => {
    const bytes = patch(CFF, [29, 0, 0, 0, 0, 16], [29, 0, 1, 0, 0, 16]);
    expect(damaged(bytes).glyphForEncodingCode(65)).toBe(1);
  });

  test('un desplazamiento incoherente de un INDEX cuesta solo esa entrada', () => {
    const bytes = buildCff({
      glyphs: [
        { name: '.notdef', charstring: EMPTY },
        { name: 'A', charstring: SQUARE },
        { name: 'B', charstring: SQUARE },
        { name: 'C', charstring: SQUARE },
      ],
    });
    const second = 1 + EMPTY.length + SQUARE.length;
    const third = second + SQUARE.length;
    const fourth = third + SQUARE.length;
    const font = damaged(
      patch(
        bytes,
        [1, 1 + EMPTY.length, second, third, fourth],
        [1, 1 + EMPTY.length, 250, third, fourth],
      ),
    );
    expect(() => font.outline(1)).toThrow(FontError);
    expect(() => font.outline(2)).toThrow(FontError);
    expect(font.outline(3).verbs.length).toBeGreaterThan(0);
  });

  test('tolera que la longitud de la tabla CFF se pase del fichero', () => {
    const font = damaged(wrapOtto(CFF, { declaredLength: CFF.length + 100 }));
    expect(font.glyphForName('A')).toBe(1);
  });
});

describe('límites de la tolerancia CFF', () => {
  test('los desplazamientos que se solapan no multiplican el tamaño de las entradas', () => {
    const count = 200;
    const data = new Uint8Array(3 + (count + 1) * 2 + 1000);
    data.set([0, count, 2]);
    for (let index = 0; index <= count; index++) {
      data.set(index % 2 === 0 ? [0, 1] : [3, 232], 3 + index * 2);
    }
    const total = parseIndex(data, 0).entries.reduce((sum, entry) => sum + entry.length, 0);
    expect(total).toBeLessThanOrEqual(data.length * 2);
  });

  test('un DICT lleno de basura se abandona y anota pocos avisos', () => {
    const data = new Uint8Array(30_000);
    for (let index = 0; index < data.length; index += 3) data.set([30, 0xff, 20], index);
    data.set([139, 21], data.length - 3);
    const damage: string[] = [];
    const dict = parseDict(data, damage);
    expect(damage.length).toBeLessThanOrEqual(16);
    expect(dict.has(21)).toBe(false);
  });
});
