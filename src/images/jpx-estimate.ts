import { type JpxBudget, JpxDataError, JpxMemoryError, JpxWorkError } from './jpx-budget.ts';
import type { Codestream, TileStream } from './jpx-codestream.ts';
import { scaleArea } from './jpx-geometry.ts';
import { type Plane, planeTileBytes } from './jpx-plane.ts';
import { averageWork, createPlanes } from './jpx-reduction.ts';
import { areaOf, type Group, groupLayout, groupsOf, parseTile, STORE_WORK } from './jpx-tile.ts';
import { blockCost, synthesisWork } from './jpx-tile-component.ts';

const MAX_WORK_PER_SAMPLE = 128;
const MAX_BYTES_PER_SAMPLE = 16;

type Level = {
  readonly planes: readonly Plane[];
  work: number;
  stored: number;
  peak: number;
};

type ParsedTile = ReturnType<typeof parseTile>;

export function estimateHalvings(
  codestream: Codestream,
  limit: number,
  budget: JpxBudget,
  available: (halvings: number) => number,
): number {
  if (limit === 0 || cannotExhaust(codestream, budget)) return 0;
  const levels: Level[] = Array.from({ length: limit + 1 }, (_, halvings) => ({
    planes: createPlanes(codestream, halvings),
    work: 0,
    stored: 0,
    peak: 0,
  }));
  const trial = { ...budget };
  for (const [index, stream] of codestream.tiles) {
    const parsed = parseWithin(codestream, index, stream, trial);
    if (parsed === 'exhausted') return 0;
    if (parsed === undefined) continue;
    const held = budget.retained - trial.retained;
    for (const level of levels) addTile(level, parsed, held);
    trial.retained += parsed.bytes;
  }
  const parsing = budget.work - trial.work;
  const fitting = levels.findIndex(
    (level, halvings) => parsing + level.work <= budget.work && level.peak <= available(halvings),
  );
  return fitting < 0 ? limit : fitting;
}

function cannotExhaust({ size }: Codestream, { work, retained }: JpxBudget): boolean {
  let samples = 0;
  for (const { xStep, yStep } of size.components) {
    const { x0, y0, x1, y1 } = scaleArea(size, xStep, yStep);
    samples += (x1 - x0) * (y1 - y0);
  }
  return samples * MAX_WORK_PER_SAMPLE <= work && samples * MAX_BYTES_PER_SAMPLE <= retained;
}

function parseWithin(
  codestream: Codestream,
  index: number,
  stream: TileStream,
  budget: JpxBudget,
): ParsedTile | 'exhausted' | undefined {
  try {
    return parseTile(codestream, index, stream, budget);
  } catch (error) {
    if (error instanceof JpxMemoryError || error instanceof JpxWorkError) return 'exhausted';
    if (error instanceof JpxDataError) return undefined;
    throw error;
  }
}

function addTile(level: Level, { tile, style }: ParsedTile, held: number): void {
  for (const group of groupsOf(tile, style)) addGroup(level, tile, group, held);
}

function addGroup(level: Level, tile: ParsedTile['tile'], group: Group, held: number): void {
  const layout = groupLayout(tile, group, level.planes);
  if (layout === undefined) return;
  level.peak = Math.max(level.peak, level.stored + held + layout.bytes);
  for (const [offset, component] of layout.components.entries()) {
    const { top = 0, remainingX = 0, remainingY = 0 } = layout.reductions[offset] ?? {};
    for (let index = 0; index <= top; index++) {
      const resolution = component.resolutions[index];
      if (resolution === undefined) continue;
      if (index > 0) level.work += synthesisWork(resolution, component.style.reversible);
      for (const { bands } of resolution.precincts) {
        for (const { band, blocks } of bands) {
          for (const block of blocks) {
            if (block.passes > 0) level.work += blockCost(component, band, block).work;
          }
        }
      }
    }
    const resolution = component.resolutions[top] ?? component;
    level.work += averageWork(resolution, remainingX, remainingY);
    const stored = scaleArea(resolution, 2 ** remainingX, 2 ** remainingY);
    if (group.transform && offset === 0) level.work += areaOf(stored) * group.count * STORE_WORK;
    const plane = level.planes[group.start + offset];
    if (plane === undefined) continue;
    level.work += areaOf(stored) * STORE_WORK;
    level.stored += planeTileBytes(plane, areaOf(stored));
  }
}
