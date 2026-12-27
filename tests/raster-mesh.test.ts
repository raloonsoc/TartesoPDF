import { expect, test } from 'bun:test';
import { rasterizeTriangles } from '../src/raster/mesh.ts';
import { RasterError } from '../src/raster/raster-error.ts';
import { workLimit } from './work-limit.ts';

const TWO_TRIANGLES = {
  positions: Float64Array.of(0, 0, 10, 0, 0, 10, 10, 10),
  indices: Int32Array.of(0, 1, 2, 1, 2, 3),
};

const WINDOW = { left: 0, top: 0, right: 10, bottom: 10 };

test('rasterizar triángulos vecinos no deja píxeles sin dueño', () => {
  const { owners } = rasterizeTriangles(TWO_TRIANGLES, WINDOW, workLimit(4000));
  expect(owners.includes(-1)).toBe(false);
});

test('rasterizar falla antes de pasar del presupuesto de píxeles', () => {
  expect(() => rasterizeTriangles(TWO_TRIANGLES, WINDOW, workLimit(600))).toThrow(RasterError);
});
