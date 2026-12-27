import type { WorkCharge } from './coverage.ts';
import type { Clip } from './clip-region.ts';
import type { PaintOptions } from './composite.ts';
import { drawCovered } from './draw-image-covered.ts';
import { drawAligned } from './draw-image-aligned.ts';
import { drawGeneral } from './draw-image-general.ts';
import type { StencilInk } from './image-draw-pixels.ts';
import {
  matrixOrientation,
  type Orientation,
  type RasterImage,
  type RasterMatrix,
} from './image-draw-types.ts';
import { reduceOversampled } from './oversampled-image.ts';
import { RasterError } from './raster-error.ts';
import type { Surface } from './surface.ts';

export type { RasterImage, RasterMatrix } from './image-draw-types.ts';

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
  const { coverage } = image;
  if (
    coverage !== undefined &&
    (!Number.isInteger(coverage.width) ||
      !Number.isInteger(coverage.height) ||
      coverage.width < 1 ||
      coverage.height < 1)
  ) {
    throw new RasterError('La máscara de la imagen tiene dimensiones no válidas');
  }
  const orientation = matrixOrientation(matrix);
  if (orientation === 'oblique') {
    const fitted = reduceOversampled(surface, image, matrix, charge, clip);
    if (fitted === undefined) return;
    drawOriented(surface, fitted.image, fitted.matrix, orientation, charge, clip, paint, ink);
    return;
  }
  drawOriented(surface, image, matrix, orientation, charge, clip, paint, ink);
}

function drawOriented(
  surface: Surface,
  image: RasterImage,
  matrix: RasterMatrix,
  orientation: Orientation,
  charge: WorkCharge | undefined,
  clip: Clip | undefined,
  paint: PaintOptions | undefined,
  ink: StencilInk | undefined,
): void {
  const { coverage } = image;
  if (coverage !== undefined) {
    drawCovered(surface, image, coverage, matrix, orientation, charge, clip, paint, ink);
    return;
  }
  if (orientation !== 'oblique') {
    drawAligned(surface, image, matrix, orientation === 'swapped', charge, clip, paint, ink);
    return;
  }
  drawGeneral(surface, image, matrix, charge, clip, paint, ink);
}
