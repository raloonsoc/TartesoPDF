import { describe, expect, test } from 'bun:test';
import { FontError } from '../src/fonts/font-error.ts';
import { type Outline, PathVerb } from '../src/fonts/outline.ts';
import { parseTrueType, type TrueTypeFont } from '../src/fonts/truetype.ts';
import {
  type BuildTrueTypeOptions,
  buildTrueTypeFont,
  type TestGlyph,
  type TestPoint,
} from './truetype-builder.ts';

function on(x: number, y: number): TestPoint {
  return { x, y, onCurve: true };
}

function off(x: number, y: number): TestPoint {
  return { x, y, onCurve: false };
}

function values(outline: Outline): { verbs: number[]; points: number[] } {
  return { verbs: [...outline.verbs], points: [...outline.points] };
}

function triangle(): TestGlyph {
  return { kind: 'simple', contours: [[on(0, 0), on(100, 0), on(100, 100)]] };
}

function parseFont(
  glyphs: readonly TestGlyph[],
  options: Partial<BuildTrueTypeOptions> = {},
): TrueTypeFont {
  return parseTrueType(buildTrueTypeFont({ glyphs, ...options }));
}

describe('Directorio sfnt', () => {
  test('lee una fuente TrueType mínima y expone sus métricas', () => {
    const bytes = buildTrueTypeFont({
      glyphs: [triangle()],
      unitsPerEm: 2048,
      advances: [600],
      cmaps: [{ platform: 3, encoding: 1, format: 0, mappings: [[0x41, 0]] }],
      post: { version: 2, names: ['.notdef'] },
    });
    const font = parseTrueType(bytes);
    expect(font.unitsPerEm).toBe(2048);
    expect(font.glyphCount).toBe(1);
    expect(font.cmaps).toHaveLength(1);
    expect(font.glyphForName('.notdef')).toBe(0);
    expect(font.glyphForName('A')).toBeUndefined();
    expect(font.advanceWidth(0)).toBe(600);
    expect(values(font.outline(0))).toEqual({
      verbs: [PathVerb.move, PathVerb.line, PathVerb.line, PathVerb.close],
      points: [0, 0, 100, 0, 100, 100],
    });
  });

  test('admite la versión true', () => {
    const font = parseFont([triangle()], { container: 'true' });
    expect(font.glyphCount).toBe(1);
  });

  test('admite una colección ttcf y usa su primera fuente', () => {
    const font = parseFont([triangle()], { container: 'ttcf', unitsPerEm: 1500 });
    expect(font.unitsPerEm).toBe(1500);
    expect(font.glyphCount).toBe(1);
    expect(values(font.outline(0)).points).toEqual([0, 0, 100, 0, 100, 100]);
  });

  test('rechaza una colección ttcf sin fuentes', () => {
    const bytes = buildTrueTypeFont({ glyphs: [triangle()], container: 'ttcf' });
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    view.setUint32(8, 0, false);
    expect(() => parseTrueType(bytes)).toThrow(FontError);
  });

  test('parseTrueType rechaza las fuentes OpenType que solo traen contornos CFF', () => {
    const bytes = buildTrueTypeFont({
      glyphs: [triangle()],
      container: 'otto',
      omitTables: ['glyf', 'loca'],
      tableOverrides: { 'CFF ': new Uint8Array(4) },
    });
    expect(() => parseTrueType(bytes)).toThrow(FontError);
    expect(() => parseTrueType(bytes)).toThrow(/OTTO|CFF/);
  });

  test.each(['head', 'loca', 'glyf'])('falla si falta la tabla %s', (tag) => {
    const bytes = buildTrueTypeFont({ glyphs: [triangle()], omitTables: [tag] });
    expect(() => parseTrueType(bytes)).toThrow(FontError);
  });

  test('falla con una cabecera head truncada', () => {
    const bytes = buildTrueTypeFont({
      glyphs: [triangle()],
      tableOverrides: { head: new Uint8Array(20) },
    });
    expect(() => parseTrueType(bytes)).toThrow(FontError);
  });

  test.each([0, 15, 20000])('rechaza unitsPerEm fuera de rango: %i', (unitsPerEm) => {
    const bytes = buildTrueTypeFont({ glyphs: [triangle()], unitsPerEm });
    expect(() => parseTrueType(bytes)).toThrow(FontError);
  });

  test('maxp fija los glifos declarados y los que no tienen loca son ilegibles', () => {
    const excess = parseFont([triangle(), triangle()], { maxpNumGlyphs: 10 });
    expect(excess.glyphCount).toBe(10);
    expect(() => excess.outline(5)).toThrow(FontError);
    expect(parseFont([triangle(), triangle()], { maxpNumGlyphs: 1 }).glyphCount).toBe(1);
    const loca = Uint8Array.of(0, 0, 0, 0, 0, 10);
    const short = parseFont([triangle(), triangle(), triangle(), triangle()], {
      tableOverrides: { loca },
    });
    expect(short.glyphCount).toBe(4);
    expect(() => short.outline(2)).toThrow(FontError);
  });

  test('loca corta y loca larga producen el mismo contorno', () => {
    const shortFont = parseFont([triangle()], { locaFormat: 'short' });
    const longFont = parseFont([triangle()], { locaFormat: 'long' });
    expect(values(longFont.outline(0))).toEqual(values(shortFont.outline(0)));
  });

  test('recorta la tabla glyf cuando se sale del fichero', () => {
    const bytes = buildTrueTypeFont({
      glyphs: [triangle()],
      tableLengthOverrides: { glyf: 999_999 },
    });
    const font = parseTrueType(bytes);
    expect(values(font.outline(0)).points).toEqual([0, 0, 100, 0, 100, 100]);
  });

  test('recorta cualquier otra tabla que se sale del fichero', () => {
    const bytes = buildTrueTypeFont({
      glyphs: [triangle(), triangle()],
      post: { version: 2, names: ['.notdef', 'A'] },
      tableLengthOverrides: { post: 999_999 },
    });
    const font = parseTrueType(bytes);
    expect(font.glyphForName('A')).toBe(1);
  });

  test('funciona sin tablas opcionales', () => {
    const font = parseFont([triangle()]);
    expect(font.cmaps).toEqual([]);
    expect(font.glyphForName('A')).toBeUndefined();
    expect(font.advanceWidth(0)).toBe(0);
  });

  test('funciona con tablas opcionales rotas', () => {
    const bytes = buildTrueTypeFont({
      glyphs: [triangle()],
      advances: [500],
      post: { version: 2, names: ['.notdef'] },
      tableOverrides: {
        cmap: Uint8Array.of(0, 0, 0),
        post: Uint8Array.of(0),
        hhea: new Uint8Array(10),
        hmtx: new Uint8Array(2),
      },
    });
    const font = parseTrueType(bytes);
    expect(font.cmaps).toEqual([]);
    expect(font.glyphForName('.notdef')).toBeUndefined();
    expect(font.advanceWidth(0)).toBe(0);
    expect(values(font.outline(0)).points).toEqual([0, 0, 100, 0, 100, 100]);
  });
});

