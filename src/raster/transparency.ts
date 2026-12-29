import type { BlendMode } from './blend.ts';
import {
  compositePixel,
  type KnockoutBackdrop,
  type PaintOptions,
  type RasterSoftMask,
  softMaskValue,
} from './composite.ts';
import { composeLayerInModule } from './layer-module.ts';
import { RasterError } from './raster-error.ts';
import { createTransparentSurface, paintsRow, type Surface } from './surface.ts';

export const MAX_TRANSPARENCY_DEPTH = 32;
export const MAX_TRANSPARENCY_LAYER_PIXELS = 16_000_000;
export const MAX_TRANSPARENCY_BUDGET_BYTES = 256 * 1024 * 1024;
export const MAX_TRANSPARENCY_BUDGET_WORK = 2 ** 33;

export const CHANNELS = 4;
export const MAX_CHANNEL = 255;

export type TransparencyBudget = {
  remainingBytes: number;
  remainingWork: number;
};

export function createTransparencyBudget(): TransparencyBudget {
  return {
    remainingBytes: MAX_TRANSPARENCY_BUDGET_BYTES,
    remainingWork: MAX_TRANSPARENCY_BUDGET_WORK,
  };
}

export function allocateTransparencyLayer(
  width: number,
  height: number,
  budget: TransparencyBudget,
): Surface {
  const pixels = validateTransparencyLayer(width, height);
  chargeTransparencyBudget(budget, pixels * CHANNELS, pixels);
  return createTransparentSurface(width, height);
}

export function copyTransparencyRegion(
  parent: Surface,
  left: number,
  top: number,
  width: number,
  height: number,
  budget: TransparencyBudget,
): Surface {
  const pixels = validateTransparencyLayer(width, height);
  if (
    !Number.isInteger(left) ||
    !Number.isInteger(top) ||
    left < 0 ||
    top < 0 ||
    left + width > parent.width ||
    top + height > parent.height
  ) {
    throw new RasterError('La región de transparencia queda fuera de la superficie');
  }
  chargeTransparencyBudget(budget, pixels * CHANNELS, pixels);
  const layer = createTransparentSurface(width, height);
  for (let row = 0; row < height; row++) {
    const sourceStart = ((top + row) * parent.width + left) * CHANNELS;
    const sourceEnd = sourceStart + width * CHANNELS;
    layer.pixels.set(parent.pixels.subarray(sourceStart, sourceEnd), row * width * CHANNELS);
  }
  return layer;
}

export function allocateShapeMask(
  width: number,
  height: number,
  budget: TransparencyBudget,
): Uint8ClampedArray {
  const pixels = validateTransparencyLayer(width, height);
  chargeTransparencyBudget(budget, pixels, pixels);
  return new Uint8ClampedArray(pixels);
}

export function writeLayerShape(layer: Surface, shape: Uint8ClampedArray): void {
  const { pixels } = layer;
  for (let index = 0; index < shape.length; index++) {
    shape[index] = pixels[index * CHANNELS + CHANNELS - 1] ?? 0;
  }
}

export function validateTransparencyLayer(width: number, height: number): number {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new RasterError(`Dimensiones de capa de transparencia no válidas: ${width} × ${height}`);
  }
  const pixels = width * height;
  if (!Number.isSafeInteger(pixels) || pixels > MAX_TRANSPARENCY_LAYER_PIXELS) {
    throw new RasterError(
      `La capa de transparencia supera el tope de ${MAX_TRANSPARENCY_LAYER_PIXELS} píxeles`,
    );
  }
  return pixels;
}

export function chargeTransparencyBudget(
  budget: TransparencyBudget,
  bytes: number,
  work: number,
): void {
  if (!Number.isSafeInteger(bytes) || bytes < 0 || !Number.isSafeInteger(work) || work < 0) {
    throw new RasterError('Trabajo de transparencia no válido');
  }
  if (bytes > budget.remainingBytes) {
    throw new RasterError('Se agotó el presupuesto de memoria de transparencia de la página');
  }
  if (work > budget.remainingWork) {
    throw new RasterError('Se agotó el presupuesto de trabajo de transparencia de la página');
  }
  budget.remainingBytes -= bytes;
  budget.remainingWork -= work;
}

