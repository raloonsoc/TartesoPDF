import { expect, test } from 'bun:test';
import { drawImage, type RasterImage, type RasterMatrix } from '../src/raster/draw-image.ts';
import { createSurface } from '../src/raster/surface.ts';

const WIDTH = 150;
const HEIGHT = 130;
const SIDE = 256;
const CHANNELS = 3;
const PAPER = 255;
const MATRICES = 60;
const POINTS = 40;
const MIN_SCALE = 0.04;
const SCALE_SPREAD = 0.9;

type Corner = readonly [number, number];
type Axis = 0 | 1;

function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

function cut(corners: readonly Corner[], axis: Axis, limit: number, side: 1 | -1): Corner[] {
  const kept: Corner[] = [];
  let from = corners.at(-1);
  for (const to of corners) {
    if (from === undefined) return kept;
    const before = (from[axis] - limit) * side;
    const after = (to[axis] - limit) * side;
    if (before < 0 !== after < 0) {
      const share = before / (before - after);
      kept.push([from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share]);
    }
    if (after >= 0) kept.push(to);
    from = to;
  }
  return kept;
}

function areaOf(corners: readonly Corner[]): number {
  let twice = 0;
  let from = corners.at(-1);
  for (const to of corners) {
    if (from !== undefined) twice += from[0] * to[1] - to[0] * from[1];
    from = to;
  }
  return Math.abs(twice) / 2;
}

function exactLevels(
  bytes: Uint8Array,
  { a, b, c, d, e, f }: RasterMatrix,
  x: number,
  y: number,
): number[] {
  const determinant = a * d - b * c;
  const toImage = (across: number, down: number): Corner => [
    (d * (across - e) - c * (down - f)) / determinant,
    (a * (down - f) - b * (across - e)) / determinant,
  ];
  const pixel = [toImage(x, y), toImage(x + 1, y), toImage(x + 1, y + 1), toImage(x, y + 1)];
  const columns = pixel.map(([u]) => u);
  const rows = pixel.map(([, v]) => v);
  const levels = [0, 0, 0];
  let covered = 0;
  const lastRow = Math.min(HEIGHT, Math.ceil(Math.max(...rows)));
  const lastColumn = Math.min(WIDTH, Math.ceil(Math.max(...columns)));
  for (let v = Math.max(0, Math.floor(Math.min(...rows))); v < lastRow; v++) {
    const strip = cut(cut(pixel, 1, v, 1), 1, v + 1, -1);
    for (let u = Math.max(0, Math.floor(Math.min(...columns))); u < lastColumn; u++) {
      const share = areaOf(cut(cut(strip, 0, u, 1), 0, u + 1, -1)) / areaOf(pixel);
      covered += share;
      for (let channel = 0; channel < CHANNELS; channel++) {
        const value = bytes[(v * WIDTH + u) * CHANNELS + channel] ?? 0;
        levels[channel] = (levels[channel] ?? 0) + share * value;
      }
    }
  }
  return levels.map((level) => Math.round(level + PAPER * (1 - covered)));
}

function centred(random: () => number, degrees: number, skew: number): RasterMatrix {
  const angle = (degrees * Math.PI) / 180;
  const across = MIN_SCALE + random() ** 2 * SCALE_SPREAD;
  const down = (MIN_SCALE + random() ** 2 * SCALE_SPREAD) * (random() < 0.5 ? -1 : 1);
  const [cosine, sine] = [Math.cos(angle), Math.sin(angle)];
  const a = cosine * across;
  const b = sine * across;
  const c = (skew * cosine - sine) * down;
  const d = (skew * sine + cosine) * down;
  const e = (SIDE - a * WIDTH - c * HEIGHT) / 2 + random();
  const f = (SIDE - b * WIDTH - d * HEIGHT) / 2 + random();
  return { a, b, c, d, e, f };
}

test.each([
  ['recta o girada un cuarto de vuelta', (random) => Math.floor(random() * 4) * 90, 0],
  ['casi recta', (random) => (random() - 0.5) * 10 ** -(random() * 5), 0],
  ['girada', (random) => random() * 360, 0],
  ['girada e inclinada', (random) => random() * 360, 0.5],
] as const satisfies readonly (readonly [string, (random: () => number) => number, number])[])(
  'una imagen reducida y %s se aparta como mucho un nivel del área exacta',
  (_, degrees, skew) => {
    const random = randomFrom(11);
    const bytes = Uint8Array.from({ length: WIDTH * HEIGHT * CHANNELS }, () => random() * 256);
    const stride = WIDTH * CHANNELS;
    const image: RasterImage = {
      width: WIDTH,
      height: HEIGHT,
      format: 'rgb',
      rows: () =>
        Array.from({ length: HEIGHT }, (_, row) =>
          bytes.subarray(row * stride, (row + 1) * stride),
        ).values(),
    };
    let furthest = 0;
    for (let round = 0; round < MATRICES; round++) {
      const matrix = centred(random, degrees(random), skew * (random() * 2 - 1));
      const surface = createSurface(SIDE, SIDE, { red: PAPER, green: PAPER, blue: PAPER });
      drawImage(surface, image, matrix);
      for (let point = 0; point < POINTS; point++) {
        const [u, v] = [random() * WIDTH, random() * HEIGHT];
        const x = Math.floor(matrix.a * u + matrix.c * v + matrix.e);
        const y = Math.floor(matrix.b * u + matrix.d * v + matrix.f);
        for (const [channel, level] of exactLevels(bytes, matrix, x, y).entries()) {
          const drawn = surface.pixels[(y * SIDE + x) * 4 + channel] ?? 0;
          furthest = Math.max(furthest, Math.abs(drawn - level));
        }
      }
    }
    expect(furthest).toBeLessThanOrEqual(1);
  },
);
