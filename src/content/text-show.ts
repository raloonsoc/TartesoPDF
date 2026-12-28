import { paintsNothing } from './color-space.ts';
import type { PdfObject, PdfString } from '../cos/objects.ts';
import type { Color, GlyphRun, PaintSource } from './draw-target.ts';
import {
  fillPaintFromState,
  strokePaintFromState,
  strokeStyleFromState,
} from './graphics-state.ts';
import type { InterpreterContext } from './interpreter-context.ts';
import { isHidden } from './marked-content.ts';
import { type Matrix, multiply } from './matrix.ts';
import { fillPatternSource, strokePatternSource } from './paint-selection.ts';
import { addProblem } from './problem-report.ts';
import type { DecodedCode, PdfFont, VerticalMetrics } from './simple-font.ts';
import { appendRunToTextClip } from './text-clip.ts';
import { composesSingleObjects, startTextKnockout } from './text-knockout.ts';
import {
  renderModeClips,
  renderModePaintsFill,
  renderModePaintsStroke,
  translationMatrix,
} from './text-state.ts';
import { fillTransfer, strokeTransfer, transferColor } from './transfer.ts';
import type { Type3Program } from './type3-font.ts';
import { paintType3Glyphs } from './type3-glyphs.ts';

export const MAX_GLYPHS_PER_PAGE = 1 << 25;
export const MAX_GLYPHS_PER_SHOW = 1_000_000;

const SPACE_CODE = 32;
const TJ_NUMBER_SCALE = 1000;
const INVISIBLE_MODE = 3;

export function isStringOperand(operand: PdfObject | undefined): operand is PdfString {
  return (
    operand !== undefined &&
    operand !== null &&
    typeof operand === 'object' &&
    operand.kind === 'string'
  );
}

function reportGlyphLimit(context: InterpreterContext): void {
  if (context.textObject.glyphLimitReported) return;
  context.textObject.glyphLimitReported = true;
  addProblem(
    context.recorder,
    `La página supera el tope de ${context.maxGlyphs} glifos mostrados o de ${MAX_GLYPHS_PER_SHOW} por cadena`,
  );
}

function emitRun(
  context: InterpreterContext,
  font: PdfFont,
  codes: Uint32Array,
  codeLengths: Uint8Array,
  offsets: Float64Array,
  yOffsets: Float64Array,
  vertical: boolean,
  textMatrix: Matrix,
  fontSize: number,
  horizontalScale: number,
  rise: number,
): void {
  const graphics = context.graphics;
  const type3 = font.type3;
  if (
    type3 === undefined &&
    renderModeClips(graphics.renderMode) &&
    context.target.clipPath !== undefined
  ) {
    appendRunToTextClip(
      context.textObject.clip,
      context.recorder,
      font,
      codes,
      codeLengths,
      offsets,
      yOffsets,
      fontSize,
      horizontalScale,
      rise,
      textMatrix,
      graphics.ctm,
    );
  }
  const hidden = isHidden(context);
  const paintsOutlines = type3 === undefined && !hidden;
  let fill: Color | undefined;
  let fillSource: PaintSource | undefined;
  if (
    paintsOutlines &&
    renderModePaintsFill(graphics.renderMode) &&
    !paintsNothing(graphics.fillSpace)
  ) {
    if (graphics.fillSpace.kind === 'pattern') {
      fillSource = fillPatternSource(context);
      if (fillSource !== undefined) fill = graphics.fillColor;
    } else {
      fill = transferColor(fillTransfer(graphics), graphics.fillColor);
    }
  }
  let stroke: GlyphRun['stroke'];
  let strokeSource: PaintSource | undefined;
  if (
    paintsOutlines &&
    renderModePaintsStroke(graphics.renderMode) &&
    !paintsNothing(graphics.strokeSpace)
  ) {
    if (graphics.strokeSpace.kind === 'pattern') {
      strokeSource = strokePatternSource(context);
      if (strokeSource !== undefined) {
        stroke = { color: graphics.strokeColor, style: strokeStyleFromState(graphics) };
      }
    } else {
      const color = transferColor(strokeTransfer(graphics), graphics.strokeColor);
      stroke = { color, style: strokeStyleFromState(graphics) };
    }
  }
  const translucent =
    (renderModePaintsFill(graphics.renderMode) && fillPaintFromState(graphics) !== undefined) ||
    (renderModePaintsStroke(graphics.renderMode) && strokePaintFromState(graphics) !== undefined);
  if (!hidden && type3 === undefined) startTextKnockout(context, translucent);
  const run: GlyphRun = {
    font,
    codes,
    codeLengths,
    offsets,
    yOffsets,
    vertical,
    fontSize,
    horizontalScale,
    rise,
    textMatrix,
    matrix: graphics.ctm,
    fill,
    stroke,
    fillAlpha: graphics.fillAlpha,
    strokeAlpha: graphics.strokeAlpha,
    blendMode: graphics.blendMode,
    softMask: graphics.softMask,
    separateGlyphObjects:
      composesSingleObjects(context) &&
      translucent &&
      fill !== undefined &&
      stroke !== undefined &&
      !context.textObject.knockout,
    fillSource,
    strokeSource,
  };
  if (hidden) return;
  context.target.showGlyphs(run);
  if (type3 === undefined || !paintsType3(context)) return;
  const resume = context.target.suspendObject?.();
  try {
    paintType3Run(context, type3, run);
  } finally {
    resume?.();
  }
}

function paintsType3(context: InterpreterContext): boolean {
  return context.drawImages && context.graphics.renderMode !== INVISIBLE_MODE;
}

