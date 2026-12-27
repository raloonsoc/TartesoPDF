import { type JpxBudget, spendMemory } from './jpx-budget.ts';
import type { Area } from './jpx-geometry.ts';
import type { ImageSize } from './jpx-markers.ts';

export type PlaneSamples = Uint8Array | Uint16Array;

export type PlaneTile = Area & {
  readonly data: PlaneSamples;
};

export type Plane = Area & {
  readonly depth: number;
  readonly xStep: number;
  readonly yStep: number;
  readonly halvingsX: number;
  readonly halvingsY: number;
  readonly gridScale: number;
  readonly grid: ImageSize;
  readonly tiles: Map<number, PlaneTile>;
};

const PLANE_TILE_BYTES = 192;

export function planeTile(plane: Plane, index: number, area: Area, budget: JpxBudget): PlaneTile {
  const existing = plane.tiles.get(index);
  if (existing !== undefined) return existing;
  const { x0, y0, x1, y1 } = area;
  const samples = (x1 - x0) * (y1 - y0);
  spendMemory(budget, planeTileBytes(plane, samples));
  const data = plane.depth > 8 ? new Uint16Array(samples) : new Uint8Array(samples);
  const tile = { x0, y0, x1, y1, data };
  plane.tiles.set(index, tile);
  return tile;
}

export function planeTileBytes({ depth }: Plane, samples: number): number {
  return PLANE_TILE_BYTES + samples * (depth > 8 ? 2 : 1);
}

export function createLineReader(plane: Plane): (line: number) => PlaneSamples {
  const width = plane.x1 - plane.x0;
  const buffer = plane.depth > 8 ? new Uint16Array(width) : new Uint8Array(width);
  let current: number | undefined;
  return (line) => {
    if (line !== current) {
      current = line;
      readLine(plane, plane.y0 + line, buffer);
    }
    return buffer;
  };
}

function readLine(plane: Plane, y: number, output: PlaneSamples): void {
  const { tileY, tileHeight, tilesWide } = plane.grid;
  output.fill(2 ** (plane.depth - 1));
  const first = Math.floor((y * plane.yStep * plane.gridScale - tileY) / tileHeight) * tilesWide;
  for (let index = first; index < first + tilesWide; index++) {
    const tile = plane.tiles.get(index);
    if (tile === undefined) continue;
    const width = tile.x1 - tile.x0;
    const start = (y - tile.y0) * width;
    output.set(tile.data.subarray(start, start + width), tile.x0 - plane.x0);
  }
}
