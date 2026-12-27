import { describe, expect, test } from 'bun:test';
import { type BlendMode, blendRgb } from '../src/raster/blend.ts';

const BACKDROP = [0.25, 0.5, 0.75] as const;
const SOURCE = [0.5, 0.25, 0.75] as const;

const EXPECTED: readonly (readonly [BlendMode, readonly [number, number, number]])[] = [
  ['normal', [0.5, 0.25, 0.75]],
  ['multiply', [0.125, 0.125, 0.5625]],
  ['screen', [0.625, 0.625, 0.9375]],
  ['overlay', [0.25, 0.25, 0.875]],
  ['darken', [0.25, 0.25, 0.75]],
  ['lighten', [0.5, 0.5, 0.75]],
  ['color-dodge', [0.5, 0.666667, 1]],
  ['color-burn', [0, 0, 0.666667]],
  ['hard-light', [0.25, 0.25, 0.875]],
  ['soft-light', [0.25, 0.375, 0.808013]],
  ['difference', [0.25, 0.25, 0]],
  ['exclusion', [0.5, 0.5, 0.375]],
  ['hue', [0.5725, 0.3225, 0.8225]],
  ['saturation', [0.25, 0.5, 0.75]],
  ['color', [0.5725, 0.3225, 0.8225]],
  ['luminosity', [0.1775, 0.4275, 0.6775]],
];

function blend(mode: BlendMode, backdrop: readonly number[], source: readonly number[]): number[] {
  const output = new Float64Array(3);
  blendRgb(
    mode,
    backdrop[0] ?? 0,
    backdrop[1] ?? 0,
    backdrop[2] ?? 0,
    source[0] ?? 0,
    source[1] ?? 0,
    source[2] ?? 0,
    output,
  );
  return [output[0] ?? Number.NaN, output[1] ?? Number.NaN, output[2] ?? Number.NaN];
}

describe('modos de fusión ISO 32000', () => {
  test.each(EXPECTED)('el modo %s da la fórmula de la norma', (mode, expected) => {
    const actual = blend(mode, BACKDROP, SOURCE);
    for (let channel = 0; channel < 3; channel += 1) {
      expect(actual[channel] ?? Number.NaN).toBeCloseTo(expected[channel] ?? Number.NaN, 5);
    }
  });

  test('los extremos de color dodge y color burn evitan divisiones por cero', () => {
    expect(blend('color-dodge', [0, 0.25, 0.5], [0.5, 1, 0])).toEqual([0, 1, 0.5]);
    expect(blend('color-burn', [1, 0.25, 0.5], [0.5, 0, 1])).toEqual([1, 0, 0.5]);
  });

  test('los modos no separables conservan luminosidad y saturación', () => {
    const backdrop = [0.8, 0.4, 0.2] as const;
    const source = [0.2, 0.7, 0.5] as const;
    const hue = blend('hue', backdrop, source);
    const color = blend('color', backdrop, source);
    const saturation = blend('saturation', backdrop, source);
    const luminosity = blend('luminosity', backdrop, source);
    expect(hue).not.toEqual(color);
    expect(saturation).not.toEqual(luminosity);
    const lum = (rgb: readonly number[]): number =>
      0.3 * (rgb[0] ?? 0) + 0.59 * (rgb[1] ?? 0) + 0.11 * (rgb[2] ?? 0);
    expect(lum(hue)).toBeCloseTo(lum(backdrop), 6);
    expect(lum(color)).toBeCloseTo(lum(backdrop), 6);
    expect(lum(saturation)).toBeCloseTo(lum(backdrop), 6);
    expect(lum(luminosity)).toBeCloseTo(lum(source), 6);
  });
});