describe('Contornos simples', () => {
  test('un triángulo produce move, líneas y close', () => {
    const font = parseFont([triangle()]);
    expect(values(font.outline(0))).toEqual({
      verbs: [PathVerb.move, PathVerb.line, PathVerb.line, PathVerb.close],
      points: [0, 0, 100, 0, 100, 100],
    });
  });

  test('admite banderas repetidas, deltas cortos y deltas largos', () => {
    const contour = [
      on(0, 0),
      on(10, 0),
      on(20, 0),
      on(30, 0),
      on(30, 1000),
      on(30, -1000),
      on(0, -1000),
    ];
    const font = parseFont([{ kind: 'simple', contours: [contour] }]);
    const result = values(font.outline(0));
    expect(result.verbs).toEqual([
      PathVerb.move,
      PathVerb.line,
      PathVerb.line,
      PathVerb.line,
      PathVerb.line,
      PathVerb.line,
      PathVerb.line,
      PathVerb.close,
    ]);
    expect(result.points).toEqual([0, 0, 10, 0, 20, 0, 30, 0, 30, 1000, 30, -1000, 0, -1000]);
  });

  test('inserta el punto medio implícito entre dos off-curve', () => {
    const contour = [on(0, 0), off(0, 100), off(100, 100), on(100, 0)];
    const font = parseFont([{ kind: 'simple', contours: [contour] }]);
    expect(values(font.outline(0))).toEqual({
      verbs: [PathVerb.move, PathVerb.quadratic, PathVerb.quadratic, PathVerb.close],
      points: [0, 0, 0, 100, 50, 100, 100, 100, 100, 0],
    });
  });

  test('empieza por el primer punto on-curve cuando el contorno arranca off-curve', () => {
    const contour = [off(50, 100), on(100, 0), on(0, 0)];
    const font = parseFont([{ kind: 'simple', contours: [contour] }]);
    expect(values(font.outline(0))).toEqual({
      verbs: [PathVerb.move, PathVerb.line, PathVerb.quadratic, PathVerb.close],
      points: [100, 0, 0, 0, 50, 100, 100, 0],
    });
  });

  test('un contorno con todos los puntos off-curve usa puntos medios implícitos', () => {
    const contour = [off(0, 100), off(100, 100), off(100, 0), off(0, 0)];
    const font = parseFont([{ kind: 'simple', contours: [contour] }]);
    expect(values(font.outline(0))).toEqual({
      verbs: [
        PathVerb.move,
        PathVerb.quadratic,
        PathVerb.quadratic,
        PathVerb.quadratic,
        PathVerb.quadratic,
        PathVerb.close,
      ],
      points: [0, 50, 0, 100, 50, 100, 100, 100, 100, 50, 100, 0, 50, 0, 0, 0, 0, 50],
    });
  });

  test('ignora los contornos de un solo punto', () => {
    const font = parseFont([
      {
        kind: 'simple',
        contours: [[on(10, 10)], [on(0, 0), on(100, 0), on(100, 100)]],
      },
    ]);
    expect(values(font.outline(0))).toEqual({
      verbs: [PathVerb.move, PathVerb.line, PathVerb.line, PathVerb.close],
      points: [0, 0, 100, 0, 100, 100],
    });
    const onlyPoint = parseFont([{ kind: 'simple', contours: [[on(10, 10)]] }]);
    expect(values(onlyPoint.outline(0))).toEqual({ verbs: [], points: [] });
  });

  test('un glifo vacío no tiene contorno', () => {
    const font = parseFont([{ kind: 'empty' }, { kind: 'simple', contours: [] }]);
    expect(values(font.outline(0))).toEqual({ verbs: [], points: [] });
    expect(values(font.outline(1))).toEqual({ verbs: [], points: [] });
  });

  test('un glifo corrupto solo lo estropea a él', () => {
    const font = parseFont([triangle(), { kind: 'raw', data: Uint8Array.of(255) }, triangle()]);
    expect(values(font.outline(0)).points).toEqual([0, 0, 100, 0, 100, 100]);
    expect(() => font.outline(1)).toThrow(FontError);
    expect(values(font.outline(2)).points).toEqual([0, 0, 100, 0, 100, 100]);
  });

  test('rechaza contornos con puntos finales no crecientes', () => {
    const data = Uint8Array.of(0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0);
    const font = parseFont([{ kind: 'raw', data }]);
    expect(() => font.outline(0)).toThrow(FontError);
  });

  test('un índice de glifo fuera de rango devuelve un contorno vacío', () => {
    const font = parseFont([triangle()]);
    expect(values(font.outline(99))).toEqual({ verbs: [], points: [] });
    expect(values(font.outline(-1))).toEqual({ verbs: [], points: [] });
  });
});

