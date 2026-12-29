import type { Surface } from './surface.ts';

export const MAX_OBJECT_BACKDROP_BYTES = 512 * 1024 * 1024;
export const MIN_OBJECT_BACKDROP_BYTES = 16 * 1024 * 1024;

const PAGE_SHARE = 2;
const TILE_SHIFT = 5;
const TILE_SIDE = 1 << TILE_SHIFT;
const TILE_MASK = TILE_SIDE - 1;
const TILE_PIXELS = TILE_SIDE * TILE_SIDE;
const CHANNELS = 4;
const MAX_CHANNEL = 255;
const TILE_BYTES = TILE_PIXELS * (CHANNELS + 3);

export type BackdropBudget = {
  remainingBytes: number;
};

export type BackdropTile = {
  readonly pixels: Uint8ClampedArray;
  shape: Uint8ClampedArray | undefined;
  readonly touched: Uint8Array;
  coverage: Uint8ClampedArray | undefined;
  object: number;
  complete: boolean;
};

export type ObjectBackdrop = {
  readonly columns: number;
  readonly bytes: number;
  readonly tiles: (BackdropTile | undefined)[];
  current: number;
};

export function createBackdropBudget(width: number, height: number): BackdropBudget {
  const share = backdropBytes(width, height) * PAGE_SHARE;
  return {
    remainingBytes: Math.min(MAX_OBJECT_BACKDROP_BYTES, Math.max(MIN_OBJECT_BACKDROP_BYTES, share)),
  };
}

export function createObjectBackdrop(
  width: number,
  height: number,
  budget: BackdropBudget,
): ObjectBackdrop | undefined {
  const bytes = backdropBytes(width, height);
  if (bytes > budget.remainingBytes) return undefined;
  budget.remainingBytes -= bytes;
  return { columns: Math.ceil(width / TILE_SIDE), bytes, tiles: [], current: 1 };
}

export function releaseObjectBackdrop(backdrop: ObjectBackdrop, budget: BackdropBudget): void {
  budget.remainingBytes += backdrop.bytes;
  backdrop.tiles.length = 0;
}

export function startObject(backdrop: ObjectBackdrop): void {
  backdrop.current += 1;
}

export function backdropIndex(x: number, y: number): number {
  return ((y & TILE_MASK) << TILE_SHIFT) | (x & TILE_MASK);
}

export function accumulateCoverage(
  mask: Uint8ClampedArray,
  index: number,
  shape: number,
  clipped: number,
  initialByte: number,
): void {
  const initial = initialByte / MAX_CHANNEL;
  const added = shape * initial + clipped * (1 - initial);
  const previous = (mask[index] ?? 0) / MAX_CHANNEL;
  mask[index] = Math.round((added + previous * (1 - shape)) * MAX_CHANNEL);
}

export function rememberBackdrop(
  backdrop: ObjectBackdrop,
  surface: Surface,
  left: number,
  top: number,
  right: number,
  bottom: number,
): void {
  if (!(left < right && top < bottom)) return;
  const lastColumn = (right - 1) >> TILE_SHIFT;
  const lastRow = (bottom - 1) >> TILE_SHIFT;
  for (let row = top >> TILE_SHIFT; row <= lastRow; row++) {
    for (let column = left >> TILE_SHIFT; column <= lastColumn; column++) {
      const tile = currentTile(backdrop, column, row);
      if (!tile.complete) completeTile(tile, surface, column, row);
    }
  }
}

function currentTile(backdrop: ObjectBackdrop, column: number, row: number): BackdropTile {
  const position = row * backdrop.columns + column;
  let tile = backdrop.tiles[position];
  if (tile === undefined) {
    tile = createTile();
    backdrop.tiles[position] = tile;
  }
  if (tile.object !== backdrop.current) {
    tile.touched.fill(0);
    tile.complete = false;
    tile.object = backdrop.current;
  }
  return tile;
}

function completeTile(tile: BackdropTile, surface: Surface, column: number, row: number): void {
  const left = column << TILE_SHIFT;
  const top = row << TILE_SHIFT;
  const width = Math.min(TILE_SIDE, surface.width - left);
  const height = Math.min(TILE_SIDE, surface.height - top);
  const untouched = !tile.touched.includes(1);
  for (let line = 0; line < height; line++) {
    const local = line << TILE_SHIFT;
    const source = ((top + line) * surface.width + left) * CHANNELS;
    if (untouched) {
      tile.pixels.set(surface.pixels.subarray(source, source + width * CHANNELS), local * CHANNELS);
      continue;
    }
    for (let index = 0; index < width; index++) {
      if (tile.touched[local + index] === 1) continue;
      const from = source + index * CHANNELS;
      tile.pixels.set(surface.pixels.subarray(from, from + CHANNELS), (local + index) * CHANNELS);
    }
  }
  tile.touched.fill(1);
  tile.complete = true;
}

export function recallBackdrop(
  backdrop: ObjectBackdrop,
  surface: Surface,
  x: number,
  y: number,
  shape: Uint8ClampedArray | undefined,
  coverage: Uint8ClampedArray | undefined,
): BackdropTile | undefined {
  const tile = currentTile(backdrop, x >> TILE_SHIFT, y >> TILE_SHIFT);
  const local = backdropIndex(x, y);
  if (tile.touched[local] === 1) return tile;
  tile.touched[local] = 1;
  const index = y * surface.width + x;
  const source = index * CHANNELS;
  const target = local * CHANNELS;
  const pixels = surface.pixels;
  tile.pixels[target] = pixels[source] ?? 0;
  tile.pixels[target + 1] = pixels[source + 1] ?? 0;
  tile.pixels[target + 2] = pixels[source + 2] ?? 0;
  tile.pixels[target + 3] = pixels[source + 3] ?? 0;
  if (shape !== undefined) {
    tile.shape ??= new Uint8ClampedArray(TILE_PIXELS);
    tile.shape[local] = shape[index] ?? 0;
  }
  if (coverage !== undefined) {
    tile.coverage ??= new Uint8ClampedArray(TILE_PIXELS);
    tile.coverage[local] = coverage[index] ?? 0;
  }
  return undefined;
}

function backdropBytes(width: number, height: number): number {
  return Math.ceil(width / TILE_SIDE) * Math.ceil(height / TILE_SIDE) * TILE_BYTES;
}

function createTile(): BackdropTile {
  return {
    pixels: new Uint8ClampedArray(TILE_PIXELS * CHANNELS),
    shape: undefined,
    touched: new Uint8Array(TILE_PIXELS),
    coverage: undefined,
    object: 0,
    complete: false,
  };
}
