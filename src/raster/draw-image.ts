import type { WorkCharge } from './coverage.ts';
import type { Clip } from './clip-region.ts';
import type { PaintOptions } from './composite.ts';
import { drawCovered } from './draw-image-covered.ts';
import { drawAligned } from './draw-image-aligned.ts';
import { drawGeneral } from './draw-image-general.ts';
import type { StencilInk } from './image-draw-pixels.ts';
import {
  matrixOrientation,
  type ImagePlane,
  checkImageWork,
  deviceBounds,
  imageChannels,
  type Orientation,
  type RasterImage,
  type RasterMatrix,
} from './image-draw-types.ts';
import { reduceOversampled } from './oversampled-image.ts';
import { RasterError } from './raster-error.ts';
import { scaleMatrix } from './image-fit.ts';
import { reduceImage } from './reduce-plane.ts';
import type { Surface } from './surface.ts';

export type { RasterImage, RasterMatrix } from './image-draw-types.ts';

const MAX_MASKED_SIDE = 65_535;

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
  const bounded = boundMaskedSides(surface, image, matrix, charge, clip);
  if (orientation === 'oblique') {
    const fitted = reduceOversampled(surface, bounded.image, bounded.matrix, charge, clip);
    if (fitted === undefined) return;
    drawOriented(surface, fitted.image, fitted.matrix, orientation, charge, clip, paint, ink);
    return;
  }
  drawOriented(surface, bounded.image, bounded.matrix, orientation, charge, clip, paint, ink);
}

function boundMaskedSides(
  surface: Surface,
  image: RasterImage,
  matrix: RasterMatrix,
  charge: WorkCharge | undefined,
  clip: Clip | undefined,
): { readonly image: RasterImage; readonly matrix: RasterMatrix } {
  const { coverage } = image;
  if (coverage === undefined) return { image, matrix };
  const bounds = deviceBounds(surface, image.width, image.height, matrix, clip);
  if (bounds.minimumX >= bounds.maximumX || bounds.minimumY >= bounds.maximumY) {
    return { image, matrix };
  }
  const base = boundSides(image, imageChannels(image), charge);
  const mask = boundSides(coverage, 1, charge);
  if (base === image && mask === coverage) return { image, matrix };
  return {
    image: { ...base, format: image.format ?? 'rgb', coverage: mask },
    matrix: scaleMatrix(matrix, image.width / base.width, image.height / base.height),
  };
}

function boundSides(
  plane: ImagePlane,
  channels: ReturnType<typeof imageChannels>,
  charge: WorkCharge | undefined,
): ImagePlane {
  const width = Math.min(plane.width, MAX_MASKED_SIDE);
  const height = Math.min(plane.height, MAX_MASKED_SIDE);
  if (width === plane.width && height === plane.height) return plane;
  checkImageWork(plane.width * plane.height);
  const { image, validRows } = reduceImage(plane, width, height, charge, channels);
  if (validRows < height) throw new RasterError('La imagen no entrega todas sus filas');
  return image;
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