function paintType3Run(context: InterpreterContext, program: Type3Program, run: GlyphRun): void {
  const { fontSize, horizontalScale, rise, offsets, textMatrix } = run;
  paintType3Glyphs(context, program, run.codes, (index) => {
    const local: Matrix = {
      a: fontSize * horizontalScale,
      b: 0,
      c: 0,
      d: fontSize,
      e: offsets[index] ?? 0,
      f: rise,
    };
    return multiply(local, textMatrix);
  });
}

type GlyphAccumulator = {
  readonly codes: Uint32Array;
  readonly codeLengths: Uint8Array;
  readonly offsets: Float64Array;
  readonly yOffsets: Float64Array;
  count: number;
  tx: number;
  ty: number;
};

function appendGlyph(
  accumulator: GlyphAccumulator,
  font: PdfFont,
  vertical: boolean,
  code: number,
  length: number,
  fontSize: number,
  horizontalScale: number,
  charSpacing: number,
  wordSpacing: number,
  metrics: VerticalMetrics,
): void {
  const index = accumulator.count;
  const isSpace = length === 1 && code === SPACE_CODE;
  accumulator.codes[index] = code;
  accumulator.codeLengths[index] = length;
  if (vertical) {
    font.verticalMetrics(code, length, metrics);
    accumulator.offsets[index] = accumulator.tx - metrics.originX * fontSize * horizontalScale;
    accumulator.yOffsets[index] = accumulator.ty - metrics.originY * fontSize;
    accumulator.count = index + 1;
    accumulator.ty += metrics.displacement * fontSize + charSpacing + (isSpace ? wordSpacing : 0);
    return;
  }
  const advance = font.advance(code, length);
  accumulator.offsets[index] = accumulator.tx;
  accumulator.yOffsets[index] = 0;
  accumulator.count = index + 1;
  accumulator.tx +=
    (advance * fontSize + charSpacing + (isSpace ? wordSpacing : 0)) * horizontalScale;
}

export function showItems(context: InterpreterContext, items: readonly PdfObject[]): void {
  const loaded = context.graphics.font;
  if (loaded === undefined) return;
  const font = loaded.font;
  if (!font.usable) return;
  const graphics = context.graphics;
  const fontSize = graphics.fontSize;
  const horizontalScale = graphics.horizontalScale;
  const rise = graphics.rise;
  const charSpacing = graphics.charSpacing;
  const wordSpacing = graphics.wordSpacing;
  const textObject = context.textObject;
  const composite = font.composite;
  const vertical = font.vertical;
  let totalLength = 0;
  for (const item of items) {
    if (isStringOperand(item)) totalLength += item.bytes.length;
  }
  const left = Math.max(0, context.maxGlyphs - textObject.glyphCount);
  const remaining = Math.min(left, MAX_GLYPHS_PER_SHOW);
  if (totalLength > 0 && remaining === 0) {
    reportGlyphLimit(context);
    return;
  }
  const startMatrix = textObject.matrix;
  const capacity = Math.min(totalLength, remaining);
  const accumulator: GlyphAccumulator = {
    codes: new Uint32Array(capacity),
    codeLengths: new Uint8Array(capacity),
    offsets: new Float64Array(capacity),
    yOffsets: new Float64Array(capacity),
    count: 0,
    tx: 0,
    ty: 0,
  };
  let limited = false;
  const decoded: DecodedCode = { code: 0, length: 0 };
  const metrics: VerticalMetrics = { displacement: 0, originX: 0, originY: 0 };
  for (const item of items) {
    if (limited) break;
    if (typeof item === 'number') {
      if (vertical) accumulator.ty += (-item / TJ_NUMBER_SCALE) * fontSize;
      else accumulator.tx += (-item / TJ_NUMBER_SCALE) * fontSize * horizontalScale;
      continue;
    }
    if (!isStringOperand(item)) continue;
    const bytes = item.bytes;
    if (!composite) {
      for (let index = 0; index < bytes.length; index++) {
        if (accumulator.count >= remaining) {
          limited = true;
          break;
        }
        appendGlyph(
          accumulator,
          font,
          vertical,
          bytes[index] ?? 0,
          1,
          fontSize,
          horizontalScale,
          charSpacing,
          wordSpacing,
          metrics,
        );
      }
      continue;
    }
    let offset = 0;
    while (offset < bytes.length) {
      if (accumulator.count >= remaining) {
        limited = true;
        break;
      }
      if (!font.decode(bytes, offset, bytes.length, decoded)) break;
      if (decoded.length <= 0) break;
      appendGlyph(
        accumulator,
        font,
        vertical,
        decoded.code,
        decoded.length,
        fontSize,
        horizontalScale,
        charSpacing,
        wordSpacing,
        metrics,
      );
      offset += decoded.length;
    }
  }
  if (limited) reportGlyphLimit(context);
  const count = accumulator.count;
  textObject.glyphCount += count;
  if (count > 0) {
    emitRun(
      context,
      font,
      capacity === count ? accumulator.codes : accumulator.codes.slice(0, count),
      capacity === count ? accumulator.codeLengths : accumulator.codeLengths.slice(0, count),
      capacity === count ? accumulator.offsets : accumulator.offsets.slice(0, count),
      capacity === count ? accumulator.yOffsets : accumulator.yOffsets.slice(0, count),
      vertical,
      startMatrix,
      fontSize,
      horizontalScale,
      rise,
    );
  }
  if (accumulator.tx !== 0 || accumulator.ty !== 0) {
    textObject.matrix = multiply(translationMatrix(accumulator.tx, accumulator.ty), startMatrix);
  }
}
