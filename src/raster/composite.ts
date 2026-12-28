import { type BlendMode, blendRgb } from './blend.ts';
import {
  accumulateCoverage,
  backdropIndex,
  type BackdropTile,
  type ObjectBackdrop,
  recallBackdrop,
} from './object-backdrop.ts';
import { type Color, paintsRow, type Surface } from './surface.ts';

export type RasterSoftMask = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly values: Float32Array;
  readonly outside?: number;
};

export type KnockoutBackdrop = {
  readonly surface: Surface | undefined;
};

export type PaintOptions = {
  readonly opacity: number;
  readonly blendMode: BlendMode;
  readonly softMask: RasterSoftMask | undefined;
  readonly knockout: KnockoutBackdrop | undefined;
  readonly object?: ObjectBackdrop;
  readonly shape?: Uint8ClampedArray;
  readonly coverageMask?: Uint8ClampedArray;
};

const CHANNELS = 4;
const MAX_CHANNEL = 255;
const FULL_ALPHA = 1;
const BLENDED = new Float64Array(3);
const RESULT = new Float64Array(4);

export function compositePixel(
  surface: Surface,
  x: number,
  y: number,
  sourceRed: number,
  sourceGreen: number,
  sourceBlue: number,
  sourceAlpha: number,
  coverage: number,
  paint?: PaintOptions,
  geometryCoverage = coverage,
  unclippedCoverage = geometryCoverage,
): void {
  if (!(coverage > 0) || !(sourceAlpha > 0)) return;
  const object = paint?.object;
  const tile =
    object === undefined
      ? undefined
      : recallBackdrop(object, surface, x, y, paint?.shape, paint?.coverageMask);
  const opacity = paint?.opacity ?? FULL_ALPHA;
  const mask = paint?.softMask;
  const maskValue = mask === undefined ? FULL_ALPHA : softMaskValue(mask, x, y);
  const effectiveAlpha = clampUnit(coverage * sourceAlpha * opacity * maskValue);
  const knockout = paint?.knockout;
  const knocksOut = knockout !== undefined || tile !== undefined;
  const coverageMask = paint?.coverageMask;
  if (!knocksOut && coverageMask === undefined && !(effectiveAlpha > 0)) return;
  const shapeCoverage = clampUnit(tile === undefined ? geometryCoverage : unclippedCoverage);
  const clippedAway = tile === undefined ? 0 : clampUnit(unclippedCoverage - coverage);
  if (coverageMask !== undefined) {
    const coverageIndex = y * surface.width + x;
    const initial = tile?.coverage?.[backdropIndex(x, y)] ?? 0;
    const added = tile === undefined ? shapeCoverage : clampUnit(geometryCoverage);
    accumulateCoverage(coverageMask, coverageIndex, shapeCoverage, added, initial);
  }
  const retained = knocksOut ? 1 - shapeCoverage : 1 - effectiveAlpha;
  const shape = paint?.shape;
  if (shape !== undefined) {
    const shapeIndex = y * surface.width + x;
    const previousShape = (shape[shapeIndex] ?? 0) / MAX_CHANNEL;
    const initialShape = (tile?.shape?.[backdropIndex(x, y)] ?? 0) / MAX_CHANNEL;
    const restored = knockout === undefined ? shapeCoverage - effectiveAlpha : clippedAway;
    const added = effectiveAlpha + initialShape * restored;
    shape[shapeIndex] = Math.round((added + previousShape * retained) * MAX_CHANNEL);
  }
  const blendMode = paint?.blendMode ?? 'normal';
  if (!knocksOut && !(effectiveAlpha > 0)) return;
  if (knocksOut) {
    compositeKnockoutPixel(
      surface,
      (y * surface.width + x) * CHANNELS,
      sourceRed,
      sourceGreen,
      sourceBlue,
      effectiveAlpha,
      retained,
      blendMode,
      knockout === undefined ? tile?.pixels : knockout.surface?.pixels,
      (knockout === undefined ? backdropIndex(x, y) : y * surface.width + x) * CHANNELS,
      tile,
      backdropIndex(x, y) * CHANNELS,
      clippedAway,
    );
    return;
  }
  if (blendMode === 'normal') {
    const fast = compositeNormalFast(
      surface,
      x,
      y,
      sourceRed,
      sourceGreen,
      sourceBlue,
      effectiveAlpha,
    );
    if (fast) return;
  }
  const offset = (y * surface.width + x) * CHANNELS;
  const pixels = surface.pixels;
  const backdropAlpha = (pixels[offset + 3] ?? 0) / MAX_CHANNEL;
  const backdropRed = (pixels[offset] ?? 0) / MAX_CHANNEL;
  const backdropGreen = (pixels[offset + 1] ?? 0) / MAX_CHANNEL;
  const backdropBlue = (pixels[offset + 2] ?? 0) / MAX_CHANNEL;
  compositePremultipliedInto(
    backdropRed,
    backdropGreen,
    backdropBlue,
    backdropAlpha,
    sourceRed,
    sourceGreen,
    sourceBlue,
    effectiveAlpha,
    blendMode,
  );
  writePremultiplied(
    pixels,
    offset,
    RESULT[0] ?? 0,
    RESULT[1] ?? 0,
    RESULT[2] ?? 0,
    RESULT[3] ?? 0,
  );
}