export function releaseTransparencyBytes(budget: TransparencyBudget, bytes: number): void {
  budget.remainingBytes = Math.min(MAX_TRANSPARENCY_BUDGET_BYTES, budget.remainingBytes + bytes);
}

export type LayerCompositeOptions = {
  readonly isolated: boolean;
  readonly opacity: number;
  readonly blendMode: BlendMode;
  readonly softMask: RasterSoftMask | undefined;
  readonly knockout: KnockoutBackdrop | undefined;
  readonly sourceShape: Uint8ClampedArray | undefined;
  readonly destinationShape: Uint8ClampedArray | undefined;
  readonly sourceCoverage?: Uint8ClampedArray | undefined;
  readonly destinationCoverage?: Uint8ClampedArray | undefined;
};

export function compositeTransparencyLayer(
  destination: Surface,
  destinationLeft: number,
  destinationTop: number,
  layer: Surface,
  options: LayerCompositeOptions,
  budget: TransparencyBudget,
): void {
  if (layer.width <= 0 || layer.height <= 0) return;
  chargeTransparencyBudget(budget, 0, layer.width * layer.height);
  if (composeLayerInModule(destination, destinationLeft, destinationTop, layer, options)) return;
  if (options.isolated) {
    compositeIsolatedLayer(destination, destinationLeft, destinationTop, layer, options);
  } else {
    compositeNonIsolatedLayer(destination, destinationLeft, destinationTop, layer, options);
  }
}

function compositeIsolatedLayer(
  destination: Surface,
  destinationLeft: number,
  destinationTop: number,
  layer: Surface,
  options: LayerCompositeOptions,
): void {
  const paint = createPaint(options, options.destinationShape);
  const pixels = layer.pixels;
  const sourceCoverage = options.sourceCoverage;
  for (let y = 0; y < layer.height; y++) {
    const destinationY = destinationTop + y;
    if (destinationY < 0 || destinationY >= destination.height) continue;
    if (!paintsRow(destination, destinationY)) continue;
    for (let x = 0; x < layer.width; x++) {
      const destinationX = destinationLeft + x;
      if (destinationX < 0 || destinationX >= destination.width) continue;
      const offset = (y * layer.width + x) * CHANNELS;
      const alpha = (pixels[offset + 3] ?? 0) / MAX_CHANNEL;
      if (!(alpha > 0)) continue;
      const geometryCoverage =
        sourceCoverage === undefined ? 1 : (sourceCoverage[y * layer.width + x] ?? 0) / MAX_CHANNEL;
      compositePixel(
        destination,
        destinationX,
        destinationY,
        (pixels[offset] ?? 0) / MAX_CHANNEL,
        (pixels[offset + 1] ?? 0) / MAX_CHANNEL,
        (pixels[offset + 2] ?? 0) / MAX_CHANNEL,
        alpha,
        1,
        paint,
        geometryCoverage,
      );
    }
  }
}

function compositeNonIsolatedLayer(
  destination: Surface,
  destinationLeft: number,
  destinationTop: number,
  layer: Surface,
  options: LayerCompositeOptions,
): void {
  if (
    (options.blendMode !== 'normal' || options.knockout !== undefined) &&
    options.sourceShape !== undefined
  ) {
    compositeRecoveredSource(destination, destinationLeft, destinationTop, layer, options);
    return;
  }
  const {
    pixels: destinationPixels,
    width: destinationWidth,
    height: destinationHeight,
  } = destination;
  const { pixels: layerPixels, width: layerWidth, height: layerHeight } = layer;
  const { softMask, opacity, destinationShape, sourceCoverage, destinationCoverage } = options;
  const shape = options.sourceShape;
  for (let y = 0; y < layerHeight; y++) {
    const destinationY = destinationTop + y;
    if (destinationY < 0 || destinationY >= destinationHeight) continue;
    if (!paintsRow(destination, destinationY)) continue;
    for (let x = 0; x < layerWidth; x++) {
      const destinationX = destinationLeft + x;
      if (destinationX < 0 || destinationX >= destinationWidth) continue;
      const sourceOffset = (y * layerWidth + x) * CHANNELS;
      const destinationOffset = (destinationY * destinationWidth + destinationX) * CHANNELS;
      const maskValue =
        softMask === undefined ? 1 : softMaskValue(softMask, destinationX, destinationY);
      const factor = clampUnit(opacity * maskValue);
      if (factor > 0) {
        blendLayerPixel(layerPixels, sourceOffset, destinationPixels, destinationOffset, factor);
      }
      if (destinationShape !== undefined && shape !== undefined) {
        const shapeAlpha = ((shape[y * layerWidth + x] ?? 0) / MAX_CHANNEL) * factor;
        if (shapeAlpha > 0)
          updateShape(destinationShape, destinationX, destinationY, destinationWidth, shapeAlpha);
      }
      if (destinationCoverage !== undefined && sourceCoverage !== undefined && factor > 0) {
        const coverageAlpha = ((sourceCoverage[y * layerWidth + x] ?? 0) / MAX_CHANNEL) * maskValue;
        if (coverageAlpha > 0) {
          updateShape(
            destinationCoverage,
            destinationX,
            destinationY,
            destinationWidth,
            clampUnit(coverageAlpha),
          );
        }
      }
    }
  }
}

