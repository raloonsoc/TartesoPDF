import { expect, test } from 'bun:test';
import {
  A,
  B,
  C,
  D,
  BLACK,
  BLUE,
  RED,
  WHITE,
  bits,
  bytesOf,
  expectRgb,
  type Field,
  meshDictionary,
  packRecords,
  patch,
  type Point,
  rectangleBoundary,
  renderMesh,
  vertex,
} from './mesh-fixtures.ts';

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

test('una máscara de imagen se pinta con un patrón de malla', () => {
  const red = [bits(RED), bits(RED), bits(RED), bits(RED)];
  const result = renderMesh({
    dictionary: meshDictionary(6),
    data: packRecords([patch(0, rectangleBoundary(0, 0, 33), red)]),
    content: '/Pattern cs /P1 scn q 80 0 0 80 10 10 cm /Im Do Q',
    resources:
      '<< /Pattern << /P1 << /PatternType 2 /Shading 10 0 R >> >> /XObject << /Im 11 0 R >> >>',
    objects: [
      [
        11,
        {
          dictionary: '/Type /XObject /Subtype /Image /Width 2 /Height 1 /ImageMask true',
          data: new Uint8Array([0x40]),
        },
      ],
    ],
  });
  expect(result.problems).toEqual([]);
  expectRgb(result.surface, 30, 50, RED);
  expectRgb(result.surface, 70, 50, WHITE);
  expectRgb(result.surface, 5, 50, WHITE);
});