describe('Contornos compuestos', () => {
  test('aplica un desplazamiento', () => {
    const font = parseFont([
      triangle(),
      { kind: 'composite', components: [{ glyph: 0, dx: 100, dy: 50 }] },
    ]);
    expect(values(font.outline(1))).toEqual({
      verbs: [PathVerb.move, PathVerb.line, PathVerb.line, PathVerb.close],
      points: [100, 50, 200, 50, 200, 150],
    });
  });

  test('aplica un desplazamiento con palabras de 16 bits y signo negativo', () => {
    const font = parseFont([
      triangle(),
      { kind: 'composite', components: [{ glyph: 0, dx: 300, dy: -300 }] },
    ]);
    expect(values(font.outline(1)).points).toEqual([300, -300, 400, -300, 400, -200]);
  });

  test('aplica una escala uniforme', () => {
    const font = parseFont([
      triangle(),
      { kind: 'composite', components: [{ glyph: 0, scale: 0.5 }] },
    ]);
    expect(values(font.outline(1)).points).toEqual([0, 0, 50, 0, 50, 50]);
  });

  test('aplica escalas independientes de x e y', () => {
    const font = parseFont([
      triangle(),
      { kind: 'composite', components: [{ glyph: 0, xScale: 0.5, yScale: 0.25 }] },
    ]);
    expect(values(font.outline(1)).points).toEqual([0, 0, 50, 0, 50, 25]);
  });

  test('aplica una matriz 2x2 en el orden de la especificación', () => {
    const font = parseFont([
      triangle(),
      { kind: 'composite', components: [{ glyph: 0, matrix: [0, 1, -1, 0] }] },
    ]);
    expect(values(font.outline(1)).points).toEqual([0, 0, 0, 100, -100, 100]);
  });

  test('escala el desplazamiento solo con SCALED_COMPONENT_OFFSET', () => {
    const scaled = parseFont([
      triangle(),
      {
        kind: 'composite',
        components: [{ glyph: 0, scale: 0.5, dx: 20, dy: 10, scaledOffset: true }],
      },
    ]);
    expect(values(scaled.outline(1)).points).toEqual([10, 5, 60, 5, 60, 55]);
    const unscaled = parseFont([
      triangle(),
      {
        kind: 'composite',
        components: [{ glyph: 0, scale: 0.5, dx: 20, dy: 10, unscaledOffset: true }],
      },
    ]);
    expect(values(unscaled.outline(1)).points).toEqual([20, 10, 70, 10, 70, 60]);
  });

  test('coloca un componente por puntos coincidentes', () => {
    const child: TestGlyph = {
      kind: 'simple',
      contours: [[on(10, 10), on(20, 10), on(20, 20)]],
    };
    const font = parseFont([
      triangle(),
      child,
      {
        kind: 'composite',
        components: [{ glyph: 0 }, { glyph: 1, parentPoint: 2, childPoint: 0 }],
      },
    ]);
    expect(values(font.outline(2))).toEqual({
      verbs: [
        PathVerb.move,
        PathVerb.line,
        PathVerb.line,
        PathVerb.close,
        PathVerb.move,
        PathVerb.line,
        PathVerb.line,
        PathVerb.close,
      ],
      points: [0, 0, 100, 0, 100, 100, 100, 100, 110, 100, 110, 110],
    });
  });

  test('coloca por puntos coincidentes después de escalar el componente', () => {
    const child: TestGlyph = {
      kind: 'simple',
      contours: [[on(10, 10), on(20, 10), on(20, 20)]],
    };
    const font = parseFont([
      triangle(),
      child,
      {
        kind: 'composite',
        components: [{ glyph: 0 }, { glyph: 1, parentPoint: 2, childPoint: 0, scale: 0.5 }],
      },
    ]);
    expect(values(font.outline(2)).points).toEqual([
      0, 0, 100, 0, 100, 100, 100, 100, 105, 100, 105, 105,
    ]);
  });

  test('admite argumentos de palabras en la colocación por puntos', () => {
    const child: TestGlyph = {
      kind: 'simple',
      contours: [[on(10, 10), on(20, 10), on(20, 20)]],
    };
    const font = parseFont([
      triangle(),
      child,
      {
        kind: 'composite',
        components: [{ glyph: 0 }, { glyph: 1, parentPoint: 2, childPoint: 0, forceWords: true }],
      },
    ]);
    expect(values(font.outline(2)).points).toEqual([
      0, 0, 100, 0, 100, 100, 100, 100, 110, 100, 110, 110,
    ]);
  });

  test('anida glifos compuestos dentro del tope', () => {
    const font = parseFont([
      triangle(),
      { kind: 'composite', components: [{ glyph: 0, dx: 10 }] },
      { kind: 'composite', components: [{ glyph: 1, dx: 10 }] },
      { kind: 'composite', components: [{ glyph: 2, dx: 10 }] },
    ]);
    expect(values(font.outline(3)).points).toEqual([30, 0, 130, 0, 130, 100]);
  });

  test('salta un componente roto si queda algún componente válido', () => {
    const font = parseFont([
      triangle(),
      {
        kind: 'composite',
        components: [
          { glyph: 99, dx: 50, dy: 50 },
          { glyph: 0, dx: 100 },
        ],
      },
    ]);
    expect(values(font.outline(1)).points).toEqual([100, 0, 200, 0, 200, 100]);
  });

  test('salta un componente cuyo glifo está corrupto', () => {
    const font = parseFont([
      triangle(),
      { kind: 'raw', data: Uint8Array.of(255) },
      { kind: 'composite', components: [{ glyph: 1 }, { glyph: 0, dx: 10 }] },
    ]);
    expect(values(font.outline(2)).points).toEqual([10, 0, 110, 0, 110, 100]);
    expect(() => font.outline(1)).toThrow(FontError);
  });

  test('falla si todos los componentes de un compuesto están rotos', () => {
    const font = parseFont([triangle(), { kind: 'composite', components: [{ glyph: 99 }] }]);
    expect(() => font.outline(1)).toThrow(FontError);
  });

  test('detecta ciclos de glifos compuestos', () => {
    const self = parseFont([{ kind: 'composite', components: [{ glyph: 0 }] }]);
    expect(() => self.outline(0)).toThrow(FontError);
    const cycle = parseFont([
      { kind: 'composite', components: [{ glyph: 1 }] },
      { kind: 'composite', components: [{ glyph: 0 }] },
    ]);
    expect(() => cycle.outline(0)).toThrow(FontError);
  });

  test('un ciclo falla aunque haya otro componente válido', () => {
    const font = parseFont([
      triangle(),
      { kind: 'composite', components: [{ glyph: 1 }] },
      { kind: 'composite', components: [{ glyph: 0 }, { glyph: 1 }] },
    ]);
    expect(() => font.outline(2)).toThrow(FontError);
  });

  test('corta el anidamiento que supera el tope de profundidad', () => {
    const glyphs: TestGlyph[] = [];
    for (let index = 0; index < 20; index++) {
      glyphs.push({ kind: 'composite', components: [{ glyph: index + 1 }] });
    }
    glyphs.push(triangle());
    const font = parseFont(glyphs);
    expect(() => font.outline(0)).toThrow(FontError);
  });

  test('corta el total de componentes de un glifo compuesto', () => {
    const components = Array.from({ length: 10_001 }, () => ({ glyph: 0 }));
    const font = parseFont([{ kind: 'empty' }, { kind: 'composite', components }]);
    expect(() => font.outline(1)).toThrow(FontError);
  });

  test('corta el total de puntos expandidos de un glifo compuesto', () => {
    const points = Array.from({ length: 40_000 }, () => on(0, 0));
    const manyPoints: TestGlyph = { kind: 'simple', contours: [points] };
    const font = parseFont([
      manyPoints,
      {
        kind: 'composite',
        components: [{ glyph: 0 }, { glyph: 0 }, { glyph: 0 }, { glyph: 0 }],
      },
    ]);
    expect(() => font.outline(1)).toThrow(FontError);
  });
});

