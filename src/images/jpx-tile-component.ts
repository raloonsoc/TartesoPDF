import {
  type JpxBudget,
  JpxDataError,
  releaseMemory,
  spendMemory,
  spendWork,
} from './jpx-budget.ts';
import { type Grid, synthesize } from './jpx-dwt.ts';
import {
  type Band,
  type CodeBlock,
  HIGH_HORIZONTAL,
  HIGH_VERTICAL,
  type Area,
  type Resolution,
  type TileComponent,
} from './jpx-geometry.ts';
import type { JpxModule, Samples } from './jpx-module.ts';

export type Scratch = {
  readonly budget: JpxBudget;
  problem: string | undefined;
};

type Level = {
  readonly samples: Samples;
  readonly grid: Grid;
};

const MAX_PLANES = 30;
const MANTISSA_SCALE = 2048;
const BLOCK_WORK = 256;
const PASS_SAMPLE_WORK = 2;
const BYTE_WORK = 16;
const SYNTHESIS_WORK = 4;
const IRREVERSIBLE_COLUMN_PASSES = 3;

export function createScratch(budget: JpxBudget): Scratch {
  return { budget, problem: undefined };
}

export function decodeComponent(
  scratch: Scratch,
  module: JpxModule,
  component: TileComponent,
  depth: number,
  full: Samples,
  half: Samples,
  top: number = component.resolutions.length - 1,
): void {
  const { resolutions } = component;
  const { budget } = scratch;
  let previous: Level | undefined;
  for (let index = 0; index <= top; index++) {
    const resolution = resolutions[index];
    if (resolution === undefined) continue;
    const samples = (top - index) % 2 === 0 ? full : half;
    const grid = {
      x0: resolution.x0,
      y0: resolution.y0,
      width: resolution.x1 - resolution.x0,
      height: resolution.y1 - resolution.y0,
    };
    samples.fill(0, 0, grid.width * grid.height);
    if (previous !== undefined) spread(module, previous, samples, grid);
    decodeBands(scratch, module, component, resolution, depth, samples, grid);
    if (index > 0 && grid.width > 0 && grid.height > 0) {
      synthesize(module, samples, grid, (count) => spendWork(budget, count * SYNTHESIS_WORK));
    }
    previous = { samples, grid };
  }
}

export function synthesisWork({ x0, y0, x1, y1 }: Area, reversible: boolean): number {
  const width = x1 - x0;
  const height = y1 - y0;
  const rows = width > 1 ? 1 : 0;
  const columns = height > 1 ? (reversible ? 1 : IRREVERSIBLE_COLUMN_PASSES) : 0;
  return width * height * (rows + columns) * SYNTHESIS_WORK;
}

function spread(module: JpxModule, previous: Level, target: Samples, grid: Grid): void {
  const { samples, grid: low } = previous;
  for (let row = 0; row < low.height; row++) {
    const from = row * low.width;
    const to = ((low.y0 + row) * 2 - grid.y0) * grid.width + low.x0 * 2 - grid.x0;
    module.spreadRow(samples, from, target, to, low.width);
  }
}

function decodeBands(
  scratch: Scratch,
  module: JpxModule,
  component: TileComponent,
  resolution: Resolution,
  depth: number,
  samples: Samples,
  grid: Grid,
): void {
  for (const precinct of resolution.precincts) {
    for (const { band, blocks } of precinct.bands) {
      for (const block of blocks) {
        if (block.passes === 0) continue;
        decodeBlock(scratch, module, component, band, block, depth, samples, grid);
      }
    }
  }
}

type BlockCost = {
  readonly planes: number;
  readonly work: number;
  readonly joined: number;
};

export function blockCost(
  { quantization, shift }: TileComponent,
  band: Band,
  block: CodeBlock,
): BlockCost {
  const planes = quantization.guardBits + band.exponent - 1 + shift - block.zeroPlanes;
  if (planes <= 0 || planes > MAX_PLANES) return { planes, work: 0, joined: 0 };
  const area = (block.x1 - block.x0) * (block.y1 - block.y0);
  let bytes = 0;
  let joined = 0;
  for (const { chunks } of block.segments ?? []) {
    let length = 0;
    for (const chunk of chunks) length += chunk.length;
    bytes += length;
    if (chunks.length > 1) joined += length;
  }
  const work = BLOCK_WORK + area * block.passes * PASS_SAMPLE_WORK + bytes * BYTE_WORK;
  return { planes, work, joined };
}

function decodeBlock(
  scratch: Scratch,
  module: JpxModule,
  component: TileComponent,
  band: Band,
  block: CodeBlock,
  depth: number,
  samples: Samples,
  grid: Grid,
): void {
  const { planes, work, joined } = blockCost(component, band, block);
  if (planes <= 0) return;
  const { budget } = scratch;
  if (planes > MAX_PLANES) {
    scratch.problem = 'JPX: un bloque de código usa más planos de bits de los admitidos';
    return;
  }
  spendWork(budget, work);
  spendMemory(budget, joined);
  try {
    module.decodeBlock(block, band.orientation, component.style.blockStyle, planes);
  } catch (error) {
    if (!(error instanceof JpxDataError)) throw error;
    scratch.problem = error.message;
  }
  releaseMemory(budget, joined);
  placeBlock(module, component, band, block, depth, samples, grid);
}

function placeBlock(
  module: JpxModule,
  component: TileComponent,
  band: Band,
  block: CodeBlock,
  depth: number,
  samples: Samples,
  grid: Grid,
): void {
  const step = band.orientation === 0 ? 1 : 2;
  const offsetX = (band.orientation & HIGH_HORIZONTAL) !== 0 ? 1 : 0;
  const offsetY = (band.orientation & HIGH_VERTICAL) !== 0 ? 1 : 0;
  const gain = offsetX + offsetY;
  const left = block.x0 * step + offsetX - grid.x0;
  const top = block.y0 * step + offsetY - grid.y0;
  module.placeBlock(samples, {
    start: top * grid.width + left,
    step,
    rowStep: step * grid.width,
    shift: component.shift,
    delta: (2 ** (depth + gain - band.exponent) * (1 + band.mantissa / MANTISSA_SCALE)) / 2,
  });
}
