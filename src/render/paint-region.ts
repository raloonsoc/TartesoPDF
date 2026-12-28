import type { Matrix } from '../content/matrix.ts';
import type { Clip } from '../raster/clip-region.ts';
import type { PixelWindow } from '../raster/mesh.ts';
import type { SurfaceExtent } from './canvas.ts';

export function paintBounds(
  surface: SurfaceExtent | undefined,
  clip: Clip | undefined,
): PixelWindow {
  return {
    left: Math.max(0, clip?.left ?? 0),
    top: Math.max(0, clip?.top ?? 0),
    right: Math.min(surface?.width ?? 0, clip?.right ?? Number.POSITIVE_INFINITY),
    bottom: Math.min(surface?.height ?? 0, clip?.bottom ?? Number.POSITIVE_INFINITY),
  };
}

export function pathRegion(visible: PixelWindow, points: ArrayLike<number>): PixelWindow {
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (let index = 0; index + 1 < points.length; index += 2) {
    const x = points[index] ?? 0;
    const y = points[index + 1] ?? 0;
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  return {
    left: Math.max(visible.left, Math.floor(left)),
    top: Math.max(visible.top, Math.floor(top)),
    right: Math.min(visible.right, Math.ceil(right)),
    bottom: Math.min(visible.bottom, Math.ceil(bottom)),
  };
}

export function imageRegion(
  visible: PixelWindow,
  image: { readonly width: number; readonly height: number },
  matrix: Matrix,
): PixelWindow {
  const { width, height } = image;
  const { a, b, c, d, e, f } = matrix;
  return pathRegion(visible, [
    e,
    f,
    a * width + e,
    b * width + f,
    c * height + e,
    d * height + f,
    a * width + c * height + e,
    b * width + d * height + f,
  ]);
}
