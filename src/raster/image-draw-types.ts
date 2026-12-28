import type { Clip } from './clip-region.ts';
import { RasterError } from './raster-error.ts';
import type { SurfaceSize } from './surface.ts';

export type ImageFormat = 'rgb' | 'rgba-premultiplied' | 'stencil';

export type ImageExtent = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
};

export type ImagePlane = {
  readonly width: number;
  readonly height: number;
  readonly extent?: ImageExtent | undefined;
  rows(): Iterator<Uint8Array>;
};

export type RasterImage = ImagePlane & {
  readonly format?: ImageFormat;
  readonly coverage?: ImagePlane | undefined;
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

export type Orientation = 'straight' | 'swapped' | 'oblique';

const AXIS_TOLERANCE = 1e-9;

export function matrixOrientation({ a, b, c, d }: RasterMatrix): Orientation {
  const tolerance =
    Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d), 1) * AXIS_TOLERANCE;
  if (Math.abs(b) <= tolerance && Math.abs(c) <= tolerance) return 'straight';
  if (Math.abs(a) > tolerance || Math.abs(d) > tolerance) return 'oblique';
  return Math.abs(b) > tolerance && Math.abs(c) > tolerance ? 'swapped' : 'oblique';
}

export function checkImageWork(work: number): void {
  if (!Number.isSafeInteger(work) || work < 0 || work > MAX_IMAGE_DRAW_WORK) {
    throw new RasterError('Trabajo de dibujo de imagen excesivo');
  }
}
export const MAX_BUFFERED_SOURCE_BYTES = 256 * 1024 * 1024;

export function imageExtent({ width, height, extent }: ImagePlane): ImageExtent {
  return extent ?? { left: 0, top: 0, width, height };
}

export type ImageChannels = 1 | 3 | 4;

export function imageChannels(image: RasterImage): ImageChannels {
  if (image.format === 'stencil') return 1;
  return image.format === 'rgba-premultiplied' ? 4 : 3;
}

export function deviceBounds(
  surface: SurfaceSize,
  width: number,
  height: number,
  matrix: RasterMatrix,
  clip: Clip | undefined,
): {
  readonly minimumX: number;
  readonly maximumX: number;
  readonly minimumY: number;
  readonly maximumY: number;
} {
  const cornersX = [
    matrix.e,
    matrix.a * width + matrix.e,
    matrix.a * width + matrix.c * height + matrix.e,
    matrix.c * height + matrix.e,
  ];
  const cornersY = [
    matrix.f,
    matrix.b * width + matrix.f,
    matrix.b * width + matrix.d * height + matrix.f,
    matrix.d * height + matrix.f,
  ];
  return {
    minimumX: Math.max(0, clip?.left ?? 0, Math.floor(Math.min(...cornersX))),
    maximumX: Math.min(
      surface.width,
      clip?.right ?? surface.width,
      Math.ceil(Math.max(...cornersX)),
    ),
    minimumY: Math.max(0, clip?.top ?? 0, Math.floor(Math.min(...cornersY))),
    maximumY: Math.min(
      surface.height,
      clip?.bottom ?? surface.height,
      Math.ceil(Math.max(...cornersY)),
    ),
  };
}

export function bufferRows(
  rows: Iterator<Uint8Array>,
  rowBytes: number,
  height: number,
): Uint8Array {
  const buffer = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const next = rows.next();
    if (next.done) throw new RasterError('La imagen no entrega todas sus filas');
    if (next.value.length < rowBytes) {
      throw new RasterError('Una fila de imagen tiene menos píxeles de los declarados');
    }
    buffer.set(next.value.subarray(0, rowBytes), y * rowBytes);
  }
  return buffer;
}
