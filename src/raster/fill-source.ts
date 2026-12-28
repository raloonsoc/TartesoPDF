import { NORMAL_BLEND_CODE } from './blend.ts';
import { clipCoverageAt, type Clip } from './clip-region.ts';
import { lineMemory, maskRow } from './line-memory.ts';
import { pixelMemory, pixelOperations, rowBlendCode } from './pixel-module.ts';
import { compositePixel, type PaintOptions } from './composite.ts';
import { rasterizeEdges, type CoverageSink, type WorkCharge } from './coverage.ts';
import type { Edges } from './edge-list.ts';
import { buildPathEdges } from './edges.ts';
import type { FillRule } from './fill.ts';
import { chargeFlattening } from './flatten.ts';
import type { PixelWindow } from './mesh.ts';
import type { PixelSource } from './paint-source.ts';
import type { Path } from './path.ts';
import { RasterError } from './raster-error.ts';
import { packWord } from './pixel-words.ts';
import { multiplyMaskRow } from './soft-mask-row.ts';
import { type Color, paintsRow, type Surface } from './surface.ts';

const SOURCE_PIXEL_WORK = 8;
const AREA_PIXEL_WORK = 16;
const CHANNELS = 4;
const MAX_CHANNEL = 255;

export function fillPathWithSource(
  surface: Surface,
  path: Path,
  rule: FillRule,
  source: PixelSource,
  clip?: Clip,
  paint?: PaintOptions,
  charge?: WorkCharge,
): void {
  if (rule !== 'nonzero' && rule !== 'even-odd') {
    throw new RasterError(`Regla de relleno desconocida: ${String(rule)}`);
  }
  const edges = buildPathEdges(path, surface.height, chargeFlattening(charge));
  if (edges.count === 0) return;
  const sink = sourceSink(surface, source, clip, paint, charge);
  fillThroughSink(surface, edges, rule === 'even-odd', sink, clip, charge);
}

export function fillEdgesByRow(
  surface: Surface,
  edges: Edges,
  evenOdd: boolean,
  color: Color,
  clip: Clip | undefined,
  paint: PaintOptions,
  charge: WorkCharge | undefined,
): boolean {
  const sink = moduleSink(surface, solidSource(color), clip, paint, charge);
  if (sink === undefined) return false;
  fillThroughSink(surface, edges, evenOdd, sink, clip, charge);
  return true;
}

function solidSource({ red, green, blue }: Color): PixelSource {
  const word = packWord(red, green, blue, MAX_CHANNEL);
  return {
    sample(_x, _y, out) {
      out[0] = red / MAX_CHANNEL;
      out[1] = green / MAX_CHANNEL;
      out[2] = blue / MAX_CHANNEL;
      out[3] = 1;
    },
    readRow(_row, _from, words) {
      words.fill(word);
    },
  };
}

function fillThroughSink(
  surface: Surface,
  edges: Edges,
  evenOdd: boolean,
  sink: CoverageSink,
  clip: Clip | undefined,
  charge: WorkCharge | undefined,
): void {
  rasterizeEdges(
    edges,
    evenOdd,
    surface.width,
    surface.height,
    sink,
    clip?.top ?? 0,
    clip?.bottom ?? surface.height,
    charge,
    surface.stripes,
  );
}

export function sourceSink(
  surface: Surface,
  source: PixelSource,
  clip?: Clip,
  paint?: PaintOptions,
  charge?: WorkCharge,
): CoverageSink {
  const module = moduleSink(surface, source, clip, paint, charge);
  if (module !== undefined) return module;
  const scratch = new Float64Array(4);
  return {
    writeRow(row, rowArea, rowCover, startColumn, endColumn) {
      if (clip !== undefined && (row < clip.top || row >= clip.bottom)) return;
      charge?.((endColumn - startColumn) * SOURCE_PIXEL_WORK);
      const left = clip === undefined ? startColumn : Number(clip.left);
      const right = clip === undefined ? endColumn : Number(clip.right);
      const mask = clip?.mask;
      let running = 0;
      for (let column = startColumn; column < endColumn; column++) {
        running += rowCover[column] ?? 0;
        const coverage = running + (rowArea[column] ?? 0);
        if (coverage <= 0) continue;
        if (column < left || column >= right) continue;
        let effective = Math.min(coverage, 1);
        if (clip !== undefined && mask !== undefined) {
          effective *= clipCoverageAt(clip, column, row);
          if (effective <= 0) continue;
        }
        source.sample(column + 0.5, row + 0.5, scratch);
        const alpha = scratch[3] ?? 0;
        if (!(alpha > 0)) continue;
        compositePixel(
          surface,
          column,
          row,
          scratch[0] ?? 0,
          scratch[1] ?? 0,
          scratch[2] ?? 0,
          alpha,
          effective,
          paint,
          effective,
          Math.min(coverage, 1),
        );
      }
    },
  };
}

export function paintSourceArea(
  surface: Surface,
  source: PixelSource,
  area: PixelWindow,
  clip: Clip | undefined,
  paint: PaintOptions | undefined,
  charge: WorkCharge,
): boolean {
  const rows = moduleRows(surface, source, clip, paint);
  if (rows === undefined) return false;
  const count = area.right - area.left;
  for (let row = area.top; row < area.bottom; row++) {
    charge(Math.max(0, count) * AREA_PIXEL_WORK);
    if (count <= 0 || !paintsRow(surface, row)) continue;
    rows.weights.fill(1, 0, count);
    rows.paint(row, area.left, area.right);
  }
  return true;
}