describe('Tabla loca', () => {
  test('una entrada decreciente se lee hasta el final de glyf', () => {
    const font = parseFont(
      [
        { kind: 'raw', data: new Uint8Array(10) },
        { kind: 'raw', data: new Uint8Array(10) },
      ],
      {
        locaFormat: 'long',
        locaOffsets: [0, 12, 8],
      },
    );
    expect(values(font.outline(0))).toEqual({ verbs: [], points: [] });
    expect(values(font.outline(1))).toEqual({ verbs: [], points: [] });
  });

  test('una entrada fuera de glyf solo rompe ese glifo', () => {
    const font = parseFont(
      [
        { kind: 'raw', data: new Uint8Array(10) },
        { kind: 'raw', data: new Uint8Array(10) },
      ],
      {
        locaFormat: 'long',
        locaOffsets: [0, 1000, 1010],
      },
    );
    expect(values(font.outline(0))).toEqual({ verbs: [], points: [] });
    expect(() => font.outline(1)).toThrow(FontError);
  });

  test('una entrada vacía dentro de glyf devuelve un contorno vacío', () => {
    const font = parseFont(
      [
        { kind: 'raw', data: new Uint8Array(10) },
        { kind: 'raw', data: new Uint8Array(10) },
      ],
      {
        locaFormat: 'long',
        locaOffsets: [0, 10, 10],
      },
    );
    expect(values(font.outline(1))).toEqual({ verbs: [], points: [] });
  });
});

