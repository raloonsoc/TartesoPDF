import { CHARGE_BATCH } from './clip-budget.ts';
import { maskShape, ROW_FIELDS, SOLID_RUNS } from './clip-mask.ts';
import { type Clip, maskRowIndex, maskRowStart } from './clip-region.ts';
import { detectAxisAlignedRectangle } from './clip-rectangle.ts';
import { compositePixel, type PaintOptions } from './composite.ts';
import type { WorkCharge } from './coverage.ts';
import type { Path } from './path.ts';
import { MAX_MASK_CELLS, pixelMemory, type PixelMemory, pixelOperations } from './pixel-module.ts';
import { packWord } from './pixel-words.ts';
import { type Color, paintsRow, type Surface, validateColor } from './surface.ts';

const MAX_CHANNEL = 255;
const HALF = 0.5;
const CHANNELS = 4;
const MIN_MODULE_SPAN = 24;
const ROW_SPANS = SOLID_RUNS * 2;

export type Flood = {
  readonly surface: Surface;
  readonly shape: Uint8ClampedArray | undefined;
  readonly paint: PaintOptions | undefined;
  readonly spans: Int32Array;
  readonly target: PixelMemory | undefined;
  top: number;
  bottom: number;
  color: Color;
};

export type MaskedClip = Clip & { readonly mask: Float32Array };

export function floodsClip(path: Path, clip: Clip | undefined): clip is MaskedClip {
  if (clip === undefined || clip.mask === undefined) return false;
  const rectangle = detectAxisAlignedRectangle(path);
  return (
    rectangle !== undefined &&
    rectangle.left <= clip.left &&
    rectangle.top <= clip.top &&
    rectangle.right >= clip.right &&
    rectangle.bottom >= clip.bottom
  );
}

export function floodBytes(height: number): number {
  return height * ROW_SPANS * Int32Array.BYTES_PER_ELEMENT;
}

export function createFlood(surface: Surface, shape?: Uint8ClampedArray): Flood {
  return {
    surface,
    shape,
    paint:
      shape === undefined
        ? undefined
        : { opacity: 1, blendMode: 'normal', softMask: undefined, knockout: undefined, shape },
    spans: new Int32Array(surface.height * ROW_SPANS),
    target: shape === undefined ? pixelMemory(surface) : undefined,
    top: 0,
    bottom: 0,
    color: { red: 0, green: 0, blue: 0 },
  };
}

export function floodClip(flood: Flood, clip: MaskedClip, color: Color, charge?: WorkCharge): void {
  validateColor(color);
  const { surface, spans } = flood;
  const shape = maskShape(clip.mask, clip.maskWidth);
  const top = Math.max(0, clip.top);
  const bottom = Math.min(surface.height, clip.bottom);
  const first = flood.top < flood.bottom ? Math.min(flood.top, top) : top;
  const last = flood.top < flood.bottom ? Math.max(flood.bottom, bottom) : bottom;
  const solid = new Int32Array(ROW_SPANS);
  let work = 0;
  for (let row = first; row < last; row++) {
    if (work >= CHARGE_BATCH) {
      try {
        charge?.(work);
      } catch (error) {
        abandonRows(flood, row, last);
        keepSpans(flood, first, row, color);
        throw error;
      }
      work = 0;
    }
    let low = 0;
    let high = 0;
    for (let run = 0; run < ROW_SPANS; run++) solid[run] = 0;
    if (row >= top && row < bottom) {
      const field = maskRowIndex(clip, row) * ROW_FIELDS;
      low = Math.max(clip.left, clip.maskLeft + (shape.rows[field] ?? 0), 0);
      high = Math.min(clip.right, clip.maskLeft + (shape.rows[field + 1] ?? 0), surface.width);
      let kept = 0;
      for (let run = field + 2; run < field + ROW_FIELDS; run += 2) {
        const start = Math.max(low, clip.maskLeft + (shape.rows[run] ?? 0));
        const end = Math.min(high, clip.maskLeft + (shape.rows[run + 1] ?? 0));
        if (end <= start) continue;
        solid[kept] = start;
        solid[kept + 1] = end;
        kept += 2;
      }
    }
    work += flushOutside(flood, row, solid);
    const rowStart = maskRowStart(clip, row);
    let column = low;
    for (let run = 0; run <= ROW_SPANS; run += 2) {
      const open = run < ROW_SPANS && (solid[run + 1] ?? 0) > (solid[run] ?? 0);
      const stop = open ? (solid[run] ?? 0) : high;
      work += blendSpan(flood, row, column, stop, clip.mask, rowStart, color);
      if (!open) break;
      column = solid[run + 1] ?? 0;
    }
    for (let run = 0; run < ROW_SPANS; run++) spans[row * ROW_SPANS + run] = solid[run] ?? 0;
    work++;
  }
  keepSpans(flood, top, bottom, color);
  charge?.(work);
}

