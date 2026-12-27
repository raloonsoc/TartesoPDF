import type { Color, GlyphRun } from '../content/draw-target.ts';
import { type Matrix, multiply } from '../content/matrix.ts';
import { isEmptyClip } from '../raster/clip-region.ts';
import { fillPath as fillRasterPath } from '../raster/fill.ts';
import { fillPathWithSource } from '../raster/fill-source.ts';
import { transformPath } from '../raster/path.ts';
import { strokePath as strokeRasterPath } from '../raster/stroke.ts';
import { beginObject, endObject } from './object-scope.ts';
import { pixelSourceFor, type TileTargetFactory } from './frame-paint.ts';
import {
  type Frame,
  rasterFailure,
  resolvePaintOptions,
  type SharedRenderState,
  translateMatrix,
} from './raster-transparency.ts';

const FALLBACK_COLOR: Color = { red: 0, green: 0, blue: 0 };
export const PATH_VERB_WORK = 16;

export function showGlyphRun(
  state: SharedRenderState,
  frame: Frame,
  createTileTarget: TileTargetFactory,
  run: GlyphRun,
): void {
  if (frame.surface === undefined || isEmptyClip(frame.clip)) return;
  if (
    run.fill === undefined &&
    run.stroke === undefined &&
    run.fillSource === undefined &&
    run.strokeSource === undefined
  ) {
    return;
  }
  const { font, codes, codeLengths, offsets, yOffsets, fontSize, horizontalScale, rise } = run;
  const { textMatrix } = run;
  const matrix = translateMatrix(run.matrix, frame.originX, frame.originY);
  const resolvePaint = (alpha: number) =>
    resolvePaintOptions(state, frame, alpha, run.blendMode ?? 'normal', run.softMask);
  let fillPaint = resolvePaint(run.fillAlpha ?? 1);
  let strokePaint = resolvePaint(run.strokeAlpha ?? 1);
  const fillSource =
    run.fillSource === undefined
      ? undefined
      : pixelSourceFor(state, run.fillSource, frame, createTileTarget);
  const strokeSource =
    run.strokeSource === undefined
      ? undefined
      : pixelSourceFor(state, run.strokeSource, frame, createTileTarget);
  const fillColor = run.fill ?? FALLBACK_COLOR;
  for (let index = 0; index < codes.length; index++) {
    const code = codes[index];
    if (code === undefined) continue;
    const length = codeLengths[index] ?? 1;
    const offset = offsets[index] ?? 0;
    const yOffset = yOffsets[index] ?? 0;
    const outline = font.outline(code, length);
    if (outline === undefined || outline.verbs.length === 0) continue;
    state.charge(outline.verbs.length * PATH_VERB_WORK);
    const local: Matrix = {
      a: fontSize * horizontalScale,
      b: 0,
      c: 0,
      d: fontSize,
      e: offset,
      f: rise + yOffset,
    };
    const glyphMatrix = multiply(local, textMatrix);
    if (run.separateGlyphObjects) {
      beginObject(frame.object);
      fillPaint = resolvePaint(run.fillAlpha ?? 1);
      strokePaint = resolvePaint(run.strokeAlpha ?? 1);
    }
    if (run.fill !== undefined || run.fillSource !== undefined) {
      const pixelMatrix = multiply(glyphMatrix, matrix);
      try {
        const deviceOutline = transformPath(outline, pixelMatrix);
        if (fillSource !== undefined) {
          fillPathWithSource(
            frame.surface,
            deviceOutline,
            'nonzero',
            fillSource,
            frame.clip,
            fillPaint,
            state.charge,
          );
        } else {
          fillRasterPath(
            frame.surface,
            deviceOutline,
            'nonzero',
            fillColor,
            frame.clip,
            fillPaint,
            state.charge,
          );
        }
      } catch (error) {
        throw rasterFailure(error, 'No se pudo rellenar un glifo');
      }
    }
    if (run.stroke !== undefined) {
      const userPath = transformPath(outline, glyphMatrix);
      try {
        strokeRasterPath(
          frame.surface,
          userPath,
          run.stroke.style,
          matrix,
          run.stroke.color,
          frame.clip,
          strokePaint,
          strokeSource,
          state.charge,
        );
      } catch (error) {
        throw rasterFailure(error, 'No se pudo trazar un glifo');
      }
    }
    if (run.separateGlyphObjects) endObject(frame.object);
  }
}
