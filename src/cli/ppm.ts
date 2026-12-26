import { writeFileSync } from 'node:fs';
import type { RenderPageResult } from '../render/render-page.ts';

type PixelSurface = RenderPageResult['surface'];

const PPM_MAGIC = 'P6';
const MAX_CHANNEL_VALUE = 255;
const RGBA_CHANNELS = 4;
const RGB_CHANNELS = 3;
const PPM_EXTENSION = '.ppm';
const encoder = new TextEncoder();

export function encodePpm(surface: PixelSurface): Uint8Array {
  const header = encoder.encode(
    `${PPM_MAGIC}\n${surface.width} ${surface.height}\n${MAX_CHANNEL_VALUE}\n`,
  );
  const pixelCount = surface.width * surface.height;
  const output = new Uint8Array(header.length + pixelCount * RGB_CHANNELS);
  output.set(header, 0);
  const pixels = surface.pixels;
  let source = 0;
  let destination = header.length;
  for (let index = 0; index < pixelCount; index += 1) {
    output[destination] = pixels[source] ?? 0;
    output[destination + 1] = pixels[source + 1] ?? 0;
    output[destination + 2] = pixels[source + 2] ?? 0;
    source += RGBA_CHANNELS;
    destination += RGB_CHANNELS;
  }
  return output;
}

export function writePpm(prefix: string, pageNumber: number, surface: PixelSurface): void {
  writeFileSync(`${prefix}_p${pageNumber}${PPM_EXTENSION}`, encodePpm(surface));
}
