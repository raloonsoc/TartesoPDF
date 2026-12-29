import type { DrawImage, PaintState, StencilPaint } from '../content/draw-target.ts';
import type { Matrix } from '../content/matrix.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { ImageError } from '../images/image-error.ts';
import { intersectPathClip } from '../raster/clip.ts';
import { closeClipScope, openClipScope } from '../raster/clip-budget.ts';
import { type Clip, isEmptyClip } from '../raster/clip-region.ts';
import { drawImage as drawRasterImage } from '../raster/draw-image.ts';
import {
  imageDrawFits,
  imageIsVisible,
  reducedImageSize,
  scaleMatrix,
} from '../raster/image-fit.ts';
import { type Path, PathVerb, transformPath } from '../raster/path.ts';
import { RasterError } from '../raster/raster-error.ts';
import { reduceImage } from '../raster/reduce-plane.ts';
import type { SurfaceExtent } from './canvas.ts';
import { paintArea, type TilePainter } from './frame-paint.ts';
import { imageRegion, paintBounds } from './paint-region.ts';
import { createStencilInk } from './paint-source.ts';
import {
  type Frame,
  rasterFailure,
  resolvePaintOptions,
  type SharedRenderState,
  translateMatrix,
} from './raster-transparency.ts';

const MIN_SAMPLES_PER_PIXEL = 2;
const MAX_AVERAGED_HALVINGS = 3;

type PlacedImage = { readonly image: DrawImage; readonly matrix: Matrix };

export function drawFrameImage(
  state: SharedRenderState,
  frame: Frame,
  paintTile: TilePainter,
  image: DrawImage,
  matrix: Matrix,
  paint?: PaintState,
  stencil?: StencilPaint,
): void {
  if (frame.canvas === undefined || isEmptyClip(frame.clip)) return;
  const { extent } = frame.canvas;
  if (needsReduction(extent, frame, image, matrix)) {
    const reduced = reduceForFrame(state, extent, frame, image, matrix);
    drawFittedImage(state, frame, paintTile, reduced.image, reduced.matrix, paint, stencil);
    return;
  }
  const averaged = averageForFrame(image, matrix);
  drawFittedImage(state, frame, paintTile, averaged.image, averaged.matrix, paint, stencil);
}

function drawFittedImage(
  state: SharedRenderState,
  frame: Frame,
  paintTile: TilePainter,
  image: DrawImage,
  matrix: Matrix,
  paint?: PaintState,
  stencil?: StencilPaint,
): void {
  const { canvas } = frame;
  if (canvas === undefined) return;
  const { shownRows } = image;
  if (shownRows !== undefined) {
    if (shownRows <= 0) return;
    const scope = openClipScope(state.clipBudget);
    try {
      const clip = clipShownRows(state, frame, image, shownRows, matrix);
      const whole = { ...image, shownRows: undefined };
      if (!isEmptyClip(clip)) {
        drawFittedImage(state, { ...frame, clip }, paintTile, whole, matrix, paint, stencil);
      }
    } finally {
      closeClipScope(state.clipBudget, scope);
    }
    return;
  }
  const localMatrix = translateMatrix(matrix, frame.originX, frame.originY);
  const covered = imageRegion(paintBounds(canvas.extent, frame.clip), image, localMatrix);
  const options = resolvePaintOptions(
    state,
    frame,
    paint?.alpha ?? 1,
    paint?.blendMode ?? 'normal',
    paint?.softMask,
  );
  try {
    const ink =
      stencil === undefined
        ? undefined
        : createStencilInk(
            stencil,
            frame.originX,
            frame.originY,
            state.paintSources,
            paintTile,
            paintArea(state, frame, () => covered),
          );
    drawRasterImage(
      canvas.surface(state.charge),
      image,
      localMatrix,
      state.charge,
      frame.clip,
      options,
      ink,
    );
  } catch (error) {
    if (
      error instanceof RasterError &&
      image.format === 'stencil' &&
      image.coverage !== undefined
    ) {
      const uncovered = { ...image, coverage: undefined };
      drawFrameImage(state, frame, paintTile, uncovered, matrix, paint, stencil);
      throw new PdfError(
        `Se pinta la máscara de imagen sin su /SMask: ${error.message}`,
        undefined,
        { cause: error },
      );
    }
    throw drawingFailure(error);
  }
}

