import { RasterError } from './raster-error.ts';
import type { Surface } from './surface.ts';

export const MAX_OBJECT_BACKDROP_BYTES = 160 * 1024 * 1024;

const TILE_SHIFT = 5;
const TILE_SIDE = 1 << TILE_SHIFT;
const TILE_MASK = TILE_SIDE - 1;
const TILE_PIXELS = TILE_SIDE * TILE_SIDE;
const CHANNELS = 4;
const TILE_BYTES = TILE_PIXELS * (CHANNELS + Uint32Array.BYTES_PER_ELEMENT + 1);

export type BackdropBudget = {
  remainingBytes: number;
};

export type BackdropTile = {
  readonly pixels: Uint8ClampedArray;
  readonly shape: Uint8ClampedArray;
  readonly stamps: Uint32Array;
};

export type ObjectBackdrop = {
  readonly columns: number;
  readonly tiles: (BackdropTile | undefined)[];
  readonly budget: BackdropBudget;
  stamp: number;
};

export function createBackdropBudget(): BackdropBudget {
  return { remainingBytes: MAX_OBJECT_BACKDROP_BYTES };
}

export function createObjectBackdrop(width: number, budget: BackdropBudget): ObjectBackdrop {
  return { columns: Math.ceil(width / TILE_SIDE), tiles: [], budget, stamp: 1 };
}

export function startObject(backdrop: ObjectBackdrop): void {
  backdrop.stamp += 1;
}

export function backdropIndex(x: number, y: number): number {
  return ((y & TILE_MASK) << TILE_SHIFT) | (x & TILE_MASK);
}

export function recallBackdrop(
  backdrop: ObjectBackdrop,
  surface: Surface,
  x: number,
  y: number,
  shape: Uint8ClampedArray | undefined,
): BackdropTile | undefined {
  const position = (y >> TILE_SHIFT) * backdrop.columns + (x >> TILE_SHIFT);
  let tile = backdrop.tiles[position];
  if (tile === undefined) {
    tile = createTile(backdrop.budget);
    backdrop.tiles[position] = tile;
  }
  const local = backdropIndex(x, y);
  if (tile.stamps[local] === backdrop.stamp) return tile;
  tile.stamps[local] = backdrop.stamp;
  const index = y * surface.width + x;
  const source = index * CHANNELS;
  const target = local * CHANNELS;
  const pixels = surface.pixels;
  tile.pixels[target] = pixels[source] ?? 0;
  tile.pixels[target + 1] = pixels[source + 1] ?? 0;
  tile.pixels[target + 2] = pixels[source + 2] ?? 0;
  tile.pixels[target + 3] = pixels[source + 3] ?? 0;
  if (shape !== undefined) tile.shape[local] = shape[index] ?? 0;
  return undefined;
}

function createTile(budget: BackdropBudget): BackdropTile {
  if (TILE_BYTES > budget.remainingBytes) {
    throw new RasterError('Se agotó el presupuesto de memoria de los objetos compuestos');
  }
  budget.remainingBytes -= TILE_BYTES;
  return {
    pixels: new Uint8ClampedArray(TILE_PIXELS * CHANNELS),
    shape: new Uint8ClampedArray(TILE_PIXELS),
    stamps: new Uint32Array(TILE_PIXELS),
  };
}
