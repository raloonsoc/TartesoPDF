import { expect, test } from 'bun:test';
import {
  createBackdropBudget,
  createObjectBackdrop,
  MAX_OBJECT_BACKDROP_BYTES,
  releaseObjectBackdrop,
} from '../src/raster/object-backdrop.ts';

test('el presupuesto del fondo crece con la superficie y tiene un tope', () => {
  const small = createBackdropBudget(100, 100).remainingBytes;
  const page = createBackdropBudget(4240, 6000).remainingBytes;
  expect(page).toBeGreaterThan(small);
  expect(createBackdropBudget(8192, 8192).remainingBytes).toBe(MAX_OBJECT_BACKDROP_BYTES);
});

test('el fondo reserva la superficie entera y la devuelve al cerrarse', () => {
  const budget = createBackdropBudget(100, 100);
  const initial = budget.remainingBytes;
  const backdrop = createObjectBackdrop(100, 100, budget);
  expect(budget.remainingBytes).toBeLessThan(initial);
  if (backdrop !== undefined) releaseObjectBackdrop(backdrop, budget);
  expect(budget.remainingBytes).toBe(initial);
});

test('si no cabe la superficie entera no hay fondo', () => {
  expect(createObjectBackdrop(64, 64, { remainingBytes: 0 })).toBeUndefined();
});
