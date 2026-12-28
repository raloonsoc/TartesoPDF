import { describe, expect, test } from 'bun:test';
import { type Matrix, type Path, PathVerb } from '../src/raster/path.ts';
import { type Color, createSurface, type Surface } from '../src/raster/surface.ts';
import { type StrokeStyle, strokePath } from '../src/raster/stroke.ts';

const WHITE: Color = { red: 255, green: 255, blue: 255 };
const BLACK: Color = { red: 0, green: 0, blue: 0 };
const IDENTITY: Matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

const COVERAGE_ROUNDING = 0.5 / 255;
const FLOAT_SLACK = 1e-6;
const ROUND_TOLERANCE_PX = 0.02;
const MIN_ROUND_SIDES = 8;
const MAX_ROUND_SIDES = 128;
const QUARTER_TURN = Math.PI / 4;
const CIRCLE_AREA = Math.PI;

type Point = readonly [number, number];

function buildPath(...commands: (readonly [number, ...Point[]])[]): Path {
  const verbs: number[] = [];
  const points: number[] = [];
  for (const command of commands) {
    verbs.push(command[0]);
    for (let index = 1; index < command.length; index++) {
      const point = command[index];
      if (point === undefined || typeof point === 'number') continue;
      points.push(point[0], point[1]);
    }
  }
  return { verbs: Uint8Array.from(verbs), points: Float64Array.from(points) };
}

function polyline(...points: readonly Point[]): Path {
  const [first, ...rest] = points;
  if (first === undefined) return buildPath();
  const commands: (readonly [number, ...Point[]])[] = [[PathVerb.move, first]];
  for (const point of rest) commands.push([PathVerb.line, point]);
  return buildPath(...commands);
}

function closedPolygon(...points: readonly Point[]): Path {
  const [first, ...rest] = points;
  if (first === undefined) return buildPath();
  const commands: (readonly [number, ...Point[]])[] = [[PathVerb.move, first]];
  for (const point of rest) commands.push([PathVerb.line, point]);
  commands.push([PathVerb.close]);
  return buildPath(...commands);
}

function circle(centerX: number, centerY: number, radius: number): Path {
  const kappa = 0.5522847498307936;
  const offset = kappa * radius;
  return buildPath(
    [PathVerb.move, [centerX + radius, centerY]],
    [
      PathVerb.cubic,
      [centerX + radius, centerY + offset],
      [centerX + offset, centerY + radius],
      [centerX, centerY + radius],
    ],
    [
      PathVerb.cubic,
      [centerX - offset, centerY + radius],
      [centerX - radius, centerY + offset],
      [centerX - radius, centerY],
    ],
    [
      PathVerb.cubic,
      [centerX - radius, centerY - offset],
      [centerX - offset, centerY - radius],
      [centerX, centerY - radius],
    ],
    [
      PathVerb.cubic,
      [centerX + offset, centerY - radius],
      [centerX + radius, centerY - offset],
      [centerX + radius, centerY],
    ],
    [PathVerb.close],
  );
}

function style(overrides: Partial<StrokeStyle> = {}): StrokeStyle {
  return {
    width: 2,
    cap: 'butt',
    join: 'miter',
    miterLimit: 4,
    dash: { lengths: [], phase: 0 },
    ...overrides,
  };
}

function surfaceArea(surface: Surface): number {
  let area = 0;
  for (let index = 0; index < surface.pixels.length; index += 4) {
    area += (255 - (surface.pixels[index] ?? 255)) / 255;
  }
  return area;
}

function areaTolerance(surface: Surface): number {
  return surface.width * surface.height * COVERAGE_ROUNDING + FLOAT_SLACK;
}

function redAt(surface: Surface, x: number, y: number): number {
  return surface.pixels[(y * surface.width + x) * 4] ?? -1;
}

function coverageAt(surface: Surface, x: number, y: number): number {
  return (255 - redAt(surface, x, y)) / 255;
}

function roundSides(radiusPx: number): number {
  if (!(radiusPx > ROUND_TOLERANCE_PX)) return MIN_ROUND_SIDES;
  const angle = 2 * Math.acos(1 - ROUND_TOLERANCE_PX / radiusPx);
  if (!(angle > 0)) return MAX_ROUND_SIDES;
  const sides = Math.ceil((Math.PI * 2) / angle);
  return Math.min(MAX_ROUND_SIDES, Math.max(MIN_ROUND_SIDES, sides));
}

