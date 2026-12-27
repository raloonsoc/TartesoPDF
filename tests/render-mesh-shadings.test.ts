import { expect, test } from 'bun:test';
import type { Surface } from '../src/raster/surface.ts';
import {
  bytesOf,
  type Field,
  meshDictionary,
  packRecords,
  patch,
  type Point,
  rectangleBoundary,
  renderMesh,
  vertex,
} from './mesh-fixtures.ts';

type Rgb = readonly [number, number, number];

const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];
const RED: Rgb = [255, 0, 0];
const GREEN: Rgb = [0, 255, 0];
const BLUE: Rgb = [0, 0, 255];
const YELLOW: Rgb = [255, 255, 0];

const A: Point = [10, 10];
const B: Point = [90, 10];
const C: Point = [10, 90];
const D: Point = [90, 90];

function bits(color: Rgb): number[] {
  return [color[0], color[1], color[2]];
}

function expectRgb(surface: Surface, x: number, y: number, expected: Rgb, tolerance = 3): void {
  const offset = ((surface.height - 1 - Math.floor(y)) * surface.width + Math.floor(x)) * 4;
  const actual = [0, 1, 2].map((channel) => surface.pixels[offset + channel] ?? -1);
  for (const [channel, value] of actual.entries()) {
    expect(Math.abs(value - (expected[channel] ?? 0))).toBeLessThanOrEqual(tolerance);
  }
}

const TRIANGLE = [vertex(0, A, bits(RED)), vertex(0, B, bits(GREEN)), vertex(0, C, bits(BLUE))];

test('un triángulo de tipo 4 interpola el color de sus vértices', () => {
  const result = renderMesh({ dictionary: meshDictionary(4), data: packRecords(TRIANGLE) });
  expect(result.problems).toEqual([]);
  expectRgb(result.surface, 30, 30, [124, 65, 65]);
  expectRgb(result.surface, 80, 80, WHITE);
});

test.each([
  [1, 70, 70, [124, 0, 131]],
  [1, 70, 30, [252, 0, 3]],
  [2, 30, 70, [190, 0, 65]],
  [2, 70, 30, WHITE],
] as const)('el flag %i del tipo 4 comparte su arista: punto (%i, %i)', (flag, x, y, color) => {
  const data = packRecords([
    vertex(0, A, bits(RED)),
    vertex(0, B, bits(RED)),
    vertex(0, C, bits(RED)),
    vertex(flag, D, bits(BLUE)),
  ]);
  const result = renderMesh({ dictionary: meshDictionary(4), data });
  expect(result.problems).toEqual([]);
  expectRgb(result.surface, x, y, color);
});

const LATTICE_VERTICES: readonly (readonly [Point, Rgb])[] = [
  [A, RED],
  [B, RED],
  [C, GREEN],
  [D, GREEN],
  [[10, 50], BLUE],
  [[90, 50], BLUE],
];

const FOLDED_LATTICE = packRecords(
  LATTICE_VERTICES.map(([point, color]) => bytesOf([...point, ...bits(color)])),
);

test('en una retícula plegada de tipo 5 manda lo último pintado', () => {
  const result = renderMesh({ dictionary: meshDictionary(5), data: FOLDED_LATTICE });
  expect(result.problems).toEqual([]);
  expectRgb(result.surface, 50, 70, [0, 131, 124]);
  expectRgb(result.surface, 50, 20, [221, 34, 0]);
});

test('el pliegue no se compone dos veces con transparencia', () => {
  const result = renderMesh({
    dictionary: meshDictionary(5),
    data: FOLDED_LATTICE,
    content: '/Half gs /Sh1 sh',
    resources: '<< /Shading << /Sh1 10 0 R >> /ExtGState << /Half << /ca 0.5 >> >> >>',
  });
  expect(result.problems).toEqual([]);
  expectRgb(result.surface, 50, 70, [127, 193, 190]);
});

test('la arista común de dos triángulos no deja costura', () => {
  const data = packRecords([
    vertex(0, A, bits(BLACK)),
    vertex(0, B, bits(BLACK)),
    vertex(0, C, bits(BLACK)),
    vertex(1, D, bits(BLACK)),
  ]);
  const result = renderMesh({
    dictionary: meshDictionary(4),
    data,
    content: '/Half gs /Sh1 sh',
    resources: '<< /Shading << /Sh1 10 0 R >> /ExtGState << /Half << /ca 0.5 >> >> >>',
  });
  for (let x = 11; x < 89; x++) expectRgb(result.surface, x, 99 - x, [127, 127, 127], 1);
});