type ModuleRows = {
  readonly weights: Float32Array;
  paint(row: number, from: number, to: number): void;
};

function moduleSink(
  surface: Surface,
  source: PixelSource,
  clip: Clip | undefined,
  paint: PaintOptions | undefined,
  charge: WorkCharge | undefined,
): CoverageSink | undefined {
  const rows = moduleRows(surface, source, clip, paint);
  if (rows === undefined) return undefined;
  const left = Math.max(0, clip?.left ?? 0);
  const right = Math.min(surface.width, clip?.right ?? surface.width);
  return {
    writeRow(row, rowArea, rowCover, startColumn, endColumn) {
      if (clip !== undefined && (row < clip.top || row >= clip.bottom)) return;
      charge?.((endColumn - startColumn) * SOURCE_PIXEL_WORK);
      const from = Math.max(startColumn, left);
      const to = Math.min(endColumn, right);
      if (to <= from) return;
      weighRow(rows.weights, rowArea, rowCover, startColumn, from, to);
      rows.paint(row, from, to);
    },
  };
}

function moduleRows(
  surface: Surface,
  source: PixelSource,
  clip: Clip | undefined,
  paint: PaintOptions | undefined,
): ModuleRows | undefined {
  const target = pixelMemory(surface);
  if (target === undefined) return undefined;
  const mode = rowBlendCode(paint);
  if (mode === undefined) return undefined;
  const { width } = surface;
  const memory = lineMemory(target, width, width * CHANNELS);
  if (memory === undefined) return undefined;
  const { weights } = memory;
  const { blendColors, blendBytes, mixBytes } = pixelOperations(target);
  const surfacePixels = width * surface.height;
  const opacity = paint?.opacity ?? 1;
  const softMask = paint?.softMask;
  const words = new Int32Array(memory.source.buffer, memory.source.byteOffset, width);
  return {
    weights,
    paint(row, from, to) {
      if (clip?.mask !== undefined) maskRow(weights, clip, clip.mask, row, from, to - from);
      if (softMask !== undefined) multiplyMaskRow(weights, softMask, from, row, to - from);
      const position = row * width + from;
      if (source.readRow === undefined) {
        const sampleColors = source.sampleSpan === undefined ? sampleRow : sampleRowSpan;
        sampleColors(memory.colors, weights, source, row, from, to - from);
        blendColors(width, to - from, surfacePixels, position, opacity, mode);
        return;
      }
      source.readRow(row, from, words.subarray(0, to - from));
      if (mode === NORMAL_BLEND_CODE)
        blendBytes(width, to - from, surfacePixels, position, opacity, 1);
      else mixBytes(width, to - from, surfacePixels, position, mode, opacity, 1, 0);
    },
  };
}

function weighRow(
  weights: Float32Array,
  rowArea: Float64Array,
  rowCover: Float64Array,
  start: number,
  from: number,
  to: number,
): void {
  let running = 0;
  for (let column = start; column < from; column++) running += rowCover[column] ?? 0;
  for (let column = from; column < to; column++) {
    running += rowCover[column] ?? 0;
    weights[column - from] = Math.min(running + (rowArea[column] ?? 0), 1);
  }
}

function sampleRow(
  colors: Float32Array,
  weights: Float32Array,
  source: PixelSource,
  row: number,
  from: number,
  count: number,
): void {
  const sample = new Float64Array(CHANNELS);
  for (let index = 0; index < count; index++) {
    if (!((weights[index] ?? 0) > 0)) continue;
    source.sample(from + index + 0.5, row + 0.5, sample);
    const color = index * CHANNELS;
    colors[color] = (sample[0] ?? 0) * MAX_CHANNEL;
    colors[color + 1] = (sample[1] ?? 0) * MAX_CHANNEL;
    colors[color + 2] = (sample[2] ?? 0) * MAX_CHANNEL;
    colors[color + 3] = sample[3] ?? 0;
  }
}

function sampleRowSpan(
  colors: Float32Array,
  weights: Float32Array,
  source: PixelSource,
  row: number,
  from: number,
  count: number,
): void {
  const points = new Float64Array(2 * count);
  let pending = 0;
  for (let index = 0; index < count; index++) {
    if (!((weights[index] ?? 0) > 0)) continue;
    points[2 * pending] = from + index + 0.5;
    points[2 * pending + 1] = row + 0.5;
    pending += 1;
  }
  if (pending === 0) return;
  const samples = new Float64Array(CHANNELS * pending);
  source.sampleSpan?.(points, pending, samples);
  let sample = 0;
  for (let index = 0; index < count; index++) {
    if (!((weights[index] ?? 0) > 0)) continue;
    const color = index * CHANNELS;
    colors[color] = (samples[sample] ?? 0) * MAX_CHANNEL;
    colors[color + 1] = (samples[sample + 1] ?? 0) * MAX_CHANNEL;
    colors[color + 2] = (samples[sample + 2] ?? 0) * MAX_CHANNEL;
    colors[color + 3] = samples[sample + 3] ?? 0;
    sample += CHANNELS;
  }
}