function blendLayerPixel(
  layerPixels: Uint8ClampedArray,
  sourceOffset: number,
  destinationPixels: Uint8ClampedArray,
  destinationOffset: number,
  factor: number,
): void {
  const layerRed = layerPixels[sourceOffset] ?? 0;
  const layerGreen = layerPixels[sourceOffset + 1] ?? 0;
  const layerBlue = layerPixels[sourceOffset + 2] ?? 0;
  const layerByte = layerPixels[sourceOffset + 3] ?? 0;
  const red = destinationPixels[destinationOffset] ?? 0;
  const green = destinationPixels[destinationOffset + 1] ?? 0;
  const blue = destinationPixels[destinationOffset + 2] ?? 0;
  const alphaByte = destinationPixels[destinationOffset + 3] ?? 0;
  const unchanged =
    layerRed === red && layerGreen === green && layerBlue === blue && layerByte === alphaByte;
  if (unchanged && alphaByte !== 0) return;
  const layerAlpha = layerByte / MAX_CHANNEL;
  const alpha = alphaByte / MAX_CHANNEL;
  const backdropRed = (red / MAX_CHANNEL) * alpha;
  const backdropGreen = (green / MAX_CHANNEL) * alpha;
  const backdropBlue = (blue / MAX_CHANNEL) * alpha;
  writeUnpremultiplied(
    destinationPixels,
    destinationOffset,
    backdropRed + factor * ((layerRed / MAX_CHANNEL) * layerAlpha - backdropRed),
    backdropGreen + factor * ((layerGreen / MAX_CHANNEL) * layerAlpha - backdropGreen),
    backdropBlue + factor * ((layerBlue / MAX_CHANNEL) * layerAlpha - backdropBlue),
    alpha + factor * (layerAlpha - alpha),
  );
}