export function compositePremultipliedPixel(
  surface: Surface,
  x: number,
  y: number,
  premultipliedRed: number,
  premultipliedGreen: number,
  premultipliedBlue: number,
  sourceAlpha: number,
  coverage: number,
  paint?: PaintOptions,
): void {
  if (!(sourceAlpha > 0)) return;
  const inverse = 1 / sourceAlpha;
  compositePixel(
    surface,
    x,
    y,
    clampUnit(premultipliedRed * inverse),
    clampUnit(premultipliedGreen * inverse),
    clampUnit(premultipliedBlue * inverse),
    sourceAlpha,
    coverage,
    paint,
    coverage * clampUnit(sourceAlpha),
  );
}

export function softMaskValue(mask: RasterSoftMask, x: number, y: number): number {
  if (x < mask.left || x >= mask.left + mask.width || y < mask.top || y >= mask.top + mask.height) {
    return mask.outside ?? 0;
  }
  const index = (y - mask.top) * mask.width + (x - mask.left);
  const value = mask.values[index];
  if (value === undefined) return 0;
  return clampUnit(value);
}

export function compositeOverPaper(surface: Surface, paper: Color): void {
  const pixels = surface.pixels;
  const paperRed = paper.red;
  const paperGreen = paper.green;
  const paperBlue = paper.blue;
  const rowLength = surface.width * CHANNELS;
  for (let row = 0; row < surface.height; row++) {
    if (!paintsRow(surface, row)) continue;
    compositeRowOverPaper(pixels, row * rowLength, rowLength, paperRed, paperGreen, paperBlue);
  }
}

function compositeRowOverPaper(
  pixels: Uint8ClampedArray,
  start: number,
  length: number,
  paperRed: number,
  paperGreen: number,
  paperBlue: number,
): void {
  for (let offset = start; offset < start + length; offset += CHANNELS) {
    const alphaByte = pixels[offset + 3] ?? 0;
    if (alphaByte === MAX_CHANNEL) continue;
    if (alphaByte === 0) {
      pixels[offset] = paperRed;
      pixels[offset + 1] = paperGreen;
      pixels[offset + 2] = paperBlue;
      pixels[offset + 3] = MAX_CHANNEL;
      continue;
    }
    const alpha = alphaByte / MAX_CHANNEL;
    const inverse = 1 - alpha;
    pixels[offset] = clampByte(Math.round((pixels[offset] ?? 0) * alpha + paperRed * inverse));
    pixels[offset + 1] = clampByte(
      Math.round((pixels[offset + 1] ?? 0) * alpha + paperGreen * inverse),
    );
    pixels[offset + 2] = clampByte(
      Math.round((pixels[offset + 2] ?? 0) * alpha + paperBlue * inverse),
    );
    pixels[offset + 3] = MAX_CHANNEL;
  }
}

