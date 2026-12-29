import { describe, expect, test } from 'bun:test';
import { intersectPathClip } from '../src/raster/clip.ts';
import { drawImage, type RasterMatrix } from '../src/raster/draw-image.ts';
import { PathVerb } from '../src/raster/path.ts';
import { createPageSurface } from '../src/raster/surface.ts';

type Box = readonly [left: number, top: number, right: number, bottom: number];

const WIDTH = 23;
const HEIGHT = 17;
const CHANNELS = 3;
const SIDE = 48;
const BACKDROP = 100;
const WHOLE: Box = [0, 0, SIDE, SIDE];

const PIXELS = Uint8Array.from({ length: WIDTH * HEIGHT * CHANNELS }, (_, index) => {
  const column = Math.floor(index / CHANNELS) % WIDTH;
  return column < 8 ? 240 : (index * 2_654_435_761) >>> 24;
});

function rowsOf(pixels: Uint8Array): Iterator<Uint8Array> {
  return Array.from({ length: HEIGHT }, (_, row) =>
    pixels.subarray(row * WIDTH * CHANNELS, (row + 1) * WIDTH * CHANNELS),
  ).values();
}

function share(low: number, high: number, cell: number): number {
  return Math.max(0, Math.min(high, cell + 1) - Math.max(low, cell));
}

function averaged(matrix: RasterMatrix, x: number, y: number, channel: number): readonly number[] {
  const swapped = matrix.a === 0;
  const [across, down] = swapped ? [y - matrix.f, x - matrix.e] : [x - matrix.e, y - matrix.f];
  const scaleAcross = swapped ? matrix.b : matrix.a;
  const scaleDown = swapped ? matrix.c : matrix.d;
  let sum = 0;
  let area = 0;
  for (let row = 0; row < HEIGHT; row++) {
    const height = share(down / scaleDown, (down + 1) / scaleDown, row);
    if (height === 0) continue;
    for (let column = 0; column < WIDTH; column++) {
      const weight = height * share(across / scaleAcross, (across + 1) / scaleAcross, column);
      sum += weight * (PIXELS[(row * WIDTH + column) * CHANNELS + channel] ?? 0);
      area += weight;
    }
  }
  return [area === 0 ? 0 : sum / area, area * scaleAcross * scaleDown];
}

function expectAverages(matrix: RasterMatrix, box?: Box): void {
  const surface = createPageSurface(SIDE, SIDE);
  surface.pixels.fill(BACKDROP);
  for (let alpha = 3; alpha < surface.pixels.length; alpha += 4) surface.pixels[alpha] = 255;
  const [left, top, right, bottom] = box ?? WHOLE;
  const path = {
    verbs: Uint8Array.of(PathVerb.move, PathVerb.line, PathVerb.line, PathVerb.line),
    points: Float64Array.of(left, top, right, top, right, bottom, left, bottom),
  };
  const { clip } = intersectPathClip(surface, undefined, path, 'nonzero');
  const image = { width: WIDTH, height: HEIGHT, rows: () => rowsOf(PIXELS) };
  drawImage(surface, image, matrix, undefined, clip);
  const wrong: number[][] = [];
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      const inside = share(left, right, x) * share(top, bottom, y);
      for (let channel = 0; channel < CHANNELS; channel++) {
        const [level = 0, area = 0] = averaged(matrix, x, y, channel);
        const expected = BACKDROP + (level - BACKDROP) * area * inside;
        const actual = surface.pixels[(y * SIDE + x) * 4 + channel] ?? Number.NaN;
        if (Math.abs(actual - expected) > 1) wrong.push([x, y, channel, actual, expected]);
      }
    }
  }
  expect(wrong).toEqual([]);
}

describe('una imagen a una escala parecida a la suya', () => {
  test.each([
    ['muy ampliada', 2.05, 2.6],
    ['algo ampliada', 1.3, 1.1],
    ['algo reducida', 0.85, 0.9],
    ['casi a la mitad', 0.52, 0.51],
    ['ampliada de ancho y reducida de alto', 1.7, 0.6],
  ])('%s promedia los píxeles que cubre cada celda', (_, across, down) => {
    const straight = { a: across, b: 0, c: 0, d: down, e: 0.3, f: 1.6 };
    const turned = { a: 0, b: across, c: down, d: 0, e: 2.7, f: 0.4 };
    for (const matrix of [straight, turned]) {
      expectAverages(matrix);
      expectAverages(matrix, [3.25, 2.5, 20.75, 11.4]);
    }
  });
});
