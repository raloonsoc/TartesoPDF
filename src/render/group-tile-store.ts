import type { GroupBox, RepeatableGroup } from '../content/draw-target.ts';
import type { Matrix } from '../content/matrix.ts';
import type { Surface } from '../raster/surface.ts';

export type GroupTile = {
  readonly surface: Surface;
  readonly left: number;
  readonly top: number;
};

export type GroupTiles = {
  readonly draws: WeakMap<object, number>;
  readonly byForm: WeakMap<object, Map<string, GroupTile>>;
  remainingBytes: number;
  painting: number;
};

export type GroupPlacement = {
  readonly key: string;
  readonly matrix: Matrix;
  readonly column: number;
  readonly row: number;
};

const MIN_REPEATED_DRAWS = 256;
const MAX_TILE_BYTES = 64 * 1024 * 1024;
const TILE_OVERHEAD_BYTES = 256;
const CHANNELS = 4;
const SHAPE_STEPS = 16;
const PHASE_STEPS = 4;

export function createGroupTiles(): GroupTiles {
  return {
    draws: new WeakMap(),
    byForm: new WeakMap(),
    remainingBytes: MAX_TILE_BYTES,
    painting: 0,
  };
}

export function isRepeatedOften(tiles: GroupTiles, form: object): boolean {
  if (tiles.painting > 0) return true;
  const draws = (tiles.draws.get(form) ?? 0) + 1;
  tiles.draws.set(form, draws);
  return draws > MIN_REPEATED_DRAWS;
}

export function placeGroup({ matrix, box }: RepeatableGroup, look: number): GroupPlacement {
  const width = box.right - box.left;
  const height = box.top - box.bottom;
  const x = Math.round(xOf(matrix, box) * PHASE_STEPS);
  const y = Math.round(yOf(matrix, box) * PHASE_STEPS);
  const column = Math.floor(x / PHASE_STEPS);
  const row = Math.floor(y / PHASE_STEPS);
  const phaseX = x - column * PHASE_STEPS;
  const phaseY = y - row * PHASE_STEPS;
  const shape: Matrix = {
    a: snapped(matrix.a, width),
    b: snapped(matrix.b, width),
    c: snapped(matrix.c, height),
    d: snapped(matrix.d, height),
    e: 0,
    f: 0,
  };
  return {
    key: [look, phaseX, phaseY, shape.a, shape.b, shape.c, shape.d].join(' '),
    matrix: {
      ...shape,
      e: phaseX / PHASE_STEPS - xOf(shape, box),
      f: phaseY / PHASE_STEPS - yOf(shape, box),
    },
    column,
    row,
  };
}

function snapped(scale: number, side: number): number {
  return side > 0 ? Math.round(scale * side * SHAPE_STEPS) / SHAPE_STEPS / side : 0;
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