describe('Tabla hmtx', () => {
  test('los glifos más allá de numberOfHMetrics usan el último avance', () => {
    const glyphs = Array.from({ length: 5 }, () => ({ kind: 'empty' as const }));
    const font = parseFont(glyphs, { advances: [500, 600, 700] });
    expect(font.advanceWidth(0)).toBe(500);
    expect(font.advanceWidth(1)).toBe(600);
    expect(font.advanceWidth(2)).toBe(700);
    expect(font.advanceWidth(3)).toBe(700);
    expect(font.advanceWidth(4)).toBe(700);
    expect(font.advanceWidth(5)).toBe(0);
    expect(font.advanceWidth(-1)).toBe(0);
    expect(font.advanceWidth(1.5)).toBe(0);
    const fewer = parseFont(glyphs, { advances: [500, 600] });
    expect([0, 1, 2, 3, 4].map((glyph) => fewer.advanceWidth(glyph))).toEqual([
      500, 600, 600, 600, 600,
    ]);
  });

  test('una tabla hmtx truncada deja todos los avances a cero', () => {
    const bytes = buildTrueTypeFont({
      glyphs: [triangle(), triangle()],
      advances: [500, 600],
      tableOverrides: { hmtx: Uint8Array.of(0, 10) },
    });
    const font = parseTrueType(bytes);
    expect(font.advanceWidth(0)).toBe(0);
    expect(font.advanceWidth(1)).toBe(0);
  });

  test('una cabecera hhea sin métricas deja todos los avances a cero', () => {
    const bytes = buildTrueTypeFont({
      glyphs: [triangle()],
      advances: [500],
      tableOverrides: { hhea: new Uint8Array(36) },
    });
    const font = parseTrueType(bytes);
    expect(font.advanceWidth(0)).toBe(0);
  });
});

