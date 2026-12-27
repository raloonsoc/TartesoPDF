import type { TransferTable } from '../content/draw-target.ts';
import { transferSample } from '../content/transfer.ts';
import type { PixelSource } from '../raster/paint-source.ts';

export function transferPixels(table: TransferTable | undefined, pixels: PixelSource): PixelSource {
  if (table === undefined) return pixels;
  return {
    sample(x, y, out) {
      pixels.sample(x, y, out);
      transferSample(table, out);
    },
  };
}