const UV_COLORS = [bits(BLACK), bits(RED), bits(YELLOW), bits(GREEN)];

test('un parche de Coons de tipo 6 reparte las esquinas según u y v', () => {
  const data = packRecords([patch(0, rectangleBoundary(10, 10, 27), UV_COLORS)]);
  const result = renderMesh({ dictionary: meshDictionary(6), data });
  expect(result.problems).toEqual([]);
  expectRgb(result.surface, 30, 70, [190, 65, 0]);
  expectRgb(result.surface, 70, 30, [65, 190, 0]);
  expectRgb(result.surface, 95, 50, WHITE);
});

test('un parche tensorial de tipo 7 usa sus puntos interiores', () => {
  const interior: Point[] = [
    [53, 37],
    [53, 64],
    [80, 64],
    [80, 37],
  ];
  const data = packRecords([patch(0, [...rectangleBoundary(10, 10, 27), ...interior], UV_COLORS)]);
  const result = renderMesh({ dictionary: meshDictionary(7), data });
  expect(result.problems).toEqual([]);
  expectRgb(result.surface, 59, 50, [128, 128, 0]);
});

test('en un parche plegado en u queda encima la u mayor', () => {
  const points: Point[] = [
    [10, 10],
    [10, 37],
    [10, 64],
    [10, 91],
    [100, 91],
    [100, 91],
    [10, 91],
    [10, 64],
    [10, 37],
    [10, 10],
    [100, 10],
    [100, 10],
  ];
  const colors = [bits(BLACK), bits(BLACK), bits(GREEN), bits(GREEN)];
  const result = renderMesh({
    dictionary: meshDictionary(6),
    data: packRecords([patch(0, points, colors)]),
  });
  expect(result.problems).toEqual([]);
  expectRgb(result.surface, 50, 50, [0, 208, 0], 5);
});

test('en un parche plegado en v queda encima la v mayor', () => {
  const points: Point[] = [
    [10, 10],
    [10, 100],
    [10, 100],
    [10, 10],
    [37, 10],
    [64, 10],
    [91, 10],
    [91, 100],
    [91, 100],
    [91, 10],
    [64, 10],
    [37, 10],
  ];
  const colors = [bits(BLACK), bits(RED), bits(RED), bits(BLACK)];
  const result = renderMesh({
    dictionary: meshDictionary(6),
    data: packRecords([patch(0, points, colors)]),
  });
  expect(result.problems).toEqual([]);
  expectRgb(result.surface, 50, 50, [208, 0, 0], 5);
});

const SHARED_PATCH_CASES: readonly [number, readonly Point[], number, number, Rgb][] = [
  [
    1,
    [
      [65, 75],
      [65, 85],
      [65, 95],
      [55, 95],
      [45, 95],
      [35, 95],
      [35, 85],
      [35, 75],
    ],
    50,
    80,
    [0, 60, 64],
  ],
  [
    2,
    [
      [75, 35],
      [85, 35],
      [95, 35],
      [95, 45],
      [95, 55],
      [95, 65],
      [85, 65],
      [75, 65],
    ],
    80,
    50,
    [60, 60, 64],
  ],
  [
    3,
    [
      [35, 25],
      [35, 15],
      [35, 5],
      [45, 5],
      [55, 5],
      [65, 5],
      [65, 15],
      [65, 25],
    ],
    50,
    20,
    [132, 68, 0],
  ],
];

test.each(SHARED_PATCH_CASES)(
  'el flag %i de un parche hereda la arista y sus colores',
  (flag, points, x, y, color) => {
    const first = patch(0, rectangleBoundary(35, 35, 10), [
      bits(RED),
      bits(GREEN),
      bits(BLUE),
      bits(YELLOW),
    ]);
    const data = packRecords([first, patch(flag, points, [bits(BLACK), bits(BLACK)])]);
    const result = renderMesh({ dictionary: meshDictionary(6), data });
    expect(result.problems).toEqual([]);
    expectRgb(result.surface, x, y, color);
  },
);

