import { describe, expect, test } from 'bun:test';
import { type FillRule, fillPath } from '../src/raster/fill.ts';
import { type Matrix, type Path, PathVerb, transformPath } from '../src/raster/path.ts';
import { RasterError } from '../src/raster/raster-error.ts';
import { type Color, createSurface, type Surface } from '../src/raster/surface.ts';

const WHITE: Color = { red: 255, green: 255, blue: 255 };
const BLACK: Color = { red: 0, green: 0, blue: 0 };

const COVERAGE_ROUNDING = 0.5 / 255;
const FLOAT_SLACK = 1e-6;
const ROW_SAMPLING_TOLERANCE = 1 / 16;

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

function polygon(points: readonly Point[], ...more: readonly (readonly Point[])[]): Path {
  const commands: (readonly [number, ...Point[]])[] = [];
  for (const ring of [points, ...more]) {
    const [first, ...rest] = ring;
    if (first === undefined) continue;
    commands.push([PathVerb.move, first]);
    for (const point of rest) commands.push([PathVerb.line, point]);
    commands.push([PathVerb.close]);
  }
  return buildPath(...commands);
}

function rectangle(x0: number, y0: number, x1: number, y1: number, clockwise = true): Point[] {
  return clockwise
    ? [
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
      ]
    : [
        [x0, y0],
        [x0, y1],
        [x1, y1],
        [x1, y0],
      ];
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

function expectNear(actual: number, expected: number, tolerance: number): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tolerance);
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

function fillArea(path: Path, rule: FillRule = 'nonzero', width = 12, height = 12): number {
  const surface = createSurface(width, height, WHITE);
  fillPath(surface, path, rule, BLACK);
  return surfaceArea(surface);
}

describe('superficie', () => {
  test('crea una superficie opaca rellena con el color de fondo', () => {
    const color: Color = { red: 10, green: 20, blue: 30 };
    const surface = createSurface(2, 3, color);
    expect(surface.width).toBe(2);
    expect(surface.height).toBe(3);
    expect(surface.pixels.length).toBe(2 * 3 * 4);
    for (let index = 0; index < surface.pixels.length; index += 4) {
      expect([...surface.pixels.subarray(index, index + 4)]).toEqual([10, 20, 30, 255]);
    }
  });

  test.each([
    ['ancho cero', 0, 1],
    ['ancho negativo', -1, 1],
    ['ancho decimal', 1.5, 1],
    ['alto cero', 1, 0],
    ['alto negativo', 1, -3],
    ['alto decimal', 1, 2.25],
    ['ancho no finito', Number.POSITIVE_INFINITY, 1],
    ['alto no finito', 1, Number.NaN],
    ['dimensiones excesivas', 100_000, 100_000],
  ])('rechaza dimensiones inválidas: %s', (_description, width, height) => {
    expect(() => createSurface(width, height, WHITE)).toThrow(RasterError);
  });

  test('rechaza un color fuera del rango de 8 bits', () => {
    expect(() => createSurface(1, 1, { red: 256, green: 0, blue: 0 })).toThrow(RasterError);
    expect(() =>
      fillPath(createSurface(1, 1, WHITE), buildPath(), 'nonzero', {
        red: 0,
        green: 0.5,
        blue: 0,
      }),
    ).toThrow(RasterError);
  });
});

describe('transformPath', () => {
  test('aplica la matriz a todos los puntos y conserva los verbos', () => {
    const path = buildPath(
      [PathVerb.move, [1, 2]],
      [PathVerb.line, [3, 4]],
      [PathVerb.quadratic, [5, 6], [7, 8]],
      [PathVerb.cubic, [9, 10], [11, 12], [13, 14]],
      [PathVerb.close],
    );
    const matrix: Matrix = { a: 2, b: 3, c: 4, d: 5, e: 6, f: 7 };
    const transformed = transformPath(path, matrix);
    expect([...transformed.verbs]).toEqual([...path.verbs]);
    const expected: number[] = [];
    for (let index = 0; index < path.points.length; index += 2) {
      const x = path.points[index] ?? 0;
      const y = path.points[index + 1] ?? 0;
      expected.push(2 * x + 4 * y + 6, 3 * x + 5 * y + 7);
    }
    expect([...transformed.points]).toEqual(expected);
    expect(path.points[0]).toBe(1);
  });
});

