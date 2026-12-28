import type { AlignedDrawing, AlignedLines, InnerSpans } from './aligned-lines.ts';
import type { Clip } from './clip-region.ts';
import type { StencilInk } from './image-draw-pixels.ts';
import { lineMemory, SPAN_FIELDS } from './line-memory.ts';
import { pixelMemory, pixelOperations, rowBlendCode } from './pixel-module.ts';
import { packWord } from './pixel-words.ts';
import { RasterError } from './raster-error.ts';
import { multiplyMaskRow } from './soft-mask-row.ts';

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
  const surfacePixels = surface.width * surface.height;
  const softMask = paint?.softMask;
  const weighted = mask !== undefined || softMask !== undefined;
  const step = layout.swapped ? surface.width : 1;
  return {
    resample(row, slot) {
      if (row.length < rowBytes) {
        throw new RasterError('Una fila de imagen tiene menos píxeles de los declarados');
      }
      source.set(row.length === rowBytes ? row : row.subarray(0, rowBytes));
      operations.resample(count, rowBytes, channels, slot);
    },
    accumulate(slot, weight, begins) {
      operations.accumulate(count, slot, weight, begins ? 1 : 0);
    },
    write(outerCoordinate, coverage) {
      if (clip !== undefined && mask !== undefined) {
        copyWeights(weights, clip, mask, layout.innerLow, outerCoordinate, layout.swapped);
      } else if (softMask !== undefined) {
        weights.fill(1);
      }
      if (softMask !== undefined) {
        multiplyMaskRow(weights, softMask, layout.innerLow, outerCoordinate, count);
      }
      const start = layout.swapped
        ? layout.innerLow * surface.width + outerCoordinate
        : outerCoordinate * surface.width + layout.innerLow;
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

function inkWord(ink: StencilInk | undefined): number {
  if (ink?.kind !== 'color') return 0;
  const { red, green, blue } = ink.color;
  return packWord(red, green, blue, 0);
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
  const { maskLeft, maskTop, maskWidth } = clip;
  if (!swapped) {
    const start = (outer - maskTop) * maskWidth + innerLow - maskLeft;
    weights.set(mask.subarray(start, start + weights.length));
    return;
  }
  let index = (innerLow - maskTop) * maskWidth + outer - maskLeft;
  for (let cell = 0; cell < weights.length; cell++) {
    weights[cell] = mask[index] ?? 0;
    index += maskWidth;
  }
}
