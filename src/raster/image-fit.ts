import type { Clip } from './clip-region.ts';
import { alignedWork } from './draw-image-aligned.ts';
import { sourceCells } from './draw-image-general.ts';
import {
  deviceBounds,
  imageChannels,
  MAX_BUFFERED_SOURCE_BYTES,
  MAX_IMAGE_DRAW_WORK,
  type RasterImage,
  type RasterMatrix,
} from './image-draw-types.ts';
import type { SurfaceSize } from './surface.ts';

const AXIS_TOLERANCE = 1e-9;
const DETAIL_SAMPLES_PER_PIXEL = [2, 1, 0.75, 0.5, 0.25, 0.125] as const;

export type ImageSize = {
  readonly width: number;
  readonly height: number;
};

export function imageIsVisible(
  surface: SurfaceSize,
  { width, height }: RasterImage,
  matrix: RasterMatrix,
  clip?: Clip,
): boolean {
  const bounds = deviceBounds(surface, width, height, matrix, clip);
  return bounds.minimumX < bounds.maximumX && bounds.minimumY < bounds.maximumY;
}

export function imageDrawFits(
  surface: SurfaceSize,
  image: RasterImage,
  matrix: RasterMatrix,
  clip?: Clip,
): boolean {
  const { width, height } = image;
  const bounds = deviceBounds(surface, width, height, matrix, clip);
  const across = Math.max(0, bounds.maximumX - bounds.minimumX);
  const down = Math.max(0, bounds.maximumY - bounds.minimumY);
  if (!imageIsVisible(surface, image, matrix, clip)) return true;
  const scale = Math.max(...[matrix.a, matrix.b, matrix.c, matrix.d].map(Math.abs), 1);
  const tolerance = scale * AXIS_TOLERANCE;
  if (Math.abs(matrix.b) <= tolerance && Math.abs(matrix.c) <= tolerance) {
    return alignedWork(width, height, across, down) <= MAX_IMAGE_DRAW_WORK;
  }
  if (Math.abs(matrix.a) <= tolerance && Math.abs(matrix.d) <= tolerance) {
    return alignedWork(width, height, down, across) <= MAX_IMAGE_DRAW_WORK;
  }
  const determinant = matrix.a * matrix.d - matrix.b * matrix.c;
  const { cellsU, cellsV } = sourceCells(width, height, {
    a: matrix.d / determinant,
    b: -matrix.b / determinant,
    c: -matrix.c / determinant,
    d: matrix.a / determinant,
    e: 0,
    f: 0,
  });
  return (
    across * down * cellsU * cellsV + width * height <= MAX_IMAGE_DRAW_WORK &&
    width * height * imageChannels(image) <= MAX_BUFFERED_SOURCE_BYTES
  );
}

export function reducedImageSize(
  surface: SurfaceSize,
  image: RasterImage,
  matrix: RasterMatrix,
  clip?: Clip,
): ImageSize | undefined {
  const deviceWidth = Math.hypot(matrix.a, matrix.b) * image.width;
  const deviceHeight = Math.hypot(matrix.c, matrix.d) * image.height;
  const channels = imageChannels(image);
  const fits = (size: ImageSize): boolean => {
    if (size.width * size.height * channels > MAX_BUFFERED_SOURCE_BYTES) return false;
    const placed = scaleMatrix(matrix, image.width / size.width, image.height / size.height);
    return imageDrawFits(surface, { ...image, ...size }, placed, clip);
  };
  let size: ImageSize = image;
  for (const samples of DETAIL_SAMPLES_PER_PIXEL) {
    size = {
      width: Math.min(image.width, Math.max(1, Math.ceil(deviceWidth * samples))),
      height: Math.min(image.height, Math.max(1, Math.ceil(deviceHeight * samples))),
    };
    if (fits(size)) return { width: size.width, height: size.height };
  }
  while (size.width > 1 || size.height > 1) {
    size = { width: Math.ceil(size.width / 2), height: Math.ceil(size.height / 2) };
    if (fits(size)) return size;
  }
  return undefined;
}

export function scaleMatrix(matrix: RasterMatrix, x: number, y: number): RasterMatrix {
  return {
    a: matrix.a * x,
    b: matrix.b * x,
    c: matrix.c * y,
    d: matrix.d * y,
    e: matrix.e,
    f: matrix.f,
  };
}
