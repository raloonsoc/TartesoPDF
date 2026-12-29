import type { Clip } from './clip-region.ts';
import type { PaintOptions } from './composite.ts';
import { rememberBackdrop } from './object-backdrop.ts';
import type { Matrix, Path } from './path.ts';
import type { Surface } from './surface.ts';

const SPARE_PIXELS = 1;
const REACH = new Float64Array(4);

const OPAQUE_PAINT: PaintOptions = {
  opacity: 1,
  blendMode: 'normal',
  softMask: undefined,
  knockout: undefined,
};

export function settleOpaqueObject(
  surface: Surface,
  path: Path,
  matrix: Matrix,
  clip: Clip | undefined,
  paint: PaintOptions | undefined,
): PaintOptions | undefined {
  if (paint?.object === undefined) return paint;
  if (clip?.mask !== undefined || !replacesBackdrop(paint)) return paint;
  measureReach(path, matrix);
  const left = Math.max(clip?.left ?? 0, 0, Math.floor(REACH[0] ?? 0) - SPARE_PIXELS);
  const top = Math.max(clip?.top ?? 0, 0, Math.floor(REACH[1] ?? 0) - SPARE_PIXELS);
  const right = Math.min(
    clip?.right ?? surface.width,
    surface.width,
    Math.ceil(REACH[2] ?? 0) + SPARE_PIXELS,
  );
  const bottom = Math.min(
    clip?.bottom ?? surface.height,
    surface.height,
    Math.ceil(REACH[3] ?? 0) + SPARE_PIXELS,
  );
  rememberBackdrop(paint.object, surface, left, top, right, bottom);
  return OPAQUE_PAINT;
}

function replacesBackdrop(paint: PaintOptions): boolean {
  return (
    paint.opacity === 1 &&
    paint.blendMode === 'normal' &&
    paint.softMask === undefined &&
    paint.knockout === undefined &&
    paint.shape === undefined &&
    paint.coverageMask === undefined
  );
}

function measureReach({ points }: Path, { a, b, c, d, e, f }: Matrix): void {
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (let index = 0; index + 1 < points.length; index += 2) {
    const pointX = points[index] ?? 0;
    const pointY = points[index + 1] ?? 0;
    const x = pointX * a + pointY * c + e;
    const y = pointX * b + pointY * d + f;
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  }
  REACH[0] = left;
  REACH[1] = top;
  REACH[2] = right;
  REACH[3] = bottom;
}
