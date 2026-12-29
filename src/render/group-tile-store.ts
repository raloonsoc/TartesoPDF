import type { RepeatableGroup } from '../content/draw-target.ts';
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
  return { draws: new WeakMap(), byForm: new WeakMap(), remainingBytes: MAX_TILE_BYTES };
}

export function isRepeatedOften(tiles: GroupTiles, form: object): boolean {
  const draws = (tiles.draws.get(form) ?? 0) + 1;
  tiles.draws.set(form, draws);
  return draws > MIN_REPEATED_DRAWS;
}

export function placeGroup(group: RepeatableGroup, look: number): GroupPlacement {
  const { matrix, formWidth, formHeight } = group;
  const x = Math.round(matrix.e * PHASE_STEPS);
  const y = Math.round(matrix.f * PHASE_STEPS);
  const column = Math.floor(x / PHASE_STEPS);
  const row = Math.floor(y / PHASE_STEPS);
  const phaseX = x - column * PHASE_STEPS;
  const phaseY = y - row * PHASE_STEPS;
  const shape = [
    matrix.a * formWidth,
    matrix.b * formWidth,
    matrix.c * formHeight,
    matrix.d * formHeight,
  ].map((side) => Math.round(side * SHAPE_STEPS));
  return {
    key: [look, phaseX, phaseY, ...shape].join(' '),
    matrix: { ...matrix, e: phaseX / PHASE_STEPS, f: phaseY / PHASE_STEPS },
    column,
    row,
  };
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