function regularPolygonArea(sides: number, radius: number): number {
  return (sides / 2) * radius * radius * Math.sin((Math.PI * 2) / sides);
}

function roundAreaDeficit(radius: number): number {
  return Math.PI * radius * radius - regularPolygonArea(roundSides(radius), radius);
}

function roundSectorTolerance(radius: number, fraction: number): number {
  return roundAreaDeficit(radius) * fraction + COVERAGE_ROUNDING + FLOAT_SLACK;
}

function expectNear(actual: number, expected: number, tolerance: number): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tolerance);
}

function stroke(
  path: Path,
  strokeStyle: StrokeStyle,
  matrix: Matrix = IDENTITY,
  width = 24,
  height = 24,
): Surface {
  const surface = createSurface(width, height, WHITE);
  strokePath(surface, path, strokeStyle, matrix, BLACK);
  return surface;
}

describe('trazos rectos y remates', () => {
  const line = polyline([5, 5], [15, 5]);

  test('remate butt: rectángulo exacto de 10 × 2', () => {
    const surface = stroke(line, style({ cap: 'butt' }), IDENTITY, 20, 10);
    expect(surfaceArea(surface)).toBeCloseTo(20, 5);
    expect(redAt(surface, 5, 4)).toBe(0);
    expect(redAt(surface, 14, 5)).toBe(0);
    expect(redAt(surface, 4, 4)).toBe(255);
    expect(redAt(surface, 15, 4)).toBe(255);
  });

  test('remate square prolonga el trazo medio grosor por cada extremo', () => {
    const surface = stroke(line, style({ cap: 'square' }), IDENTITY, 20, 10);
    expect(surfaceArea(surface)).toBeCloseTo(24, 5);
    expect(redAt(surface, 4, 4)).toBe(0);
    expect(redAt(surface, 15, 5)).toBe(0);
    expect(redAt(surface, 16, 4)).toBe(255);
  });

  test('remate round añade dos semicírculos de radio medio grosor', () => {
    const surface = stroke(line, style({ cap: 'round' }), IDENTITY, 20, 10);
    const tolerance = areaTolerance(surface) + roundAreaDeficit(1);
    expectNear(surfaceArea(surface), 20 + CIRCLE_AREA, tolerance);
    expectNear(coverageAt(surface, 4, 4), QUARTER_TURN, roundSectorTolerance(1, 0.25));
    expect(redAt(surface, 3, 4)).toBe(255);
  });
});

describe('uniones', () => {
  const corner = polyline([2, 2], [12, 2], [12, 12]);

  test('esquina de 90° con unión de bisel', () => {
    const surface = stroke(corner, style({ join: 'bevel' }), IDENTITY, 16, 16);
    expectNear(surfaceArea(surface), 39.5, areaTolerance(surface));
    expectNear(coverageAt(surface, 12, 1), 0.5, COVERAGE_ROUNDING);
  });

  test('esquina de 90° con unión de inglete si no supera el límite', () => {
    const surface = stroke(corner, style({ join: 'miter', miterLimit: 4 }), IDENTITY, 16, 16);
    expectNear(surfaceArea(surface), 40, areaTolerance(surface));
    expect(redAt(surface, 12, 1)).toBe(0);
  });

  test('inglete que supera el límite se convierte en bisel', () => {
    const surface = stroke(corner, style({ join: 'miter', miterLimit: 1.4 }), IDENTITY, 16, 16);
    expectNear(surfaceArea(surface), 39.5, areaTolerance(surface));
    expectNear(coverageAt(surface, 12, 1), 0.5, COVERAGE_ROUNDING);
  });

  test('esquina de 90° con unión redonda añade un cuarto de círculo', () => {
    const surface = stroke(corner, style({ join: 'round' }), IDENTITY, 16, 16);
    const tolerance = areaTolerance(surface) + roundAreaDeficit(1) * 0.25;
    expectNear(surfaceArea(surface), 39 + QUARTER_TURN, tolerance);
    expectNear(coverageAt(surface, 12, 1), QUARTER_TURN, roundSectorTolerance(1, 0.25));
  });

  test('unión redonda en un giro de 180° es medio disco', () => {
    const retraced = polyline([2, 5], [12, 5], [2, 5]);
    const surface = stroke(retraced, style({ join: 'round' }), IDENTITY, 16, 10);
    const tolerance = areaTolerance(surface) + roundAreaDeficit(1) * 0.5;
    expectNear(surfaceArea(surface), 20 + CIRCLE_AREA * 0.5, tolerance);
    expectNear(coverageAt(surface, 12, 4), QUARTER_TURN, roundSectorTolerance(1, 0.25));
  });

  test('un trazo que recorre dos veces el mismo segmento pinta una sola vez', () => {
    const retraced = stroke(
      polyline([2, 5], [12, 5], [2, 5]),
      style({ join: 'bevel' }),
      IDENTITY,
      16,
      10,
    );
    expectNear(surfaceArea(retraced), 20, areaTolerance(retraced));
    expect(redAt(retraced, 7, 5)).toBe(0);
  });

  test('dos subpaths cruzados en aspa no duplican el área de cruce', () => {
    const crossed = buildPath(
      [PathVerb.move, [2, 2]],
      [PathVerb.line, [12, 12]],
      [PathVerb.move, [2, 12]],
      [PathVerb.line, [12, 2]],
    );
    const surface = stroke(crossed, style(), IDENTITY, 16, 16);
    const expected = 2 * 10 * Math.SQRT2 * 2 - 4;
    expectNear(surfaceArea(surface), expected, areaTolerance(surface));
    expect(redAt(surface, 7, 7)).toBe(0);
  });
});

