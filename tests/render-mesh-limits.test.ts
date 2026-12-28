import { expect, test } from 'bun:test';
import type { Surface } from '../src/raster/surface.ts';
import { encodeLzw } from './filter-fixtures.ts';
import {
  bytesOf,
  meshDictionary,
  packRecords,
  patch,
  rectangleBoundary,
  renderMesh,
  vertex,
} from './mesh-fixtures.ts';

const UV_COLORS = [
  [0, 0, 0],
  [255, 0, 0],
  [255, 255, 0],
  [0, 255, 0],
];

function rgbAt(surface: Surface, x: number, y: number): number[] {
  const offset = ((surface.height - 1 - y) * surface.width + x) * 4;
  return [...surface.pixels.subarray(offset, offset + 3)];
}

const LZW = { Filter: '/LZWDecode' };

const TRIANGLE = [
  vertex(0, [10, 10], [255, 0, 0]),
  vertex(0, [90, 10], [255, 0, 0]),
  vertex(0, [10, 90], [255, 0, 0]),
];

test('una malla con parámetros no válidos cuesta solo esa malla', () => {
  const result = renderMesh({
    dictionary: meshDictionary(4, { BitsPerCoordinate: '7' }),
    data: packRecords(TRIANGLE),
    content: '/Sh1 sh 1 0 0 rg 0 0 20 20 re f',
  });
  expect(result.problemCount).toBe(1);
  expect(result.problems[0]).toContain('/BitsPerCoordinate');
  expect(rgbAt(result.surface, 10, 10)).toEqual([255, 0, 0]);
  expect(rgbAt(result.surface, 50, 50)).toEqual([255, 255, 255]);
});

test('un número de parches por encima del tope que no se lee a trozos dibuja los admitidos', () => {
  const tiny = patch(0, rectangleBoundary(1, 1, 0), UV_COLORS);
  const records = [patch(0, rectangleBoundary(10, 10, 27), UV_COLORS)];
  for (let index = 0; index < 16_384; index++) records.push(tiny);
  const result = renderMesh({
    dictionary: meshDictionary(6, LZW),
    data: encodeLzw(packRecords(records)),
  });
  expect(result.problemCount).toBe(1);
  expect(result.problems[0]).toContain('tope');
  const [red = 0, green = 0] = rgbAt(result.surface, 30, 70);
  expect(Math.abs(red - 190)).toBeLessThanOrEqual(6);
  expect(Math.abs(green - 65)).toBeLessThanOrEqual(6);
});

test('un número de vértices por encima del tope que no se lee a trozos dibuja los admitidos', () => {
  const records = [...TRIANGLE];
  const filler = vertex(0, [1, 1], [0, 0, 0]);
  for (let index = 0; index < 1 << 18; index++) records.push(filler);
  const result = renderMesh({
    dictionary: meshDictionary(4, LZW),
    data: encodeLzw(packRecords(records)),
  });
  expect(result.problemCount).toBe(1);
  expect(result.problems[0]).toContain('tope');
  expect(rgbAt(result.surface, 30, 30)).toEqual([255, 0, 0]);
});

test('una retícula con la última fila incompleta dibuja las completas', () => {
  const data = packRecords(
    [
      [10, 10],
      [90, 10],
      [10, 90],
      [90, 90],
      [10, 95],
    ].map((point) => bytesOf([...point, 255, 0, 0])),
  );
  const result = renderMesh({ dictionary: meshDictionary(5), data });
  expect(result.problemCount).toBe(1);
  expect(result.problems[0]).toContain('truncad');
  expect(rgbAt(result.surface, 50, 50)).toEqual([255, 0, 0]);
});