function compositeRecoveredSource(
  destination: Surface,
  destinationLeft: number,
  destinationTop: number,
  layer: Surface,
  options: LayerCompositeOptions,
): void {
  const sourceShape = options.sourceShape;
  if (sourceShape === undefined) return;
  const destinationPixels = destination.pixels;
  const layerPixels = layer.pixels;
  const paint = createPaint(options, options.destinationShape);
  const knockout = options.knockout;
  const knockoutBackdrop = knockout?.surface;
  const sourceCoverage = options.sourceCoverage;
  for (let y = 0; y < layer.height; y++) {
    const destinationY = destinationTop + y;
    if (destinationY < 0 || destinationY >= destination.height) continue;
    if (!paintsRow(destination, destinationY)) continue;
    for (let x = 0; x < layer.width; x++) {
      const destinationX = destinationLeft + x;
      if (destinationX < 0 || destinationX >= destination.width) continue;
      const shapeAlpha = (sourceShape[y * layer.width + x] ?? 0) / MAX_CHANNEL;
      if (!(shapeAlpha > 0)) continue;
      const sourceOffset = (y * layer.width + x) * CHANNELS;
      const destinationOffset = (destinationY * destination.width + destinationX) * CHANNELS;
      const layerAlpha = (layerPixels[sourceOffset + 3] ?? 0) / MAX_CHANNEL;
      const backdropRed = readBackdropChannel(
        destinationPixels,
        knockoutBackdrop,
        destinationOffset,
        0,
        knockout !== undefined,
      );
      const backdropGreen = readBackdropChannel(
        destinationPixels,
        knockoutBackdrop,
        destinationOffset,
        1,
        knockout !== undefined,
      );
      const backdropBlue = readBackdropChannel(
        destinationPixels,
        knockoutBackdrop,
        destinationOffset,
        2,
        knockout !== undefined,
      );
      const backdropAlpha = readBackdropChannel(
        destinationPixels,
        knockoutBackdrop,
        destinationOffset,
        3,
        knockout !== undefined,
      );
      const layerRed = ((layerPixels[sourceOffset] ?? 0) / MAX_CHANNEL) * layerAlpha;
      const layerGreen = ((layerPixels[sourceOffset + 1] ?? 0) / MAX_CHANNEL) * layerAlpha;
      const layerBlue = ((layerPixels[sourceOffset + 2] ?? 0) / MAX_CHANNEL) * layerAlpha;
      const backdropPremultipliedRed = backdropRed * backdropAlpha;
      const backdropPremultipliedGreen = backdropGreen * backdropAlpha;
      const backdropPremultipliedBlue = backdropBlue * backdropAlpha;
      const retained = 1 - shapeAlpha;
      const geometryCoverage =
        sourceCoverage === undefined ? 1 : (sourceCoverage[y * layer.width + x] ?? 0) / MAX_CHANNEL;
      compositePixel(
        destination,
        destinationX,
        destinationY,
        clampUnit((layerRed - retained * backdropPremultipliedRed) / shapeAlpha),
        clampUnit((layerGreen - retained * backdropPremultipliedGreen) / shapeAlpha),
        clampUnit((layerBlue - retained * backdropPremultipliedBlue) / shapeAlpha),
        shapeAlpha,
        1,
        paint,
        geometryCoverage,
      );
    }
  }
}

function readBackdropChannel(
  destinationPixels: Uint8ClampedArray,
  knockoutBackdrop: Surface | undefined,
  offset: number,
  channel: number,
  useKnockoutBackdrop: boolean,
): number {
  if (!useKnockoutBackdrop) {
    return (destinationPixels[offset + channel] ?? 0) / MAX_CHANNEL;
  }
  if (knockoutBackdrop === undefined) return 0;
  return (knockoutBackdrop.pixels[offset + channel] ?? 0) / MAX_CHANNEL;
}

function createPaint(
  options: LayerCompositeOptions,
  shape: Uint8ClampedArray | undefined,
): PaintOptions | undefined {
  const coverageMask = options.destinationCoverage;
  if (
    options.opacity >= 1 &&
    options.blendMode === 'normal' &&
    options.softMask === undefined &&
    options.knockout === undefined &&
    shape === undefined &&
    coverageMask === undefined
  ) {
    return undefined;
  }
  const base = {
    opacity: options.opacity,
    blendMode: options.blendMode,
    softMask: options.softMask,
    knockout: options.knockout,
  };
  if (shape !== undefined && coverageMask !== undefined) {
    return { ...base, shape, coverageMask };
  }
  if (shape !== undefined) return { ...base, shape };
  if (coverageMask !== undefined) return { ...base, coverageMask };
  return base;
}

function updateShape(
  shape: Uint8ClampedArray,
  x: number,
  y: number,
  width: number,
  alpha: number,
): void {
  const index = y * width + x;
  const previous = (shape[index] ?? 0) / MAX_CHANNEL;
  shape[index] = Math.round((alpha + previous * (1 - alpha)) * MAX_CHANNEL);
}

function writeUnpremultiplied(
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
  pixels[offset] = Math.round(clampUnit(premultipliedRed * inverse) * MAX_CHANNEL);
  pixels[offset + 1] = Math.round(clampUnit(premultipliedGreen * inverse) * MAX_CHANNEL);
  pixels[offset + 2] = Math.round(clampUnit(premultipliedBlue * inverse) * MAX_CHANNEL);
  pixels[offset + 3] = alphaByte;
}

function clampUnit(value: number): number {
  if (!(value > 0)) return 0;
  if (value > 1) return 1;
  return value;
}