describe('guiones', () => {
  const line = polyline([0, 5], [20, 5]);

  test('guiones con fase 0 pintan los intervalos impares', () => {
    const surface = stroke(line, style({ dash: { lengths: [4, 2], phase: 0 } }), IDENTITY, 20, 6);
    expectNear(surfaceArea(surface), 28, areaTolerance(surface));
    expect(redAt(surface, 0, 4)).toBe(0);
    expect(redAt(surface, 3, 4)).toBe(0);
    expect(redAt(surface, 4, 4)).toBe(255);
    expect(redAt(surface, 5, 4)).toBe(255);
    expect(redAt(surface, 6, 4)).toBe(0);
    expect(redAt(surface, 18, 4)).toBe(0);
  });

  test('la fase positiva desplaza el comienzo del patrón', () => {
    const surface = stroke(line, style({ dash: { lengths: [4, 2], phase: 2 } }), IDENTITY, 20, 6);
    expectNear(surfaceArea(surface), 28, areaTolerance(surface));
    expect(redAt(surface, 1, 4)).toBe(0);
    expect(redAt(surface, 2, 4)).toBe(255);
    expect(redAt(surface, 4, 4)).toBe(0);
    expect(redAt(surface, 17, 4)).toBe(0);
  });

  test('la fase negativa se normaliza al periodo del patrón', () => {
    const surface = stroke(line, style({ dash: { lengths: [4, 2], phase: -2 } }), IDENTITY, 20, 6);
    expectNear(surfaceArea(surface), 24, areaTolerance(surface));
    expect(redAt(surface, 0, 4)).toBe(255);
    expect(redAt(surface, 2, 4)).toBe(0);
    expect(redAt(surface, 6, 4)).toBe(255);
    expect(redAt(surface, 18, 4)).toBe(255);
  });

  test('un patrón de longitud impar se repite para alternar guiones y huecos', () => {
    const line15 = polyline([0, 5], [15, 5]);
    const odd = stroke(line15, style({ dash: { lengths: [3], phase: 0 } }), IDENTITY, 16, 6);
    const even = stroke(line15, style({ dash: { lengths: [3, 3], phase: 0 } }), IDENTITY, 16, 6);
    expectNear(surfaceArea(odd), 18, areaTolerance(odd));
    expect(surfaceArea(odd)).toBeCloseTo(surfaceArea(even), 5);
    expect(redAt(odd, 0, 4)).toBe(0);
    expect(redAt(odd, 3, 4)).toBe(255);
  });

  test('un guion que dobla la esquina conserva la unión', () => {
    const corner = polyline([2, 2], [10, 2], [10, 10]);
    const surface = stroke(
      corner,
      style({ join: 'miter', miterLimit: 4, dash: { lengths: [12, 4], phase: 0 } }),
      IDENTITY,
      14,
      14,
    );
    expectNear(surfaceArea(surface), 24, areaTolerance(surface));
    expect(redAt(surface, 10, 1)).toBe(0);
    expect(redAt(surface, 9, 4)).toBe(0);
    expect(redAt(surface, 10, 7)).toBe(255);
  });

  test('una línea con 20.000 guiones sigue siendo discontinua', () => {
    const dashedLine = polyline([0, 5], [400, 5]);
    const surface = stroke(
      dashedLine,
      style({ dash: { lengths: [0.01, 0.01], phase: 0 } }),
      IDENTITY,
      400,
      6,
    );
    const area = surfaceArea(surface);
    expect(area).toBeGreaterThan(300);
    expect(area).toBeLessThan(500);
    expect(coverageAt(surface, 100, 4)).toBeGreaterThan(0.25);
    expect(coverageAt(surface, 100, 4)).toBeLessThan(0.75);
  });

  test.each([
    ['vacío', [], 0],
    ['suma cero', [0, 0], 0],
    ['con negativos', [4, -2], 0],
    ['con no finitos', [4, Number.NaN], 0],
    ['con infinito', [Number.POSITIVE_INFINITY, 1], 0],
    ['con fase no finita', [4, 2], Number.NaN],
    ['con fase infinita', [4, 2], Number.POSITIVE_INFINITY],
  ])('un patrón inválido (%s) se traza continuo', (_description, lengths, phase) => {
    const surface = stroke(line, style({ dash: { lengths, phase } }), IDENTITY, 20, 6);
    expectNear(surfaceArea(surface), 40, areaTolerance(surface));
    expect(redAt(surface, 0, 4)).toBe(0);
    expect(redAt(surface, 19, 4)).toBe(0);
  });

  test('guiones diminutos en una línea larguísima se pintan a su proporción de tinta', () => {
    const longLine = polyline([0, 5], [1e9, 5]);
    const surface = stroke(
      longLine,
      style({ dash: { lengths: [0.001, 0.001], phase: 0 } }),
      IDENTITY,
      10,
      10,
    );
    expectNear(surfaceArea(surface), 10, areaTolerance(surface));
    expect(redAt(surface, 0, 4)).toBe(128);
  });

  test('en un subpath cerrado, el primer y el último guion se unen en el cierre', () => {
    const square = closedPolygon([2, 2], [12, 2], [12, 12], [2, 12]);
    const surface = stroke(
      square,
      style({ join: 'miter', miterLimit: 4, dash: { lengths: [100, 1], phase: 0 } }),
      IDENTITY,
      16,
      16,
    );
    expectNear(surfaceArea(surface), 80, areaTolerance(surface));
    expect(redAt(surface, 2, 1)).toBe(0);
    expect(redAt(surface, 1, 2)).toBe(0);
  });
});

