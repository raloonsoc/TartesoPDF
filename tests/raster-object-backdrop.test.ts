import { expect, test } from 'bun:test';
import {
  createObjectBackdrop,
  MAX_OBJECT_BACKDROP_BYTES,
  recallBackdrop,
} from '../src/raster/object-backdrop.ts';
import { RasterError } from '../src/raster/raster-error.ts';
import { createTransparentSurface } from '../src/raster/surface.ts';

test('el fondo de los objetos compuestos solo gasta memoria donde se pinta', () => {
  const budget = { remainingBytes: MAX_OBJECT_BACKDROP_BYTES };
  const surface = createTransparentSurface(1000, 1000);
  const backdrop = createObjectBackdrop(surface.width, budget);
  recallBackdrop(backdrop, surface, 500, 500, undefined);
  expect(MAX_OBJECT_BACKDROP_BYTES - budget.remainingBytes).toBeLessThan(16 * 1024);
});

test('agotar el presupuesto del fondo es un error', () => {
  const surface = createTransparentSurface(64, 64);
  const backdrop = createObjectBackdrop(surface.width, { remainingBytes: 0 });
  expect(() => recallBackdrop(backdrop, surface, 0, 0, undefined)).toThrow(RasterError);
});
