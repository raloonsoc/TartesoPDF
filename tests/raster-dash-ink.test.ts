import { describe, expect, test } from 'bun:test';
import type { PaintOptions } from '../src/raster/composite.ts';
import { preparePattern, skipLength } from '../src/raster/dash-pattern.ts';
import type { PixelSource } from '../src/raster/paint-source.ts';
import { type Matrix, type Path, PathVerb } from '../src/raster/path.ts';
import { type StrokeStyle, strokePath } from '../src/raster/stroke.ts';
import { type Color, createSurface, type Surface } from '../src/raster/surface.ts';

const WHITE: Color = { red: 255, green: 255, blue: 255 };
const BLACK: Color = { red: 0, green: 0, blue: 0 };
const IDENTITY: Matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
const SQUEEZED: Matrix = { a: 0.001, b: 0, c: 0, d: 1, e: 0, f: 0 };
const LEVEL = 1.5 / 255;
const VISIBLE_STEP = 0.03;

type Point = readonly [number, number];

function polyline(...points: readonly Point[]): Path {
  return {
    verbs: Uint8Array.from(points, (_, index) => (index === 0 ? PathVerb.move : PathVerb.line)),
    points: Float64Array.from(points.flat()),
  };
}

function style(
  lengths: readonly number[],
  cap: StrokeStyle['cap'] = 'butt',
  width = 10,
): StrokeStyle {
  return { width, cap, join: 'miter', miterLimit: 4, dash: { lengths, phase: 0 } };
}

function stroke(
  path: Path,
  strokeStyle: StrokeStyle,
  matrix: Matrix = IDENTITY,
  width = 40,
  height = 40,
  paint?: PaintOptions,
): Surface {
  const surface = createSurface(width, height, WHITE);
  strokePath(surface, path, strokeStyle, matrix, BLACK, undefined, paint);
  return surface;
}

function ink(surface: Surface, x: number, y: number): number {
  return (255 - (surface.pixels[(y * surface.width + x) * 4] ?? 255)) / 255;
}

function expectRowInk(surface: Surface, y: number, expected: number, tolerance = LEVEL): void {
  for (let x = 2; x < surface.width - 2; x++) {
    expect(Math.abs(ink(surface, x, y) - expected)).toBeLessThanOrEqual(tolerance);
  }
}

const line = polyline([0, 20], [40, 20]);
const squeezedLine = polyline([0, 20], [40_000, 20]);

describe('guiones mucho más finos que un píxel', () => {
  test.each([
    ['un cuarto', [0.001, 0.003], 0.25],
    ['tres cuartos', [0.03, 0.01], 0.75],
    ['de longitud impar, repetidos dos veces', [0.01, 0.03, 0.01], 0.5],
  ])('pinta la proporción de tinta de unos guiones %s', (_name, lengths, expected) => {
    const surface = stroke(line, style(lengths));
    expectRowInk(surface, 20, expected);
    expect(ink(surface, 20, 14)).toBe(0);
  });

  test.each([
    ['cuadrados', 'square' as const, [20, 60], (20 + 10) / 80],
    ['redondos', 'round' as const, [20, 60], (20 + (Math.PI / 4) * 10) / 80],
    ['cuadrados que se solapan', 'square' as const, [2, 6], 1],
    [
      'redondos que se solapan',
      'round' as const,
      [2, 6],
      (2 + (6 * 4 + 2 * 25 * Math.asin(0.6)) / 10) / 8,
    ],
  ])('suma la tinta de los remates %s', (_name, cap, lengths, expected) => {
    expectRowInk(stroke(squeezedLine, style(lengths, cap), SQUEEZED), 20, expected);
  });

  test('un guion de longitud cero sin remate no pinta nada', () => {
    expect(ink(stroke(line, style([0, 0.01])), 20, 20)).toBe(0);
  });

  test('un trazo de anchura cero conserva la proporción', () => {
    const surface = stroke(polyline([0, 20.5], [40, 20.5]), style([0.001, 0.003], 'butt', 0));
    expectRowInk(surface, 20, 0.25);
  });

  test('respeta la opacidad del trazo', () => {
    const paint: PaintOptions = {
      opacity: 0.5,
      blendMode: 'normal',
      softMask: undefined,
      knockout: undefined,
    };
    const surface = stroke(line, style([0.01, 0.01]), IDENTITY, 40, 40, paint);
    expectRowInk(surface, 20, 0.25);
  });

  test('el paso de guiones dibujados a proporción de tinta no se nota', () => {
    const above = stroke(line, style([0.126 / 4, (0.126 * 3) / 4]));
    const below = stroke(line, style([0.124 / 4, (0.124 * 3) / 4]));
    expectRowInk(above, 20, 0.25, VISIBLE_STEP);
    expectRowInk(below, 20, 0.25);
  });

  test('decide por la longitud en píxeles de cada tramo y conserva la fase de los visibles', () => {
    const matrix = { ...IDENTITY, a: 0.01 };
    const corner = polyline([0, 120], [1003, 120], [1003, 250]);
    const surface = stroke(corner, style([4, 4], 'butt', 200), matrix, 40, 260);
    expect(Math.abs(ink(surface, 4, 120) - 0.5)).toBeLessThanOrEqual(LEVEL);
    for (let y = 221; y < 245; y++) {
      expect(ink(surface, 10, y)).toBe((y + 883) % 8 < 4 ? 1 : 0);
    }
  });
});