describe('relleno', () => {
  test('triángulo con vértices no enteros: área analítica y cobertura de un borde', () => {
    const surface = createSurface(10, 9, WHITE);
    const triangle = buildPath(
      [PathVerb.move, [1.2, 0.3]],
      [PathVerb.line, [8.7, 0.3]],
      [PathVerb.line, [1.2, 7.8]],
      [PathVerb.close],
    );
    fillPath(surface, triangle, 'nonzero', BLACK);
    const expectedArea = (7.5 * 7.5) / 2;
    expectNear(surfaceArea(surface), expectedArea, areaTolerance(surface));
    expectNear(coverageAt(surface, 4, 4), 0.5, COVERAGE_ROUNDING);
    expectNear(coverageAt(surface, 1, 0), 0.56, COVERAGE_ROUNDING);
    expect(redAt(surface, 0, 0)).toBe(255);
  });

  test('un subpath abierto se cierra implícitamente al rellenar', () => {
    const surface = createSurface(10, 10, WHITE);
    const triangle = buildPath(
      [PathVerb.move, [2, 2]],
      [PathVerb.line, [8, 2]],
      [PathVerb.line, [2, 8]],
    );
    fillPath(surface, triangle, 'nonzero', BLACK);
    expectNear(surfaceArea(surface), 18, areaTolerance(surface));
  });

  test('rectángulo con bordes en medio píxel: borde, esquina e interior exactos', () => {
    const surface = createSurface(6, 5, WHITE);
    fillPath(surface, polygon(rectangle(1.5, 1.5, 4.5, 3.5)), 'nonzero', BLACK);
    expectNear(surfaceArea(surface), 6, areaTolerance(surface));
    expect(redAt(surface, 2, 2)).toBe(0);
    expect(redAt(surface, 1, 2)).toBe(128);
    expect(redAt(surface, 2, 1)).toBe(128);
    expect(redAt(surface, 1, 1)).toBe(191);
    expect(redAt(surface, 4, 3)).toBe(191);
    expect(redAt(surface, 0, 0)).toBe(255);
    expect(redAt(surface, 5, 4)).toBe(255);
  });

  test('una línea de 0,1 píxel de alto deja cobertura 0,1 y no desaparece', () => {
    const surface = createSurface(10, 6, WHITE);
    fillPath(surface, polygon(rectangle(0, 5, 10, 5.1)), 'nonzero', BLACK);
    expectNear(surfaceArea(surface), 1, areaTolerance(surface));
    for (let x = 0; x < 10; x++) {
      expect(redAt(surface, x, 5)).toBe(230);
      expect(coverageAt(surface, x, 5)).toBeCloseTo(0.1, 2);
      expect(redAt(surface, x, 4)).toBe(255);
    }
  });

  test('anillo de dos cuadrados del mismo sentido: even-odd deja hueco y nonzero no', () => {
    const outer = rectangle(0, 0, 10, 10);
    const inner = rectangle(2, 2, 8, 8);
    const ring = polygon(outer, inner);

    const evenOdd = createSurface(10, 10, WHITE);
    fillPath(evenOdd, ring, 'even-odd', BLACK);
    expect(surfaceArea(evenOdd)).toBeCloseTo(64, 5);
    expect(redAt(evenOdd, 4, 4)).toBe(255);
    expect(redAt(evenOdd, 1, 1)).toBe(0);

    const nonzero = createSurface(10, 10, WHITE);
    fillPath(nonzero, ring, 'nonzero', BLACK);
    expect(surfaceArea(nonzero)).toBeCloseTo(100, 5);
    expect(redAt(nonzero, 4, 4)).toBe(0);
  });

  test('anillo con sentidos opuestos: nonzero deja hueco', () => {
    const ring = polygon(rectangle(0, 0, 10, 10), rectangle(2, 2, 8, 8, false));
    const surface = createSurface(10, 10, WHITE);
    fillPath(surface, ring, 'nonzero', BLACK);
    expect(surfaceArea(surface)).toBeCloseTo(64, 5);
    expect(redAt(surface, 4, 4)).toBe(255);
    expect(redAt(surface, 1, 1)).toBe(0);
  });

  test('dos rectángulos idénticos a medio píxel no suman cobertura dos veces', () => {
    const surface = createSurface(4, 2, WHITE);
    const duplicate = polygon(rectangle(0.5, 0, 3.5, 2), rectangle(0.5, 0, 3.5, 2));
    fillPath(surface, duplicate, 'nonzero', BLACK);
    expectNear(surfaceArea(surface), 6, areaTolerance(surface));
    expect(redAt(surface, 0, 0)).toBe(128);
    expect(redAt(surface, 1, 0)).toBe(0);
    expect(redAt(surface, 3, 0)).toBe(128);
  });

  test('dos rectángulos de sentidos opuestos parcialmente solapados restan en el solape', () => {
    const surface = createSurface(7, 2, WHITE);
    const first = rectangle(0.5, 0, 4.5, 2, true);
    const second = rectangle(2.5, 0, 6.5, 2, false);
    fillPath(surface, polygon(first, second), 'nonzero', BLACK);
    expectNear(surfaceArea(surface), 8, areaTolerance(surface));
    expect(redAt(surface, 0, 0)).toBe(128);
    expect(redAt(surface, 1, 0)).toBe(0);
    expect(redAt(surface, 2, 0)).toBe(128);
    expect(redAt(surface, 3, 0)).toBe(255);
    expect(redAt(surface, 4, 0)).toBe(128);
    expect(redAt(surface, 5, 0)).toBe(0);
    expect(redAt(surface, 6, 0)).toBe(128);
  });

  test('figura en ocho con el cruce dentro de un píxel: área exacta', () => {
    const surface = createSurface(3, 3, WHITE);
    const bowtie = polygon([
      [0, 0],
      [3, 3],
      [3, 0],
      [0, 3],
    ]);
    fillPath(surface, bowtie, 'nonzero', BLACK);
    expectNear(surfaceArea(surface), 4.5, areaTolerance(surface));
    expectNear(coverageAt(surface, 1, 1), 0.5, COVERAGE_ROUNDING);
    expectNear(coverageAt(surface, 0, 0), 0.5, COVERAGE_ROUNDING);
    expect(redAt(surface, 1, 0)).toBe(255);
  });

  test('círculo con cuatro cúbicas: área cercana a πr²', () => {
    const radius = 40;
    const center = 50;
    const surface = createSurface(100, 100, WHITE);
    fillPath(surface, circle(center, center, radius), 'nonzero', BLACK);
    const expected = Math.PI * radius * radius;
    const flattenAreaBound = 2 * Math.PI * radius * 0.1;
    expectNear(surfaceArea(surface), expected, flattenAreaBound + areaTolerance(surface));
    expect(redAt(surface, center, center)).toBe(0);
    expect(redAt(surface, 2, 2)).toBe(255);
  });

  test('ignora segmentos con puntos no finitos sin romper el resto', () => {
    const surface = createSurface(10, 10, WHITE);
    const path = buildPath(
      [PathVerb.move, [1, 1]],
      [PathVerb.line, [5, 1]],
      [PathVerb.line, [Number.NaN, 5]],
      [PathVerb.line, [1, 5]],
      [PathVerb.close],
      [PathVerb.move, [6, 1]],
      [PathVerb.line, [Number.POSITIVE_INFINITY, 1]],
      [PathVerb.line, [6, 5]],
      [PathVerb.close],
    );
    fillPath(surface, path, 'nonzero', BLACK);
    expectNear(surfaceArea(surface), 8, areaTolerance(surface));
    expect(redAt(surface, 2, 2)).toBe(0);
    expect(redAt(surface, 7, 2)).toBe(255);
  });

  test('ignora un move no finito y los segmentos anteriores al primer move', () => {
    const surface = createSurface(10, 10, WHITE);
    const path = buildPath(
      [PathVerb.line, [8, 8]],
      [PathVerb.line, [8, 2]],
      [PathVerb.move, [Number.NaN, 0]],
      [PathVerb.line, [2, 2]],
      [PathVerb.line, [2, 8]],
      [PathVerb.close],
      [PathVerb.move, [1, 1]],
      [PathVerb.line, [3, 1]],
      [PathVerb.line, [1, 3]],
      [PathVerb.close],
    );
    fillPath(surface, path, 'nonzero', BLACK);
    expectNear(surfaceArea(surface), 2, areaTolerance(surface));
    expect(redAt(surface, 1, 1)).toBe(0);
  });

  test('un path vacío o solo con moves no pinta nada', () => {
    expect(fillArea(buildPath())).toBe(0);
    expect(fillArea(buildPath([PathVerb.move, [3, 3]]))).toBe(0);
  });

  test('recorta por arriba, abajo, derecha e izquierda', () => {
    const surface = createSurface(10, 10, WHITE);
    fillPath(surface, polygon(rectangle(20, 20, 30, 30)), 'nonzero', BLACK);
    expect(surfaceArea(surface)).toBe(0);
    fillPath(surface, polygon(rectangle(-10, -10, -5, -5)), 'nonzero', BLACK);
    expect(surfaceArea(surface)).toBe(0);
    expect(redAt(surface, 0, 0)).toBe(255);
  });

  test('un path que cruza el borde izquierdo se recorta en x = 0', () => {
    const surface = createSurface(10, 10, WHITE);
    fillPath(surface, polygon(rectangle(-5, 2, 5, 8)), 'nonzero', BLACK);
    expectNear(surfaceArea(surface), 30, areaTolerance(surface));
    expect(redAt(surface, 0, 2)).toBe(0);
    expect(redAt(surface, 4, 2)).toBe(0);
    expect(redAt(surface, 5, 2)).toBe(255);
  });

  test('coordenadas enormes se recortan sin bucles largos', () => {
    const surface = createSurface(4, 4, WHITE);
    const huge = polygon(rectangle(-1e9, 2, 1e9, 6));
    fillPath(surface, huge, 'nonzero', BLACK);
    expectNear(surfaceArea(surface), 8, areaTolerance(surface));
    expect(redAt(surface, 0, 2)).toBe(0);
    expect(redAt(surface, 3, 3)).toBe(0);
    expect(redAt(surface, 0, 1)).toBe(255);

    const hugeTriangle = polygon([
      [-1e9, -1e9],
      [1e9, -1e9],
      [0, 1e9],
    ]);
    const other = createSurface(4, 4, WHITE);
    fillPath(other, hugeTriangle, 'nonzero', BLACK);
    expectNear(surfaceArea(other), 16, areaTolerance(other));
  });

  test('muchas aristas por fila dan la misma cobertura que un solo rectángulo', () => {
    const single = createSurface(6, 4, WHITE);
    fillPath(single, polygon(rectangle(0.25, 0.25, 4.75, 3.75)), 'nonzero', BLACK);

    const manySurface = createSurface(6, 4, WHITE);
    const rings: Point[][] = [];
    for (let index = 0; index < 300; index++) {
      rings.push(rectangle(0.25, 0.25, 4.75, 3.75));
    }
    const manyPath = polygon(rings[0] ?? [], ...rings.slice(1));
    fillPath(manySurface, manyPath, 'nonzero', BLACK);

    for (let y = 0; y < manySurface.height; y++) {
      for (let x = 0; x < manySurface.width; x++) {
        const difference = Math.abs(coverageAt(single, x, y) - coverageAt(manySurface, x, y));
        expect(difference).toBeLessThanOrEqual(
          ROW_SAMPLING_TOLERANCE + COVERAGE_ROUNDING * 2 + FLOAT_SLACK,
        );
      }
    }
  });

  test('un rectángulo que se sale por la derecha y por la izquierda cubre toda la fila', () => {
    const surface = createSurface(8, 3, WHITE);
    fillPath(surface, polygon(rectangle(-2, 0, 10, 3)), 'nonzero', BLACK);
    expectNear(surfaceArea(surface), 24, areaTolerance(surface));
    for (let y = 0; y < surface.height; y++) {
      for (let x = 0; x < surface.width; x++) {
        expect(redAt(surface, x, y)).toBe(0);
      }
    }
  });

  test('pintar una figura pequeña no toca píxeles de fuera de su caja en fondo no blanco', () => {
    const background: Color = { red: 10, green: 20, blue: 30 };
    const surface = createSurface(30, 30, background);
    fillPath(surface, polygon(rectangle(5.5, 7.5, 12.5, 14.5)), 'nonzero', BLACK);
    let touchedInside = false;
    for (let y = 0; y < surface.height; y++) {
      for (let x = 0; x < surface.width; x++) {
        const index = (y * surface.width + x) * 4;
        const inside = x >= 5 && x <= 12 && y >= 7 && y <= 14;
        if (inside) {
          if (redAt(surface, x, y) !== background.red) touchedInside = true;
          continue;
        }
        expect([...surface.pixels.subarray(index, index + 4)]).toEqual([10, 20, 30, 255]);
      }
    }
    expect(touchedInside).toBe(true);
  });

  test('puntos repetidos y aristas horizontales no alteran el área', () => {
    const surface = createSurface(10, 10, WHITE);
    const path = buildPath(
      [PathVerb.move, [2, 2]],
      [PathVerb.line, [2, 2]],
      [PathVerb.line, [8, 2]],
      [PathVerb.line, [8, 2]],
      [PathVerb.line, [8, 8]],
      [PathVerb.line, [2, 8]],
      [PathVerb.close],
    );
    fillPath(surface, path, 'nonzero', BLACK);
    expectNear(surfaceArea(surface), 36, areaTolerance(surface));
  });
});
