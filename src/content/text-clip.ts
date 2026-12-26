import { type Matrix, multiply } from './matrix.ts';
import {
  appendClose,
  appendCubic,
  appendLine,
  appendMove,
  appendQuadratic,
  buildPath,
  createPathBuilder,
  type Path,
  type PathBuilder,
  PathVerb,
  resetPathBuilder,
} from './path.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';
import type { PdfFont } from './simple-font.ts';

export const MAX_TEXT_CLIP_SEGMENTS = 200_000;

export type TextClipAccumulator = {
  readonly builder: PathBuilder;
  requested: boolean;
  limitReported: boolean;
};

export function createTextClipAccumulator(): TextClipAccumulator {
  return {
    builder: createPathBuilder(),
    requested: false,
    limitReported: false,
  };
}

export function resetTextClipAccumulator(accumulator: TextClipAccumulator): void {
  resetPathBuilder(accumulator.builder);
  accumulator.requested = false;
  accumulator.limitReported = false;
}

export function takeTextClipPath(accumulator: TextClipAccumulator): Path | undefined {
  if (!accumulator.requested) {
    resetTextClipAccumulator(accumulator);
    return undefined;
  }
  const path = buildPath(accumulator.builder);
  resetTextClipAccumulator(accumulator);
  return path;
}

export function appendRunToTextClip(
  accumulator: TextClipAccumulator,
  recorder: ProblemRecorder,
  font: PdfFont,
  codes: Uint32Array,
  codeLengths: Uint8Array,
  offsets: Float64Array,
  yOffsets: Float64Array,
  fontSize: number,
  horizontalScale: number,
  rise: number,
  textMatrix: Matrix,
  ctm: Matrix,
): void {
  if (codes.length === 0) return;
  accumulator.requested = true;
  for (let index = 0; index < codes.length; index++) {
    const code = codes[index];
    if (code === undefined) continue;
    const length = codeLengths[index] ?? 1;
    const outline = font.outline(code, length);
    if (outline === undefined || outline.verbs.length === 0) continue;
    if (accumulator.builder.verbCount + outline.verbs.length > MAX_TEXT_CLIP_SEGMENTS) {
      if (!accumulator.limitReported) {
        accumulator.limitReported = true;
        addProblem(
          recorder,
          `El recorte de texto supera el tope de ${MAX_TEXT_CLIP_SEGMENTS} segmentos`,
        );
      }
      break;
    }
    const offset = offsets[index] ?? 0;
    const yOffset = yOffsets[index] ?? 0;
    const local: Matrix = {
      a: fontSize * horizontalScale,
      b: 0,
      c: 0,
      d: fontSize,
      e: offset,
      f: rise + yOffset,
    };
    const glyphMatrix = multiply(local, textMatrix);
    const deviceMatrix = multiply(glyphMatrix, ctm);
    appendTransformedOutline(accumulator.builder, outline, deviceMatrix);
  }
}

function appendTransformedOutline(builder: PathBuilder, outline: Path, matrix: Matrix): void {
  const { a, b, c, d, e, f } = matrix;
  const points = outline.points;
  let pointIndex = 0;
  for (let verbIndex = 0; verbIndex < outline.verbs.length; verbIndex++) {
    const verb = outline.verbs[verbIndex];
    switch (verb) {
      case PathVerb.move: {
        if (pointIndex + 2 > points.length) return;
        const x = points[pointIndex] ?? 0;
        const y = points[pointIndex + 1] ?? 0;
        appendMove(builder, a * x + c * y + e, b * x + d * y + f);
        pointIndex += 2;
        break;
      }
      case PathVerb.line: {
        if (pointIndex + 2 > points.length) return;
        const x = points[pointIndex] ?? 0;
        const y = points[pointIndex + 1] ?? 0;
        appendLine(builder, a * x + c * y + e, b * x + d * y + f);
        pointIndex += 2;
        break;
      }
      case PathVerb.quadratic: {
        if (pointIndex + 4 > points.length) return;
        const controlX = points[pointIndex] ?? 0;
        const controlY = points[pointIndex + 1] ?? 0;
        const x = points[pointIndex + 2] ?? 0;
        const y = points[pointIndex + 3] ?? 0;
        appendQuadratic(
          builder,
          a * controlX + c * controlY + e,
          b * controlX + d * controlY + f,
          a * x + c * y + e,
          b * x + d * y + f,
        );
        pointIndex += 4;
        break;
      }
      case PathVerb.cubic: {
        if (pointIndex + 6 > points.length) return;
        const c1x = points[pointIndex] ?? 0;
        const c1y = points[pointIndex + 1] ?? 0;
        const c2x = points[pointIndex + 2] ?? 0;
        const c2y = points[pointIndex + 3] ?? 0;
        const x = points[pointIndex + 4] ?? 0;
        const y = points[pointIndex + 5] ?? 0;
        appendCubic(
          builder,
          a * c1x + c * c1y + e,
          b * c1x + d * c1y + f,
          a * c2x + c * c2y + e,
          b * c2x + d * c2y + f,
          a * x + c * y + e,
          b * x + d * y + f,
        );
        pointIndex += 6;
        break;
      }
      case PathVerb.close:
        appendClose(builder);
        break;
    }
  }
}
