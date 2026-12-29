import { type Clip, clipCoverageAt } from './clip-region.ts';
import type { PaintOptions } from './composite.ts';
import { blendPixel, resampleAlignedRow, type StencilInk } from './image-draw-pixels.ts';
import type { ImageChannels } from './image-draw-types.ts';
import { paintsRow, type Surface } from './surface.ts';

const CHANNELS = 4;

export type AxisAlignedLayout = {
  readonly innerLow: number;
  readonly outerLow: number;
  readonly innerHigh: number;
  readonly outerHigh: number;
  readonly swapped: boolean;
  readonly innerSlope: number;
  readonly innerIntercept: number;
  readonly outerSlope: number;
  readonly outerIntercept: number;
};

export type InnerSpans = {
  readonly count: number;
  readonly start: Float64Array;
  readonly end: Float64Array;
  readonly pixelStart: Int32Array;
  readonly pixelEnd: Int32Array;
  readonly coverage: Float64Array;
};

export type AlignedDrawing = {
  readonly surface: Surface;
  readonly layout: AxisAlignedLayout;
  readonly spans: InnerSpans;
  readonly sourceWidth: number;
  readonly channels: ImageChannels;
  readonly clip: Clip | undefined;
  readonly paint: PaintOptions | undefined;
  readonly ink: StencilInk | undefined;
};

export type LineSlot = 0 | 1;

export type AlignedLines = {
  resample(row: Uint8Array, slot: LineSlot): void;
  accumulate(slot: LineSlot, weight: number, begins: boolean): void;
  write(outerCoordinate: number, coverage: number): void;
};

export function createScriptLines(drawing: AlignedDrawing): AlignedLines {
  const { spans, sourceWidth, channels } = drawing;
  const accumulator = new Float32Array(spans.count * CHANNELS);
  const slots = [
    new Float32Array(spans.count * CHANNELS),
    new Float32Array(spans.count * CHANNELS),
  ] as const;
  return {
    resample(row, slot) {
      resampleAlignedRow(
        row,
        sourceWidth,
        channels,
        spans.start,
        spans.end,
        spans.pixelStart,
        spans.pixelEnd,
        spans.count,
        slots[slot],
      );
    },
    accumulate(slot, weight, begins) {
      if (begins) accumulator.fill(0);
      addWeighted(accumulator, slots[slot], weight);
    },
    write(outerCoordinate, coverage) {
      writeAccumulatedLine(drawing, outerCoordinate, coverage, accumulator);
    },
  };
}

function addWeighted(accumulator: Float32Array, line: Float32Array, weight: number): void {
  for (let index = 0; index < accumulator.length; index++) {
    accumulator[index] = (accumulator[index] ?? 0) + (line[index] ?? 0) * weight;
  }
}

function writeAccumulatedLine(
  drawing: AlignedDrawing,
  outerCoordinate: number,
  outerCoverage: number,
  accumulator: Float32Array,
): void {
  const { surface, layout, clip, paint, ink } = drawing;
  const { count, coverage: weights } = drawing.spans;
  for (let index = 0; index < count; index++) {
    const inner = weights[index] ?? 0;
    if (inner <= 0) continue;
    const offset = index * CHANNELS;
    const innerCoordinate = layout.innerLow + index;
    const x = layout.swapped ? outerCoordinate : innerCoordinate;
    const y = layout.swapped ? innerCoordinate : outerCoordinate;
    if (layout.swapped && !paintsRow(surface, y)) continue;
    let coverage = inner * outerCoverage;
    if (clip !== undefined) {
      const clipValue = clipCoverageAt(clip, x, y);
      if (clipValue <= 0) continue;
      coverage *= clipValue;
    }
    blendPixel(
      surface,
      x,
      y,
      accumulator[offset] ?? 0,
      accumulator[offset + 1] ?? 0,
      accumulator[offset + 2] ?? 0,
      accumulator[offset + 3] ?? 0,
      coverage,
      paint,
      ink,
    );
  }
}
