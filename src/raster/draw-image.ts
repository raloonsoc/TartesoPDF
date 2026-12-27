import type { WorkCharge } from './coverage.ts';
import type { Clip } from './clip-region.ts';
import type { PaintOptions } from './composite.ts';
import { drawCovered } from './draw-image-covered.ts';
import { drawAligned } from './draw-image-aligned.ts';
import { drawGeneral } from './draw-image-general.ts';
import type { StencilInk } from './image-draw-pixels.ts';
import type { RasterImage, RasterMatrix } from './image-draw-types.ts';
import { RasterError } from './raster-error.ts';
import type { Surface } from './surface.ts';

export type { RasterImage, RasterMatrix } from './image-draw-types.ts';

const AXIS_TOLERANCE = 1e-9;

export function drawImage(
  surface: Surface,
  image: RasterImage,
  matrix: RasterMatrix,
  charge?: WorkCharge,
  clip?: Clip,
  paint?: PaintOptions,
  ink?: StencilInk,
): void {
  if ((image.format === 'stencil') !== (ink !== undefined)) {
    throw new RasterError('Solo una máscara de imagen se dibuja con un color');
  }
  if (
    !Number.isInteger(image.width) ||
    !Number.isInteger(image.height) ||
    image.width < 1 ||
    image.height < 1
  ) {
    throw new RasterError('La imagen tiene dimensiones no válidas');
  }
  if (
    !Number.isFinite(matrix.a) ||
    !Number.isFinite(matrix.b) ||
    !Number.isFinite(matrix.c) ||
    !Number.isFinite(matrix.d) ||
    !Number.isFinite(matrix.e) ||
    !Number.isFinite(matrix.f)
  ) {
    throw new RasterError('La matriz de imagen no es finita');
  }
  const determinant = matrix.a * matrix.d - matrix.b * matrix.c;
  if (!Number.isFinite(determinant)) throw new RasterError('Determinante de imagen no finito');
  if (determinant === 0) throw new RasterError('La matriz de imagen es singular');
  const scale = Math.max(
    Math.abs(matrix.a),
    Math.abs(matrix.b),
    Math.abs(matrix.c),
    Math.abs(matrix.d),
    1,
  );
  const tolerance = scale * AXIS_TOLERANCE;
  const noSwap = Math.abs(matrix.b) <= tolerance && Math.abs(matrix.c) <= tolerance;
  const swapped =
    Math.abs(matrix.a) <= tolerance &&
    Math.abs(matrix.d) <= tolerance &&
    Math.abs(matrix.b) > tolerance &&
    Math.abs(matrix.c) > tolerance;
  const { coverage } = image;
  if (coverage !== undefined) {
    if (
      !Number.isInteger(coverage.width) ||
      !Number.isInteger(coverage.height) ||
      coverage.width < 1 ||
      coverage.height < 1
    ) {
      throw new RasterError('La máscara de la imagen tiene dimensiones no válidas');
    }
    const orientation = noSwap ? 'straight' : swapped ? 'swapped' : 'oblique';
    drawCovered(surface, image, coverage, matrix, orientation, charge, clip, paint, ink);
    return;
  }
  if (noSwap) {
    drawAligned(surface, image, matrix, false, charge, clip, paint, ink);
    return;
  }
  if (swapped) {
    drawAligned(surface, image, matrix, true, charge, clip, paint, ink);
    return;
  }
  drawGeneral(surface, image, matrix, charge, clip, paint, ink);
}