describe('longitud cero y remates degenerados', () => {
  test('un trazo de longitud cero con remate redondo pinta un disco', () => {
    const dot = polyline([5, 5], [5, 5]);
    const surface = stroke(dot, style({ width: 4, cap: 'round' }), IDENTITY, 12, 12);
    const tolerance = areaTolerance(surface) + roundAreaDeficit(2);
    expectNear(surfaceArea(surface), CIRCLE_AREA * 4, tolerance);
    expect(redAt(surface, 5, 5)).toBe(0);
    expect(redAt(surface, 0, 0)).toBe(255);
  });

  test('un trazo de longitud cero con remate butt o square no pinta nada', () => {
    const dot = polyline([5, 5], [5, 5]);
    expect(surfaceArea(stroke(dot, style({ width: 4, cap: 'butt' })))).toBe(0);
    expect(surfaceArea(stroke(dot, style({ width: 4, cap: 'square' })))).toBe(0);
  });

  test('un subpath cerrado y degenerado sigue el remate para decidir si pinta', () => {
    const dot = buildPath([PathVerb.move, [5, 5]], [PathVerb.close]);
    const round = stroke(dot, style({ width: 4, cap: 'round' }), IDENTITY, 12, 12);
    const tolerance = areaTolerance(round) + roundAreaDeficit(2);
    expectNear(surfaceArea(round), CIRCLE_AREA * 4, tolerance);
    expect(surfaceArea(stroke(dot, style({ width: 4, cap: 'butt' })))).toBe(0);
  });

  test('un move solo no pinta nada aunque el remate sea redondo', () => {
    const moveOnly = buildPath([PathVerb.move, [5, 5]]);
    expect(surfaceArea(stroke(moveOnly, style({ width: 4, cap: 'round' })))).toBe(0);
  });

  test('un guion de longitud cero con remate redondo pinta discos', () => {
    const surface = stroke(
      polyline([2, 5], [22, 5]),
      style({ cap: 'round', dash: { lengths: [0, 10], phase: 0 } }),
      IDENTITY,
      24,
      10,
    );
    const tolerance = areaTolerance(surface) + 2 * roundAreaDeficit(1.5);
    expectNear(surfaceArea(surface), 2 * CIRCLE_AREA, tolerance);
    expectNear(coverageAt(surface, 1, 4), QUARTER_TURN, roundSectorTolerance(1.5, 0.25));
    expectNear(coverageAt(surface, 12, 4), QUARTER_TURN, roundSectorTolerance(1.5, 0.25));
    expect(redAt(surface, 7, 5)).toBe(255);
  });

  test('un guion de longitud cero con remate square pinta cuadrados orientados', () => {
    const surface = stroke(
      polyline([2, 5], [22, 5]),
      style({ cap: 'square', dash: { lengths: [0, 10], phase: 0 } }),
      IDENTITY,
      24,
      10,
    );
    expectNear(surfaceArea(surface), 8, areaTolerance(surface));
    expect(redAt(surface, 1, 4)).toBe(0);
    expect(redAt(surface, 0, 4)).toBe(255);
    expect(redAt(surface, 11, 5)).toBe(0);

    const diagonal = stroke(
      polyline([4, 4], [20, 20]),
      style({ cap: 'square', dash: { lengths: [0, 100], phase: 0 } }),
      IDENTITY,
      12,
      12,
    );
    expectNear(surfaceArea(diagonal), 4, areaTolerance(diagonal));
    expectNear(coverageAt(diagonal, 3, 3), 0.8284, 0.01);
    expect(redAt(diagonal, 2, 2)).toBe(255);
  });

  test('un guion de longitud cero con remate butt no pinta nada', () => {
    const surface = stroke(
      polyline([2, 5], [22, 5]),
      style({ cap: 'butt', dash: { lengths: [0, 10], phase: 0 } }),
      IDENTITY,
      24,
      10,
    );
    expect(surfaceArea(surface)).toBe(0);
  });
});

