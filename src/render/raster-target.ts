import type { DrawTarget } from '../content/draw-target.ts';
import { type Matrix, multiply } from '../content/matrix.ts';
import { fillPath } from '../raster/fill.ts';
import { transformPath } from '../raster/path.ts';
import { strokePath } from '../raster/stroke.ts';
import type { Surface } from '../raster/surface.ts';

export function createRasterTarget(surface: Surface): DrawTarget {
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
  };
}
