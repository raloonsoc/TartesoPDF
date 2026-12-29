import { expect, test } from 'bun:test';
import { createFlood, floodClip, settleFlood } from '../src/raster/clip-flood.ts';
import type { Clip } from '../src/raster/clip-region.ts';
import type { PaintOptions } from '../src/raster/composite.ts';
import { type Matrix, type Path, PathVerb } from '../src/raster/path.ts';
import type { StrokeStyle } from '../src/raster/stroke.ts';
import {
  type Color,
  createPageSurface,
  createTransparentSurface,
  type Surface,
  withStripes,
} from '../src/raster/surface.ts';
import { fillTiny, strokeTiny } from '../src/raster/tiny.ts';

const SIZE = 40;
const ROUNDS = 6000;
const INK: Color = { red: 30, green: 90, blue: 200 };
const SQUARE: Path = {
  verbs: Uint8Array.of(PathVerb.move, PathVerb.line, PathVerb.line, PathVerb.line, PathVerb.close),
  points: Float64Array.of(0, 0, 34, 0, 34, 34, 0, 34),
};
const LINE: Path = {
  verbs: Uint8Array.of(PathVerb.move, PathVerb.line),
  points: Float64Array.of(0, 0, 17, -23),
};
const ROUND: StrokeStyle = {
  width: 20,
  cap: 'round',
  join: 'miter',
  miterLimit: 10,
  dash: { lengths: [], phase: 0 },
};

function sequence(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function plainSurface(alpha: number): Surface {
  const surface = createTransparentSurface(SIZE, SIZE);
  if (alpha > 0) fillWith(surface, alpha);
  return surface;
}

function moduleSurface(alpha: number): Surface {
  const surface = createPageSurface(SIZE, SIZE);
  fillWith(surface, alpha);
  return surface;
}

function fillWith(surface: Surface, alpha: number): void {
  for (let offset = 0; offset < surface.pixels.length; offset += 4) {
    surface.pixels.set(alpha === 0 ? [0, 0, 0, 0] : [240, 200, 160, alpha], offset);
  }
}

function placement(random: () => number): Matrix {
  const turn = random() * Math.PI * 2;
  const scale = 0.004 + random() * 0.012;
  return {
    a: Math.cos(turn) * scale,
    b: Math.sin(turn) * scale,
    c: -Math.sin(turn) * scale,
    d: Math.cos(turn) * scale,
    e: random() * (SIZE + 4) - 2,
    f: random() * (SIZE + 4) - 2,
  };
}

function diskClip(random: () => number): Clip & { readonly mask: Float32Array } {
  const mask = new Float32Array(SIZE * SIZE);
  for (let index = 0; index < mask.length; index++) {
    const distance = Math.hypot((index % SIZE) - SIZE / 2, Math.floor(index / SIZE) - SIZE / 2);
    mask[index] = distance > SIZE / 2 - 2 ? 0 : distance < SIZE / 3 ? 1 : random();
  }
  return {
    left: 1,
    top: 2,
    right: SIZE - 1,
    bottom: SIZE - 3,
    mask,
    maskLeft: 0,
    maskTop: 0,
    maskWidth: SIZE,
    maskRepeats: 0,
  };
}

function greatestDifference(first: Surface, second: Surface): number {
  return first.pixels.reduce(
    (worst, value, index) => Math.max(worst, Math.abs(value - (second.pixels[index] ?? 0))),
    0,
  );
}

const TRANSLUCENT: PaintOptions = {
  opacity: 0.6,
  blendMode: 'normal',
  softMask: undefined,
  knockout: undefined,
};

for (const { name, alpha, masked, paint, allowed } of [
  { name: 'sobre papel opaco', alpha: 255, masked: false, paint: undefined, allowed: 0 },
  { name: 'con una máscara de recorte', alpha: 255, masked: true, paint: undefined, allowed: 0 },
  { name: 'con opacidad', alpha: 255, masked: true, paint: TRANSLUCENT, allowed: 0 },
]) {
  test(`las formas diminutas salen igual en Rust y en TypeScript ${name}`, () => {
    const random = sequence(name.length);
    const clip = masked ? diskClip(random) : undefined;
    const plain = plainSurface(alpha);
    const inModule = moduleSurface(alpha);
    let taken = 0;
    for (let round = 0; round < ROUNDS; round++) {
      const matrix = placement(random);
      const [first, second] = [plain, inModule].map((surface) =>
        round % 2 === 0
          ? fillTiny(surface, SQUARE, matrix, INK, clip, paint)
          : strokeTiny(surface, LINE, ROUND, matrix, INK, clip, paint),
      );
      expect(second).toBe(first ?? false);
      if (first) taken++;
    }

    expect(taken).toBeGreaterThan(ROUNDS / 2);
    expect(greatestDifference(plain, inModule)).toBeLessThanOrEqual(allowed);
  });
}

test('una forma diminuta sobre una capa vacía deja su color y su cobertura', () => {
  const surface = moduleSurface(0);
  const matrix: Matrix = { a: 0.5 / 34, b: 0, c: 0, d: 0.5 / 34, e: 5, f: 7 };

  expect(fillTiny(surface, SQUARE, matrix, INK)).toBe(true);

  const offset = (7 * SIZE + 5) * 4;
  expect([...surface.pixels.subarray(offset, offset + 4)]).toEqual([30, 90, 200, 64]);
});

test('una forma diminuta solo pinta las franjas que le tocan al núcleo', () => {
  const whole = moduleSurface(255);
  const striped = withStripes(whole, { index: 1, count: 2, offset: 0 });
  const before = whole.pixels.slice();

  expect(fillTiny(striped, SQUARE, { a: 0.02, b: 0, c: 0, d: 0.02, e: 5, f: 4 }, INK)).toBe(true);
  expect(whole.pixels).toEqual(before);

  expect(fillTiny(striped, SQUARE, { a: 0.02, b: 0, c: 0, d: 0.02, e: 5, f: 20 }, INK)).toBe(true);
  expect(whole.pixels).not.toEqual(before);
});

test('un recorte inundado de color sale igual en Rust y en TypeScript', () => {
  const random = sequence(5);
  const plain = plainSurface(255);
  const inModule = moduleSurface(255);
  const floods = [plain, inModule].map((surface) => createFlood(surface));
  for (let round = 0; round < 40; round++) {
    const clip = diskClip(random);
    const color = { red: random() * 255, green: random() * 255, blue: random() * 255 };
    const whole = {
      red: Math.round(color.red),
      green: Math.round(color.green),
      blue: Math.round(color.blue),
    };
    for (const flood of floods) floodClip(flood, clip, whole);
  }
  for (const flood of floods) settleFlood(flood);

  expect(greatestDifference(plain, inModule)).toBeLessThanOrEqual(1);
});
