import type { Color, GlyphRun } from '../content/draw-target.ts';
import { type Matrix, multiply } from '../content/matrix.ts';
import { isEmptyClip } from '../raster/clip-region.ts';
import { fillGlyph } from '../raster/fill.ts';
import { fillPathWithSource } from '../raster/fill-source.ts';
import { transformPath } from '../raster/path.ts';
import { fillSpeck } from '../raster/speck.ts';
import { strokePath as strokeRasterPath } from '../raster/stroke.ts';
import { countPaint } from './dense-page.ts';
import { beginObject, endObject, separateObject } from './object-scope.ts';
import { pixelSourceFor, type TilePainter } from './frame-paint.ts';
import {
  type Frame,
  rasterFailure,
  resolvePaintOptions,
  type SharedRenderState,
  translateMatrix,
} from './raster-transparency.ts';

const FALLBACK_COLOR: Color = { red: 0, green: 0, blue: 0 };
export const PATH_VERB_WORK = 16;
const SPECK_WORK = 64;

export function showGlyphRun(
  state: SharedRenderState,
  frame: Frame,
  paintTile: TilePainter,
  run: GlyphRun,
): void {
  const { canvas } = frame;
  if (canvas === undefined || isEmptyClip(frame.clip)) return;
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
  const fillSource =
    run.fillSource === undefined
      ? undefined
      : pixelSourceFor(state, run.fillSource, frame, paintTile);
  const strokeSource =
    run.strokeSource === undefined
      ? undefined
      : pixelSourceFor(state, run.strokeSource, frame, paintTile);
  const fillColor = run.fill ?? FALLBACK_COLOR;
  const separate = run.separateGlyphObjects === true;
  if (separate) beginObject(frame.object);
  const fillPaint = resolvePaint(run.fillAlpha ?? 1);
  const strokePaint = resolvePaint(run.strokeAlpha ?? 1);
  const onlyFills =
    run.fill !== undefined && run.fillSource === undefined && run.stroke === undefined;
  let speck: Record<keyof Matrix, number> | undefined;
  try {
    for (let index = 0; index < codes.length; index++) {
      const code = codes[index];
      if (code === undefined) continue;
      const length = codeLengths[index] ?? 1;
      const offset = offsets[index] ?? 0;
      const yOffset = yOffsets[index] ?? 0;
      const outline = font.outline(code, length);
      if (outline === undefined || outline.verbs.length === 0) continue;
      if (separate) separateObject(frame.object);
      if (countPaint(state) && onlyFills) {
        const x = offset;
        const y = rise + yOffset;
        speck ??= speckMatrix(fontSize, horizontalScale, multiply(textMatrix, matrix));
        speck.e = x * textMatrix.a + y * textMatrix.c + textMatrix.e;
        speck.f = x * textMatrix.b + y * textMatrix.d + textMatrix.f;
        const deviceX = speck.e * matrix.a + speck.f * matrix.c + matrix.e;
        speck.f = speck.e * matrix.b + speck.f * matrix.d + matrix.f;
        speck.e = deviceX;
        if (
          fillSpeck(canvas.surface(state.charge), outline, speck, fillColor, frame.clip, fillPaint)
        ) {
          state.charge(SPECK_WORK);
          continue;
        }
      }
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
      if (run.fill !== undefined || run.fillSource !== undefined) {
        const pixelMatrix = multiply(glyphMatrix, matrix);
        try {
          if (fillSource !== undefined) {
            fillPathWithSource(
              canvas.surface(state.charge),
              transformPath(outline, pixelMatrix),
              'nonzero',
              fillSource,
              frame.clip,
              fillPaint,
              state.charge,
            );
          } else {
            fillGlyph(
              canvas.surface(state.charge),
              outline,
              pixelMatrix,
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
            canvas.surface(state.charge),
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
    }
  } finally {
    if (separate) endObject(frame.object);
  }
}

function speckMatrix(
  fontSize: number,
  horizontalScale: number,
  text: Matrix,
): Record<keyof Matrix, number> {
  const width = fontSize * horizontalScale;
  return {
    a: width * text.a,
    b: width * text.b,
    c: fontSize * text.c,
    d: fontSize * text.d,
    e: text.e,
    f: text.f,
  };
}
