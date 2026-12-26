import { expect, test } from 'bun:test';
import type { Rectangle, Rotation } from '../src/cos/page-attributes.ts';
import type { Matrix } from '../src/content/matrix.ts';
import { computePageGeometry } from '../src/render/page-geometry.ts';

const BOX: Rectangle = { left: 100, bottom: 50, right: 400, top: 250 };

function point(matrix: Matrix, x: number, y: number): readonly [number, number] {
  return [matrix.a * x + matrix.c * y + matrix.e, matrix.b * x + matrix.d * y + matrix.f];
}

const CORNERS = [
  { name: 'inferior izquierda', point: [100, 50] as const },
  { name: 'inferior derecha', point: [400, 50] as const },
  { name: 'superior izquierda', point: [100, 250] as const },
  { name: 'superior derecha', point: [400, 250] as const },
];

const ROTATIONS: readonly {
  readonly rotation: Rotation;
  readonly widthPoints: number;
  readonly heightPoints: number;
  readonly widthPixels: number;
  readonly heightPixels: number;
  readonly corners: readonly (readonly [number, number])[];
}[] = [
  {
    rotation: 0,
    widthPoints: 300,
    heightPoints: 200,
    widthPixels: 300,
    heightPixels: 200,
    corners: [
      [0, 200],
      [300, 200],
      [0, 0],
      [300, 0],
    ],
  },
  {
    rotation: 90,
    widthPoints: 200,
    heightPoints: 300,
    widthPixels: 200,
    heightPixels: 300,
    corners: [
      [0, 0],
      [0, 300],
      [200, 0],
      [200, 300],
    ],
  },
  {
    rotation: 180,
    widthPoints: 300,
    heightPoints: 200,
    widthPixels: 300,
    heightPixels: 200,
    corners: [
      [300, 0],
      [0, 0],
      [300, 200],
      [0, 200],
    ],
  },
  {
    rotation: 270,
    widthPoints: 200,
    heightPoints: 300,
    widthPixels: 200,
    heightPixels: 300,
    corners: [
      [200, 300],
      [200, 0],
      [0, 300],
      [0, 0],
    ],
  },
];

for (const expected of ROTATIONS) {
  test(`con /Rotate ${expected.rotation} cada esquina cae donde toca`, () => {
    const geometry = computePageGeometry(BOX, expected.rotation, 1, 300);

    expect(geometry.widthPoints).toBe(expected.widthPoints);
    expect(geometry.heightPoints).toBe(expected.heightPoints);
    expect(geometry.widthPixels).toBe(expected.widthPixels);
    expect(geometry.heightPixels).toBe(expected.heightPixels);
    const corners = CORNERS.map((corner) => {
      const [x, y] = corner.point;
      return point(geometry.matrix, x, y);
    });
    expect(corners).toEqual([...expected.corners]);
  });
}

test('UserUnit multiplica el tamaño en puntos y la escala de la matriz', () => {
  const box: Rectangle = { left: 0, bottom: 0, right: 100, top: 50 };
  const geometry = computePageGeometry(box, 0, 2, 400);

  expect(geometry.widthPoints).toBe(200);
  expect(geometry.heightPoints).toBe(100);
  expect(geometry.widthPixels).toBe(400);
  expect(geometry.heightPixels).toBe(200);
  expect(geometry.matrix).toEqual({ a: 4, b: 0, c: 0, d: -4, e: 0, f: 200 });
});

test.each([
  {
    name: 'ancha',
    box: { left: 0, bottom: 0, right: 300, top: 101 },
    widthPixels: 100,
    heightPixels: 34,
  },
  {
    name: 'alta',
    box: { left: 0, bottom: 0, right: 101, top: 300 },
    widthPixels: 34,
    heightPixels: 100,
  },
])('redondea el lado menor de una página $name', ({ box, widthPixels, heightPixels }) => {
  const geometry = computePageGeometry(box, 0, 1, 100);
  expect(geometry.widthPixels).toBe(widthPixels);
  expect(geometry.heightPixels).toBe(heightPixels);
});

test('el lado menor nunca baja de 1 píxel', () => {
  const box: Rectangle = { left: 0, bottom: 0, right: 10_000, top: 1 };
  const geometry = computePageGeometry(box, 0, 1, 10);

  expect(geometry.widthPixels).toBe(10);
  expect(geometry.heightPixels).toBe(1);
});
