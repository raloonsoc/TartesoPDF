import type { Clip } from './clip-region.ts';
import { type PixelMemory, SURFACE_ADDRESS } from './pixel-module.ts';

const IMAGE_ADDRESS = 192 * 1024;
const CHANNELS = 4;
const FIELD_BYTES = 4;
const LINE_CELL_BYTES = CHANNELS * FIELD_BYTES;
const LINES = 3;
export const SPAN_FIELDS = 6;
const SPAN_BYTES = SPAN_FIELDS * FIELD_BYTES;
const CELL_BYTES = LINES * LINE_CELL_BYTES + SPAN_BYTES + FIELD_BYTES;
const SOURCE_PADDING = 4;

export type LineMemory = {
  readonly colors: Float32Array;
  readonly spans: Float32Array;
  readonly weights: Float32Array;
  readonly source: Uint8Array;
};

export function lineMemory(
  { memory: { buffer } }: PixelMemory,
  count: number,
  sourceBytes: number,
): LineMemory | undefined {
  const spans = IMAGE_ADDRESS + count * LINES * LINE_CELL_BYTES;
  const weights = spans + count * SPAN_BYTES;
  const source = IMAGE_ADDRESS + count * CELL_BYTES;
  if (source + sourceBytes + SOURCE_PADDING > SURFACE_ADDRESS) return undefined;
  return {
    colors: new Float32Array(buffer, IMAGE_ADDRESS, count * CHANNELS),
    spans: new Float32Array(buffer, spans, count * SPAN_FIELDS),
    weights: new Float32Array(buffer, weights, count),
    source: new Uint8Array(buffer, source, sourceBytes),
  };
}

export function maskRow(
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