test('cientos de trazos atenuados que cubren la página se pintan a tiempo', () => {
  const side = 1000;
  const surface = createSurface(side, side, WHITE);
  const across = polyline([0, side / 2], [side, side / 2]);
  const dashed = style([0.001, 0.003], 'butt', 2 * side);
  strokePath(surface, across, dashed, IDENTITY, BLACK);
  expectRowInk(surface, 0, 0.25);
  for (let index = 0; index < 300; index++) {
    strokePath(surface, across, dashed, IDENTITY, BLACK);
  }
  expect(ink(surface, 500, 999)).toBeGreaterThan(0.99);
}, 2000);

describe('un trazo que mezcla tramos densos y visibles', () => {
  const squeezedX: Matrix = { ...IDENTITY, a: 0.01 };
  const corner = polyline([0, 120], [1003, 120], [1003, 250]);
  const half: PaintOptions = {
    opacity: 0.5,
    blendMode: 'normal',
    softMask: undefined,
    knockout: undefined,
  };
  const source: PixelSource = {
    sample(_x, _y, out) {
      out.set([0, 0, 0, 0.5]);
    },
  };

  const overlapping = polyline([0, 120], [1100, 120], [1100, 250]);
  const expectedInk = [
    ['un guion visible', 10, 228, 0.5],
    ['un hueco visible', 10, 232, 0],
    ['el tramo denso', 5, 120, 0.25],
    ['un guion visible sobre el denso', 10, 204, 0.5],
    ['un hueco visible sobre el denso', 10, 208, 0.25],
  ] as const;

  function expectComposedOnce(surface: Surface): void {
    for (const [name, x, y, expected] of expectedInk) {
      expect(Math.abs(ink(surface, x, y) - expected), name).toBeLessThanOrEqual(LEVEL);
    }
  }

  test('se compone una sola vez con la opacidad del pintado', () => {
    expectComposedOnce(stroke(overlapping, style([4, 4], 'butt', 200), squeezedX, 40, 260, half));
  });

  test('se compone una sola vez con un patrón de píxeles', () => {
    const surface = createSurface(40, 260, WHITE);
    const dashed = style([4, 4], 'butt', 200);
    strokePath(surface, overlapping, dashed, squeezedX, BLACK, undefined, undefined, source);
    expectComposedOnce(surface);
  });

  test('conserva la unión si un hueco nulo cae justo en el vértice', () => {
    const upwards = polyline([1000, 250], [1000, 130], [0, 130]);
    const surface = stroke(upwards, style([8, 0], 'butt', 200), squeezedX, 40, 260);
    expect(ink(surface, 10, 80)).toBeGreaterThan(1 - LEVEL);
  });

  test('no inventa una unión si el hueco termina justo en el vértice', () => {
    const gapEnding = polyline([0, 120], [1000, 120], [1000, 250]);
    const surface = stroke(gapEnding, style([4, 4], 'butt', 200), squeezedX, 40, 260);
    expect(ink(surface, 10, 110)).toBe(0);
  });

  test('no inventa una unión si el hueco empieza justo en el vértice', () => {
    const squeezedY: Matrix = { ...IDENTITY, d: 0.01 };
    const turned = polyline([120, 0], [120, 1100], [250, 1100]);
    const surface = stroke(turned, style([4, 4], 'butt', 200), squeezedY, 260, 40);
    expect(ink(surface, 110, 11)).toBe(0);
  });

  test('no inventa la unión del cierre si el trazo empieza en un hueco', () => {
    const rectangle: Path = {
      verbs: Uint8Array.of(0, 1, 1, 1, PathVerb.close),
      points: Float64Array.of(0, 120, 1004, 120, 1004, 420, 0, 420),
    };
    const gapFirst = { ...style([4, 4], 'butt', 200), dash: { lengths: [4, 4], phase: 4 } };
    const surface = stroke(rectangle, gapFirst, { ...squeezedX, e: 5 }, 40, 540);
    expect(ink(surface, 4, 30)).toBe(0);
  });

  test('conserva la unión cuando el guion atraviesa el vértice', () => {
    const surface = stroke(corner, style([8, 0], 'butt', 200), squeezedX, 40, 260);
    expect(ink(surface, 10, 110)).toBeGreaterThan(1 - LEVEL);
  });

  test('conserva la unión del cierre entre un tramo visible y uno denso', () => {
    const rectangle: Path = {
      verbs: Uint8Array.of(0, 1, 1, 1, PathVerb.close),
      points: Float64Array.of(0, 120, 1003, 120, 1003, 420, 0, 420),
    };
    const moved = { ...squeezedX, e: 5 };
    const surface = stroke(rectangle, style([8, 0], 'butt', 200), moved, 40, 540);
    expect(ink(surface, 4, 30)).toBeGreaterThan(1 - LEVEL);
  });
});