function compositeNormalFast(
  surface: Surface,
  x: number,
  y: number,
  sourceRed: number,
  sourceGreen: number,
  sourceBlue: number,
  effectiveAlpha: number,
): boolean {
  const offset = (y * surface.width + x) * CHANNELS;
  const pixels = surface.pixels;
  const destinationAlpha = pixels[offset + 3] ?? 0;
  if (effectiveAlpha >= 1) {
    pixels[offset] = clampByte(Math.round(clampUnit(sourceRed) * MAX_CHANNEL));
    pixels[offset + 1] = clampByte(Math.round(clampUnit(sourceGreen) * MAX_CHANNEL));
    pixels[offset + 2] = clampByte(Math.round(clampUnit(sourceBlue) * MAX_CHANNEL));
    pixels[offset + 3] = MAX_CHANNEL;
    return true;
  }
  if (destinationAlpha === MAX_CHANNEL) {
    const sourceByteRed = clampUnit(sourceRed) * MAX_CHANNEL;
    const sourceByteGreen = clampUnit(sourceGreen) * MAX_CHANNEL;
    const sourceByteBlue = clampUnit(sourceBlue) * MAX_CHANNEL;
    pixels[offset] = clampByte(
      Math.round((pixels[offset] ?? 0) + (sourceByteRed - (pixels[offset] ?? 0)) * effectiveAlpha),
    );
    pixels[offset + 1] = clampByte(
      Math.round(
        (pixels[offset + 1] ?? 0) + (sourceByteGreen - (pixels[offset + 1] ?? 0)) * effectiveAlpha,
      ),
    );
    pixels[offset + 2] = clampByte(
      Math.round(
        (pixels[offset + 2] ?? 0) + (sourceByteBlue - (pixels[offset + 2] ?? 0)) * effectiveAlpha,
      ),
    );
    pixels[offset + 3] = MAX_CHANNEL;
    return true;
  }
  if (destinationAlpha === 0) {
    pixels[offset] = clampByte(Math.round(clampUnit(sourceRed) * MAX_CHANNEL));
    pixels[offset + 1] = clampByte(Math.round(clampUnit(sourceGreen) * MAX_CHANNEL));
    pixels[offset + 2] = clampByte(Math.round(clampUnit(sourceBlue) * MAX_CHANNEL));
    pixels[offset + 3] = clampByte(Math.round(effectiveAlpha * MAX_CHANNEL));
    return true;
  }
  return false;
}

function compositeKnockoutPixel(
  surface: Surface,
  offset: number,
  sourceRed: number,
  sourceGreen: number,
  sourceBlue: number,
  sourceAlpha: number,
  retained: number,
  blendMode: BlendMode,
  initial: Uint8ClampedArray | undefined,
  initialOffset: number,
  saved: BackdropTile | undefined,
  savedOffset: number,
  clippedAway: number,
): void {
  const pixels = surface.pixels;
  let backdropAlpha = 0;
  let backdropRed = 0;
  let backdropGreen = 0;
  let backdropBlue = 0;
  if (initial !== undefined) {
    backdropAlpha = (initial[initialOffset + 3] ?? 0) / MAX_CHANNEL;
    backdropRed = (initial[initialOffset] ?? 0) / MAX_CHANNEL;
    backdropGreen = (initial[initialOffset + 1] ?? 0) / MAX_CHANNEL;
    backdropBlue = (initial[initialOffset + 2] ?? 0) / MAX_CHANNEL;
  }
  compositePremultipliedInto(
    backdropRed,
    backdropGreen,
    backdropBlue,
    backdropAlpha,
    sourceRed,
    sourceGreen,
    sourceBlue,
    sourceAlpha,
    blendMode,
  );
  const resultAlpha = RESULT[3] ?? 0;
  const resultRed = RESULT[0] ?? 0;
  const resultGreen = RESULT[1] ?? 0;
  const resultBlue = RESULT[2] ?? 0;
  const previousAlpha = (pixels[offset + 3] ?? 0) / MAX_CHANNEL;
  const previousRed = ((pixels[offset] ?? 0) / MAX_CHANNEL) * previousAlpha;
  const previousGreen = ((pixels[offset + 1] ?? 0) / MAX_CHANNEL) * previousAlpha;
  const previousBlue = ((pixels[offset + 2] ?? 0) / MAX_CHANNEL) * previousAlpha;
  const backdropPremultipliedRed = backdropRed * backdropAlpha;
  const backdropPremultipliedGreen = backdropGreen * backdropAlpha;
  const backdropPremultipliedBlue = backdropBlue * backdropAlpha;
  let finalAlpha = resultAlpha + retained * (previousAlpha - backdropAlpha);
  let finalRed = resultRed + retained * (previousRed - backdropPremultipliedRed);
  let finalGreen = resultGreen + retained * (previousGreen - backdropPremultipliedGreen);
  let finalBlue = resultBlue + retained * (previousBlue - backdropPremultipliedBlue);
  if (saved !== undefined && clippedAway > 0) {
    const savedAlpha = (saved.pixels[savedOffset + 3] ?? 0) / MAX_CHANNEL;
    const weight = (clippedAway * savedAlpha) / MAX_CHANNEL;
    finalAlpha += clippedAway * (savedAlpha - backdropAlpha);
    finalRed += weight * (saved.pixels[savedOffset] ?? 0) - clippedAway * backdropPremultipliedRed;
    finalGreen +=
      weight * (saved.pixels[savedOffset + 1] ?? 0) - clippedAway * backdropPremultipliedGreen;
    finalBlue +=
      weight * (saved.pixels[savedOffset + 2] ?? 0) - clippedAway * backdropPremultipliedBlue;
  }
  writePremultiplied(pixels, offset, finalRed, finalGreen, finalBlue, finalAlpha);
}

