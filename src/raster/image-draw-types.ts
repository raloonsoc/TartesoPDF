import { RasterError } from './raster-error.ts';

export type ImageFormat = 'rgb' | 'rgba-premultiplied' | 'stencil';

export type RasterImage = {
  readonly width: number;
  readonly height: number;
  readonly format?: ImageFormat;
  rows(): Iterator<Uint8Array>;
};

export type RasterMatrix = {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
};

export const MAX_IMAGE_DRAW_WORK = 1 << 30;
export type ImageDrawBudget = { remaining: number };

export function chargeImageWork(work: number, budget: ImageDrawBudget | undefined): void {
  if (!Number.isSafeInteger(work) || work < 0 || work > MAX_IMAGE_DRAW_WORK) {
    throw new RasterError('Trabajo de dibujo de imagen excesivo');
  }
  if (budget === undefined) return;
  if (work > budget.remaining) {
    throw new RasterError('Se agotó el presupuesto de dibujo de imágenes de la página');
  }
  budget.remaining -= work;
}
export const MAX_BUFFERED_SOURCE_BYTES = 256 * 1024 * 1024;

export type ImageChannels = 1 | 3 | 4;

export function imageChannels(image: RasterImage): ImageChannels {
  if (image.format === 'stencil') return 1;
  return image.format === 'rgba-premultiplied' ? 4 : 3;
}