function averageForFrame(image: DrawImage, matrix: Matrix): PlacedImage {
  const { a, b, c, d } = matrix;
  const samplesPerPixel = 1 / Math.max(Math.hypot(a, b), Math.hypot(c, d));
  const halvings = Math.floor(Math.log2(samplesPerPixel / MIN_SAMPLES_PER_PIXEL));
  if (!(halvings >= 1) || image.shownRows !== undefined) return { image, matrix };
  const count = Math.min(halvings, MAX_AVERAGED_HALVINGS);
  let averaged: DrawImage | undefined;
  try {
    averaged = image.averaged?.(count);
  } catch (error) {
    throw drawingFailure(error);
  }
  if (averaged === undefined) return { image, matrix };
  const factor = 2 ** count;
  return { image: averaged, matrix: scaleMatrix(matrix, factor, factor) };
}

function needsReduction(
  surface: SurfaceExtent,
  frame: Frame,
  image: DrawImage,
  matrix: Matrix,
): boolean {
  if (image.coverage !== undefined || image.extent !== undefined) return false;
  const localMatrix = translateMatrix(matrix, frame.originX, frame.originY);
  if (image.oversized === true) return imageIsVisible(surface, image, localMatrix, frame.clip);
  return !imageDrawFits(surface, image, localMatrix, frame.clip);
}

function reduceForFrame(
  state: SharedRenderState,
  surface: SurfaceExtent,
  frame: Frame,
  image: DrawImage,
  matrix: Matrix,
): PlacedImage {
  const localMatrix = translateMatrix(matrix, frame.originX, frame.originY);
  const size = reducedImageSize(surface, image, localMatrix, frame.clip);
  if (size === undefined) {
    throw new PdfError('No se pudo dibujar la imagen: ninguna reducción permite dibujarla');
  }
  try {
    const { image: reduced, validRows } = reduceImage(image, size.width, size.height, state.charge);
    const shownRows =
      image.shownRows === undefined
        ? validRows
        : Math.min(validRows, (image.shownRows * size.height) / image.height);
    return {
      image: {
        ...reduced,
        format: image.format,
        problem: image.problem,
        shownRows: shownRows < size.height ? shownRows : undefined,
      },
      matrix: scaleMatrix(matrix, image.width / size.width, image.height / size.height),
    };
  } catch (error) {
    throw drawingFailure(error);
  }
}

function drawingFailure(error: unknown): unknown {
  if (!(error instanceof ImageError) && !(error instanceof RasterError)) return error;
  return new PdfError(`No se pudo dibujar la imagen: ${error.message}`, undefined, {
    cause: error,
  });
}

function clipShownRows(
  state: SharedRenderState,
  frame: Frame,
  { width, height }: DrawImage,
  shownRows: number,
  matrix: Matrix,
): Clip | undefined {
  if (frame.canvas === undefined) return frame.clip;
  const band: Path = {
    verbs: Uint8Array.of(
      PathVerb.move,
      PathVerb.line,
      PathVerb.line,
      PathVerb.line,
      PathVerb.close,
    ),
    points: Float64Array.of(
      -width,
      -height,
      2 * width,
      -height,
      2 * width,
      shownRows,
      -width,
      shownRows,
    ),
  };
  try {
    const localMatrix = translateMatrix(matrix, frame.originX, frame.originY);
    const devicePath = transformPath(band, localMatrix);
    return intersectPathClip(
      frame.canvas.extent,
      frame.clip,
      devicePath,
      'nonzero',
      state.clipBudget,
    ).clip;
  } catch (error) {
    throw rasterFailure(error, 'No se pudo recortar la imagen truncada');
  }
}