function compositePremultipliedInto(
  backdropRed: number,
  backdropGreen: number,
  backdropBlue: number,
  backdropAlpha: number,
  sourceRed: number,
  sourceGreen: number,
  sourceBlue: number,
  sourceAlpha: number,
  blendMode: BlendMode,
): void {
  const resultAlpha = sourceAlpha + backdropAlpha * (1 - sourceAlpha);
  if (!(resultAlpha > 0)) {
    RESULT[0] = 0;
    RESULT[1] = 0;
    RESULT[2] = 0;
    RESULT[3] = 0;
    return;
  }
  blendRgb(
    blendMode,
    clampUnit(backdropRed),
    clampUnit(backdropGreen),
    clampUnit(backdropBlue),
    clampUnit(sourceRed),
    clampUnit(sourceGreen),
    clampUnit(sourceBlue),
    BLENDED,
  );
  const sourceWeight = sourceAlpha * (1 - backdropAlpha);
  const blendWeight = sourceAlpha * backdropAlpha;
  const backdropWeight = (1 - sourceAlpha) * backdropAlpha;
  RESULT[0] =
    sourceWeight * sourceRed + blendWeight * (BLENDED[0] ?? 0) + backdropWeight * backdropRed;
  RESULT[1] =
    sourceWeight * sourceGreen + blendWeight * (BLENDED[1] ?? 0) + backdropWeight * backdropGreen;
  RESULT[2] =
    sourceWeight * sourceBlue + blendWeight * (BLENDED[2] ?? 0) + backdropWeight * backdropBlue;
  RESULT[3] = resultAlpha;
}

function writePremultiplied(
  pixels: Uint8ClampedArray,
  offset: number,
  premultipliedRed: number,
  premultipliedGreen: number,
  premultipliedBlue: number,
  alpha: number,
): void {
  const clampedAlpha = clampUnit(alpha);
  const alphaByte = Math.round(clampedAlpha * MAX_CHANNEL);
  if (alphaByte === 0) {
    pixels[offset] = 0;
    pixels[offset + 1] = 0;
    pixels[offset + 2] = 0;
    pixels[offset + 3] = 0;
    return;
  }
  const inverse = 1 / clampedAlpha;
  pixels[offset] = clampByte(Math.round(clampUnit(premultipliedRed * inverse) * MAX_CHANNEL));
  pixels[offset + 1] = clampByte(Math.round(clampUnit(premultipliedGreen * inverse) * MAX_CHANNEL));
  pixels[offset + 2] = clampByte(Math.round(clampUnit(premultipliedBlue * inverse) * MAX_CHANNEL));
  pixels[offset + 3] = alphaByte;
}

function clampUnit(value: number): number {
  if (!(value > 0)) return 0;
  if (value > 1) return 1;
  return value;
}

function clampByte(value: number): number {
  if (value <= 0) return 0;
  if (value >= MAX_CHANNEL) return MAX_CHANNEL;
  return value;
}
