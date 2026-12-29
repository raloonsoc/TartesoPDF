import { expect, test } from 'bun:test';
import type { BlendMode } from '../src/raster/blend.ts';
import { drawImage } from '../src/raster/draw-image.ts';
import { fillPath } from '../src/raster/fill.ts';
import { type Path, PathVerb } from '../src/raster/path.ts';
import {
  createPageSurface,
  createTransparentSurface,
  type Surface,
} from '../src/raster/surface.ts';
import {
  compositeTransparencyLayer,
  createTransparencyBudget,
  type LayerCompositeOptions,
} from '../src/raster/transparency.ts';

const SIDE = 96;
const PIXELS = SIDE * SIDE;
const OPACITY = 0.8;
const INK = { red: 250, green: 90, blue: 20 };
const COVER: Path = {
  verbs: Uint8Array.of(PathVerb.move, PathVerb.line, PathVerb.line, PathVerb.line, PathVerb.close),
  points: Float64Array.of(-5, -5, SIDE + 5, -5, SIDE + 5, SIDE + 5, -5, SIDE + 5),
};

type Blend = (backdrop: number, source: number) => number;

const multiply: Blend = (b, s) => b * s;
const screen: Blend = (b, s) => 1 - (1 - b) * (1 - s);
const hardLight: Blend = (b, s) => (s <= 0.5 ? multiply(b, 2 * s) : screen(b, 2 * s - 1));
const curve = (b: number): number => (b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b));

const MODES: readonly { readonly mode: BlendMode; readonly blend: Blend }[] = [
  { mode: 'multiply', blend: multiply },
  { mode: 'screen', blend: screen },
  { mode: 'overlay', blend: (b, s) => hardLight(s, b) },
  { mode: 'darken', blend: Math.min },
  { mode: 'lighten', blend: Math.max },
  { mode: 'color-dodge', blend: (b, s) => (b === 0 ? 0 : b >= 1 - s ? 1 : b / (1 - s)) },
  { mode: 'color-burn', blend: (b, s) => (b === 1 ? 1 : 1 - b >= s ? 0 : 1 - (1 - b) / s) },
  { mode: 'hard-light', blend: hardLight },
  {
    mode: 'soft-light',
    blend: (b, s) => (s <= 0.5 ? b - (1 - 2 * s) * b * (1 - b) : b + (2 * s - 1) * (curve(b) - b)),
  },
  { mode: 'difference', blend: (b, s) => Math.abs(b - s) },
  { mode: 'exclusion', blend: (b, s) => b + s - 2 * b * s },
];

function noise(length: number, seed: number): Uint8ClampedArray {
  const bytes = new Uint8ClampedArray(length);
  let state = seed;
  for (let index = 0; index < length; index++) {
    state = (state * 1103515245 + 12345) % 2147483648;
    bytes[index] = state >>> 16;
  }
  return bytes;
}

function noisySurface(create: (width: number, height: number) => Surface, seed: number): Surface {
  const surface = create(SIDE, SIDE);
  surface.pixels.set(noise(4 * PIXELS, seed));
  return surface;
}

function composed(
  backdrop: ArrayLike<number>,
  source: readonly number[],
  alpha: number,
  blend: Blend,
): number[] {
  const below = (backdrop[3] ?? 0) / 255;
  const total = alpha + below * (1 - alpha);
  const color = [0, 1, 2].map((channel) => {
    const b = (backdrop[channel] ?? 0) / 255;
    const s = (source[channel] ?? 0) / 255;
    const mixed = (1 - below) * s + below * blend(b, s);
    return (255 * ((1 - alpha) * below * b + alpha * mixed)) / total;
  });
  return [...color, 255 * total];
}

