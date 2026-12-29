import type {
  AlignedDrawing,
  AlignedLines,
  AxisAlignedLayout,
  InnerSpans,
} from './aligned-lines.ts';
import { NORMAL_BLEND_CODE } from './blend.ts';
import { type Clip, maskRowStart } from './clip-region.ts';
import { inkWord } from './image-rows.ts';
import { type LineMemory, lineMemory, SPAN_FIELDS } from './line-memory.ts';
import {
  pixelMemory,
  type PixelOperations,
  pixelOperations,
  rowBlendCode,
} from './pixel-module.ts';
import { RasterError } from './raster-error.ts';
import { multiplyMaskRow } from './soft-mask-row.ts';
import type { Surface } from './surface.ts';

const OPAQUE_CHANNELS = 3;
const RING_ROWS = 4;
const RING_ROW_WORDS = 3;
const MAX_DIRECT_SLOPE = 2 - 1e-9;

export function createModuleLines(drawing: AlignedDrawing): AlignedLines | undefined {
  const { surface, layout, spans, sourceWidth, channels, clip, paint, ink } = drawing;
  const target = pixelMemory(surface);
  const mode = rowBlendCode(paint);
  if (target === undefined || mode === undefined || ink?.kind === 'source') return undefined;
  if (layout.swapped && (surface.stripes?.count ?? 1) > 1) return undefined;
  if (layout.swapped && paint?.softMask !== undefined) return undefined;
  const { count } = spans;
  const rowBytes = sourceWidth * channels;
  const memory = lineMemory(target, count, rowBytes);
  if (memory === undefined) return undefined;
  const { source, weights } = memory;
  writeSpans(memory.spans, spans);
  const operations = pixelOperations(target);
  const color = inkWord(ink);
  const opacity = paint?.opacity ?? 1;
  const mask = clip?.mask;
  if (
    mode === NORMAL_BLEND_CODE &&
    opacity >= 1 &&
    channels === OPAQUE_CHANNELS &&
    readsDirectly(drawing)
  ) {
    return createDirectLines(drawing, memory, operations);
  }
  const surfacePixels = surface.width * surface.height;
  const softMask = paint?.softMask;
  const weighted = mask !== undefined || softMask !== undefined;
  const step = layout.swapped ? surface.width : 1;
  return {
    resample(row, slot) {
      setRow(source, row, rowBytes);
      operations.resample(count, rowBytes, channels, slot);
    },
    accumulate(slot, weight, begins) {
      operations.accumulate(count, slot, weight, begins ? 1 : 0);
    },
    write(outerCoordinate, coverage) {
      weighLine(weights, drawing, outerCoordinate);
      const start = lineStart(surface, layout, outerCoordinate);
      operations.blend(
        count,
        channels,
        surfacePixels,
        start,
        step,
        coverage,
        opacity,
        weighted ? 1 : 0,
        color,
        mode,
      );
    },
  };
}

function readsDirectly({ layout, spans, sourceWidth }: AlignedDrawing): boolean {
  return (
    Math.abs(layout.innerSlope) < MAX_DIRECT_SLOPE &&
    Math.abs(layout.outerSlope) < MAX_DIRECT_SLOPE &&
    sourceWidth <= spans.count * RING_ROW_WORDS
  );
}

function createDirectLines(
  drawing: AlignedDrawing,
  memory: LineMemory,
  operations: PixelOperations,
): AlignedLines {
  const { surface, layout, spans, sourceWidth, paint } = drawing;
  const { count } = spans;
  const rowBytes = sourceWidth * OPAQUE_CHANNELS;
  const surfacePixels = surface.width * surface.height;
  const step = layout.swapped ? surface.width : 1;
  const masked = drawing.clip?.mask !== undefined || paint?.softMask !== undefined;
  const places: [number, number] = [0, 0];
  const weights = [0, 0, 0];
  let latest = 0;
  let first = 0;
  let rows = 0;
  return {
    resample(row, slot) {
      setRow(memory.source, row, rowBytes);
      latest = (latest + 1) % RING_ROWS;
      places[slot] = latest;
      operations.unpack(count, rowBytes, latest);
    },
    accumulate(slot, weight, begins) {
      if (begins) {
        first = places[slot];
        rows = 0;
      }
      weights[rows] = weight;
      rows += 1;
    },
    write(outer, coverage) {
      if (masked) weighLine(memory.weights, drawing, outer);
      operations.direct(
        count,
        surfacePixels,
        lineStart(surface, layout, outer),
        step,
        coverage,
        masked ? 1 : 0,
        first,
        rows,
        weights[0] ?? 0,
        weights[1] ?? 0,
        weights[2] ?? 0,
      );
    },
  };
}

function weighLine(
  weights: Float32Array,
  { layout, clip, paint, spans }: AlignedDrawing,
  outer: number,
): void {
  const mask = clip?.mask;
  const softMask = paint?.softMask;
  if (clip !== undefined && mask !== undefined) {
    copyWeights(weights, clip, mask, layout.innerLow, outer, layout.swapped);
  } else if (softMask !== undefined) {
    weights.fill(1);
  }
  if (softMask !== undefined) {
    multiplyMaskRow(weights, softMask, layout.innerLow, outer, spans.count);
  }
}

function setRow(source: Uint8Array, row: Uint8Array, rowBytes: number): void {
  if (row.length < rowBytes) {
    throw new RasterError('Una fila de imagen tiene menos píxeles de los declarados');
  }
  source.set(row.length === rowBytes ? row : row.subarray(0, rowBytes));
}

function lineStart(surface: Surface, layout: AxisAlignedLayout, outer: number): number {
  return layout.swapped
    ? layout.innerLow * surface.width + outer
    : outer * surface.width + layout.innerLow;
}

function writeSpans(values: Float32Array, spans: InnerSpans): void {
  const { count, start, end, pixelStart, pixelEnd, coverage } = spans;
  const pixels = new Uint32Array(values.buffer, values.byteOffset, values.length);
  for (let index = 0; index < count; index++) {
    const field = index * SPAN_FIELDS;
    const from = start[index] ?? 0;
    const to = end[index] ?? 0;
    const first = pixelStart[index] ?? 0;
    const last = Math.max(first, (pixelEnd[index] ?? 0) - 1);
    pixels[field] = first;
    pixels[field + 1] = last;
    values[field + 2] = Math.max(0, Math.min(first + 1, to) - from);
    values[field + 3] = last > first ? to - last : 0;
    values[field + 4] = to > from ? 1 / (to - from) : 0;
    values[field + 5] = coverage[index] ?? 0;
  }
}

function copyWeights(
  weights: Float32Array,
  clip: Clip,
  mask: Float32Array,
  innerLow: number,
  outer: number,
  swapped: boolean,
): void {
  if (!swapped) {
    const start = maskRowStart(clip, outer) + innerLow;
    weights.set(mask.subarray(start, start + weights.length));
    return;
  }
  for (let cell = 0; cell < weights.length; cell++) {
    weights[cell] = mask[maskRowStart(clip, innerLow + cell) + outer] ?? 0;
  }
}
