import type { DrawTarget } from '../content/draw-target.ts';
import { type Matrix, multiply } from '../content/matrix.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { ImageError } from '../images/image-error.ts';
import {
  MAX_CLIP_OPERATIONS,
  type ClipBudget,
  createClipBudget,
  intersectPathClip,
} from '../raster/clip.ts';
import { type Clip, emptyClip, isEmptyClip } from '../raster/clip-region.ts';
import { drawImage } from '../raster/draw-image.ts';
import { fillPath } from '../raster/fill.ts';
import { MAX_IMAGE_DRAW_WORK } from '../raster/image-draw-types.ts';
import { transformPath } from '../raster/path.ts';
import { RasterError } from '../raster/raster-error.ts';
import { strokePath } from '../raster/stroke.ts';
import type { Surface } from '../raster/surface.ts';

export function createRasterTarget(surface: Surface): DrawTarget {
  const imageBudget = { remaining: MAX_IMAGE_DRAW_WORK };
  const clipBudget: ClipBudget = createClipBudget();
  const clipStack: { clip: Clip | undefined; remainingMaskBytes: number }[] = [];
  let clip: Clip | undefined;
  let clipOperations = 0;

  return {
    fillPath(path, rule, matrix, color) {
      if (isEmptyClip(clip)) return;
      fillPath(surface, transformPath(path, matrix), rule, color, clip);
    },
    strokePath(path, style, matrix, color) {
      if (isEmptyClip(clip)) return;
      strokePath(surface, path, style, matrix, color, clip);
    },
    showGlyphs(run) {
      if (isEmptyClip(clip)) return;
      if (run.fill === undefined && run.stroke === undefined) return;
      const { font, codes, codeLengths, offsets, yOffsets, fontSize, horizontalScale, rise } = run;
      const { textMatrix, matrix } = run;
      for (let index = 0; index < codes.length; index++) {
        const code = codes[index];
        if (code === undefined) continue;
        const length = codeLengths[index] ?? 1;
        const offset = offsets[index] ?? 0;
        const yOffset = yOffsets[index] ?? 0;
        const outline = font.outline(code, length);
        if (outline === undefined || outline.verbs.length === 0) continue;
        const local: Matrix = {
          a: fontSize * horizontalScale,
          b: 0,
          c: 0,
          d: fontSize,
          e: offset,
          f: rise + yOffset,
        };
        const glyphMatrix = multiply(local, textMatrix);
        if (run.fill !== undefined) {
          const pixelMatrix = multiply(glyphMatrix, matrix);
          fillPath(surface, transformPath(outline, pixelMatrix), 'nonzero', run.fill, clip);
        }
        if (run.stroke !== undefined) {
          const userPath = transformPath(outline, glyphMatrix);
          strokePath(surface, userPath, run.stroke.style, matrix, run.stroke.color, clip);
        }
      }
    },
    drawImage(image, matrix) {
      if (isEmptyClip(clip)) return;
      try {
        drawImage(surface, image, matrix, imageBudget, clip);
      } catch (error) {
        if (error instanceof ImageError || error instanceof RasterError) {
          throw new PdfError(`No se pudo dibujar la imagen: ${error.message}`, undefined, {
            cause: error,
          });
        }
        throw error;
      }
    },
    clipPath(path, rule, matrix) {
      clipOperations += 1;
      if (clipOperations > MAX_CLIP_OPERATIONS) {
        clip = emptyClip();
        throw new PdfError(`La página supera el tope de ${MAX_CLIP_OPERATIONS} recortes`);
      }
      if (isEmptyClip(clip)) return;
      try {
        const devicePath = isIdentityMatrix(matrix) ? path : transformPath(path, matrix);
        clip = intersectPathClip(surface, clip, devicePath, rule, clipBudget);
      } catch (error) {
        if (error instanceof RasterError) {
          clip = emptyClip();
          throw new PdfError(`No se pudo aplicar el recorte: ${error.message}`, undefined, {
            cause: error,
          });
        }
        throw error;
      }
    },
    saveClip() {
      clipStack.push({ clip, remainingMaskBytes: clipBudget.remainingMaskBytes });
    },
    restoreClip() {
      const saved = clipStack.pop();
      if (saved === undefined) return;
      clip = saved.clip;
      clipBudget.remainingMaskBytes = saved.remainingMaskBytes;
    },
  };
}

function isIdentityMatrix(matrix: Matrix): boolean {
  return (
    matrix.a === 1 &&
    matrix.b === 0 &&
    matrix.c === 0 &&
    matrix.d === 1 &&
    matrix.e === 0 &&
    matrix.f === 0
  );
}