function worstError(surface: Surface, expected: (offset: number) => readonly number[]): number {
  let worst = 0;
  for (let offset = 0; offset < surface.pixels.length; offset += 4) {
    const levels = expected(offset);
    if ((levels[3] ?? 0) < 1) continue;
    for (const [channel, level] of levels.entries()) {
      worst = Math.max(worst, Math.abs((surface.pixels[offset + channel] ?? 0) - level));
    }
  }
  return worst;
}

function layerOptions(mode: BlendMode, isolated: boolean): LayerCompositeOptions {
  return {
    isolated,
    opacity: OPACITY,
    blendMode: mode,
    softMask: undefined,
    knockout: undefined,
    sourceShape: isolated ? undefined : noise(PIXELS, 77),
    destinationShape: undefined,
  };
}

test.each(MODES)('rellenar con $mode sigue la fórmula de fusión', ({ mode, blend }) => {
  const surface = noisySurface(createPageSurface, 5);
  const before = surface.pixels.slice();
  const paint = { opacity: OPACITY, blendMode: mode, softMask: undefined, knockout: undefined };

  fillPath(surface, COVER, 'nonzero', INK, undefined, paint);

  const source = [INK.red, INK.green, INK.blue];
  const worst = worstError(surface, (at) =>
    composed(before.subarray(at, at + 4), source, OPACITY, blend),
  );
  expect(worst).toBeLessThanOrEqual(0.51);
});

test.each(
  MODES.flatMap((entry) => [
    { ...entry, name: 'recta', matrix: { a: 50, b: 0, c: 0, d: 50, e: -20, f: -20 } },
    { ...entry, name: 'girada', matrix: { a: 40, b: 40, c: -40, d: 40, e: 48, f: -112 } },
  ]),
)('una imagen $name con $mode sigue la fórmula de fusión', ({ mode, blend, matrix }) => {
  const surface = noisySurface(createPageSurface, 5);
  const before = surface.pixels.slice();
  const paint = { opacity: OPACITY, blendMode: mode, softMask: undefined, knockout: undefined };
  const source = [INK.red, INK.green, INK.blue];
  const row = Uint8Array.from([source, source, source, source].flat());
  const rows = () => [row, row, row, row].values();

  drawImage(
    surface,
    { width: 4, height: 4, format: 'rgb', rows },
    matrix,
    undefined,
    undefined,
    paint,
  );

  const worst = worstError(surface, (at) =>
    composed(before.subarray(at, at + 4), source, OPACITY, blend),
  );
  expect(worst).toBeLessThanOrEqual(0.51);
});

test.each(MODES)('una capa aislada con $mode sigue la fórmula de fusión', ({ mode, blend }) => {
  const surface = noisySurface(createPageSurface, 5);
  const before = surface.pixels.slice();
  const layer = noisySurface(createTransparentSurface, 9);
  const budget = createTransparencyBudget();

  compositeTransparencyLayer(surface, 0, 0, layer, layerOptions(mode, true), budget);

  const worst = worstError(surface, (at) => {
    const source = [...layer.pixels.subarray(at, at + 4)];
    const alpha = (OPACITY * (source[3] ?? 0)) / 255;
    const backdrop = before.subarray(at, at + 4);
    return alpha > 0 ? composed(backdrop, source, alpha, blend) : [...backdrop];
  });
  expect(worst).toBeLessThanOrEqual(0.51);
});

test.each(MODES)('una capa no aislada con $mode recupera igual su color', ({ mode }) => {
  const options = layerOptions(mode, false);
  const layer = noisySurface(createTransparentSurface, 9);
  const byRow = noisySurface(createPageSurface, 5);
  const byPixel = noisySurface(createTransparentSurface, 5);

  compositeTransparencyLayer(byRow, 0, 0, layer, options, createTransparencyBudget());
  compositeTransparencyLayer(byPixel, 0, 0, layer, options, createTransparencyBudget());

  expect(worstError(byRow, (at) => [...byPixel.pixels.subarray(at, at + 4)])).toBeLessThanOrEqual(
    1,
  );
});
