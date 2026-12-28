import type { Clip } from './clip-region.ts';
import { compositePixel, isPlainPaint, type PaintOptions } from './composite.ts';
import { packWord, pixelWords } from './pixel-words.ts';
import type { Color, Surface } from './surface.ts';

const MAX_CHANNEL = 255;
const MIN_BULK_PIXELS = 16;

export type SolidInk = {
  readonly surface: Surface;
  readonly words: Int32Array;
  readonly word: number;
  readonly color: Color;
  readonly paint: PaintOptions | undefined;
};

export function solidInk(
  surface: Surface,
  color: Color,
  paint: PaintOptions | undefined,
): SolidInk | undefined {
  if (!isPlainPaint(paint)) return undefined;
  const words = pixelWords(surface.pixels);
  if (words === undefined) return undefined;
  const word = packWord(color.red, color.green, color.blue, MAX_CHANNEL);
  return { surface, words, word, color, paint };
}

export function paintSolidSpan(
  ink: SolidInk,
  row: number,
  from: number,
  to: number,
  clip: Clip | undefined,
): void {
  if (clip === undefined) {
    writeWords(ink, row, from, to);
    return;
  }
  const start = Math.max(from, clip.left);
  const end = Math.min(to, clip.right);
  if (end <= start) return;
  if (clip.mask === undefined) {
    writeWords(ink, row, start, end);
    return;
  }
  blendMasked(ink, row, start, end, clip, clip.mask);
}

function blendMasked(
  ink: SolidInk,
  row: number,
  from: number,
  to: number,
  clip: Clip,
  mask: Float32Array,
): void {
  const { surface, color, paint } = ink;
  const rowStart = (row - clip.maskTop) * clip.maskWidth - clip.maskLeft;
  let column = from;
  while (column < to) {
    const coverage = mask[rowStart + column] ?? 0;
    if (coverage >= 1) {
      let end = column + 1;
      while (end < to && (mask[rowStart + end] ?? 0) >= 1) end++;
      writeWords(ink, row, column, end);
      column = end;
      continue;
    }
    if (coverage > 0) {
      compositePixel(
        surface,
        column,
        row,
        color.red / MAX_CHANNEL,
        color.green / MAX_CHANNEL,
        color.blue / MAX_CHANNEL,
        1,
        coverage,
        paint,
        coverage,
        1,
      );
    }
    column++;
  }
}

function writeWords(ink: SolidInk, row: number, from: number, to: number): void {
  const { surface, words, word } = ink;
  const start = row * surface.width + from;
  const end = start + to - from;
  ink.paint?.shape?.fill(MAX_CHANNEL, start, end);
  if (end - start >= MIN_BULK_PIXELS) {
    words.fill(word, start, end);
    return;
  }
  for (let index = start; index < end; index++) words[index] = word;
}