describe('Tabla post', () => {
  test('el formato 1 usa los nombres estándar de Macintosh', () => {
    const glyphs = Array.from({ length: 40 }, () => ({ kind: 'empty' as const }));
    const font = parseFont(glyphs, { post: { version: 1 } });
    expect(font.glyphForName('space')).toBe(3);
    expect(font.glyphForName('A')).toBe(36);
    expect(font.glyphForName('a')).toBeUndefined();
  });

  test('el formato 1 llega hasta los 258 nombres estándar', () => {
    const glyphs = Array.from({ length: 300 }, () => ({ kind: 'empty' as const }));
    const font = parseFont(glyphs, { post: { version: 1 } });
    expect(font.glyphForName('a')).toBe(68);
    expect(font.glyphForName('dcroat')).toBe(257);
    expect(font.glyphForName('inventado')).toBeUndefined();
  });

  test('el formato 2 combina nombres estándar y cadenas propias', () => {
    const glyphs = Array.from({ length: 5 }, () => ({ kind: 'empty' as const }));
    const font = parseFont(glyphs, {
      post: { version: 2, names: ['.notdef', 'space', 'A', 'myGlyph', 'uni0042.alt'] },
    });
    expect(font.glyphForName('.notdef')).toBe(0);
    expect(font.glyphForName('space')).toBe(1);
    expect(font.glyphForName('A')).toBe(2);
    expect(font.glyphForName('myGlyph')).toBe(3);
    expect(font.glyphForName('uni0042.alt')).toBe(4);
    expect(font.glyphForName('B')).toBeUndefined();
  });

  test('el formato 2 solo nombra los glifos que declara', () => {
    const glyphs = Array.from({ length: 5 }, () => ({ kind: 'empty' as const }));
    const font = parseFont(glyphs, { post: { version: 2, names: ['A', 'B'] } });
    expect(font.glyphForName('A')).toBe(0);
    expect(font.glyphForName('B')).toBe(1);
    expect(font.glyphForName('space')).toBeUndefined();
  });

  test('el formato 3 no tiene nombres', () => {
    const font = parseFont([triangle(), triangle()], { post: { version: 3 } });
    expect(font.glyphForName('A')).toBeUndefined();
  });

  test('una tabla post rota no impide usar la fuente', () => {
    const post = new Uint8Array(34);
    const view = new DataView(post.buffer);
    view.setUint32(0, 0x00020000, false);
    view.setUint16(32, 3, false);
    const bytes = buildTrueTypeFont({
      glyphs: [triangle(), triangle(), triangle()],
      tableOverrides: { post },
    });
    const font = parseTrueType(bytes);
    expect(font.glyphForName('A')).toBeUndefined();
    expect(values(font.outline(0)).points).toEqual([0, 0, 100, 0, 100, 100]);
  });

  test('rechaza nombres propios truncados sin romper la fuente', () => {
    const post = new Uint8Array(42);
    const view = new DataView(post.buffer);
    view.setUint32(0, 0x00020000, false);
    view.setUint16(32, 1, false);
    view.setUint16(34, 258, false);
    post[36] = 20;
    post[37] = 65;
    post[38] = 66;
    post[39] = 67;
    const font = parseFont([triangle()], { tableOverrides: { post } });
    expect(font.glyphForName('ABC')).toBeUndefined();
    expect(values(font.outline(0)).points).toEqual([0, 0, 100, 0, 100, 100]);
  });
});

