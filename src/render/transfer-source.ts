import type { TransferTable } from '../content/draw-target.ts';
import { transferSample } from '../content/transfer.ts';
import type { PixelSource } from '../raster/paint-source.ts';

export function transferPixels(table: TransferTable | undefined, pixels: PixelSource): PixelSource {
  if (table === undefined) return pixels;
  const span = pixels.sampleSpan?.bind(pixels);
  const sample = (x: number, y: number, out: Float64Array): void => {
    pixels.sample(x, y, out);
    transferSample(table, out);
  };
  if (span === undefined) return { sample };
  return {
    sample,
    sampleSpan(points, count, out) {
      span(points, count, out);
      for (let index = 0; index < count; index++) {
        transferSample(table, out.subarray(4 * index, 4 * index + 4));
      }
    },
  };
}
