import { expect, test } from 'bun:test';
import { intersectPathClip } from '../src/raster/clip.ts';
import { clipCoverageAt } from '../src/raster/clip-region.ts';
import {
  clipMask,
  luminanceOf,
  type MaskKind,
  transferMask,
  turnIntoMask,
} from '../src/raster/mask-values.ts';
import { PathVerb } from '../src/raster/path.ts';
import { createSurface, createTransparentSurface } from '../src/raster/surface.ts';

const SIDES = [20, 200];

function gradient(side: number) {
  const surface = createTransparentSurface(side, side);
  for (let index = 0; index < side * side; index++) {
    surface.pixels.set([index % 256, (index * 3) % 256, (index * 7) % 256, index % 251], index * 4);
  }
  return surface;
}

function expectedValue(index: number, kind: MaskKind): number {
  if (kind === 'alpha') return (index % 251) / 255;
  return (0.3 * (index % 256) + 0.59 * ((index * 3) % 256) + 0.11 * ((index * 7) % 256)) / 255;
}

test.each(SIDES)(
  'una capa de %d píxeles de lado se convierte en su luminosidad o su alfa',
  (side) => {
    for (const kind of ['alpha', 'luminosity'] as const) {
      const values = turnIntoMask(gradient(side), kind);
      const worst = values.reduce(
        (largest, value, index) => Math.max(largest, Math.abs(value - expectedValue(index, kind))),
        0,
      );
      expect(values.length).toBe(side * side);
      expect(worst).toBeLessThan(1e-6);
    }
  },
);

test('la función de transferencia se aplica a cada valor de la máscara', () => {
  const values = Float32Array.of(0, 0.5, 1);
  transferMask(values, Float32Array.of(1, 0.25, 0));
  expect([...values]).toEqual([1, 0.25, 0]);
});

test('fuera del recorte la máscara vale lo que vale el exterior', () => {
  const side = 20;
  const surface = createTransparentSurface(side, side);
  const { clip } = intersectPathClip(
    surface,
    undefined,
    {
      verbs: Uint8Array.of(PathVerb.move, PathVerb.line, PathVerb.line, PathVerb.close),
      points: Float64Array.of(2.5, 3.5, 17.25, 6, 5, 18),
    },
    'nonzero',
  );
  const values = new Float32Array(side * side).fill(0.75);
  clipMask(values, surface, clip, 0.25);
  for (const [index, value] of values.entries()) {
    const weight = clipCoverageAt(clip, index % side, Math.floor(index / side));
    expect(value).toBeCloseTo(0.25 + 0.5 * weight, 6);
  }
});

test('el color de fondo vale lo mismo dentro y fuera de la máscara', () => {
  const colors = Array.from({ length: 4096 }, (_, index) => ({
    red: (index * 7) % 256,
    green: (index * 171) % 256,
    blue: (index * 251) % 256,
  }));
  for (const side of [1, 128]) {
    for (const color of side === 1 ? colors : colors.slice(0, 200)) {
      const [inside] = turnIntoMask(createSurface(side, side, color), 'luminosity');
      expect(luminanceOf(color)).toBe(inside ?? Number.NaN);
    }
  }
});