describe('la proporción de tinta es cobertura', () => {
  test('en un grupo knockout no borra lo pintado en los huecos', () => {
    const surface = createSurface(40, 40, { red: 255, green: 0, blue: 0 });
    const paint: PaintOptions = {
      opacity: 1,
      blendMode: 'normal',
      softMask: undefined,
      knockout: { surface: createSurface(40, 40, WHITE) },
    };
    strokePath(surface, line, style([0.01, 0.01]), IDENTITY, BLACK, undefined, paint);
    const offset = (20 * 40 + 20) * 4;
    expect([...surface.pixels.subarray(offset, offset + 3)]).toEqual([128, 0, 0]);
  });
});

describe('topes de los guiones', () => {
  test.each([0.124, 0.125, 0.5])(
    'al agotarse con un periodo de %p px conserva la proporción',
    (period) => {
      const longLine = polyline([0, 20], [1_200_000 * period, 20]);
      expectRowInk(stroke(longLine, style([period / 2, period / 2])), 20, 0.5);
    },
  );

  test('cuentan los guiones emitidos aunque un tramo denso haya movido la fase', () => {
    const verbs: number[] = [];
    const points: number[] = [];
    for (let copy = 0; copy < 10_600; copy++) {
      verbs.push(PathVerb.move, PathVerb.line, PathVerb.line);
      points.push(0, 0, 6, 0, 6, 2);
    }
    const lengths = [...new Array<number>(199).fill(0), 8];
    let charged = 0;
    strokePath(
      createSurface(10, 10, WHITE),
      { verbs: Uint8Array.from(verbs), points: Float64Array.from(points) },
      { ...style(lengths, 'square', 1), dash: { lengths, phase: 1 } },
      { ...IDENTITY, a: 0.01 },
      BLACK,
      undefined,
      undefined,
      undefined,
      (units) => {
        charged += units;
      },
    );
    expect(charged).toBeLessThan(10_000_000);
  });

  test('un patrón larguísimo sobre muchos vértices no cuesta su producto', () => {
    const vertices: [number, number][] = [];
    for (let index = 0; index < 60_000; index++) vertices.push([index % 2, 20]);
    const lengths = new Array<number>(100_000).fill(0.000001);
    const surface = stroke(polyline(...vertices), style(lengths, 'butt', 2));
    expect(ink(surface, 0, 20)).toBeGreaterThan(0);
  });
});