describe('Fuentes truncadas', () => {
  test('parseTrueType y outline solo lanzan FontError al truncar por cada byte', () => {
    const bytes = buildTrueTypeFont({
      glyphs: [
        { kind: 'simple', contours: [[on(0, 0), on(100, 0), off(100, 100), on(0, 100)]] },
        {
          kind: 'composite',
          components: [{ glyph: 0, scale: 0.5, dx: 25, dy: 10, scaledOffset: true }],
        },
        {
          kind: 'simple',
          contours: [
            [on(0, 0), on(50, 0)],
            [on(60, 10), on(90, 10), on(90, 40)],
          ],
        },
        { kind: 'empty' },
      ],
      unitsPerEm: 2048,
      advances: [500, 600, 700],
      post: { version: 2, names: ['.notdef', 'A', 'B', 'C'] },
      cmaps: [
        {
          platform: 3,
          encoding: 1,
          format: 4,
          mappings: [
            [0x41, 1],
            [0x42, 2],
            [0x43, 3],
          ],
        },
        { platform: 3, encoding: 0, format: 0, mappings: [[0x41, 0]] },
      ],
      locaFormat: 'long',
    });
    for (let length = 0; length < bytes.length; length++) {
      const cut = bytes.subarray(0, length);
      let font: TrueTypeFont | undefined;
      try {
        font = parseTrueType(cut);
      } catch (error) {
        expect(error).toBeInstanceOf(FontError);
        continue;
      }
      expect(font).toBeDefined();
      if (font === undefined) continue;
      font.glyphForName('A');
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

  test('una fuente truncada con ciclos nunca cuelga', () => {
    const bytes = buildTrueTypeFont({
      glyphs: [
        { kind: 'composite', components: [{ glyph: 1 }] },
        { kind: 'composite', components: [{ glyph: 0 }] },
      ],
      cmaps: [{ platform: 3, encoding: 1, format: 0, mappings: [[0x41, 0]] }],
    });
    for (let length = 0; length < bytes.length; length++) {
      const cut = bytes.subarray(0, length);
      let font: TrueTypeFont | undefined;
      try {
        font = parseTrueType(cut);
      } catch (error) {
        expect(error).toBeInstanceOf(FontError);
        continue;
      }
      if (font === undefined) continue;
      for (let glyph = 0; glyph < font.glyphCount; glyph++) {
        try {
          font.outline(glyph);
        } catch (error) {
          expect(error).toBeInstanceOf(FontError);
        }
      }
    }
  });
});

test('un contorno vacío no invalida los demás contornos del glifo', () => {
  const data = Uint8Array.of(
    ...[0, 2, 0, 0, 0, 0, 0, 0, 0, 0],
    ...[0, 2, 0, 2, 0, 0],
    ...[0x37, 0x37, 0x37],
    ...[1, 10, 10],
    ...[1, 10, 10],
  );
  const font = parseTrueType(buildTrueTypeFont({ glyphs: [{ kind: 'raw', data }] }));
  expect(Array.from(font.outline(0).verbs)).toEqual([0, 1, 1, 4]);
});