describe('grosor y matriz', () => {
  test('width 0 pinta la línea más fina: un píxel de dispositivo', () => {
    const surface = stroke(polyline([2, 5.5], [12, 5.5]), style({ width: 0 }), IDENTITY, 14, 10);
    expectNear(surfaceArea(surface), 10, areaTolerance(surface));
    expect(redAt(surface, 2, 5)).toBe(0);
    expect(redAt(surface, 11, 5)).toBe(0);
    expect(redAt(surface, 1, 5)).toBe(255);
    expect(redAt(surface, 12, 5)).toBe(255);
    expect(redAt(surface, 2, 4)).toBe(255);
  });

  test('width 0 con una matriz que escala sigue midiendo un píxel de dispositivo', () => {
    const matrix: Matrix = { a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 };
    const surface = stroke(polyline([1, 2.75], [6, 2.75]), style({ width: 0 }), matrix, 14, 10);
    expectNear(surfaceArea(surface), 10, areaTolerance(surface));
    expect(redAt(surface, 2, 5)).toBe(0);
    expect(redAt(surface, 11, 5)).toBe(0);
    expect(redAt(surface, 12, 5)).toBe(255);
  });

  test('width negativo o no finito no pinta nada', () => {
    const line = polyline([2, 5], [12, 5]);
    expect(surfaceArea(stroke(line, style({ width: -1 })))).toBe(0);
    expect(surfaceArea(stroke(line, style({ width: Number.NaN })))).toBe(0);
    expect(surfaceArea(stroke(line, style({ width: Number.POSITIVE_INFINITY })))).toBe(0);
  });

  test('un grosor pequeño positivo mantiene la cobertura exacta sin engordar', () => {
    const surface = stroke(polyline([0, 5], [10, 5]), style({ width: 0.1 }), IDENTITY, 10, 6);
    expectNear(surfaceArea(surface), 1, areaTolerance(surface));
    expect(redAt(surface, 0, 4)).toBe(242);
    expect(redAt(surface, 0, 5)).toBe(242);
    expect(redAt(surface, 0, 3)).toBe(255);
  });

  test('una matriz con escala desigual deforma la pluma en cada dirección', () => {
    const matrix: Matrix = { a: 4, b: 0, c: 0, d: 1, e: 0, f: 0 };
    const horizontal = stroke(polyline([1, 5], [3, 5]), style(), matrix, 32, 10);
    expectNear(surfaceArea(horizontal), 16, areaTolerance(horizontal));
    expect(redAt(horizontal, 4, 4)).toBe(0);
    expect(redAt(horizontal, 11, 5)).toBe(0);
    expect(redAt(horizontal, 4, 6)).toBe(255);
    expect(redAt(horizontal, 12, 4)).toBe(255);

    const vertical = stroke(polyline([6, 1], [6, 3]), style(), matrix, 32, 10);
    expectNear(surfaceArea(vertical), 16, areaTolerance(vertical));
    expect(redAt(vertical, 20, 1)).toBe(0);
    expect(redAt(vertical, 27, 2)).toBe(0);
    expect(redAt(vertical, 19, 1)).toBe(255);
    expect(redAt(vertical, 28, 1)).toBe(255);
  });

  test('una matriz singular no lanza y no pinta área', () => {
    const line = polyline([2, 5], [12, 5]);
    const collapsed: Matrix = { a: 0, b: 0, c: 0, d: 0, e: 5, f: 5 };
    const projected: Matrix = { a: 1, b: 0, c: 0, d: 0, e: 0, f: 5 };
    expect(() => stroke(line, style(), collapsed)).not.toThrow();
    expect(surfaceArea(stroke(line, style(), collapsed))).toBe(0);
    expect(surfaceArea(stroke(line, style(), projected))).toBe(0);
  });

  test('un path fuera de la superficie no pinta nada ni lanza', () => {
    const surface = stroke(polyline([20, 20], [30, 30]), style(), IDENTITY, 10, 10);
    expect(surfaceArea(surface)).toBe(0);
  });

  test('tras close el punto actual vuelve al inicio del subpath', () => {
    const path = buildPath(
      [PathVerb.move, [2, 2]],
      [PathVerb.line, [6, 2]],
      [PathVerb.close],
      [PathVerb.line, [2, 10]],
    );
    const surface = stroke(path, style({ join: 'bevel' }), IDENTITY, 12, 12);
    expectNear(surfaceArea(surface), 23, areaTolerance(surface));
    expect(redAt(surface, 1, 8)).toBe(0);
    expect(redAt(surface, 2, 1)).toBe(0);
    expect(redAt(surface, 5, 4)).toBe(255);
    expect(redAt(surface, 0, 8)).toBe(255);
  });

  test('traza un círculo con cúbicas y unión redonda como un anillo', () => {
    const radius = 10;
    const surface = stroke(circle(15, 15, radius), style({ join: 'round' }), IDENTITY, 30, 30);
    const expected = CIRCLE_AREA * ((radius + 1) ** 2 - (radius - 1) ** 2);
    const flattenBound = 4 * Math.PI * radius * 0.1;
    const tolerance = flattenBound + areaTolerance(surface) + roundAreaDeficit(1);
    expectNear(surfaceArea(surface), expected, tolerance);
    expect(redAt(surface, 15, 15)).toBe(255);
    expect(redAt(surface, 15, 5)).toBe(0);
    expect(redAt(surface, 15, 3)).toBe(255);
  });
});

describe('caja del trazo', () => {
  test('pintar un trazo pequeño no toca píxeles de fuera de su caja en fondo no blanco', () => {
    const background: Color = { red: 10, green: 20, blue: 30 };
    const surface = createSurface(30, 30, background);
    strokePath(surface, polyline([10, 10], [20, 10]), style(), IDENTITY, BLACK);
    let touchedInside = false;
    for (let y = 0; y < surface.height; y++) {
      for (let x = 0; x < surface.width; x++) {
        const index = (y * surface.width + x) * 4;
        const inside = x >= 10 && x < 20 && y >= 9 && y < 11;
        if (inside) {
          if (redAt(surface, x, y) !== background.red) touchedInside = true;
          continue;
        }
        expect([...surface.pixels.subarray(index, index + 4)]).toEqual([10, 20, 30, 255]);
      }
    }
    expect(touchedInside).toBe(true);
  });
});