describe('el presupuesto de un trazo con guiones', () => {
  test.each([
    ['densos', [0.01, 0.01], 1],
    ['pintados a proporción al agotar el tope', [1, 1], 300],
  ])('cobra pieza a pieza el contorno de los tramos %s', (_name, lengths, length) => {
    const verbs: number[] = [];
    const points: number[] = [];
    for (let copy = 0; copy < 2000; copy++) {
      verbs.push(PathVerb.move, PathVerb.line);
      points.push(0, 20, length, 20);
    }
    const limit = 200_000;
    let charged = 0;
    const paint = () =>
      strokePath(
        createSurface(10, 40, WHITE),
        { verbs: Uint8Array.from(verbs), points: Float64Array.from(points) },
        style(lengths, 'round', 200),
        IDENTITY,
        BLACK,
        undefined,
        undefined,
        undefined,
        (units) => {
          charged += units;
          if (charged > limit) throw new Error('presupuesto');
        },
      );
    expect(paint).toThrow('presupuesto');
    expect(charged).toBeLessThan(limit + 5000);
  });

  test('una página con muchas líneas de puntos sigue siendo de puntos', () => {
    const verbs: number[] = [];
    const points: number[] = [];
    for (let row = 0; row < 320; row++) {
      verbs.push(PathVerb.move, PathVerb.line);
      points.push(0, 4 * row + 0.5, 2400, 4 * row + 0.5);
    }
    const path = { verbs: Uint8Array.from(verbs), points: Float64Array.from(points) };
    const dotted = style([0, 4], 'round', 1);
    const single = stroke(polyline([0, 0.5], [2400, 0.5]), dotted, IDENTITY, 8, 4);
    const page = stroke(path, dotted, IDENTITY, 8, 1280);
    for (let x = 0; x < 8; x++) expect(ink(page, x, 640)).toBeCloseTo(ink(single, x, 0), 5);
  });
});

describe('avanzar la fase por un tramo denso', () => {
  test('no se salta un guion de longitud cero situado en el límite', () => {
    const pattern = preparePattern([4, 4, 0, 8], 0);
    if (pattern === undefined) throw new Error('patrón inválido');
    expect(skipLength(pattern, 0, 4, 8)).toEqual({ index: 2, remaining: 0 });
    expect(skipLength(pattern, 2, 0, 16)).toEqual({ index: 2, remaining: 0 });
  });
});

test('en una superficie por franjas los guiones finos solo se pintan en las filas propias', () => {
  const dashes = style([0.001, 0.003], 'butt', 40);
  const path = polyline([0, 32], [40, 32]);
  const whole = stroke(path, dashes, IDENTITY, 40, 64);
  const striped: Surface = {
    ...createSurface(40, 64, WHITE),
    stripes: { index: 1, count: 2, offset: 0 },
  };

  strokePath(striped, path, dashes, IDENTITY, BLACK);

  expect(ink(striped, 20, 24)).toBe(ink(whole, 20, 24));
  expect(ink(striped, 20, 24)).toBeGreaterThan(0);
  expect(ink(whole, 20, 40)).toBeGreaterThan(0);
  expect(ink(striped, 20, 40)).toBe(0);
});

test('seiscientos mil guiones visibles se dibujan uno a uno', () => {
  const rows = 6000;
  const lastRow = 100;
  const heights = Array.from({ length: rows }, (_, row) =>
    row === rows - 1 ? lastRow : row % lastRow,
  );
  const commands = heights.map((height): readonly Point[] => [
    [0, height + 0.5],
    [200, height + 0.5],
  ]);
  const path: Path = {
    verbs: Uint8Array.from(commands.flatMap(() => [PathVerb.move, PathVerb.line])),
    points: Float64Array.from(commands.flat(2)),
  };
  const surface = stroke(path, style([1, 1], 'butt', 1), IDENTITY, 200, lastRow + 1);

  for (const height of [0, 50, lastRow]) {
    for (const column of [0, 10, 198]) {
      expect(ink(surface, column, height)).toBeCloseTo(1, 2);
      expect(ink(surface, column + 1, height)).toBeCloseTo(0, 2);
    }
  }
});
