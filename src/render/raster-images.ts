import type { DrawImage, PaintState, StencilPaint } from '../content/draw-target.ts';
import type { Matrix } from '../content/matrix.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { ImageError } from '../images/image-error.ts';
import { isEmptyClip } from '../raster/clip-region.ts';
import { drawImage as drawRasterImage } from '../raster/draw-image.ts';
import { RasterError } from '../raster/raster-error.ts';
import { paintArea, type TileTargetFactory } from './frame-paint.ts';
import { imageRegion, paintBounds } from './paint-region.ts';
import { createStencilInk } from './paint-source.ts';
import {
  type Frame,
  resolvePaintOptions,
  type SharedRenderState,
  translateMatrix,
} from './raster-transparency.ts';

export function drawFrameImage(
  state: SharedRenderState,
  frame: Frame,
  createTileTarget: TileTargetFactory,
  image: DrawImage,
  matrix: Matrix,
  paint?: PaintState,
  stencil?: StencilPaint,
): void {
  if (frame.surface === undefined || isEmptyClip(frame.clip)) return;
  const localMatrix = translateMatrix(matrix, frame.originX, frame.originY);
  const covered = imageRegion(paintBounds(frame.surface, frame.clip), image, localMatrix);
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
            createTileTarget,
            paintArea(state, frame, () => covered),
          );
    drawRasterImage(frame.surface, image, localMatrix, state.charge, frame.clip, options, ink);
  } catch (error) {
    if (error instanceof ImageError || error instanceof RasterError) {
      throw new PdfError(`No se pudo dibujar la imagen: ${error.message}`, undefined, {
        cause: error,
      });
    }
    throw error;
  }
}
