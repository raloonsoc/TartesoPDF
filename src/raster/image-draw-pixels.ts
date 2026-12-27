import { RasterError } from './raster-error.ts';

const CHANNELS = 4;
const MAX_CHANNEL = 255;
const FULL_COVERAGE = 1 - 1e-9;
const ALPHA_MAX = 255;

export function resampleAlignedRow(
  row: Uint8Array,
  width: number,
  channels: 3 | 4,
  innerStart: Float64Array,
  innerEnd: Float64Array,
  innerPixelStart: Int32Array,
  innerPixelEnd: Int32Array,
  innerCount: number,
  output: Float32Array,
): void {
  if (row.length < width * channels) {
    throw new RasterError('Una fila de imagen tiene menos píxeles de los declarados');
  }
  for (let index = 0; index < innerCount; index++) {
    const start = innerStart[index] ?? 0;
    const end = innerEnd[index] ?? 0;
    const length = end - start;
    if (length <= 0) continue;
    let red = 0;
    let green = 0;
    let blue = 0;
    let alpha = 0;
    const firstPixel = innerPixelStart[index] ?? 0;
    const lastPixel = innerPixelEnd[index] ?? 0;
    for (let pixel = firstPixel; pixel < lastPixel; pixel++) {
      const overlap = Math.min(pixel + 1, end) - Math.max(pixel, start);
      if (overlap <= 0) continue;
      const source = pixel * channels;
      red += (row[source] ?? 0) * overlap;
      green += (row[source + 1] ?? 0) * overlap;
      blue += (row[source + 2] ?? 0) * overlap;
      if (channels === 4) alpha += ((row[source + 3] ?? 0) / ALPHA_MAX) * overlap;
    }
    const outputIndex = index * CHANNELS;
    output[outputIndex] = red / length;
    output[outputIndex + 1] = green / length;
    output[outputIndex + 2] = blue / length;
    output[outputIndex + 3] = channels === 4 ? alpha / length : 1;
  }
}

export function blendPixel(
  pixels: Uint8ClampedArray,
  offset: number,
  red: number,
  green: number,
  blue: number,
  alpha: number,
  coverage: number,
): void {
  if (coverage >= FULL_COVERAGE && alpha >= FULL_COVERAGE) {
    pixels[offset] = clampChannel(Math.round(red));
    pixels[offset + 1] = clampChannel(Math.round(green));
    pixels[offset + 2] = clampChannel(Math.round(blue));
    return;
  }
  const effectiveAlpha = Math.max(0, Math.min(1, alpha * coverage));
  const inverse = 1 - effectiveAlpha;
  pixels[offset] = clampChannel(Math.round(red * coverage + (pixels[offset] ?? 0) * inverse));
  pixels[offset + 1] = clampChannel(
    Math.round(green * coverage + (pixels[offset + 1] ?? 0) * inverse),
  );
  pixels[offset + 2] = clampChannel(
    Math.round(blue * coverage + (pixels[offset + 2] ?? 0) * inverse),
  );
}

function clampChannel(value: number): number {
  if (value <= 0) return 0;
  if (value >= MAX_CHANNEL) return MAX_CHANNEL;
  return value;
}