function keepSpans(flood: Flood, top: number, bottom: number, color: Color): void {
  flood.top = top;
  flood.bottom = bottom;
  flood.color = color;
}

function abandonRows(flood: Flood, from: number, to: number): void {
  const nothing = new Int32Array(ROW_SPANS);
  for (let row = from; row < to; row++) {
    flushOutside(flood, row, nothing);
    flood.spans.fill(0, row * ROW_SPANS, (row + 1) * ROW_SPANS);
  }
}

export function settleFlood(flood: Flood, charge?: WorkCharge): void {
  if (flood.top >= flood.bottom) return;
  const { spans } = flood;
  let work = 0;
  while (flood.top < flood.bottom) {
    const row = flood.top;
    for (let run = row * ROW_SPANS; run < (row + 1) * ROW_SPANS; run += 2) {
      work += paintSpan(flood, row, spans[run] ?? 0, spans[run + 1] ?? 0);
    }
    spans.fill(0, row * ROW_SPANS, (row + 1) * ROW_SPANS);
    flood.top = row + 1;
    if (work < CHARGE_BATCH) continue;
    charge?.(work);
    work = 0;
  }
  flood.top = 0;
  flood.bottom = 0;
  charge?.(work);
}

function flushOutside(flood: Flood, row: number, kept: Int32Array): number {
  const { spans } = flood;
  let work = 0;
  for (let run = row * ROW_SPANS; run < (row + 1) * ROW_SPANS; run += 2) {
    let start = spans[run] ?? 0;
    const end = spans[run + 1] ?? 0;
    if (end <= start) break;
    for (let other = 0; other < ROW_SPANS; other += 2) {
      const from = kept[other] ?? 0;
      const to = kept[other + 1] ?? 0;
      if (to <= from || to <= start || from >= end) continue;
      work += paintSpan(flood, row, start, from);
      start = to;
    }
    work += paintSpan(flood, row, start, end);
  }
  return work;
}

function blendSpan(
  flood: Flood,
  row: number,
  from: number,
  to: number,
  mask: Float32Array,
  rowStart: number,
  color: Color,
): number {
  const { surface, shape, paint, target } = flood;
  const length = to > from ? to - from : 0;
  if (!paintsRow(surface, row)) return length;
  const { pixels, width } = surface;
  const { red, green, blue } = color;
  const rowOffset = row * width;
  if (target !== undefined && length >= MIN_MODULE_SPAN && length <= MAX_MASK_CELLS) {
    target.mask.set(mask.subarray(rowStart + from, rowStart + to));
    pixelOperations(target).tint(
      length,
      width * surface.height,
      rowOffset + from,
      packWord(red, green, blue, 0),
    );
    return length;
  }
  for (let column = from; column < to; column++) {
    const coverage = mask[rowStart + column] ?? 0;
    if (coverage <= 0) continue;
    const index = rowOffset + column;
    const offset = index * CHANNELS;
    if (coverage < 1 && pixels[offset + 3] === MAX_CHANNEL) {
      if (shape !== undefined) {
        const previous = (shape[index] ?? 0) / MAX_CHANNEL;
        shape[index] = roundPositive((coverage + previous * (1 - coverage)) * MAX_CHANNEL);
      }
      const oldRed = pixels[offset] ?? 0;
      const oldGreen = pixels[offset + 1] ?? 0;
      const oldBlue = pixels[offset + 2] ?? 0;
      pixels[offset] = roundPositive(oldRed + (red - oldRed) * coverage);
      pixels[offset + 1] = roundPositive(oldGreen + (green - oldGreen) * coverage);
      pixels[offset + 2] = roundPositive(oldBlue + (blue - oldBlue) * coverage);
      continue;
    }
    compositePixel(
      surface,
      column,
      row,
      red / MAX_CHANNEL,
      green / MAX_CHANNEL,
      blue / MAX_CHANNEL,
      1,
      coverage,
      paint,
      coverage,
      1,
    );
  }
  return length;
}

function paintSpan(flood: Flood, row: number, start: number, end: number): number {
  if (end <= start) return 0;
  const { surface, color, shape } = flood;
  if (!paintsRow(surface, row)) return end - start;
  const pixels = surface.pixels;
  shape?.fill(MAX_CHANNEL, row * surface.width + start, row * surface.width + end);
  const stop = (row * surface.width + end) * CHANNELS;
  for (let offset = (row * surface.width + start) * CHANNELS; offset < stop; offset += CHANNELS) {
    pixels[offset] = color.red;
    pixels[offset + 1] = color.green;
    pixels[offset + 2] = color.blue;
    pixels[offset + 3] = MAX_CHANNEL;
  }
  return end - start;
}

function roundPositive(value: number): number {
  return (value + HALF) | 0;
}
