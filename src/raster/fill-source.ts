import { clipCoverageAt, type Clip } from './clip-region.ts';
import { lineMemory } from './line-memory.ts';
import { blendsPlainly, pixelMemory, pixelOperations } from './pixel-module.ts';
import { compositePixel, type PaintOptions } from './composite.ts';
import { rasterizeEdges, type CoverageSink, type WorkCharge } from './coverage.ts';
import { buildPathEdges } from './edges.ts';
import type { FillRule } from './fill.ts';
import { chargeFlattening } from './flatten.ts';
import type { PixelSource } from './paint-source.ts';
import type { Path } from './path.ts';
import { RasterError } from './raster-error.ts';
import type { Surface } from './surface.ts';

const SOURCE_PIXEL_WORK = 8;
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
  rasterizeEdges(
    edges,
    rule === 'even-odd',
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

function moduleSink(
  surface: Surface,
  source: PixelSource,
  clip: Clip | undefined,
  paint: PaintOptions | undefined,
  charge: WorkCharge | undefined,
): CoverageSink | undefined {
  const target = pixelMemory(surface);
  if (target === undefined || !blendsPlainly(paint)) return undefined;
  const { width } = surface;
  const memory = lineMemory(target, width, width * CHANNELS);
  if (memory === undefined) return undefined;
  const { weights } = memory;
  const { blendColors, blendBytes } = pixelOperations(target);
  const surfacePixels = width * surface.height;
  const opacity = paint?.opacity ?? 1;
  const left = Math.max(0, clip?.left ?? 0);
  const right = Math.min(width, clip?.right ?? width);
  const words = new Int32Array(memory.source.buffer, memory.source.byteOffset, width);
  return {
    writeRow(row, rowArea, rowCover, startColumn, endColumn) {
      if (clip !== undefined && (row < clip.top || row >= clip.bottom)) return;
      charge?.((endColumn - startColumn) * SOURCE_PIXEL_WORK);
      const from = Math.max(startColumn, left);
      const to = Math.min(endColumn, right);
      if (to <= from) return;
      weighRow(weights, rowArea, rowCover, startColumn, from, to);
      if (clip?.mask !== undefined) maskRow(weights, clip, clip.mask, row, from, to - from);
      const position = row * width + from;
      if (source.readRow === undefined) {
        const sampleColors = source.sampleSpan === undefined ? sampleRow : sampleRowSpan;
        sampleColors(memory.colors, weights, source, row, from, to - from);
        blendColors(width, to - from, surfacePixels, position, opacity);
        return;
      }
      source.readRow(row, from, words.subarray(0, to - from));
      blendBytes(width, to - from, surfacePixels, position, opacity, 1);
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

function maskRow(
  weights: Float32Array,
  clip: Clip,
  mask: Float32Array,
  row: number,
  from: number,
  count: number,
): void {
  const start = (row - clip.maskTop) * clip.maskWidth + from - clip.maskLeft;
  for (let index = 0; index < count; index++) {
    weights[index] = (weights[index] ?? 0) * (mask[start + index] ?? 0);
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