test('con /Function se interpola el parámetro y se evalúa en cada píxel', () => {
  const data = packRecords([vertex(0, A, [0]), vertex(0, B, [255]), vertex(0, C, [0])]);
  const result = renderMesh({
    dictionary: meshDictionary(4, { Decode: '[0 255 0 255 0 1]', Function: '11 0 R' }),
    data,
    objects: [[11, '<< /FunctionType 2 /Domain [0 1] /C0 [0 0 0] /C1 [1 0 0] /N 2 >>']],
  });
  expect(result.problems).toEqual([]);
  expectRgb(result.surface, 50, 20, [65, 0, 0]);
});

test('un /Decode invertido invierte coordenadas y color', () => {
  const data = packRecords([
    vertex(0, [245, 10], [0, 255, 255]),
    vertex(0, [165, 10], [255, 0, 255]),
    vertex(0, [245, 90], [255, 255, 0]),
  ]);
  const result = renderMesh({
    dictionary: meshDictionary(4, { Decode: '[255 0 0 255 1 0 1 0 1 0]' }),
    data,
  });
  expect(result.problems).toEqual([]);
  expectRgb(result.surface, 30, 30, [124, 65, 65]);
});

test('una matriz con reflejo refleja la malla', () => {
  const result = renderMesh({
    dictionary: meshDictionary(4),
    data: packRecords(TRIANGLE),
    content: '-1 0 0 1 100 0 cm /Sh1 sh',
  });
  expect(result.problems).toEqual([]);
  expectRgb(result.surface, 69, 30, [124, 65, 65]);
  expectRgb(result.surface, 20, 80, WHITE);
});

test('lee coordenadas de 12 bits, componentes de 4 y flags de 2 alineados a byte', () => {
  const record = (point: Point, color: Rgb): Field[] => [
    [0, 2],
    [point[0], 12],
    [point[1], 12],
    ...color.map((value) => [value / 17, 4] as const),
  ];
  const result = renderMesh({
    dictionary: meshDictionary(4, {
      BitsPerCoordinate: '12',
      BitsPerComponent: '4',
      BitsPerFlag: '2',
      Decode: '[0 4095 0 4095 0 1 0 1 0 1]',
    }),
    data: packRecords([record(A, RED), record(B, GREEN), record(C, BLUE)]),
  });
  expect(result.problems).toEqual([]);
  expectRgb(result.surface, 30, 30, [124, 65, 65]);
});

test.each([16, 24, 32])('lee coordenadas de %i bits', (width) => {
  const scale = (2 ** width - 1) / 255;
  const record = (point: Point, color: Rgb): Field[] => [
    [0, 8],
    [point[0] * scale, width],
    [point[1] * scale, width],
    ...bytesOf(bits(color)),
  ];
  const result = renderMesh({
    dictionary: meshDictionary(4, { BitsPerCoordinate: String(width) }),
    data: packRecords([record(A, RED), record(B, GREEN), record(C, BLUE)]),
  });
  expect(result.problems).toEqual([]);
  expectRgb(result.surface, 30, 30, [124, 65, 65]);
});

test('admite una malla en un espacio /Indexed', () => {
  const data = packRecords([vertex(0, A, [1]), vertex(0, B, [1]), vertex(0, C, [1])]);
  const result = renderMesh({
    dictionary: meshDictionary(4, {
      ColorSpace: '[/Indexed /DeviceRGB 1 <000000 00ff00>]',
      Decode: '[0 255 0 255 0 255]',
    }),
    data,
  });
  expect(result.problems).toEqual([]);
  expectRgb(result.surface, 30, 30, GREEN);
});

test('unos datos truncados dibujan lo leído y anotan el problema', () => {
  const data = packRecords([...TRIANGLE, bytesOf([0, 50, 50])]);
  const result = renderMesh({ dictionary: meshDictionary(4), data });
  expect(result.problemCount).toBe(1);
  expect(result.problems[0]).toContain('truncad');
  expectRgb(result.surface, 30, 30, [124, 65, 65]);
});

test('un parche truncado no impide dibujar los anteriores', () => {
  const data = packRecords([
    patch(0, rectangleBoundary(10, 10, 27), UV_COLORS),
    bytesOf([1, 50, 50, 60]),
  ]);
  const result = renderMesh({ dictionary: meshDictionary(6), data });
  expect(result.problemCount).toBe(1);
  expectRgb(result.surface, 30, 70, [190, 65, 0]);
});

