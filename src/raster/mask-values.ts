import type { Clip } from './clip-region.ts';
import { maskRowStart } from './clip-region.ts';
import { pixelMemory, pixelOperations, SURFACE_ADDRESS } from './pixel-module.ts';
import { type Color, paintsRow, type Surface } from './surface.ts';

const CHANNELS = 4;
const MAX_CHANNEL = 255;
const LUMINANCE_RED = 0.3;
const LUMINANCE_GREEN = 0.59;
const LUMINANCE_BLUE = 0.11;

export type MaskKind = 'alpha' | 'luminosity';

export function luminanceOf({ red, green, blue }: Color): number {
  const luminance = LUMINANCE_RED * red + LUMINANCE_GREEN * green + LUMINANCE_BLUE * blue;
  return Math.max(0, Math.min(1, luminance / MAX_CHANNEL));
}

export function turnIntoMask(surface: Surface, kind: MaskKind): Float32Array {
  return turnInModule(surface, kind) ?? measurePixels(surface, kind);
}

function turnInModule(surface: Surface, kind: MaskKind): Float32Array | undefined {
  const target = pixelMemory(surface);
  if (target === undefined) return undefined;
  const pixels = surface.width * surface.height;
  pixelOperations(target).measureMask(pixels, kind === 'alpha' ? 1 : 0);
  return new Float32Array(target.memory.buffer, SURFACE_ADDRESS, pixels);
}

function measurePixels({ width, height, pixels }: Surface, kind: MaskKind): Float32Array {
  const values = new Float32Array(width * height);
  for (let index = 0; index < values.length; index++) {
    const offset = index * CHANNELS;
    if (kind === 'alpha') {
      values[index] = (pixels[offset + 3] ?? 0) / MAX_CHANNEL;
      continue;
    }
    const red = (pixels[offset] ?? 0) / MAX_CHANNEL;
    const green = (pixels[offset + 1] ?? 0) / MAX_CHANNEL;
    const blue = (pixels[offset + 2] ?? 0) / MAX_CHANNEL;
    values[index] = Math.min(
      1,
      LUMINANCE_RED * red + LUMINANCE_GREEN * green + LUMINANCE_BLUE * blue,
    );
  }
  return values;
}

export function transferMask(values: Float32Array, transfer: Float32Array): void {
  for (let index = 0; index < values.length; index++) {
    values[index] = transferValue(transfer, values[index] ?? 0);
  }
}

export function transferValue(transfer: Float32Array, value: number): number {
  return transfer[Math.round(value * (transfer.length - 1))] ?? 0;
}

export function clipMask(
  values: Float32Array,
  surface: Surface,
  clip: Clip,
  outside: number,
): void {
  const { width, height } = surface;
  const left = Math.max(0, clip.left);
  const right = Math.max(left, Math.min(width, clip.right));
  for (let row = 0; row < height; row++) {
    if (!paintsRow(surface, row)) continue;
    const start = row * width;
    if (row < clip.top || row >= clip.bottom) {
      values.fill(outside, start, start + width);
      continue;
    }
    values.fill(outside, start, start + left);
    values.fill(outside, start + right, start + width);
    const mask = clip.mask;
    if (mask === undefined) continue;
    const first = maskRowStart(clip, row);
    for (let column = left; column < right; column++) {
      const weight = mask[first + column] ?? 0;
      if (weight >= 1) continue;
      const value = values[start + column] ?? 0;
      values[start + column] = outside + (value - outside) * weight;
    }
  }
}
