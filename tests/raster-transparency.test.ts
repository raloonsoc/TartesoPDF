import { expect, test } from 'bun:test';
import { compositePixel, compositePremultipliedPixel } from '../src/raster/composite.ts';
import { RasterError } from '../src/raster/raster-error.ts';
import { createSurface } from '../src/raster/surface.ts';
import {
  allocateTransparencyLayer,
  compositeTransparencyLayer,
  copyTransparencyRegion,
  createTransparencyBudget,
  MAX_TRANSPARENCY_BUDGET_BYTES,
} from '../src/raster/transparency.ts';

test('el presupuesto de capas corta antes de reservar memoria', () => {
  const budget = createTransparencyBudget();
  budget.remainingBytes = 3;
  expect(() => allocateTransparencyLayer(2, 2, budget)).toThrow(RasterError);
  expect(budget.remainingBytes).toBe(3);
  expect(MAX_TRANSPARENCY_BUDGET_BYTES).toBeGreaterThan(0);
});

test('copiar una región de fondo cuenta memoria y trabajo en el presupuesto', () => {
  const budget = createTransparencyBudget();
  budget.remainingWork = 2;
  const parent = createSurface(4, 4, { red: 255, green: 0, blue: 0 });
  expect(() => copyTransparencyRegion(parent, 0, 0, 2, 2, budget)).toThrow(RasterError);
});

test('componer una capa consume trabajo y una capa vacía no altera el destino', () => {
  const budget = createTransparencyBudget();
  const destination = createSurface(2, 2, { red: 255, green: 255, blue: 255 });
  const layer = allocateTransparencyLayer(2, 2, budget);
  layer.pixels[0] = 255;
  layer.pixels[3] = 255;
  budget.remainingWork = 1;
  expect(() =>
    compositeTransparencyLayer(
      destination,
      0,
      0,
      layer,
      {
        isolated: true,
        opacity: 1,
        blendMode: 'normal',
        softMask: undefined,
        knockout: undefined,
        sourceShape: undefined,
        destinationShape: undefined,
      },
      budget,
    ),
  ).toThrow(RasterError);

  const emptyBudget = createTransparencyBudget();
  const emptyLayer = allocateTransparencyLayer(2, 2, emptyBudget);
  const before = destination.pixels.slice();
  compositeTransparencyLayer(
    destination,
    0,
    0,
    emptyLayer,
    {
      isolated: true,
      opacity: 0.5,
      blendMode: 'multiply',
      softMask: undefined,
      knockout: undefined,
      sourceShape: undefined,
      destinationShape: undefined,
    },
    emptyBudget,
  );
  expect([...destination.pixels]).toEqual([...before]);
});

test('el shape acumulado por compositePixel refleja el reemplazo knockout', () => {
  const surface = createSurface(1, 1, { red: 255, green: 255, blue: 255 });
  const backdrop = createSurface(1, 1, { red: 255, green: 255, blue: 255 });
  const shape = new Uint8ClampedArray(1);
  const knockout = { surface: backdrop };
  compositePixel(surface, 0, 0, 1, 0, 0, 1, 1, {
    opacity: 0.5,
    blendMode: 'normal',
    softMask: undefined,
    knockout,
    shape,
  });
  expect(shape[0]).toBe(128);
  compositePixel(surface, 0, 0, 0, 0, 1, 1, 1, {
    opacity: 0.25,
    blendMode: 'normal',
    softMask: undefined,
    knockout,
    shape,
  });
  expect(shape[0]).toBe(64);
});

test('la cobertura geométrica ignora la opacidad constante y la máscara de imagen se incluye', () => {
  const surface = createSurface(1, 1, { red: 255, green: 255, blue: 255 });
  const coverageMask = new Uint8ClampedArray(1);
  compositePixel(surface, 0, 0, 1, 0, 0, 1, 0.5, {
    opacity: 0.5,
    blendMode: 'normal',
    softMask: undefined,
    knockout: undefined,
    coverageMask,
  });
  expect(coverageMask[0]).toBe(128);

  const imageCoverage = new Uint8ClampedArray(1);
  compositePremultipliedPixel(surface, 0, 0, 0, 0.5, 0, 0.5, 1, {
    opacity: 1,
    blendMode: 'normal',
    softMask: undefined,
    knockout: undefined,
    coverageMask: imageCoverage,
  });
  expect(imageCoverage[0]).toBe(128);
});

test('un grupo no aislado conserva los píxeles que no pinta y mezcla los que sí', () => {
  const budget = createTransparencyBudget();
  const levels = 256;
  const destination = createSurface(levels, 2, { red: 255, green: 255, blue: 255 });
  for (let level = 0; level < levels; level++) {
    destination.pixels.set([level, 255 - level, 7, level], level * 4);
  }
  const before = destination.pixels.slice();
  before.set([0, 0, 0, 0], 0);
  const layer = copyTransparencyRegion(destination, 0, 0, levels, 2, budget);
  layer.pixels.set([255, 0, 0, 255], levels * 4);
  before.set([255, 128, 128, 255], levels * 4);
  compositeTransparencyLayer(
    destination,
    0,
    0,
    layer,
    {
      isolated: false,
      opacity: 0.5,
      blendMode: 'normal',
      softMask: undefined,
      knockout: undefined,
      sourceShape: undefined,
      destinationShape: undefined,
    },
    budget,
  );
  expect([...destination.pixels]).toEqual([...before]);
});