test('un patrón de sombreado con malla usa /Background fuera de ella', () => {
  const result = renderMesh({
    dictionary: meshDictionary(4, { Background: '[0 1 0]' }),
    data: packRecords(TRIANGLE),
    content: '/Pattern cs /P1 scn 0 0 100 100 re f',
    resources: '<< /Pattern << /P1 << /PatternType 2 /Shading 10 0 R >> >> >>',
  });
  expect(result.problems).toEqual([]);
  expectRgb(result.surface, 30, 30, [124, 65, 65]);
  expectRgb(result.surface, 80, 80, GREEN);
});

test('sh respeta /BBox y el recorte y no pinta /Background', () => {
  const result = renderMesh({
    dictionary: meshDictionary(4, { Background: '[0 1 0]', BBox: '[0 0 50 100]' }),
    data: packRecords(TRIANGLE),
    content: '0 0 100 40 re W n /Sh1 sh',
  });
  expect(result.problems).toEqual([]);
  expectRgb(result.surface, 30, 30, [124, 65, 65]);
  expectRgb(result.surface, 60, 20, WHITE);
  expectRgb(result.surface, 30, 50, WHITE);
  expectRgb(result.surface, 5, 5, WHITE);
});

test('cada vértice de una retícula de tipo 5 se alinea a byte', () => {
  const data = packRecords([A, B, C, D].map((point): Field[] => [...bytesOf([...point]), [0, 4]]));
  const result = renderMesh({
    dictionary: meshDictionary(5, {
      ColorSpace: '/DeviceGray',
      BitsPerComponent: '4',
      Decode: '[0 255 0 255 0 1]',
    }),
    data,
  });
  expect(result.problems).toEqual([]);
  expectRgb(result.surface, 50, 50, BLACK);
});

test('dentro de un parche plegado gana la mayor v en cada píxel', () => {
  const points: Point[] = [
    [10, 10],
    [10, 37],
    [10, 64],
    [10, 91],
    [100, 91],
    [100, 91],
    [10, 92],
    [10, 65],
    [10, 38],
    [10, 11],
    [100, 10],
    [100, 10],
  ];
  const result = renderMesh({
    dictionary: meshDictionary(6, { ColorSpace: '/DeviceGray', Decode: '[0 255 0 255 0 1]' }),
    data: packRecords([patch(0, points, [[0], [0], [255], [255]])]),
  });
  expect(result.problems).toEqual([]);
  expectRgb(result.surface, 50, 50, [47, 47, 47]);
});

test('un parche posterior tapa al anterior aunque su v sea menor', () => {
  const data = packRecords([
    patch(0, rectangleBoundary(10, 10, 27), [bits(RED), bits(RED), bits(RED), bits(RED)]),
    patch(0, rectangleBoundary(40, 40, 10), [bits(BLUE), bits(BLUE), bits(BLUE), bits(BLUE)]),
  ]);
  const result = renderMesh({ dictionary: meshDictionary(6), data });
  expect(result.problems).toEqual([]);
  expectRgb(result.surface, 41, 41, BLUE);
});

test('el color de un parche es bilineal en la u y la v de cada píxel', () => {
  const colors = [bits(BLACK), bits(WHITE), bits(BLACK), bits(WHITE)];
  const data = packRecords([patch(0, rectangleBoundary(10, 10, 1), colors)]);
  const result = renderMesh({ dictionary: meshDictionary(6), data });
  expect(result.problems).toEqual([]);
  expectRgb(result.surface, 11, 11, [128, 128, 128]);
});

test('un espacio /Indexed se expande al espacio base antes de interpolar', () => {
  const data = packRecords([vertex(0, A, [0]), vertex(0, B, [1]), vertex(0, C, [0])]);
  const result = renderMesh({
    dictionary: meshDictionary(4, {
      ColorSpace: '[/Indexed /DeviceRGB 1 <ff0000 0000ff>]',
      Decode: '[0 255 0 255 0 255]',
    }),
    data,
  });
  expect(result.problems).toEqual([]);
  expectRgb(result.surface, 50, 20, [126, 0, 129]);
});
