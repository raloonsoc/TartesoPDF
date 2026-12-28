import { BlockDecoder } from './jpx-block.ts';
import {
  type JpxBudget,
  JpxDataError,
  releaseMemory,
  spendMemory,
  spendWork,
} from './jpx-budget.ts';
import { NEGATIVE } from './jpx-contexts.ts';
import { type Grid, synthesizeIrreversible, synthesizeReversible } from './jpx-dwt.ts';
import {
  type Band,
  type CodeBlock,
  HIGH_HORIZONTAL,
  HIGH_VERTICAL,
  type Area,
  type Resolution,
  type TileComponent,
} from './jpx-geometry.ts';

export type Samples = Int32Array | Float32Array;

export type Scratch = {
  readonly decoder: BlockDecoder;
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
  return { decoder: new BlockDecoder(), budget, problem: undefined };
}

export function decodeComponent(
  scratch: Scratch,
  component: TileComponent,
  depth: number,
  full: Samples,
  half: Samples,
  top: number = component.resolutions.length - 1,
): void {
  const { resolutions, style } = component;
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
    if (previous !== undefined) spread(previous, samples, grid);
    decodeBands(scratch, component, resolution, depth, samples, grid);
    if (index > 0 && grid.width > 0 && grid.height > 0) {
      synthesize(scratch.budget, samples, grid, style.reversible);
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

function spread(previous: Level, target: Samples, grid: Grid): void {
  const { samples, grid: low } = previous;
  for (let row = 0; row < low.height; row++) {
    const from = row * low.width;
    const to = ((low.y0 + row) * 2 - grid.y0) * grid.width + low.x0 * 2 - grid.x0;
    for (let x = 0; x < low.width; x++) target[to + 2 * x] = samples[from + x] ?? 0;
  }
}

function synthesize(budget: JpxBudget, samples: Samples, grid: Grid, reversible: boolean): void {
  const charge = (count: number) => spendWork(budget, count * SYNTHESIS_WORK);
  if (samples instanceof Int32Array && reversible) synthesizeReversible(samples, grid, charge);
  else if (samples instanceof Float32Array) synthesizeIrreversible(samples, grid, charge);
}

function decodeBands(
  scratch: Scratch,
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
        decodeBlock(scratch, component, band, block, depth, samples, grid);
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
  component: TileComponent,
  band: Band,
  block: CodeBlock,
  depth: number,
  samples: Samples,
  grid: Grid,
): void {
  const { planes, work, joined } = blockCost(component, band, block);
  if (planes <= 0) return;
  const { decoder, budget } = scratch;
  if (planes > MAX_PLANES) {
    scratch.problem = 'JPX: un bloque de código usa más planos de bits de los admitidos';
    return;
  }
  spendWork(budget, work);
  spendMemory(budget, joined);
  try {
    decoder.decode(block, band.orientation, component.style.blockStyle, planes);
  } catch (error) {
    if (!(error instanceof JpxDataError)) throw error;
    scratch.problem = error.message;
  }
  releaseMemory(budget, joined);
  placeBlock(decoder, component, band, block, depth, samples, grid);
}

function placeBlock(
  decoder: BlockDecoder,
  component: TileComponent,
  band: Band,
  block: CodeBlock,
  depth: number,
  samples: Samples,
  grid: Grid,
): void {
  const { magnitudes, flags, stride } = decoder;
  const { shift } = component;
  const interleaved = band.orientation === 0 ? 1 : 2;
  const offsetX = (band.orientation & HIGH_HORIZONTAL) !== 0 ? 1 : 0;
  const offsetY = (band.orientation & HIGH_VERTICAL) !== 0 ? 1 : 0;
  const gain = offsetX + offsetY;
  const delta = (2 ** (depth + gain - band.exponent) * (1 + band.mantissa / MANTISSA_SCALE)) / 2;
  const reversible = component.style.reversible;
  const width = (block.x1 - block.x0) | 0;
  const height = (block.y1 - block.y0) | 0;
  const left = block.x0 * interleaved + offsetX - grid.x0;
  const top = block.y0 * interleaved + offsetY - grid.y0;
  for (let row = 0; row < height; row++) {
    const target = ((top + row * interleaved) * grid.width + left) | 0;
    for (let column = 0; column < width; column++) {
      let magnitude = magnitudes[row * width + column] ?? 0;
      if (magnitude === 0) continue;
      if (shift > 0 && magnitude >>> (shift + 1) !== 0) magnitude >>>= shift;
      const negative = ((flags[(row + 1) * stride + column + 1] ?? 0) & NEGATIVE) !== 0;
      const value = reversible ? magnitude >>> 1 : magnitude * delta;
      samples[target + column * interleaved] = negative ? -value : value;
    }
  }
}
