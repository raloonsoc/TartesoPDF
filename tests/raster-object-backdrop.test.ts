import { expect, test } from 'bun:test';
import type { PaintOptions } from '../src/raster/composite.ts';
import type { Clip } from '../src/raster/clip-region.ts';
import { fillPath } from '../src/raster/fill.ts';
import { type Path, PathVerb } from '../src/raster/path.ts';
import { type Color, createPageSurface, type Surface } from '../src/raster/surface.ts';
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

const SIDE = 80;
const RED: Color = { red: 255, green: 0, blue: 0 };
const GREEN: Color = { red: 0, green: 255, blue: 0 };
const BLUE: Color = { red: 0, green: 0, blue: 255 };
const HALF_BLUE = [127, 127, 255];
const HALF = 0.5;

function band(left: number, right: number): Path {
  const { move, line, close } = PathVerb;
  return {
    verbs: Uint8Array.of(move, line, line, line, close),
    points: Float64Array.of(left, 0, right, 0, right, SIDE, left, SIDE),
  };
}

function openObject() {
  const surface = createPageSurface(SIDE, SIDE);
  surface.pixels.fill(255);
  const object = createObjectBackdrop(SIDE, SIDE, createBackdropBudget(SIDE, SIDE));
  if (object === undefined) throw new Error('No cabe el fondo del objeto');
  const paint = (opacity: number): PaintOptions => ({
    opacity,
    blendMode: 'normal',
    softMask: undefined,
    knockout: undefined,
    object,
  });
  return { surface, paint };
}

function expectColor(surface: Surface, x: number, y: number, expected: readonly number[]): void {
  const start = (y * SIDE + x) * 4;
  for (const [channel, value] of expected.entries()) {
    expect(Math.abs((surface.pixels[start + channel] ?? -1) - value)).toBeLessThanOrEqual(1);
  }
}

test('lo opaco de un objeto no borra el fondo que recupera lo translúcido', () => {
  const { surface, paint } = openObject();

  fillPath(surface, band(0, 10), 'nonzero', RED, undefined, paint(HALF));
  fillPath(surface, band(5, 60), 'nonzero', GREEN, undefined, paint(1));
  expectColor(surface, 7, 40, [0, 255, 0]);
  fillPath(surface, band(0, 70), 'nonzero', BLUE, undefined, paint(HALF));

  for (const x of [2, 7, 20, 40, 58, 65]) expectColor(surface, x, 40, HALF_BLUE);
});

test('lo opaco con un recorte parcial mezcla con el fondo del objeto', () => {
  const { surface, paint } = openObject();
  const clip: Clip = {
    left: 0,
    top: 0,
    right: SIDE,
    bottom: SIDE,
    maskLeft: 0,
    maskTop: 0,
    maskWidth: SIDE,
    maskRepeats: 0,
    mask: new Float32Array(SIDE * SIDE).fill(HALF),
  };

  fillPath(surface, band(0, 40), 'nonzero', BLUE, undefined, paint(1));
  fillPath(surface, band(0, 40), 'nonzero', RED, clip, paint(1));

  expectColor(surface, 20, 40, [255, 127, 127]);
});
