import type { GroupBox, RepeatableGroup } from '../content/draw-target.ts';
import type { Matrix } from '../content/matrix.ts';
import type { Surface } from '../raster/surface.ts';

export type GroupTile = {
  readonly surface: Surface;
  readonly left: number;
  readonly top: number;
};

export type GroupTiles = {
  readonly byForm: WeakMap<object, Map<string, GroupTile>>;
  remainingBytes: number;
  painting: number;
  readonly draws: WeakMap<object, number>;
};

export type GroupPlacement = {
  readonly key: string;
  readonly matrix: Matrix;
  readonly column: number;
  readonly row: number;
};

export const MIN_REPEATED_BYTES = 32 * 1024 * 1024;
export const MIN_REPEATED_DRAWS = 256;
const MAX_TILE_NESTING = 8;
const MAX_TILE_BYTES = 64 * 1024 * 1024;
const TILE_OVERHEAD_BYTES = 256;
const CHANNELS = 4;
const SHAPE_STEPS = 16;
const MAX_AREA_CHANGE = 0.5;
const MIN_SIDE_STEPS = 2;
const PHASE_STEPS = 4;

export function createGroupTiles(): GroupTiles {
  return {
    byForm: new WeakMap(),
    remainingBytes: MAX_TILE_BYTES,
    painting: 0,
    draws: new WeakMap(),
  };
}

export function acceptsTiles(tiles: GroupTiles, group: RepeatableGroup): boolean {
  if (tiles.painting > 0) return tiles.painting < MAX_TILE_NESTING;
  const draws = (tiles.draws.get(group.form) ?? 0) + 1;
  tiles.draws.set(group.form, draws);
  return draws > MIN_REPEATED_DRAWS && group.repeatedBytes > MIN_REPEATED_BYTES;
}

export function placeGroup({ matrix, box }: RepeatableGroup): GroupPlacement | undefined {
  const width = box.right - box.left;
  const height = box.top - box.bottom;
  const x = Math.round(xOf(matrix, box) * PHASE_STEPS);
  const y = Math.round(yOf(matrix, box) * PHASE_STEPS);
  const column = Math.floor(x / PHASE_STEPS);
  const row = Math.floor(y / PHASE_STEPS);
  const phaseX = x - column * PHASE_STEPS;
  const phaseY = y - row * PHASE_STEPS;
  const across = scaleSteps(width, Math.hypot(matrix.a, matrix.b));
  const down = scaleSteps(height, Math.hypot(matrix.c, matrix.d));
  const shape: Matrix = {
    a: snapped(matrix.a, across),
    b: snapped(matrix.b, across),
    c: snapped(matrix.c, down),
    d: snapped(matrix.d, down),
    e: 0,
    f: 0,
  };
  const area = determinant(matrix);
  if (Math.abs(determinant(shape) - area) > Math.abs(area) * MAX_AREA_CHANGE) return undefined;
  return {
    key: [phaseX, phaseY, shape.a, shape.b, shape.c, shape.d].join(' '),
    matrix: {
      ...shape,
      e: phaseX / PHASE_STEPS - xOf(shape, box),
      f: phaseY / PHASE_STEPS - yOf(shape, box),
    },
    column,
    row,
  };
}

function scaleSteps(side: number, scale: number): number {
  const length = side * scale;
  if (!(length > 0)) return 1;
  return side * Math.max(SHAPE_STEPS, MIN_SIDE_STEPS * 2 ** -Math.floor(Math.log2(length)));
}

function snapped(scale: number, steps: number): number {
  return Math.round(scale * steps) / steps;
}

function determinant({ a, b, c, d }: Matrix): number {
  return a * d - b * c;
}

function xOf({ a, c, e }: Matrix, { left, bottom }: GroupBox): number {
  return a * left + c * bottom + e;
}

function yOf({ b, d, f }: Matrix, { left, bottom }: GroupBox): number {
  return b * left + d * bottom + f;
}

export function findTile(tiles: GroupTiles, form: object, key: string): GroupTile | undefined {
  return tiles.byForm.get(form)?.get(key);
}

export function storeTile(tiles: GroupTiles, form: object, key: string, tile: GroupTile): void {
  const { width, height } = tile.surface;
  const bytes = width * height * CHANNELS + TILE_OVERHEAD_BYTES;
  if (bytes > tiles.remainingBytes) return;
  tiles.remainingBytes -= bytes;
  const known = tiles.byForm.get(form) ?? new Map<string, GroupTile>();
  known.set(key, tile);
  tiles.byForm.set(form, known);
}
