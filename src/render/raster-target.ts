import type { DrawTarget } from '../content/draw-target.ts';
import { type Matrix, multiply } from '../content/matrix.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { ImageError } from '../images/image-error.ts';
import { drawImage } from '../raster/draw-image.ts';
import { MAX_IMAGE_DRAW_WORK } from '../raster/image-draw-types.ts';
import { fillPath } from '../raster/fill.ts';
import { transformPath } from '../raster/path.ts';
import { RasterError } from '../raster/raster-error.ts';
import { strokePath } from '../raster/stroke.ts';
import type { Surface } from '../raster/surface.ts';

export function createRasterTarget(surface: Surface): DrawTarget {
  const imageBudget = { remaining: MAX_IMAGE_DRAW_WORK };
  return {
    fillPath(path, rule, matrix, color) {
      fillPath(surface, transformPath(path, matrix), rule, color);
    },
    strokePath(path, style, matrix, color) {
      strokePath(surface, path, style, matrix, color);
    },
    showGlyphs(run) {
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
          fillPath(surface, transformPath(outline, pixelMatrix), 'nonzero', run.fill);
        }
        if (run.stroke !== undefined) {
          const userPath = transformPath(outline, glyphMatrix);
          strokePath(surface, userPath, run.stroke.style, matrix, run.stroke.color);
        }
      }
    },
    drawImage(image, matrix) {
      try {
        drawImage(surface, image, matrix, imageBudget);
      } catch (error) {
        if (error instanceof ImageError || error instanceof RasterError) {
          throw new PdfError(`No se pudo dibujar la imagen: ${error.message}`, undefined, {
            cause: error,
          });
        }
        throw error;
      }
    },
  };
}
